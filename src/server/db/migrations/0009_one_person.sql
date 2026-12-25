-- An organisation run by one person has nobody else to approve anything. If they have said so in Settings they may approve what they
-- prepared, and the record is marked. Without that mark the database still refuses the same person twice.
alter table payment_runs add column one_person boolean not null default false;
alter table payment_runs drop constraint payment_runs_check;
alter table payment_runs add constraint payment_runs_two_people check (one_person or approved_by is null or prepared_by is null or approved_by <> prepared_by);
alter table payment_runs add constraint payment_runs_one_person check (not one_person or approved_by = prepared_by);

alter table budget_years add column one_person boolean not null default false;
alter table budget_years drop constraint budget_years_check;
alter table budget_years add constraint budget_years_two_people check (one_person or approved_by is null or approved_by <> submitted_by);
alter table budget_years add constraint budget_years_one_person check (not one_person or approved_by = submitted_by);
