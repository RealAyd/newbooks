import Link from 'next/link';
import { extra, prepare } from './do';
import { Choose, When } from '@/components/choose';
import { Field, Form, Open, Send } from '@/components/form';
import { More, limitOf } from '@/components/list';
import { Table } from '@/components/table';
import { Go, Mark, Note, Page, Sect, Status } from '@/components/ui';
import { Who } from '@/components/who';
import { type Ctx, allowed } from '@/server/context';
import { type Owed, type Owes, owedOf } from '@/server/domain/pay-owed';
import { type ScheduleRow, employer, schedules } from '@/server/domain/pay-records';
import { type Ahead, type Run, ahead, runName } from '@/server/domain/payroll';
import { people } from '@/server/domain/employees';
import { type Frequency, taxYear, taxYearEnd, taxYearName } from '@/server/payroll/calendar';
import { YEARS } from '@/server/payroll/years';
import { Query, query, screen } from '@/server/session';
import { addMonths, showDate, type Day } from '@/lib/dates';
import { money } from '@/lib/money';
import { listed, upper } from '@/lib/words';

type Row = Pick<Run, 'id' | 'number' | 'kind' | 'starts_on' | 'ends_on' | 'pay_day' | 'bank_day' | 'status'> & { frequency: Frequency; schedule: string; sent: string | null; people: number; gross: number; net: number; left: number; stops: number };
const count = (n: number, one: string, more = `${one}s`): string => `${n} ${n === 1 ? one : more}`;

/** What to do about a pay run that isn't finished. */
function Step({ r }: { r: Row }) {
  const what = runName(r, r), who = count(r.people, 'person', 'people'), title = r.status === 'draft' ? `Check pay for ${what}` : r.status === 'submitted' ? `Approve pay for ${what}` : `Pay ${who} for ${what}`;
  const says = r.status === 'draft' ? `${who}, with ${money(r.net)} to reach them on ${showDate(r.bank_day)}.${r.stops ? ` ${count(r.stops, 'thing')} to put right before it can go for approval.` : ''}` : r.status === 'submitted' ? `${who}, with ${money(r.net)} to reach them on ${showDate(r.bank_day)}.${r.sent ? ` ${r.sent} checked it.` : ''}` : `${money(r.left)} has to reach them on ${showDate(r.bank_day)}.`;
  return <li><Mark tone={r.stops && r.status === 'draft' ? 'hold' : 'wait'} /><span><b>{title}</b><small>{says}</small></span><Link href={`/payroll/runs/${r.id}`}>{r.number}</Link></li>;
}
function Next({ a, now, run, many }: { a: Ahead; now: string; run: boolean; many: boolean }) {
  const p = a.period, far = p.start > addMonths(now, 2), name = `Pay for ${a.name}${many ? `, ${a.schedule.name}` : ''}`;
  if (!a.known) return <li><Mark tone="hold" /><span><b>{name}</b><small>This version of NewBooks doesn&apos;t have HMRC&apos;s rates for that tax year. Install the one that does before {showDate(p.pays)}.</small></span></li>;
  return <li><Mark tone="quiet" /><span><b>{name}</b><small>{a.draft ? `It comes after ${a.draft}, which is still being checked.` : `${count(a.people, 'person', 'people')} to be paid on ${showDate(p.bank)}. ${a.works <= now ? 'NewBooks works it out in tonight\'s round.' : `NewBooks works it out on ${showDate(a.works)}.`}`}</small></span>
    {run && !a.draft && !far && <Form act={prepare} className="plain-form"><input type="hidden" name="schedule" value={a.schedule.id} /><Send kind="plain" small>Work it out now</Send></Form>}</li>;
}
/** What HMRC still has to be told. */
function Tell({ list, now }: { list: { title: string; due: Day }[]; now: Day }) {
  const [t] = list, many = list.length > 1;
  return <li><Mark tone={t.due < now ? 'hold' : 'wait'} /><span><b>{many ? `Send HMRC ${list.length} reports` : t.title}</b><small>{t.due < now ? `${many ? 'The first' : 'It'} was due by ${showDate(t.due)}.` : `HMRC has to have ${many ? 'the first' : 'it'} by ${showDate(t.due)}.`}</small></span><Link href="/payroll/hmrc">{many ? 'See them' : 'See it'}</Link></li>;
}
/** What is still missing before anybody can be paid. */
function SetUp({ done, next }: { done: [string, string, boolean, string, string][]; next: string }) {
  return <Sect title="Setting up payroll" lead={next}><ul className="checks close">{done.map(([title, detail, ok, href, go]) => <li key={title}><Mark tone={ok ? 'good' : 'hold'} /><span><b>{title}</b><small>{detail}</small><span className="unseen">{ok ? ' Done.' : ' Not done yet.'}</span></span><Link href={href}>{go}</Link></li>)}</ul></Sect>;
}
async function ExtraPay({ c, live }: { c: Ctx; live: ScheduleRow[] }) {
  const staff = await c.db.q<{ id: string; name: string; what: string; schedule_id: string }>("select id, first_names || ' ' || last_name as name, concat_ws(', ', number, nullif(job, ''), case when left_on < $2 then 'has left' end) as what, schedule_id from employees where org_id = $1 and started_on <= $2 and (left_on is null or left_on >= $3) and not (once and exists (select 1 from payslips s join pay_runs r on r.id = s.run_id where s.employee_id = employees.id and r.status <> 'cancelled')) order by left_on < $2 nulls first, lower(last_name), lower(first_names), number", [c.org.id, c.today, addMonths(c.today, -15)]);
  // Tax is worked out on the year so far, so pay can't go before a pay day that has already been approved.
  const [{ last }] = await c.db.q<{ last: Day | null }>("select max(pay_day) as last from pay_runs where org_id = $1 and status in ('approved','paid')", [c.org.id]), first = last && last > c.today ? last : c.today;
  const on = live.filter((s) => staff.some((p) => p.schedule_id === s.id)), pick = (s: ScheduleRow) => <Who name="person" label="Who is being paid" list={staff.filter((p) => p.schedule_id === s.id)} />;
  if (!on.length) return null;
  return <Open label="Pay somebody outside the usual days"><Form act={extra}><p className="sub">For a bonus that can&apos;t wait, a mistake to put right, or pay owed to somebody who has left. You say what each person gets, and NewBooks works out the tax.</p>
    <Field label="Day they will be paid"><input type="date" name="day" defaultValue={first} min={addMonths(c.today, -1)} required /></Field>
    {on.length === 1 ? <><input type="hidden" name="schedule" value={on[0].id} />{pick(on[0])}</> : <Choose name="schedule" label="When they are usually paid" none="Choose" list={on.map((s) => ({ id: s.id, label: s.name }))}>{on.map((s) => <When key={s.id} is={s.id}>{pick(s)}</When>)}</Choose>}
    <div className="buttons"><Send>Start this pay run</Send></div></Form></Open>;
}

