import { More, limitOf, linkTo } from '@/components/list';
import { Table } from '@/components/table';
import { Amount, Go, Page, Status, Tabs } from '@/components/ui';
import { allowed } from '@/server/context';
import { Query, query, screen } from '@/server/session';
import { showDate } from '@/lib/dates';
import { money } from '@/lib/money';

const PATH = '/payables', OWED = "i.status not in ('paid','rejected') and i.gross > i.paid";
const VIEWS: Record<string, [string, string]> = { held: ['On hold', "(i.status = 'on_hold' or (i.disputed and i.status <> 'paid'))"], approval: ['Waiting for approval', "i.status = 'approval'"], ready: ['Approved, not paid yet', "i.status = 'posted' and i.gross > i.paid and not i.disputed"], late: ['Past due', `${OWED} and i.kind = 'invoice' and i.due_date < $2`], paid: ['Paid', "i.status = 'paid'"], all: ['All', 'true'] };
export default async function Invoices({ searchParams }: { searchParams: Query }) {
  const c = await screen('ap.view', 'payables'), q = await query(searchParams), n = limitOf(q), find = q.q ? `%${q.q.replace(/[%_\\]/g, '\\$&')}%` : '%';
  const own = "i.org_id = $1 and $2::date is not null and ($3 = '%' or i.supplier_ref ilike $3 or i.number ilike $3 or s.name ilike $3 or exists (select 1 from ap_invoice_lines l where l.invoice_id = i.id and l.description ilike $3))", from = 'from ap_invoices i join suppliers s on s.id = i.supplier_id';
  const sign = "case when i.kind = 'credit_note' then -1 else 1 end";
  const [t] = await c.db.q(`select ${Object.entries(VIEWS).map(([k, [, w]]) => `count(*) filter (where ${w}) as ${k}`).join(', ')}, coalesce(sum(${sign} * (i.gross - i.paid)) filter (where ${OWED}), 0) as owed, coalesce(sum(i.gross - i.paid) filter (where ${VIEWS.late[1]}), 0) as overdue ${from} where ${own}`, [c.org.id, c.today, find]);
  const view = VIEWS[q.view] ? q.view : q.q ? 'all' : t.held ? 'held' : t.approval ? 'approval' : 'ready';
  const rows = await c.db.q(`select i.id, i.number, i.supplier_ref, i.kind, i.invoice_date, i.due_date, i.status, i.hold_reason, i.disputed, s.name as supplier, ${sign} * i.gross as gross, ${sign} * (i.gross - i.paid) as left, i.currency, ${sign} * i.fx_gross as fx_gross ${from} where ${own} and ${VIEWS[view][1]} order by ${['held', 'approval', 'ready', 'late'].includes(view) ? 'i.due_date, i.number' : 'i.invoice_date desc, i.number desc'} limit ${n + 1}`, [c.org.id, c.today, find]);
  return <Page title={q.q ? `Invoices matching "${q.q}"` : 'Invoices'} lead={`${money(t.owed)} is owed to suppliers${q.q ? ' on these' : ''}.${t.overdue ? ` ${money(t.overdue)} of it is past its due date.` : ' None of it is past its due date.'}`} actions={allowed(c, 'ap.process') && <Go href={`${PATH}/add`}>Add invoices</Go>}>
    <form className="filters" action={PATH}><label className="field search"><span>Find by supplier, number or what was bought</span><input type="search" name="q" defaultValue={q.q} /></label><button className="btn" type="submit">Find</button></form>
    <Tabs label="Views" on={view} items={Object.entries(VIEWS).map(([key, [label]]) => ({ key, label, href: linkTo(PATH, { view: key, q: q.q }), count: t[key] }))} />
    <Table caption={VIEWS[view][0]} rows={rows.slice(0, n)} href={(r) => `${PATH}/${r.id}`} empty="There are no invoices in this view."
      cols={[{ key: 'supplier', label: 'Supplier' }, { key: 'supplier_ref', label: 'Their number', cell: (r) => <>{r.supplier_ref}{r.kind === 'credit_note' && <span className="sub">Credit note</span>}</> }, { key: 'invoice_date', label: 'Date', kind: 'date' }, { key: 'due_date', label: 'Due', kind: 'date', cell: (r) => <span className={r.left > 0 && r.due_date < c.today ? 'bad' : undefined}>{showDate(r.due_date)}</span> }, { key: 'gross', label: 'Total', kind: 'money', cell: (r) => <Amount pounds={r.gross} own={r.fx_gross} currency={r.currency} /> }, { key: 'status', label: 'Where it is', wide: true, cell: (r) => <><Status of="ap_invoice" is={r.disputed && r.status !== 'paid' ? 'on_hold' : r.status}>{r.disputed && r.status !== 'paid' ? 'In dispute' : undefined}</Status>{['on_hold', 'approval'].includes(r.status) && r.hold_reason && <span className="sub">{r.hold_reason}</span>}</> }]} />
    <More rows={rows} n={n} q={{ ...q, view }} path={PATH} />
  </Page>;
}
