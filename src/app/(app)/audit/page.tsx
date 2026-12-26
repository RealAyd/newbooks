import { limitOf, More } from '@/components/list';
import { Table } from '@/components/table';
import { Go, Page, Status, Tabs } from '@/components/ui';
import { allowed } from '@/server/context';
import { Query, query, screen } from '@/server/session';
import { oneOf } from '@/lib/pick';

const PATH = '/audit', VIEWS: Record<string, [string, string]> = { open: ['Waiting for an answer', "r.status = 'open'"], answered: ['Answered', "r.status = 'answered'"], closed: ['Closed', "r.status = 'closed'"], all: ['All', 'true'] };
export default async function Requests({ searchParams }: { searchParams: Query }) {
  const c = await screen('audit.view', 'audit'), q = await query(searchParams), n = limitOf(q), asks = allowed(c, 'audit.request');
  const [counts] = await c.db.q<Record<string, number>>(`select ${Object.entries(VIEWS).map(([k, [, w]]) => `count(*) filter (where ${w}) as ${k}`).join(', ')} from audit_requests r where r.org_id = $1`, [c.org.id]), first = asks ? ['answered', 'open'] : ['open', 'answered'], view = oneOf(VIEWS, q.view) ?? first.find((k) => counts[k]) ?? 'all';
  const rows = await c.db.q(`select r.*, u.name as who, a.name as answerer from audit_requests r left join users u on u.id = r.requested_by left join users a on a.id = r.answered_by where r.org_id = $1 and ${VIEWS[view][1]} order by r.date desc, r.number desc limit ${n + 1}`, [c.org.id]);
  return <Page title="Audit requests" lead={asks ? 'Give a reference and the documents, approvals and ledger entries are gathered as you send the request.' : counts.open ? `${counts.open === 1 ? 'One request is' : `${counts.open} requests are`} waiting for an answer. When a request names a record, its evidence has already been gathered.` : 'Nothing is waiting for an answer.'} actions={asks && <Go href="/audit/new">Ask for something</Go>}>
    <Tabs label="Requests" on={view} items={Object.entries(VIEWS).map(([k, [label]]) => ({ key: k, href: `${PATH}?view=${k}`, label, count: counts[k] }))} />
    <Table caption="Audit requests" rows={rows.slice(0, n)} href={(r) => `${PATH}/${r.id}`} cols={[{ key: 'title', label: 'What was asked for', wide: true }, { key: 'number', label: 'Request' }, { key: 'who', label: 'Asked by' }, { key: 'date', label: 'Asked', kind: 'date' }, { key: 'status', label: 'Where it is', cell: (r) => <Status of="audit" is={r.status} /> }, { key: 'answerer', label: 'Answered by' }]} empty={view === 'all' ? 'The auditors haven\'t asked for anything yet.' : 'No requests here.'} />
    <More rows={rows} n={n} q={{ ...q, view }} path={PATH} />
  </Page>;
}
