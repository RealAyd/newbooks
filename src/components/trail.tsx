import Link from 'next/link';
import type { Evidence, Slip, Trail } from '@/server/domain/trail';
import { Mark, Part } from './ui';
import { showDate } from '@/lib/dates';
import { money } from '@/lib/money';

const PART: Record<Slip['stage'], Part> = { requisition: 'request', order: 'order', receipt: 'receipt', invoice: 'invoice', credit: 'credit', payment: 'payment', bank: 'bank', sale: 'sale', journal: 'journal' };

/** The parts of one transaction, in order. A part that hasn't arrived is an empty outline, so a gap can be seen at once. */
export function Slips({ slips, on }: { slips: Slip[]; on?: string }) {
  return <ol className="slips" aria-label="How far this has got">{slips.map((s, i) => {
    const here = !!on && s.entity?.id === on, inside = <>
      <span className="slip-top"><b>{s.title}</b>{s.number && <span className="serial">{s.number}</span>}</span>
      {s.lines.length > 0 && <span className="slip-body">{s.lines.slice(0, 3).map((l, j) => <span key={j}>{l}</span>)}{s.lines.length > 3 && <span>{`and ${s.lines.length - 3} more`}</span>}</span>}
      {s.who && <span className="slip-who">{s.who}</span>}
      <span className="slip-foot"><span>{showDate(s.date)}</span>{s.amount !== null && <b>{money(s.amount)}</b>}</span>
      {s.own && <span className="slip-own">{s.own}</span>}
    </>;
    return <li key={i} className={`slip part-${PART[s.stage]} is-${s.state}${s.number || s.state === 'done' ? '' : ' blank'}${here ? ' here' : ''}`}>{s.href && !here ? <Link href={s.href}>{inside}</Link> : <div aria-current={here ? 'step' : undefined}>{inside}</div>}</li>;
  })}</ol>;
}
export function Checks({ evidence }: { evidence: Evidence[] }) {
  return <ul className="checks">{evidence.map((e, i) => <li key={i}><Mark tone={e.ok ? 'good' : 'hold'} /><span><b>{e.what}</b>{e.detail && <small>{e.detail}</small>}<span className="unseen">{e.ok ? ' Done.' : ' Not yet.'}</span></span></li>)}</ul>;
}
const time = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London' });
export const when = (at: string | Date): string => time.format(new Date(at));
/** What happened, newest last, with NewBooks's own work told apart from people's. */
export function History({ events, limit = 40 }: { events: Trail['events']; limit?: number }) {
  const list = (es: Trail['events']) => <ol className="history">{es.map((e) => <li key={e.id} className={e.actor === 'system' ? 'auto' : undefined}><time dateTime={new Date(e.at).toISOString()}>{when(e.at)}</time><span><b>{e.actor_name}</b> {e.summary}</span></li>)}</ol>, early = events.slice(0, -limit);
  return <>{early.length > 0 && <details className="earlier"><summary>{`${early.length} earlier entr${early.length === 1 ? 'y' : 'ies'}`}</summary>{list(early)}</details>}{list(events.slice(-limit))}</>;
}
