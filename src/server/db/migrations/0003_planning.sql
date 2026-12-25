-- Each year's budget is prepared, sent for approval and approved. Once approved it only changes through transfers.
create table budget_years (
  id uuid primary key default gen_random_uuid(), org_id uuid not null references organisations(id), fy int not null,
  status text not null default 'draft' check (status in ('draft','submitted','approved')),
  submitted_by uuid references users(id), submitted_on date, approved_by uuid references users(id), approved_on date,
  unique (org_id, fy), unique (org_id, id),
  check (approved_by is null or approved_by <> submitted_by)
);
-- Whether buying something in this account can be written off against tax in the year (the annual investment allowance).
-- Land, buildings and cars can't be, so a new account only counts when somebody says it should.
alter table accounts add column allowance boolean not null default false;
update accounts set allowance = true where ct_treatment = 'capital' and code in ('0020','0030','0040');
