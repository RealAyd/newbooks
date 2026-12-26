-- Other currencies. The books stay in pounds, and every report still reads the pounds. Beside them, each document keeps what it
-- says in its own currency (fx_...) and the rate that joins the two: how much of the currency £1 buys, as HMRC publishes it.
-- A document in pounds has none of these, so nothing that was already here changes.
alter table accounts drop constraint accounts_control_check;
alter table accounts add constraint accounts_control_check check (control in ('ar','ap','grni','bank','vat_out','vat_in','vat_hmrc','accruals','prepayments','deferred','retained','acc_dep','depreciation','ct_liability','ct_charge','bad_debt','disposal','suspense',
  'wages','paye','pensions','pay_other','salaries','employer_ni','employer_pension','stock','stock_cost','stock_adjust','exchange','ar_exchange','ap_exchange'));

-- "use" is the rate documents are turned into pounds at, for the days it covers. "close" is the rate at the end of a month, for what is still owed then.
create table exchange_rates (
  id uuid primary key default gen_random_uuid(), org_id uuid not null references organisations(id),
  currency char(3) not null check (currency <> 'GBP'), kind text not null check (kind in ('use','close')),
  from_day date not null, to_day date not null, rate numeric(18,6) not null check (rate > 0),
  source text not null check (source in ('hmrc','typed')), set_by uuid references users(id), set_at timestamptz not null default nb_now(),
  check (to_day >= from_day), check (kind = 'use' or to_day = from_day),
  unique (org_id, currency, kind, from_day)
);

alter table suppliers add column currency char(3) not null default 'GBP',
  -- What they supply from outside the UK, which decides how VAT on it works. Empty for a supplier in the UK.
  add column abroad text check (abroad in ('services','goods')),
  -- An account abroad: its IBAN or number, and the code of the bank it is at.
  add column bank_iban text, add column bank_bic text, add column prior_iban text, add column prior_bic text,
  add check (bank_iban is null or bank_account is null);
alter table customers add column currency char(3) not null default 'GBP', add column abroad text check (abroad in ('services','goods'));

alter table contracts add column currency char(3) not null default 'GBP', add column fx_annual_value bigint check (fx_annual_value >= 0), add check ((currency = 'GBP') = (fx_annual_value is null));

alter table requisitions add column currency char(3) not null default 'GBP', add column rate numeric(18,6) check (rate > 0), add check ((currency = 'GBP') = (rate is null));
alter table requisition_lines add column fx_unit_price bigint check (fx_unit_price >= 0);
alter table purchase_orders add column currency char(3) not null default 'GBP', add column rate numeric(18,6) check (rate > 0), add check ((currency = 'GBP') = (rate is null));
alter table po_lines add column fx_unit_price bigint check (fx_unit_price >= 0);

alter table ap_invoices add column currency char(3) not null default 'GBP', add column rate numeric(18,6) check (rate > 0),
  add column fx_net bigint check (fx_net >= 0), add column fx_vat bigint check (fx_vat >= 0), add column fx_gross bigint, add column fx_paid bigint,
  add check ((currency = 'GBP' and num_nonnulls(rate, fx_net, fx_vat, fx_gross, fx_paid) = 0) or (currency <> 'GBP' and num_nulls(rate, fx_net, fx_vat, fx_gross, fx_paid) = 0)),
  add check (fx_gross = fx_net + fx_vat), add check (fx_paid between 0 and fx_gross), add check ((fx_paid = fx_gross) = (paid = gross));
-- reverse_vat is VAT that the buyer accounts for on a service from abroad. It is always in pounds, and the supplier is never paid it.
alter table ap_invoice_lines add column fx_unit_price bigint, add column fx_net bigint, add column fx_vat bigint, add column reverse_vat bigint not null default 0 check (reverse_vat >= 0),
  -- The part of it that can't be reclaimed, and so stays in the cost.
  add column reverse_kept bigint not null default 0, add check (reverse_kept between 0 and reverse_vat);

