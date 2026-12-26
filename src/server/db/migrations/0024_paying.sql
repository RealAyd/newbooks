-- Making payments: the file each bank takes in, one amount for a whole run, and payments started from here and agreed at the bank.

-- Which file an account's bank takes, whether a run leaves it as one amount, and the number that Bacs knows its owner by.
alter table bank_accounts add column pay_file text not null default 'list' check (pay_file in ('list','natwest','santander','hsbc','bacs')), add column pay_as_one boolean not null default false, add column service_user text check (service_user ~ '^\d{6}$');

-- The last file made for a run, who made it, and how the bank will show it. as_one is null until a file or a payment has settled it.
alter table payment_runs add column as_one boolean, add column files int not null default 0, add column filed_at timestamptz, add column filed_by uuid references users(id), add column arrives_on date;
alter table pay_runs add column as_one boolean, add column files int not null default 0, add column filed_at timestamptz, add column filed_by uuid references users(id), add column arrives_on date;

-- A payment to one supplier that somebody agrees at the bank itself. What was asked is kept word for word, because asking again with the
-- same key and the same words is how a payment is never made twice.
create table bank_payments (
  id uuid primary key default gen_random_uuid(), org_id uuid not null references organisations(id), run_id uuid not null, supplier_id uuid not null,
  amount bigint not null check (amount > 0), to_name text not null, to_sort_code text not null, to_account text not null, reference text not null,
  practice boolean not null, idempotency uuid not null, asked jsonb not null, their_id text,
  -- asking: not known to have arrived. waiting: nobody has agreed it. agreed: the bank has it. sent: the bank has made it. failed: it won't be made.
  status text not null default 'asking' check (status in ('asking','waiting','agreed','sent','failed')),
  reason text, problem text, from_sort_code text, from_account text, payment_id uuid,
  started_by uuid references users(id), started_at timestamptz not null default nb_now(), looked_at timestamptz, settled_at timestamptz,
  unique (org_id, id), unique (org_id, their_id),
  foreign key (org_id, run_id) references payment_runs(org_id, id), foreign key (org_id, supplier_id) references suppliers(org_id, id), foreign key (org_id, payment_id) references payments(org_id, id),
  check (status = 'asking' or status = 'failed' or their_id is not null)
);
create unique index bank_payments_one on bank_payments (run_id, supplier_id) where status <> 'failed';
create index bank_payments_open on bank_payments (org_id) where status in ('asking','waiting','agreed') or (status = 'sent' and payment_id is null);
create function nb_bank_payment_guard() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'NB: A payment set up at the bank is kept, whatever became of it.'; end if;
  if (new.org_id, new.run_id, new.supplier_id, new.amount, new.to_name, new.to_sort_code, new.to_account, new.reference, new.idempotency, new.asked) is distinct from (old.org_id, old.run_id, old.supplier_id, old.amount, old.to_name, old.to_sort_code, old.to_account, old.reference, old.idempotency, old.asked)
    or (old.their_id is not null and new.their_id is distinct from old.their_id) or (old.payment_id is not null and new.payment_id is distinct from old.payment_id) then raise exception 'NB: What was asked of the bank cannot be changed.'; end if;
  if old.status in ('sent','failed') and new.status <> old.status then raise exception 'NB: The bank has already settled this payment.'; end if;
  return new;
end $$;
create trigger bank_payments_guard before update or delete on bank_payments for each row execute function nb_bank_payment_guard();

-- Making a file for an approved pay run changes nothing that people were paid, so it can be noted on the run.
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
  return new;
end $$;
