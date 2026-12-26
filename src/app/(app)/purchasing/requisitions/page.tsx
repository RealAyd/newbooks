import { More, limitOf, linkTo } from '@/components/list';
import { Table } from '@/components/table';
import { Amount, Go, Page, Status, Tabs } from '@/components/ui';
import { allowed } from '@/server/context';
import { scope } from '@/server/domain/purchasing';
import { SHORT, quoteRule } from '@/server/domain/quotes';
import { Query, query, screen } from '@/server/session';
import { oneOf } from '@/lib/pick';

const VIEWS: Record<string, [string, string]> = { waiting: ['Waiting for approval', `r.status = 'submitted' and not ${SHORT}`], quotes: ['Waiting for quotes', SHORT], mine: ['Asked by you', 'r.requester_id = $2'], ordered: ['Ordered', "r.status = 'ordered'"], declined: ['Declined', "r.status in ('rejected','cancelled')"], all: ['All', 'true'] };
const PATH = '/purchasing/requisitions';
export default async function Requests({ searchParams }: { searchParams: Query }) {
  const c = await screen('purchasing.view', 'purchasing'), q = await query(searchParams), n = limitOf(q), p = [c.org.id, c.userId, c.departmentId], own = `r.org_id = $1 and ${scope(c)}`;
  const [counts] = await c.db.q(`select ${Object.entries(VIEWS).map(([k, [, w]]) => `count(*) filter (where ${w}) as ${k}`).join(', ')} from requisitions r where ${own}`, p);
  const view = oneOf(VIEWS, q.view) ?? (counts.waiting ? 'waiting' : counts.quotes ? 'quotes' : 'all');
  const rows = await c.db.q(`select r.id, r.number, r.title, r.date, r.needed_by, r.status, ${SHORT} as short, r.over_budget, u.name as requester, d.name as department, s.name as supplier, (select sum(round(l.qty * l.unit_price)) from requisition_lines l where l.requisition_id = r.id) as amount, r.currency, (select sum(round(l.qty * l.fx_unit_price)) from requisition_lines l where l.requisition_id = r.id) as fx_amount
    from requisitions r join users u on u.id = r.requester_id join departments d on d.id = r.department_id join suppliers s on s.id = r.supplier_id where ${own} and ${VIEWS[view][1]} order by r.date desc, r.number desc limit ${n + 1}`, p);
  return <Page title="Requests" lead={allowed(c, 'ap.view') ? undefined : 'What you have asked for, and what your department is buying.'} actions={allowed(c, 'req.create') && <Go href={`${PATH}/new`}>Ask for something</Go>}>
    <Tabs label="Views" on={view} items={Object.entries(VIEWS).filter(([key]) => key !== 'quotes' || view === key || counts.quotes || quoteRule(c.org)).map(([key, [label]]) => ({ key, label, href: linkTo(PATH, { view: key }), count: counts[key] }))} />
    <Table caption={VIEWS[view][0]} rows={rows.slice(0, n)} href={(r) => `${PATH}/${r.id}`} empty="There are no requests in this view."
      cols={[{ key: 'title', label: 'What', wide: true }, { key: 'number', label: 'Number' }, { key: 'requester', label: 'Asked by' }, { key: 'department', label: 'Department' }, { key: 'supplier', label: 'Supplier' }, { key: 'date', label: 'Asked', kind: 'date' }, { key: 'amount', label: 'Before VAT', kind: 'money', cell: (r) => <Amount pounds={r.amount} own={r.fx_amount} currency={r.currency} /> }, { key: 'status', label: 'Where it is', cell: (r) => <><Status of="requisition" is={r.short ? 'quotes' : r.status} />{r.over_budget && r.status === 'submitted' && <span className="sub">Over budget</span>}</> }]} />
    <More rows={rows} n={n} q={q} path={PATH} />
  </Page>;
}
