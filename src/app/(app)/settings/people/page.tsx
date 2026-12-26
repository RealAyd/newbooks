import Link from 'next/link';
import { Open } from '@/components/form';
import { PersonForm } from '@/components/person-form';
import { SettingsTabs } from '@/components/settings-tabs';
import { Table } from '@/components/table';
import { Page, Sect, Tell } from '@/components/ui';
import { ROLES, Role, byOnePerson } from '@/server/context';
import { departmentList, rolePicks, supplierList } from '@/server/choices';
import { members } from '@/server/org';
import { screen } from '@/server/session';
import { acc } from '@/lib/money';

export default async function People() {
  const c = await screen('settings.manage'), all = await members(c), on = all.filter((m) => m.active), roles = rolePicks(c), [departments, suppliers] = await Promise.all([departmentList(c), supplierList(c)]);
  const pays = on.filter((m) => ['finance_manager', 'finance_director', 'ceo'].includes(m.role)).length;
  return <Page title="People" lead={`${on.length === 1 ? 'One person has' : `${on.length} people have`} access to ${c.org.name}.${pays > 1 || on.length > 1 ? '' : byOnePerson(c.org) ? ' You can approve what you prepare until someone else is able to.' : ' You need a second person before anything can be approved, because whoever prepares it can\'t. If you run everything by yourself, say so under Limits in Settings.'}`}>
    <SettingsTabs on="people" />
    <Table caption="People" rows={[...on, ...all.filter((m) => !m.active)]} keyOf={(m) => m.user_id} href={(m) => `/settings/people/${m.user_id}`} cols={[
      { key: 'name', label: 'Name' }, { key: 'email', label: 'Email' }, { key: 'role', label: 'Role', cell: (m) => (m.active ? ROLES[m.role] : <Tell tone="quiet">No longer has access</Tell>) },
      { key: 'department', label: 'Department or supplier', cell: (m) => m.department ?? suppliers.find((s) => s.id === m.supplier_id)?.label ?? '' },
      { key: 'approval_limit', label: 'Approves up to', kind: 'money', cell: (m) => (m.active && roles.some((r) => r.id === m.role && r.limit) ? (m.approval_limit ? acc(m.approval_limit) : 'Nothing') : null) }]} />
    <Sect title="Add someone"><Open label="Add a person"><PersonForm roles={roles.filter((r) => c.role === 'finance_director' || !['finance_director', 'ceo'].includes(r.id))} departments={departments} suppliers={suppliers} /></Open>{c.role !== 'finance_director' && <p className="more">Only a finance director can add another finance director or a chief executive.</p>}</Sect>
    <Sect title="What each role can do"><dl className="roles">{roles.map((r) => <div key={r.id}><dt>{ROLES[r.id as Role]}</dt><dd>{r.what}</dd></div>)}</dl><p className="more">For a list to keep or give to an auditor, open <Link href="/reports/access">Who can do what</Link>.</p></Sect>
  </Page>;
}
