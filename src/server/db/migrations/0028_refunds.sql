-- Money that went back the way it came: to a customer who paid too much or was credited after paying, or from a supplier who owed some
-- back. It is recorded once it has moved, like a receipt. NewBooks never sends it.
create table refunds (
  id uuid primary key default gen_random_uuid(), org_id uuid not null references organisations(id), number text not null,
  customer_id uuid, supplier_id uuid, bank_account_id uuid not null, date date not null,
  -- What it was worth at the bank, in pounds, and how much it was in the currency of what it settled when that isn't pounds.
  amount bigint not null check (amount > 0), currency char(3) not null default 'GBP', fx_amount bigint check (fx_amount > 0), reference text,
  journal_id uuid, cancelled_on date, cancel_journal_id uuid, cancel_reason text,
  unique (org_id, number), unique (org_id, id), check (num_nonnulls(customer_id, supplier_id) = 1), check ((currency = 'GBP') = (fx_amount is null)), check ((cancelled_on is null) = (cancel_journal_id is null)),
  foreign key (org_id, customer_id) references customers(org_id, id), foreign key (org_id, supplier_id) references suppliers(org_id, id), foreign key (org_id, bank_account_id) references bank_accounts(org_id, id),
  foreign key (org_id, journal_id) references journals(org_id, id), foreign key (org_id, cancel_journal_id) references journals(org_id, id)
);
create index refunds_customer on refunds (customer_id, date) where customer_id is not null;
create index refunds_supplier on refunds (supplier_id, date) where supplier_id is not null;
create index refunds_journal on refunds (journal_id);
create index refunds_cancelled on refunds (org_id, cancelled_on) where cancelled_on is not null;

-- What was owed back, and how much of it this paid: something a customer paid, a credit note to them, or a credit note from a supplier.
-- amount is what that loses in pounds. date is when it does, which is later than the money when the credit note came after it.
create table refund_lines (
  id uuid primary key default gen_random_uuid(), org_id uuid not null, refund_id uuid not null, receipt_id uuid, sale_id uuid, bill_id uuid,
  amount bigint not null check (amount >= 0), fx_amount bigint check (fx_amount > 0), date date not null,
  check (num_nonnulls(receipt_id, sale_id, bill_id) = 1), check (amount > 0 or fx_amount is not null),
  foreign key (org_id, refund_id) references refunds(org_id, id), foreign key (org_id, receipt_id) references receipts(org_id, id),
  foreign key (org_id, sale_id) references ar_invoices(org_id, id), foreign key (org_id, bill_id) references ap_invoices(org_id, id)
);
create index refund_lines_refund on refund_lines (refund_id);
create index refund_lines_date on refund_lines (org_id, date);
create index refund_lines_receipt on refund_lines (receipt_id) where receipt_id is not null;
create index refund_lines_sale on refund_lines (sale_id) where sale_id is not null;
create index refund_lines_bill on refund_lines (bill_id) where bill_id is not null;

create function nb_refund_guard() returns trigger language plpgsql as $$
declare free text[] := array['journal_id','cancelled_on','cancel_journal_id','cancel_reason'];
begin
  if tg_op = 'DELETE' then raise exception 'NB: Money that was paid back is kept on record. Undo it instead.'; end if;
  if (to_jsonb(new) - free) <> (to_jsonb(old) - free) or old.cancelled_on is not null or (old.journal_id is not null and new.journal_id is distinct from old.journal_id) then raise exception 'NB: % cannot be changed. Undo it and record it again.', old.number; end if;
  return new;
end $$;
create trigger refunds_guard before update or delete on refunds for each row execute function nb_refund_guard();

-- Each one settles something that is owed back, belonging to whoever it was paid to or came from, in its own currency.
create function nb_refund_line_guard() returns trigger language plpgsql as $$
declare r refunds; whose uuid; cur text; fine boolean;
begin
  if tg_op <> 'INSERT' then raise exception 'NB: What was paid back cannot be changed. Undo it and record it again.'; end if;
  select * into r from refunds where id = new.refund_id;
  if new.receipt_id is not null then select customer_id, currency, cancelled_on is null into whose, cur, fine from receipts where id = new.receipt_id;
  elsif new.sale_id is not null then select customer_id, currency, kind = 'credit_note' and status <> 'draft' into whose, cur, fine from ar_invoices where id = new.sale_id;
  else select supplier_id, currency, kind = 'credit_note' and status in ('posted','paid') into whose, cur, fine from ap_invoices where id = new.bill_id; end if;
  if not fine or cur <> r.currency or whose is distinct from (case when new.bill_id is null then r.customer_id else r.supplier_id end) or (new.fx_amount is null) <> (r.fx_amount is null) then raise exception 'NB: % can only settle what is owed back to or by the same person, in the same currency.', r.number; end if;
  return new;
end $$;
create trigger refund_lines_guard before insert or update or delete on refund_lines for each row execute function nb_refund_line_guard();
