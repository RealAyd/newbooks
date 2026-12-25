-- NewBooks schema.
--
-- Three guarantees are made here, in the database, so no application bug can break them:
--   1. A posted journal always balances, has at least two lines and sits in an open period.
--   2. A posted journal can never be edited or deleted. Corrections are reversals.
--   3. The audit log is append-only.
--
-- Every money column is an integer number of pence. Every child row carries org_id and points
-- at its parent with (org_id, id), so one organisation's row can never reference another's.

-- The time a record is stamped with. It is always the real time, except while the demonstration data is
-- being written: that sets newbooks.now inside its own transaction, so that its history has believable dates.
create function nb_now() returns timestamptz language sql stable as
$$ select coalesce(nullif(current_setting('newbooks.now', true), '')::timestamptz, now()) $$;

create table organisations (
  id uuid primary key default gen_random_uuid(),
  name text not null, address text, email text,
  company_number text, vat_number text,
  sector text not null default 'business' check (sector in ('business','academy','charity')),
  year_start_month int not null default 4 check (year_start_month between 1 and 12),
  modules text[] not null default '{}',
  settings jsonb not null default '{}',
  created_at timestamptz not null default nb_now()
);

create table users (
  id uuid primary key default gen_random_uuid(),
  email text not null, name text not null, password_hash text not null,
  failed_logins int not null default 0, locked_until timestamptz,
  created_at timestamptz not null default nb_now()
);
create unique index users_email on users (lower(email));

create table sessions (
  token_hash text primary key,
  user_id uuid not null references users(id) on delete cascade,
  org_id uuid references organisations(id) on delete cascade,
  expires_at timestamptz not null
);

create table counters (org_id uuid not null references organisations(id), key text not null, value int not null, primary key (org_id, key));

create table suppliers (
  id uuid primary key default gen_random_uuid(), org_id uuid not null references organisations(id),
  code text not null, name text not null, email text, address text, vat_number text,
  terms_days int not null default 30 check (terms_days between 0 and 365),
  bank_sort_code text, bank_account text, bank_verified boolean not null default false,
  default_account_id uuid, active boolean not null default true,
  created_at timestamptz not null default nb_now(),
  unique (org_id, code), unique (org_id, id)
);

create table customers (
  id uuid primary key default gen_random_uuid(), org_id uuid not null references organisations(id),
  code text not null, name text not null, email text, address text, terms_days int not null default 30,
  chase boolean not null default true, active boolean not null default true,
  unique (org_id, code), unique (org_id, id)
);

create table departments (
  id uuid primary key default gen_random_uuid(), org_id uuid not null references organisations(id),
  code text not null, name text not null, manager_user_id uuid references users(id),
  unique (org_id, code), unique (org_id, id)
);

create table memberships (
  org_id uuid not null references organisations(id), user_id uuid not null references users(id),
  role text not null check (role in ('finance_assistant','management_accountant','finance_manager','finance_director','ceo','practice_accountant','budget_holder','staff','auditor','supplier')),
  department_id uuid, supplier_id uuid,
  approval_limit bigint not null default 0, active boolean not null default true,
  primary key (org_id, user_id),
  foreign key (org_id, department_id) references departments(org_id, id),
  foreign key (org_id, supplier_id) references suppliers(org_id, id),
  check (role <> 'supplier' or supplier_id is not null)
);

create table funds (
  id uuid primary key default gen_random_uuid(), org_id uuid not null references organisations(id),
  code text not null, name text not null, restricted boolean not null default false, purpose text,
  unique (org_id, code), unique (org_id, id)
);

create table accounts (
  id uuid primary key default gen_random_uuid(), org_id uuid not null references organisations(id),
  code text not null, name text not null,
  type text not null check (type in ('asset','liability','equity','income','expense')),
  fs_line text not null,
  control text check (control in ('ar','ap','grni','bank','vat_out','vat_in','vat_hmrc','accruals','prepayments','retained','acc_dep','depreciation','ct_liability','ct_charge','bad_debt','disposal','suspense')),
  ct_treatment text not null default 'allowable' check (ct_treatment in ('allowable','disallowable','depreciation','tax','capital')),
  vat_blocked boolean not null default false, -- input VAT on this kind of cost can never be reclaimed
  active boolean not null default true,
  unique (org_id, code), unique (org_id, id)
);
alter table suppliers add foreign key (org_id, default_account_id) references accounts(org_id, id);

