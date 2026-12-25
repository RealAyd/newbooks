-- Payroll: the people paid here, what they are paid, time away, and pay runs that one person submits and another approves.
alter table accounts drop constraint accounts_control_check;
alter table accounts add constraint accounts_control_check check (control in ('ar','ap','grni','bank','vat_out','vat_in','vat_hmrc','accruals','prepayments','deferred','retained','acc_dep','depreciation','ct_liability','ct_charge','bad_debt','disposal','suspense',
  'wages','paye','pensions','pay_other','salaries','employer_ni','employer_pension'));
update accounts a set control = v.control from (values ('2230','wages','liability'),('2210','paye','liability'),('2220','pensions','liability'),('6000','salaries','expense'),('6010','employer_ni','expense'),('6020','employer_pension','expense')) v(code, control, type)
  where a.code = v.code and a.type = v.type and a.control is null;

create table payroll_employer (
  org_id uuid primary key references organisations(id),
  paye_office text check (paye_office ~ '^[0-9]{3}$'), paye_reference text check (length(paye_reference) between 1 and 10), accounts_reference text check (accounts_reference ~ '^[0-9]{3}P[A-Z][0-9]{7}[0-9X]$'),
  starts_on date not null,                                    -- the first pay day worked out here
  small_employer boolean not null default false,              -- reclaims family leave pay in full, and a little more
  allowance boolean not null default false,                   -- claims Employment Allowance
  levy boolean not null default false,                        -- pays the Apprenticeship Levy
  quarterly boolean not null default false,                   -- pays HMRC every three months
  -- What was already used, reclaimed or paid in the same tax year before payroll came here.
  before jsonb not null default '{}',
  pension_name text, pension_reference text, pension_contact text, pension_relief text check (pension_relief in ('relief','net','sacrifice')), pension_on text check (pension_on in ('band','basic','all')),
  pension_employer int check (pension_employer between 0 and 10000), pension_employee int check (pension_employee between 0 and 10000), pension_occupational boolean not null default false,
  pension_wait int not null default 0 check (pension_wait between 0 and 3),       -- months before somebody new is assessed
  reenrol_on date,
  bank_account_id uuid, each_person boolean not null default false,               -- the bank shows a line for each person, not one total
  email_slips boolean not null default false,                 -- people who don't sign in are sent their payslip as a file
  updated_at timestamptz not null default nb_now(),
  foreign key (org_id, bank_account_id) references bank_accounts(org_id, id),
  check (pension_name is null or (pension_relief is not null and pension_on is not null and pension_employer is not null and pension_employee is not null))
);

create table pay_schedules (
  id uuid primary key default gen_random_uuid(), org_id uuid not null references organisations(id),
  name text not null, frequency text not null check (frequency in ('week','fortnight','four_weeks','month')),
  anchor date not null, pay_day int not null check (pay_day between 0 and 31), in_arrears boolean not null default false, active boolean not null default true,
  created_at timestamptz not null default nb_now(), unique (org_id, name), unique (org_id, id)
);

create table employees (
  id uuid primary key default gen_random_uuid(), org_id uuid not null references organisations(id),
  number text not null, user_id uuid references users(id), schedule_id uuid not null,
  title text, first_names text not null, last_name text not null, nino text check (nino ~ '^[A-CEGHJ-PR-TW-Z][A-CEGHJ-NPR-TW-Z][0-9]{6}[A-D]$'),
  born date not null, gender text check (gender in ('F','M')),
  address text, postcode text, country text, email text, job text, workplace_postcode text,       -- where they work, which HMRC needs for a freeport or investment zone
  started_on date not null, paid_from date not null, left_on date, died boolean not null default false,    -- paid_from: anything earlier was paid somewhere else
  tax_code text not null, tax_week1 boolean not null default false, tax_from date not null,
  ni_basis text not null default 'standard', ni_until date, apprentice_from date,
  director_from date, director_to date, director_way text not null default 'yearly' check (director_way in ('yearly','usual')),
  loan_plan text check (loan_plan in ('1','2','4','5')), postgrad boolean not null default false,
  statement text check (statement in ('A','B','C')), p45 boolean not null default false, earlier_year int, earlier_pay bigint not null default 0, earlier_tax bigint not null default 0,
  irregular boolean not null default false,
  pension text not null default 'assess' check (pension in ('assess','in','out','none')), pension_from date, pension_left date, pension_refund boolean not null default false, pension_why text,
  pension_told date,                                          -- when they were sent the letter that starts their month to opt out
  pension_notice date,                                        -- when somebody who isn't in it was told that they can ask to join
  pension_employee int check (pension_employee between 0 and 10000), pension_employer int check (pension_employer between 0 and 10000),
  sort_code text check (sort_code ~ '^[0-9]{6}$'), account_number text check (account_number ~ '^[0-9]{8}$'), account_name text, bank_by uuid references users(id), bank_on date,
  created_at timestamptz not null default nb_now(),
  unique (org_id, number), unique (org_id, user_id), unique (org_id, id),
  foreign key (org_id, schedule_id) references pay_schedules(org_id, id),
  check (left_on is null or left_on >= started_on), check (not died or left_on is not null), check ((sort_code is null) = (account_number is null))
);
create unique index employees_nino on employees (org_id, nino) where nino is not null and left_on is null;

