import { dropRate, item, order, rate } from '../../do';
import { Choose, When } from '@/components/choose';
import { Field, Form, Open, Over, Send } from '@/components/form';
import { type Pick, Options } from '@/components/lines';
import { More } from '@/components/list';
import { RateFields, daysText, payText } from '@/components/pay';
import { Table } from '@/components/table';
import { Note, Sect, Status } from '@/components/ui';
import { accountsFor, departmentList, fundList } from '@/server/choices';
import type { Ctx } from '@/server/context';
import type { Whole } from '@/server/domain/employees';
import type { Item, OrderRow } from '@/server/payroll/build';
import { ORDERS } from '@/server/payroll/deductions';
import { LINES } from '@/server/payroll/slip';
import { type Day, showDate } from '@/lib/dates';
import { money, qtyText, sum } from '@/lib/money';

/** The dates something counts between, in words. */
const span = (x: { from: Day; to: Day | null }, now: Day): string => (!x.to ? `From ${showDate(x.from)}` : x.to < now ? `Ended on ${showDate(x.to)}` : `${showDate(x.from)} to ${showDate(x.to)}`);
function Stop({ act, name, id, now, what }: { act: typeof item; name: 'item' | 'order'; id: string; now: Day; what: string }) {
  return <Over label="Stop" title={`Stop ${what}`}><Form act={act}><input type="hidden" name="do" value="stop" /><input type="hidden" name={name} value={id} /><Field label="Last day it counts" hint="Pay days after this leave it out"><input type="date" name="on" defaultValue={now} required /></Field><div className="buttons"><Send>Stop it</Send></div></Form></Over>;
}

function ItemForm({ id, now, accounts }: { id: string; now: Day; accounts: Pick[] }) {
  return <Form act={item}><input type="hidden" name="id" value={id} />
    <Choose name="kind" label="What it is" value="bonus" list={[
      { id: 'bonus', label: 'A bonus', what: 'Taxed, with National Insurance.' }, { id: 'commission', label: 'Commission', what: 'Taxed, with National Insurance.' }, { id: 'other', label: 'Other pay', what: 'Such as a car allowance. Taxed, with National Insurance.' },
      { id: 'expenses', label: 'Expenses paid back', what: 'Not taxed, because it only gives back what they spent on work.' }, { id: 'benefit', label: 'A benefit taxed through their pay', what: 'Such as medical cover. They pay tax on its value, but aren\'t paid it. Most benefits other than vans and medical cover have to be registered with HMRC before the tax year begins. NewBooks can\'t do this for a company car, because HMRC wants details of the car with each report.' },
      { id: 'sacrifice', label: 'Salary they give up for something else', what: 'Such as a bicycle or more pension. It comes off before tax and National Insurance, and can\'t take them below the minimum wage.' }, { id: 'deduct', label: 'A deduction', what: 'Such as a season ticket loan or union fees. It comes off after tax, and they have to have agreed to it in writing.' }]}>
      <div className="row"><Field label="What it is for" hint="As it reads on their payslip"><input name="name" maxLength={80} required /></Field><Field label="Each pay day"><input name="amount" inputMode="decimal" className="n" placeholder="0.00" required /></Field></div>
      <When is="expenses"><Field label="Account the cost belongs to"><select name="account" required defaultValue=""><Options list={accounts} none="Choose" /></select></Field></When>
      <When is="deduct"><Field label="Account it goes to" hint="Choose the loan's account if they are paying one back"><select name="account" defaultValue=""><Options list={accounts} none="Owed to somebody else, until you pay it on" /></select></Field></When>
    </Choose>
    <div className="row"><Field label="From"><input type="date" name="from" defaultValue={now} required /></Field><Field label="Until" hint="If you know the last day"><input type="date" name="to" /></Field><Field label="Stop after" hint="Once this much has gone through in all"><input name="stop_at" inputMode="decimal" className="n" placeholder="0.00" /></Field></div>
    <div className="buttons"><Send>Add it to their pay</Send></div>
  </Form>;
}
function OrderForm({ id, now }: { id: string; now: Day }) {
  const amount = (label: string, hint: string) => <Field label={label} hint={hint}><input name="amount" inputMode="decimal" className="n" placeholder="0.00" required /></Field>, owed = (hint: string, need?: boolean) => <Field label="Total owed" hint={hint}><input name="owed" inputMode="decimal" className="n" placeholder="0.00" required={need} /></Field>;
  return <Form act={order}><input type="hidden" name="id" value={id} />
    <Choose name="kind" label="What kind of order it is" none="Choose" list={Object.entries(ORDERS).map(([k, o]) => ({ id: k, label: o.name }))}>
      <When is={Object.keys(ORDERS).join(' ')}>
        <div className="row"><Field label="Who the money goes to" hint="As the order gives it"><input name="payee" maxLength={100} required /></Field><Field label="Their reference"><input name="reference" maxLength={60} /></Field></div>
        <div className="row">
          <When is="child">{amount('To take each pay day', 'NewBooks always leaves them at least 60% of their take-home pay, and carries over what is short')}</When>
          <When is="court debt">{amount('Normal deduction', 'Each pay day, from the order')}<Field label="Protected earnings" hint="What they must be left with each pay day, from the order"><input name="protect" inputMode="decimal" className="n" placeholder="0.00" required /></Field>{owed('If the order gives one')}</When>
          <When is="benefit_fixed">{amount('To take each pay day', 'From the letter')}{owed('If the letter gives one')}</When>
          <When is="benefit benefit_higher">{owed('If the letter gives one. The amount each time comes from the official table.')}</When>
          <When is="fine council council_wales">{owed('The amount each time comes from the official table', true)}</When>
        </div>
        <div className="row"><Field label="Day it arrived" hint="Older orders of the same kind come first"><input type="date" name="received" defaultValue={now} required /></Field><Field label="Take it from" hint="If the order gives a later day"><input type="date" name="from" /></Field></div>
        <label className="tick"><input type="checkbox" name="fee" value="yes" /><span>Take £1 more each time for our costs<small>The law allows this. It isn&apos;t taken when it would leave them with too little.</small></span></label>
      </When>
    </Choose>
    <p className="sub">An earnings arrestment from Scotland follows other rules, which NewBooks doesn&apos;t work out. Work out the amount from the schedule, and add it above as a deduction.</p>
    <div className="buttons"><Send>Add this order</Send></div>
  </Form>;
}