create table periods (
  id uuid primary key default gen_random_uuid(), org_id uuid not null references organisations(id),
  fy int not null, number int not null check (number between 1 and 12), name text not null,
  start_date date not null, end_date date not null,
  status text not null default 'open' check (status in ('open','closed')),
  closed_at timestamptz, closed_by uuid references users(id),
  unique (org_id, fy, number), unique (org_id, id), check (end_date >= start_date)
);
create index periods_dates on periods (org_id, start_date, end_date);

create table journals (
  id uuid primary key default gen_random_uuid(), org_id uuid not null references organisations(id),
  number text not null, date date not null, period_id uuid not null,
  description text not null, source text not null, source_id uuid,
  status text not null default 'draft' check (status in ('draft','pending','posted','rejected')),
  auto_reverse_on date, reversal_of uuid, reversed_by uuid,
  created_by uuid references users(id), created_at timestamptz not null default nb_now(),
  posted_by uuid references users(id), posted_at timestamptz,
  unique (org_id, number), unique (org_id, id),
  foreign key (org_id, period_id) references periods(org_id, id),
  foreign key (org_id, reversal_of) references journals(org_id, id)
);
create index journals_date on journals (org_id, date);
create index journals_source on journals (org_id, source, source_id);

create table journal_lines (
  id uuid primary key default gen_random_uuid(), org_id uuid not null, journal_id uuid not null,
  line_no int not null, account_id uuid not null, department_id uuid, fund_id uuid,
  supplier_id uuid, customer_id uuid, description text not null default '',
  debit bigint not null default 0 check (debit >= 0), credit bigint not null default 0 check (credit >= 0),
  check ((debit = 0) <> (credit = 0)),
  foreign key (org_id, journal_id) references journals(org_id, id),
  foreign key (org_id, account_id) references accounts(org_id, id),
  foreign key (org_id, department_id) references departments(org_id, id),
  foreign key (org_id, fund_id) references funds(org_id, id),
  foreign key (org_id, supplier_id) references suppliers(org_id, id),
  foreign key (org_id, customer_id) references customers(org_id, id)
);
create index jl_journal on journal_lines (journal_id);
create index jl_account on journal_lines (org_id, account_id);

create function nb_journal_guard() returns trigger language plpgsql as $$
declare d bigint; c bigint; n int; p record;
begin
  if tg_op = 'DELETE' then
    if old.status = 'posted' then raise exception 'NB: Journal % is posted and cannot be deleted. Reverse it instead.', old.number; end if;
    return old;
  end if;
  if tg_op = 'INSERT' then
    if new.status = 'posted' then raise exception 'NB: A journal must be created before it is posted.'; end if;
    return new;
  end if;
  if old.status = 'posted' then
    -- The only thing that may change on a posted journal is the pointer to its reversal, once.
    if old.reversed_by is null and new.reversed_by is not null
       and (to_jsonb(new) - 'reversed_by') = (to_jsonb(old) - 'reversed_by') then return new; end if;
    raise exception 'NB: Journal % is posted and cannot be changed. Reverse it instead.', old.number;
  end if;
  if new.status = 'posted' then
    select coalesce(sum(debit),0), coalesce(sum(credit),0), count(*) into d, c, n from journal_lines where journal_id = new.id;
    if n < 2 then raise exception 'NB: Journal % needs at least two lines.', new.number; end if;
    if d <> c then raise exception 'NB: Journal % does not balance: debits % and credits % (pence).', new.number, d, c; end if;
    select * into p from periods where id = new.period_id and org_id = new.org_id for share;
    if new.date < p.start_date or new.date > p.end_date then raise exception 'NB: Journal % is dated outside %.', new.number, p.name; end if;
    if p.status <> 'open' then raise exception 'NB: % is closed. Reopen it or use a later date.', p.name; end if;
  end if;
  return new;
end $$;
create trigger journals_guard before insert or update or delete on journals for each row execute function nb_journal_guard();

