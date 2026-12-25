import { WorkList, mine, type Task } from '@/components/work';
import { Page, Sect, Tabs } from '@/components/ui';
import { allowed } from '@/server/context';
import { mayDo } from '@/server/core';
import { Query, query, screen } from '@/server/session';
import { addDays } from '@/lib/dates';

export default async function Work({ searchParams }: { searchParams: Query }) {
  const c = await screen(), q = await query(searchParams), finance = allowed(c, 'ledger.view'), all = finance && q.show === 'everyone', own = await mine(c);
  // Hearing that something was turned down is between the two people involved. Nobody is waiting for it.
  const [{ n }] = finance ? await c.db.q<{ n: number }>(`select count(*) as n from tasks t where t.org_id = $1 and t.status = 'open' and t.kind <> 'turned_down' and ${mayDo(c)}`, [c.org.id]) : [{ n: 0 }];
  const tasks = all ? await c.db.q<Task>(`select t.*, u.name as assignee from tasks t left join users u on u.id = t.assignee_id where t.org_id = $1 and t.status = 'open' and t.kind <> 'turned_down' and ${mayDo(c)} order by t.due_on nulls last, (t.priority = 'high') desc, t.created_on, t.title, t.id limit 400`, [c.org.id]) : own;
  const late = tasks.filter((t) => (t.due_on && t.due_on < c.today) || t.kind.startsWith('escalated_')), soon = tasks.filter((t) => !late.includes(t) && t.due_on && t.due_on <= addDays(c.today, 7)), rest = tasks.filter((t) => !late.includes(t) && !soon.includes(t));
  return <Page narrow title={all ? 'Everyone\'s work' : 'My work'} lead={all ? 'Everything NewBooks is waiting for, and who has it.' : 'NewBooks brings you only what needs a person. Each item disappears when it is done.'}>
    {finance && <Tabs label="Whose work" on={all ? 'all' : 'mine'} items={[{ key: 'mine', label: 'Mine', href: '/work', count: own.length }, { key: 'all', label: 'Everyone\'s', href: '/work?show=everyone', count: n }]} />}
    {!tasks.length && <p className="empty">Nothing is waiting for you.</p>}
    {([['Late', late], ['This week', soon], ['Later', rest]] as const).map(([title, some]) => some.length > 0 && <Sect key={title} title={title}><WorkList tasks={some} now={c.today} who={all} /></Sect>)}
  </Page>;
}