-- What somebody is paid from each day, so a change in the middle of a month, or one agreed late, is worked out by itself.
create table employee_pay (
  id uuid primary key default gen_random_uuid(), org_id uuid not null, employee_id uuid not null, from_date date not null,
  basis text not null check (basis in ('salary','hourly')), amount bigint not null check (amount >= 0),      -- for a year, or for an hour
  hours numeric(6,2) check (hours > 0 and hours <= 168), works text not null default '12345' check (works ~ '^[0-6]{1,7}$'),
  department_id uuid, fund_id uuid, created_by uuid references users(id), created_at timestamptz not null default nb_now(),
  unique (employee_id, from_date),
  foreign key (org_id, employee_id) references employees(org_id, id), foreign key (org_id, department_id) references departments(org_id, id), foreign key (org_id, fund_id) references funds(org_id, id)
);

-- Pay and deductions earlier in a tax year, from the system used before.
create table employee_before (
  org_id uuid not null, employee_id uuid not null, year int not null,
  taxable bigint not null default 0, tax bigint not null default 0, student bigint not null default 0, postgrad bigint not null default 0, leaving bigint not null default 0,
  pension_net bigint not null default 0, pension_other bigint not null default 0,
  ni jsonb not null default '[]', statutory jsonb not null default '{}',
  primary key (employee_id, year), foreign key (org_id, employee_id) references employees(org_id, id)
);

create table employee_items (
  id uuid primary key default gen_random_uuid(), org_id uuid not null, employee_id uuid not null,
  kind text not null check (kind in ('bonus','commission','other','benefit','expenses','sacrifice','deduct')), name text not null, amount bigint not null check (amount > 0),
  starts_on date not null, ends_on date, stop_at bigint check (stop_at > 0), account_id uuid,
  created_by uuid references users(id), created_at timestamptz not null default nb_now(),
  unique (org_id, id), foreign key (org_id, employee_id) references employees(org_id, id), foreign key (org_id, account_id) references accounts(org_id, id), check (ends_on >= starts_on)
);

create table employee_orders (
  id uuid primary key default gen_random_uuid(), org_id uuid not null, employee_id uuid not null,
  kind text not null check (kind in ('child','court','fine','council','council_wales','benefit','benefit_higher','benefit_fixed','debt')), payee text not null, reference text,
  received_on date not null, amount bigint not null default 0 check (amount >= 0), protect bigint not null default 0 check (protect >= 0), owed bigint check (owed > 0), fee boolean not null default false,
  starts_on date not null, ends_on date, created_by uuid references users(id), created_at timestamptz not null default nb_now(),
  unique (org_id, id), foreign key (org_id, employee_id) references employees(org_id, id), check (ends_on >= starts_on)
);

create table absences (
  id uuid primary key default gen_random_uuid(), org_id uuid not null, employee_id uuid not null,
  kind text not null check (kind in ('sick','maternity','adoption','paternity','shared','bereavement','neonatal','unpaid','strike')),
  starts_on date not null, ends_on date, about date,          -- when the baby is due, for example, which decides who can have the pay
  entitled boolean not null default true, why_not text,
  awe bigint, awe_how text, awe_typed boolean not null default false,             -- average weekly earnings in millionths of a pound, and where they came from
  full_pay boolean not null default false,
  weeks int check (weeks between 1 and 39),                   -- how many weeks of pay they are taking, when it is fewer than the most
  linked_to uuid, had int not null default 0 check (had >= 0),                    -- days of the same pay already had
  settled_to date,                                            -- paid up to here before payroll came to NewBooks
  ssp1_on date,                                               -- the day they were given HMRC's form SSP1, when they need it
  void boolean not null default false,                        -- entered by mistake after it had been paid, so the next pay puts it right
  recorded_by uuid references users(id), created_at timestamptz not null default nb_now(),
  unique (org_id, id), foreign key (org_id, employee_id) references employees(org_id, id), foreign key (org_id, linked_to) references absences(org_id, id), check (ends_on >= starts_on)
);
create index absences_employee on absences (employee_id, starts_on);