create function nb_line_guard() returns trigger language plpgsql as $$
declare s text; j uuid;
begin
  j := case when tg_op = 'DELETE' then old.journal_id else new.journal_id end;
  select status into s from journals where id = j;
  if s = 'posted' then raise exception 'NB: Lines of a posted journal cannot be changed.'; end if;
  if tg_op = 'UPDATE' and old.journal_id <> new.journal_id then raise exception 'NB: Journal lines cannot be moved.'; end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;
create trigger lines_guard before insert or update or delete on journal_lines for each row execute function nb_line_guard();

create table audit_log (
  id bigint generated always as identity primary key, org_id uuid not null references organisations(id),
  at timestamptz not null default nb_now(), user_id uuid references users(id),
  actor text not null check (actor in ('user','system')), actor_name text not null,
  entity_type text not null, entity_id uuid, action text not null, summary text not null, detail jsonb not null default '{}'
);
create index audit_entity on audit_log (org_id, entity_type, entity_id);
create index audit_at on audit_log (org_id, at desc);
create function nb_append_only() returns trigger language plpgsql as $$
begin raise exception 'NB: The audit log is append-only.'; end $$;
create trigger audit_guard before update or delete on audit_log for each row execute function nb_append_only();

create table automation_log (
  id bigint generated always as identity primary key, org_id uuid not null references organisations(id),
  on_date date not null, kind text not null, entity_type text, entity_id uuid, seconds_saved int not null
);
create index automation_date on automation_log (org_id, on_date);

-- Purchasing ---------------------------------------------------------------------------------

create table requisitions (
  id uuid primary key default gen_random_uuid(), org_id uuid not null references organisations(id),
  number text not null, title text not null, justification text, date date not null, needed_by date,
  requester_id uuid not null references users(id), receiver_id uuid references users(id),
  department_id uuid not null, supplier_id uuid not null,
  status text not null default 'draft' check (status in ('draft','submitted','approved','rejected','ordered','cancelled')),
  over_budget boolean not null default false,
  unique (org_id, number), unique (org_id, id),
  foreign key (org_id, department_id) references departments(org_id, id),
  foreign key (org_id, supplier_id) references suppliers(org_id, id)
);
create table requisition_lines (
  id uuid primary key default gen_random_uuid(), org_id uuid not null, requisition_id uuid not null, line_no int not null,
  description text not null, qty numeric(14,3) not null check (qty > 0), unit_price bigint not null check (unit_price >= 0),
  tax_code text not null default 'S', account_id uuid not null, fund_id uuid,
  foreign key (org_id, requisition_id) references requisitions(org_id, id),
  foreign key (org_id, account_id) references accounts(org_id, id),
  foreign key (org_id, fund_id) references funds(org_id, id)
);
create index rl_req on requisition_lines (requisition_id);

create table approvals (
  id uuid primary key default gen_random_uuid(), org_id uuid not null references organisations(id),
  entity_type text not null, entity_id uuid not null, step int not null, reason text not null,
  approver_id uuid references users(id), approver_role text,
  status text not null default 'waiting' check (status in ('waiting','approved','rejected','skipped')),
  decided_by uuid references users(id), decided_at timestamptz, comment text
);
create index approvals_entity on approvals (org_id, entity_type, entity_id);

create table purchase_orders (
  id uuid primary key default gen_random_uuid(), org_id uuid not null references organisations(id),
  number text not null, date date not null, requisition_id uuid, supplier_id uuid not null, department_id uuid not null,
  receiver_id uuid references users(id), title text not null, needed_by date,
  status text not null default 'open' check (status in ('open','part_received','received','closed','cancelled')),
  unique (org_id, number), unique (org_id, id),
  foreign key (org_id, requisition_id) references requisitions(org_id, id),
  foreign key (org_id, supplier_id) references suppliers(org_id, id),
  foreign key (org_id, department_id) references departments(org_id, id)
);
create table po_lines (
  id uuid primary key default gen_random_uuid(), org_id uuid not null, po_id uuid not null, line_no int not null,
  description text not null, qty numeric(14,3) not null check (qty > 0), unit_price bigint not null check (unit_price >= 0),
  tax_code text not null, account_id uuid not null, fund_id uuid,
  unique (org_id, id),
  foreign key (org_id, po_id) references purchase_orders(org_id, id),
  foreign key (org_id, account_id) references accounts(org_id, id),
  foreign key (org_id, fund_id) references funds(org_id, id)
);
create index pol_po on po_lines (po_id);

