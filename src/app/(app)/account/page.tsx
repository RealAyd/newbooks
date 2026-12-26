import Link from 'next/link';
import { ownPassword, signOutOthers } from '@/app/do';
import { Form, Secret, Send } from '@/components/form';
import { Table } from '@/components/table';
import { Note, Page, Sect } from '@/components/ui';
import { ROLES, Role, allowed, can } from '@/server/context';
import { cantAdd } from '@/server/org';
import { me } from '@/server/session';
import { acc } from '@/lib/money';

export default async function Account() {
  const c = await me({ first: true }), [u] = await c.db.q<{ email: string; own: boolean }>("select email, password_hash like 'scrypt$%' as own from users where id = $1", [c.userId]);
  const all = await c.db.q<{ name: string; role: Role; department: string | null; approval_limit: number }>('select o.name, m.role, d.name as department, m.approval_limit from memberships m join organisations o on o.id = m.org_id left join departments d on d.id = m.department_id where m.user_id = $1 and m.active order by o.name, o.id', [c.userId]);
  const form = <Form act={ownPassword} label="Change your password">
    <Secret label={c.temporary ? 'The password you were given' : 'Current password'} name="now" />
    <Secret label="New password" hint="At least ten characters. A few unrelated words are easy to remember and hard to guess." fresh />
    <div className="buttons"><Send>{c.temporary ? 'Save and carry on' : 'Change the password'}</Send></div>
  </Form>;
  if (c.temporary) return <Page title="Choose your own password" narrow lead={`Welcome, ${c.userName}. Somebody else set the password you just used, so it only works this once. Choose one that nobody else knows.`}>{form}</Page>;
  const more = !(await cantAdd(c.db, c.userId!));
  return <Page title="Your account" narrow lead={`Signed in as ${c.userName}, with ${u.email}.`}>
    <Sect title="Where you have access"><Table caption="Where you have access" rows={all} keyOf={(m) => m.name} cols={[{ key: 'name', label: 'Organisation' }, { key: 'role', label: 'Role', cell: (m) => ROLES[m.role] }, { key: 'department', label: 'Department' }, { key: 'approval_limit', label: 'Approves up to', kind: 'money', cell: (m) => (can(m.role, 'req.approve') ? (m.approval_limit ? acc(m.approval_limit) : 'Nothing') : null) }]} />{!allowed(c, 'settings.manage') && <p className="more">If any of this is wrong, tell whoever manages settings.</p>}{more && <p className="more"><Link href="/signup">Set up another organisation</Link></p>}</Sect>
    <Sect title="Password">{u.own ? form : <Note>This is a demonstration person, who has no password to change.</Note>}</Sect>
    {u.own && <Sect title="Signed in somewhere else?" lead="If you left NewBooks open on another computer, you can close it from here. This one stays signed in."><Form act={signOutOthers} className="plain-form"><Send kind="plain">Sign out everywhere else</Send></Form></Sect>}
  </Page>;
}
