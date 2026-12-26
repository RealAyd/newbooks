-- Stock: things that are bought to be sold or used up, held at what they cost. The ledger has one account for what all of it cost,
-- and the list of items here says what that is made of. Every movement changes both in the same change, so they never differ.
alter table accounts drop constraint accounts_control_check;
alter table accounts add constraint accounts_control_check check (control in ('ar','ap','grni','bank','vat_out','vat_in','vat_hmrc','accruals','prepayments','deferred','retained','acc_dep','depreciation','ct_liability','ct_charge','bad_debt','disposal','suspense',
  'wages','paye','pensions','pay_other','salaries','employer_ni','employer_pension','stock','stock_cost','stock_adjust'));

create table stock_items (
  id uuid primary key default gen_random_uuid(), org_id uuid not null references organisations(id),
  code text not null, name text not null, unit text not null default 'each',
  -- How many are held, and what they cost in all. The cost of one is the second divided by the first: the average of what was paid.
  on_hand numeric(14,3) not null default 0 check (on_hand >= 0), value bigint not null default 0 check (value >= 0),
  -- What is left of write-downs on the stock that is held. It leaves with the stock, and a write-down can be taken back as far as this.
  written_down bigint not null default 0 check (written_down >= 0),
  -- When what is held and on order falls below reorder_at, more is asked for: reorder_qty of them, from the usual supplier.
  reorder_at numeric(14,3) check (reorder_at >= 0), reorder_qty numeric(14,3) check (reorder_qty > 0), supplier_id uuid, buy_price bigint check (buy_price >= 0),
  -- What it is sold for, and where the income goes, to fill in a sales invoice.
  sell_price bigint check (sell_price >= 0), tax_code text not null default 'S', income_account_id uuid, department_id uuid,
  active boolean not null default true, created_at timestamptz not null default nb_now(),
  unique (org_id, code), unique (org_id, id),
  -- Nothing held is worth nothing.
  check (on_hand > 0 or (value = 0 and written_down = 0)),
  foreign key (org_id, supplier_id) references suppliers(org_id, id),
  foreign key (org_id, income_account_id) references accounts(org_id, id),
  foreign key (org_id, department_id) references departments(org_id, id)
);

-- Everything that ever changed what is held or what it cost. An item's two figures are the sums of these.
create table stock_moves (
  id bigint generated always as identity primary key, org_id uuid not null, item_id uuid not null,
  date date not null, kind text not null check (kind in ('opening','receipt','price','issue','return','adjust','count')),
  qty numeric(14,3) not null, value bigint not null,
  -- What caused it, and the entry in the ledger that carries the same amount.
  source text, source_id uuid, journal_id uuid, note text,
  at timestamptz not null default nb_now(), by uuid references users(id),
  foreign key (org_id, item_id) references stock_items(org_id, id),
  foreign key (org_id, journal_id) references journals(org_id, id)
);
create index stock_moves_item on stock_moves (org_id, item_id, id);
create index stock_moves_source on stock_moves (org_id, source, source_id);
create function stock_moves_stay() returns trigger language plpgsql as $$
begin raise exception 'NB: A stock movement can''t be changed or removed. Record another that puts it right.'; end $$;
create trigger stock_moves_stay before update or delete on stock_moves for each row execute function stock_moves_stay();

-- A count: what NewBooks expected of each item when the count began, and what somebody found.
create table stock_counts (
  id uuid primary key default gen_random_uuid(), org_id uuid not null references organisations(id),
  number text not null, date date not null, status text not null default 'open' check (status in ('open','posted','cancelled')),
  note text, started_by uuid references users(id), started_at timestamptz not null default nb_now(), posted_by uuid references users(id), posted_at timestamptz, journal_id uuid,
  unique (org_id, number), unique (org_id, id)
);
create table stock_count_lines (
  org_id uuid not null, count_id uuid not null, item_id uuid not null,
  expected numeric(14,3) not null, counted numeric(14,3) check (counted >= 0),
  primary key (count_id, item_id),
  foreign key (org_id, count_id) references stock_counts(org_id, id),
  foreign key (org_id, item_id) references stock_items(org_id, id)
);
create unique index stock_counts_one_open on stock_counts (org_id) where status = 'open';

-- A line of a request, an order or a sales invoice can be for an item of stock.
alter table requisition_lines add column item_id uuid, add foreign key (org_id, item_id) references stock_items(org_id, id);
alter table po_lines add column item_id uuid, add foreign key (org_id, item_id) references stock_items(org_id, id);
alter table ar_invoice_lines add column item_id uuid, add foreign key (org_id, item_id) references stock_items(org_id, id);
