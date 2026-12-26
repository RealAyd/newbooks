-- How often something that is limited has been done lately, such as typing a wrong password. The time runs from the first one.
create table tries (who text not null, what text not null, n int not null, ends timestamptz not null, primary key (who, what));
alter table users drop column failed_logins, drop column locked_until;

-- Browsers that somebody has signed in from. One of these has tries of its own, so strangers who guess can't keep its owner out.
create table known_browsers (
  token_hash text not null, user_id uuid not null references users(id) on delete cascade,
  seen_at timestamptz not null default now(), primary key (token_hash, user_id)
);
create index known_browsers_user on known_browsers (user_id);

-- Nobody gets access by having their address typed in. They are offered it, and take it up with a link that only they are given.
create table invitations (
  id uuid primary key default gen_random_uuid(), org_id uuid not null references organisations(id),
  email text not null check (email = lower(email)), name text not null,
  role text not null check (role in ('finance_assistant','management_accountant','finance_manager','finance_director','ceo','practice_accountant','budget_holder','staff','auditor','supplier')),
  department_id uuid, supplier_id uuid, approval_limit bigint not null default 0 check (approval_limit >= 0),
  token_hash text not null unique, expires_at timestamptz not null,
  invited_by uuid references users(id), invited_on date not null default nb_day(nb_now()),
  -- Whether the link went to their own address. Otherwise whoever invited them had it first, and passed it on.
  emailed boolean not null default false,
  status text not null default 'waiting' check (status in ('waiting','joined','withdrawn')), joined_as uuid references users(id),
  unique (org_id, id), foreign key (org_id, department_id) references departments(org_id, id), foreign key (org_id, supplier_id) references suppliers(org_id, id),
  check (role <> 'supplier' or supplier_id is not null), check ((status = 'joined') = (joined_as is not null))
);
create unique index invitations_waiting on invitations (org_id, email) where status = 'waiting';

-- An organisation that somebody has asked to set up, until they open the link sent to the address they gave.
create table signups (token_hash text primary key, email text not null, name text not null, organisation jsonb not null, expires_at timestamptz not null);
