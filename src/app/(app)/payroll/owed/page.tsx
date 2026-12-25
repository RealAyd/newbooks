import Link from 'next/link';
import { notSent, sentAll, sentOn } from '../do';
import { Field, Form, Open, Over, Send } from '@/components/form';
import { type Pick, Options } from '@/components/lines';
import { More, limitOf } from '@/components/list';
import { ninoText } from '@/components/pay';
import { Table } from '@/components/table';
import { Empty, Facts, Go, Page, Sect, Tell } from '@/components/ui';
import { bankList } from '@/server/choices';
import { allowed } from '@/server/context';
import { DWP_BANK, HMRC_BANK, OWES, type Owed, type Owes, type Statement, owedOf, payeReference } from '@/server/domain/pay-owed';
import { type EmployerRow, employer } from '@/server/domain/pay-records';
import { ORDERS, type OrderKind } from '@/server/payroll/deductions';
import { Query, query, screen } from '@/server/session';
import { type Day, showDate } from '@/lib/dates';
import { money, sum } from '@/lib/money';
import { upper } from '@/lib/words';

interface Order { id: string; kind: OrderKind; payee: string; reference: string | null; employee_id: string; name: string; nino: string | null }
interface Sent { id: string; kind: Owes; whose: string; date: Day; amount: number; reference: string | null; cancelled_on: Day | null; cancel_reason: string | null; bank: string | null; journal_id: string }
const input = (n: number): string => (n / 100).toFixed(2);

/** What is owed to one place, month by month. */
function Months({ rows, now, name }: { rows: Owed[]; now: Day; name: string }) {
  return <Table caption={`Owed to ${name}`} rows={rows} keyOf={(x) => `${x.whose} ${x.upto}`} total={rows.length > 1 ? { label: 'In all', left: money(sum(rows, (x) => x.left)) } : undefined} cols={[
    { key: 'label', label: 'For pay in', cell: (x) => <>{x.label}{x.parts.length > 1 && <details><summary>What it is made of</summary><ul className="papers">{x.parts.map((p) => <li key={p.name}>{`${p.name}: ${money(p.amount)}`}</li>)}{x.left !== x.total && <li>{`Paid already: ${money(x.total - x.left)}`}</li>}</ul></details>}</> },
    { key: 'due', label: 'Has to arrive by', cell: (x) => <>{showDate(x.due)}{x.due < now && <Tell tone="bad">Late</Tell>}</> }, { key: 'left', label: 'Amount', kind: 'money' }]} />;
}
function Paid({ kind, amount, now, banks, home, reference }: { kind: Owes; amount: number; now: Day; banks: Pick[]; home: string | null; reference?: string | null }) {
  return <Open label="Record a payment"><Form act={sentOn}><input type="hidden" name="kind" value={kind} />
    <div className="row"><Field label="What was paid"><input name="amount" inputMode="decimal" className="n" defaultValue={input(amount)} required /></Field><Field label="Day it was paid"><input type="date" name="date" defaultValue={now} max={now} required /></Field></div>
    <div className="row"><Field label="From"><select name="bank" defaultValue={home ?? undefined}><Options list={banks} /></select></Field><Field label="Reference"><input name="reference" maxLength={40} defaultValue={reference ?? ''} /></Field></div>
    <div className="buttons"><Send>Record it</Send></div></Form></Open>;
}
/** What to pay next: everything late, and whatever is due on the next date. */
const nextOf = (rows: Owed[], now: Day): Owed[] => { const next = rows.find((x) => x.due >= now) ?? rows.at(-1); return next ? rows.filter((x) => x.due <= next.due) : []; };
const saying = (rows: Owed[], now: Day): string => { const next = nextOf(rows, now), late = next.filter((x) => x.due < now), on = next.at(-1)!; return late.length ? `${money(sum(late, (x) => x.left))} is late.${on.due >= now ? ` Another ${money(on.left)} has to arrive by ${showDate(on.due)}.` : ''}` : `${money(sum(next, (x) => x.left))} has to arrive by ${showDate(on.due)}.`; };

