-- Money recorded by mistake, or returned by the bank, can be undone without losing the record of it.
-- A cancelled receipt or payment keeps its number, its journal and what it was set against. It stops counting
-- from the day it was cancelled, so balances at earlier dates stay as they were.
alter table receipts add column cancelled_on date, add column cancel_journal_id uuid, add column cancel_reason text,
  add foreign key (org_id, cancel_journal_id) references journals(org_id, id),
  add check ((cancelled_on is null) = (cancel_journal_id is null));
alter table payments add column cancelled_on date, add column cancel_journal_id uuid, add column cancel_reason text,
  add foreign key (org_id, cancel_journal_id) references journals(org_id, id),
  add check ((cancelled_on is null) = (cancel_journal_id is null));
-- Set when a person undoes a match, so that NewBooks doesn't make the same match again by itself.
alter table bank_transactions add column by_hand boolean not null default false;
-- The account each payment went to. The supplier's record can change afterwards, and an auditor needs to know where the money went.
alter table payments add column to_sort_code text, add column to_account text;