create table grns (
  id uuid primary key default gen_random_uuid(), org_id uuid not null references organisations(id),
  number text not null, po_id uuid not null, date date not null, received_by uuid references users(id), note text,
  unique (org_id, number), unique (org_id, id),
  foreign key (org_id, po_id) references purchase_orders(org_id, id)
);
create table grn_lines (
  id uuid primary key default gen_random_uuid(), org_id uuid not null, grn_id uuid not null, po_line_id uuid not null,
  qty numeric(14,3) not null check (qty > 0),
  foreign key (org_id, grn_id) references grns(org_id, id),
  foreign key (org_id, po_line_id) references po_lines(org_id, id)
);
create index grnl_pol on grn_lines (po_line_id);

-- Payables -----------------------------------------------------------------------------------

create table vat_returns (
  id uuid primary key default gen_random_uuid(), org_id uuid not null references organisations(id),
  start_date date not null, end_date date not null, boxes jsonb not null, journal_id uuid,
  finalised_at timestamptz not null default nb_now(), finalised_by uuid references users(id),
  unique (org_id, id), unique (org_id, end_date)
);

-- Ledger entries made straight to a VAT account, once they have been declared on a return.
create table vat_return_lines (
  journal_line_id uuid primary key references journal_lines(id), org_id uuid not null, vat_return_id uuid not null,
  foreign key (org_id, vat_return_id) references vat_returns(org_id, id)
);

create table ap_invoices (
  id uuid primary key default gen_random_uuid(), org_id uuid not null references organisations(id),
  number text not null, kind text not null default 'invoice' check (kind in ('invoice','credit_note')),
  supplier_id uuid not null, supplier_ref text not null, invoice_date date not null, due_date date not null, received_date date not null,
  net bigint not null check (net >= 0), vat bigint not null check (vat >= 0), gross bigint not null, paid bigint not null default 0 check (paid >= 0),
  status text not null default 'captured' check (status in ('captured','on_hold','approval','posted','paid','rejected')),
  hold_reason text, disputed boolean not null default false,
  po_id uuid, credits_invoice_id uuid, department_id uuid, source text not null default 'manual', extraction jsonb not null default '{}',
  journal_id uuid, posted_at timestamptz, vat_return_id uuid, opening boolean not null default false, override_reason text, override_by uuid references users(id),
  unique (org_id, number), unique (org_id, id),
  check (gross = net + vat), check (paid <= gross), check (credits_invoice_id is null or kind = 'credit_note'),
  foreign key (org_id, supplier_id) references suppliers(org_id, id),
  foreign key (org_id, po_id) references purchase_orders(org_id, id),
  foreign key (org_id, credits_invoice_id) references ap_invoices(org_id, id),
  foreign key (org_id, department_id) references departments(org_id, id),
  foreign key (org_id, journal_id) references journals(org_id, id),
  foreign key (org_id, vat_return_id) references vat_returns(org_id, id)
);
-- The same supplier cannot have the same invoice number twice unless one was rejected.
create unique index ap_no_duplicates on ap_invoices (org_id, supplier_id, kind, upper(regexp_replace(supplier_ref, '[^A-Za-z0-9]', '', 'g'))) where status <> 'rejected';

create table ap_invoice_lines (
  id uuid primary key default gen_random_uuid(), org_id uuid not null, invoice_id uuid not null, line_no int not null,
  description text not null, qty numeric(14,3) not null, unit_price bigint not null, net bigint not null, vat bigint not null,
  tax_code text not null, account_id uuid not null, department_id uuid, fund_id uuid, po_line_id uuid,
  match_status text not null default 'none' check (match_status in ('none','matched','qty','price','no_receipt','no_line')), match_note text,
  foreign key (org_id, invoice_id) references ap_invoices(org_id, id),
  foreign key (org_id, account_id) references accounts(org_id, id),
  foreign key (org_id, department_id) references departments(org_id, id),
  foreign key (org_id, fund_id) references funds(org_id, id),
  foreign key (org_id, po_line_id) references po_lines(org_id, id)
);
create index apil_inv on ap_invoice_lines (invoice_id);
create index apil_pol on ap_invoice_lines (po_line_id);

