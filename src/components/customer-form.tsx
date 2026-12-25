import { customer } from '@/app/(app)/receivables/do';
import { Field, Form, Send } from './form';

export function CustomerForm({ start = {} }: { start?: { id?: string; name?: string; email?: string | null; address?: string | null; terms?: number; chase?: boolean } }) {
  return <Form act={customer} keep={!!start.id}>{start.id && <input type="hidden" name="id" value={start.id} />}
    <div className="row"><Field label="Name"><input name="name" required maxLength={120} defaultValue={start.name} /></Field><Field label="Email for invoices and reminders"><input type="email" name="email" maxLength={200} defaultValue={start.email ?? ''} /></Field></div>
    <div className="row"><Field label="Address"><textarea name="address" rows={3} maxLength={500} defaultValue={start.address ?? ''} /></Field><Field label="Days they have to pay"><input name="terms" className="n" inputMode="numeric" required defaultValue={start.terms ?? 30} /></Field></div>
    <label className="tick"><input type="checkbox" name="chase" defaultChecked={start.chase ?? true} /><span>Remind them when an invoice is late, 3, 14 and 30 days after it was due.</span></label>
    <div className="buttons"><Send>{start.id ? 'Save the customer' : 'Add the customer'}</Send></div>
  </Form>;
}