function Hmrc({ s, e, now, run, banks }: { s: Statement; e: EmployerRow; now: Day; run: boolean; banks: Pick[] }) {
  const rows = s.rows.filter((x) => x.left > 0), next = nextOf(rows, now);
  if (!rows.length) return <Sect title="HMRC"><p>Nothing is owed on pay that has been approved.</p></Sect>;
  // The four figures on the end say which month is meant when it isn't the one HMRC would expect.
  const reference = e.accounts_reference ? payeReference(e.accounts_reference, next[0].upto, now, e.quarterly) : null;
  return <Sect title="HMRC" lead={saying(rows, now)}><Months rows={rows} now={now} name="HMRC" />
    {run && <><Sect title="How to pay it"><Facts items={[['Account name', HMRC_BANK.name], ['Sort code', HMRC_BANK.sort], ['Account number', HMRC_BANK.account], ['Reference', reference ? <b key="r">{reference}</b> : <Link key="r" href="/payroll/settings">Add your Accounts Office reference</Link>], ['Amount', money(sum(next, (x) => x.left))]]} />
      {reference && reference.length > 13 && <p className="sub below">{`The last four figures tell HMRC that it is for ${next[0].label}, because it isn't being paid in the usual month.`}</p>}</Sect>
      <Paid kind="paye" amount={sum(next, (x) => x.left)} now={now} banks={banks} home={e.bank_account_id} reference={reference} /></>}</Sect>;
}
function Pension({ s, e, now, run, banks }: { s: Statement; e: EmployerRow; now: Day; run: boolean; banks: Pick[] }) {
  const rows = s.rows.filter((x) => x.left > 0), name = e.pension_name ?? OWES.pensions;
  if (!rows.length) return e.pension_name ? <Sect title={name}><p>Nothing is owed on pay that has been approved.</p></Sect> : null;
  return <Sect title={name} lead={saying(rows, now)}><Months rows={rows} now={now} name={name} />
    {run && <><p className="more">{`${e.pension_reference ? `Your reference with them is ${e.pension_reference}. ` : ''}Many providers collect it themselves by Direct Debit, and NewBooks then records it when it shows at the bank.`} <Link href="/reports/pension-contributions">What each person paid</Link></p><Paid kind="pensions" amount={sum(nextOf(rows, now), (x) => x.left)} now={now} banks={banks} home={e.bank_account_id} reference={e.pension_reference} /></>}</Sect>;
}
/** Courts, councils, the Child Maintenance Service and anybody else. Each one is paid by itself, so they can be recorded in one go. */
function Others({ s, orders, e, now, run, banks }: { s: Statement; orders: Map<string, Order>; e: EmployerRow; now: Day; run: boolean; banks: Pick[] }) {
  const rows = s.rows.filter((x) => x.left > 0), each = [...Map.groupBy(rows, (x) => x.whose)].map(([whose, xs], i) => ({ i, whose, to: xs[0].to, o: orders.get(whose), left: sum(xs, (x) => x.left), due: xs[0].due, months: xs.map((x) => x.label) }));
  if (!rows.length) return null;
  const how = (o?: Order): string => (!o ? '' : o.kind.startsWith('benefit') ? `Sort code ${DWP_BANK.sort}, account ${DWP_BANK.account}, reference ${o.nino ? ninoText(o.nino) : 'their National Insurance number'}` : o.reference ? `Reference ${o.reference}` : 'The letter they sent says how to pay');
  return <Sect title="Taken from pay for somebody else" lead={saying(rows, now)}>
    <Form act={sentAll}><Table caption="Taken from pay for somebody else" rows={each} keyOf={(x) => x.whose} cols={[
      ...(run ? [{ key: 'pick', label: 'Paid', cell: (x: (typeof each)[number]) => <><input type="checkbox" name="pick" value={x.i} aria-label={`${x.to} has been paid`} /><input type="hidden" name={`whose_${x.i}`} value={x.whose} /><input type="hidden" name={`amount_${x.i}`} value={x.left} /></> }] : []),
      { key: 'to', label: 'To', cell: (x) => <>{x.to}{how(x.o) && <span className="sub">{how(x.o)}</span>}</> }, { key: 'who', label: 'From the pay of', cell: (x) => (x.o ? <><Link href={`/payroll/people/${x.o.employee_id}`}>{x.o.name}</Link><span className="sub">{ORDERS[x.o.kind].name}</span></> : 'Several people') },
      { key: 'due', label: 'Has to arrive by', cell: (x) => <>{showDate(x.due)}{x.due < now && <Tell tone="bad">Late</Tell>}<span className="sub">{x.months.length > 1 ? `${x.months.length} months` : x.months[0]}</span></> }, { key: 'left', label: 'Amount', kind: 'money' }]} />
      {run && <><div className="row below"><Field label="Day they were paid"><input type="date" name="date" defaultValue={now} max={now} required /></Field><Field label="From"><select name="bank" defaultValue={e.bank_account_id ?? undefined}><Options list={banks} /></select></Field></div><div className="buttons"><Send>Record the ticked ones as paid</Send></div></>}</Form>
    {run && <Open label="A different amount was paid"><Form act={sentOn}><input type="hidden" name="kind" value="pay_other" /><Field label="Who it went to"><select name="whose" required defaultValue=""><Options none="Choose" list={each.map((x) => ({ id: x.whose, label: `${x.to}${x.o ? `, from ${x.o.name}` : ''}, ${money(x.left)}` }))} /></select></Field>
      <div className="row"><Field label="What was paid"><input name="amount" inputMode="decimal" className="n" placeholder="0.00" required /></Field><Field label="Day it was paid"><input type="date" name="date" defaultValue={now} max={now} required /></Field><Field label="From"><select name="bank" defaultValue={e.bank_account_id ?? undefined}><Options list={banks} /></select></Field></div><div className="buttons"><Send>Record it</Send></div></Form></Open>}
    <p className="more">The law sets the 19th for child maintenance and benefit debts. It gives no day for courts and councils, so the 19th there is only a reminder.</p></Sect>;
}