alter table ar_invoices add column currency char(3) not null default 'GBP', add column rate numeric(18,6) check (rate > 0),
  add column fx_net bigint check (fx_net >= 0), add column fx_vat bigint check (fx_vat >= 0), add column fx_gross bigint, add column fx_paid bigint,
  add check ((currency = 'GBP' and num_nonnulls(rate, fx_net, fx_vat, fx_gross, fx_paid) = 0) or (currency <> 'GBP' and num_nulls(rate, fx_net, fx_vat, fx_gross, fx_paid) = 0)),
  add check (fx_gross = fx_net + fx_vat), add check (fx_paid between 0 and fx_gross), add check ((fx_paid = fx_gross) = (paid = gross));
alter table ar_invoice_lines add column fx_unit_price bigint, add column fx_net bigint, add column fx_vat bigint;

-- What a customer paid in their own currency, beside the pounds it was worth that day.
alter table receipts add column currency char(3) not null default 'GBP', add column fx_amount bigint check (fx_amount > 0), add column fx_allocated bigint,
  add check ((currency = 'GBP' and num_nonnulls(fx_amount, fx_allocated) = 0) or (currency <> 'GBP' and num_nulls(fx_amount, fx_allocated) = 0)), add check (fx_allocated between 0 and fx_amount);
-- amount is what the invoice loses, in pounds. from_amount is what the receipt or the credit note loses. They differ when the rate has moved, and journal_id is the entry for the difference.
alter table ar_allocations add column fx_amount bigint check (fx_amount > 0), add column from_amount bigint check (from_amount >= 0), add column journal_id uuid,
  add foreign key (org_id, journal_id) references journals(org_id, id);
update ar_allocations set from_amount = amount;
alter table ar_allocations alter column from_amount set not null, drop constraint ar_allocations_amount_check, add check (amount > 0 or (amount = 0 and fx_amount is not null));

-- A run pays in one currency, and its items keep both.
alter table payment_runs add column currency char(3) not null default 'GBP';
alter table payment_run_items add column fx_amount bigint;
alter table payments add column currency char(3) not null default 'GBP', add column fx_amount bigint check (fx_amount > 0), add column to_iban text, add column to_bic text, add check ((currency = 'GBP') = (fx_amount is null));
alter table payment_allocations add column fx_amount bigint;

-- An account at the bank that holds another currency. Its opening balance and its statement lines are in that currency, and so is
-- fx_amount on every entry that touches it: money in is above nothing, money out below, and nothing at all when only its value in pounds changed.
alter table bank_accounts add column currency char(3) not null default 'GBP', add column iban text, add column bic text;
alter table journal_lines add column fx_amount bigint;

create or replace view po_line_position as
select l.org_id, l.id as po_line_id, l.po_id, l.line_no, l.description, l.qty, l.unit_price, l.tax_code, l.account_id, l.fund_id,
  o.number as po_number, o.date as po_date, o.supplier_id, o.department_id, o.status as po_status,
  coalesce((select sum(g.qty) from grn_lines g where g.po_line_id = l.id), 0) as received,
  coalesce((select sum(case when i.kind = 'credit_note' then -il.qty else il.qty end) from ap_invoice_lines il join ap_invoices i on i.id = il.invoice_id
    where il.po_line_id = l.id and i.status in ('posted','paid')), 0) as invoiced, l.cost_vat_rate, o.currency, l.fx_unit_price
from po_lines l join purchase_orders o on o.id = l.po_id;

create or replace view ledger_lines as
select l.id, l.org_id, l.journal_id, l.line_no, l.account_id, l.department_id, l.fund_id, l.supplier_id, l.customer_id, l.description,
  l.debit, l.credit, l.debit - l.credit as amount,
  j.number, j.date, j.period_id, j.description as journal_description, j.source, j.source_id,
  a.code as account_code, a.name as account_name, a.type as account_type, a.fs_line, a.control,
  p.fy, p.number as period_no, p.name as period_name, l.fx_amount
from journal_lines l join journals j on j.id = l.journal_id left join accounts a on a.id = l.account_id left join periods p on p.id = j.period_id
where j.status = 'posted';
