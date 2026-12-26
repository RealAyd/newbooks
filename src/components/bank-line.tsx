'use client';
import { useState } from 'react';
import { toAccount, toCustomer, toJournal, toRefund } from '@/app/(app)/banking/do';
import { Field, Form, Send } from './form';
import { Options, Pick } from './lines';
import { BUY_RATES, RATES } from '@/server/domain/tax-codes';
import { nameOf } from '@/lib/currency';

/** The words on a card or standing payment that stay the same each time, as a first guess for a rule. */
const steady = (text: string) => text.replace(/\b[A-Z]*\d[\w/-]*\b/g, ' ').replace(/\b(CARD|FASTER PAYMENT|BACS|DIRECT DEBIT|DD|BGC|FP|REF)\b/gi, ' ').replace(/\s+/g, ' ').trim();
/** What a bank line was, when NewBooks can't tell. The three answers lead to different entries, so only one is asked for at a time. */
export function Answer({ id, into, text, vat, customers, accounts, departments, funds, found, owed, abroad, apart }: { /** The customers who are owed something back, or the suppliers who owe it. Nothing when nobody here keeps those. */ owed?: Pick[]; /** Whether anybody here buys from abroad. */ abroad: boolean; /** Our other bank accounts that hold another currency than this one, and which. */ apart: Record<string, { name: string; currency: string }>; id: string; into: boolean; text: string; /** Whether VAT can be taken out of it. */ vat: boolean; customers: Pick[]; accounts: Pick[]; departments: Pick[]; funds: Pick[]; found: Pick[] }) {
  const [what, setWhat] = useState(found.length ? 'journal' : 'account'), [always, setAlways] = useState(false), [tax, setTax] = useState('O'), [account, setAccount] = useState(''), other = apart[account], rates = abroad && !into ? BUY_RATES.filter(([k]) => k !== 'I') : RATES;
  return <div className="stack">
    <fieldset className="choices"><legend>What was it?</legend>
      {found.length > 0 && <label className="tick"><input type="radio" name={`what-${id}`} checked={what === 'journal'} onChange={() => setWhat('journal')} /><span>Something already in the ledger</span></label>}
      {into && <label className="tick"><input type="radio" name={`what-${id}`} checked={what === 'customer'} onChange={() => setWhat('customer')} /><span>A customer paying</span></label>}
      {owed && <label className="tick"><input type="radio" name={`what-${id}`} checked={what === 'refund'} onChange={() => setWhat('refund')} /><span>{into ? 'A supplier giving money back' : 'Money given back to a customer'}</span></label>}
      <label className="tick"><input type="radio" name={`what-${id}`} checked={what === 'account'} onChange={() => setWhat('account')} /><span>Something else</span></label>
    </fieldset>
    {what === 'journal' && <Form act={toJournal}><input type="hidden" name="id" value={id} /><Field label="Entries for the same amount"><select name="journal"><Options list={found} /></select></Field><div className="buttons"><Send>Match it</Send></div></Form>}
    {what === 'customer' && <Form act={toCustomer}><input type="hidden" name="id" value={id} /><Field label="Who paid"><select name="customer" required defaultValue=""><Options list={customers} none="Choose" /></select></Field><div className="buttons"><Send>Record the money</Send></div></Form>}
    {what === 'refund' && owed && (owed.length ? <Form act={toRefund}><input type="hidden" name="id" value={id} /><Field label={into ? 'Who gave it back' : 'Who it went back to'} hint={into ? 'If they aren\'t here, enter their credit note first.' : 'If they aren\'t here, raise a credit note first.'}><select name="party" required defaultValue={owed.length === 1 ? owed[0]!.id : ''}><Options list={owed} none="Choose" /></select></Field><div className="buttons"><Send>Record it as paid back</Send></div></Form>
      : <p>{into ? 'No supplier owes you anything back. Enter their credit note first, then come back to this line.' : 'No customer is owed anything back. Raise a credit note on the invoice it was for, then come back to this line.'}</p>)}
    {what === 'account' && <Form act={toAccount}><input type="hidden" name="id" value={id} />
      <div className="row"><Field label="Account"><select name="account" required value={account} onChange={(e) => { setAccount(e.target.value); if (apart[e.target.value]) { setAlways(false); setTax('O'); } }}><Options list={accounts} none="Choose" /></select></Field><Field label="Department"><select name="department" defaultValue=""><Options list={departments} none="None" /></select></Field>{funds.length > 0 && <Field label="Fund"><select name="fund" defaultValue=""><Options list={funds} none="None" /></select></Field>}
        {other && <Field label={`What ${into ? 'left' : 'reached'} ${other.name}, in ${other.currency === 'GBP' ? 'pounds' : nameOf(other.currency)}`} hint="Leave empty if its own statement is already here."><input name="other" className="n" inputMode="decimal" /></Field>}
        {!vat || other ? <input type="hidden" name="tax" value="O" /> : <Field label="VAT" hint={tax === 'O' ? undefined : tax === 'V' ? 'They charge none. You owe it and reclaim it on the same return.' : 'Taken out of the amount. Keep the receipt.'}><select name="tax" value={tax} onChange={(e) => { setTax(e.target.value); if (e.target.value !== 'O') setAlways(false); }}>{rates.map(([k, label]) => <option key={k} value={k}>{label}</option>)}</select></Field>}</div>
      {tax === 'O' && !other && <label className="tick"><input type="checkbox" name="always" checked={always} onChange={(e) => setAlways(e.target.checked)} /><span>Always do this for lines like it</span></label>}
      {always && <Field label="When the line contains"><input name="words" required minLength={4} maxLength={80} defaultValue={steady(text)} /></Field>}
      <div className="buttons"><Send>Post it</Send></div></Form>}
  </div>;
}
