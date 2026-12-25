import Link from 'next/link';
import { Field, Secret } from './form';
import { Table } from './table';
import { Facts, Go, Mark, Sect, Tell, type Tone } from './ui';
import { type Online, isLost, wasRefused } from '@/server/domain/online';
import type { RunTold } from '@/server/domain/paye-filing';
import type { Lack } from '@/server/payroll/rti';
import type { PersonTold, ReportTold } from '@/server/payroll/rti-read';
import { money, sum } from '@/lib/money';
import { listed, upper } from '@/lib/words';

/** What became of something that was sent. */
export function Outcome({ f }: { f: Online }) {
  const [tone, text]: [Tone, string] = f.elsewhere ? ['quiet', 'Sent from other software'] : f.status === 'accepted' ? ['good', 'Accepted'] : wasRefused(f) ? ['bad', 'Refused'] : f.status === 'refused' ? ['quiet', 'Never reached HMRC'] : isLost(f) ? ['hold', 'No answer came back'] : ['wait', 'Waiting for HMRC'];
  return <Tell tone={tone}>{text}</Tell>;
}
/** What HMRC has been told of a pay run, in its own page. */
export function ToldOf({ told, send }: { told: RunTold; send: boolean }) {
  return <Sect title="Reporting it to HMRC"><p>{told.says}</p>
    {told.sent.length > 0 && <ul className="checks close">{told.sent.map((f) => <li key={f.id}><span><Link href={`/payroll/hmrc/${f.id}`}>{upper(f.title)}</Link></span><Outcome f={f} /></li>)}</ul>}
    {!told.ok && <div className="buttons"><Go plain href="/payroll/hmrc">{send ? 'See what to send' : 'Reports to HMRC'}</Go></div>}</Sect>;
}
/** Where each thing that is missing gets put right. */
const PLACE: Record<Lack['where'], (who: string | null) => string> = { settings: () => '/payroll/settings', details: (w) => `/payroll/people/${w}?view=details`, pay: (w) => `/payroll/people/${w}?view=pay`, away: (w) => `/payroll/people/${w}?view=away` };
export function Lacks({ list }: { list: Lack[] }) {
  // The same thing can be missing from several reports, and is only put right once.
  const each = [...new Map(list.map((l) => [`${l.who} ${l.text}`, l])).values()];
  return <ul className="checks close">{each.map((l) => <li key={`${l.who} ${l.text}`}><Mark tone="hold" /><span>{l.text}</span><Link href={PLACE[l.where](l.who)}>Put it right</Link></li>)}</ul>;
}
/** HMRC's own sign-in, which is used once and never kept. */
export function SignIn() {
  return <><div className="row"><Field label="HMRC user ID" hint="The one for your employer's HMRC online account"><input name="hmrc_user" required maxLength={40} autoComplete="off" spellCheck={false} autoCapitalize="none" /></Field><Secret label="HMRC password" name="hmrc_password" apart /></div>
    <p className="sub">NewBooks passes these to HMRC and doesn&apos;t keep them, so it asks each time.</p></>;
}
/** What a report says about the whole business, for beside other details of it. */
export const aboutAll = (told: ReportTold): [string, string][] => (told.people.length ? told.facts.map((f) => [f.label, f.text]) : []);
/** Everything a report says about people, or about the business when nobody is in it, from the message itself. */
export function Says({ told, to }: { told: ReportTold; /** The payslip behind somebody's figures. */ to: (place: number) => string | null }) {
  // What is true of everybody is said once, not on every row.
  const ps = told.people, all = (k: 'taxable' | 'tax' | 'employee' | 'employer') => money(sum(ps, (p) => p[k])), shared = ps.length > 1 ? ps[0].notes.filter((n) => ps.every((p) => p.notes.includes(n))) : [];
  return <>
    {shared.length > 0 && <p className="sub">{`For everybody here: ${listed(shared).replace(/^[A-Z]/, (x) => x.toLowerCase())}.`}</p>}
    {ps.length > 0 && <Table caption="People in the report" rows={ps} keyOf={(p) => String(p.place)} href={(p) => to(p.place)} total={ps.length > 1 ? { name: 'In all', taxable: all('taxable'), tax: all('tax'), employee: all('employee'), employer: all('employer') } : undefined} cols={[
      { key: 'name', label: 'Name', cell: (p: PersonTold) => { const own = p.notes.filter((n) => !shared.includes(n)); return <>{p.name}{own.length > 0 && <span className="sub">{`${own.join('. ')}.`}</span>}</>; } }, { key: 'taxable', label: 'Taxable pay', kind: 'money' }, { key: 'tax', label: 'Tax', kind: 'money' }, { key: 'employee', label: 'National Insurance from them', kind: 'money' }, { key: 'employer', label: 'National Insurance from you', kind: 'money' },
      { key: 'taxableYear', label: 'Taxable pay since 6 April', kind: 'money' }, { key: 'taxYear', label: 'Tax since 6 April', kind: 'money' }]} />}
    {!ps.length && <Facts items={told.facts.map((f) => [f.label, f.text])} />}
    {ps.length > 0 && <div className="told"><h3>Everything it says about each person</h3>{ps.map((p) => <details key={p.place}><summary>{p.name}</summary>{p.groups.map((g) => <section key={g.title}><h4>{g.title}</h4><Facts items={g.facts.map((f) => [f.label, f.text])} /></section>)}</details>)}</div>}
  </>;
}
