import Link from 'next/link';
import { notFound } from 'next/navigation';
import { dispute, issue, lose } from '../do';
import { share } from '../../advance/do';
import { Covers, ShareOut } from '@/components/advance';
import { Field, Form, Open, Send } from '@/components/form';
import { Papers } from '@/components/papers';
import { ReceiptForm } from '@/components/receipt-form';
import { Table } from '@/components/table';
import { Checks, History, Slips } from '@/components/trail';
import { Facts, Get, Go, Head, Note, Sect, Status, saleState } from '@/components/ui';
import { Unsent } from '@/components/unsent';
import { allowed } from '@/server/context';
import { bankList } from '@/server/choices';
import { maybe, noEmail } from '@/server/core';
import { coversFor } from '@/server/domain/advance';
import { TAX, TaxCode } from '@/server/domain/tax-codes';
import { trail } from '@/server/domain/trail';
import { idOf, screen } from '@/server/session';
import { daysBetween, showDate } from '@/lib/dates';
import { money } from '@/lib/money';

export default async function Sale({ params }: { params: Promise<{ id: string }> }) {
  const c = await screen('ar.view', 'receivables'), id = await idOf(params);
  const [i] = await c.db.q('select i.*, u.name as customer, u.email, u.chase, x.number as credits, j.number as journal from ar_invoices i join customers u on u.id = i.customer_id left join ar_invoices x on x.id = i.credits_invoice_id left join journals j on j.id = i.journal_id where i.org_id = $1 and i.id = $2', [c.org.id, id]);
  if (!i) notFound();
  const process = allowed(c, 'ar.process'), credit = i.kind === 'credit_note', left = i.gross - i.paid, open = i.status === 'issued' && left > 0, days = daysBetween(i.due_date, c.today), late = open && !credit && days > 0;
  const [lines, t, banks, covers] = await Promise.all([
    c.db.q('select l.*, a.code, a.name as account, d.name as department, f.name as fund from ar_invoice_lines l join accounts a on a.id = l.account_id left join departments d on d.id = l.department_id left join funds f on f.id = l.fund_id where l.org_id = $1 and l.invoice_id = $2 order by l.line_no', [c.org.id, id]), trail(c, 'ar_invoice', id), process && open && !credit ? bankList(c) : [], credit ? [] : coversFor(c, 'sale', id)]);
  const not = late && noEmail(c, i.customer, i.email), call = late && (await maybe(c, "select 1 from tasks where org_id = $1 and kind = 'call_customer' and entity_id = $2 and status = 'open'", [c.org.id, id]));
  const chased = i.last_chased ? `Last chased on ${showDate(i.last_chased)}.${call ? ' It needs a call now.' : ''}` : !i.chase ? 'This customer is set not to get reminders.' : not ? `Not chased yet. ${not}, so NewBooks can't remind them.` : 'The first reminder goes 3 days after the due date.';
  return <div className="page">
    <Head part={credit ? 'credit' : 'sale'} kind={credit ? 'Credit note' : 'Sales invoice'} number={i.number} title={i.customer} back={{ href: '/receivables', label: 'Sales invoices' }} status={<Status of="sale" is={saleState(i, left, c.today)} />} lead={`${money(i.gross)}${i.vat ? `, including ${money(i.vat)} VAT` : ''}.${open && i.paid ? ` ${money(left)} is still owed.` : ''}`} actions={i.status !== 'draft' && <Get href={`/api/papers/ar_invoice/${id}`}>{credit ? 'Download the credit note' : 'Download the invoice'}</Get>} />
    <Slips slips={t.slips} on={id} />
    <div className="main-side sect">
      <div>
        {i.status === 'draft' && <Note tone="hold"><p>This is a draft. It isn't in the ledger and the customer hasn't seen it.</p>{process && <Form act={issue} className="plain-form"><input type="hidden" name="id" value={id} /><input type="hidden" name="kind" value={i.kind} /><div className="buttons"><Send name="do" value="send">{credit ? 'Send the credit note' : 'Send the invoice'}</Send><Send kind="stop" name="do" value="discard">Discard the draft</Send></div></Form>}</Note>}
        {i.status !== 'draft' && <Unsent c={c} kind={credit ? 'credit_note' : 'sales_invoice'} about={[id]} what={() => `This ${credit ? 'credit note' : 'invoice'} hasn't been sent to the customer`} />}
        {i.disputed ? <Note tone="hold"><p>{`In dispute: ${i.dispute_reason}`}</p><p>Reminders have stopped until this is settled.</p></Note> : late && <Note tone="hold"><p>{`${days} day${days === 1 ? '' : 's'} late. ${chased}`}</p></Note>}
        <Sect title="What was sold"><Table caption="Invoice lines" rows={lines} total={{ description: 'Total', net: money(i.net, { symbol: false }), vat: money(i.vat, { symbol: false }) }}
          cols={[{ key: 'description', label: 'Item', wide: true, cell: (l) => <>{l.description}<span className="sub">{[`${l.code} ${l.account}`, l.department, l.fund].filter(Boolean).join(', ')}</span><Covers line={covers.find((x) => x.id === l.id)} link={allowed(c, 'ledger.view')} /></> }, { key: 'qty', label: 'Quantity', kind: 'qty' }, { key: 'unit_price', label: 'Price each', kind: 'money' }, { key: 'net', label: 'Before VAT', kind: 'money' }, { key: 'vat', label: 'VAT', kind: 'money', cell: (l) => <>{money(l.vat, { symbol: false })}<span className="sub">{TAX[l.tax_code as TaxCode].label}</span></> }]} />
          {process && i.status !== 'draft' && !credit && <div className="buttons">
            {open && <Open label="Record money received" kind="main"><ReceiptForm customer={i.customer_id} banks={banks} today={c.today} invoice={{ id, number: i.number, left }} /></Open>}
            {open && (i.disputed ? <Form act={dispute} className="plain-form"><input type="hidden" name="id" value={id} /><input type="hidden" name="on" value="no" /><Send kind="plain">The dispute is settled</Send></Form> : <Open label="Mark as in dispute"><Form act={dispute}><input type="hidden" name="id" value={id} /><input type="hidden" name="on" value="yes" /><Field label="What the customer says is wrong"><input name="reason" required maxLength={400} /></Field><div className="buttons"><Send>Mark as in dispute</Send></div></Form></Open>)}
            {allowed(c, 'journal.draft') && <ShareOut lines={covers} act={share} />}
            <Go plain href={`/receivables/new?credits=${id}`}>Raise a credit note</Go>
            {open && allowed(c, 'journal.approve') && <Open label="Write it off" kind="stop"><Form act={lose} sure={`Write off ${money(left)}? It goes to bad debts and the customer is no longer chased.`}><input type="hidden" name="id" value={id} /><Field label="Why it can't be collected"><input name="reason" required maxLength={400} /></Field><div className="buttons"><Send kind="stop">{`Write off ${money(left)}`}</Send></div></Form></Open>}
          </div>}
        </Sect>
        <Sect title="What happened"><History events={t.events} /></Sect>
      </div>
      <div>
        <Sect title="Details"><Facts items={[['Customer', <Link key="c" href={`/receivables/customers/${i.customer_id}`}>{i.customer}</Link>], ['Dated', showDate(i.invoice_date)], credit ? ['Credits invoice', <Link key="x" href={`/receivables/${i.credits_invoice_id}`}>{i.credits}</Link>] : ['Due', showDate(i.due_date)], ['Their reference', i.reference], ['Received so far', i.paid > 0 && money(i.paid)], [credit ? 'Not used yet' : 'Still owed', open && money(left)], ['In the ledger', i.journal_id && allowed(c, 'ledger.view') && <Link key="j" href={`/ledger/journals/${i.journal_id}`}>{i.journal}</Link>]]} /></Sect>
        <Sect title="Papers"><Papers c={c} type="ar_invoice" id={id} add={allowed(c, 'documents.add')} none="Signed quotes or orders can be kept here." /></Sect>
        {t.evidence.length > 0 && <Sect title="Checks" aside={allowed(c, 'audit.view') && <a href={`/api/evidence/ar_invoice/${id}`} download>Download the evidence</a>}><Checks evidence={t.evidence} /></Sect>}
      </div>
    </div>
  </div>;
}
