-- A move can read its closing figures from the system that is being left, in place of files exported from it.
alter table migrations_in add column source_link uuid, add column source_account text, add column source_name text;
alter table migrations_in add constraint migrations_in_source foreign key (org_id, source_link) references connections(org_id, id);

-- Each time the figures are read. Reading takes from seconds to minutes, so it goes on after the person's page has answered,
-- and says here how far it has got.
create table migration_fetches (
  id uuid primary key default gen_random_uuid(), org_id uuid not null references organisations(id), migration_id uuid not null,
  status text not null default 'running' check (status in ('running','done','failed')),
  step text not null default '', problem text,
  found jsonb not null default '[]', notes jsonb not null default '[]',
  started_by uuid references users(id), started_at timestamptz not null default nb_now(), finished_at timestamptz,
  -- By the real clock, to tell a reading that is still going from one that stopped with the server.
  beat_at timestamptz not null default now(),
  unique (org_id, id), foreign key (org_id, migration_id) references migrations_in(org_id, id)
);
create index migration_fetches_of on migration_fetches (org_id, migration_id, started_at desc, id);
create unique index migration_fetches_one on migration_fetches (migration_id) where status = 'running';
