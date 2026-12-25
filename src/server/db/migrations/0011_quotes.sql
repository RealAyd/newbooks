-- Prices to compare with the one that was asked for. There is one row for each company: it appears when they are asked,
-- and gets its price when they answer. A second quote from the same company replaces the first.
create table quotes (
  id uuid primary key default gen_random_uuid(), org_id uuid not null references organisations(id), requisition_id uuid not null,
  company text not null check (company <> ''), supplier_id uuid,
  net bigint check (net >= 0), vat bigint check (vat >= 0), note text, document_id uuid,
  asked_on date, received_on date, declined boolean not null default false, created_by uuid references users(id), created_at timestamptz not null default nb_now(),
  check (vat is null or net is not null), check (not declined or net is null),
  foreign key (org_id, requisition_id) references requisitions(org_id, id),
  foreign key (org_id, supplier_id) references suppliers(org_id, id),
  foreign key (org_id, document_id) references documents(org_id, id)
);
create unique index quotes_company on quotes (requisition_id, lower(company));
create index quotes_asked on quotes (org_id, supplier_id) where net is null;

-- How many quotes the organisation asked for when the request was made, so a later change to the rule never rewrites history.
-- The reason is there when it went for approval with fewer.
alter table requisitions add column quotes_needed int not null default 0, add column quotes_reason text, add column quotes_reason_by uuid references users(id),
  -- A request that was changed and made again. Answers to the first one belong to the second.
  add column replaces uuid, add foreign key (org_id, replaces) references requisitions(org_id, id);
create index requisitions_replaces on requisitions (replaces) where replaces is not null;
