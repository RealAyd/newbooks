-- What HMRC has been told about pay, run by run and person by person, so that the next report carries on from the last.
alter table filings
  add column elsewhere boolean not null default false,       -- it went from other software, and is only recorded here
  add column tax_year int, add column tax_month int,          -- for payroll reports
  add column said jsonb not null default '{}';                -- what it told HMRC, in figures
alter table filings add constraint filings_paye check ((kind in ('fps','eps')) = (tax_year is not null));

create table filing_runs (
  org_id uuid not null, filing_id uuid not null, run_id uuid not null,
  way int not null check (way in (1, -1)),                    -- it tells HMRC about a run, or takes back one that was cancelled after HMRC was told
  primary key (filing_id, run_id), foreign key (org_id, filing_id) references filings (org_id, id), foreign key (org_id, run_id) references pay_runs (org_id, id)
);
create index filing_runs_run on filing_runs (org_id, run_id);
create table filing_people (
  org_id uuid not null, filing_id uuid not null, employee_id uuid not null,
  place int not null,                                         -- HMRC says which person it means by their place in the report
  said jsonb not null,
  primary key (filing_id, employee_id), foreign key (org_id, filing_id) references filings (org_id, id), foreign key (org_id, employee_id) references employees (org_id, id)
);
create index filing_people_person on filing_people (org_id, employee_id);

create or replace function filing_guard() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'NB: What was sent can''t be removed.'; end if;
  if (new.org_id, new.kind, new.entity_id, new.body, new.practice, new.test, new.sent_at, new.elsewhere, new.tax_year, new.tax_month, new.said) is distinct from (old.org_id, old.kind, old.entity_id, old.body, old.practice, old.test, old.sent_at, old.elsewhere, old.tax_year, old.tax_month, old.said) then raise exception 'NB: What was sent can''t be changed.'; end if;
  if old.status in ('accepted','refused') and (new.status, new.reference, new.receipt, new.answer, new.answered_at) is distinct from (old.status, old.reference, old.receipt, old.answer, old.answered_at) then raise exception 'NB: This has had its answer, which can''t be changed.'; end if;
  return new;
end $$;
create function filing_part_guard() returns trigger language plpgsql as $$
begin raise exception 'NB: What was sent can''t be changed.'; end $$;
create trigger filing_runs_guard before update or delete on filing_runs for each row execute function filing_part_guard();
create trigger filing_people_guard before update or delete on filing_people for each row execute function filing_part_guard();

alter table employees
  add column old_number text,                                 -- what the system they were paid from before called them, which HMRC is told once
  add column once boolean not null default false;             -- taken on for one payment only
alter table payroll_employer add column levy_share bigint check (levy_share between 0 and 1500000); -- of the £15,000, when connected employers share it
alter table absences
  add column partner_first text, add column partner_last text, add column partner_nino text,  -- the other parent, for shared parental pay
  add column ni_postcode text, add column miscarriage boolean;                                -- for bereavement pay in Northern Ireland