create table pay_runs (
  id uuid primary key default gen_random_uuid(), org_id uuid not null references organisations(id),
  number text not null, schedule_id uuid not null, kind text not null default 'regular' check (kind in ('regular','extra')),
  starts_on date not null, ends_on date not null, pay_day date not null, bank_day date not null, tax_year int not null, tax_month int not null check (tax_month between 1 and 12),
  status text not null default 'draft' check (status in ('draft','submitted','approved','paid','cancelled')),
  submitted_by uuid references users(id), submitted_at timestamptz, approved_by uuid references users(id), approved_at timestamptz, one_person boolean not null default false,
  sent_back_by uuid references users(id), sent_back_why text, cancelled_why text,
  -- What the employer keeps back from HMRC, or owes on top, because of this run.
  allowance bigint not null default 0, recovered bigint not null default 0, compensation bigint not null default 0, levy bigint not null default 0,
  flags jsonb not null default '[]', bank_account_id uuid, journal_id uuid, paid_on date,
  created_at timestamptz not null default nb_now(),
  unique (org_id, number), unique (org_id, id),
  foreign key (org_id, schedule_id) references pay_schedules(org_id, id), foreign key (org_id, bank_account_id) references bank_accounts(org_id, id), foreign key (org_id, journal_id) references journals(org_id, id),
  check (ends_on >= starts_on), check ((status = 'paid') = (paid_on is not null)), check (status not in ('approved','paid') or (approved_by is not null and journal_id is not null)),
  constraint pay_runs_two_people check (one_person or approved_by is null or approved_by <> submitted_by),
  constraint pay_runs_one_person check (not one_person or approved_by = submitted_by)
);
create unique index pay_runs_once on pay_runs (schedule_id, starts_on) where kind = 'regular' and status <> 'cancelled';
create index pay_runs_year on pay_runs (org_id, tax_year, pay_day);

create table payslips (
  id uuid primary key default gen_random_uuid(), org_id uuid not null, run_id uuid not null, employee_id uuid not null, department_id uuid, fund_id uuid,
  tax_code text not null, tax_week1 boolean not null, ni_letter text not null, frequency text not null, after_leaving boolean not null default false, final boolean not null default false,
  loan_plan text, postgrad_loan boolean not null default false, pension_relief text, enrolled_on date, hours numeric(8,2),   -- enrolled_on: put into the pension by this run
  gross bigint not null, taxable bigint not null, niable bigint not null, tax bigint not null, ni_employee bigint not null, ni_employer bigint not null, at_lel bigint not null, to_pt bigint not null, to_uel bigint not null,
  student bigint not null, postgrad bigint not null, pension_on bigint not null default 0, pension_employee bigint not null default 0, pension_employer bigint not null default 0,
  pension_given bigint not null default 0,                    -- the part of the employer's contribution that came out of their salary
  class1a bigint not null default 0, taken bigint not null default 0, deducted bigint not null default 0, net bigint not null,
  workings jsonb not null default '{}', flags jsonb not null default '[]',
  unique (org_id, id), unique (run_id, employee_id),
  foreign key (org_id, run_id) references pay_runs(org_id, id), foreign key (org_id, employee_id) references employees(org_id, id),
  foreign key (org_id, department_id) references departments(org_id, id), foreign key (org_id, fund_id) references funds(org_id, id),
  check (net = gross - tax - ni_employee - student - postgrad - pension_employee - taken - deducted)
);
create index payslips_employee on payslips (employee_id);

create table payslip_lines (
  id uuid primary key default gen_random_uuid(), org_id uuid not null, payslip_id uuid not null, line_no int not null,
  key text not null,                                          -- what the line is for, so it can be worked out again without losing what somebody typed
  kind text not null, name text not null, amount bigint not null, quantity numeric(9,3), rate bigint,
  item_id uuid, absence_id uuid, account_id uuid,
  by_hand uuid references users(id), was bigint, note text,   -- who changed it, what NewBooks had worked out, and why
  unique (payslip_id, line_no), unique (payslip_id, key),
  foreign key (org_id, payslip_id) references payslips(org_id, id), foreign key (org_id, item_id) references employee_items(org_id, id), foreign key (org_id, absence_id) references absences(org_id, id), foreign key (org_id, account_id) references accounts(org_id, id)
);
create index payslip_lines_absence on payslip_lines (absence_id) where absence_id is not null;
create index payslip_lines_item on payslip_lines (item_id) where item_id is not null;

create table payslip_orders (
  org_id uuid not null, payslip_id uuid not null, order_id uuid not null, amount bigint not null check (amount >= 0), fee bigint not null default 0,
  asked bigint not null, protect bigint not null default 0,   -- what was due for the whole week or month, and what they had to be left with
  behind bigint not null default 0, guard bigint not null default 0,              -- carried to the next pay day when there wasn't enough
  primary key (payslip_id, order_id), foreign key (org_id, payslip_id) references payslips(org_id, id), foreign key (org_id, order_id) references employee_orders(org_id, id)
);

