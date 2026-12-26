'use client';
import { useState } from 'react';
import { giveBack } from '@/app/(app)/refunds/do';
import { Field, Form, Send } from './form';
import { Options, Pick } from './lines';
import { HOME, cash, nameOf } from '@/lib/currency';

/** Money that has gone back to a customer, or come back from a supplier. NewBooks never sends it, so this only records what the bank did. */
export function RefundForm({ of, left, currency, banks, today, out }: { /** What kind of record it settles, and which. */ of: string; left: number; currency: string; banks: (Pick & { currency: string })[]; today: string; /** Whether it left us. */ out: boolean }) {
  const [bank, setBank] = useState((banks.find((b) => b.currency === currency) ?? banks[0])?.id ?? ''), into = banks.find((b) => b.id === bank)?.currency ?? HOME, apart = into !== currency, said = (c: string) => (c === HOME ? 'pounds' : nameOf(c));
  return <Form act={giveBack}><input type="hidden" name="of" value={of} /><input type="hidden" name="currency" value={currency} />
    <p>{out ? 'NewBooks doesn\'t send the money. Pay it at your bank first, then record it here.' : 'Record it once it is in your bank account.'}</p>
    <div className="row">
      <Field label={currency === HOME ? 'Amount' : `Amount, in ${said(currency)}`}><input name="amount" className="n" inputMode="decimal" required defaultValue={cash(left, currency, { symbol: false })} /></Field>
      <Field label={out ? 'Left on' : 'Arrived on'}><input type="date" name="date" defaultValue={today} max={today} required /></Field>
      <Field label={out ? 'Paid from' : 'Paid into'}><select name="bank" value={bank} onChange={(e) => setBank(e.target.value)}><Options list={banks} /></select></Field>
      {apart && <Field label={`What ${out ? 'left' : 'reached'} the bank, in ${said(into)}`} hint="As the statement shows it. The difference from what it was worth goes to exchange gains and losses."><input name="banked" className="n" inputMode="decimal" required /></Field>}
    </div>
    <Field label="Reference on the payment"><input name="reference" maxLength={200} /></Field>
    <div className="buttons"><Send>Record it</Send></div>
  </Form>;
}
