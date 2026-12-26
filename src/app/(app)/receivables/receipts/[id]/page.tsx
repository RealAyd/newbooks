import Link from 'next/link';
import { AllocateForm } from '@/components/allocate-form';
import { Table } from '@/components/table';
import { History } from '@/components/trail';
import { undoReceived } from '../../../banking/do';
import { Field, Form, Open, Send } from '@/components/form';
import { RefundForm } from '@/components/refund-form';
import { Refunds } from '@/components/refunds';
import { Empty, Facts, Note, Page, Sect, Tell } from '@/components/ui';
import { allowed } from '@/server/context';
import { bankList } from '@/server/choices';
import { one } from '@/server/core';
import { paidBack } from '@/server/domain/refunds';
import { eventsFor } from '@/server/domain/trail';
import { found, idOf, screen } from '@/server/session';
import { showDate } from '@/lib/dates';
import { cash, foreign, inOwn, own } from '@/lib/currency';
import { money, sum } from '@/lib/money';

export default async function Receipt({ params }: { params: Promise<{ id: string }> }) {
  const c = await screen('ar.view', 'receivables'), id = await idOf(params), r = await found(one(c, 'select r.*, u.name as customer, u.email, j.number as journal, j.source from receipts r join customers u on u.id = r.customer_id left join journals j on j.id = r.journal_id where r.org_id = $1 and r.id = $2', [c.org.id, id]));
  const gone = !!r.cancelled_on, left = gone ? 0 : inOwn(r, 'amount') - inOwn(r, 'allocated'), plain = (n: number) => cash(n, r.currency, { symbol: false }), opening = !!r.source && r.source !== 'receipt';
  const process = allowed(c, 'ar.process'), [used, open, events, back, banks] = await Promise.all([
    c.db.q('select a.id, coalesce(a.fx_amount, a.amount) as amount, a.date, i.id as invoice_id, i.number, coalesce(i.fx_gross, i.gross) as gross from ar_allocations a join ar_invoices i on i.id = a.invoice_id where a.org_id = $1 and a.receipt_id = $2 order by a.date, i.number, a.id', [c.org.id, id]),
    left > 0 ? c.db.q("select id, number, due_date, coalesce(fx_gross - fx_paid, gross - paid) as left, disputed from ar_invoices where org_id = $1 and customer_id = $2 and currency = $3 and kind = 'invoice' and status = 'issued' and gross > paid order by due_date, number", [c.org.id, r.customer_id, r.currency]) : [], eventsFor(c, [id]), paidBack(c, 'receipt', id), left > 0 && process ? bankList(c) : []]);
  const gave = back.filter((x) => !x.cancelled_on), given = sum(gave, (x) => x.fx_amount ?? x.amount), whole = inOwn(r, 'amount');
  return <Page title={`${own(r, 'amount')} from ${r.customer}`} back={{ href: `/receivables/customers/${r.customer_id}`, label: r.customer }} lead={gone ? `This was undone on ${showDate(r.cancelled_on)}, so it no longer counts.` : left ? `${cash(left, r.currency)} of it isn't matched to an invoice yet.` : given === whole ? 'All of it was paid back.' : given ? `${cash(given, r.currency)} of it was paid back, and the rest is matched to invoices.` : 'All of it is matched to invoices.'}>
    <div className="main-side">
      <div>
        {gone && <Note tone="bad"><p>{r.cancel_reason}</p></Note>}
        {left > 0 && process && <Sect title="What was it for?" lead={r.reference ? `They wrote "${r.reference}" on the payment. No invoice clearly matches it.` : 'No invoice clearly matches it.'}>{open.length ? <AllocateForm id={id} currency={r.currency} left={left} invoices={open.map((i) => ({ id: i.id, number: i.number, due: showDate(i.due_date), late: i.due_date < c.today, left: i.left, disputed: i.disputed }))} /> : <Empty>{r.customer} has no unpaid invoices{foreign(r) ? ` in ${r.currency}` : ''}. The money stays on their account until there is one, or until it is paid back.</Empty>}
          <div className="below"><Open label="Record money paid back"><RefundForm of={`receipt ${id}`} left={left} currency={r.currency} banks={banks} today={c.today} out /></Open></div></Sect>}
        {used.length > 0 && <Sect title={gone ? 'Was matched to' : 'Matched to'}><Table caption="Invoices this paid" rows={used} href={(a) => `/receivables/${a.invoice_id}`} cols={[{ key: 'number', label: 'Invoice' }, { key: 'date', label: 'Matched on', kind: 'date' }, { key: 'gross', label: 'Invoice total', kind: 'money', cell: (a) => plain(a.gross) }, { key: 'amount', label: 'Paid from this', kind: 'money', cell: (a) => plain(a.amount) }]} /></Sect>}
        <Refunds rows={back} />
        <Sect title="What happened"><History events={events} /></Sect>
      </div>
      <div><Sect title="Details"><Facts items={[['Receipt', r.number], ['Arrived', showDate(r.date)], foreign(r) && ['Worth in pounds', money(r.amount)], ['Status', gone ? <Tell key="s" tone="bad">Undone</Tell> : left ? <Tell key="s" tone="hold">{r.allocated ? 'Partly matched' : 'Not matched yet'}</Tell> : <Tell key="s" tone="good">{given === whole ? 'Paid back' : 'Matched'}</Tell>], ['Email', r.email], ['In the ledger', r.journal_id && allowed(c, 'ledger.view') && <Link key="j" href={`/ledger/journals/${r.journal_id}`}>{r.journal}</Link>]]} />
        {!gone && !opening && !given && process && <Open label="Undo this receipt" kind="stop"><Form act={undoReceived}><input type="hidden" name="id" value={id} />
          <fieldset className="choices"><legend>What happened</legend><label className="tick"><input type="radio" name="kind" value="mistake" defaultChecked /><span>It was recorded against the wrong customer. The bank line will go back to the ones to explain.</span></label><label className="tick"><input type="radio" name="kind" value="returned" /><span>The bank returned it, for example an unpaid cheque.</span></label></fieldset>
          <Field label="When it was returned" hint="Leave empty for a mistake."><input type="date" name="date" min={r.date} max={c.today} /></Field><Field label="Reason"><input name="reason" required maxLength={200} /></Field><div className="buttons"><Send kind="stop">Undo the receipt</Send></div></Form></Open>}</Sect></div>
    </div>
  </Page>;
}
