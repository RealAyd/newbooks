-- What a tax return needs to know about equipment, and a lock on the months that signed accounts were made from.

-- How each thing the company bought counts for capital allowances. Empty means that nobody has said, and it isn't plain from what it is.
-- The kinds are in src/server/filing/computation.ts.
alter table assets add column tax_kind text check (tax_kind in ('main','special','zero','low','high','none'));

create function nb_signed_months() returns trigger language plpgsql as $$
begin
  if old.status = 'closed' and new.status = 'open' and exists (select 1 from yearly_accounts y where y.org_id = old.org_id and y.status = 'approved' and y.starts_on <= old.end_date and y.ends_on >= old.start_date) then
    raise exception 'NB: % is part of yearly accounts that the directors have approved, so it can''t be reopened.', old.name;
  end if;
  return new;
end $$;
create trigger periods_signed before update of status on periods for each row execute function nb_signed_months();
