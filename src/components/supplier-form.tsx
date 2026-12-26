import { supplier } from '@/app/(app)/payables/do';
import { Field, Form, Send } from './form';
import { Options, Pick } from './lines';
import { HOME } from '@/lib/currency';

export interface SupplierStart { id?: string; name?: string; email?: string | null; address?: string | null; vat?: string | null; terms?: number; sort?: string | null; account?: string | null; usual?: string | null; currency?: string; abroad?: string | null; iban?: string | null; bic?: string | null }
export function SupplierForm({ start = {}, accounts, documentId, currencies }: { /** The ones that are switched on. */ currencies: Pick[]; start?: SupplierStart; accounts: Pick[]; documentId?: string }) {
  const away = !!(start.abroad || start.iban || start.bic || (start.currency && start.currency !== HOME));
  return <Form act={supplier} keep={!!start.id}>
    {start.id && <input type="hidden" name="id" value={start.id} />}{documentId && <input type="hidden" name="document" value={documentId} />}
    <div className="row"><Field label="Name"><input name="name" required maxLength={120} defaultValue={start.name} /></Field><Field label="Email for orders and remittances"><input type="email" name="email" maxLength={200} defaultValue={start.email ?? ''} /></Field></div>
    <div className="row"><Field label="Address"><textarea name="address" rows={3} maxLength={500} defaultValue={start.address ?? ''} /></Field><Field label="VAT number" hint="Invoices that show it are recognised by it."><input name="vat" maxLength={20} defaultValue={start.vat ?? ''} /></Field></div>
    <div className="row"><Field label="Days to pay"><input name="terms" className="n" inputMode="numeric" required defaultValue={start.terms ?? 30} /></Field><Field label="Usual account" hint="Used when nothing better is known."><select name="usual" defaultValue={start.usual ?? ''}><Options list={accounts} none="None" /></select></Field></div>
    <div className="row"><Field label="Sort code"><input name="sort" inputMode="numeric" maxLength={8} placeholder="00-00-00" autoComplete="off" defaultValue={start.sort?.replace(/(\d\d)(?=\d)/g, '$1-') ?? ''} /></Field><Field label="Account number" hint="New or changed bank details stop payments until they have been checked with the supplier."><input name="account" inputMode="numeric" maxLength={10} autoComplete="off" defaultValue={start.account ?? ''} /></Field></div>
    <details className="sect" open={away}><summary>They are abroad, or bill in another currency</summary>
      <div className="row"><Field label="What they sell you" hint="It decides the VAT rate their invoices start with."><select name="abroad" defaultValue={start.abroad ?? ''}><option value="">They are in the UK</option><option value="services">Mostly services, from abroad</option><option value="goods">Mostly goods, from abroad</option></select></Field>
        <Field label="They bill in" hint={currencies.length ? undefined : 'Other currencies are switched on under Exchange rates.'}><select name="currency" defaultValue={start.currency ?? HOME}><Options list={[{ id: HOME, label: 'Pounds' }, ...currencies]} /></select></Field></div>
      <div className="row"><Field label="IBAN or account number abroad" hint="Instead of a sort code and account number. It has to be checked with them too."><input name="iban" maxLength={42} autoComplete="off" defaultValue={start.iban?.replace(/(.{4})(?=.)/g, '$1 ') ?? ''} /></Field><Field label="BIC or SWIFT code"><input name="bic" maxLength={11} autoComplete="off" defaultValue={start.bic ?? ''} /></Field></div></details>
    <div className="buttons"><Send>{start.id ? 'Save the supplier' : 'Add the supplier'}</Send></div>
  </Form>;
}
