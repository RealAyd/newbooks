-- Money coded straight from the bank can carry VAT without an invoice, and so can the sale of an asset. This keeps what the
-- VAT return needs to know about each one. A journal posted to a VAT account by hand has no row here.
create table vat_entries (
  journal_id uuid primary key, org_id uuid not null,
  -- The box of the return that the amount before VAT goes in: 6 for a sale, 7 for a purchase. Money going back is negative.
  box smallint not null check (box in (6, 7)),
  tax_code text not null, net bigint not null, vat bigint not null, vat_return_id uuid,
  foreign key (org_id, journal_id) references journals(org_id, id),
  foreign key (org_id, vat_return_id) references vat_returns(org_id, id)
);
create index vat_entries_waiting on vat_entries (org_id) where vat_return_id is null;
create index vat_entries_declared on vat_entries (org_id, vat_return_id) where vat_return_id is not null;

-- Bank lines coded with VAT before this table existed, and any that were undone.
insert into vat_entries (journal_id, org_id, box, tax_code, net, vat, vat_return_id)
select j.id, j.org_id, v.box, case when abs(v.vat) * 10 > abs(n.net) then 'S' else 'R' end, n.net, v.vat, r.vat_return_id
from journals j
  join lateral (select l.id, case a.control when 'vat_out' then 6 else 7 end as box, case a.control when 'vat_out' then l.credit - l.debit else l.debit - l.credit end as vat
    from journal_lines l join accounts a on a.id = l.account_id where l.journal_id = j.id and a.control in ('vat_out', 'vat_in') limit 1) v on true
  join lateral (select coalesce(sum(case v.box when 6 then l.credit - l.debit else l.debit - l.credit end), 0) as net
    from journal_lines l join accounts a on a.id = l.account_id where l.journal_id = j.id and coalesce(a.control, '') not in ('bank', 'vat_out', 'vat_in')) n on true
  left join vat_return_lines r on r.journal_line_id = v.id
where j.status = 'posted' and (j.source = 'bank' or exists (select 1 from journals o where o.id = j.reversal_of and o.source = 'bank'));
