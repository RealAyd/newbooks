import Link from 'next/link';
import { accrue, close, depreciate, reopen } from './do';
import { Field, Filters, Form, Open, Send } from '@/components/form';
import { Table } from '@/components/table';
import { Go, Mark, Note, Page, Sect, Status } from '@/components/ui';
import { allowed } from '@/server/context';
import { depreciationDue } from '@/server/domain/assets';
import { Check, closeChecks, closeChecksFor, suggestAccruals } from '@/server/domain/close';
import { Period } from '@/server/domain/ledger';
import { Query, isId, query, screen } from '@/server/session';
import { showDate } from '@/lib/dates';
import { money, sum } from '@/lib/money';
import { full } from '@/lib/words';

type Row = Period & { closed_by_name: string | null; closed_on: string | null; used: number };
const TONE = { done: 'good', todo: 'hold', note: 'wait' } as const, SAYS = { done: 'Done', todo: 'Not done yet', note: 'Worth checking' };
export default async function MonthEnd({ searchParams }: { searchParams: Query }) {
  const c = await screen('ledger.view'), q = await query(searchParams);
  const months = await c.db.q<Row>("select p.*, u.name as closed_by_name, p.closed_at::date::text as closed_on, (select count(*) from journals j where j.period_id = p.id and j.status = 'posted') as used from periods p left join users u on u.id = p.closed_by where p.org_id = $1 and p.start_date <= $2 order by p.start_date desc", [c.org.id, c.today]), had = months.filter((m) => m.used);
  const next = isId(q.period) ? null : await closeChecksFor(c), p = (isId(q.period) ? had.find((m) => m.id === q.period) : null) ?? (next && had.find((m) => m.id === next.period.id)) ?? had.find((m) => m.end_date < c.today) ?? had[0];
  if (!p) return <Page title="Month end" lead="Once something has been posted, each month appears here with the checks it needs before it can be closed."><></></Page>;
  const open = p.status === 'open', over = p.end_date < c.today;
  const [checks, accruals, due] = await Promise.all([next?.period.id === p.id ? next.checks : closeChecks(c, p), open ? suggestAccruals(c, p) : [], open && over ? depreciationDue(c, p) : []]);
  const left = checks.filter((k) => k.state === 'todo'), look = checks.filter((k) => k.state === 'note'), done = checks.filter((k) => k.state === 'done'), can = allowed(c, 'period.close'), lastClosed = months.find((m) => m.status === 'closed' && m.used);
  const list = (ks: Check[]) => <ul className="checks close">{ks.map((k) => <li key={k.key}><Mark tone={TONE[k.state]} /><span><b>{k.title}</b><small>{k.detail}</small><span className="unseen">{SAYS[k.state]}</span></span>{k.action ? <a href={`#${k.action}`}>{k.action === 'depreciation' ? 'Post it' : 'Look at them'}</a> : k.href && k.href !== '/close' ? <Link href={k.href}>Open<span className="unseen">{` ${k.title}`}</span></Link> : null}</li>)}</ul>;
  return <Page title="Month end" lead={!open ? `${p.name} was closed${p.closed_by_name ? ` by ${p.closed_by_name}` : ''} on ${showDate(p.closed_on)}. Nothing more can be posted to it.` : !over ? `${p.name} hasn't finished yet. These are the checks it will need.` : left.length ? `${p.name} has ${left.length} thing${left.length === 1 ? '' : 's'} left before it can be closed. NewBooks has done the other ${done.length} checks.` : `${p.name} is ready to close.`}
    actions={allowed(c, 'reports.view') && over && <Go plain href={`/pack/${p.id}`}>Management accounts</Go>}>
    <Filters action="/close"><label className="field"><span>Month</span><select name="period" defaultValue={p.id} key={p.id}>{had.map((m) => <option key={m.id} value={m.id}>{`${m.name}${m.status === 'closed' ? ', closed' : ''}`}</option>)}</select></label><noscript><button className="btn" type="submit">Show</button></noscript></Filters>
    {left.length > 0 && <Sect title={open ? 'Still to do' : 'Changed since it was closed'}>{list(left)}</Sect>}
    {look.length > 0 && <Sect title="Worth checking" lead="These don't stop you closing the month.">{list(look)}</Sect>}
    {due.length > 0 && <Sect title="Depreciation" id="depreciation"><Table caption="Depreciation to post" rows={due} keyOf={(d) => d.asset.id} href={(d) => `/assets/${d.asset.id}`} cols={[{ key: 'name', label: 'Asset', cell: (d) => d.asset.name }, { key: 'number', label: 'Number', cell: (d) => d.asset.number }, { key: 'amount', label: 'This month', kind: 'money' }]} total={{ name: 'Total', amount: money(sum(due, (d) => d.amount), { symbol: false }) }} />{allowed(c, 'assets.edit') && <Form act={depreciate} className="buttons"><input type="hidden" name="id" value={p.id} /><Send>{`Post ${money(sum(due, (d) => d.amount))}`}</Send></Form>}</Sect>}
    {accruals.length > 0 && over && <Sect title="Costs that may be missing" id="accruals" lead={`Accruing a cost puts it in ${p.name}, and takes it out again on the first day of the next month so the real bill doesn't count twice.`}>
      <Form act={accrue} className="form wide-form"><input type="hidden" name="id" value={p.id} />
        <ul className="accruals">{accruals.map((a, i) => <li key={a.key}><input type="hidden" name={`key:${i}`} value={a.key} /><label className="tick"><input type="checkbox" name="use" value={i} defaultChecked /><span>{a.description}<small>{`${full(a.why)} ${a.account}.`}</small></span></label><label className="field"><span className="unseen">{`Amount for ${a.description}`}</span><input className="n" name={`amount:${i}`} inputMode="decimal" defaultValue={money(a.amount, { symbol: false })} /></label></li>)}</ul>
        {allowed(c, 'journal.draft') && <div className="buttons"><Send>Accrue the ticked costs</Send></div>}
      </Form></Sect>}
    {open && over && (can ? <Sect title={`Close ${p.name}`}>{left.length ? <p>{`This becomes possible once the ${left.length === 1 ? 'item' : `${left.length} items`} above ${left.length === 1 ? 'is' : 'are'} done.`}</p> : <Form act={close} sure={`Close ${p.name}? Nothing more can be posted to it.`}><input type="hidden" name="id" value={p.id} /><div className="buttons"><Send>{`Close ${p.name}`}</Send></div></Form>}</Sect> : !left.length && <Note><p>A finance manager can close it now.</p></Note>)}
    {done.length > 0 && <Sect title={open ? 'Already done' : 'Checked'}>{list(done)}</Sect>}
    <Sect title="Every month"><Table caption="Months" rows={had} href={(m) => `/close?period=${m.id}`} cols={[{ key: 'name', label: 'Month' }, { key: 'status', label: 'Status', cell: (m) => <Status of="period" is={m.status}>{m.status === 'open' && m.end_date >= c.today ? 'In progress' : undefined}</Status> }, { key: 'closed_on', label: 'Closed on', kind: 'date' }, { key: 'closed_by_name', label: 'Closed by' }, { key: 'used', label: 'Entries', kind: 'count' }]} /></Sect>
    {can && lastClosed && <Sect title="Reopen a month"><p className="more">{`Only the latest closed month, ${lastClosed.name}, can be reopened. The reason is kept in the audit trail.`}</p><Open label={`Reopen ${lastClosed.name}`} kind="stop"><Form act={reopen}><input type="hidden" name="id" value={lastClosed.id} /><Field label="Why it needs to be reopened"><input name="reason" required maxLength={300} /></Field><div className="buttons"><Send kind="stop">{`Reopen ${lastClosed.name}`}</Send></div></Form></Open></Sect>}
  </Page>;
}
