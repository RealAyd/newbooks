-- What has been sent to HMRC and Companies House, exactly as it was sent, and what they answered.
create table filings (
  id uuid primary key default gen_random_uuid(), org_id uuid not null references organisations(id),
  kind text not null check (kind in ('vat','fps','eps','ct','accounts')), entity_id uuid not null,       -- the VAT return, pay run or year it is for
  title text not null, practice boolean not null, test boolean not null default false,                   -- to a stand-in, or to the other end's own test service
  status text not null default 'sending' check (status in ('sending','unknown','waiting','accepted','refused')),
  body text not null,                                                                                    -- never includes what was used to sign in
  reference text, receipt text, answer jsonb not null default '{}', problem text,
  follow jsonb,                                                                                          -- where to ask, when the answer comes later
  sent_by uuid references users(id), sent_at timestamptz not null default nb_now(), answered_at timestamptz,
  unique (org_id, id), check ((status in ('accepted','refused')) = (answered_at is not null))
);
create index filings_about on filings (org_id, kind, entity_id, sent_at);
-- These can only be sent once, unless they were refused.
create unique index filings_once on filings (org_id, kind, entity_id) where status <> 'refused' and kind in ('vat','ct','accounts');

create function filing_guard() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'NB: What was sent can''t be removed.'; end if;
  if (new.org_id, new.kind, new.entity_id, new.body, new.practice, new.test, new.sent_at) is distinct from (old.org_id, old.kind, old.entity_id, old.body, old.practice, old.test, old.sent_at) then raise exception 'NB: What was sent can''t be changed.'; end if;
  if old.status in ('accepted','refused') and (new.status, new.reference, new.receipt, new.answer, new.answered_at) is distinct from (old.status, old.reference, old.receipt, old.answer, old.answered_at) then raise exception 'NB: This has had its answer, which can''t be changed.'; end if;
  return new;
end $$;
create trigger filing_guard before update or delete on filings for each row execute function filing_guard();
