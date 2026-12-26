import Link from 'next/link';
import { limitOf, linkTo, More } from '@/components/list';
import { Table } from '@/components/table';
import { Go, Page, Status, Tabs } from '@/components/ui';
import { allowed, byOnePerson } from '@/server/context';
import { sourceName } from '@/server/domain/ledger';
import { Query, query, screen } from '@/server/session';
import { oneOf } from '@/lib/pick';

const PATH = '/ledger/journals';
const VIEWS: Record<string, [string, string]> = { waiting: ['Waiting for approval', "j.status in ('draft','pending')"], people: ['Entered by people', "j.source = 'manual'"], auto: ['Posted by NewBooks', "j.source <> 'manual'"], all: ['All', 'true'] };
export default async function Journals({ searchParams }: { searchParams: Query }) {
  const c = await screen('ledger.view'), q = await query(searchParams), n = limitOf(q), find = q.q ? `%${q.q.replace(/[%_\\]/g, '\\$&')}%` : '%';
  const [t] = await c.db.q(`select ${Object.entries(VIEWS).map(([k, [, w]]) => `count(*) filter (where ${w}) as "${k}"`).join(', ')} from journals j where j.org_id = $1 and (j.number ilike $2 or j.description ilike $2)`, [c.org.id, find]);
  const view = oneOf(VIEWS, q.view) ?? (t.waiting ? 'waiting' : 'people');
  const rows = await c.db.q(`select j.id, j.number, j.date, j.description, j.source, j.status, j.created_by, u.name as prepared, w.name as posted, (select sum(debit) from journal_lines l where l.journal_id = j.id) as amount from journals j left join users u on u.id = j.created_by left join users w on w.id = j.posted_by
    where j.org_id = $1 and (j.number ilike $2 or j.description ilike $2) and ${VIEWS[view][1]} order by j.date desc, j.number desc limit ${n + 1}`, [c.org.id, find]);
  return <Page title="Journals" lead={`NewBooks posts the routine entries itself, each from the document behind it. The ones people enter ${byOnePerson(c.org) ? 'have to be approved first' : 'need a second person to approve them'}.`} actions={allowed(c, 'journal.draft') && <Go href="/ledger/journals/new">Enter a journal</Go>}>
    <form className="filters" action={PATH}><label className="field search"><span>Find by number or description</span><input type="search" name="q" defaultValue={q.q} /></label>{q.view && <input type="hidden" name="view" value={view} />}<button className="btn" type="submit">Find</button></form>
    <Tabs label="Views" on={view} items={Object.entries(VIEWS).map(([key, [label]]) => ({ key, label, count: t[key], href: linkTo(PATH, { q: q.q, view: key }) }))} />
    <Table caption="Journals" rows={rows.slice(0, n)} href={(j) => `/ledger/journals/${j.id}`} empty={q.q ? 'No journal matches that.' : view === 'waiting' ? 'Nothing is waiting for approval.' : 'No journals yet.'}
      cols={[{ key: 'number', label: 'Journal' }, { key: 'date', label: 'Date', kind: 'date' }, { key: 'description', label: 'What it is for', wide: true }, { key: 'source', label: 'From', cell: (j) => sourceName(j.source) }, { key: 'who', label: 'Prepared by', cell: (j) => (j.source === 'manual' ? <>{j.prepared}{j.status === 'posted' && j.posted && <span className="sub">{`Approved by ${j.posted}`}</span>}</> : 'NewBooks') }, { key: 'amount', label: 'Amount', kind: 'money' }, { key: 'status', label: 'Status', cell: (j) => <Status of="journal" is={j.status} /> }]} />
    <More rows={rows} n={n} q={{ ...q, view }} path={PATH} />
    {allowed(c, 'reports.view') && <p className="more"><Link href="/reports/manual-journals">Every journal entered by a person this year</Link></p>}
  </Page>;
}
