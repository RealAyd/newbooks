import Link from 'next/link';
import { notFound } from 'next/navigation';
import { look, settle, whatArrived } from '../do';
import { Asking } from '@/components/asking';
import { Form, Send } from '@/components/form';
import { Outcome, Says, SignIn, aboutAll } from '@/components/hmrc';
import { History, when } from '@/components/trail';
import { Facts, Get, Note, Page, Sect } from '@/components/ui';
import { missing } from '@/server/connect/services';
import { allowed } from '@/server/context';
import { isLost, online, wasRefused } from '@/server/domain/online';
import { placesOf, saysWhy } from '@/server/domain/paye-filing';
import type { MonthSaid } from '@/server/domain/paye-told';
import { eventsFor } from '@/server/domain/trail';
import { LATE, type Late } from '@/server/payroll/rti';
import { readReport } from '@/server/payroll/rti-read';
import { found, idOf, screen } from '@/server/session';
import { type Day, showDate } from '@/lib/dates';
import { money } from '@/lib/money';
import { upper } from '@/lib/words';

/** One report that went to HMRC: what it said, and what HMRC answered. */
export default async function Sent({ params }: { params: Promise<{ id: string }> }) {
  const c = await screen('payroll.view', 'payroll'), id = await idOf(params), f = await found(online(c, id));
  if (f.kind === 'ct') notFound();
  const places = await placesOf(c, id), runs = await c.db.q<{ id: string; number: string; pay_day: Day; way: number }>('select p.id, p.number, p.pay_day, r.way from filing_runs r join pay_runs p on p.id = r.run_id where r.org_id = $1 and r.filing_id = $2 order by r.way desc, p.number', [c.org.id, id]), events = await eventsFor(c, [id]);
  const told = f.body ? readReport(f.body) : null, slip = new Map(places.map((p) => [p.place, p.slip_id])), lost = isLost(f), refused = wasRefused(f), run = allowed(c, 'payroll.run'), to = f.practice ? 'the practice copy of HMRC' : f.test ? 'HMRC\'s test service' : 'HMRC', waiting = !lost && (f.status === 'waiting' || f.status === 'sending');
  return <Page title={upper(f.title)} back={{ href: '/payroll/hmrc', label: 'Reports to HMRC' }} lead={f.elsewhere ? 'This went from other software, so there is no copy of it here. These are the figures NewBooks has for it.' : `Sent to ${to} on ${when(f.sent_at)}${f.by ? ` by ${f.by}` : ''}.`} actions={told && <Get href={`/api/payroll/hmrc/${id}`}>Download it</Get>}>
    <div className="main-side">
      <div>
        <Sect title="HMRC's answer"><Outcome f={f} />
          {f.status === 'accepted' && !f.elsewhere && (f.answer.byHand ? <p className="sub">Somebody found this out from HMRC and recorded it here.</p> : (f.answer.said ?? []).map((x, i) => <p key={i} className="sub">{x}</p>))}
          {refused && <><Note tone="bad">{f.problem}</Note><ul className="prose">{f.answer.faults!.map((x, i) => <li key={i}>{x.who && <b>{`${x.who}: `}</b>}{x.text}{x.number !== null && ` (HMRC's number ${x.number})`}</li>)}</ul>{run && <p>When it has been put right, <Link href="/payroll/hmrc">send it again</Link>.</p>}</>}
          {f.status === 'refused' && !refused && <p className="sub">{f.problem}</p>}
          {waiting && <Asking act={look} />}
          {lost && <><p>{f.problem ?? 'HMRC\'s answer never came back.'}</p>{run && !f.follow.correlation && !missing('hmrc_online', c.org) && <Form act={whatArrived} label="Find out whether it arrived">{!f.practice && <SignIn />}<div className="buttons"><Send>Ask HMRC what it has</Send></div></Form>}
            {run && <Form act={settle} className="plain-form below" label="Say what HMRC told you"><input type="hidden" name="id" value={id} /><p className="sub">If you have found out from HMRC yourself, say so here.</p><div className="buttons"><Send kind="plain" name="had" value="yes">HMRC has it</Send><Send kind="plain" name="had" value="no">HMRC doesn&apos;t have it</Send></div></Form>}</>}
        </Sect>
      </div>
      <Sect title="Details"><Facts items={[!!runs.length && [runs.length > 1 ? 'Pay runs' : 'Pay run', <>{runs.map((r, i) => <span key={r.id}>{i > 0 && ', '}<Link href={`/payroll/runs/${r.id}`}>{r.number}</Link>{r.way < 0 && ' (taken back)'}</span>)}</>], !!f.answered_at && !f.elsewhere && ['Answered', when(f.answered_at)], !!f.receipt && ['HMRC\'s number for it', <span key="n" className="long">{f.receipt}</span>], !!f.reference && ['Its mark (IRmark)', <span key="m" className="long">{f.reference}</span>], !!f.said.late && ['Why it was late', LATE[f.said.late as Late]], ...(told ? aboutAll(told) : [])]} />
        {f.status === 'accepted' && !!f.reference && !f.answer.byHand && <p className="sub">HMRC&apos;s receipt has the same mark, so what it took is exactly what is shown here.</p>}
        {told && <p className="sub"><a href={`/api/payroll/hmrc/${id}?as=xml`}>The message as it went</a> is an XML file, as HMRC asks for it.</p>}</Sect>
    </div>
    {told ? <Sect title="What it said"><Says told={told} to={(place) => { const s = slip.get(place); return s ? `/payroll/slips/${s}` : null; }} /></Sect>
      : <Sect title="What NewBooks has for it">{f.kind === 'fps' ? <Facts items={[['People', String(f.said.people ?? 0)], ['Taxable pay', money(f.said.taxable ?? 0)], ['Tax', money(f.said.tax ?? 0)], ['National Insurance from them', money(f.said.employee ?? 0)], ['National Insurance from you', money(f.said.employer ?? 0)]]} /> : <p>{f.said.inactive ? `Nobody will be paid from ${showDate(f.said.inactive.from)} to ${showDate(f.said.inactive.to)}.` : saysWhy(f.said as MonthSaid)}</p>}</Sect>}
    <Sect title="History"><History events={events} /></Sect>
  </Page>;
}
