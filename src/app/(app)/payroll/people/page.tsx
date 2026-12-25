import Link from 'next/link';
import { More, limitOf, linkTo } from '@/components/list';
import { payText } from '@/components/pay';
import { Table } from '@/components/table';
import { Go, Page, Tabs, Tell } from '@/components/ui';
import { allowed } from '@/server/context';
import { people } from '@/server/domain/employees';
import { employer, schedules } from '@/server/domain/pay-records';
import { Query, query, screen } from '@/server/session';
import { showDate } from '@/lib/dates';
import { listed, upper } from '@/lib/words';

const PATH = '/payroll/people', PENSION = { in: 'In it', out: 'Left it', assess: 'Checked each pay day', none: 'Not assessed' } as const;
export default async function People({ searchParams }: { searchParams: Query }) {
  const c = await screen('payroll.view', 'payroll'), q = await query(searchParams), n = limitOf(q), [here, left, e, days] = await Promise.all([people(c), people(c, true), employer(c), schedules(c)]), find = (q.q ?? '').trim().toLowerCase(), run = allowed(c, 'payroll.run'), ready = !!e && days.some((d) => d.active);
  const match = (p: (typeof here)[number]) => !find || [p.name, p.number, p.job, p.department, p.schedule].some((x) => x?.toLowerCase().includes(find)), wait = here.filter((p) => p.missing.length);
  const lists = { here, missing: wait, left }, view = (q.view === 'left' || (q.view === 'missing' && wait.length) ? q.view : 'here') as keyof typeof lists, rows = lists[view].filter(match);
  return <Page title={q.q ? `People matching "${q.q}"` : 'People on the payroll'} lead={!here.length && !left.length ? 'Nobody is on the payroll yet.' : `${here.length} ${here.length === 1 ? 'person works' : 'people work'} here${wait.length ? `, and ${wait.length === 1 ? 'one has' : `${wait.length} have`} something missing` : ''}.`} actions={run && ready && <><Go href={`${PATH}/new`}>Add somebody</Go><Go plain href={`${PATH}/import`}>Bring people in from a file</Go></>}>
    {!ready && run && <p className="more"><Link href="/payroll/settings">{e ? 'Say when people are paid before adding anybody' : 'Set up payroll before adding anybody'}</Link></p>}
    {(here.length > 0 || left.length > 0) && <>
      <form className="filters" action={PATH}><label className="field search"><span>Find by name, number, job or department</span><input type="search" name="q" defaultValue={q.q} /></label><button className="btn" type="submit">Find</button></form>
      <Tabs label="Views" on={view} items={[{ key: 'here', label: 'Working here', count: here.filter(match).length, href: linkTo(PATH, { q: q.q }) }, ...(wait.length ? [{ key: 'missing', label: 'Something missing', count: wait.filter(match).length, href: linkTo(PATH, { view: 'missing', q: q.q }) }] : []), { key: 'left', label: 'Left', count: left.filter(match).length, href: linkTo(PATH, { view: 'left', q: q.q }) }]} />
      <Table caption="People" rows={rows.slice(0, n)} href={(p) => `${PATH}/${p.id}`} empty={view === 'left' ? 'Nobody has left yet.' : 'Nobody here matches that.'}
        cols={[{ key: 'name', label: 'Name', cell: (p) => <>{p.name}<span className="sub">{[p.number, p.job].filter(Boolean).join(', ')}</span></> }, { key: 'schedule', label: 'Paid', cell: (p) => <>{p.schedule}{p.department && <span className="sub">{p.department}</span>}</> }, { key: 'amount', label: 'Pay', cell: (p) => (p.basis ? payText({ basis: p.basis, amount: p.amount! }) : <Tell tone="bad">Not entered</Tell>) }, { key: 'tax_code', label: 'Tax code' }, { key: 'pension', label: 'Pension', cell: (p) => PENSION[p.pension] },
          view === 'left' ? { key: 'left_on', label: 'Last day', kind: 'date' } : { key: 'missing', label: view === 'missing' ? 'Missing' : 'Started', cell: (p) => (view === 'missing' ? <Tell tone="hold">{upper(listed(p.missing))}</Tell> : <>{showDate(p.started_on)}{p.left_on && <span className="sub">{p.once ? 'To be paid once' : `Leaves on ${showDate(p.left_on)}`}</span>}{p.missing.length > 0 && <div><Tell tone="hold">{`No ${listed(p.missing, 'or')}`}</Tell></div>}</>) }]} />
      <More rows={rows} n={n} q={q} path={PATH} />
    </>}
  </Page>;
}