create table bank_accounts (
  id uuid primary key default gen_random_uuid(), org_id uuid not null references organisations(id),
  name text not null, sort_code text, account_number text, account_id uuid not null,
  opening_balance bigint not null default 0,
  unique (org_id, id), foreign key (org_id, account_id) references accounts(org_id, id)
);

create table payment_runs (
  id uuid primary key default gen_random_uuid(), org_id uuid not null references organisations(id),
  number text not null, pay_date date not null, bank_account_id uuid not null,
  status text not null default 'proposed' check (status in ('proposed','approved','released','cancelled')),
  prepared_by uuid references users(id), approved_by uuid references users(id), approved_at timestamptz, released_at timestamptz,
  exclusions jsonb not null default '[]',
  unique (org_id, number), unique (org_id, id),
  foreign key (org_id, bank_account_id) references bank_accounts(org_id, id),
  -- Segregation of duties, enforced below the application.
  check (approved_by is null or prepared_by is null or approved_by <> prepared_by)
);
create table payment_run_items (
  id uuid primary key default gen_random_uuid(), org_id uuid not null, run_id uuid not null, invoice_id uuid not null,
  amount bigint not null, included boolean not null default true,
  unique (run_id, invoice_id),
  foreign key (org_id, run_id) references payment_runs(org_id, id),
  foreign key (org_id, invoice_id) references ap_invoices(org_id, id)
);
create table payments (
  id uuid primary key default gen_random_uuid(), org_id uuid not null references organisations(id),
  number text not null, run_id uuid, supplier_id uuid not null, date date not null, amount bigint not null check (amount > 0), journal_id uuid,
  unique (org_id, number), unique (org_id, id),
  foreign key (org_id, run_id) references payment_runs(org_id, id),
  foreign key (org_id, supplier_id) references suppliers(org_id, id),
  foreign key (org_id, journal_id) references journals(org_id, id)
);
create table payment_allocations (
  id uuid primary key default gen_random_uuid(), org_id uuid not null, payment_id uuid not null, invoice_id uuid not null, amount bigint not null,
  foreign key (org_id, payment_id) references payments(org_id, id),
  foreign key (org_id, invoice_id) references ap_invoices(org_id, id)
);
create index pa_inv on payment_allocations (invoice_id);

-- Receivables --------------------------------------------------------------------------------

create table ar_invoices (
  id uuid primary key default gen_random_uuid(), org_id uuid not null references organisations(id),
  number text not null, kind text not null default 'invoice' check (kind in ('invoice','credit_note')),
  customer_id uuid not null, invoice_date date not null, due_date date not null, reference text,
  net bigint not null check (net >= 0), vat bigint not null check (vat >= 0), gross bigint not null, paid bigint not null default 0,
  status text not null default 'draft' check (status in ('draft','issued','paid','written_off')),
  disputed boolean not null default false, dispute_reason text, chase_stage int not null default 0, last_chased date,
  credits_invoice_id uuid, journal_id uuid, vat_return_id uuid, opening boolean not null default false,
  unique (org_id, number), unique (org_id, id), check (gross = net + vat), check (paid between 0 and gross),
  foreign key (org_id, credits_invoice_id) references ar_invoices(org_id, id),
  foreign key (org_id, customer_id) references customers(org_id, id),
  foreign key (org_id, journal_id) references journals(org_id, id),
  foreign key (org_id, vat_return_id) references vat_returns(org_id, id)
);
create table ar_invoice_lines (
  id uuid primary key default gen_random_uuid(), org_id uuid not null, invoice_id uuid not null, line_no int not null,
  description text not null, qty numeric(14,3) not null, unit_price bigint not null, net bigint not null, vat bigint not null, tax_code text not null,
  account_id uuid not null, department_id uuid, fund_id uuid,
  foreign key (org_id, invoice_id) references ar_invoices(org_id, id),
  foreign key (org_id, account_id) references accounts(org_id, id),
  foreign key (org_id, department_id) references departments(org_id, id),
  foreign key (org_id, fund_id) references funds(org_id, id)
);
create index aril_inv on ar_invoice_lines (invoice_id);
create table receipts (
  id uuid primary key default gen_random_uuid(), org_id uuid not null references organisations(id),
  number text not null, customer_id uuid not null, date date not null, amount bigint not null check (amount > 0), allocated bigint not null default 0,
  reference text, journal_id uuid,
  unique (org_id, number), unique (org_id, id), check (allocated between 0 and amount),
  foreign key (org_id, customer_id) references customers(org_id, id),
  foreign key (org_id, journal_id) references journals(org_id, id)
);
-- What settled each sales invoice, and when: a receipt, a credit note or a write-off.
create table ar_allocations (
  id uuid primary key default gen_random_uuid(), org_id uuid not null, invoice_id uuid not null,
  receipt_id uuid, credit_id uuid, write_off_journal_id uuid, amount bigint not null check (amount > 0), date date not null,
  check (num_nonnulls(receipt_id, credit_id, write_off_journal_id) = 1),
  foreign key (org_id, receipt_id) references receipts(org_id, id),
  foreign key (org_id, credit_id) references ar_invoices(org_id, id),
  foreign key (org_id, write_off_journal_id) references journals(org_id, id),
  foreign key (org_id, invoice_id) references ar_invoices(org_id, id)
);
create index ara_invoice on ar_allocations (invoice_id);

