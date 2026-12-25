import { department } from '../do';
import { Field, Form, Open, Send } from '@/components/form';
import { SettingsTabs } from '@/components/settings-tabs';
import { Table } from '@/components/table';
import type { Pick } from '@/components/lines';
import { Page, Sect, Tell } from '@/components/ui';
import { people } from '@/server/choices';
import { whose } from '@/server/core';
import { type Department, departments } from '@/server/org';
import { Query, query, screen } from '@/server/session';

function DepartmentForm({ d, holders, else: other }: { d?: Department; holders: Pick[]; else: string }) {
  return <Form act={department}>{d && <input type="hidden" name="id" value={d.id} />}
    <div className="row"><Field label="Name"><input name="name" required maxLength={80} defaultValue={d?.name} /></Field><Field label="Code" hint="A few letters, used on reports."><input name="code" required maxLength={10} defaultValue={d?.code} /></Field></div>
    <Field label="Budget holder" hint={`They approve what the department asks for. Without one, ${other} does.`}><select name="manager" defaultValue={d?.manager_user_id ?? ''}><option value="">None</option>{holders.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}</select></Field>
    <div className="buttons"><Send>{d ? 'Save the department' : 'Add the department'}</Send></div></Form>;
}
export default async function Departments({ searchParams }: { searchParams: Query }) {
  const c = await screen('settings.manage'), q = await query(searchParams), [all, holders, other] = await Promise.all([departments(c), people(c, ['budget_holder', 'finance_manager', 'finance_director', 'ceo']), whose(c, 'finance_manager', 'req.approve')]), one = all.find((d) => d.id === q.of);
  if (one) return <Page title={one.name} back={{ href: '/settings/departments', label: 'Departments' }}><DepartmentForm d={one} holders={holders} else={other} /></Page>;
  return <Page title="Departments" lead="Each department has a budget, and one person who approves what is spent from it.">
    <SettingsTabs on="departments" />
    <Table caption="Departments" rows={all} href={(d) => `/settings/departments?of=${d.id}`} cols={[{ key: 'name', label: 'Department' }, { key: 'code', label: 'Code' }, { key: 'manager', label: 'Budget holder', cell: (d) => d.manager ?? <Tell tone="hold">None, so finance approves</Tell> }]} />
    <Sect title="Add a department"><Open label="Add a department"><DepartmentForm holders={holders} else={other} /></Open></Sect>
  </Page>;
}
