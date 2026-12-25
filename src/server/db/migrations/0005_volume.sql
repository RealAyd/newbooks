-- Years of records should not make NewBooks slow. This adds daily totals for the ledger and the indexes that long lists need.

-- What was posted to each account, department and fund on each day. The database adds to it in the same step that posts
-- a journal, and nothing else can write to it. A posted journal never changes, so a total never has to be corrected.
create table ledger_days (
  org_id uuid not null references organisations(id), date date not null, period_id uuid not null,
  account_id uuid not null, department_id uuid, fund_id uuid, debit bigint not null, credit bigint not null,
  unique nulls not distinct (org_id, account_id, date, department_id, fund_id),
  foreign key (org_id, period_id) references periods(org_id, id),
  foreign key (org_id, account_id) references accounts(org_id, id),
  foreign key (org_id, department_id) references departments(org_id, id),
  foreign key (org_id, fund_id) references funds(org_id, id)
);
create index ledger_days_date on ledger_days (org_id, date);
insert into ledger_days (org_id, date, period_id, account_id, department_id, fund_id, debit, credit)
  select l.org_id, j.date, j.period_id, l.account_id, l.department_id, l.fund_id, sum(l.debit), sum(l.credit)
  from journal_lines l join journals j on j.id = l.journal_id where j.status = 'posted' group by 1, 2, 3, 4, 5, 6;

create function nb_add_to_days() returns trigger language plpgsql as $$
begin
  insert into ledger_days (org_id, date, period_id, account_id, department_id, fund_id, debit, credit)
    select new.org_id, new.date, new.period_id, l.account_id, l.department_id, l.fund_id, sum(l.debit), sum(l.credit)
    from journal_lines l where l.journal_id = new.id group by l.account_id, l.department_id, l.fund_id order by 4, 5, 6
  on conflict (org_id, account_id, date, department_id, fund_id)
    do update set debit = ledger_days.debit + excluded.debit, credit = ledger_days.credit + excluded.credit;
  return null;
end $$;
create trigger journals_total after update of status on journals for each row
  when (new.status = 'posted' and old.status is distinct from 'posted') execute function nb_add_to_days();

create function nb_days_guard() returns trigger language plpgsql as $$
begin
  -- Depth 1 is somebody writing to the table. Depth 2 is the trigger above, posting a journal.
  if pg_trigger_depth() < 2 then raise exception 'NB: Ledger totals are kept by posting journals and cannot be changed.'; end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;
create trigger days_guard before insert or update or delete on ledger_days for each row execute function nb_days_guard();

-- The same column names as ledger_lines, for questions about totals rather than transactions.
create view ledger_totals as
select d.org_id, d.date, d.period_id, d.account_id, d.department_id, d.fund_id, d.debit, d.credit, d.debit - d.credit as amount,
  a.code as account_code, a.name as account_name, a.type as account_type, a.fs_line, a.control,
  p.fy, p.number as period_no, p.name as period_name
from ledger_days d join accounts a on a.id = d.account_id join periods p on p.id = d.period_id;

-- The same as po_line_position, for questions about every order at once. That one is quicker for a single order.
create view po_line_positions as
select l.org_id, l.id as po_line_id, l.po_id, l.line_no, l.description, l.qty, l.unit_price, l.tax_code, l.account_id, l.fund_id,
  o.number as po_number, o.date as po_date, o.supplier_id, o.department_id, o.status as po_status, coalesce(g.qty, 0) as received, coalesce(b.qty, 0) as invoiced
from po_lines l join purchase_orders o on o.id = l.po_id
  left join (select org_id, po_line_id, sum(qty) as qty from grn_lines group by org_id, po_line_id) g on g.org_id = l.org_id and g.po_line_id = l.id
  left join (select il.org_id, il.po_line_id, sum(case when i.kind = 'credit_note' then -il.qty else il.qty end) as qty from ap_invoice_lines il join ap_invoices i on i.id = il.invoice_id
    where il.po_line_id is not null and i.status in ('posted','paid') group by il.org_id, il.po_line_id) b on b.org_id = l.org_id and b.po_line_id = l.id;

-- An account and its month are only read when a question asks for them, so leaving them out costs nothing.
create or replace view ledger_lines as
select l.id, l.org_id, l.journal_id, l.line_no, l.account_id, l.department_id, l.fund_id, l.supplier_id, l.customer_id, l.description,
  l.debit, l.credit, l.debit - l.credit as amount,
  j.number, j.date, j.period_id, j.description as journal_description, j.source, j.source_id,
  a.code as account_code, a.name as account_name, a.type as account_type, a.fs_line, a.control,
  p.fy, p.number as period_no, p.name as period_name
from journal_lines l join journals j on j.id = l.journal_id left join accounts a on a.id = l.account_id left join periods p on p.id = j.period_id
where j.status = 'posted';

-- What is still open, which stays short while everything else grows.
create index ap_open on ap_invoices (org_id) where paid < gross;
create index ar_open on ar_invoices (org_id) where paid < gross;
create index receipts_open on receipts (org_id) where allocated < amount;
-- What settled an item, found from either side.
create index ara_date on ar_allocations (org_id, date);
create index ara_receipt on ar_allocations (receipt_id) where receipt_id is not null;
create index ara_credit on ar_allocations (credit_id) where credit_id is not null;
create index pa_payment on payment_allocations (payment_id);
create index payments_journal on payments (journal_id);
create index receipts_journal on receipts (journal_id);
-- VAT not declared yet, usually the newest quarter.
create index ap_undeclared on ap_invoices (org_id, invoice_date) where vat_return_id is null and not opening;
create index ar_undeclared on ar_invoices (org_id, invoice_date) where vat_return_id is null and not opening;
-- One supplier's or customer's history, newest first.
create index ap_supplier on ap_invoices (supplier_id, invoice_date);
create index ar_customer on ar_invoices (customer_id, invoice_date);
create index ap_order on ap_invoices (po_id) where po_id is not null;
