import Link from 'next/link';
import { notFound } from 'next/navigation';
import { line } from '../../do';
import { Choose, When } from '@/components/choose';
import { Field, Form, Open, Over, Send } from '@/components/form';
import { type Pick, Options } from '@/components/lines';
import { box, payText, sortText } from '@/components/pay';
import { Table } from '@/components/table';
import { Facts, Get, Head, Mark, Sect, Status } from '@/components/ui';
import { accountsFor } from '@/server/choices';
import { allowed } from '@/server/context';
import { payYears } from '@/server/domain/pay-year';
import { type Run, type RunFlag, type Workings, runName } from '@/server/domain/payroll';
import type { Frequency } from '@/server/payroll/calendar';
import type { Working } from '@/server/payroll/explain';
import { LINES, STATUTORY, type LineKind } from '@/server/payroll/slip';
import { idOf, screen } from '@/server/session';
import { type Day, showDate } from '@/lib/dates';
import { money, qtyText, sum } from '@/lib/money';
import { full } from '@/lib/words';

interface Line { id: string; key: string; kind: LineKind; name: string; amount: number; quantity: number | null; rate: number | null; account_id: string | null; who: string | null; was: number | null; note: string | null }
const plain = (n: number): string => money(n, { symbol: false }), own = (l: Line) => l.key.startsWith('own:'), TIMED: readonly LineKind[] = ['hours', 'overtime'];
/** What can be typed. Statutory pay follows from time away, so it is never one of these. */
const ADD: { id: LineKind; label: string }[] = (['bonus', 'commission', 'overtime', 'holiday', 'other', 'expenses', 'benefit', 'notice', 'leaving', 'redundancy', 'deduct', 'sacrifice', 'salary'] as LineKind[]).map((id) => ({ id, label: LINES[id].name }));

/** One of the figures in a sum, with the smaller ones that make it. */
function Steps({ w }: { w: Working }) {
  return <ol className="steps">{w.steps.map((s, i) => <li key={i} className={s.total ? 'total' : undefined}><div><b>{s.label}</b>{s.note && <p>{s.note}</p>}{s.items && s.items.length > 0 && <ul>{s.items.map((x) => <li key={x.text}><span>{x.text}</span><span className="n">{plain(x.amount)}</span></li>)}</ul>}</div>{s.amount !== undefined && <span className="n">{money(s.amount)}</span>}</li>)}</ol>;
}
function ChangeLine({ l, run, person }: { l: Line; run: string; person: string }) {
  const hours = l.kind === 'hours' && l.key.startsWith('pay:'), minus = l.amount < 0;
  return <Over label="Change" title={l.name}><Form act={line}><input type="hidden" name="run" value={run} /><input type="hidden" name="person" value={person} /><input type="hidden" name="key" value={l.key} />
    {hours ? <><input type="hidden" name="by" value="hours" /><Field label={`Hours at ${money(l.rate ?? 0)}`}><input name="quantity" inputMode="decimal" className="n" defaultValue={l.who || l.quantity ? qtyText(l.quantity ?? 0) : ''} required /></Field></>
      : <Field label={minus ? 'Amount to take off' : 'Amount'}><input name="amount" inputMode="decimal" className="n" defaultValue={box(Math.abs(l.amount))} required /></Field>}
    <Field label="Why" hint={hours || own(l) ? 'If it needs explaining' : 'Whoever approves this sees it'}><input name="note" maxLength={200} defaultValue={l.note ?? ''} required={!hours && !own(l)} /></Field>
    <div className="buttons"><Send>Save</Send></div></Form></Over>;
}
function AddLine({ run, person, accounts, rate }: { run: string; person: string; accounts: Pick[]; rate: number | null }) {
  const rest = ADD.filter((k) => !TIMED.includes(k.id)).map((k) => k.id).join(' ');
  return <Form act={line}><input type="hidden" name="run" value={run} /><input type="hidden" name="person" value={person} />
    <Choose name="kind" label="What it is for" none="Choose" list={ADD}>
      <When is={ADD.map((k) => k.id).join(' ')}>
        <div className="row"><Field label="How it reads on the payslip" hint="Leave it empty to use the name above"><input name="name" maxLength={80} /></Field>
          <When is="overtime"><Field label="Hours"><input name="quantity" inputMode="decimal" className="n" required /></Field><Field label="Rate an hour" hint={rate ? `Their usual rate is ${money(rate)}` : undefined}><input name="rate" inputMode="decimal" className="n" defaultValue={rate ? box(Math.round(rate * 1.5)) : ''} required /></Field><input type="hidden" name="by" value="hours" /></When>
          <When is={rest}><Field label="Amount"><input name="amount" inputMode="decimal" className="n" placeholder="0.00" required /></Field></When></div>
        <When is="expenses"><Field label="Account the cost belongs to"><select name="account" required defaultValue=""><Options list={accounts} none="Choose" /></select></Field></When>
        <When is="deduct"><Field label="Account it goes to" hint="Choose the loan's account if they are paying one back"><select name="account" defaultValue=""><Options list={accounts} none="Owed to somebody else, until you pay it on" /></select></Field></When>
        <When is="leaving"><p className="sub">Compensation is free of tax up to £30,000 for the same job. Pay for notice they don&apos;t work is taxed, so add it as pay in place of notice.</p></When>
        <When is="benefit"><p className="sub">They are taxed on its value, but aren&apos;t paid it.</p></When>
        <Field label="Why" hint="If whoever approves it should know"><input name="note" maxLength={200} /></Field>
      </When>
    </Choose>
    <div className="buttons"><Send>Add it</Send></div></Form>;
}

