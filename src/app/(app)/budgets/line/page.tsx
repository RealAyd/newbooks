import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { Chart } from '@/components/chart';
import { MonthsForm } from '@/components/months-form';
import { Table } from '@/components/table';
import { Facts, Note, Page, Sect } from '@/components/ui';
import { allowed } from '@/server/context';
import { one } from '@/server/core';
import { budgetLines, budgetYear, position } from '@/server/domain/budgets';
import { periods, yearOf } from '@/server/domain/ledger';
import { DOC, DOC_FROM, linkFor } from '@/server/reports/variance';
import { Query, found, isId, query, screen } from '@/server/session';
import { fyLabel, showMon, showMonth } from '@/lib/dates';
import { acc, money, sum } from '@/lib/money';

/** One budget: the plan for each month, what has been spent, and what is on its way. */
export default async function Line({ searchParams }: { searchParams: Query }) {
  const c = await screen(['budget.view', 'budget.own'], 'budgeting'), q = await query(searchParams), all = allowed(c, 'budget.view');
  if (!isId(q.account) || !isId(q.department)) notFound();
  if (!all && q.department !== c.departmentId) redirect('/not-allowed');
  const [a, d] = await Promise.all([found(one(c, "select * from accounts where org_id = $1 and id = $2 and type in ('income','expense')", [c.org.id, q.account])), found(one(c, 'select * from departments where org_id = $1 and id = $2', [c.org.id, q.department]))]);
  const now = yearOf(c, c.today).fy, asked = Math.floor(Number(q.year)) || now, fy = asked >= now - 7 && asked <= now + 1 ? asked : now, label = fyLabel(fy, c.org.year_start_month), income = a.type === 'income', sign = income ? -1 : 1;
  const [y, lines, ps, spent, orders, asks, p] = await Promise.all([
    budgetYear(c, fy), budgetLines(c, fy, d.id), periods(c).then((x) => x.filter((r) => r.fy === fy)),
    c.db.q(`select l.id, l.date, l.journal_id, l.number, l.source, l.source_id, coalesce(l.description, l.journal_description) as description, s.name as supplier, u.name as customer, l.amount, l.period_no, ${DOC} from ledger_lines l left join suppliers s on s.id = l.supplier_id left join customers u on u.id = l.customer_id ${DOC_FROM} where l.org_id = $1 and l.fy = $2 and l.account_id = $3 and l.department_id = $4 order by l.date desc, l.number desc, l.line_no`, [c.org.id, fy, a.id, d.id]),
    fy === now && !income ? c.db.q("select p.po_line_id as id, p.po_id, p.po_number, p.description, p.qty - p.received as qty, nb_cost(p.qty - p.received, p.unit_price, p.cost_vat_rate) as amount, s.name as supplier from po_line_position p join suppliers s on s.id = p.supplier_id where p.org_id = $1 and p.po_status in ('open','part_received') and p.account_id = $2 and p.department_id = $3 and p.qty > p.received order by p.po_number, p.line_no", [c.org.id, a.id, d.id]) : [],
    fy === now && !income ? c.db.q("select l.id, r.id as req, r.number, r.title, l.description, nb_cost(l.qty, l.unit_price, l.cost_vat_rate) as amount, u.name as who from requisition_lines l join requisitions r on r.id = l.requisition_id join users u on u.id = r.requester_id where l.org_id = $1 and r.status in ('submitted','approved') and l.account_id = $2 and r.department_id = $3 order by r.number, l.line_no", [c.org.id, a.id, d.id]) : [],
    fy === now && !income ? position(c, a.id, d.id, c.today) : null,
  ]);
  const months = lines.find((l) => l.account_id === a.id)?.months ?? Array<number>(12).fill(0), planned = sum(months, (m) => m), actual = months.map((_, i) => sign * sum(spent.filter((s) => s.period_no === i + 1), (s) => s.amount)), done = sum(actual, (v) => v);
  const names = Array.from({ length: 12 }, (_, i) => ps[i]?.start_date ?? null), edit = allowed(c, 'budget.edit'), finance = allowed(c, 'ledger.view'), word = income ? 'earned' : 'spent';
  return <Page title={a.name} back={{ href: `/budgets?${all ? `department=${d.id}&` : ''}year=${fy}`, label: `${d.name} budget` }} lead={p ? (p.available < 0 ? `${money(-p.available)} over the ${money(p.budget)} budget for ${label}.` : `${money(p.available)} of the ${money(p.budget)} budget for ${label} is still free.`) : fy > now && !spent.length ? `${money(planned)} planned for ${label}, which hasn't started yet.` : `${money(done)} ${word} against a budget of ${money(planned)} for ${label}.`}>
    {p && <div className="strip">{([['Budget', p.budget], ['Spent', p.actual], ['On order', p.committed], ['Requested', p.reserved], ['Left', p.available]] as const).map(([k, v]) => <div key={k}><span>{k}</span><b className={v < 0 ? 'bad' : undefined}>{money(v)}</b></div>)}</div>}
    {(planned !== 0 || done !== 0) && names.every(Boolean) && <Sect><Chart chart={{ kind: 'columns', ...(fy > now && !spent.length ? { title: 'Planned for each month', series: [{ name: 'Budget', values: months, muted: true }] } : { title: `${income ? 'Earned' : 'Spent'} and budgeted each month`, series: [{ name: 'Budget', values: months, muted: true }, { name: income ? 'Earned' : 'Spent', values: actual }] }), labels: names.map((n) => showMon(n!)) }} /></Sect>}
    {edit && y.status === 'draft' && <Sect title={planned ? 'Change the plan' : 'Set the plan'}><MonthsForm year={fy} account={a.id} department={d.id} names={names.map((n, i) => (n ? showMonth(n) : `Month ${i + 1}`))} start={months} /></Sect>}
    {edit && y.status !== 'draft' && <Sect><Note><p>{y.status === 'approved' ? `The ${label} budget is approved, so this only changes through a transfer. ` : 'This budget is waiting for approval, so it can\'t change until that is decided. '}{y.status === 'approved' && <Link href={`/budgets/transfers?from=${a.id}:${d.id}`}>Move money between budgets</Link>}</p></Note></Sect>}
    {!edit && p && p.available > 0 && <p className="more"><Link href={`/budgets/transfers?from=${a.id}:${d.id}`}>Move some of this to another budget</Link></p>}
    {(fy <= now || spent.length > 0) && <Sect title={income ? 'What was earned' : 'What it was spent on'}>
      <Table caption={income ? 'Income' : 'Spending'} rows={spent.slice(0, 200)} empty={`Nothing has been ${word} in ${label}.`} cols={[{ key: 'date', label: 'Date', kind: 'date' }, { key: 'description', label: 'What', wide: true }, { key: 'who', label: income ? 'Customer' : 'Supplier', cell: (s) => s.supplier ?? s.customer ?? '' }, ...(finance ? [{ key: 'doc', label: 'Document', cell: (s: any) => { const l = linkFor(s); return <Link href={l.href}>{l.label}</Link>; } }] : []), { key: 'amount', label: 'Amount', kind: 'money', cell: (s) => acc(sign * s.amount) }]} total={{ date: 'Total', amount: acc(done) }} />
      {spent.length > 200 && <p className="more">The latest 200 are shown. The total covers all of them.</p>}
    </Sect>}
    {orders.length > 0 && <Sect title="On order, not delivered yet"><Table caption="Open orders" rows={orders} href={(o) => `/purchasing/orders/${o.po_id}`} cols={[{ key: 'po_number', label: 'Order' }, { key: 'description', label: 'What', wide: true }, { key: 'supplier', label: 'Supplier' }, { key: 'qty', label: 'Still to come', kind: 'qty' }, { key: 'amount', label: 'Amount', kind: 'money' }]} /></Sect>}
    {asks.length > 0 && <Sect title="Requested, not ordered yet"><Table caption="Requests" rows={asks} href={(r) => `/purchasing/requisitions/${r.req}`} cols={[{ key: 'number', label: 'Request' }, { key: 'description', label: 'What', wide: true }, { key: 'who', label: 'Asked by' }, { key: 'amount', label: 'Amount', kind: 'money' }]} /></Sect>}
    <Sect title="Details"><Facts items={[['Department', d.name], ['Year', label], ['Account', all && `${a.code} ${a.name}`], ['Status of the budget', { draft: 'Draft', submitted: 'Waiting for approval', approved: `Approved by ${y.approved}` }[y.status]]]} /></Sect>
  </Page>;
}
