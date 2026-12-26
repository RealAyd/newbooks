import { More, limitOf, linkTo } from '@/components/list';
import { Table } from '@/components/table';
import { Amount, Page, Status, Tabs } from '@/components/ui';
import { allowed } from '@/server/context';
import { OWN } from '@/server/domain/purchasing';
import { Query, query, screen } from '@/server/session';
import { oneOf } from '@/lib/pick';

const OPEN = "o.status in ('open','part_received')", PATH = '/purchasing/orders';
const VIEWS: Record<string, [string, string]> = { coming: ['On the way', OPEN], late: ['Late', `${OPEN} and o.needed_by < $4`], unbilled: ['Delivered, not billed', 'exists (select 1 from po_line_position x where x.po_id = o.id and x.received > x.invoiced + x.not_billed)'], all: ['All', 'true'] };
export default async function Orders({ searchParams }: { searchParams: Query }) {
  const c = await screen('purchasing.view', 'purchasing'), q = await query(searchParams), n = limitOf(q), p = [c.org.id, c.userId, c.departmentId, c.today];
  const own = `o.org_id = $1 and ($4::date is not null) and ${allowed(c, 'ap.view') ? '($2::uuid is not null or $3::uuid is null)' : `(o.receiver_id = $2 or o.department_id = $3 or exists (select 1 from requisitions r where r.id = o.requisition_id and ${OWN}))`}`;
  const [counts] = await c.db.q(`select ${Object.entries(VIEWS).map(([k, [, w]]) => `count(*) filter (where ${w}) as ${k}`).join(', ')} from purchase_orders o where ${own}`, p), view = oneOf(VIEWS, q.view) ?? (counts.coming ? 'coming' : 'all');
  const rows = await c.db.q(`select o.id, o.number, o.title, o.date, o.needed_by, o.status, s.name as supplier, u.name as receiver, t.value, t.left_value, t.fx_value, o.currency from purchase_orders o join suppliers s on s.id = o.supplier_id left join users u on u.id = o.receiver_id
    left join lateral (select sum(round(x.qty * x.unit_price)) as value, sum(round(x.qty * x.fx_unit_price)) as fx_value, sum(case when o.status in ('open','part_received') then round((x.qty - x.received) * x.unit_price) else 0 end) as left_value from po_line_position x where x.po_id = o.id) t on true
    where ${own} and ${VIEWS[view][1]} order by ${view === 'coming' || view === 'late' ? 'o.needed_by nulls last, o.number' : 'o.date desc, o.number desc'} limit ${n + 1}`, p);
  return <Page title="Orders and deliveries">
    <Tabs label="Views" on={view} items={Object.entries(VIEWS).map(([key, [label]]) => ({ key, label, href: linkTo(PATH, { view: key }), count: counts[key] }))} />
    <Table caption={VIEWS[view][0]} rows={rows.slice(0, n)} href={(r) => `${PATH}/${r.id}`} empty="There are no orders in this view."
      cols={[{ key: 'title', label: 'What', wide: true }, { key: 'number', label: 'Number' }, { key: 'supplier', label: 'Supplier' }, { key: 'receiver', label: 'Received by' }, { key: 'needed_by', label: 'Needed by', kind: 'date' }, { key: 'value', label: 'Ordered', kind: 'money', cell: (r) => <Amount pounds={r.value} own={r.fx_value} currency={r.currency} /> }, { key: 'left_value', label: 'Still to come', kind: 'money' }, { key: 'status', label: 'Where it is', cell: (r) => <Status of="po" is={r.status} /> }]} />
    <More rows={rows} n={n} q={q} path={PATH} />
  </Page>;
}