-- Banking ------------------------------------------------------------------------------------

create table bank_transactions (
  id uuid primary key default gen_random_uuid(), org_id uuid not null references organisations(id),
  bank_account_id uuid not null, date date not null, description text not null, amount bigint not null check (amount <> 0),
  fingerprint text not null, journal_id uuid, match_note text, matched_at timestamptz,
  suggestion jsonb,
  unique (org_id, bank_account_id, fingerprint), unique (org_id, id),
  foreign key (org_id, bank_account_id) references bank_accounts(org_id, id),
  foreign key (org_id, journal_id) references journals(org_id, id)
);
-- Once per account, not once in all: a transfer between two of our own accounts is one entry with a line on each statement.
create unique index bt_one_journal on bank_transactions (org_id, bank_account_id, journal_id) where journal_id is not null;
create table bank_rules (
  id uuid primary key default gen_random_uuid(), org_id uuid not null references organisations(id),
  contains text not null, account_id uuid not null, department_id uuid, fund_id uuid, note text,
  foreign key (org_id, account_id) references accounts(org_id, id),
  foreign key (org_id, department_id) references departments(org_id, id),
  foreign key (org_id, fund_id) references funds(org_id, id)
);

-- Planning, contracts, assets ----------------------------------------------------------------

create table budgets (
  org_id uuid not null references organisations(id), fy int not null, period_no int not null check (period_no between 1 and 12),
  account_id uuid not null, department_id uuid not null, amount bigint not null,
  primary key (org_id, fy, period_no, account_id, department_id),
  foreign key (org_id, account_id) references accounts(org_id, id),
  foreign key (org_id, department_id) references departments(org_id, id)
);
create table scenarios (
  id uuid primary key default gen_random_uuid(), org_id uuid not null references organisations(id),
  fy int not null, name text not null, base text not null check (base in ('budget','trend')), changes jsonb not null default '[]',
  created_by uuid references users(id), created_at timestamptz not null default nb_now(), unique (org_id, fy, name), unique (org_id, id)
);
create table budget_transfers (
  id uuid primary key default gen_random_uuid(), org_id uuid not null references organisations(id),
  number text not null, fy int not null, period_no int not null, amount bigint not null check (amount > 0), reason text not null,
  from_account_id uuid not null, from_department_id uuid not null, to_account_id uuid not null, to_department_id uuid not null,
  requested_by uuid references users(id), decided_by uuid references users(id),
  status text not null default 'requested' check (status in ('requested','approved','rejected')), date date not null,
  unique (org_id, number),
  foreign key (org_id, from_account_id) references accounts(org_id, id), foreign key (org_id, to_account_id) references accounts(org_id, id),
  foreign key (org_id, from_department_id) references departments(org_id, id), foreign key (org_id, to_department_id) references departments(org_id, id)
);
create table contracts (
  id uuid primary key default gen_random_uuid(), org_id uuid not null references organisations(id),
  number text not null, title text not null, supplier_id uuid not null, owner_id uuid references users(id), department_id uuid,
  start_date date not null, end_date date not null, notice_days int not null default 30, auto_renews boolean not null default false,
  annual_value bigint not null, licences_bought int, licences_used int, usage_checked_on date,
  decision text not null default 'undecided' check (decision in ('undecided','renew','renegotiate','end')), decision_note text, decided_by uuid references users(id),
  notes text,
  unique (org_id, number), unique (org_id, id),
  foreign key (org_id, supplier_id) references suppliers(org_id, id),
  foreign key (org_id, department_id) references departments(org_id, id)
);
create table assets (
  id uuid primary key default gen_random_uuid(), org_id uuid not null references organisations(id),
  number text not null, name text not null, serial text, location text, department_id uuid,
  cost_account_id uuid not null, dep_account_id uuid not null,
  acquired date not null, cost bigint not null check (cost > 0), residual bigint not null default 0, life_months int not null check (life_months > 0),
  accumulated bigint not null default 0, last_verified date, disposed_on date, proceeds bigint, invoice_id uuid,
  unique (org_id, number), unique (org_id, id),
  foreign key (org_id, cost_account_id) references accounts(org_id, id),
  foreign key (org_id, dep_account_id) references accounts(org_id, id),
  foreign key (org_id, department_id) references departments(org_id, id),
  foreign key (org_id, invoice_id) references ap_invoices(org_id, id)
);
create table asset_depreciation (
  org_id uuid not null, asset_id uuid not null, period_id uuid not null, amount bigint not null, journal_id uuid not null,
  primary key (asset_id, period_id),
  foreign key (org_id, asset_id) references assets(org_id, id),
  foreign key (org_id, period_id) references periods(org_id, id),
  foreign key (org_id, journal_id) references journals(org_id, id)
);

