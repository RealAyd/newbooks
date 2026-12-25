-- Costs and sales that cover later months. The part for later waits in prepayments, or in deferred income for a sale,
-- and moves to its own month when that month is closed.
alter table accounts drop constraint accounts_control_check;
alter table accounts add constraint accounts_control_check check (control in ('ar','ap','grni','bank','vat_out','vat_in','vat_hmrc','accruals','prepayments','deferred','retained','acc_dep','depreciation','ct_liability','ct_charge','bad_debt','disposal','suspense'));
update accounts set control = 'deferred', active = true where code = '2130' and type = 'liability' and control is null;

-- The days a line is for, read from its own words. A line that somebody decided to leave in one month isn't suggested again.
alter table ap_invoice_lines add column covers_from date, add column covers_to date, add column kept_whole boolean not null default false, add constraint apil_org unique (org_id, id),
  add constraint apil_covers check ((covers_from is null) = (covers_to is null) and covers_to >= covers_from);
alter table ar_invoice_lines add column covers_from date, add column covers_to date, add column kept_whole boolean not null default false, add constraint aril_org unique (org_id, id),
  add constraint aril_covers check ((covers_from is null) = (covers_to is null) and covers_to >= covers_from);
create index apil_later on ap_invoice_lines (org_id, covers_to) where covers_to is not null;
create index aril_later on ar_invoice_lines (org_id, covers_to) where covers_to is not null;

create table deferrals (
  id uuid primary key default gen_random_uuid(), org_id uuid not null references organisations(id),
  kind text not null check (kind in ('cost','income')), description text not null,
  bill_line_id uuid unique, sale_line_id uuid unique, supplier_id uuid, customer_id uuid,
  account_id uuid not null, department_id uuid, fund_id uuid,
  amount bigint not null check (amount > 0), starts date not null, ends date not null,
  posted_on date not null,                                    -- when the amount went into the ledger
  opening bigint not null default 0 check (opening >= 0),     -- what was already waiting on that day
  stopped_on date, stopped_why text,
  created_by uuid references users(id), created_at timestamptz not null default nb_now(),
  unique (org_id, id),
  check (ends >= starts), check (bill_line_id is null or kind = 'cost'), check (sale_line_id is null or kind = 'income'), check ((stopped_on is null) = (stopped_why is null)),
  foreign key (org_id, bill_line_id) references ap_invoice_lines(org_id, id),
  foreign key (org_id, sale_line_id) references ar_invoice_lines(org_id, id),
  foreign key (org_id, supplier_id) references suppliers(org_id, id),
  foreign key (org_id, customer_id) references customers(org_id, id),
  foreign key (org_id, account_id) references accounts(org_id, id),
  foreign key (org_id, department_id) references departments(org_id, id),
  foreign key (org_id, fund_id) references funds(org_id, id)
);
create index deferrals_ends on deferrals (org_id, ends);

create table deferral_entries (
  org_id uuid not null, deferral_id uuid not null, journal_id uuid not null, period_id uuid not null,
  amount bigint not null check (amount <> 0),                 -- above zero was put aside for later, below zero was used
  primary key (deferral_id, journal_id),
  foreign key (org_id, deferral_id) references deferrals(org_id, id),
  foreign key (org_id, journal_id) references journals(org_id, id),
  foreign key (org_id, period_id) references periods(org_id, id)
);
