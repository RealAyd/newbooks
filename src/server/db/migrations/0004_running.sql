-- A password that somebody else set is only good for the first sign-in.
alter table users add column temporary boolean not null default false;
-- One-time links for people who have forgotten their password. Only a hash of each is kept.
create table password_links (token_hash text primary key, user_id uuid not null references users(id) on delete cascade, expires_at timestamptz not null);
create index password_links_user on password_links (user_id);
-- When the daily round was last done, so it runs once a day however many copies of NewBooks are running.
alter table organisations add column swept_at timestamptz;
-- A message is claimed while it is being sent. A claim that is never finished runs out, and the message is sent again.
alter table messages add column claimed_at timestamptz;
-- Mail services deliver a message again when they don't hear back. Its own reference stops it being taken in twice.
alter table messages add column external_id text;
create unique index messages_external on messages (org_id, external_id) where external_id is not null;
