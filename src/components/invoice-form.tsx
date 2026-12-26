'use client';
import { useState } from 'react';
import { enter } from '@/app/(app)/payables/do';
import { suggest } from '@/app/(app)/purchasing/do';
import { Field, Form, Send } from './form';
import { CurrencyFields, rateAt, type Trade } from './currency';
import { LineIn, Lines, Options, Pick } from './lines';
import { BUY_RATES } from '@/server/domain/tax-codes';
import { HOME } from '@/lib/currency';

export interface InvoiceStart { kind?: string; supplier?: string | null; ref?: string | null; date?: string | null; due?: string | null; po?: string | null; credits?: string | null; currency?: string; vatInPounds?: string; vat?: string; gross?: string; lines?: Partial<LineIn>[] }
export function InvoiceForm({ suppliers, accounts, departments, funds, kept, start = {}, documentId, trade }: { trade?: Trade; suppliers: Pick[]; accounts: Pick[]; departments: Pick[]; funds: Pick[]; kept: boolean; start?: InvoiceStart; documentId?: string }) {
  const [kind, setKind] = useState(start.kind ?? 'invoice'), [supplier, setSupplier] = useState(start.supplier ?? ''), credit = kind === 'credit_note';
  const usual = trade?.usual[supplier], [currency, setCurrency] = useState(start.currency ?? usual?.currency ?? HOME), [day, setDay] = useState(start.date ?? ''), [rate, setRate] = useState('');
  // What the paper itself said stays, whoever turns out to have sent it.
  const choose = (id: string) => { setSupplier(id); if (!start.currency) { setCurrency(trade?.usual[id]?.currency ?? HOME); setRate(''); } };
  return <Form act={enter} className="form wide-form">
    {documentId && <input type="hidden" name="document" value={documentId} />}
    <div className="row">
      <Field label="Type"><select name="kind" value={kind} onChange={(e) => setKind(e.target.value)}><option value="invoice">Invoice</option><option value="credit_note">Credit note</option></select></Field>
      <Field label="Supplier"><select name="supplier" value={supplier} onChange={(e) => choose(e.target.value)} required><Options list={suppliers} none="Choose" /></select></Field>
      <Field label={credit ? 'Credit note number' : 'Invoice number'}><input name="ref" required maxLength={60} defaultValue={start.ref ?? ''} /></Field>
      <Field label="Date on it"><input type="date" name="date" required value={day} onChange={(e) => setDay(e.target.value)} /></Field>
      {credit ? <Field label="Invoice it credits" hint="The supplier's number."><input name="credits" maxLength={60} defaultValue={start.credits ?? ''} /></Field> : <Field label="Due" hint="Leave empty to use the supplier's terms."><input type="date" name="due" defaultValue={start.due ?? ''} /></Field>}
      <Field label="Order number" hint="NewBooks looks for the order if this is empty."><input name="po" maxLength={30} defaultValue={start.po ?? ''} placeholder="PO-00000" /></Field>
      <Field label="Department"><select name="department"><Options list={departments} none="Taken from the order" /></select></Field>
      <CurrencyFields trade={trade} currency={currency} set={setCurrency} day={day} rate={rate} setRate={setRate} />
    </div>
    <Lines accounts={accounts} funds={funds} start={start.lines} suggest={suggest} supplierId={supplier || null} kept={kept} codes={trade ? BUY_RATES : undefined} usual={start.lines ? null : usual?.abroad === 'services' ? 'V' : usual?.abroad === 'goods' ? 'I' : null} currency={currency} rate={rateAt(trade, currency, day, rate)} />
    <div className="row"><Field label="VAT printed on it" hint="Optional. The lines are checked against it."><input name="vat" className="n" inputMode="decimal" defaultValue={start.vat ?? ''} /></Field><Field label="Total printed on it" hint="Optional. The lines are checked against it."><input name="gross" className="n" inputMode="decimal" defaultValue={start.gross ?? ''} /></Field>{currency !== HOME && <Field label="VAT printed in pounds" hint="Only when the supplier charged UK VAT and shows it in pounds too. It is what you reclaim."><input name="vatgbp" className="n" inputMode="decimal" defaultValue={start.vatInPounds ?? ''} /></Field>}</div>
    <div className="buttons"><Send>{credit ? 'Enter the credit note' : 'Enter the invoice'}</Send></div>
  </Form>;
}
