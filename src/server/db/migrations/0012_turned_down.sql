-- Whoever asks for something hears when the answer is no, and why. The reason stays with the record, so it can be put right and asked for again.
alter table journals add column declined_by uuid references users(id), add column declined_why text,
  -- The one this takes the place of, because that one was turned down, withdrawn or undone.
  add column replaces uuid, add foreign key (org_id, replaces) references journals(org_id, id),
  -- The earlier month's entry that this was filled in from.
  add column started_from uuid, add foreign key (org_id, started_from) references journals(org_id, id);
create unique index journals_replaces on journals (replaces) where replaces is not null;
create index journals_started_from on journals (started_from) where started_from is not null;
create index journals_by_hand on journals (org_id, date) where source = 'manual';

alter table budget_transfers add unique (org_id, id), add column declined_why text, add column replaces uuid;
alter table budget_transfers add foreign key (org_id, replaces) references budget_transfers(org_id, id);
create unique index budget_transfers_replaces on budget_transfers (replaces) where replaces is not null;

alter table bursary_awards add unique (org_id, id), add column declined_why text, add column replaces uuid;
alter table bursary_awards add foreign key (org_id, replaces) references bursary_awards(org_id, id);
create unique index bursary_awards_replaces on bursary_awards (replaces) where replaces is not null;

alter table payment_runs add column declined_by uuid references users(id), add column declined_why text;

-- The last bank details that were checked, for as long as newer ones haven't been.
alter table suppliers add column prior_sort_code text, add column prior_account text;

-- Whoever prepared something can take it back for as long as nobody has decided.
alter table journals drop constraint journals_status_check;
alter table journals add constraint journals_status_check check (status in ('draft','pending','posted','rejected','withdrawn'));
alter table budget_transfers drop constraint budget_transfers_status_check;
alter table budget_transfers add constraint budget_transfers_status_check check (status in ('requested','approved','rejected','withdrawn'));
alter table bursary_awards drop constraint bursary_awards_status_check;
alter table bursary_awards add constraint bursary_awards_status_check check (status in ('assessed','approved','rejected','withdrawn'));

-- The day something happened, by the clock in the United Kingdom, whatever time zone the database keeps.
create function nb_day(t timestamptz) returns date language sql immutable as $$ select (t at time zone 'Europe/London')::date $$;

-- Journals turned down before now have their reason in the audit log.
update journals j set declined_by = a.user_id, declined_why = nullif(substr(a.summary, length(j.number) + 12), '')
  from audit_log a where j.status = 'rejected' and a.org_id = j.org_id and a.entity_type = 'journal' and a.entity_id = j.id and a.action = 'rejected';
-- Requests turned down stayed on people's lists for good. The ones asked for again are done, and so are those of people who have left.
update tasks set kind = 'turned_down' where kind = 'requisition_declined';
update tasks set status = 'cancelled', done_at = nb_now() where kind = 'turned_down' and status = 'open' and assignee_id is null;
update tasks t set status = 'done', done_at = nb_now() where t.kind = 'turned_down' and t.status = 'open' and exists (select 1 from requisitions r where r.org_id = t.org_id and r.replaces = t.entity_id);
