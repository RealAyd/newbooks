import { received } from '@/app/(app)/receivables/do';
import { Field, Form, Send } from './form';
import { Options, Pick } from './lines';
import { money } from '@/lib/money';

/** Money that has arrived. Most of it is matched from the bank statement, so this is for the exceptions. */
export function ReceiptForm({ customer, banks, today, invoice }: { customer: string; banks: Pick[]; today: string; invoice?: { id: string; number: string; left: number } }) {
  return <Form act={received}><input type="hidden" name="customer" value={customer} />{invoice && <><input type="hidden" name="invoice" value={invoice.id} /><input type="hidden" name="left" value={money(invoice.left, { symbol: false })} /></>}
    <div className="row"><Field label="Amount"><input name="amount" className="n" inputMode="decimal" required defaultValue={invoice ? money(invoice.left, { symbol: false }) : ''} /></Field><Field label="Arrived on"><input type="date" name="date" defaultValue={today} max={today} required /></Field><Field label="Paid into"><select name="bank" defaultValue={banks[0]?.id}><Options list={banks} /></select></Field></div>
    <Field label="Reference on the payment"><input name="reference" maxLength={200} defaultValue={invoice?.number} /></Field>
    <div className="buttons"><Send>Record it</Send></div>
  </Form>;
}
