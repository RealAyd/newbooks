-- A server can be kept on one day with NEWBOOKS_TODAY. Whatever is saved there is stamped with that day too, at the time it is now, or a
-- report up to "today" would leave out what was done a minute ago. While the demonstration loads, each event sets its own time.
create or replace function nb_now() returns timestamptz language sql stable as $$
  select coalesce(nullif(current_setting('newbooks.now', true), '')::timestamptz,
    (nullif(current_setting('newbooks.day', true), '')::date + (now() at time zone 'Europe/London')::time) at time zone 'Europe/London', now())
$$;
