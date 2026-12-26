import Link from 'next/link';
import { notFound } from 'next/navigation';
import { bankFile, cameBack, cancelRun, decide, hoursFile, hoursForm, notPaid, paid, submit } from '../../do';
import { Choose, When } from '@/components/choose';
import { Declined } from '@/components/declined';
import { Field, Form, Open, Send } from '@/components/form';
import { ToldOf } from '@/components/hmrc';
import { Options } from '@/components/lines';
import { More, limitOf } from '@/components/list';
import { sortText } from '@/components/pay';
import { Papers } from '@/components/papers';
import { FileFor } from '@/components/pay-run';
import { Table } from '@/components/table';
import { Checks, History, Slips } from '@/components/trail';
import { Facts, Get, Go, Head, Mark, Note, Sect, Status, type Tone } from '@/components/ui';
import { Who } from '@/components/who';
import { bankList } from '@/server/choices';
import { type Ctx, allowed } from '@/server/context';
import { canEmail, second } from '@/server/core';
import { onPaper } from '@/server/domain/pay-papers';
import { employer, fullName, type ScheduleRow } from '@/server/domain/pay-records';
import { runTold } from '@/server/domain/paye-filing';
import { wagePlan } from '@/server/domain/paying';
import { type Hourly, type PayTo, type Run, type RunFlag, compared, hourly, runName, totals, wageList } from '@/server/domain/payroll';
import { trail } from '@/server/domain/trail';
import { Query, idOf, query, screen } from '@/server/session';
import { showDate } from '@/lib/dates';
import { money, qtyText, sum } from '@/lib/money';
import { full, upper } from '@/lib/words';

type Slip = { id: string; employee_id: string; number: string; name: string; department: string | null; gross: number; tax: number; ni_employee: number; pension_employee: number; other: number; net: number; flags: RunFlag[] };
const count = (n: number, one: string, more = `${one}s`): string => `${n} ${n === 1 ? one : more}`, plain = (n: number): string => money(n, { symbol: false });

/** What NewBooks noticed. The same words about several people are said once. */
function Flags({ list, slips, tone }: { list: RunFlag[]; slips: Slip[]; tone: Tone }) {
  const to = (f: RunFlag) => { const s = slips.find((x) => x.employee_id === f.employeeId); return s ? `/payroll/slips/${s.id}` : `/payroll/people/${f.employeeId}`; };
  return <ul className="checks close">{[...Map.groupBy(list, (f) => f.text)].map(([text, fs]) => { const some = fs.slice(0, 6), rest = fs.slice(6), names = (xs: RunFlag[]) => xs.map((f, i) => <span key={f.employeeId}>{i > 0 && ', '}<Link href={to(f)}>{f.name}</Link></span>);
    return <li key={text}><Mark tone={tone} /><span><b>{names(some)}</b><small>{text}</small>{rest.length > 0 && <details><summary>{`${count(rest.length, 'other person', 'other people')}`}</summary>{names(rest)}</details>}</span></li>; })}</ul>;
}

