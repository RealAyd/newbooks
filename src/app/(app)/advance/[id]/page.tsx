import Link from 'next/link';
import { change, put, stop } from '../do';
import { Field, Form, Open, Send } from '@/components/form';
import { Table } from '@/components/table';
import { History } from '@/components/trail';
import { Facts, Note, Page, Sect } from '@/components/ui';
import { allowed } from '@/server/context';
import { control } from '@/server/domain/ledger';
import { getAdvance, monthsOf, says, toCheck } from '@/server/domain/advance';
import { eventsFor } from '@/server/domain/trail';
import { found, idOf, screen } from '@/server/session';
import { showDate, showMonth } from '@/lib/dates';
import { money, sum } from '@/lib/money';

export default async function OneAdvance({ params }: { params: Promise<{ id: string }> }) {
  const c = await screen('ledger.view'), id = await idOf(params), d = await found(getAdvance(c, id)), edit = allowed(c, 'journal.draft');
  const [months, events, look, holds] = await Promise.all([monthsOf(c, d), eventsFor(c, [id]), toCheck(c, id), control(c, d.kind === 'cost' ? 'prepayments' : 'deferred')]);
  const held = d.opening + sum(months, (m) => sum(m.posted, (p) => p.amount)), cost = d.kind === 'cost', next = months.find((m) => !m.posted.length && m.month <= d.ends);
  return <Page title={d.description} back={{ href: '/advance', label: 'Paid in advance' }} lead={`${money(d.amount)} shared over ${says(d.starts, d.ends)}. ${held ? `${money(held)} is still waiting.` : d.stopped_on || d.ends <= c.today ? 'Nothing is waiting any more.' : next ? `The part for later months is put aside when ${showMonth(next.month)} ends.` : ''}`}>
    {look && <Note tone="hold"><p>{look.title}. {look.detail}</p>{edit && <Form act={put} className="plain-form"><input type="hidden" name="id" value={id} /><div className="buttons"><Send kind="plain" name="do" value="leave">Leave it as it is</Send></div></Form>}</Note>}
    {d.stopped_on && <Note><p>{`Stopped on ${showDate(d.stopped_on)}: ${d.stopped_why}`}</p>{held !== 0 && <p>{`${money(held)} ${cost ? 'is charged' : 'counts as income'} at the next month end.`}</p>}{edit && <Form act={put} className="plain-form"><input type="hidden" name="id" value={id} /><div className="buttons"><Send kind="plain" name="do" value="resume">Start it again</Send></div></Form>}</Note>}
    <div className="main-side sect">
      <div>
        <Sect title="Month by month"><Table caption="Month by month" rows={months} keyOf={(m) => m.month} total={{ month: 'Total', share: money(sum(months, (m) => m.share), { symbol: false }) }}
          cols={[{ key: 'month', label: 'Month', cell: (m) => showMonth(m.month) }, { key: 'share', label: cost ? 'Cost of the month' : 'Income of the month', kind: 'money' }, { key: 'left', label: 'Left for later', kind: 'money' }, { key: 'posted', label: 'Journal', cell: (m) => (m.posted.length ? m.posted.map((p) => <div key={p.journal_id}><Link href={`/ledger/journals/${p.journal_id}`}>{p.number}</Link>{` ${money(Math.abs(p.amount))} ${p.amount > 0 ? 'put aside' : cost ? 'charged' : 'earned'}`}</div>) : <span className="sub">{m.month > c.today || !d.stopped_on ? 'At month end' : ''}</span>) }]} /></Sect>
        {edit && !d.stopped_on && <Sect title="Changes" lead="Months that have been posted stay as they are. The next month end takes up any difference."><div className="buttons">
          <Open label="Change the dates or the amount"><Form act={change} keep><input type="hidden" name="id" value={id} /><div className="row"><Field label="First day it covers"><input type="date" name="from" required defaultValue={d.starts} /></Field><Field label="Last day it covers"><input type="date" name="to" required defaultValue={d.ends} /></Field><Field label="Amount to share out" hint={d.cost ? `The line on the bill is ${money(d.cost)}.` : undefined}><input name="amount" className="n" inputMode="decimal" required defaultValue={money(d.amount, { symbol: false })} /></Field></div><Field label="Why it is changing"><input name="why" required maxLength={300} /></Field><div className="buttons"><Send>Save the change</Send></div></Form></Open>
          <Open label="Stop sharing it out" kind="stop"><Form act={stop}><input type="hidden" name="id" value={id} /><p>{`For something that was cancelled or used up early. Everything still waiting then ${cost ? 'becomes a cost' : 'counts as income'} in that month.`}</p><div className="row"><Field label="Day it stops"><input type="date" name="on" required defaultValue={c.today} /></Field></div><Field label="Why it is stopping"><input name="why" required maxLength={300} /></Field><div className="buttons"><Send kind="stop">Stop it</Send></div></Form></Open>
        </div></Sect>}
      </div>
      <div>
        <Sect title="Details"><Facts items={[[cost ? 'Supplier' : 'Customer', d.party && (cost ? <Link key="s" href={`/payables/suppliers/${d.supplier_id}`}>{d.party}</Link> : <Link key="c" href={`/receivables/customers/${d.customer_id}`}>{d.party}</Link>)], ['From', d.doc ? <Link key="d" href={d.doc}>{d.ref}</Link> : d.opening ? 'A balance brought in' : 'Added by hand'], ['Account', <Link key="a" href={`/ledger/accounts/${d.account_id}`}>{d.account}</Link>], ['Department', d.department], ['Waits in', <Link key="w" href={`/ledger/accounts/${holds.id}`}>{`${holds.code} ${holds.name}`}</Link>], ['In the ledger from', showDate(d.posted_on)], ['Waiting now', money(held)]]} /></Sect>
        {events.length > 0 && <Sect title="What happened"><History events={events} limit={14} /></Sect>}
      </div>
    </div>
  </Page>;
}
