'use client';
import { useState } from 'react';
import { access, person } from '@/app/(app)/settings/do';
import { Field, Form, Send } from './form';
import type { Pick } from './lines';

/** What a role is for, and which of the other questions make sense for it. */
export interface RolePick { id: string; label: string; what: string; limit?: string; holds?: boolean; supplier?: boolean }
const list = (xs: Pick[]) => xs.map((x) => <option key={x.id} value={x.id}>{x.label}</option>);

/** What somebody can do here. With `start` it changes a person who has access, and without it invites one who hasn't. */
export function PersonForm({ roles, departments, suppliers, start, mail }: { /** Whether NewBooks can send the invitation itself. */ mail?: boolean; roles: RolePick[]; departments: Pick[]; suppliers: Pick[]; start?: { id: string; role: string; department: string | null; limit: string; active: boolean } }) {
  const [role, set] = useState(start?.role ?? ''), r = roles.find((x) => x.id === role);
  return <Form act={start ? access : person} keep={!!start}>
    {start ? <input type="hidden" name="id" value={start.id} /> : <div className="row"><Field label="Name"><input name="name" required maxLength={120} autoComplete="off" /></Field><Field label="Email" hint={mail ? 'Their invitation goes here, and they sign in with it.' : 'They sign in with this. You will get a link to give them.'}><input type="email" name="email" required maxLength={200} autoComplete="off" /></Field></div>}
    <Field label="Role" hint={r?.what}><select name="role" required value={role} onChange={(e) => set(e.target.value)}>{!start && <option value="">Choose a role</option>}{roles.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}</select></Field>
    {r?.supplier && !start && <Field label="Which supplier" hint="They see this supplier's invoices, orders and payments, and nothing else."><select name="supplier" required defaultValue=""><option value="">Choose a supplier</option>{list(suppliers)}</select></Field>}
    {r && !r.supplier && <div className="row">
      <Field label={r.holds ? 'Department whose budget they hold' : 'Department'}><select name="department" required={r.holds} defaultValue={start?.department ?? ''}><option value="">{r.holds ? 'Choose a department' : 'None'}</option>{list(departments)}</select></Field>
      {r.limit && <Field label="Can approve up to" hint={r.limit}><input name="limit" className="n" inputMode="decimal" defaultValue={start?.limit ?? ''} /></Field>}
    </div>}
    {start && <label className="tick"><input type="checkbox" name="active" defaultChecked={start.active} /><span>Can sign in<small>Untick this when someone leaves. Everything they did stays on record, and work waiting for them moves to somebody who can finish it.</small></span></label>}
    <div className="buttons"><Send>{start ? 'Save access' : mail ? 'Send the invitation' : 'Make the invitation'}</Send></div>
  </Form>;
}