/** What somebody is paid, what is added or taken each time, and their payslips. */
export async function PayView({ c, p, run, n, q, path }: { c: Ctx; p: Whole; run: boolean; n: number; q: Record<string, string>; path: string }) {
  const [departments, funds, accounts, refs, slips] = await Promise.all([
    departmentList(c), fundList(c), run ? accountsFor(c, 'coding') : [], c.db.q<{ id: string; reference: string | null }>('select id, reference from employee_orders where org_id = $1 and employee_id = $2', [c.org.id, p.id]),
    c.db.q<{ id: string; number: string; pay_day: Day; status: string; gross: number; tax: number; ni_employee: number; net: number }>("select s.id, r.number, r.pay_day, r.status, s.gross, s.tax, s.ni_employee, s.net from payslips s join pay_runs r on r.id = s.run_id where s.org_id = $1 and s.employee_id = $2 and r.status <> 'cancelled' order by r.pay_day desc, r.number desc, s.id", [c.org.id, p.id]),
  ]);
  const rows = [...p.pay].sort((a, b) => (a.from < b.from ? 1 : -1)), now = rows.find((r) => r.from <= c.today) ?? rows.at(-1), named = (l: Pick[], id: string | null) => l.find((x) => x.id === id)?.label, where = (r: (typeof rows)[number]) => [named(departments, r.departmentId), named(funds, r.fundId)].filter(Boolean).join(', ');
  const through = p.past.flatMap((x) => x.lines), had = (id: string): number => Math.abs(sum(through.filter((l) => l.itemId === id), (l) => l.amount)), over = (x: { to: Day | null }) => !!x.to && x.to < c.today, off = (x: { to: Day | null }) => (over(x) ? 'off' : undefined), last = <T extends { to: Day | null }>(xs: T[]): T[] => [...xs.filter((x) => !over(x)), ...xs.filter(over)];
  return <>
    <Sect title="What they are paid">
      {!rows.length && <Note tone="hold">Nothing has been entered yet, so they can&apos;t be paid.</Note>}
      {rows.length > 0 && <Table caption="What they are paid" rows={rows} keyOf={(r) => r.from} tone={(r) => (r !== now && r.from <= c.today ? 'off' : undefined)} cols={[
        { key: 'from', label: 'From', cell: (r) => <>{showDate(r.from)}{r === now ? <span className="sub">Now</span> : r.from > c.today ? <span className="sub">Not yet</span> : null}</> }, { key: 'amount', label: 'Pay', cell: payText },
        { key: 'hours', label: 'Hours a week', cell: (r) => (r.hours ? qtyText(r.hours) : r.basis === 'hourly' ? 'Entered each time' : 'Not given') }, { key: 'works', label: 'Days', cell: (r) => daysText(r.works) },
        ...(rows.some(where) ? [{ key: 'where', label: 'Cost goes to', cell: where }] : []),
        ...(run && rows.length > 1 ? [{ key: 'do', label: '', cell: (r: (typeof rows)[number]) => (r === rows.at(-1) ? null : <Form act={dropRate} className="plain-form" sure={`Take off the pay from ${showDate(r.from)}? They go back to what they were on before it.`}><input type="hidden" name="id" value={p.id} /><input type="hidden" name="from" value={r.from} /><Send kind="link">Take off</Send></Form>) }] : [])]} />}
      {run && <Open label={rows.length ? 'Change what they are paid' : 'Enter what they are paid'} kind={rows.length ? 'plain' : 'main'}><Form act={rate}><input type="hidden" name="id" value={p.id} /><Field label="From" hint={rows.length ? 'If they have been paid for that day already, their next pay puts the difference right.' : undefined}><input type="date" name="from" defaultValue={rows.length ? c.today : p.started} required /></Field><RateFields p={now} departments={departments} funds={funds} /><div className="buttons"><Send>Save their pay</Send></div></Form></Open>}
    </Sect>
    {(run || p.items.length > 0) && <Sect title="Added or taken each pay day" lead={p.items.length ? undefined : 'Bonuses, allowances, benefits and deductions that repeat. Anything for one pay day is added to the pay run itself.'}>
      {p.items.length > 0 && <Table caption="Added or taken each pay day" rows={last(p.items)} tone={off} cols={[
        { key: 'name', label: 'What', cell: (i: Item) => <>{i.name}<span className="sub">{LINES[i.kind].name}</span></> }, { key: 'amount', label: 'Each time', kind: 'money' }, { key: 'when', label: 'When', kind: 'date', cell: (i) => span(i, c.today) }, { key: 'had', label: 'So far', kind: 'money', cell: (i) => <>{money(had(i.id), { symbol: false })}{i.stopAt !== null && <span className="sub">{`of ${money(i.stopAt)}`}</span>}</> },
        ...(run ? [{ key: 'do', label: '', cell: (i: Item) => (over(i) ? null : <Stop act={item} name="item" id={i.id} now={c.today} what={i.name} />) }] : [])]} />}
      {run && <Open label="Add something regular"><ItemForm id={p.id} now={c.today} accounts={accounts} /></Open>}
    </Sect>}
    {(run || p.orders.length > 0) && <Sect title="Orders to take money from their pay" lead={p.orders.length ? undefined : 'From a court, a council, the Child Maintenance Service or DWP. You have to follow them once they arrive.'}>
      {p.orders.length > 0 && <Table caption="Orders to take money from their pay" rows={last(p.orders)} tone={off} cols={[
        { key: 'payee', label: 'Paid to', cell: (o: OrderRow) => <>{o.payee}<span className="sub">{[ORDERS[o.kind].name, refs.find((r) => r.id === o.id)?.reference].filter(Boolean).join(', ')}</span></> },
        { key: 'amount', label: 'Each time', cell: (o) => <>{ORDERS[o.kind].fixed ? money(o.amount) : 'From the official table'}{(o.protect > 0 || o.fee) && <span className="sub">{[o.protect > 0 && `Leaves them ${money(o.protect)}`, o.fee && '£1 more for costs'].filter(Boolean).join('. ')}</span>}</> },
        { key: 'when', label: 'When', kind: 'date', cell: (o) => span(o, c.today) }, { key: 'taken', label: 'So far', kind: 'money', cell: (o) => <>{money(o.taken, { symbol: false })}{o.owed !== null && <span className="sub">{o.taken >= o.owed ? 'All of it' : `of ${money(o.owed)}`}</span>}{o.behind > 0 && <span className="sub">{`${money(o.behind)} behind`}</span>}</> },
        ...(run ? [{ key: 'do', label: '', cell: (o: OrderRow) => (over(o) || (o.owed !== null && o.taken >= o.owed) ? null : <Stop act={order} name="order" id={o.id} now={c.today} what={`the order from ${o.payee}`} />) }] : [])]} />}
      {run && <Open label="Add an order"><OrderForm id={p.id} now={c.today} /></Open>}
    </Sect>}
    <Sect title="Payslips">
      <Table caption="Payslips" rows={slips.slice(0, n)} href={(s) => `/payroll/slips/${s.id}`} empty="They haven't been paid here yet." cols={[{ key: 'pay_day', label: 'Pay day', kind: 'date' }, { key: 'number', label: 'Pay run', cell: (s) => <>{s.number}{s.status !== 'paid' && <span className="sub"><Status of="pay_run" is={s.status} /></span>}</> }, { key: 'gross', label: 'Pay', kind: 'money' }, { key: 'tax', label: 'Tax', kind: 'money' }, { key: 'ni_employee', label: 'National Insurance', kind: 'money' }, { key: 'net', label: 'Take-home', kind: 'money' }]} />
      <More rows={slips} n={n} q={q} path={path} />
    </Sect>
  </>;
}