export default async function OwedPage({ searchParams }: { searchParams: Query }) {
  const c = await screen('payroll.view', 'payroll'), q = await query(searchParams), n = limitOf(q), run = allowed(c, 'payroll.run'), e = await employer(c);
  if (!e) return <Page title="HMRC and pensions" lead="Once payroll is set up, what is owed to HMRC, the pension provider and anybody else is worked out here from each pay run." actions={run && <Go href="/payroll/settings">Set up payroll</Go>}><Empty>Nothing is owed yet.</Empty></Page>;
  const [paye, pensions, other, orders, banks, sent] = await Promise.all([owedOf(c, 'paye'), owedOf(c, 'pensions'), owedOf(c, 'pay_other'),
    c.db.q<Order>("select o.id, o.kind, o.payee, o.reference, o.employee_id, e.first_names || ' ' || e.last_name as name, e.nino from employee_orders o join employees e on e.id = o.employee_id where o.org_id = $1", [c.org.id]), bankList(c),
    c.db.q<Sent>("select p.id, p.kind, p.whose, p.date, p.amount, p.reference, p.cancelled_on, p.cancel_reason, p.journal_id, b.name as bank from pay_payments p left join bank_accounts b on b.id = p.bank_account_id where p.org_id = $1 and p.kind <> 'wages' order by p.date desc, p.created_at desc, p.id limit $2", [c.org.id, n + 1])]);
  const by = new Map(orders.map((o) => [o.id, o])), to = (x: Sent): string => (x.kind === 'paye' ? 'HMRC' : x.kind === 'pensions' ? e.pension_name ?? 'Pension' : by.get(x.whose)?.payee ?? upper(x.whose)), left = paye.left + pensions.left + other.left, base = { now: c.today, run, banks, e };
  return <Page title="HMRC and pensions" lead={left > 0 ? `${money(left)} is owed on pay that has been approved. NewBooks doesn't move money, so pay it at your bank. It is recorded here when it shows on your bank statement, or when you say so.` : 'Everything taken from pay has been sent on.'}>
    <Hmrc s={paye} {...base} /><Pension s={pensions} {...base} /><Others s={other} orders={by} {...base} />
    <Sect title="Paid before"><Table caption="Payments to HMRC, pensions and others" rows={sent.slice(0, n)} tone={(x) => (x.cancelled_on ? 'off' : undefined)} empty="Nothing has been recorded yet." cols={[
      { key: 'date', label: 'Paid', kind: 'date' }, { key: 'to', label: 'To', cell: (x) => <>{to(x)}{x.kind === 'pay_other' && by.get(x.whose) && <span className="sub">{`From the pay of ${by.get(x.whose)!.name}`}</span>}{x.cancelled_on && <span className="sub">{`Taken back on ${showDate(x.cancelled_on)}: ${x.cancel_reason}`}</span>}</> }, ...(sent.some((x) => x.reference) ? [{ key: 'reference', label: 'Reference' }] : []), { key: 'bank', label: 'From' }, { key: 'amount', label: 'Amount', kind: 'money' },
      ...(run && sent.some((x) => !x.cancelled_on) ? [{ key: 'do', label: '', cell: (x: Sent) => (x.cancelled_on ? null : <div className="row-do"><Over label="Undo" title={`${money(x.amount)} to ${to(x)} on ${showDate(x.date)}`} lead="Take it back if it was never paid, or if the bank sent it back. It is then owed again."><Form act={notSent}><input type="hidden" name="id" value={x.id} /><Field label="What happened"><input name="why" required maxLength={200} placeholder="The bank sent it back, for example" /></Field><div className="buttons"><Send>Take it back</Send></div></Form></Over></div>) }] : [])]} />
      <More rows={sent} n={n} q={q} path="/payroll/owed" /></Sect>
  </Page>;
}
