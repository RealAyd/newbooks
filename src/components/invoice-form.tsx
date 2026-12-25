'use client';
import { useState } from 'react';
import { enter } from '@/app/(app)/payables/do';
import { suggest } from '@/app/(app)/purchasing/do';
import { Field, Form, Send } from './form';
import { LineIn, Lines, Options, Pick } from './lines';

export interface InvoiceStart { kind?: string; supplier?: string | null; ref?: string | null; date?: string | null; due?: string | null; po?: string | null; credits?: string | null; vat?: string; gross?: string; lines?: Partial<LineIn>[] }
export function InvoiceForm({ suppliers, accounts, departments, funds, kept, start = {}, documentId }: { suppliers: Pick[]; accounts: Pick[]; departments: Pick[]; funds: Pick[]; kept: boolean; start?: InvoiceStart; documentId?: string }) {
  const [kind, setKind] = useState(start.kind ?? 'invoice'), [supplier, setSupplier] = useState(start.supplier ?? ''), credit = kind === 'credit_note';
  return <Form act={enter} className="form wide-form">
    {documentId && <input type="hidden" name="document" value={documentId} />}
    <div className="row">
      <Field label="Type"><select name="kind" value={kind} onChange={(e) => setKind(e.target.value)}><option value="invoice">Invoice</option><option value="credit_note">Credit note</option></select></Field>
      <Field label="Supplier"><select name="supplier" value={supplier} onChange={(e) => setSupplier(e.target.value)} required><Options list={suppliers} none="Choose" /></select></Field>
      <Field label={credit ? 'Credit note number' : 'Invoice number'}><input name="ref" required maxLength={60} defaultValue={start.ref ?? ''} /></Field>
      <Field label="Date on it"><input type="date" name="date" required defaultValue={start.date ?? ''} /></Field>
      {credit ? <Field label="Invoice it credits" hint="The supplier's number."><input name="credits" maxLength={60} defaultValue={start.credits ?? ''} /></Field> : <Field label="Due" hint="Leave empty to use the supplier's terms."><input type="date" name="due" defaultValue={start.due ?? ''} /></Field>}
      <Field label="Order number" hint="NewBooks looks for the order if this is empty."><input name="po" maxLength={30} defaultValue={start.po ?? ''} placeholder="PO-00000" /></Field>
      <Field label="Department"><select name="department"><Options list={departments} none="Taken from the order" /></select></Field>
    </div>
    <Lines accounts={accounts} funds={funds} start={start.lines} suggest={suggest} supplierId={supplier || null} kept={kept} />
    <div className="row"><Field label="VAT printed on it" hint="Optional. The lines are checked against it."><input name="vat" className="n" inputMode="decimal" defaultValue={start.vat ?? ''} /></Field><Field label="Total printed on it" hint="Optional. The lines are checked against it."><input name="gross" className="n" inputMode="decimal" defaultValue={start.gross ?? ''} /></Field></div>
    <div className="buttons"><Send>{credit ? 'Enter the credit note' : 'Enter the invoice'}</Send></div>
  </Form>;
}