export default async function Payroll({ searchParams }: { searchParams: Query }) {
  const c = await screen('payroll.view', 'payroll'), q = await query(searchParams), n = limitOf(q), run = allowed(c, 'payroll.run'), e = await employer(c);
  if (!e) return <Page title="Payroll" lead="NewBooks works out everybody's pay, tax, National Insurance and pension from HMRC's rules, makes their payslips, and puts the cost in the ledger." actions={run && <Go href="/payroll/settings">Set up payroll</Go>}>
    {run ? <Sect title="What you need"><ul className="prose"><li>Your employer PAYE reference and Accounts Office reference, from the letter HMRC sent when you registered as an employer.</li><li>For each person: their P45 or starter checklist, National Insurance number, address, date of birth, pay and bank details. A file from your old payroll can bring them all in at once.</li><li>If anybody has been paid somewhere else since 6 April, what they were paid and the tax taken so far.</li></ul></Sect> : <p>It hasn&apos;t been set up here yet. A management accountant, finance manager or finance director can do it.</p>}
  </Page>;
  const [days, staff, next, tell, runs, ...owed] = await Promise.all([
    // Everything HMRC still has to be told is on somebody's list already.
    schedules(c), people(c), ahead(c), c.db.q<{ title: string; due: Day }>("select title, due_on as due from tasks where org_id = $1 and status = 'open' and kind in ('tell_hmrc','tell_hmrc_month') order by due_on, title", [c.org.id]),
    c.db.q<Row>(`select r.id, r.number, r.kind, r.starts_on, r.ends_on, r.pay_day, r.bank_day, r.status, k.frequency, k.name as schedule, u.name as sent, t.*, (select count(*) from jsonb_array_elements(r.flags) f where f->>'level' = 'stop') + (select count(*) from payslips s, jsonb_array_elements(s.flags) f where s.run_id = r.id and f->>'level' = 'stop') as stops
      from pay_runs r join pay_schedules k on k.id = r.schedule_id left join users u on u.id = r.submitted_by cross join lateral (select count(*) as people, coalesce(sum(s.gross),0) as gross, coalesce(sum(s.net),0) as net, coalesce(sum(s.net - coalesce((select sum(p.amount) from pay_payments p where p.run_id = s.run_id and p.employee_id = s.employee_id and p.cancelled_on is null), 0)),0) as left from payslips s where s.run_id = r.id) t
      where r.org_id = $1 order by r.pay_day desc, r.number desc limit $2`, [c.org.id, n + 1]),
    ...(['paye', 'pensions', 'pay_other'] as Owes[]).map((k) => owedOf(c, k)),
  ]);
  const live = days.filter((d) => d.active), many = live.length > 1, open = runs.filter((r) => ['draft', 'submitted', 'approved'].includes(r.status)).reverse(), wait = staff.filter((p) => p.missing.length);
  const due = owed.flatMap((s) => s.rows.filter((x) => x.left > 0)).sort((x, y) => (x.due < y.due ? -1 : x.due > y.due ? 1 : x.to.localeCompare(y.to) || (x.upto < y.upto ? -1 : 1))), first = open[0], late = due.filter((x) => x.due < c.today);
  // Until the P60s for a tax year have to be out, that is the year to look at.
  const year = taxYear(c.today), last = c.today < `${year - 1}-06-01` && taxYearEnd(year - 1) >= e.starts_on ? year - 1 : year, p60 = runs.length > 0 && YEARS[last] ? last : null;
  const lead = !staff.length && !runs.length ? 'Nobody is on the payroll yet.' : first ? `${upper(runName(first, first))} ${first.status === 'draft' ? 'is being checked' : first.status === 'submitted' ? 'is waiting for approval' : 'is approved, and has to be paid'}${open.length > 1 ? `, with ${count(open.length - 1, 'other pay run', 'other pay runs')} to finish` : ''}.` : 'Everybody has been paid up to date.';
  return <Page title="Pay runs" lead={lead} actions={run && staff.length > 0 && <Go plain href="/payroll/people">People</Go>}>
    {run && !runs.length && <SetUp next="Payroll starts once these are done." done={[
      ['Your details with HMRC', e.paye_office ? `PAYE reference ${e.paye_office}/${e.paye_reference}.` : 'HMRC\'s references can be added when they arrive. Nothing can be paid to HMRC without them.', !!e.paye_office, '/payroll/settings', e.paye_office ? 'Look at them' : 'Add them'],
      ['When people are paid', live.length ? listed(live.map((s) => s.name)) : 'Such as the 28th of each month, or every Friday.', live.length > 0, '/payroll/settings', live.length ? 'Look at them' : 'Add a pay day'],
      ['The workplace pension', e.pension_name ? `${e.pension_name}. NewBooks enrols people when they have to be.` : 'Everybody aged 22 or over who earns enough has to be put in one.', !!e.pension_name, '/payroll/settings', e.pension_name ? 'Look at it' : 'Add it'],
      ['The people you pay', staff.length ? `${count(staff.length, 'person', 'people')} added.` : 'Add them one at a time, or bring them in from your old payroll.', staff.length > 0, staff.length ? '/payroll/people' : '/payroll/people/import', staff.length ? 'See them' : 'Bring them in'],
    ]} />}
    {wait.length > 0 && <Note tone="hold"><p>{`${wait.length === 1 ? `${wait[0].name} has` : `${wait.length} people have`} something missing from ${wait.length === 1 ? 'their' : 'their'} record. `}<Link href="/payroll/people?view=missing">See what is missing</Link></p></Note>}
    {(open.length > 0 || tell.length > 0 || (staff.length > 0 && live.length > 0)) && <Sect title="What comes next"><ul className="checks close">{open.map((r) => <Step key={r.id} r={r} />)}{tell.length > 0 && <Tell list={tell} now={c.today} />}{staff.length > 0 && <>{next.map((a) => <Next key={a.schedule.id} a={a} now={c.today} run={run} many={many} />)}{live.filter((s) => !next.some((a) => a.schedule.id === s.id)).map((s) => <li key={s.id}><Mark tone="quiet" /><span><b>{s.name}</b><small>Nobody has any pay due on these days.</small></span></li>)}</>}</ul>{run && <div className="below"><ExtraPay c={c} live={live} /></div>}</Sect>}
    {due.length > 0 && <Sect title="Owed on what has been paid" lead={late.length ? `${count(late.length, 'payment')} should have been made by now.` : undefined} aside={<Link href="/payroll/owed">See how to pay them</Link>}>
      <Table caption="Owed on what has been paid" rows={due.slice(0, 8)} keyOf={(x: Owed) => `${x.kind} ${x.whose} ${x.upto}`} cols={[{ key: 'to', label: 'To' }, { key: 'label', label: 'For' }, { key: 'due', label: 'Has to arrive by', cell: (x) => <>{showDate(x.due)}{x.due < c.today && <span className="sub">Late</span>}</> }, { key: 'left', label: 'Amount', kind: 'money' }]} />
      {due.length > 8 && <p className="more"><Link href="/payroll/owed">{`${due.length - 8} more`}</Link></p>}</Sect>}
    <Sect title="Every pay run" aside={p60 && <Link href={`/payroll/years/${p60}`}>{`P60s for ${taxYearName(p60)}`}</Link>}><Table caption="Every pay run" rows={runs.slice(0, n)} href={(r) => `/payroll/runs/${r.id}`} tone={(r) => (r.status === 'cancelled' ? 'off' : undefined)} empty="Nothing has been paid here yet." cols={[
      { key: 'number', label: 'Pay run' }, { key: 'what', label: 'For', cell: (r) => <>{upper(runName(r, r))}{many && <span className="sub">{r.schedule}</span>}</> }, { key: 'pay_day', label: 'Pay day', kind: 'date' }, { key: 'people', label: 'People', kind: 'count' }, { key: 'gross', label: 'Before deductions', kind: 'money' }, { key: 'net', label: 'Paid to people', kind: 'money' }, { key: 'status', label: 'Status', cell: (r) => <Status of="pay_run" is={r.status} /> }]} />
      <More rows={runs} n={n} q={q} path="/payroll" /></Sect>
  </Page>;
}
