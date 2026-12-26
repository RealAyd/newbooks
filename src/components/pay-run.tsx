import { bankPay, checkBank, finish, release, stopBank } from '@/app/(app)/payables/do';
import { Choose, When } from './choose';
import { Field, Form, Send } from './form';
import { Table } from './table';
import { when } from './trail';
import { Get, Note, Sect, Tell } from './ui';
import { Who } from './who';
import type { Ctx } from '@/server/context';
import { canEmail } from '@/server/core';
import { expectTaken, payList } from '@/server/domain/payables';
import { type BankPayment, type FilePlan, bankPayments, filePlan, paysClosed, whyFailed } from '@/server/domain/paying';
import { HOME, cash } from '@/lib/currency';
import { type Day, showDate } from '@/lib/dates';
import { money, sum } from '@/lib/money';

/** What the file is, when it would arrive, and whether one has been made already. For a payment run and for a pay run. */
export function FileFor({ p, href, many }: { p: FilePlan; href: string; many: boolean }) {
  const own = p.layout !== 'list';
  return <>
    {p.files > 0 && <Note tone="hold">{`${p.files === 1 ? 'A file has' : `${p.files} files have`} been made for this already, last by ${p.filedBy ?? 'NewBooks'} on ${when(p.filedAt!)}. Uploading more than one would pay everyone twice.`}</Note>}
    {p.why && <Note tone="hold">{p.why}</Note>}
    {p.notYet && <Note tone="hold">{`HSBC only takes a file on the day it is to be paid, so download it on ${showDate(p.day)}.`}</Note>}
    <div className="buttons"><Get href={href}>{own ? 'Download the file for the bank' : 'Download the payment list'}</Get></div>
    <p className="sub">{own ? `For ${p.name}. It would be paid on ${showDate(p.day)}${many ? `, and shows on your statement as ${p.asOne ? 'one amount' : 'one amount for each payment'}` : ''}.` : p.why ? 'Make each payment at your bank from this list.' : 'Make each payment at your bank from this list. If your bank takes a file of payments, say which under Settings and this becomes that file.'}</p>
  </>;
}

const OPEN = ['asking', 'waiting', 'agreed'];
const stateOf = (b: BankPayment | undefined) => (!b ? null : b.status === 'failed' ? <Tell tone="bad">{b.reason ? whyFailed(b.reason) : b.problem ?? whyFailed(null)}</Tell> : b.status === 'sent' ? <Tell tone="hold">{`The bank has paid it. ${b.problem ?? 'It is being recorded.'}`}</Tell> : b.status === 'agreed' ? <Tell tone="good">Agreed, and the bank is making it</Tell> : <><Tell tone="hold">{b.status === 'asking' ? 'Not known if the bank has it' : 'Waiting to be agreed at the bank'}</Tell>{b.problem && <span className="sub">{b.problem}</span>}</>);

