-- When a message was last allowed to go, which can be long after it was written. One that still hasn't
-- gone a week later comes back to a person, because what it says may no longer be true.
alter table messages add column queued_at timestamptz;
update messages set queued_at = created_at where direction = 'out' and status in ('queued', 'sent', 'failed');
create index messages_unsent on messages (org_id, status) where direction = 'out' and status in ('draft', 'queued', 'failed');
