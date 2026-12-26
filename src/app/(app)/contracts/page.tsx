import Link from 'next/link';
import { Table } from '@/components/table';
import { Amount, Go, Page, Sect, Status, Tabs, Tell } from '@/components/ui';
import { allowed } from '@/server/context';
import { contracts, noticeBy, unusedCost, worthReviewing } from '@/server/domain/contracts';
import { Query, query, screen } from '@/server/session';
import { daysBetween, showDate } from '@/lib/dates';
import { money, sum } from '@/lib/money';

const sentence = (parts: string[]) => { const s = parts.join('. '); return `${s[0].toUpperCase()}${s.slice(1)}.`.replace(/\. ([a-z])/g, (_, l) => `. ${l.toUpperCase()}`); };
export default async function Contracts({ searchParams }: { searchParams: Query }) {
  const c = await screen('contracts.view', 'contracts'), q = await query(searchParams), [all, look] = await Promise.all([contracts(c), worthReviewing(c)]);
  const live = all.filter((k) => k.end_date >= c.today), ended = all.filter((k) => k.end_date < c.today), view = q.view === 'ended' ? 'ended' : 'live', rows = view === 'ended' ? ended : live, saving = sum(look, (l) => l.saving);
  return <Page title="Contracts" lead={live.length ? `${live.length} contract${live.length === 1 ? ' costs' : 's cost'} ${money(sum(live, (k) => k.annual_value), { round: true })} a year.${saving ? ` ${money(saving, { round: true })} of that looks avoidable.` : ''} NewBooks raises each one 60 days before the last day for notice.` : 'Keep contracts here and NewBooks will tell you before they renew.'} actions={allowed(c, 'contracts.edit') && <Go href="/contracts/new">Add a contract</Go>}>
    {look.length > 0 && <Sect title="Worth another look"><ul className="work">{look.map((l) => <li key={l.contract.id}><Link href={`/contracts/${l.contract.id}`}>{l.contract.title}</Link><span className={l.days < 14 ? 'due late' : 'due'}>{l.days < 0 ? 'Notice date passed' : `Decide by ${showDate(l.notice)}`}</span><p>{`${l.contract.supplier}: ${sentence(l.reasons)}`}{l.saving > 0 && <> <b>{`${money(l.saving)} a year could be saved.`}</b></>}</p></li>)}</ul></Sect>}
    <Sect title={look.length ? 'All contracts' : undefined}>
      {ended.length > 0 && <Tabs label="Views" on={view} items={[{ key: 'live', label: 'Running', href: '/contracts', count: live.length }, { key: 'ended', label: 'Ended', href: '/contracts?view=ended', count: ended.length }]} />}
      <Table caption="Contracts" rows={rows} href={(k) => `/contracts/${k.id}`} empty={view === 'ended' ? 'No contract has ended.' : 'No contracts have been added yet.'} total={rows.length ? { title: 'Total', value: money(sum(rows, (k) => k.annual_value), { symbol: false }) } : undefined}
        cols={[{ key: 'title', label: 'Contract' }, { key: 'supplier', label: 'Supplier' }, { key: 'owner', label: 'Looked after by', cell: (k) => k.owner ?? 'Finance manager' }, { key: 'end_date', label: 'Ends', kind: 'date' }, { key: 'notice', label: 'Notice by', kind: 'date', cell: (k) => { const n = noticeBy(k); return view === 'live' && daysBetween(c.today, n) <= 60 && k.decision === 'undecided' ? <b className="hold">{showDate(n)}</b> : showDate(n); } }, { key: 'licences', label: 'Licences', cell: (k) => (k.licences_bought ? (unusedCost(k) ? <Tell tone="hold">{`${k.licences_used} of ${k.licences_bought} used`}</Tell> : k.licences_used === null ? `${k.licences_bought} paid for` : <Tell tone="good">All in use</Tell>) : '') }, { key: 'value', label: 'A year', kind: 'money', cell: (k) => <Amount pounds={k.annual_value} own={k.fx_annual_value} currency={k.currency} /> }, { key: 'decision', label: 'Decision', cell: (k) => <Status of="contract" is={k.decision} /> }]} />
    </Sect>
  </Page>;
}
