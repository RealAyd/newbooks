import Link from 'next/link';
import { ceased, elsewhere, look, nobody, sendDue, settle, whatArrived } from './do';
import { Asking } from '@/components/asking';
import { Field, Form, Open, Send } from '@/components/form';
import { Lacks, Outcome, SignIn } from '@/components/hmrc';
import { More, limitOf } from '@/components/list';
import { Table } from '@/components/table';
import { when } from '@/components/trail';
import { Empty, Go, Mark, Note, Page, Sect, Tell } from '@/components/ui';
import { isTest, practises } from '@/server/connect/services';
import { allowed } from '@/server/context';
import type { Online } from '@/server/domain/online';
import { type Report, type ToTell, payeFilings, saysWhy, toTell, totalsOf } from '@/server/domain/paye-filing';
import type { MonthSaid } from '@/server/domain/paye-told';
import { LATE, type Lack, type Late } from '@/server/payroll/rti';
import { Query, query, screen } from '@/server/session';
import { type Day, addMonths, showDate } from '@/lib/dates';
import { money } from '@/lib/money';
import { listed, upper } from '@/lib/words';

const PATH = '/payroll/hmrc', count = (n: number, one: string, more = `${one}s`): string => `${n} ${n === 1 ? one : more}`;
interface Due { key: string; title: string; why: string[]; people: number | null; tax: number | null; by: Day | null; lacks: Lack[]; cannot: string | null; last?: Online; report: Report | null }

/** Why there is a report, when it isn't simply for a pay day, and anything else it says. */
function whyOf(r: Report): string[] {
  const j = r.job, names = listed(r.people.filter((p) => j.leavers.includes(p.id)).map((p) => `${p.firstNames} ${p.lastName}`));
  return [j.way === -1 ? `${j.run.number} was cancelled after HMRC had been told about it.` : j.back.length ? `${listed(j.back.map((b) => b.number))} was cancelled after HMRC had been told about it. This changes the figures for ${count(r.people.length, 'person', 'people')}.` : '', names ? `It says that ${names} ${j.leavers.length === 1 ? 'has' : 'have'} left${j.way === 0 ? ', because no pay day is coming that would' : ''}.` : '', r.final ? 'It says the tax year is finished.' : '', ...r.notes].filter(Boolean);
}
/** What a report for an ordinary pay run says. Two runs can share a pay day, so it names the run. */
const plain = (r: Report): string => `What ${r.job.run.kind === 'extra' ? 'was paid outside the usual days' : 'everybody was paid'} in ${r.job.run.number}, and what was taken from it.`;
const dueOf = (t: ToTell): Due[] => [
  ...t.reports.map((r): Due => { const s = totalsOf(r); return { key: r.key, title: r.title, why: whyOf(r), people: s.people, tax: s.tax + s.employee + s.employer, by: r.job.way === 1 && !r.job.back.length ? r.job.run.pay_day : null, lacks: r.lacks, cannot: r.cannot, last: t.failed.get(r.job.run.id), report: r }; }),
  ...t.months.map((m): Due => ({ key: m.job.id, title: m.title, why: [saysWhy(m.job)], people: null, tax: null, by: m.job.due, lacks: m.lacks, cannot: m.cannot, last: t.failed.get(m.job.id), report: null })),
];
/** Anything whose answer never came. It is settled by asking HMRC, or by somebody who has looked. */
function Lost({ list, run, practice }: { list: Online[]; run: boolean; practice: boolean }) {
  const ask = list.some((f) => !f.follow.correlation);
  return <Sect title="HMRC never answered" lead={`It isn't known whether HMRC has ${list.length === 1 ? 'this' : 'these'}, so nothing about the same pay goes again until it is.`}>
    <ul className="checks close">{list.map((f) => <li key={f.id}><Mark tone="hold" /><span><b>{upper(f.title)}</b><small>{`Sent on ${when(f.sent_at)}${f.by ? ` by ${f.by}` : ''}. ${f.problem ?? ''}`}</small></span><Link href={`${PATH}/${f.id}`}>Look at it</Link></li>)}</ul>
    {run && ask && <Form act={whatArrived} label="Find out whether it arrived">{!practice && <SignIn />}<div className="buttons"><Send>Ask HMRC what it has</Send></div></Form>}
    {run && <Open label="I have found out from HMRC"><p className="sub">It shows in your HMRC online account under PAYE for employers, or HMRC&apos;s Online Services Helpdesk can tell you.</p>{list.map((f) => <Form key={f.id} act={settle} className="plain-form" label={`Say whether HMRC has the ${f.title}`}><input type="hidden" name="id" value={f.id} /><p>{upper(f.title)}</p><div className="buttons"><Send kind="plain" name="had" value="yes">HMRC has it</Send><Send kind="plain" name="had" value="no">HMRC doesn&apos;t have it</Send></div></Form>)}</Open>}
  </Sect>;
}
/** What was sent, in a few words. */
const about = (f: Online): string => (f.kind === 'fps' ? `${count(f.said.people ?? 0, 'person', 'people')}, ${money((f.said.tax ?? 0) + (f.said.employee ?? 0) + (f.said.employer ?? 0))} of tax and National Insurance` : f.said.inactive ? `Nobody will be paid from ${showDate(f.said.inactive.from)} to ${showDate(f.said.inactive.to)}.` : f.said.final?.ceased ? `You stopped employing people on ${showDate(f.said.final.ceased)}.` : saysWhy(f.said as MonthSaid));

