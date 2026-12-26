import { customer } from '@/app/(app)/receivables/do';
import { Field, Form, Send } from './form';
import { Options, type Pick } from './lines';
import { HOME } from '@/lib/currency';

export function CustomerForm({ start = {}, currencies }: { /** The ones that are switched on. */ currencies: Pick[]; start?: { currency?: string; abroad?: string | null; id?: string; name?: string; email?: string | null; address?: string | null; terms?: number; chase?: boolean } }) {
  return <Form act={customer} keep={!!start.id}>{start.id && <input type="hidden" name="id" value={start.id} />}
    <div className="row"><Field label="Name"><input name="name" required maxLength={120} defaultValue={start.name} /></Field><Field label="Email for invoices and reminders"><input type="email" name="email" maxLength={200} defaultValue={start.email ?? ''} /></Field></div>
    <div className="row"><Field label="Address"><textarea name="address" rows={3} maxLength={500} defaultValue={start.address ?? ''} /></Field><Field label="Days they have to pay"><input name="terms" className="n" inputMode="numeric" required defaultValue={start.terms ?? 30} /></Field></div>
    <details className="sect" open={!!start.abroad || (!!start.currency && start.currency !== HOME)}><summary>They are abroad, or pay in another currency</summary>
      <div className="row"><Field label="What you sell them" hint="It decides the VAT rate their invoices start with."><select name="abroad" defaultValue={start.abroad ?? ''}><option value="">They are in the UK</option><option value="services">Mostly services, to a business abroad</option><option value="goods">Mostly goods, sent abroad</option></select></Field>
        <Field label="You bill them in" hint={currencies.length ? undefined : 'Other currencies are switched on under Exchange rates.'}><select name="currency" defaultValue={start.currency ?? HOME}><Options list={[{ id: HOME, label: 'Pounds' }, ...currencies]} /></select></Field></div></details>
    <label className="tick"><input type="checkbox" name="chase" defaultChecked={start.chase ?? true} /><span>Remind them when an invoice is late, 3, 14 and 30 days after it was due.</span></label>
    <div className="buttons"><Send>{start.id ? 'Save the customer' : 'Add the customer'}</Send></div>
  </Form>;
}
