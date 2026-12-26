'use client';
import { useState } from 'react';
import { received } from '@/app/(app)/receivables/do';
import { Field, Form, Send } from './form';
import { Options, Pick } from './lines';
import { HOME, cash, nameOf } from '@/lib/currency';

/** Money that has arrived. Most of it is matched from the bank statement, so this is for the exceptions. */
export function ReceiptForm({ customer, banks, today, invoice, currencies = [], usual = HOME }: { customer: string; banks: (Pick & { currency: string })[]; today: string; invoice?: { id: string; number: string; left: number; currency: string }; /** What else they could have paid in. */ currencies?: Pick[]; usual?: string }) {
  const [currency, setCurrency] = useState(invoice?.currency ?? usual), first = banks.find((b) => b.currency === currency) ?? banks[0], [bank, setBank] = useState(first?.id ?? ''), into = banks.find((b) => b.id === bank)?.currency ?? HOME, apart = into !== currency;
  const said = (c: string) => (c === HOME ? 'pounds' : nameOf(c)), left = invoice ? cash(invoice.left, invoice.currency, { symbol: false }) : '';
  return <Form act={received}><input type="hidden" name="customer" value={customer} />{invoice && <><input type="hidden" name="invoice" value={invoice.id} /><input type="hidden" name="left" value={left} /></>}
    <div className="row">
      {!invoice && currencies.length > 0 ? <Field label="They paid in"><select name="currency" value={currency} onChange={(e) => { setCurrency(e.target.value); setBank((banks.find((b) => b.currency === e.target.value) ?? banks[0])?.id ?? ''); }}><Options list={[{ id: HOME, label: 'Pounds' }, ...currencies]} /></select></Field> : <input type="hidden" name="currency" value={currency} />}
      <Field label={apart || currency !== HOME ? `What they paid, in ${said(currency)}` : 'Amount'}><input name="amount" className="n" inputMode="decimal" required defaultValue={left} /></Field>
      <Field label="Arrived on"><input type="date" name="date" defaultValue={today} max={today} required /></Field>
      <Field label="Paid into"><select name="bank" value={bank} onChange={(e) => setBank(e.target.value)}><Options list={banks} /></select></Field>
      {apart && <Field label={`What reached the bank, in ${said(into)}`} hint="As the statement shows it. The difference from what it was worth goes to exchange gains and losses."><input name="banked" className="n" inputMode="decimal" required /></Field>}
    </div>
    <Field label="Reference on the payment"><input name="reference" maxLength={200} defaultValue={invoice?.number} /></Field>
    <div className="buttons"><Send>Record it</Send></div>
  </Form>;
}
