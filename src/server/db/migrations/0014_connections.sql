-- Links to services outside NewBooks: HMRC, banks, other accounting software and payment providers.
create table connections (
  id uuid primary key default gen_random_uuid(), org_id uuid not null references organisations(id),
  service text not null, name text not null,                  -- who is at the other end, in words
  status text not null default 'on' check (status in ('on','lapsed','off')),
  practice boolean not null default false,                    -- a stand-in that is part of NewBooks, for demonstrations and trial copies
  account text not null default '',                           -- what the other end knows it by, such as a VAT number or a company
  secret text,                                                -- locked by connect/seal.ts, and emptied when the link ends
  expires_at timestamptz,                                     -- when the key has to be renewed, which NewBooks does by itself
  ends_on date,                                               -- when a person has to agree again
  settings jsonb not null default '{}',
  renewing_at timestamptz, used_at timestamptz, problem text,
  started_by uuid references users(id), started_at timestamptz not null default nb_now(), ended_by uuid references users(id), ended_at timestamptz,
  unique (org_id, id), check ((status = 'off') = (ended_at is not null)), check (status <> 'off' or secret is null)
);
create unique index connections_one on connections (org_id, service, account) where status <> 'off';

-- Somebody has gone to another service to agree. They come back with the state, of which only a hash is kept, and it works once.
create table connection_starts (
  state_hash text primary key, org_id uuid not null references organisations(id), user_id uuid not null references users(id),
  service text not null, practice boolean not null, secret text not null, expires_at timestamptz not null
);

-- Every call made to another service. What was sent or received isn't kept here, and nor is any key.
create table outside_calls (
  id bigint generated always as identity primary key, org_id uuid not null references organisations(id), connection_id uuid, service text not null,
  what text not null, method text not null, address text not null, status int, ms int not null, problem text, reference text,
  practice boolean not null, user_id uuid references users(id), at timestamptz not null default nb_now(),
  foreign key (org_id, connection_id) references connections(org_id, id)
);
create index outside_calls_recent on outside_calls (org_id, id desc);

-- What the stand-ins remember for one organisation.
create table practice (
  org_id uuid not null references organisations(id), service text not null, state jsonb not null default '{}', primary key (org_id, service)
);

-- HMRC asks for something that marks the computer a call came from, when no person is there. Each server keeps its own.
create table this_server (host text primary key, device uuid not null);
