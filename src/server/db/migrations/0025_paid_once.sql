-- Money that leaves twice can't be put right by the books, so the database keeps these rules as well as the program.

-- Where each supplier was to be paid when a run was approved. The run pays them there and nowhere else.
create table payment_run_payees (
  org_id uuid not null references organisations(id), run_id uuid not null, supplier_id uuid not null,
  sort_code text, account text, iban text, bic text,
  primary key (run_id, supplier_id),
  foreign key (org_id, run_id) references payment_runs(org_id, id), foreign key (org_id, supplier_id) references suppliers(org_id, id),
  check (iban is not null or (sort_code is not null and account is not null))
);
-- A run that is waiting to be paid already goes to the details that have been checked.
insert into payment_run_payees (org_id, run_id, supplier_id, sort_code, account, iban, bic)
  select distinct r.org_id, r.id, s.id, s.bank_sort_code, s.bank_account, s.bank_iban, s.bank_bic
  from payment_runs r join payment_run_items x on x.run_id = r.id and x.included join ap_invoices i on i.id = x.invoice_id join suppliers s on s.id = i.supplier_id
  where r.status = 'approved' and s.bank_verified and (s.bank_iban is not null or (s.bank_sort_code is not null and s.bank_account is not null));

create function nb_run_payee_guard() returns trigger language plpgsql as $$
begin
  if tg_op <> 'INSERT' then raise exception 'NB: The accounts that a payment run was approved to pay cannot be changed.'; end if;
  if (select status from payment_runs where id = new.run_id) <> 'proposed' then raise exception 'NB: The accounts that a payment run pays are settled when it is approved.'; end if;
  return new;
end $$;
create trigger payment_run_payees_guard before insert or update or delete on payment_run_payees for each row execute function nb_run_payee_guard();

-- A bill is in one run at a time, for all that is owed on it, and nothing joins a run that has been approved.
create function nb_run_item_guard() returns trigger language plpgsql as $$
declare run payment_runs; bill ap_invoices; other text;
begin
  if tg_op = 'DELETE' then raise exception 'NB: What was in a payment run is kept. Take it out instead.'; end if;
  if tg_op = 'UPDATE' and (new.org_id, new.run_id, new.invoice_id, new.amount, new.fx_amount) is distinct from (old.org_id, old.run_id, old.invoice_id, old.amount, old.fx_amount) then raise exception 'NB: What a payment run pays cannot be changed. Take the bill out instead.'; end if;
  if new.included and (tg_op = 'INSERT' or not old.included) then
    select * into run from payment_runs where id = new.run_id;
    select * into bill from ap_invoices where id = new.invoice_id for update;
    if run.status <> 'proposed' then raise exception 'NB: % has been %, so nothing can be added to it.', run.number, run.status; end if;
    if bill.status <> 'posted' or bill.gross - bill.paid <> abs(new.amount) then raise exception 'NB: % is not waiting to be paid this amount.', bill.number; end if;
    select o.number into other from payment_run_items x join payment_runs o on o.id = x.run_id where x.invoice_id = new.invoice_id and x.included and x.run_id <> new.run_id and o.status in ('proposed','approved') limit 1;
    if other is not null then raise exception 'NB: % is already in another payment run, %.', bill.number, other; end if;
  end if;
  return new;
end $$;
create trigger payment_run_items_guard before insert or update or delete on payment_run_items for each row execute function nb_run_item_guard();

create function nb_run_guard() returns trigger language plpgsql as $$
declare bad text;
begin
  if tg_op = 'DELETE' then raise exception 'NB: Payment runs are kept. Cancel it instead.'; end if;
  if new.status = old.status then return new; end if;
  if (old.status, new.status) not in (('proposed','approved'),('proposed','cancelled'),('approved','released'),('approved','cancelled')) then raise exception 'NB: % cannot go from % to %.', old.number, old.status, new.status; end if;
  if new.status = 'approved' then
    select i.number into bad from payment_run_items x join ap_invoices i on i.id = x.invoice_id where x.run_id = new.id and x.included and (i.status <> 'posted' or i.disputed or i.gross - i.paid <> abs(x.amount)
      or exists (select 1 from payment_run_items y join payment_runs o on o.id = y.run_id where y.invoice_id = x.invoice_id and y.included and y.run_id <> x.run_id and o.status in ('proposed','approved'))) limit 1;
    if bad is not null then raise exception 'NB: % can no longer be paid from %, so it has to come out first.', bad, new.number; end if;
    if exists (select 1 from payment_run_items x join ap_invoices i on i.id = x.invoice_id where x.run_id = new.id and x.included and not exists (select 1 from payment_run_payees p where p.run_id = x.run_id and p.supplier_id = i.supplier_id)) then raise exception 'NB: % needs the account of everybody it pays.', new.number; end if;
  end if;
  if new.status = 'cancelled' and exists (select 1 from payments where run_id = new.id and cancelled_on is null) then raise exception 'NB: Some of % has been paid, so it cannot be cancelled.', new.number; end if;
  return new;
end $$;
create trigger payment_runs_guard before update or delete on payment_runs for each row execute function nb_run_guard();

-- The same for people's pay. What the bank sent back is a payment below nothing, so somebody whose pay came back hasn't been paid.
create or replace function nb_pay_run_guard() returns trigger language plpgsql as $$
declare free text[] := array['status','paid_on','cancelled_why','bank_account_id','as_one','files','filed_at','filed_by','arrives_on'];
begin
  if tg_op = 'DELETE' then raise exception 'NB: Pay runs are kept. Cancel it instead.'; end if;
  if old.status in ('approved','paid','cancelled') and (to_jsonb(new) - free) <> (to_jsonb(old) - free) then
    raise exception 'NB: % has been approved, so it cannot be changed.', old.number;
  end if;
  if (old.status, new.status) in (('approved','draft'),('approved','submitted'),('paid','draft'),('paid','submitted'),('paid','cancelled'),('cancelled','draft'),('cancelled','submitted'),('cancelled','approved'),('cancelled','paid')) then
    raise exception 'NB: % cannot go from % to %.', old.number, old.status, new.status;
  end if;
  if new.status = 'cancelled' and old.status <> 'cancelled' and exists (select 1 from pay_payments p where p.run_id = new.id and p.cancelled_on is null group by p.employee_id having sum(p.amount) > 0) then
    raise exception 'NB: Some of % has been paid, so it cannot be cancelled.', new.number;
  end if;
  return new;
end $$;