-- Pay sent to people, one row each even when the bank shows one total, and what was taken from it sent on to HMRC, the pension provider and others.
create table pay_payments (
  id uuid primary key default gen_random_uuid(), org_id uuid not null references organisations(id),
  kind text not null check (kind in ('wages','paye','pensions','pay_other')), run_id uuid, employee_id uuid,
  whose text not null default '',                             -- for other deductions: the order, or the name of the deduction, it settles
  date date not null, amount bigint not null check (amount <> 0),       -- less than nothing when the bank sent it back
  reference text, bank_account_id uuid not null, journal_id uuid not null, cancelled_on date, cancel_journal_id uuid, cancel_reason text,
  created_by uuid references users(id), created_at timestamptz not null default nb_now(),
  unique (org_id, id),
  foreign key (org_id, run_id) references pay_runs(org_id, id), foreign key (org_id, employee_id) references employees(org_id, id),
  foreign key (org_id, bank_account_id) references bank_accounts(org_id, id), foreign key (org_id, journal_id) references journals(org_id, id), foreign key (org_id, cancel_journal_id) references journals(org_id, id),
  check ((kind = 'wages') = (run_id is not null and employee_id is not null)), check ((kind = 'pay_other') = (whose <> ''))
);
create index pay_payments_run on pay_payments (run_id) where run_id is not null;
create index pay_payments_journal on pay_payments (journal_id);

-- P45s, P60s and pension letters as they were given. One drawn again says the same, and a P60 that has to change is marked as a replacement.
create table pay_forms (
  id uuid primary key default gen_random_uuid(), org_id uuid not null references organisations(id), employee_id uuid not null,
  kind text not null check (kind in ('p45','p60','pension')), year int not null, figures jsonb not null, replaces uuid,
  void boolean not null default false,                        -- taken back before the person had it
  given_on date, given_how text check (given_how in ('online','email','paper')),
  made_on date not null, made_by uuid references users(id), created_at timestamptz not null default nb_now(),
  unique (org_id, id), foreign key (org_id, employee_id) references employees(org_id, id), foreign key (org_id, replaces) references pay_forms(org_id, id)
);
create unique index pay_forms_p45 on pay_forms (employee_id) where kind = 'p45' and not void;
create unique index pay_forms_p60 on pay_forms (employee_id, year) where kind = 'p60' and replaces is null and not void;
create unique index pay_forms_replaces on pay_forms (replaces) where not void;
create index pay_forms_employee on pay_forms (employee_id, kind, made_on);
create function nb_pay_form_guard() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' or (to_jsonb(new) - array['void','given_on','given_how']) <> (to_jsonb(old) - array['void','given_on','given_how']) then raise exception 'NB: What a form says cannot be changed once it has been made.'; end if;
  if old.given_on is not null and new.void then raise exception 'NB: They have already been given this form.'; end if;
  return new;
end $$;
create trigger pay_forms_guard before update or delete on pay_forms for each row execute function nb_pay_form_guard();

-- Once a run is approved its payslips are what people were told and HMRC will be told, so nothing in them can change.
create function nb_pay_run_guard() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'NB: Pay runs are kept. Cancel it instead.'; end if;
  if old.status in ('approved','paid','cancelled') and (to_jsonb(new) - array['status','paid_on','cancelled_why','bank_account_id']) <> (to_jsonb(old) - array['status','paid_on','cancelled_why','bank_account_id']) then
    raise exception 'NB: % has been approved, so it cannot be changed.', old.number;
  end if;
  if (old.status, new.status) in (('approved','draft'),('approved','submitted'),('paid','draft'),('paid','submitted'),('paid','cancelled'),('cancelled','draft'),('cancelled','submitted'),('cancelled','approved'),('cancelled','paid')) then
    raise exception 'NB: % cannot go from % to %.', old.number, old.status, new.status;
  end if;
  return new;
end $$;
create trigger pay_runs_guard before update or delete on pay_runs for each row execute function nb_pay_run_guard();

create function nb_payslip_guard() returns trigger language plpgsql as $$
declare r record; slip uuid; run uuid;
begin
  if tg_table_name = 'payslips' then run := case when tg_op = 'DELETE' then old.run_id else new.run_id end;
  else
    slip := case when tg_op = 'DELETE' then old.payslip_id else new.payslip_id end;
    select p.run_id into run from payslips p where p.id = slip;
  end if;
  select number, status into r from pay_runs where id = run;
  if r.status is not null and r.status <> 'draft' then raise exception 'NB: % has been submitted, so its payslips cannot be changed.', r.number; end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;
create trigger payslips_guard before insert or update or delete on payslips for each row execute function nb_payslip_guard();
create trigger payslip_lines_guard before insert or update or delete on payslip_lines for each row execute function nb_payslip_guard();
create trigger payslip_orders_guard before insert or update or delete on payslip_orders for each row execute function nb_payslip_guard();
