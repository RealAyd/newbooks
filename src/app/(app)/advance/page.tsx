import Link from 'next/link';
import { linkTo, limitOf, More } from '@/components/list';
import { Table } from '@/components/table';
import { Go, Note, Page, Sect, Tabs } from '@/components/ui';
import { allowed } from '@/server/context';
import { finished, offSchedule, says, schedule, suggestAdvance } from '@/server/domain/advance';
import { monthToClose } from '@/server/domain/close';
import { Query, query, screen } from '@/server/session';
import { showDate } from '@/lib/dates';
import { money, sum } from '@/lib/money';

const PATH = '/advance';
export default async function PaidInAdvance({ searchParams }: { searchParams: Query }) {
  const c = await screen('ledger.view'), q = await query(searchParams), n = limitOf(q), over = q.view === 'over';
  const [all, off, done, month] = await Promise.all([schedule(c, c.today), offSchedule(c, c.today), finished(c, c.today, n + 1), monthToClose(c)]), odd = off.filter((o) => o.difference), found = month ? await suggestAdvance(c, month) : [];
  const parts = [{ kind: 'cost', title: 'Costs', account: off[0], waits: 'Waiting in prepayments' }, { kind: 'income', title: 'Income', account: off[1], waits: 'Waiting in deferred income' }].map((p) => ({ ...p, rows: all.filter((d) => d.kind === p.kind) }));
  const held = parts.map((p) => sum(p.rows, (d) => d.held)), said = [held[0] && `${money(held[0])} of costs`, held[1] && `${money(held[1])} of income`].filter(Boolean).join(' and ');
  return <Page title="Paid in advance" lead={said ? `${said} ${held[0] && held[1] ? 'are' : 'is'} waiting for the months ${held[0] && held[1] ? 'they belong' : 'it belongs'} to.` : 'When a cost or a sale covers several months, the part for later months waits here until each of them comes.'} actions={allowed(c, 'journal.draft') && <Go href="/advance/new">Add one by hand</Go>}>
    {odd.length > 0 && <Note tone="hold">{odd.map((o) => <p key={o.accountId}>{`${o.name} has ${money(o.ledger)} in the ledger, and what is listed here comes to ${money(o.schedule)}. ${o.ledger > o.schedule ? 'Something was posted to it that isn\'t listed.' : 'Something listed here was taken out of it by a journal.'} `}<Link href={`/ledger/accounts/${o.accountId}`}>Open the account</Link></p>)}</Note>}
    {month && found.length > 0 && <Note><p>{`${found.length === 1 ? `${found[0].description} (${found[0].party}) covers` : `${found.length} bills and sales cover`} months after ${month.name}, and ${money(sum(found, (l) => l.later))} belongs to them. `}<Link href="/close#advance">Share {found.length === 1 ? 'it' : 'them'} out</Link></p></Note>}
    <Tabs label="Views" on={over ? 'over' : 'on'} items={[{ key: 'on', label: 'Still running', count: all.length, href: PATH }, { key: 'over', label: 'Finished', href: linkTo(PATH, { view: 'over' }) }]} />
    {over ? <><Table caption="Finished" rows={done.slice(0, n)} href={(d) => `/advance/${d.id}`} empty="Nothing has finished yet."
      cols={[{ key: 'description', label: 'What it was for' }, { key: 'party', label: 'Supplier or customer' }, { key: 'account', label: 'Account' }, { key: 'starts', label: 'Covered', cell: (d) => says(d.starts, d.ends) }, { key: 'stopped_on', label: 'Stopped early', cell: (d) => d.stopped_on && showDate(d.stopped_on) }, { key: 'amount', label: 'Amount', kind: 'money' }]} /><More rows={done} n={n} q={q} path={PATH} /></>
      : !all.length ? <p className="empty">Nothing is waiting. Each month end, NewBooks looks for bills and sales whose own words say they cover later months.</p>
      : parts.filter((p) => p.rows.length).map((p) => <Sect key={p.kind} title={p.title}><Table caption={`${p.title} paid in advance`} rows={p.rows} href={(d) => `/advance/${d.id}`} total={{ description: 'Total', amount: money(sum(p.rows, (d) => d.amount), { symbol: false }), held: money(sum(p.rows, (d) => d.held), { symbol: false }) }}
        cols={[{ key: 'description', label: 'What it is for' }, { key: 'party', label: p.kind === 'cost' ? 'Supplier' : 'Customer' }, { key: 'account', label: 'Account', cell: (d) => <>{d.account}{d.department && <span className="sub">{d.department}</span>}</> }, { key: 'starts', label: 'Covers', cell: (d) => (d.stopped_on ? `Stopped on ${showDate(d.stopped_on)}` : says(d.starts, d.ends)) }, { key: 'amount', label: 'Amount', kind: 'money' }, { key: 'held', label: p.waits, kind: 'money', cell: (d) => (d.held ? money(d.held, { symbol: false }) : <span className="sub">From the next month end</span>) }]} /></Sect>)}
    {allowed(c, 'reports.view') && all.length > 0 && <p className="more"><Link href="/reports/paid-in-advance">What was put aside and used, month by month</Link></p>}
  </Page>;
}
