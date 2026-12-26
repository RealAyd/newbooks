import Link from 'next/link';
import { linkTo, limitOf, More } from '@/components/list';
import { Table } from '@/components/table';
import { Go, Note, Page, Tabs } from '@/components/ui';
import { allowed } from '@/server/context';
import { Query, query, screen } from '@/server/session';
import { addDays, showDate } from '@/lib/dates';
import { acc, money } from '@/lib/money';
import { oneOf } from '@/lib/pick';

const PATH = '/assets';
const VIEWS: Record<string, [string, string]> = { use: ['In use', 'a.disposed_on is null'], unseen: ['Not seen for a year', 'a.disposed_on is null and (a.last_verified is null or a.last_verified < $3)'], gone: ['Disposed of', 'a.disposed_on is not null'] };
export default async function Assets({ searchParams }: { searchParams: Query }) {
  const c = await screen('assets.view', 'assets'), q = await query(searchParams), n = limitOf(q), find = q.q ? `%${q.q.replace(/[%_\\]/g, '\\$&')}%` : '%', year = addDays(c.today, -365), view = oneOf(VIEWS, q.view) ?? 'use';
  const from = "from assets a left join departments d on d.id = a.department_id join accounts x on x.id = a.cost_account_id where a.org_id = $1 and (a.name ilike $2 or a.number ilike $2 or coalesce(a.serial, '') ilike $2 or coalesce(a.location, '') ilike $2)";
  const [[t], [m], rows, waiting] = await Promise.all([
    c.db.q(`select ${Object.entries(VIEWS).map(([k, [, w]]) => `count(*) filter (where ${w}) as ${k}`).join(', ')} ${from}`, [c.org.id, find, year]),
    c.db.q('select count(*) as n, coalesce(sum(cost), 0) as cost, coalesce(sum(cost - accumulated), 0) as net from assets where org_id = $1 and disposed_on is null', [c.org.id]),
    // $3 is only used by one view, so it is named here to keep the same values for all of them.
    c.db.q(`select a.*, d.name as department, x.name as kind, a.cost - a.accumulated as net ${from} and ${VIEWS[view][1]} and $3::date is not null order by a.number limit ${n + 1}`, [c.org.id, find, year]),
    c.db.q("select t.entity_id, t.title, t.detail from tasks t where t.org_id = $1 and t.kind = 'register_asset' and t.status = 'open' order by t.created_on, t.title, t.entity_id", [c.org.id]),
  ]);
  const edit = allowed(c, 'assets.edit');
  return <Page title="Assets" lead={m.n ? `${m.n} thing${m.n === 1 ? '' : 's'} bought for ${money(m.cost, { round: true })} ${m.n === 1 ? 'is' : 'are'} worth ${money(m.net, { round: true })} after depreciation.` : 'Equipment and other things you keep for years go here, and NewBooks works out their depreciation.'} actions={edit && <Go href="/assets/new">Add an asset</Go>}>
    {waiting.length > 0 && <Note tone="hold">{waiting.map((w) => <p key={w.entity_id}>{`${w.title}. ${w.detail ?? ''} `}{edit && <Link href={`/assets/new?invoice=${w.entity_id}`}>Add it now</Link>}</p>)}</Note>}
    <form className="filters sect" action={PATH}><label className="field search"><span>Find by name, number, serial or place</span><input type="search" name="q" defaultValue={q.q} /></label>{view !== 'use' && <input type="hidden" name="view" value={view} />}<button className="btn" type="submit">Find</button></form>
    <Tabs label="Views" on={view} items={Object.entries(VIEWS).map(([key, [label]]) => ({ key, label, count: t[key], href: linkTo(PATH, { q: q.q, view: key === 'use' ? null : key }) }))} />
    <Table caption="Assets" rows={rows.slice(0, n)} href={(a) => `/assets/${a.id}`} empty={q.q ? 'Nothing matches that.' : view === 'unseen' ? 'Everything has been seen in the last year.' : view === 'gone' ? 'Nothing has been disposed of.' : 'Nothing has been added yet.'}
      cols={[{ key: 'name', label: 'Asset' }, { key: 'number', label: 'Number' }, { key: 'location', label: 'Where it is', cell: (a) => [...new Set([a.location, a.department].filter(Boolean))].join(', ') || 'Not recorded' }, { key: 'acquired', label: 'Bought', kind: 'date' }, ...(view === 'gone' ? [{ key: 'disposed_on', label: 'Disposed of', kind: 'date' as const }] : [{ key: 'last_verified', label: 'Last seen', kind: 'date' as const, cell: (a: any) => (a.last_verified && a.last_verified >= year ? showDate(a.last_verified) : <span className="hold">{a.last_verified ? showDate(a.last_verified) : 'Never'}</span>) }]), { key: 'cost', label: 'Cost', kind: 'money' }, { key: 'accumulated', label: 'Depreciation', kind: 'money' }, { key: 'net', label: 'Value now', kind: 'money', cell: (a) => (a.disposed_on ? '–' : acc(a.net)) }]} />
    <More rows={rows} n={n} q={{ ...q, view }} path={PATH} />
    {allowed(c, 'reports.view') && <p className="more"><Link href="/reports/asset-movements">Additions, disposals and depreciation for the year</Link></p>}
  </Page>;
}
