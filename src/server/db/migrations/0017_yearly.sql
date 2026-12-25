-- What a company's yearly accounts and tax return need beyond the ledger, and both of them as they were approved.

-- Where an account goes in the yearly accounts, when that isn't the usual place for its kind. The names are in src/server/filing/headings.ts.
alter table accounts add column heading text;
insert into accounts (org_id, code, name, type, fs_line, ct_treatment)
select o.id, x.code, x.name, x.type, x.line, x.tax from organisations o cross join (values
  ('2250', 'Directors'' loan accounts', 'liability', 'creditors', 'allowable'), ('2400', 'Deferred tax', 'liability', 'provisions', 'allowable'), ('3050', 'Dividends', 'equity', 'equity', 'allowable'),
  ('7510', 'Loan interest', 'expense', 'admin', 'allowable'), ('7720', 'Gifts to charity', 'expense', 'admin', 'disallowable'), ('9010', 'Deferred tax charge', 'expense', 'tax', 'tax')
) x (code, name, type, line, tax)
where o.sector <> 'academy' and exists (select 1 from accounts a where a.org_id = o.id) and not exists (select 1 from accounts a where a.org_id = o.id and a.code = x.code);
-- Only for accounts that are still what NewBooks set them up as, because an organisation can use the codes for something else.
update accounts a set heading = x.heading from (values
  ('2400', 'Deferred tax', 'deferred_tax'), ('3000', 'Share capital', 'share_capital'), ('3050', 'Dividends', 'dividends'), ('4910', 'Bank interest', 'interest_in'), ('5010', 'Subcontractors', 'direct'), ('5020', 'Equipment hire', 'direct'),
  ('6030', 'Recruitment', 'overheads'), ('6040', 'Training', 'overheads'), ('6050', 'Agency staff', 'overheads'), ('7510', 'Loan interest', 'interest_out'), ('9010', 'Deferred tax charge', 'tax_later')
) x (code, name, heading) where a.code = x.code and a.name = x.name;

create table company (
  org_id uuid primary key references organisations(id),
  registered_in text not null default 'EW' check (registered_in in ('EW','SC','NI')), limited_by text not null default 'shares' check (limited_by in ('shares','guarantee')),
  activity text not null default '',                                             -- what it does, in a line
  formed_on date,                                                                 -- the day on its certificate of incorporation
  office text,                                                                    -- its registered office, when that isn't the address on its invoices
  utr text check (utr ~ '^[0-9]{10}$')                                            -- HMRC's number for it
);
create table officers (
  id uuid primary key default gen_random_uuid(), org_id uuid not null references organisations(id),
  name text not null, role text not null check (role in ('director','secretary')), starts_on date not null, ends_on date,
  unique (org_id, id), check (ends_on >= starts_on)
);

create table yearly_accounts (
  id uuid primary key default gen_random_uuid(), org_id uuid not null references organisations(id),
  starts_on date not null, ends_on date not null, framework text not null check (framework in ('micro','small')),
  answers jsonb not null default '{}',                                            -- what the directors said, because the ledger can't
  status text not null default 'draft' check (status in ('draft','approved')),
  figures jsonb, document text, public_document text,                             -- as approved: the figures, the page that was signed, and the copy for the public record
  approved_on date, signed_by uuid, approved_by uuid references users(id), approved_at timestamptz,
  unique (org_id, id), unique (org_id, ends_on), check (ends_on > starts_on), foreign key (org_id, signed_by) references officers (org_id, id),
  check ((status = 'approved') = (figures is not null and document is not null and public_document is not null and approved_on is not null and signed_by is not null and approved_at is not null))
);
-- A return can't be for more than twelve months, so accounts for a longer period need two.
create table tax_returns (
  id uuid primary key default gen_random_uuid(), org_id uuid not null references organisations(id), accounts_id uuid not null,
  starts_on date not null, ends_on date not null,
  answers jsonb not null default '{}', status text not null default 'draft' check (status in ('draft','final')),
  figures jsonb, document text, form text,                                        -- as made final: the figures, the computation, and the form in HMRC's layout
  declared_by text, declared_as text, final_by uuid references users(id), final_at timestamptz,
  unique (org_id, id), unique (org_id, ends_on), check (ends_on > starts_on and ends_on < starts_on + interval '1 year'), foreign key (org_id, accounts_id) references yearly_accounts (org_id, id) on delete cascade,
  check ((status = 'final') = (figures is not null and document is not null and form is not null and declared_by is not null and declared_as is not null and final_at is not null))
);
create index tax_returns_accounts on tax_returns (org_id, accounts_id);

create function yearly_guard() returns trigger language plpgsql as $$
declare what text := tg_argv[0]; was text := old.status;
begin
  if was = 'draft' then return case when tg_op = 'DELETE' then old else new end; end if;
  if tg_op = 'DELETE' then raise exception 'NB: % can''t be removed once they are approved.', what; end if;
  if new.status = was and to_jsonb(new) is distinct from to_jsonb(old) then raise exception 'NB: % can''t be changed once they are approved.', what; end if;
  if new.status = 'draft' and exists (select 1 from filings f where f.org_id = old.org_id and f.kind = tg_argv[1] and f.entity_id = old.id and f.status <> 'refused') then raise exception 'NB: % have been sent, so they can''t be changed.', what; end if;
  -- The accounts go to HMRC with the tax return, so they have to stay what the return was worked out from.
  if new.status = 'draft' and tg_argv[1] = 'accounts' and exists (select 1 from tax_returns t where t.org_id = old.org_id and t.accounts_id = old.id and t.status = 'final') then raise exception 'NB: The tax return for these accounts is final, so take that back first.'; end if;
  return new;
end $$;
create trigger yearly_accounts_guard before update or delete on yearly_accounts for each row execute function yearly_guard('These accounts', 'accounts');
create trigger tax_returns_guard before update or delete on tax_returns for each row execute function yearly_guard('This return''s figures', 'ct');
