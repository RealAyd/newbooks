import Link from 'next/link';
import { notFound } from 'next/navigation';
import { accept, decide, dispute, recode, reject } from '../do';
import { share } from '../../advance/do';
import { Covers, ShareOut } from '@/components/advance';
import { Field, Form, Open, Send } from '@/components/form';
import { Options } from '@/components/lines';
import { Papers } from '@/components/papers';
import { Table } from '@/components/table';
import { Checks, History, Slips } from '@/components/trail';
import { RefundForm } from '@/components/refund-form';
import { Refunds } from '@/components/refunds';
import { Facts, Go, Head, Mark, Note, Sect, Status, Tone, billState } from '@/components/ui';
import { allowed } from '@/server/context';
import { accountsFor, bankList, departmentList, fundList } from '@/server/choices';
import { coversFor } from '@/server/domain/advance';
import { canApprove, explain, extraOn, mayOpenInvoice } from '@/server/domain/payables';
import { owedBack, paidBack } from '@/server/domain/refunds';
import { TAX, TaxCode, reclaims, reverseVat } from '@/server/domain/tax-codes';
import { trail } from '@/server/domain/trail';
import { idOf, screen } from '@/server/session';
import { showDate } from '@/lib/dates';
import { both, cash, foreign, inOwn, own, rateText } from '@/lib/currency';
import { money, qtyText, sum } from '@/lib/money';

