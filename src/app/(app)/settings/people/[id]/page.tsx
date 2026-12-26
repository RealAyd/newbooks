import { link, password } from '../../do';
import { Form, Open, Secret, Send } from '@/components/form';
import { PersonForm } from '@/components/person-form';
import { Table } from '@/components/table';
import { History } from '@/components/trail';
import { Facts, Note, Page, Sect } from '@/components/ui';
import { ROLES, Role } from '@/server/context';
import { departmentList, rolePicks } from '@/server/choices';
import { keepsMail, linksFrom, one } from '@/server/core';
import { eventsFor } from '@/server/domain/trail';
import { mayChange, mayHandOut } from '@/server/org';
import { found, idOf, screen } from '@/server/session';
import { showDate } from '@/lib/dates';
import { money } from '@/lib/money';

export default async function Person({ params }: { params: Promise<{ id: string }> }) {
  const c = await screen('settings.manage'), id = await idOf(params);
  const p = await found(one(c, "select u.name, u.email, m.role, m.department_id, m.approval_limit, m.active, d.name as department, s.name as supplier, u.password_hash like 'scrypt$%' as own, exists (select 1 from memberships x where x.user_id = u.id and x.org_id <> $1) as elsewhere from memberships m join users u on u.id = m.user_id left join departments d on d.id = m.department_id left join suppliers s on s.id = m.supplier_id where m.org_id = $1 and m.user_id = $2", [c.org.id, id]));
  const [departments, events, work] = await Promise.all([departmentList(c), eventsFor(c, [id]), c.db.q("select id, title, due_on, entity_type, entity_id from tasks where org_id = $1 and assignee_id = $2 and status = 'open' order by due_on nulls last, title, id limit 20", [c.org.id, id])]);
  const all = rolePicks(c), r = all.find((x) => x.id === p.role), mine = id === c.userId, may = !mine && mayChange(c.role, p.role);
  const roles = all.filter((x) => (p.role === 'supplier' ? x.id === 'supplier' : x.id !== 'supplier') && (x.id === p.role || mayHandOut(c.role, x.id)));
  // Their own address is where a link goes, so nobody but them learns the password. Without email it has to be handed over, and whoever does that could use it first.
  const how = c.org.settings.demo ? <Note>People in the demonstration sign in with one click and have no password.</Note>
    : linksFrom() && !keepsMail(c.org) ? <Form act={link} label="They can't sign in?"><input type="hidden" name="id" value={id} /><p>{`A link goes to ${p.email}, and only they can use it to choose a new password.`}</p><div className="buttons"><Send kind="plain">Email them a link</Send></div></Form>
    : p.elsewhere ? <Note>{`${p.name} also uses NewBooks for another organisation, so only they can change their password.`}</Note>
    : !mayHandOut(c.role, p.role) ? <Note>Only a finance director can give a new password to somebody who prepares or approves payments or pay.</Note>
    : <Open label="Give them a new password"><Form act={password}><input type="hidden" name="id" value={id} /><Secret label="New password" hint="Check it is really them who asked. They will be signed out everywhere, and choose their own when they next sign in." fresh suggest /><div className="buttons"><Send>Set this password</Send></div></Form></Open>;
  return <Page title={p.name} back={{ href: '/settings/people', label: 'People' }} lead={p.active ? `${ROLES[p.role as Role]}${p.supplier ? ` login for ${p.supplier}` : p.department ? `, ${p.department}` : ''}. ${r?.what ?? ''}` : 'No longer has access. Everything they did is still on record.'}>
    <div className="main-side sect"><div>
      <Sect title="Access">{may ? <PersonForm roles={roles} departments={departments} suppliers={[]} start={{ id, role: p.role, department: p.department_id, limit: p.approval_limit ? (p.approval_limit / 100).toFixed(2) : '', active: p.active }} /> : <Note>{mine ? 'You can\'t change your own access. Ask someone else who manages settings.' : 'Only a finance director can change the access of somebody who approves payments or pay.'}</Note>}</Sect>
      {!mine && p.active && <Sect title="They can't sign in?">{how}</Sect>}
      <Sect title="Waiting for them"><Table caption="Open work" rows={work} cols={[{ key: 'title', label: 'What', wide: true }, { key: 'due_on', label: 'Due', cell: (t) => showDate(t.due_on) }]} empty="Nothing is waiting for them by name." /></Sect>
    </div><div>
      <Sect title="Details"><Facts items={[['Email', p.email], ['Role', ROLES[p.role as Role]], ['Department', p.department], ['Supplier', p.supplier], ['Approves up to', r?.limit && p.active ? (p.approval_limit ? money(p.approval_limit, { round: true }) : 'Nothing') : null]]} /></Sect>
      <Sect title="Changes to their access">{events.length ? <History events={events} /> : <p className="empty">None recorded.</p>}</Sect>
    </div></div>
  </Page>;
}
