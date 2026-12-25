import { supplier } from '@/app/(app)/payables/do';
import { Field, Form, Send } from './form';
import { Options, Pick } from './lines';

export interface SupplierStart { id?: string; name?: string; email?: string | null; address?: string | null; vat?: string | null; terms?: number; sort?: string | null; account?: string | null; usual?: string | null }
export function SupplierForm({ start = {}, accounts, documentId }: { start?: SupplierStart; accounts: Pick[]; documentId?: string }) {
  return <Form act={supplier} keep={!!start.id}>
    {start.id && <input type="hidden" name="id" value={start.id} />}{documentId && <input type="hidden" name="document" value={documentId} />}
    <div className="row"><Field label="Name"><input name="name" required maxLength={120} defaultValue={start.name} /></Field><Field label="Email for orders and remittances"><input type="email" name="email" maxLength={200} defaultValue={start.email ?? ''} /></Field></div>
    <div className="row"><Field label="Address"><textarea name="address" rows={3} maxLength={500} defaultValue={start.address ?? ''} /></Field><Field label="VAT number" hint="Invoices that show it are recognised by it."><input name="vat" maxLength={20} defaultValue={start.vat ?? ''} /></Field></div>
    <div className="row"><Field label="Days to pay"><input name="terms" className="n" inputMode="numeric" required defaultValue={start.terms ?? 30} /></Field><Field label="Usual account" hint="Used when nothing better is known."><select name="usual" defaultValue={start.usual ?? ''}><Options list={accounts} none="None" /></select></Field></div>
    <div className="row"><Field label="Sort code"><input name="sort" inputMode="numeric" maxLength={8} placeholder="00-00-00" autoComplete="off" defaultValue={start.sort?.replace(/(\d\d)(?=\d)/g, '$1-') ?? ''} /></Field><Field label="Account number" hint="New or changed bank details stop payments until they have been checked with the supplier."><input name="account" inputMode="numeric" maxLength={10} autoComplete="off" defaultValue={start.account ?? ''} /></Field></div>
    <div className="buttons"><Send>{start.id ? 'Save the supplier' : 'Add the supplier'}</Send></div>
  </Form>;
}