-- Work, messages, documents ------------------------------------------------------------------

create table tasks (
  id uuid primary key default gen_random_uuid(), org_id uuid not null references organisations(id),
  kind text not null, title text not null, detail text, entity_type text not null, entity_id uuid not null,
  assignee_id uuid references users(id), assignee_role text,
  status text not null default 'open' check (status in ('open','done','cancelled')),
  priority text not null default 'normal' check (priority in ('normal','high')),
  created_on date not null, due_on date, reminders int not null default 0, last_reminded date, escalated boolean not null default false,
  done_at timestamptz, done_by uuid references users(id)
);
create unique index tasks_one_open on tasks (org_id, kind, entity_id) where status = 'open';
create index tasks_open on tasks (org_id, status, assignee_id);

create table messages (
  id uuid primary key default gen_random_uuid(), org_id uuid not null references organisations(id),
  direction text not null check (direction in ('in','out')), kind text not null,
  from_addr text, to_addr text, subject text not null, body text not null,
  status text not null check (status in ('received','draft','queued','sent','failed','discarded')),
  entity_type text, entity_id uuid, supplier_id uuid, customer_id uuid, in_reply_to uuid references messages(id),
  prepared_by text not null default 'system', created_at timestamptz not null default nb_now(), on_date date not null, sent_at timestamptz, error text,
  foreign key (org_id, supplier_id) references suppliers(org_id, id),
  foreign key (org_id, customer_id) references customers(org_id, id)
);
create index messages_entity on messages (org_id, entity_type, entity_id);

create table documents (
  id uuid primary key default gen_random_uuid(), org_id uuid not null references organisations(id),
  filename text not null, mime text not null, size int not null, sha256 text not null, content bytea not null, text_content text not null default '',
  -- What was read from an invoice, before any checks. Kept so that a document is never read twice.
  reading jsonb,
  uploaded_by uuid references users(id), uploaded_at timestamptz not null default nb_now(), on_date date not null,
  unique (org_id, id)
);
create table document_links (
  org_id uuid not null, document_id uuid not null, entity_type text not null, entity_id uuid not null,
  primary key (document_id, entity_type, entity_id),
  foreign key (org_id, document_id) references documents(org_id, id)
);
create index doc_links_entity on document_links (org_id, entity_type, entity_id);

-- Audit, migration, education, packs, assistant ----------------------------------------------

