import { propose } from '../do';
import { Field, Form, Send } from '@/components/form';
import { Options } from '@/components/lines';
import { More, limitOf } from '@/components/list';
import { Table } from '@/components/table';
import { Amount, Empty, Page, Sect, Status, runState } from '@/components/ui';
import { allowed, byOnePerson } from '@/server/context';
import { bankList } from '@/server/choices';
import { eligibility } from '@/server/domain/payables';
import { Query, query, screen } from '@/server/session';
import { HOME, cash, nameOf, totals } from '@/lib/currency';
import { isDay } from '@/lib/dates';
import { money, sum } from '@/lib/money';

export default async function Runs({ searchParams }: { searchParams: Query }) {
  const c = await screen('ap.view', 'payables'), q = await query(searchParams), n = limitOf(q), by = isDay(q.by) && q.by >= c.today ? q.by : c.today, prepare = allowed(c, 'pay.prepare');
  const [all, banks, runs] = await Promise.all([eligibility(c, by), bankList(c),
    c.db.q("select r.id, r.number, r.pay_date, r.status, r.declined_by, r.currency, (select sum(x.fx_amount) from payment_run_items x where x.run_id = r.id and x.included) as fx_total, u.name as prepared, a.name as approved, (select coalesce(sum(x.amount), 0) from payment_run_items x where x.run_id = r.id and x.included) as total, (select count(distinct i.supplier_id) from payment_run_items x join ap_invoices i on i.id = x.invoice_id where x.run_id = r.id and x.included) as suppliers from payment_runs r left join users u on u.id = r.prepared_by left join users a on a.id = r.approved_by where r.org_id = $1 order by r.number desc limit 60", [c.org.id])]);
  const worth = (e: (typeof all)[number]) => (e.kind === 'credit_note' ? -e.outstanding : e.outstanding), ok = all.filter((e) => !e.reason), not = all.filter((e) => e.reason), owing = (e: (typeof all)[number]) => (e.kind === 'credit_note' ? -e.left : e.left), kinds = [...new Set(ok.map((e) => e.currency))].sort((a, b) => Number(b === HOME) - Number(a === HOME) || a.localeCompare(b)), later = not.filter((e) => e.reason!.startsWith('Not due until')), stuck = not.filter((e) => !later.includes(e));
  const now = runs.filter((r) => ['proposed', 'approved'].includes(r.status));
  return <Page title="Payment runs" lead={`NewBooks puts together everything that is due, matched and safe to pay. ${byOnePerson(c.org) ? 'You check it and approve it.' : 'A second person approves it.'}`}>
    {now.length > 0 && <Sect title="In progress"><Table caption="Payment runs in progress" rows={now} href={(r) => `/payables/runs/${r.id}`} cols={[{ key: 'number', label: 'Run' }, { key: 'pay_date', label: 'To pay on', kind: 'date' }, { key: 'suppliers', label: 'Suppliers', kind: 'count' }, { key: 'total', label: 'Total', kind: 'money', cell: (r) => <Amount pounds={r.total} own={r.fx_total} currency={r.currency} /> }, { key: 'prepared', label: 'Prepared by' }, { key: 'status', label: 'Status', cell: (r) => <Status of="run" is={r.status} /> }]} /></Sect>}
    <Sect title="Ready to pay" lead={ok.length ? `${totals(ok, owing)} is ready, across ${ok.length} invoice${ok.length === 1 ? '' : 's'}.` : undefined}>
      <form className="filters" action="/payables/runs"><Field label="Include everything due by"><input type="date" name="by" defaultValue={by} min={c.today} /></Field><button className="btn" type="submit">Show</button></form>
      {ok.length ? <><Table caption="Invoices ready to pay" rows={ok.slice(0, n)} href={(e) => `/payables/${e.id}`} cols={[{ key: 'supplier_ref', label: 'Their number' }, { key: 'supplier', label: 'Supplier' }, { key: 'due_date', label: 'Due', kind: 'date' }, { key: 'outstanding', label: 'To pay', kind: 'money', cell: (e) => <Amount pounds={worth(e)} own={owing(e)} currency={e.currency} /> }]} total={{ supplier_ref: ok.length > n ? `All ${ok.length}` : 'Total', outstanding: money(sum(ok, worth), { symbol: false }) }} /><More rows={ok} n={n} q={q} path="/payables/runs" /></>
        : <Empty>{`Nothing new is due and ready to pay${by === c.today ? ' today' : ' by then'}. Choose a later date to pay invoices early.`}</Empty>}
      {prepare && kinds.map((cur) => { const from = banks.filter((b) => b.currency === HOME || b.currency === cur).sort((a, b) => Number(b.currency === cur) - Number(a.currency === cur)); return <Form key={cur} act={propose} className="inline"><input type="hidden" name="upto" value={by} /><input type="hidden" name="currency" value={cur} /><Field label="Pay on"><input type="date" name="on" defaultValue={c.today} min={c.today} required /></Field><Field label="From"><select name="bank" defaultValue={from[0]?.id}><Options list={from} /></select></Field><Send>{kinds.length === 1 && cur === HOME ? 'Prepare a payment run' : `Prepare a run of ${cash(sum(ok.filter((e) => e.currency === cur), owing), cur)}`}</Send></Form>; })}
      {prepare && kinds.length > 1 && <p className="more">{`Each currency needs a run of its own. ${kinds.some((k) => k !== HOME && !banks.some((b) => b.currency === k)) ? `Without an account in ${nameOf(kinds.find((k) => k !== HOME && !banks.some((b) => b.currency === k))!)}, your bank changes the money when it pays.` : ''}`}</p>}
    </Sect>
    {stuck.length > 0 && <Sect title="Can't be paid yet" lead="Each of these has one thing in the way. NewBooks is already chasing it, or has given it to someone."><Table caption="Invoices that can't be paid yet" rows={stuck.slice(0, n)} href={(e) => `/payables/${e.id}`} cols={[{ key: 'supplier_ref', label: 'Their number' }, { key: 'supplier', label: 'Supplier' }, { key: 'due_date', label: 'Due', kind: 'date' }, { key: 'outstanding', label: 'Amount', kind: 'money', cell: (e) => <Amount pounds={worth(e)} own={owing(e)} currency={e.currency} /> }, { key: 'reason', label: 'What is in the way', wide: true }]} /><More rows={stuck} n={n} q={q} path="/payables/runs" /></Sect>}
    {later.length > 0 && <p className="more">{`Another ${later.length} invoice${later.length === 1 ? ' is' : 's are'} approved and due later, worth ${money(sum(later, worth))}.`}</p>}
    {runs.length > now.length && <Sect title="Earlier runs"><Table caption="Earlier payment runs" rows={runs.filter((r) => !now.includes(r))} href={(r) => `/payables/runs/${r.id}`} cols={[{ key: 'number', label: 'Run' }, { key: 'pay_date', label: 'Paid on', kind: 'date' }, { key: 'suppliers', label: 'Suppliers', kind: 'count' }, { key: 'total', label: 'Total', kind: 'money', cell: (r) => <Amount pounds={r.total} own={r.fx_total} currency={r.currency} /> }, { key: 'prepared', label: 'Prepared by' }, { key: 'approved', label: 'Approved by' }, { key: 'status', label: 'Status', cell: (r) => <Status of="run" is={runState(r as unknown as { status: string; declined_by: string | null })} /> }]} /></Sect>}
  </Page>;
}
