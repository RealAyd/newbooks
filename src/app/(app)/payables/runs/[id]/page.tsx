import Link from 'next/link';
import { notFound } from 'next/navigation';
import { undoPaid } from '../../../banking/do';
import { cancel, decideRun, toggle } from '../../do';
import { Declined } from '@/components/declined';
import { Field, Form, Open, Send } from '@/components/form';
import { Options } from '@/components/lines';
import { More, limitOf } from '@/components/list';
import { PayRun } from '@/components/pay-run';
import { Table } from '@/components/table';
import { History } from '@/components/trail';
import { Amount, Facts, Go, Head, Note, Sect, Status, Tell, messageState, runState } from '@/components/ui';
import { Unsent } from '@/components/unsent';
import { allowed } from '@/server/context';
import { second } from '@/server/core';
import { declinedBefore } from '@/server/domain/payables';
import { eventsFor } from '@/server/domain/trail';
import { Query, idOf, query, screen } from '@/server/session';
import { dashed, inShort } from '@/lib/bank';
import { HOME, cash, inOwn, nameOf } from '@/lib/currency';
import { showDate } from '@/lib/dates';
import { money, sum } from '@/lib/money';
import { full, upper } from '@/lib/words';

export default async function Run({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Query }) {
  const c = await screen('ap.view', 'payables'), id = await idOf(params), q = await query(searchParams), n = Math.max(300, limitOf(q)), path = `/payables/runs/${id}`;
  const [r] = await c.db.q('select r.*, b.name as bank, u.name as prepared, a.name as approved, d.name as declined from payment_runs r join bank_accounts b on b.id = r.bank_account_id left join users u on u.id = r.prepared_by left join users a on a.id = r.approved_by left join users d on d.id = r.declined_by where r.org_id = $1 and r.id = $2', [c.org.id, id]);
  if (!r) notFound();
  const [items, payments, events, before] = await Promise.all([
    c.db.q(`select x.id, x.amount, x.fx_amount, x.included, i.id as invoice_id, i.supplier_ref, i.kind, i.due_date, i.supplier_id, s.name as supplier, s.bank_verified as verified, to_jsonb(f) as approved,
      f.run_id is not null and (f.sort_code, f.account, f.iban, f.bic) is distinct from (s.bank_sort_code, s.bank_account, s.bank_iban, s.bank_bic) as moved, s.bank_sort_code as sort_code, s.bank_account as account, s.bank_iban as iban, s.bank_bic as bic
      from payment_run_items x join ap_invoices i on i.id = x.invoice_id join suppliers s on s.id = i.supplier_id left join payment_run_payees f on f.run_id = x.run_id and f.supplier_id = i.supplier_id where x.org_id = $1 and x.run_id = $2 order by s.name, i.due_date, i.supplier_ref, i.number`, [c.org.id, id]),
    c.db.q("select p.id, p.supplier_id, p.number, p.amount, p.fx_amount, p.to_iban, p.to_bic, p.date, p.cancelled_on, p.cancel_reason, p.to_sort_code, p.to_account, m.id as message, m.kind, m.status as sent from payments p left join messages m on m.org_id = p.org_id and m.entity_type = 'payment' and m.entity_id = p.id and m.kind = 'remittance' where p.org_id = $1 and p.run_id = $2", [c.org.id, id]),
    eventsFor(c, [id]), r.status === 'proposed' ? declinedBefore(c, id) : []]);
  const on = items.filter((i) => i.included), worth = sum(on, (i) => i.amount), abroad = r.currency !== HOME, say = (n: number) => cash(n, r.currency), plain = (n: number) => cash(n, r.currency, { symbol: false }), total = sum(on, (i) => inOwn(i, 'amount')), prepare = allowed(c, 'pay.prepare'), open = r.status === 'proposed', toDo = r.status === 'approved', limit = c.approvalLimit, filed = r.files ? `${r.files === 1 ? 'A file has' : `${r.files} files have`} been made for this run.` : '';
  const suppliers = [...new Map(on.map((i) => [i.supplier_id, i])).values()].map((s) => { const p = payments.find((x) => x.supplier_id === s.supplier_id); return { id: s.supplier_id, name: s.supplier, bank: p ? { sort: p.to_sort_code, account: p.to_account, iban: p.to_iban, bic: p.to_bic } : s.approved ? { sort: s.approved.sort_code, account: s.approved.account, iban: s.approved.iban, bic: s.approved.bic } : { sort: s.sort_code, account: s.account, iban: s.iban, bic: s.bic }, moved: !p && s.moved, verified: !!p || s.verified, total: sum(on.filter((i) => i.supplier_id === s.supplier_id), (i) => inOwn(i, 'amount')), payment: p }; });
  const live = payments.filter((p) => !p.cancelled_on);
  const may = open && allowed(c, 'pay.approve') && (await second(c, 'pay.approve', r.prepared_by, 'You prepared this run, so someone else needs to approve it.')), out = (r.exclusions as { id: string; supplier: string; supplier_ref: string; outstanding: number; currency?: string; left?: number; reason: string }[]) ?? [];
  return <div className="page">
    <Head part="payment" kind="Payment run" number={r.number} title={`${say(total)} to ${suppliers.length} supplier${suppliers.length === 1 ? '' : 's'}`} back={{ href: '/payables/runs', label: 'Payment runs' }} status={<Status of="run" is={runState(r as { status: string; declined_by: string | null })} />} lead={`${r.status === 'released' ? 'Paid' : r.status === 'cancelled' ? 'Was to be paid' : 'To pay'} on ${showDate(r.pay_date)} from ${r.bank}.${abroad ? ` The bills are in the books at ${money(worth)}.` : ''}`} />
    <div className="main-side sect">
      <div>
        {live.length > 0 && <Unsent c={c} kind="remittance" about={live.map((p) => p.id)} what={(n) => `Remittance advice for ${n === live.length ? (n === 1 ? 'this payment' : `these ${n} payments`) : `${n} of these payments`} hasn't been sent`} />}
        {r.declined && <Declined c={c} entity="payment_run" id={id} by={r.declined} why={r.declined_why}>{prepare && <Go href={`/payables/runs?by=${r.pay_date}`}>Propose another run</Go>}</Declined>}
        {before.map((b) => <Note key={b.id}><p>{b.n === on.length ? (b.n === 1 ? 'The invoice in this run was' : 'Every invoice in this run was') : b.n === 1 ? 'One of these invoices was' : `${b.n} of these invoices were`} in <Link href={`/payables/runs/${b.id}`}>{b.number}</Link>{`, which ${b.by ?? 'a colleague'} turned down: ${full(b.why)}`}</p></Note>)}
        {may && may.why && <Note tone="hold">{may.why}</Note>}
        {may && may.ok && (worth > limit ? <Note tone="hold">{`This run is above your ${money(limit, { round: true })} approval limit, so someone with a higher limit needs to approve it.`}</Note>
          : <Sect title="Your decision" lead={`Every invoice here matched its order or was approved, and every supplier's bank details have been checked${may.both ? '' : ' by a second person'}.`}><Form act={decideRun}><input type="hidden" name="id" value={id} />{!may.both && <Field label="Comment" hint="Needed only if you decline it."><textarea name="comment" maxLength={600} /></Field>}<div className="buttons"><Send name="do" value="approve">{`Approve ${say(total)}`}</Send>{!may.both && <Send kind="stop" name="do" value="decline">Decline</Send>}</div></Form></Sect>)}
        {r.status === 'approved' && prepare && <PayRun c={c} id={id} date={r.pay_date} currency={r.currency} paid={live.length} />}
        <Sect title="What each supplier gets"><Table caption="Payments by supplier" rows={suppliers} href={(s) => `/payables/suppliers/${s.id}`} total={{ name: 'Total', total: plain(total) }}
          cols={[{ key: 'name', label: 'Supplier' }, { key: 'account', label: 'Bank details', cell: (s) => <>{s.bank.iban ? inShort(s.bank) : s.bank.account ? `${dashed(s.bank.sort)} ending ${s.bank.account.slice(-4)}` : s.payment ? 'Not recorded' : 'None held'}{s.moved ? <Tell tone="bad">Changed since this was approved</Tell> : !s.verified && <Tell tone="bad">Not verified</Tell>}</> }, { key: 'total', label: 'Amount', kind: 'money', cell: (s) => plain(s.total) }, ...(payments.length ? [{ key: 'payment', label: 'Remittance advice', cell: (s: (typeof suppliers)[number]) => s.payment && <><a href={`/api/papers/payment/${s.payment.id}`} download>{s.payment.number}</a><span className="sub">{s.payment.cancelled_on ? <Tell tone="bad">{`Undone on ${showDate(s.payment.cancelled_on)}`}</Tell> : s.payment.message && <Status of="message" is={messageState({ kind: s.payment.kind, status: s.payment.sent })} />}</span></> }] : [])]} />
          {live.length > 0 && allowed(c, 'pay.approve') && <Open label="A payment didn't go through"><Form act={undoPaid}>
            <Field label="Which payment"><select name="id"><Options list={live.map((p) => ({ id: p.id, label: `${p.number}, ${suppliers.find((s) => s.id === p.supplier_id)?.name}, ${say(inOwn(p, 'amount'))}` }))} /></select></Field>
            <fieldset className="choices"><legend>What happened</legend><label className="tick"><input type="radio" name="kind" value="returned" defaultChecked /><span>The bank sent it back. The supplier's bank details will need checking again.</span></label><label className="tick"><input type="radio" name="kind" value="never" /><span>It was recorded here but never made at the bank.</span></label></fieldset>
            <div className="row"><Field label="When"><input type="date" name="date" defaultValue={c.today} max={c.today} required /></Field><Field label="Reason"><input name="reason" required maxLength={200} placeholder="Account closed, for example" /></Field></div>
            <div className="buttons"><Send>Undo this payment</Send></div></Form></Open>}</Sect>
        <Sect title="Invoices in this run" lead={!prepare ? undefined : open ? 'Take an invoice out to leave it for another run.' : toDo ? 'You can still take out an invoice that shouldn\'t be paid. Nothing can be added once a run is approved.' : undefined}><Table caption="Invoices in this run" rows={items.slice(0, n)} href={(i) => `/payables/${i.invoice_id}`} tone={(i) => (i.included ? undefined : 'off')}
          cols={[{ key: 'supplier_ref', label: 'Their number', cell: (i) => <>{i.supplier_ref}{i.kind === 'credit_note' && ' (credit note)'}</> }, { key: 'supplier', label: 'Supplier' }, { key: 'due_date', label: 'Due', kind: 'date' }, { key: 'amount', label: 'Amount', kind: 'money', cell: (i) => plain(inOwn(i, 'amount')) }, ...((open || toDo) && prepare ? [{ key: 'do', label: '', cell: (i: (typeof items)[number]) => (open || (i.included && i.kind === 'invoice' && !payments.some((p) => p.supplier_id === i.supplier_id))) && <Form act={toggle} className="plain-form" label={`${i.included ? 'Take out' : 'Put back'} ${i.supplier_ref}`} sure={toDo ? `Take ${i.supplier_ref} from ${i.supplier} out of this run?${filed ? ` ${filed} If one has gone to the bank, they will still be paid.` : ''}` : undefined}><input type="hidden" name="run" value={id} /><input type="hidden" name="item" value={i.id} /><input type="hidden" name="on" value={i.included ? 'no' : 'yes'} /><input type="hidden" name="seen" value={r.files} /><Send kind="link">{i.included ? 'Take out' : 'Put back'}</Send></Form> }] : [])]} /><More rows={items} n={n} q={q} path={path} /></Sect>
        {out.length > 0 && <Sect title="Left out, and why"><Table caption="Invoices left out" rows={out.slice(0, n)} href={(e) => `/payables/${e.id}`} cols={[{ key: 'supplier_ref', label: 'Their number' }, { key: 'supplier', label: 'Supplier' }, { key: 'outstanding', label: 'Amount', kind: 'money', cell: (e) => <Amount pounds={e.outstanding} own={e.left} currency={e.currency} /> }, { key: 'reason', label: 'Reason', wide: true }]} /><More rows={out} n={n} q={q} path={path} /></Sect>}
      </div>
      <div>
        <Sect title="Details"><Facts items={[['Prepared by', r.prepared], ['Approved by', r.approved], ['From', r.bank], ['Paid in', abroad && upper(nameOf(r.currency))], ['Invoices', String(on.length)]]} />{prepare && ['proposed', 'approved'].includes(r.status) && !live.length && <Form act={cancel} className="plain-form" sure={`Cancel ${r.number}?${filed ? ` ${filed} If one has gone to the bank, everybody in it will still be paid.` : ''} Its invoices can go into another run.`}><input type="hidden" name="id" value={id} /><input type="hidden" name="seen" value={r.files} /><Send kind="stop">Cancel this run</Send></Form>}</Sect>
        <Sect title="What happened"><History events={events} /></Sect>
        {r.status === 'released' && <p className="more"><Link href="/banking">See the payments on the bank account</Link></p>}
      </div>
    </div>
  </div>;
}
