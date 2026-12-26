import { save } from '@/app/(app)/contracts/do';
import { Field, Form, Send } from './form';
import { Options, Pick } from './lines';
import type { Contract } from '@/server/domain/contracts';
import { HOME, cash } from '@/lib/currency';

export function ContractForm({ suppliers, people, departments, k, supplier, currencies }: { /** The ones that are switched on. */ currencies: Pick[]; suppliers: Pick[]; people: Pick[]; departments: Pick[]; k?: Contract & { notes?: string | null }; supplier?: string }) {
  return <Form act={save} keep={!!k}>{k && <input type="hidden" name="id" value={k.id} />}
    <div className="row"><Field label="What it is for" wide><input name="title" required maxLength={160} defaultValue={k?.title} placeholder="Office cleaning" /></Field>
      <Field label="Supplier"><select name="supplier" required defaultValue={k?.supplier_id ?? supplier ?? ''}><Options list={suppliers} none="Choose" /></select></Field><Field label="Who looks after it" hint="They are asked to decide before it renews."><select name="owner" defaultValue={k?.owner_id ?? ''}><Options list={people} none="The finance manager" /></select></Field><Field label="Department"><select name="department" defaultValue={k?.department_id ?? ''}><Options list={departments} none="None" /></select></Field>
      <Field label="Starts"><input type="date" name="start" required defaultValue={k?.start_date} /></Field><Field label="Ends"><input type="date" name="end" required defaultValue={k?.end_date} /></Field><Field label="Notice (days)"><input name="notice" inputMode="numeric" className="n" required defaultValue={k?.notice_days ?? 30} /></Field><Field label="Cost per year, before VAT"><input name="value" inputMode="decimal" className="n" required placeholder="0.00" defaultValue={k ? cash(k.fx_annual_value ?? k.annual_value, k.currency, { symbol: false }) : undefined} /></Field>{(currencies.length > 0 || (k && k.currency !== HOME)) && <Field label="Priced in"><select name="currency" defaultValue={k?.currency ?? HOME}><Options list={[{ id: HOME, label: 'Pounds' }, ...currencies]} /></select></Field>}</div>
    <label className="tick"><input type="checkbox" name="renews" defaultChecked={k?.auto_renews} /><span>It renews by itself<small>Unless notice is given in time.</small></span></label>
    <div className="row"><Field label="Licences paid for" hint="Leave empty if it isn't priced by licence."><input name="bought" inputMode="numeric" className="n" defaultValue={k?.licences_bought ?? ''} /></Field><Field label="Licences in use"><input name="used" inputMode="numeric" className="n" defaultValue={k?.licences_used ?? ''} /></Field></div>
    <Field label="Notes"><textarea name="notes" maxLength={2000} defaultValue={k?.notes ?? ''} /></Field>
    <div className="buttons"><Send>{k ? 'Save the changes' : 'Add the contract'}</Send></div>
  </Form>;
}