/** Paying an approved run: a file to upload, or a payment to agree at the bank for each supplier, and recording what has been paid. */
export async function PayRun({ c, id, date, currency, paid }: { c: Ctx; id: string; date: Day; currency: string; /** How many suppliers have been paid from it already. */ paid: number }) {
  // A supplier whose bank details have changed stops the whole run, and the page says so in place of a way to pay.
  const list = await payList(c, id).then((x) => x.lines, (e: Error) => e.message);
  if (typeof list === 'string') return <Sect title="Pay it at your bank"><Note tone="bad">{list}</Note></Sect>;
  const home = currency === HOME, [plan, banked, took] = await Promise.all([filePlan(c, id), bankPayments(c, id), home ? [] : expectTaken(c, id).catch(() => [])]), closed = paysClosed(c), at = new Map(banked.map((b) => [b.supplier_id, b]));
  const busy = banked.filter((b) => OPEN.includes(b.status) || (b.status === 'sent' && !b.payment_id)), free = list.filter((l) => !busy.some((b) => b.supplier_id === l.supplier_id)), total = sum(list, (l) => l.amount), say = (n: number) => cash(n, currency), early = date > c.today;
  return <Sect title="Pay it at your bank" lead={`Everything here has been approved. ${home ? 'Upload a file at your bank' : 'Make the payments at your bank'}${home && !closed ? ', or agree each payment there from here' : ''}. ${canEmail(c.org) ? 'Remittance advice goes to each supplier once the payment is recorded.' : 'Email isn\'t connected, so download each remittance advice then and send it yourself.'}`}>
    {!busy.length && <FileFor p={plan} href={`/api/runs/${id}`} many={list.length > 1} />}
    {home && !closed && <div className="below"><h3>Agree each payment at your bank</h3>
      <p className="sub">{early ? `A payment agreed here leaves straight away, so this opens on ${showDate(date)}.` : `Each one opens at your bank with the details filled in. You agree it there, and it is recorded here once the bank has made it.${plan.files ? ' Don\'t do this if you have uploaded a file.' : ''}`}</p>
      {!early && <Table caption="Payments to agree at the bank" rows={list} keyOf={(l) => l.supplier_id} cols={[{ key: 'name', label: 'Supplier', cell: (l) => <>{l.name}{at.has(l.supplier_id) && <div className="state">{stateOf(at.get(l.supplier_id))}</div>}</> }, { key: 'amount', label: 'Amount', kind: 'money', cell: (l) => money(l.amount, { symbol: false }) }, { key: 'do', label: '', cell: (l) => { const b = at.get(l.supplier_id), going = !!b && b.status !== 'failed';
        return <>{(!going || b.status === 'asking') && <Form act={bankPay} className="plain-form" label={`Pay ${l.name}`} sure={!going && plan.files ? `A file has been made for this run. If it has been uploaded, this would pay ${l.name} twice. Go on?` : undefined}><input type="hidden" name="id" value={id} /><input type="hidden" name="supplier" value={l.supplier_id} /><Send kind="link">{going ? 'Try again' : 'Agree it at the bank'}</Send></Form>}{going && (b.status === 'asking' || b.status === 'waiting') && <Form act={stopBank} className="plain-form" label={`Stop the payment to ${l.name}`}><input type="hidden" name="id" value={b.id} /><Send kind="link">Stop it</Send></Form>}</>; } }]} />}
      {busy.length > 0 && <Form act={checkBank} className="plain-form check-bank" label="Ask the bank"><input type="hidden" name="id" value={id} /><Send kind="plain">Check with the bank</Send></Form>}</div>}
    {free.length > 0 && <div className="below"><h3>Record what has been paid</h3>
      <p className="sub">{home ? 'If you leave it, NewBooks records it when it shows on your bank statement.' : 'Do this once the payments have been made.'}</p>
      <Form act={release} label="Record what has been paid" sure={`Record this as paid? Do this only once the payments have been made at your bank.`}><input type="hidden" name="id" value={id} />
        <div className="row"><Field label="Day it left the bank"><input type="date" name="date" defaultValue={c.today} max={c.today} required /></Field>{home && list.length > 1 && !busy.length && <Field label="On your statement it is"><select name="one" defaultValue={plan.asOne ? 'yes' : 'no'}><option value="no">One amount for each supplier</option><option value="yes">One amount for the whole run</option></select></Field>}</div>
        {took.map((t) => <Field key={t.supplier_id} label={`What the bank took for ${t.name}, ${say(t.pay)}`} hint="In pounds. This is what it comes to at the rate on record, so change it if your bank shows something else."><input type="hidden" name="payee" value={t.supplier_id} /><input name={`took:${t.supplier_id}`} className="n" inputMode="decimal" required defaultValue={money(t.pounds, { symbol: false })} /></Field>)}
        {home && list.length > 1 ? <Choose name="some" label="Who has been paid" value={busy.length ? 'yes' : 'no'} list={[...(busy.length ? [] : [{ id: 'no', label: `Everybody, ${say(total)}`, what: `${list.length} suppliers` }]), { id: 'yes', label: 'Only some of them', what: 'The rest of the run stays here to pay.' }]}><When is="yes"><Who name="supplier" label="Tick each supplier who has been" list={free.map((l) => ({ id: l.supplier_id, name: l.name, what: say(l.amount) }))} /></When></Choose> : null}
        <div className="buttons"><Send>Record it as paid</Send></div></Form></div>}
    {paid > 0 && !busy.length && <Form act={finish} className="plain-form" label="Finish without the rest" sure={`Finish this run without ${list.length === 1 ? list[0].name : `the ${list.length} suppliers`} who ${list.length === 1 ? 'hasn\'t' : 'haven\'t'} been paid? What they are owed can go into another run.`}><input type="hidden" name="id" value={id} /><Send kind="stop">Finish without the rest</Send></Form>}
  </Sect>;
}