export default async function Payslip({ params }: { params: Promise<{ id: string }> }) {
  const c = await screen('payroll.view', 'payroll'), id = await idOf(params);
  const [s] = await c.db.q<any>('select s.*, to_jsonb(r) as run, k.frequency, e.number, e.first_names, e.last_name, e.job, d.name as department, f.name as fund from payslips s join pay_runs r on r.id = s.run_id join pay_schedules k on k.id = r.schedule_id join employees e on e.id = s.employee_id left join departments d on d.id = s.department_id left join funds f on f.id = s.fund_id where s.org_id = $1 and s.id = $2', [c.org.id, id]);
  if (!s) notFound();
  const run = s.run as Run, w = s.workings as Workings, name = `${s.first_names} ${s.last_name}`, draft = run.status === 'draft' && allowed(c, 'payroll.run');
  const [lines, held, years, order, accounts, rates] = await Promise.all([
    c.db.q<Line>('select l.*, u.name as who from payslip_lines l left join users u on u.id = l.by_hand where l.org_id = $1 and l.payslip_id = $2 order by l.line_no', [c.org.id, id]),
    c.db.q<{ id: string; payee: string; reference: string | null; amount: number; fee: number }>('select o.id, o.payee, o.reference, t.amount, t.fee from payslip_orders t join employee_orders o on o.id = t.order_id where t.org_id = $1 and t.payslip_id = $2 and t.amount + t.fee > 0 order by o.received_on, o.payee, o.id', [c.org.id, id]),
    payYears(c, run.tax_year, [s.employee_id], run),
    c.db.q<{ id: string; name: string }>("select s.id, e.first_names || ' ' || e.last_name as name from payslips s join employees e on e.id = s.employee_id where s.org_id = $1 and s.run_id = $2 order by lower(e.last_name), lower(e.first_names), e.number", [c.org.id, run.id]),
    draft ? accountsFor(c, 'coding') : [], c.db.q<{ key: string; basis: 'salary' | 'hourly'; amount: number }>("select 'pay:' || from_date::text as key, basis, amount from employee_pay where org_id = $1 and employee_id = $2", [c.org.id, s.employee_id]),
  ]);
  const y = years.get(s.employee_id), at = order.findIndex((o) => o.id === id), near = [order[at - 1], order[at + 1]], pay = lines.filter((l) => l.kind !== 'deduct' && l.kind !== 'benefit'), benefits = lines.filter((l) => l.kind === 'benefit'), taken = lines.filter((l) => l.kind === 'deduct'), flags = (s.flags as RunFlag[]).filter((f) => run.status === 'draft' || run.status === 'submitted' || f.level !== 'stop');
  const detail = (l: Line): string => [l.quantity && l.rate ? `${qtyText(l.quantity)} hours at ${money(l.rate)}` : '', l.kind === 'salary' && !own(l) && rates.find((r) => r.key === l.key) ? payText(rates.find((r) => r.key === l.key)!) : '', (STATUTORY as readonly string[]).includes(l.kind) || l.kind === 'ssp' ? (l.quantity ? `${qtyText(l.quantity)} days` : '') : '', l.who ? `${own(l) ? 'Added' : 'Changed'} by ${l.who}${l.was !== null && l.was !== l.amount && !own(l) && l.kind !== 'hours' ? `. NewBooks worked out ${money(l.was)}` : ''}` : '', l.note ?? ''].filter(Boolean).map(full).join(' ');
  type Off = { name: string; amount: number; sub?: string; l?: Line };
  const off: Off[] = [{ name: s.tax < 0 ? 'Income Tax given back' : 'Income Tax', amount: s.tax, sub: `Code ${s.tax_code}${s.tax_week1 ? ', on this pay alone' : ''}` }, { name: 'National Insurance', amount: s.ni_employee, sub: `Letter ${s.ni_letter}` }, ...(s.student ? [{ name: 'Student loan', amount: s.student, sub: `Plan ${s.loan_plan}` }] : []), ...(s.postgrad ? [{ name: 'Postgraduate loan', amount: s.postgrad }] : []), ...(s.pension_employee ? [{ name: s.pension_employee < 0 ? 'Pension given back' : 'Pension', amount: s.pension_employee }] : []),
    ...held.map((h) => ({ name: h.payee, amount: h.amount + h.fee, sub: [h.reference && `Reference ${h.reference}`, h.fee ? `${money(h.fee)} for your costs` : ''].filter(Boolean).join('. ') || undefined })), ...taken.map((l) => ({ name: l.name, amount: -l.amount, sub: detail(l) || undefined, l }))];
  const does = (l?: Line) => l && draft ? <div className="row-do"><ChangeLine l={l} run={run.id} person={s.employee_id} />{l.who && <Form act={line} className="plain-form"><input type="hidden" name="run" value={run.id} /><input type="hidden" name="person" value={s.employee_id} /><input type="hidden" name="key" value={l.key} /><input type="hidden" name="do" value="clear" /><Send kind="link">{own(l) ? 'Take away' : 'Undo'}</Send></Form>}</div> : null;
  const hourly = rates.filter((r) => r.basis === 'hourly').at(-1)?.amount ?? null, act = draft ? [{ key: 'do', label: '' }] : [];
  return <div className="page">
    <Head part="payment" kind={run.status === 'cancelled' ? 'Cancelled payslip' : ['approved', 'paid'].includes(run.status) ? 'Payslip' : 'Draft payslip'} number={run.number} title={name} back={{ href: `/payroll/runs/${run.id}`, label: run.kind === 'extra' ? 'Extra pay run' : `Pay for ${runName(run, { frequency: s.frequency as Frequency })}` }} status={<Status of="pay_run" is={run.status} />}
      lead={`${money(s.net)}${s.net > 0 ? ` ${run.status === 'paid' ? 'paid' : 'to be paid'} on ${showDate(run.status === 'paid' ? run.paid_on as Day : run.bank_day)}` : ' to pay'}.`} actions={<Get plain href={`/api/papers/payslip/${id}`}>Download the payslip</Get>} />
    <div className="main-side sect">
      <div>
        {flags.length > 0 && <Sect title="What NewBooks noticed"><ul className="checks">{flags.map((f) => <li key={f.text}><Mark tone={f.level === 'stop' ? 'hold' : f.level === 'look' ? 'wait' : 'quiet'} /><span>{f.text}</span></li>)}</ul></Sect>}
        <Sect title="Pay">
          <Table caption="Pay" rows={[...pay.map((l) => ({ id: l.id, name: l.name, amount: l.amount, sub: detail(l), l })), ...(s.pension_given ? [{ id: 'given', name: 'Given up for their pension', amount: -s.pension_given, sub: '', l: undefined }] : [])]} empty={draft ? 'Nothing has been added yet.' : 'There is no pay on this payslip.'} total={{ name: 'Pay before deductions', amount: money(s.gross) }}
            cols={[{ key: 'name', label: 'What', cell: (r) => <>{r.name}{r.sub && <span className="sub">{r.sub}</span>}</> }, { key: 'amount', label: 'Amount', kind: 'money' }, ...act.map((a) => ({ ...a, cell: (r: { l?: Line }) => does(r.l) }))]} />
          {benefits.length > 0 && <Table caption="Benefits taxed with this pay" rows={benefits} cols={[{ key: 'name', label: 'Taxed with it, but not paid', cell: (l) => <>{l.name}{detail(l) && <span className="sub">{detail(l)}</span>}</> }, { key: 'amount', label: 'Amount', kind: 'money' }, ...act.map((a) => ({ ...a, cell: (l: Line) => does(l) }))]} />}
          {draft && <Open label="Add to this payslip"><AddLine run={run.id} person={s.employee_id} accounts={accounts} rate={hourly} /></Open>}
        </Sect>
        <Sect title="Taken off"><Table caption="Taken off" rows={off} keyOf={(r, i) => `${r.name} ${i}`} total={{ name: 'Paid to them', amount: money(s.net) }} cols={[{ key: 'name', label: 'What', cell: (r) => <>{r.name}{r.sub && <span className="sub">{r.sub}</span>}</> }, { key: 'amount', label: 'Amount', kind: 'money' }, ...(taken.length ? act : []).map((a) => ({ ...a, cell: (r: Off) => does(r.l) }))]} /></Sect>
        <Sect title="How it was worked out" lead="Every figure comes from HMRC's published rules, one step at a time."><div className="stack">{(w.steps ?? []).map((x) => <details key={x.title}><summary>{`${x.title}: ${money(sum(x.steps.filter((k) => (x.steps.some((z) => z.total) ? k.total : x.title === 'Pension' ? k.label.startsWith('Their') || k.label.startsWith('Given') : x.title === 'Orders' ? k !== x.steps[0] : true)), (k) => k.amount ?? 0))}`}</summary><div className="below"><Steps w={x} /></div></details>)}</div></Sect>
      </div>
      <div>
        <Sect title="Details"><Facts items={[['Payroll number', <Link key="p" href={`/payroll/people/${s.employee_id}`}>{s.number}</Link>], ['Job', s.job], ['Pay day', showDate(run.pay_day)], ['Paid into', w.account ? `${sortText(w.sortCode)} ending ${w.account.slice(-4)}` : 'No bank details'], ['Cost goes to', [s.department, s.fund].filter(Boolean).join(', ') || null], ['Hours', s.hours ? qtyText(s.hours) : null]]} />{['approved', 'paid'].includes(run.status) && <p className="more below"><Link href={`/trail/payslip/${id}`}>From this payslip to the bank</Link></p>}</Sect>
        <Sect title="What it costs you"><Facts items={[['Pay before deductions', money(s.gross)], ['National Insurance', money(s.ni_employer + s.class1a)], ['Pension', s.pension_employer ? money(s.pension_employer) : null], ['In all', <b key="t">{money(s.gross + s.ni_employer + s.class1a + s.pension_employer)}</b>]]} /></Sect>
        {y && <Sect title="Since 6 April"><Facts items={[['Taxable pay', money(y.taxable)], ['Income Tax', money(y.tax)], ['National Insurance', money(sum(y.ni, (k) => k.employee))], ['Student loans', y.student + y.postgrad ? money(y.student + y.postgrad) : null], ['Pension', y.pensionNet + y.pensionOther ? money(y.pensionNet + y.pensionOther) : null]]} /><p className="sub below">With this payslip counted.</p></Sect>}
        {(near[0] || near[1]) && <Sect title="In this pay run"><ul className="papers">{near[0] && <li><Link href={`/payroll/slips/${near[0].id}`}>{`Before: ${near[0].name}`}</Link></li>}{near[1] && <li><Link href={`/payroll/slips/${near[1].id}`}>{`Next: ${near[1].name}`}</Link></li>}</ul></Sect>}
      </div>
    </div>
  </div>;
}
