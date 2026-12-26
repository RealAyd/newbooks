import Link from 'next/link';
import { again, takeBack } from '../do';
import { Form, Open, Over, Send } from '@/components/form';
import { PersonForm } from '@/components/person-form';
import { SettingsTabs } from '@/components/settings-tabs';
import { Table } from '@/components/table';
import { Page, Sect, Tell } from '@/components/ui';
import { ROLES, Role, byOnePerson, can } from '@/server/context';
import { departmentList, rolePicks, supplierList } from '@/server/choices';
import { keepsMail, linksFrom } from '@/server/core';
import { type Invited, invited } from '@/server/invites';
import { mayHandOut, members } from '@/server/org';
import { screen } from '@/server/session';
import { showDate } from '@/lib/dates';
import { acc } from '@/lib/money';
import { listed } from '@/lib/words';

export default async function People() {
  const c = await screen('settings.manage'), all = await members(c), on = all.filter((m) => m.active), roles = rolePicks(c), [departments, suppliers, waiting] = await Promise.all([departmentList(c), supplierList(c), invited(c)]);
  const mail = !!linksFrom() && !keepsMail(c.org), second = waiting.filter((i) => !i.over && can(i.role, 'pay.approve')).map((i) => i.name);
  const limit = (m: { role: Role; approval_limit: number }) => (roles.some((r) => r.id === m.role && r.limit) ? (m.approval_limit ? acc(m.approval_limit) : 'Nothing') : null);
  // Somebody on their own is told how to go on. Whoever has been invited can't approve anything until they have joined.
  const alone = on.length > 1 ? '' : byOnePerson(c.org) ? ' You can approve what you prepare until someone else is able to.' : second.length ? ` ${listed(second, 'or')} can approve what you prepare once they have joined.` : ' You need a second person before anything can be approved, because whoever prepares it can\'t. If you run everything by yourself, say so under Limits in Settings.';
  return <Page title="People" lead={`${on.length === 1 ? 'One person has' : `${on.length} people have`} access to ${c.org.name}.${alone}`}>
    <SettingsTabs on="people" />
    <Table caption="People" rows={[...on, ...all.filter((m) => !m.active)]} keyOf={(m) => m.user_id} href={(m) => `/settings/people/${m.user_id}`} cols={[
      { key: 'name', label: 'Name' }, { key: 'email', label: 'Email' }, { key: 'role', label: 'Role', cell: (m) => (m.active ? ROLES[m.role] : <Tell tone="quiet">No longer has access</Tell>) },
      { key: 'department', label: 'Department or supplier', cell: (m) => m.department ?? suppliers.find((s) => s.id === m.supplier_id)?.label ?? '' },
      { key: 'approval_limit', label: 'Approves up to', kind: 'money', cell: (m) => (m.active ? limit(m) : null) }]} />
    {waiting.length > 0 && <Sect title="Invited, and not joined yet" lead={mail ? undefined : 'NewBooks can\'t email these for you, so each person needs their link from you.'}><Table caption="Invited, and not joined yet" rows={waiting} keyOf={(i) => i.id} cols={[
      { key: 'name', label: 'Name' }, { key: 'email', label: 'Email' }, { key: 'role', label: 'Role', cell: (i) => ROLES[i.role] }, ...(waiting.some((i) => i.place) ? [{ key: 'place', label: 'Department or supplier' }] : []), ...(waiting.some(limit) ? [{ key: 'approval_limit', label: 'Would approve up to', kind: 'money' as const, cell: limit }] : []),
      { key: 'ends', label: 'Link works until', cell: (i) => (i.over ? <Tell tone="hold">{`Ran out on ${showDate(i.ends)}`}</Tell> : showDate(i.ends)) },
      { key: 'do', label: '', cell: (i) => <Waiting i={i} mail={mail} /> }]} /></Sect>}
    <Sect title="Invite someone"><Open label="Invite a person"><PersonForm mail={mail} roles={roles.filter((r) => mayHandOut(c.role, r.id))} departments={departments} suppliers={suppliers} /></Open>{c.role !== 'finance_director' && <p className="more">Only a finance director can choose who prepares and who approves payments and pay, so ask one to invite them.</p>}</Sect>
    <Sect title="What each role can do"><dl className="roles">{roles.map((r) => <div key={r.id}><dt>{ROLES[r.id as Role]}</dt><dd>{r.what}</dd></div>)}</dl><p className="more">For a list to keep or give to an auditor, open <Link href="/reports/access">Who can do what</Link>.</p></Sect>
  </Page>;
}
const Waiting = ({ i, mail }: { i: Invited; mail: boolean }) => <div className="row-do">
  <Over label={mail ? 'Send again' : 'New link'} title={`Invite ${i.name} again`} lead="They get a new link, and the one before stops working."><Form act={again}><input type="hidden" name="id" value={i.id} /><div className="buttons"><Send>{mail ? `Send it to ${i.email}` : 'Make a new link'}</Send></div></Form></Over>
  <Form act={takeBack} className="plain-form" sure={`Withdraw the invitation to ${i.name}? Their link stops working.`}><input type="hidden" name="id" value={i.id} /><Send kind="link">Withdraw</Send></Form>
</div>;
