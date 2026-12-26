import { More, limitOf, linkTo } from '@/components/list';
import { Table } from '@/components/table';
import { Amount, Go, Page, Status, Tabs, saleState } from '@/components/ui';
import { allowed } from '@/server/context';
import { canEmail } from '@/server/core';
import { openSales } from '@/server/domain/receivables';
import { Query, query, screen } from '@/server/session';
import { daysBetween, showDate } from '@/lib/dates';
import { money, sum } from '@/lib/money';
import { oneOf } from '@/lib/pick';

const PATH = '/receivables', OPEN = "i.status = 'issued' and i.gross > i.paid";
const VIEWS: Record<string, [string, string]> = { late: ['Late', `${OPEN} and i.kind = 'invoice' and i.due_date < $2 and not i.disputed`], disputed: ['In dispute', `${OPEN} and i.disputed`], due: ['Not due yet', `${OPEN} and i.kind = 'invoice' and i.due_date >= $2 and not i.disputed`], credits: ['Unused credits', `${OPEN} and i.kind = 'credit_note'`], draft: ['Drafts', "i.status = 'draft'"], paid: ['Paid', "i.status in ('paid','written_off')"], all: ['All', 'true'] };
export default async function Sales({ searchParams }: { searchParams: Query }) {
  const c = await screen('ar.view', 'receivables'), q = await query(searchParams), n = limitOf(q), find = q.q ? `%${q.q.replace(/[%_\\]/g, '\\$&')}%` : '%';
  const own = "i.org_id = $1 and $2::date is not null and ($3 = '%' or i.number ilike $3 or i.reference ilike $3 or u.name ilike $3 or exists (select 1 from ar_invoice_lines l where l.invoice_id = i.id and l.description ilike $3))", from = 'from ar_invoices i join customers u on u.id = i.customer_id', sign = "case when i.kind = 'credit_note' then -1 else 1 end";
  const [t] = await c.db.q(`select ${Object.entries(VIEWS).map(([k, [, w]]) => `count(*) filter (where ${w}) as "${k}"`).join(', ')} ${from} where ${own}`, [c.org.id, c.today, find]);
  // The same list of open items as the reports and the home page, so the totals always agree.
  const items = await openSales(c, c.today), owed = sum(items, (i) => i.outstanding), overdue = sum(items.filter((i) => i.due < c.today), (i) => i.outstanding), loose = -sum(items.filter((i) => i.kind === 'receipt'), (i) => i.outstanding);
  const views = Object.entries(VIEWS).filter(([k]) => !['credits', 'draft', 'disputed'].includes(k) || t[k] || q.view === k), view = oneOf(VIEWS, q.view) ?? (q.q ? 'all' : t.late ? 'late' : 'due');
  const rows = await c.db.q(`select i.id, i.number, i.kind, i.invoice_date, i.due_date, i.status, i.disputed, i.dispute_reason, i.chase_stage, i.last_chased, u.name as customer, ${sign} * i.gross as gross, ${sign} * (i.gross - i.paid) as left, i.currency, ${sign} * i.fx_gross as fx_gross, ${sign} * (i.fx_gross - i.fx_paid) as fx_left ${from} where ${own} and ${VIEWS[view][1]} order by ${['late', 'disputed', 'due'].includes(view) ? 'i.due_date, i.number' : 'i.invoice_date desc, i.number desc'} limit ${n + 1}`, [c.org.id, c.today, find]);
  const open = (r: any) => r.status === 'issued' && r.left > 0, late = (r: any) => open(r) && r.due_date < c.today;
  const next = (r: any): string => (r.disputed ? r.dispute_reason : !late(r) ? '' : r.last_chased ? `Last chased on ${showDate(r.last_chased)}` : 'Not chased yet');
  return <Page title={q.q ? `Sales invoices matching "${q.q}"` : 'Sales invoices'} lead={`Customers owe ${money(owed)}${overdue > 0 ? `, and ${money(overdue)} of it is late` : ''}.${loose ? ` That allows for ${money(loose)} received but not matched to an invoice yet.` : ''} ${canEmail(c.org) ? 'NewBooks sends the reminders.' : 'Email isn\'t connected, so NewBooks lists who to chase instead of reminding them.'}`} actions={allowed(c, 'ar.process') && <Go href={`${PATH}/new`}>New invoice</Go>}>
    <form className="filters" action={PATH}><label className="field search"><span>Find by customer, number or what was sold</span><input type="search" name="q" defaultValue={q.q} /></label><button className="btn" type="submit">Find</button></form>
    <Tabs label="Views" on={view} items={views.map(([key, [label]]) => ({ key, label, href: linkTo(PATH, { view: key, q: q.q }), count: t[key] }))} />
    <Table caption={VIEWS[view][0]} rows={rows.slice(0, n)} href={(r) => `${PATH}/${r.id}`} empty="There are no invoices in this view."
      cols={[{ key: 'number', label: 'Invoice', cell: (r) => <>{r.number}{r.kind === 'credit_note' && ' (credit note)'}</> }, { key: 'customer', label: 'Customer' }, { key: 'invoice_date', label: 'Date', kind: 'date' }, { key: 'due_date', label: 'Due', kind: 'date' }, { key: 'gross', label: 'Total', kind: 'money', cell: (r) => <Amount pounds={r.gross} own={r.fx_gross} currency={r.currency} /> }, { key: 'left', label: 'Still owed', kind: 'money', cell: (r) => <Amount pounds={r.left} own={r.fx_left} currency={r.currency} /> }, { key: 'status', label: 'Where it is', wide: true, cell: (r) => <><Status of="sale" is={saleState(r, r.left, c.today)}>{late(r) && !r.disputed ? `${daysBetween(r.due_date, c.today)} days late` : undefined}</Status>{next(r) && <span className="sub">{next(r)}</span>}</> }]} />
    <More rows={rows} n={n} q={{ ...q, view }} path={PATH} />
  </Page>;
}
