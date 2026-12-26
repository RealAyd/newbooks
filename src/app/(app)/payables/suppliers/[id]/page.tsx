import Link from 'next/link';
import { refuse, verify } from '../../do';
import { MyDeclined } from '@/components/declined';
import { Field, Form, Open, Send } from '@/components/form';
import { SupplierForm } from '@/components/supplier-form';
import { Table } from '@/components/table';
import { History } from '@/components/trail';
import { Refunds } from '@/components/refunds';
import { Amount, Facts, Go, Note, Page, Sect, Status, Tell, billState, messageState, statusLabel } from '@/components/ui';
import { allowed, hasModule } from '@/server/context';
import { accountsFor, currencyList } from '@/server/choices';
import { one, second } from '@/server/core';
import { refundsOf } from '@/server/domain/refunds';
import { eventsFor } from '@/server/domain/trail';
import { found, idOf, screen } from '@/server/session';
import { held, inFull, inShort } from '@/lib/bank';
import { HOME, both, nameOf } from '@/lib/currency';
import { showDate } from '@/lib/dates';
import { upper } from '@/lib/words';
import { money } from '@/lib/money';

export default async function Supplier({ params }: { params: Promise<{ id: string }> }) {
  const c = await screen('ap.view', 'payables'), id = await idOf(params), s = await found(one(c, 'select * from suppliers where org_id = $1 and id = $2', [c.org.id, id]));
  const process = allowed(c, 'ap.process'), check = allowed(c, 'suppliers.bank');
  const [[t], invoices, orders, contracts, messages, events, accounts, back] = await Promise.all([
    c.db.q("select coalesce(sum(case when kind = 'credit_note' then paid - gross else gross - paid end) filter (where status not in ('paid','rejected')), 0) as owed, coalesce(sum(gross - paid) filter (where kind = 'invoice' and status not in ('paid','rejected') and due_date < $3), 0) as late, coalesce(sum(case when kind = 'credit_note' then -net else net end) filter (where status <> 'rejected' and invoice_date > ($3::date - 365)), 0) as bought, count(*) as n from ap_invoices where org_id = $1 and supplier_id = $2", [c.org.id, id, c.today]),
    c.db.q("select id, supplier_ref, kind, invoice_date, due_date, status, disputed, case when kind = 'credit_note' then -gross else gross end as gross, currency, case when kind = 'credit_note' then -fx_gross else fx_gross end as fx_gross from ap_invoices where org_id = $1 and supplier_id = $2 order by (status not in ('paid','rejected')) desc, invoice_date desc, number desc limit 15", [c.org.id, id]),
    c.db.q("select o.id, o.number, o.date, o.title, o.status from purchase_orders o where o.org_id = $1 and o.supplier_id = $2 order by (o.status in ('open','part_received')) desc, o.date desc, o.number desc limit 8", [c.org.id, id]),
    hasModule(c.org, 'contracts') && allowed(c, 'contracts.view') ? c.db.q('select id, title, end_date, annual_value, currency, fx_annual_value from contracts where org_id = $1 and supplier_id = $2 order by end_date, number', [c.org.id, id]) : [],
    allowed(c, 'messages.manage') ? c.db.q("select id, subject, kind, direction, status, on_date from messages where org_id = $1 and supplier_id = $2 and status <> 'discarded' and (kind in ('enquiry','enquiry_reply','about_bill','other') or (direction = 'out' and status in ('draft','failed'))) order by created_at desc, subject, id limit 6", [c.org.id, id]) : [],
    eventsFor(c, [id]), process ? accountsFor(c, 'buying') : [], refundsOf(c, 'supplier', id)]);
  const bank = { sort: s.bank_sort_code, account: s.bank_account, iban: s.bank_iban, bic: s.bank_bic }, has = held(bank), prior = s.prior_iban ?? s.prior_account;
  const usual = accounts.find((a) => a.id === s.default_account_id), entered = [...events].reverse().find((e) => e.action === 'bank_changed'), may = has && !s.bank_verified && check && (await second(c, 'suppliers.bank', entered?.user_id, 'You entered these bank details, so someone else needs to check them.'));
  return <Page title={s.name} back={{ href: '/payables/suppliers', label: 'Suppliers' }} lead={t.owed > 0 ? `You owe ${money(t.owed)}${t.late ? `, of which ${money(t.late)} is past due` : ', none of it past due'}.` : t.owed < 0 ? `They owe you ${money(-t.owed)}.` : 'Nothing is owed at the moment.'} actions={process && <Go plain href={`/payables/add?supplier=${id}`}>Enter an invoice</Go>}>
    {has && !s.bank_verified && <Note tone="hold"><p>Payments to this supplier are stopped until {may && may.both ? 'the bank details have been checked with them' : 'someone other than the person who entered the bank details has checked them'}.</p></Note>}
    <MyDeclined c={c} entity="supplier" id={id} />
    <div className="main-side sect">
      <div>
        {may && may.why && <Note>{may.why}</Note>}
        {may && may.ok && <Sect title="Check the bank details" lead={`${upper(inFull(bank))}, entered by ${entered?.actor_name ?? 'the previous system'}. Ring the supplier and ask them to read theirs out before you compare.`}>
          <Form act={verify}><input type="hidden" name="id" value={id} /><label className="tick"><input type="checkbox" name="called" /><span>I called on a number we already held, not one from the message that asked for the change.</span></label><Field label="Who you spoke to, and the number you called"><input name="how" required maxLength={300} /></Field><div className="buttons"><Send>They match. Allow payments</Send></div></Form>
          <div className="below"><Open label="They don't match" kind="stop"><Form act={refuse}><input type="hidden" name="id" value={id} />
            {prior ? <fieldset className="choices"><legend>What they said</legend><label className="tick"><input type="radio" name="kind" value="unchanged" required /><span>They haven&apos;t changed their bank<small>{`Payments go back to the details that were checked before, ending ${prior.slice(-4)}.`}</small></span></label><label className="tick"><input type="radio" name="kind" value="wrong" /><span>They have, but these details are wrong<small>These are removed, and nothing can be paid until the right ones are entered and checked.</small></span></label></fieldset> : <p>These details are removed, and nothing can be paid until the right ones are entered and checked.</p>}
            <Field label="Who you spoke to, and what they said"><input name="how" required maxLength={300} /></Field><div className="buttons"><Send kind="stop">Refuse these details</Send></div></Form></Open></div></Sect>}
        <Sect title="Invoices" aside={t.n > 15 && <Link href={`/payables?view=all&q=${encodeURIComponent(s.name)}`}>{`All ${t.n}`}</Link>}><Table caption="Invoices" rows={invoices} href={(i) => `/payables/${i.id}`} empty="No invoices yet." cols={[{ key: 'supplier_ref', label: 'Their number', cell: (i) => <>{i.supplier_ref}{i.kind === 'credit_note' && ' (credit note)'}</> }, { key: 'invoice_date', label: 'Date', kind: 'date' }, { key: 'due_date', label: 'Due', kind: 'date' }, { key: 'gross', label: 'Total', kind: 'money', cell: (i) => <Amount pounds={i.gross} own={i.fx_gross} currency={i.currency} /> }, { key: 'status', label: 'Status', cell: (i) => <Status of="ap_invoice" is={billState(i)} /> }]} /></Sect>
        <Refunds rows={back} title="Money they paid back" />
        {orders.length > 0 && allowed(c, 'purchasing.view') && <Sect title="Orders"><Table caption="Orders" rows={orders} href={(o) => `/purchasing/orders/${o.id}`} cols={[{ key: 'number', label: 'Order' }, { key: 'date', label: 'Date', kind: 'date' }, { key: 'title', label: 'For', wide: true }, { key: 'status', label: 'Status', cell: (o) => <Status of="po" is={o.status} /> }]} /></Sect>}
        {process && <Sect title="Change their details"><Open label="Edit this supplier"><SupplierForm currencies={currencyList(c)} accounts={accounts} start={{ currency: s.currency, abroad: s.abroad, iban: s.bank_iban, bic: s.bank_bic, id, name: s.name, email: s.email, address: s.address, vat: s.vat_number, terms: s.terms_days, sort: s.bank_sort_code, account: s.bank_account, usual: s.default_account_id }} /></Open></Sect>}
      </div>
      <div>
        <Sect title="Details"><Facts items={[['Email', s.email], ['Address', s.address && <span key="a" className="lines">{s.address}</span>], ['VAT number', s.vat_number ?? 'None held'], ['Days to pay', String(s.terms_days)], ['Usual account', usual?.label], ['Bought in the last year', `${money(t.bought)} before VAT`], ['Where they are', s.abroad && `Abroad. You buy ${s.abroad}.`], ['They bill in', s.currency !== HOME && upper(nameOf(s.currency))], ['Bank details', !has ? <Tell key="b" tone="quiet">None held</Tell> : <span key="b">{inShort(bank)} {s.bank_verified ? <Tell tone="good">Checked</Tell> : <Tell tone="hold">To be checked</Tell>}</span>]]} /></Sect>
        {contracts.length > 0 && <Sect title="Contracts"><ul className="papers">{contracts.map((k) => <li key={k.id}><Link href={`/contracts/${k.id}`}>{k.title}</Link><small>{`${both(k, 'annual_value')} a year, ends ${showDate(k.end_date)}`}</small></li>)}</ul></Sect>}
        {messages.length > 0 && <Sect title="Messages"><ul className="papers">{messages.map((m) => <li key={m.id}><Link href={`/messages/${m.id}`}>{m.subject}</Link><small>{`${m.direction === 'in' ? 'From them' : statusLabel('message', messageState(m))}, ${showDate(m.on_date)}`}</small></li>)}</ul></Sect>}
        <Sect title="What happened"><History events={events} limit={15} /></Sect>
      </div>
    </div>
  </Page>;
}
