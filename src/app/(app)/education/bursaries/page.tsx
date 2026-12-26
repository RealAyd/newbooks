import { Table } from '@/components/table';
import { Go, Page, Status, Tabs } from '@/components/ui';
import { limitOf, More } from '@/components/list';
import { allowed } from '@/server/context';
import { Query, query, screen } from '@/server/session';
import { money } from '@/lib/money';
import { oneOf } from '@/lib/pick';

const PATH = '/education/bursaries', VIEWS: Record<string, [string, string]> = { waiting: ['Waiting for approval', "status = 'assessed'"], approved: ['Approved', "status = 'approved'"], declined: ['Not awarded', "status in ('rejected','withdrawn')"], all: ['All', 'true'] };
export default async function Bursaries({ searchParams }: { searchParams: Query }) {
  const c = await screen('education.view', 'education'), q = await query(searchParams), n = limitOf(q), find = q.q ? `%${q.q.replace(/[%_\\]/g, '\\$&')}%` : '%';
  const [counts] = await c.db.q<Record<string, number>>(`select ${Object.entries(VIEWS).map(([k, [, w]]) => `count(*) filter (where ${w}) as ${k}`).join(', ')}, coalesce(sum(award) filter (where status = 'approved'),0) as given from bursary_awards where org_id = $1`, [c.org.id]), view = oneOf(VIEWS, q.view) ?? (counts.waiting ? 'waiting' : 'all');
  const rows = await c.db.q(`select b.*, f.name as fund, u.name as assessor from bursary_awards b join funds f on f.id = b.fund_id join users u on u.id = b.assessed_by where b.org_id = $1 and ${VIEWS[view][1].replace('status', 'b.status')} and (b.student_ref ilike $2 or b.number ilike $2) order by b.date desc, b.number desc limit ${n + 1}`, [c.org.id, find]);
  return <Page title="Bursaries" lead={counts.all ? `${money(counts.given)} has been awarded. Students are recorded by reference, never by name.` : 'Each award starts from a student\'s actual costs and keeps the evidence behind it. Students are recorded by reference, never by name.'} actions={allowed(c, 'education.edit') && <Go href={`${PATH}/new`}>Assess a student</Go>}>
    <form className="filters" action={PATH}><label className="field search"><span>Find a student reference or award</span><input type="search" name="q" defaultValue={q.q} /></label><input type="hidden" name="view" value={view} /><button className="btn" type="submit">Find</button></form>
    <Tabs label="Awards" on={view} items={Object.entries(VIEWS).map(([k, [label]]) => ({ key: k, href: `${PATH}?view=${k}`, label, count: counts[k] }))} />
    <Table caption="Bursary awards" rows={rows.slice(0, n)} href={(r) => `${PATH}/${r.id}`} cols={[{ key: 'number', label: 'Award' }, { key: 'student_ref', label: 'Student' }, { key: 'category', label: 'Kind', cell: (r) => (r.category === 'vulnerable' ? 'Defined vulnerable group' : 'Discretionary') }, { key: 'academic_year', label: 'Year' }, { key: 'status', label: 'Where it is', cell: (r) => <Status of="bursary" is={r.status} /> }, { key: 'assessed_need', label: 'Assessed need', kind: 'money' }, { key: 'award', label: 'Award', kind: 'money' }]} empty={view === 'waiting' ? 'No award is waiting for approval.' : 'No awards here yet.'} />
    <More rows={rows} n={n} q={{ ...q, view }} path={PATH} />
  </Page>;
}