export default async function Hmrc({ searchParams }: { searchParams: Query }) {
  const c = await screen('payroll.view', 'payroll'), q = await query(searchParams), n = limitOf(q), run = allowed(c, 'payroll.run'), practice = practises(c.org), t = await toTell(c);
  if (!t) return <Page title="Reports to HMRC" lead="HMRC has to be told about every pay day. Once payroll is set up, NewBooks works out what to say from each pay run." actions={run && <Go href="/payroll/settings">Set up payroll</Go>}><Empty>There is nothing to report yet.</Empty></Page>;
  const sent = await payeFilings(c, null, n + 1), due = dueOf(t), ready = due.filter((d) => !d.lacks.length && !d.cannot), stuck = due.filter((d) => d.lacks.length), late = ready.filter((d) => d.report?.job.way === 1 && !d.report.job.back.length && d.by! < c.today), place = practice ? 'the practice copy of HMRC' : isTest('hmrc_online') ? 'HMRC\'s test service' : 'HMRC', stop = !!sent.find((f) => f.status !== 'refused')?.said.final?.ceased;
  const lead = due.length ? `HMRC has to have ${count(due.length, 'more report')} from you.${stuck.length ? ` ${stuck.length === due.length ? (due.length === 1 ? 'It needs' : 'All of them need') : count(stuck.length, 'needs', 'need')} something put right first.` : ''}` : t.lost.length ? 'HMRC still has to say whether it has something you sent.' : t.waiting.length ? 'Everything has been sent, and HMRC hasn\'t answered yet.' : sent.length ? 'HMRC has everything it needs so far.' : 'There is nothing to tell HMRC yet.';
  return <Page title="Reports to HMRC" lead={lead}>
    {practice && <Note>{`${c.org.settings.trial ? 'This is a trial copy' : 'This is a demonstration'}, so reports go to a practice copy of HMRC that is part of NewBooks. Nothing leaves it.`}</Note>}
    {t.closed && <Note tone="hold"><p>{`Reports can't go to HMRC from here yet. ${t.closed}`}</p><p>Until then, send them from other payroll software and record here that HMRC has them. HMRC&apos;s own <a href="https://www.gov.uk/basic-paye-tools">Basic PAYE Tools</a> is free for a business with fewer than 10 employees.</p></Note>}
    {t.lost.length > 0 && <Lost list={t.lost} run={run && !t.closed} practice={practice} />}
    {due.length > 0 && <Sect title={t.closed ? 'What HMRC has to be told' : 'To send'} lead="Open one to see exactly what it says about each person."><Table caption="Reports that HMRC still needs" rows={due} keyOf={(d) => d.key} href={(d) => `${PATH}/next/${d.key}`} cols={[
      { key: 'title', label: 'Report', cell: (d) => <>{upper(d.title)}</> }, { key: 'why', label: 'What it says', wide: true, cell: (d) => (d.why.length || d.cannot || d.last ? <>{d.why.join(' ')}{d.cannot && <span className="sub">{d.cannot}</span>}{d.last && <span className="sub">{`The last try didn't work. ${d.last.problem}`}</span>}</> : plain(d.report!)) },
      { key: 'people', label: 'People', kind: 'count' }, { key: 'tax', label: 'Tax and National Insurance', kind: 'money' }, { key: 'by', label: 'HMRC wants it by', cell: (d) => (d.by ? <>{showDate(d.by)}{d.by < c.today && <Tell tone="bad">Late</Tell>}</> : 'As soon as you can') }]} /></Sect>}
    {stuck.length > 0 && <Sect title="Put these right first" lead={ready.length ? 'The other reports can go without them.' : undefined}><Lacks list={stuck.flatMap((d) => d.lacks)} /></Sect>}
    {ready.length > 0 && run && !t.closed && <Sect title={`Send ${ready.length === 1 ? 'it' : count(ready.length, 'report')} to ${place}`}><Form act={sendDue} label="Send the reports to HMRC">
      {late.map((d) => <Field key={d.key} label={`Why the ${d.title} is late`} hint="HMRC can ask later, and can charge a penalty, if there is no reason"><select name={`late_${d.key}`} defaultValue=""><option value="">None of these reasons</option>{(['G', 'F', 'D', 'A', 'B', 'C'] as Late[]).map((k) => <option key={k} value={k}>{LATE[k]}</option>)}</select></Field>)}
      {!practice && <SignIn />}<div className="buttons"><Send>{ready.length === 1 ? 'Send it' : `Send ${count(ready.length, 'report')}`}</Send></div></Form></Sect>}
    {ready.length > 0 && !run && <p>A management accountant, finance manager or finance director can send {ready.length === 1 ? 'it' : 'them'}.</p>}
    {t.waiting.length > 0 && <Sect title="Waiting for HMRC"><ul className="checks close">{t.waiting.map((f) => <li key={f.id}><Mark tone="wait" /><span><b>{upper(f.title)}</b><small>{`Sent on ${when(f.sent_at)}${f.by ? ` by ${f.by}` : ''}.`}</small></span><Link href={`${PATH}/${f.id}`}>Look at it</Link></li>)}</ul><Asking act={look} /></Sect>}
    {(t.waits.length > 0 || t.wait) && <Sect title="Not yet"><ul className="prose">{t.waits.map((w, i) => <li key={i}>{w.text}</li>)}{t.wait && <li>{t.wait}</li>}</ul></Sect>}
    {run && due.length > 0 && <div className="below"><Open label="HMRC already has some of these"><Form act={elsewhere}><p className="sub">If other payroll software has sent any of them, tick those. They are then recorded as sent, and NewBooks carries on from there.</p><fieldset className="ticks"><legend className="unseen">Reports that HMRC has</legend>{due.map((d) => <label key={d.key} className="tick"><input type="checkbox" name="key" value={d.key} /><span>{upper(d.title)}</span></label>)}</fieldset><div className="buttons"><Send>HMRC has these</Send></div></Form></Open></div>}
    <Sect title="Sent"><Table caption="Reports sent to HMRC" rows={sent.slice(0, n)} href={(f) => `${PATH}/${f.id}`} empty="Nothing has been sent yet." cols={[
      { key: 'title', label: 'Report', cell: (f) => <>{upper(f.title)}{f.test && <span className="sub">To HMRC&apos;s test service</span>}</> }, { key: 'about', label: 'What it said', wide: true, cell: about }, { key: 'sent_at', label: 'Sent', cell: (f) => <>{f.elsewhere ? showDate(f.sent_at.slice(0, 10)) : when(f.sent_at)}{f.by && <span className="sub">{f.by}</span>}</> }, { key: 'status', label: 'HMRC', cell: (f) => <Outcome f={f} /> }]} /><More rows={sent} n={n} q={q} path={PATH} /></Sect>
    {run && !t.closed && !stop && <Sect title="When nobody is being paid" lead="HMRC works out what you owe by itself if it doesn't hear from you, so it wants to know when there is nobody to report.">
      <div className="buttons"><Open label="Nobody will be paid for a while"><Form act={nobody}><p className="sub">{'This says that nobody will be paid in whole tax months to come. You don\'t need it for a single month: NewBooks tells HMRC about that after the month ends.'}</p><Field label="For how many months, from the next tax month"><select name="months" defaultValue="1">{Array.from({ length: 12 }, (_, i) => <option key={i} value={i + 1}>{count(i + 1, 'month')}</option>)}</select></Field>{!practice && <SignIn />}<div className="buttons"><Send>Tell HMRC</Send></div></Form></Open>
        <Open label="You have stopped employing people"><Form act={ceased} sure="Tell HMRC that you no longer employ anybody? It then closes your PAYE scheme."><p className="sub">HMRC closes your PAYE scheme after this. Send the reports that say everybody has left first.</p><Field label="The day you stopped"><input type="date" name="on" defaultValue={c.today} min={addMonths(c.today, -12)} max={c.today} required /></Field>{!practice && <SignIn />}<div className="buttons"><Send>Tell HMRC</Send></div></Form></Open></div></Sect>}
  </Page>;
}