/** Hours for everybody who is paid by the hour, typed or from a file. */
function Hours({ id, rows }: { id: string; rows: Hourly[] }) {
  const one = rows.filter((r) => r.rates === 1), two = rows.filter((r) => r.rates > 1), with1 = one.find((r) => r.overtimeRate && r.rate), found = with1 ? Math.round((with1.overtimeRate! / with1.rate) * 100) / 100 : 1.5, times = [1, 1.25, 1.5, 1.75, 2].includes(found) ? found : 1.5;
  const Times = () => <Field label="Overtime is paid at"><select name="times" defaultValue={times}>{[[1, 'The usual rate'], [1.25, 'Time and a quarter'], [1.5, 'Time and a half'], [1.75, 'Time and three quarters'], [2, 'Double time']].map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select></Field>;
  return <Sect title="Hours worked" lead={one.some((r) => r.hours === null) ? 'Enter 0 for anybody who didn\'t work.' : undefined}>
    {one.length > 0 && <Form act={hoursForm} keep className="form wide-form"><input type="hidden" name="run" value={id} />
      <Table caption="Hours worked" rows={one} href={(r) => `/payroll/slips/${r.slipId}`} cols={[{ key: 'name', label: 'Name' }, { key: 'rate', label: 'An hour', kind: 'money' },
        { key: 'hours', label: 'Hours', kind: 'qty', cell: (r) => <><input type="hidden" name="person" value={r.id} /><input type="hidden" name={`was_${r.id}`} value={r.hours === null ? '' : `${r.hours} ${r.overtime ?? 0} ${times}`} /><input className="n" name={`hours_${r.id}`} inputMode="decimal" defaultValue={r.hours === null ? '' : qtyText(r.hours)} aria-label={`Hours for ${r.name}`} /></> },
        { key: 'over', label: 'Overtime', kind: 'qty', cell: (r) => <input className="n" name={`over_${r.id}`} inputMode="decimal" defaultValue={r.overtime ? qtyText(r.overtime) : ''} aria-label={`Overtime for ${r.name}`} /> }]} />
      <div className="row below"><Times /></div><div className="buttons"><Send>Save these hours</Send></div></Form>}
    {two.length > 0 && <p className="more">{two.map((r, i) => <span key={r.id}>{i > 0 && ', '}<Link href={`/payroll/slips/${r.slipId}`}>{r.name}</Link></span>)}{` had more than one rate in this time, so enter ${two.length === 1 ? 'their' : 'those'} hours at each rate on the payslip.`}</p>}
    {one.length > 0 && <Open label="Read them from a file"><Form act={hoursFile}><input type="hidden" name="run" value={id} /><p className="sub">A CSV file from a time clock, a till or a rota, with columns headed Payroll number (or Name), Hours and, if you need it, Overtime hours. Several rows for one person are added up.</p>
      <div className="row"><Field label="File"><input type="file" name="file" accept=".csv,text/csv" required /></Field><Times /></div><div className="buttons"><Send>Read the hours</Send><Get plain href={`/api/payroll/runs/${id}/hours`}>Get a file to fill in</Get></div></Form></Open>}
  </Sect>;
}

/** Paying everybody at the bank, and recording it. */
async function PayThem({ c, r, lines, home }: { c: Ctx; r: Run; lines: PayTo[]; home: string | null }) {
  const left = lines.filter((l) => l.amount > 0), none = left.filter((l) => !l.sortCode || !l.account), moved = left.filter((l) => l.moved && l.account), banks = await bankList(c), names = (xs: PayTo[]) => xs.map((l, i) => <span key={l.employeeId}>{i > 0 && ', '}<Link href={`/payroll/people/${l.employeeId}?view=details`}>{l.name}</Link></span>);
  return <Sect title="Pay them at your bank" lead={`Make ${left.length === 1 ? 'the payment' : 'the payments'} at your bank so that ${left.length === 1 ? 'it arrives' : 'they arrive'} on ${showDate(r.bank_day)}, then record ${left.length === 1 ? 'it' : 'them'} here.`}>
    {none.length > 0 && <Note tone="hold"><p>{names(none)}{` ${none.length === 1 ? 'has' : 'have'} no bank details on this pay run, so pay ${none.length === 1 ? 'them' : 'each of them'} another way.`}</p></Note>}
    {moved.length > 0 && <Note tone="hold"><p>{names(moved)}{`: bank details have changed since this was approved. The list has the ones that were approved, so check which are right before you pay ${moved.length === 1 ? 'them' : 'anybody'}.`}</p></Note>}
    {left.length > none.length && <FileFor p={await wagePlan(c, r.id)} id={r.id} make={bankFile} many={left.length > 1} />}
    <Form act={paid} className="form below" label="Record the payment"><input type="hidden" name="id" value={r.id} />
      <div className="row"><Field label="Day they were paid"><input type="date" name="date" defaultValue={r.bank_day < c.today ? r.bank_day : c.today} max={c.today} required /></Field><Field label="From"><select name="bank" defaultValue={home ?? undefined}><Options list={banks} /></select></Field></div>
      {left.length > 1 && <Choose name="some" label="Who has been paid" value="no" list={[{ id: 'no', label: `Everybody, ${money(sum(left, (l) => l.amount))}`, what: count(left.length, 'person', 'people') }, { id: 'yes', label: 'Only some of them', what: 'For example, when the bank has turned one down.' }]}><When is="yes"><Who name="person" label="Tick each person who has been" list={left.map((l) => ({ id: l.employeeId, name: l.name, what: `${l.number}, ${money(l.amount)}` }))} /></When></Choose>}
      <div className="buttons"><Send>Record as paid</Send></div></Form>
    <p className="more">{canEmail(c.org) ? 'If you leave it, NewBooks records it when the payment shows on your bank statement.' : 'NewBooks also records it when the payment shows on a bank statement you bring in.'}</p>
  </Sect>;
}

export default async function PayRun({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Query }) {
  const c = await screen('payroll.view', 'payroll'), id = await idOf(params), q = await query(searchParams), n = Math.max(200, limitOf(q)), path = `/payroll/runs/${id}`;
  const [r] = await c.db.q<Run & { schedule: ScheduleRow; bank: string | null; sent: string | null; approver: string | null; back: string | null }>('select r.*, to_jsonb(s) as schedule, b.name as bank, su.name as sent, au.name as approver, bu.name as back from pay_runs r join pay_schedules s on s.id = r.schedule_id left join bank_accounts b on b.id = r.bank_account_id left join users su on su.id = r.submitted_by left join users au on au.id = r.approved_by left join users bu on bu.id = r.sent_back_by where r.org_id = $1 and r.id = $2', [c.org.id, id]);
  if (!r) notFound();
  const draft = r.status === 'draft', stands = r.status === 'approved' || r.status === 'paid', run = allowed(c, 'payroll.run'), chief = allowed(c, 'payroll.approve');
  const [slips, t, changes, hours, story, us, list, toPrint, told] = await Promise.all([
    c.db.q<Slip>("select s.id, s.employee_id, e.number, e.first_names || ' ' || e.last_name as name, d.name as department, s.gross, s.tax, s.ni_employee, s.pension_employee, s.student + s.postgrad + s.taken + s.deducted as other, s.net, s.flags from payslips s join employees e on e.id = s.employee_id left join departments d on d.id = s.department_id where s.org_id = $1 and s.run_id = $2 order by lower(e.last_name), lower(e.first_names), e.number", [c.org.id, id]),
    totals(c, id), r.status === 'cancelled' ? [] : compared(c, id), draft && run ? hourly(c, id) : [], trail(c, 'pay_run', id), employer(c), stands ? wageList(c, id) : null, stands ? onPaper(c, id) : [], runTold(c, r),
  ]);
  const flags = [...r.flags, ...slips.flatMap((s) => s.flags.map((f): RunFlag => ({ ...f, employeeId: s.employee_id, name: s.name })))], of = (k: RunFlag['level']) => flags.filter((f) => f.level === k), stops = of('stop'), listing = changes.length > 0, looks = of('look').filter((f) => !(f.known && listing)), notes = of('note');
  const what = runName(r, r.schedule), extra = r.kind === 'extra', limit = c.approvalLimit, lines = list?.lines ?? [], left = sum(lines, (l) => l.amount), had = lines.filter((l) => l.paid > 0), unsure = story.evidence.filter((e) => !e.ok).length;
  const may = r.status === 'submitted' && chief && (await second(c, 'payroll.approve', r.submitted_by, 'You checked this pay run, so someone else needs to approve it.')), mine = r.status === 'submitted' && r.submitted_by === c.userId && run;
  const cost = t.gross + t.ni_employer + t.pension_employer + t.class1a - r.allowance - r.recovered - r.compensation + r.levy, reclaimed = r.recovered + r.compensation, cancel = (draft || r.status === 'submitted') && run ? 'draft' : r.status === 'approved' && chief && !had.length ? 'approved' : null;
  return <div className="page">
    <Head part="payment" kind={extra ? 'Extra pay run' : 'Pay run'} number={r.number} title={extra ? upper(what) : `Pay for ${what}`} back={{ href: '/payroll', label: 'Pay runs' }} status={<Status of="pay_run" is={r.status} />}
      lead={`${count(t.people, 'person', 'people')}, ${money(t.net)}${r.status === 'paid' ? ` paid on ${showDate(r.paid_on)}` : r.status === 'cancelled' ? '' : ` to reach them on ${showDate(r.bank_day)}`}.${r.bank_day !== r.pay_day && !['paid', 'cancelled'].includes(r.status) ? ` The pay day, ${showDate(r.pay_day)}, isn't a working day.` : ''}`} />
    <Slips slips={story.slips} on={id} />
    <div className="main-side sect">
      <div>
        {r.back && draft && <Declined c={c} entity="pay_run" id={id} by={r.back} why={r.sent_back_why} />}
        {r.status === 'cancelled' && <Note><p>{r.cancelled_why ? `This was cancelled: ${full(r.cancelled_why)}` : 'This was cancelled.'}</p></Note>}
        {may && may.why && <Note tone="hold">{may.why}</Note>}
        {may && may.ok && (t.net > limit ? <Note tone="hold">{`This run is above your ${money(limit, { round: true })} approval limit, so someone with a higher limit needs to approve it.`}</Note>
          : <Sect title="Your decision" lead="Approving it puts the cost in the ledger and gives everybody their payslip. The payslips can't be changed after that."><Form act={decide}><input type="hidden" name="id" value={id} />{!may.both && <Field label="Comment" hint="Needed only if you send it back."><textarea name="comment" maxLength={600} /></Field>}<div className="buttons"><Send name="do" value="yes">{`Approve ${money(t.net)}`}</Send>{!may.both && <Send kind="plain" name="do" value="back">Send it back</Send>}</div></Form></Sect>)}
        {mine && <Form act={decide} className="plain-form"><input type="hidden" name="id" value={id} /><input type="hidden" name="do" value="back" /><p className="more">It can&apos;t be changed while it waits for approval. <Send kind="link">Take it back</Send></p></Form>}
        {(draft || r.status === 'submitted') && stops.length > 0 && <Sect title="Put these right first"><Flags list={stops} slips={slips} tone="hold" /></Sect>}
        {hours.length > 0 && <Hours id={id} rows={hours} />}
        {extra && draft && run && t.gross === 0 && <Note tone="hold"><p>Nothing has been entered yet. Open each person below, and add what they are being paid.</p></Note>}
        {r.status !== 'cancelled' && looks.length > 0 && <Sect title={stands ? 'What was pointed out' : 'Look at these'} lead={stands ? undefined : 'None of these stops the run, but each one is worth a moment.'}><Flags list={looks} slips={slips} tone="wait" /></Sect>}
        {draft && run && <Sect title="Send it for approval" lead={stops.length ? undefined : 'Check the figures below first. Somebody else then approves it.'}>{stops.length ? <p>{`This becomes possible once ${stops.length === 1 ? 'the thing above is' : 'the things above are'} put right.`}</p> : <Form act={submit}><input type="hidden" name="id" value={id} /><div className="buttons"><Send>{`Send ${money(t.net)} for approval`}</Send></div></Form>}</Sect>}
        {r.status === 'approved' && run && left > 0 && <PayThem c={c} r={r} lines={lines} home={us?.bank_account_id ?? null} />}
        {told && <ToldOf told={told} send={run} />}
        {stands && <Sect title="Payslips" lead={toPrint.length ? `${toPrint.length === 1 ? 'One person gets theirs' : `${toPrint.length} people get theirs`} on paper, by the day they are paid. Everybody else has theirs in NewBooks or by email.` : 'Everybody has theirs in NewBooks or by email.'}><div className="buttons">{toPrint.length > 0 && <Get href={`/api/papers/payslips/${id}?paper=1`}>{toPrint.length === 1 ? 'Print the one on paper' : `Print the ${toPrint.length} on paper`}</Get>}<Get plain href={`/api/papers/payslips/${id}`}>Every payslip in one file</Get></div></Sect>}
        {notes.length > 0 && <details className="sect"><summary>{`${count(notes.length, 'other note')} from NewBooks`}</summary><div className="below"><Flags list={notes} slips={slips} tone="quiet" /></div></details>}
        {stands && had.length > 0 && (run || chief) && <Sect title="If something went wrong at the bank"><div className="stack">
          {run && <Open label="Somebody's pay came back"><Form act={cameBack}><input type="hidden" name="id" value={id} /><Field label="Whose pay came back"><select name="person" required defaultValue=""><Options list={had.map((l) => ({ id: l.employeeId, label: `${l.name}, ${money(l.paid)}` }))} none="Choose" /></select></Field>
            <div className="row"><Field label="Day it came back"><input type="date" name="date" defaultValue={c.today} max={c.today} required /></Field><Field label="Why"><input name="why" required maxLength={200} placeholder="Account closed, for example" /></Field></div><div className="buttons"><Send>Record it</Send></div></Form></Open>}
          {chief && <Open label="It was never paid"><Form act={notPaid}><input type="hidden" name="id" value={id} /><Field label="What happened"><input name="why" required maxLength={200} placeholder="Recorded here by mistake, for example" /></Field><div className="buttons"><Send>Take back the record of payment</Send></div></Form></Open>}</div></Sect>}
        {stands && <Sect title="Checks" aside={unsure > 0 && `${unsure} to look at`}><Checks evidence={story.evidence} /></Sect>}
        <Sect title="What happened"><History events={story.events.filter((e) => e.entity_id === id)} /></Sect>
      </div>
      <div>
        <Sect title="What it costs"><Facts items={[['Pay before deductions', money(t.gross)], ['Employer National Insurance', t.ni_employer + t.class1a ? money(t.ni_employer + t.class1a) : null], ['Employer pension', t.pension_employer ? money(t.pension_employer) : null], [r.allowance < 0 ? 'Employment Allowance given back' : 'Employment Allowance', r.allowance ? money(-r.allowance) : null], ['Family leave pay reclaimed', reclaimed ? money(-reclaimed) : null], ['Apprenticeship Levy', r.levy ? money(r.levy) : null], ['Cost to you', <b key="c">{money(cost)}</b>]]} />
          {!stands && us?.allowance && r.status !== 'cancelled' && <p className="sub below">The Employment Allowance is taken off when it is approved.</p>}</Sect>
        <Sect title="Details"><Facts items={[['Pay day', showDate(r.pay_day)], ['Pays for', extra ? null : `${showDate(r.starts_on)} to ${showDate(r.ends_on)}`], ['Paid', r.schedule.name], ['Checked by', r.sent], ['Approved by', r.approver && `${r.approver}${r.one_person ? ', who also checked it' : ''}`], ['Paid from', r.bank], ['Still to pay', stands && left ? money(left) : null]]} />
          {allowed(c, 'audit.view') && r.status !== 'cancelled' && <p className="more below"><a href={`/api/evidence/pay_run/${id}`} download>Download the evidence</a></p>}
          {cancel && <Open label="Cancel this run" kind="stop" small><Form act={cancelRun}><input type="hidden" name="id" value={id} /><input type="hidden" name="seen" value={r.files} />{r.files > 0 && <Note tone="hold">{`${r.files === 1 ? 'A file has' : `${r.files} files have`} been made for this. If one has gone to the bank, everybody in it will still be paid.`}</Note>}<p className="sub">{cancel === 'approved' ? 'Its entry comes out of the ledger, and the payslips people have been sent no longer count.' : 'The pay can be worked out again afterwards.'}</p><Field label="Why" hint={cancel === 'approved' ? undefined : 'If you want to say'}><input name="why" maxLength={300} required={cancel === 'approved'} /></Field><div className="buttons"><Send kind="stop">Cancel it</Send></div></Form></Open>}</Sect>
        <Sect title="Files"><Papers c={c} type="pay_run" id={id} add={run && r.status !== 'cancelled'} none={run ? 'Add anything that shows why somebody was paid what they were, such as a timesheet. Only people who look after payroll can open these.' : 'None have been added.'} /></Sect>
      </div>
    </div>
    {changes.length > 0 && <Sect title="Different from last time" lead={changes.length < t.people ? 'Nobody else\'s pay has changed.' : undefined}><Table caption="Different from last time" rows={changes.slice(0, n)} keyOf={(x) => x.employeeId} href={(x) => (x.slipId ? `/payroll/slips/${x.slipId}` : `/payroll/people/${x.employeeId}`)}
      cols={[{ key: 'name', label: 'Name' }, { key: 'was', label: 'Last time', kind: 'money', cell: (x) => (x.was === null ? '' : plain(x.was)) }, { key: 'now', label: 'This time', kind: 'money', cell: (x) => (x.now === null ? '' : plain(x.now)) }, { key: 'why', label: 'What changed', wide: true, cell: (x) => `${x.why.join('. ')}.` }]} /></Sect>}
    <Sect title="Everybody in this run"><Table caption="Everybody in this run" rows={slips.slice(0, n)} href={(s) => `/payroll/slips/${s.id}`} empty="Nobody is in this run." total={{ name: 'Total', gross: plain(t.gross), tax: plain(t.tax), ni_employee: plain(t.ni_employee), pension_employee: plain(t.pension_employee), other: plain(t.loans + t.taken + t.deducted), net: plain(t.net) }}
      cols={[{ key: 'name', label: 'Name' }, { key: 'gross', label: 'Pay', kind: 'money' }, { key: 'tax', label: 'Tax', kind: 'money' }, { key: 'ni_employee', label: 'National Insurance', kind: 'money' }, { key: 'pension_employee', label: 'Pension', kind: 'money' }, { key: 'other', label: 'Other', kind: 'money' }, { key: 'net', label: 'Paid to them', kind: 'money' }]} />
      <More rows={slips} n={n} q={q} path={path} /></Sect>
  </div>;
}
