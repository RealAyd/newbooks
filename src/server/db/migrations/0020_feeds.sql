-- Bank accounts that a bank lets NewBooks read, through a provider that is authorised to, and where each one's lines go.
create table bank_feeds (
  id uuid primary key default gen_random_uuid(), org_id uuid not null references organisations(id),
  connection_id uuid not null,                                -- the agreement it came with
  their_id text not null,                                     -- what the provider calls the account
  name text not null, kind text not null, currency text not null, sort_code text, account_number text,
  bank_account_id uuid,                                       -- which of the organisation's bank accounts it is, once somebody has said
  ignored boolean not null default false,                     -- somebody said it isn't one that is kept here
  from_day date,                                              -- lines are wanted from this day on
  fetched_at timestamptz, fetched_to date,                    -- when lines were last fetched, and up to which day
  balance bigint, balance_at timestamptz,                     -- what the bank last said was in the account
  problem text, failing_since date,                           -- what went wrong the last time, and since when nothing has come
  differs_since date,                                         -- since when the bank's balance and the lines here haven't agreed
  unique (org_id, id), unique (org_id, connection_id, their_id),
  foreign key (org_id, connection_id) references connections(org_id, id),
  foreign key (org_id, bank_account_id) references bank_accounts(org_id, id),
  check (not (ignored and bank_account_id is not null)), check ((bank_account_id is null) = (from_day is null))
);
-- Each of the organisation's bank accounts is fed by one account at the bank.
create unique index bank_feeds_one on bank_feeds (org_id, bank_account_id) where bank_account_id is not null;

-- The bank's own name for a line that came by a feed, so that it is taken once however often it is fetched.
alter table bank_transactions add column feed_ref text;
create unique index bt_feed_ref on bank_transactions (org_id, bank_account_id, feed_ref) where feed_ref is not null;