create table audit_requests (
  id uuid primary key default gen_random_uuid(), org_id uuid not null references organisations(id),
  number text not null, title text not null, detail text, entity_type text, entity_id uuid,
  requested_by uuid references users(id), date date not null, status text not null default 'open' check (status in ('open','answered','closed')),
  response text, answered_by uuid references users(id), answered_at timestamptz,
  unique (org_id, number)
);
create table migrations_in (
  id uuid primary key default gen_random_uuid(), org_id uuid not null references organisations(id),
  name text not null, source_system text not null, cutover date not null,
  status text not null default 'preparing' check (status in ('preparing','rehearsed','committed')),
  mapping jsonb not null default '{}', last_report jsonb, rehearsals int not null default 0, committed_at timestamptz,
  created_by uuid references users(id), unique (org_id, id)
);
create table migration_files (
  id uuid primary key default gen_random_uuid(), org_id uuid not null, migration_id uuid not null,
  kind text not null, filename text not null, rows jsonb not null, uploaded_at timestamptz not null default nb_now(),
  unique (migration_id, kind), foreign key (org_id, migration_id) references migrations_in(org_id, id)
);
-- Transactions from the previous system. Read-only history: searchable, and never part of this ledger.
create table archive_lines (
  id bigint generated always as identity primary key, org_id uuid not null, migration_id uuid not null,
  date date not null, reference text not null, account text not null, party text, description text not null, amount bigint not null,
  foreign key (org_id, migration_id) references migrations_in(org_id, id)
);
create index archive_org on archive_lines (org_id, date);
create table bursary_awards (
  id uuid primary key default gen_random_uuid(), org_id uuid not null references organisations(id),
  number text not null, student_ref text not null, category text not null check (category in ('discretionary','vulnerable')),
  academic_year text not null, assessed_need bigint not null check (assessed_need > 0), assessment text not null,
  award bigint not null check (award > 0), fund_id uuid not null, status text not null default 'assessed' check (status in ('assessed','approved','rejected')),
  assessed_by uuid references users(id), approved_by uuid references users(id), date date not null, journal_id uuid,
  unique (org_id, number), check (award <= assessed_need), check (approved_by is null or approved_by <> assessed_by),
  foreign key (org_id, fund_id) references funds(org_id, id),
  foreign key (org_id, journal_id) references journals(org_id, id)
);
create table pack_notes (org_id uuid not null references organisations(id), period_id uuid not null, section text not null, body text not null, updated_by uuid references users(id), primary key (org_id, period_id, section));
create table assistant_turns (
  id uuid primary key default gen_random_uuid(), org_id uuid not null references organisations(id), user_id uuid not null references users(id),
  question text not null, answer jsonb not null, engine text not null, at timestamptz not null default clock_timestamp()
);
create index assistant_user on assistant_turns (org_id, user_id, at);

-- Derived positions. Quantities and balances are always calculated, never stored twice. ------

create view po_line_position as
select l.org_id, l.id as po_line_id, l.po_id, l.line_no, l.description, l.qty, l.unit_price, l.tax_code, l.account_id, l.fund_id,
  o.number as po_number, o.date as po_date, o.supplier_id, o.department_id, o.status as po_status,
  coalesce((select sum(g.qty) from grn_lines g where g.po_line_id = l.id), 0) as received,
  coalesce((select sum(case when i.kind = 'credit_note' then -il.qty else il.qty end) from ap_invoice_lines il join ap_invoices i on i.id = il.invoice_id
    where il.po_line_id = l.id and i.status in ('posted','paid')), 0) as invoiced
from po_lines l join purchase_orders o on o.id = l.po_id;

create view ledger_lines as
select l.id, l.org_id, l.journal_id, l.line_no, l.account_id, l.department_id, l.fund_id, l.supplier_id, l.customer_id, l.description,
  l.debit, l.credit, l.debit - l.credit as amount,
  j.number, j.date, j.period_id, j.description as journal_description, j.source, j.source_id,
  a.code as account_code, a.name as account_name, a.type as account_type, a.fs_line, a.control,
  p.fy, p.number as period_no, p.name as period_name
from journal_lines l join journals j on j.id = l.journal_id join accounts a on a.id = l.account_id join periods p on p.id = j.period_id
where j.status = 'posted';
