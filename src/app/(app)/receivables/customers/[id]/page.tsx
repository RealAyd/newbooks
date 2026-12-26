import Link from 'next/link';
import { CustomerForm } from '@/components/customer-form';
import { chased } from '../../do';
import { Field, Form, Open, Send } from '@/components/form';
import { ReceiptForm } from '@/components/receipt-form';
import { Refunds } from '@/components/refunds';
import { Table } from '@/components/table';
import { History } from '@/components/trail';
import { Amount, Facts, Go, Note, Page, Sect, Status, Tell, messageState, saleState, statusLabel } from '@/components/ui';
import { allowed } from '@/server/context';
import { bankList, currencyList } from '@/server/choices';
import { noEmail, one } from '@/server/core';
import { openSales } from '@/server/domain/receivables';
import { refundsOf } from '@/server/domain/refunds';
import { eventsFor } from '@/server/domain/trail';
import { found, idOf, screen } from '@/server/session';
import { showDate } from '@/lib/dates';
import { HOME, inOwn, nameOf, totals } from '@/lib/currency';
import { money, sum } from '@/lib/money';

export default async function Customer({ params }: { params: Promise<{ id: string }> }) {
  const c = await screen('ar.view', 'receivables'), id = await idOf(params), u = await found(one(c, 'select * from customers where org_id = $1 and id = $2', [c.org.id, id])), process = allowed(c, 'ar.process');
  const [[t], invoices, receipts, messages, events, banks, items, back] = await Promise.all([
    c.db.q('select count(*) as n from ar_invoices where org_id = $1 and customer_id = $2', [c.org.id, id]),
    c.db.q("select id, number, kind, invoice_date, due_date, status, disputed, case when kind = 'credit_note' then -gross else gross end as gross, case when kind = 'credit_note' then paid - gross else gross - paid end as left, currency, case when kind = 'credit_note' then -fx_gross else fx_gross end as fx_gross, case when kind = 'credit_note' then fx_paid - fx_gross else fx_gross - fx_paid end as fx_left from ar_invoices where org_id = $1 and customer_id = $2 order by (status = 'issued') desc, invoice_date desc, number desc limit 20", [c.org.id, id]),
    c.db.q('select id, number, date, amount, currency, fx_amount, case when cancelled_on is null then amount - allocated else 0 end as left, case when cancelled_on is null then fx_amount - fx_allocated else 0 end as fx_left, reference, cancelled_on from receipts where org_id = $1 and customer_id = $2 order by (cancelled_on is null and amount > allocated) desc, date desc, number desc limit 12', [c.org.id, id]),
    allowed(c, 'messages.manage') ? c.db.q("select id, subject, kind, direction, status, on_date from messages where org_id = $1 and customer_id = $2 and status <> 'discarded' and (kind <> 'sales_invoice' or status in ('draft','failed')) order by created_at desc, subject, id limit 8", [c.org.id, id]) : [],
    eventsFor(c, [id]), process ? bankList(c) : [], openSales(c, c.today), refundsOf(c, 'customer', id)]), own = items.filter((i) => i.party_id === id);
  const not = noEmail(c, u.name, u.email), spare = sum(receipts, (r) => r.left), owed = sum(own, (i) => i.outstanding), late = sum(own.filter((i) => i.due < c.today), (i) => i.outstanding), chase = process && own.some((i) => i.kind === 'invoice' && !i.disputed && i.due < c.today);
  return <Page title={u.name} back={{ href: '/receivables/customers', label: 'Customers' }} lead={owed > 0 ? `They owe ${money(owed)}${late > 0 ? `, of which ${money(late)} is late` : ', none of it late'}.` : owed < 0 ? `You owe them ${money(-owed)}.` : 'They owe nothing at the moment.'} actions={process && <Go plain href={`/receivables/new?customer=${id}`}>New invoice</Go>}>
    {spare > 0 && <Note tone="hold"><p>{`${totals(receipts.filter((r) => r.left > 0), (r) => inOwn(r, 'left'))} they have paid isn't matched to an invoice yet.`} {receipts.filter((r) => r.left > 0).map((r) => <Link key={r.id} href={`/receivables/receipts/${r.id}`}>{`Match ${r.number}`}</Link>)}</p></Note>}
    <div className="main-side sect">
      <div>
        <Sect title="Invoices" aside={t.n > 20 && <Link href={`/receivables?view=all&q=${encodeURIComponent(u.name)}`}>{`All ${t.n}`}</Link>}><Table caption="Invoices" rows={invoices} href={(i) => `/receivables/${i.id}`} empty="No invoices yet." cols={[{ key: 'number', label: 'Invoice', cell: (i) => <>{i.number}{i.kind === 'credit_note' && <span className="sub">Credit note</span>}</> }, { key: 'invoice_date', label: 'Date', kind: 'date', cell: (i) => <>{showDate(i.invoice_date)}{i.kind !== 'credit_note' && <span className="sub">{`Due ${showDate(i.due_date)}`}</span>}</> }, { key: 'gross', label: 'Total', kind: 'money', cell: (i) => <Amount pounds={i.gross} own={i.fx_gross} currency={i.currency} /> }, { key: 'left', label: 'Still owed', kind: 'money', cell: (i) => <Amount pounds={i.left} own={i.fx_left} currency={i.currency} /> }, { key: 'status', label: 'Status', cell: (i) => <Status of="sale" is={saleState(i, i.left, c.today)} /> }]} />
          {chase && <Open label="Record that you chased them"><Form act={chased}><input type="hidden" name="id" value={id} /><Field label="How, and what they said" hint="It counts as the next reminder for everything that is late."><input name="how" required maxLength={300} placeholder="Rang them. They will pay on Friday." /></Field><div className="buttons"><Send>Save</Send></div></Form></Open>}</Sect>
        <Sect title="Money received">{receipts.length > 0 && <Table caption="Money received" rows={receipts} href={(r) => `/receivables/receipts/${r.id}`} cols={[{ key: 'number', label: 'Receipt', cell: (r) => <>{r.number}{r.cancelled_on && <span className="sub">Undone</span>}</> }, { key: 'date', label: 'Date', kind: 'date' }, { key: 'reference', label: 'Their reference' }, { key: 'amount', label: 'Amount', kind: 'money', cell: (r) => <Amount pounds={r.amount} own={r.fx_amount} currency={r.currency} /> }, { key: 'left', label: 'Not matched', kind: 'money', cell: (r) => (r.left ? <b className="bad"><Amount pounds={r.left} own={r.fx_left} currency={r.currency} /></b> : '') }]} />}
          {process && <Open label="Record money received"><ReceiptForm customer={id} banks={banks} today={c.today} currencies={currencyList(c)} usual={u.currency} /></Open>}</Sect>
        <Refunds rows={back} title="Money paid back" />
        {process && <Sect title="Change their details"><Open label="Edit this customer"><CustomerForm currencies={currencyList(c)} start={{ currency: u.currency, abroad: u.abroad, id, name: u.name, email: u.email, address: u.address, terms: u.terms_days, chase: u.chase }} /></Open></Sect>}
      </div>
      <div>
        <Sect title="Details"><Facts items={[['Email', u.email ?? 'None held'], ['Address', u.address && <span key="a" className="lines">{u.address}</span>], ['Days to pay', String(u.terms_days)], ['Where they are', u.abroad && `Abroad. They buy ${u.abroad}.`], ['Billed in', u.currency !== HOME && nameOf(u.currency).replace(/^./, (x: string) => x.toUpperCase())], ['Reminders', !u.chase ? <Tell key="r" tone="quiet">Turned off</Tell> : not ? `Can't be sent. ${not}.` : <Tell key="r" tone="good">Sent when late</Tell>]]} />{allowed(c, 'reports.view') && <p className="more"><Link href={`/reports/customer-account?customer=${id}`}>Statement of account</Link></p>}</Sect>
        {messages.length > 0 && <Sect title="Messages"><ul className="papers">{messages.map((m) => <li key={m.id}><Link href={`/messages/${m.id}`}>{m.subject}</Link><small>{`${m.direction === 'in' ? 'From them' : statusLabel('message', messageState(m))}, ${showDate(m.on_date)}`}</small></li>)}</ul></Sect>}
        {events.length > 0 && <Sect title="What happened"><History events={events} limit={15} /></Sect>}
      </div>
    </div>
  </Page>;
}