const MATCH: Record<string, [Tone, string]> = { matched: ['good', 'Matches the order'], qty: ['hold', 'More billed than arrived'], price: ['hold', 'Price differs'], no_receipt: ['hold', 'Not confirmed as delivered'], no_line: ['hold', 'Not on the order'] };
/** What colleagues write to each other isn't always what a supplier should read, so the message is a draft. */
const TELL = <label className="tick"><input type="checkbox" name="tell" defaultChecked /><span>Draft a message telling them<small>You read it under Messages before it goes.</small></span></label>;
const FROM: Record<string, string> = { email: 'Arrived by email', upload: 'Added from a file', manual: 'Typed in', import: 'Brought in from the old system' };
export default async function Invoice({ params }: { params: Promise<{ id: string }> }) {
  const c = await screen(['ap.view', 'req.approve'], 'payables'), id = await idOf(params);
  const [i] = await c.db.q('select i.*, s.name as supplier, o.number as po, d.name as department, x.supplier_ref as credits, j.number as journal, w.name as override_name from ap_invoices i join suppliers s on s.id = i.supplier_id left join purchase_orders o on o.id = i.po_id left join departments d on d.id = i.department_id left join ap_invoices x on x.id = i.credits_invoice_id left join journals j on j.id = i.journal_id left join users w on w.id = i.override_by where i.org_id = $1 and i.id = $2', [c.org.id, id]);
  if (!i || !(await mayOpenInvoice(c, id))) notFound();
  const finance = allowed(c, 'ap.view'), process = allowed(c, 'ap.process'), open = ['captured', 'on_hold', 'approval'].includes(i.status), credit = i.kind === 'credit_note';
  const [lines, t, e, can, covers, back, owing, banks, [letter], missing] = await Promise.all([
    c.db.q('select l.*, a.code, a.name as account, a.vat_blocked, d.name as department, f.name as fund from ap_invoice_lines l join accounts a on a.id = l.account_id left join departments d on d.id = l.department_id left join funds f on f.id = l.fund_id where l.org_id = $1 and l.invoice_id = $2 order by l.line_no', [c.org.id, id]),
    trail(c, 'ap_invoice', id), explain(c, id), canApprove(c, id), credit ? [] : coversFor(c, 'bill', id),
    credit ? paidBack(c, 'bill', id) : [], credit && process && i.status === 'posted' ? owedBack(c, 'supplier', i.supplier_id) : [], credit && process ? bankList(c) : [],
    allowed(c, 'messages.manage') ? c.db.q<{ id: string }>("select id from messages where org_id = $1 and entity_type = 'ap_invoice' and entity_id = $2 and kind = 'about_bill' and status in ('draft','failed') order by created_at desc, id limit 1", [c.org.id, id]) : [],
    i.short && i.po_id ? extraOn(c, i.po_id) : []]);
  // Something can be billed when it is here and then go back, and what was agreed on the day no longer holds.
  const now = (l: (typeof lines)[number]) => missing.find((x) => x.id === l.po_line_id);
  const free = open && (process || can.ok) ? lines.filter((l) => !l.po_line_id) : [], [accounts, departments, funds] = free.length ? await Promise.all([accountsFor(c, 'buying'), departmentList(c), fundList(c)]) : [[], [], []];
  const extra = lines.filter((l) => l.match_status === 'no_line'), owed = owing.find((o) => o.id === id && !o.run), settle = i.status === 'on_hold' && !i.disputed && !credit && allowed(c, 'ap.override') && lines.every((l) => ['matched', 'price', 'no_line'].includes(l.match_status)) && lines.some((l) => l.match_status !== 'matched');
  const posted = ['posted', 'paid'].includes(i.status), ours = (l: (typeof lines)[number]) => (open ? reverseVat(c.org, i.invoice_date, l.net, l.tax_code) : l.reverse_vat), kept = sum(lines, (l) => (posted ? l.cost_vat + l.reverse_kept : l.vat_blocked ? l.vat + ours(l) : reclaims(c.org, i.invoice_date) ? 0 : l.vat)), abroad = foreign(i), plain = (n: number) => cash(n, i.currency, { symbol: false }), reverse = sum(lines, ours);
  return <div className="page">
    <Head part={credit ? 'credit' : 'invoice'} kind={credit ? 'Credit note' : 'Invoice'} number={i.supplier_ref} title={i.supplier} back={finance ? { href: '/payables', label: 'Invoices' } : { href: '/', label: 'Home' }}
      status={<Status of="ap_invoice" is={billState(i)} />} lead={`${own(i, 'gross')}${i.vat ? `, including ${own(i, 'vat')} VAT` : ''}.${abroad ? ` ${posted ? 'It is in the books at' : 'That is'} ${money(i.gross)}.` : ''}`} />
    <Slips slips={t.slips} on={id} />
    <div className="main-side sect">
      <div>
        {i.status !== 'paid' && <Note tone={i.status === 'on_hold' || i.disputed ? 'hold' : i.status === 'rejected' ? 'bad' : 'plain'}><p>{e.internal}</p>{e.waitingFor && i.status === 'on_hold' && !settle && <p>{e.waitingFor.userId === c.userId ? 'It is waiting for you.' : e.waitingFor.userId ? `Waiting for ${e.waitingFor.name}. NewBooks is reminding them, and checks the invoice again as soon as they answer.` : `It is with ${e.waitingFor.name} to decide.`}</p>}{letter && <p>A message to {i.supplier} is written but hasn&apos;t gone. <Link href={`/messages/${letter.id}`}>Read it and send it</Link></p>}</Note>}
        {can.why && <Note tone="hold">{can.why}</Note>}
        {can.ok && <Sect title="Your decision"><Form act={decide}><input type="hidden" name="id" value={id} /><Field label="Comment" hint="Needed only if you reject it. Finance checks the wording before the supplier sees it."><textarea name="comment" maxLength={1000} /></Field><div className="buttons"><Send name="decision" value="approve">Approve for payment</Send><Send kind="stop" name="decision" value="reject">Reject</Send></div></Form></Sect>}
        {settle && <Sect title="Accept the difference" lead="The invoice is then posted at the price billed. Your reason goes in the exceptions report."><Form act={accept}><input type="hidden" name="id" value={id} />
          {extra.map((l) => <div key={l.id}><input type="hidden" name="extra" value={l.id} /><Field label={`Account for ${l.description}, ${cash(inOwn(l, 'net'), i.currency)}`}><select name={`account:${l.id}`} defaultValue={l.account_id}><Options list={accounts} none="Choose" /></select></Field></div>)}
          <Field label="Reason"><input name="reason" required maxLength={400} /></Field><div className="buttons"><Send>Accept and post</Send></div></Form></Sect>}
        <Sect title="What was billed"><Table caption="Invoice lines" rows={lines} total={{ description: 'Total', net: plain(inOwn(i, 'net')), vat: plain(inOwn(i, 'vat')) }}
          cols={[{ key: 'description', label: 'Item', wide: true, cell: (l) => <>{l.description}<span className="sub">{[`${l.code} ${l.account}`, l.department, l.fund].filter(Boolean).join(', ')}</span><Covers line={covers.find((x) => x.id === l.id)} link={allowed(c, 'ledger.view')} />{now(l) ? <span className="status hold"><Mark tone="hold" />{now(l)!.here ? `Only ${qtyText(now(l)!.here)} here now` : 'None here now'}</span> : MATCH[l.match_status] && <span className={`status ${MATCH[l.match_status][0]}`}><Mark tone={MATCH[l.match_status][0]} />{l.match_note || MATCH[l.match_status][1]}</span>}</> }, { key: 'qty', label: 'Quantity', kind: 'qty' }, { key: 'unit_price', label: 'Price each', kind: 'money', cell: (l) => plain(inOwn(l, 'unit_price')) }, { key: 'net', label: 'Before VAT', kind: 'money', cell: (l) => plain(inOwn(l, 'net')) }, { key: 'vat', label: 'VAT', kind: 'money', cell: (l) => <>{plain(inOwn(l, 'vat'))}<span className="sub tax">{TAX[l.tax_code as TaxCode].label}</span></> }]} />
          {reverse > 0 && <p className="more">{`${i.supplier} charges no VAT on a service from abroad, so you owe ${money(reverse)} of it yourself. NewBooks ${posted ? 'has put it' : 'will put it'} on your VAT return${kept ? '' : ', and reclaims it on the same one'}.`}</p>}
          {kept > 0 && <p className="more">{`${kept === i.vat + reverse ? 'The VAT' : `${money(kept)} of the VAT`} can't be reclaimed, so it ${posted ? 'is' : 'will be'} part of the cost.`}</p>}
          <div className="buttons">
            {free.length > 0 && <Open label="Change the coding"><Form act={recode}><input type="hidden" name="id" value={id} />{free.map((l) => <fieldset className="row" key={l.id}><legend>{l.description}</legend><input type="hidden" name="line" value={l.id} /><Field label="Account"><select name={`account:${l.id}`} defaultValue={l.account_id}><Options list={accounts} /></select></Field><Field label="Department"><select name={`department:${l.id}`} defaultValue={l.department_id ?? ''}><Options list={departments} none="None" /></select></Field>{funds.length > 0 && <Field label="Fund"><select name={`fund:${l.id}`} defaultValue={l.fund_id ?? ''}><Options list={funds} none="No fund" /></select></Field>}</fieldset>)}<div className="buttons"><Send>Save the coding</Send></div></Form></Open>}
            {allowed(c, 'journal.draft') && <ShareOut lines={covers} act={share} />}
            {process && !['paid', 'rejected'].includes(i.status) && (i.disputed ? <Form act={dispute} className="plain-form"><input type="hidden" name="id" value={id} /><input type="hidden" name="on" value="no" /><Send kind="plain">The dispute is settled</Send></Form> : <Open label="Dispute it"><Form act={dispute}><input type="hidden" name="id" value={id} /><input type="hidden" name="on" value="yes" /><Field label="What is wrong"><input name="reason" required maxLength={400} /></Field>{TELL}<div className="buttons"><Send>Mark as in dispute</Send></div></Form></Open>)}
            {owed && <Open label="Record money paid back" kind="main"><RefundForm of={`bill ${id}`} left={owed.left} currency={i.currency} banks={banks} today={c.today} out={false} /></Open>}
            {process && !credit && i.status !== 'rejected' && <Go plain href={`/payables/add?kind=credit_note&supplier=${i.supplier_id}&credits=${encodeURIComponent(i.supplier_ref)}`}>Enter a credit note</Go>}
            {process && open && !can.ok && <Open label="Reject" kind="stop"><Form act={reject}><input type="hidden" name="id" value={id} /><Field label="Why"><input name="reason" required maxLength={400} /></Field>{TELL}<div className="buttons"><Send kind="stop">Reject the invoice</Send></div></Form></Open>}
          </div>
        </Sect>
        <Refunds rows={back} />
        {finance && !credit && <Sect title="If the supplier asks" lead="This is what NewBooks tells them, in their own portal and in the replies it drafts."><blockquote className="says">{e.external}</blockquote></Sect>}
        <Sect title="What happened"><History events={t.events} /></Sect>
      </div>
      <div>
        <Sect title="Details"><Facts items={[['Recorded as', i.number], ['Supplier', finance ? <Link key="s" href={`/payables/suppliers/${i.supplier_id}`}>{i.supplier}</Link> : i.supplier], ['Dated', showDate(i.invoice_date)], credit ? ['Credits invoice', i.credits] : ['Due', showDate(i.due_date)], ['Received', `${showDate(i.received_date)}. ${FROM[i.source] ?? ''}`], ['Order', i.po_id && (allowed(c, 'purchasing.view') ? <Link key="o" href={`/purchasing/orders/${i.po_id}`}>{i.po}</Link> : i.po)], ['Department', i.department], abroad && ['Exchange rate', `£1 = ${rateText(i.rate)} ${i.currency}`], abroad && ['In pounds', `${money(i.gross)}${i.vat ? `, of which VAT ${money(i.vat)}` : ''}`], [credit ? 'Used so far' : 'Paid so far', i.paid > 0 && i.paid < i.gross && both(i, 'paid')], [credit ? 'Not used yet' : 'Still to pay', i.gross > i.paid && !['rejected'].includes(i.status) && cash(inOwn(i, 'gross') - inOwn(i, 'paid'), i.currency)], ['In the ledger', i.journal_id && allowed(c, 'ledger.view') && <Link key="j" href={`/ledger/journals/${i.journal_id}`}>{i.journal}</Link>], ['Difference accepted', i.override_reason && `${i.override_name}: ${i.override_reason}`]]} /></Sect>
        <Sect title="Papers"><Papers c={c} type="ap_invoice" id={id} add={allowed(c, 'documents.add')} none={`There is no copy of the ${credit ? 'credit note' : 'invoice'} yet.`} /></Sect>
        {t.evidence.length > 0 && <Sect title="Checks" aside={allowed(c, 'audit.view') && <a href={`/api/evidence/ap_invoice/${id}`} download>Download the evidence</a>}><Checks evidence={t.evidence} /></Sect>}
      </div>
    </div>
  </div>;
}
