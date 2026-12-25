import Link from 'next/link';
import { employerForm, scheduleForm, schemeForm, useDay } from '../do';
import { Choose, Ticked, When } from '@/components/choose';
import { Field, Form, Open, Over, Send } from '@/components/form';
import { Options } from '@/components/lines';
import { box } from '@/components/pay';
import { Table } from '@/components/table';
import { Go, Note, Page, Sect, Tell } from '@/components/ui';
import { bankList } from '@/server/choices';
import { missing } from '@/server/connect/services';
import { EmployerRow, ScheduleRow, employer, schedules } from '@/server/domain/pay-records';
import { FREQUENCIES, periodOn, taxYearName } from '@/server/payroll/calendar';
import { PENSION_ON, RELIEF } from '@/server/payroll/deductions';
import { YEARS } from '@/server/payroll/years';
import { screen } from '@/server/session';
import { WEEKDAYS, showDate, weekday } from '@/lib/dates';
import { money, pctText } from '@/lib/money';

const nth = (n: number): string => `${n}${n % 10 === 1 && n !== 11 ? 'st' : n % 10 === 2 && n !== 12 ? 'nd' : n % 10 === 3 && n !== 13 ? 'rd' : 'th'}`;
const whole = (p: number): string => money(p, { round: true });
/** When somebody on a pay day is paid, in words. */
const when = (s: ScheduleRow): string => (s.frequency === 'month' ? `On ${s.pay_day === 31 ? 'the last day' : `the ${nth(s.pay_day)}`} of the month, for ${s.in_arrears ? 'the month before' : 'that month'}` : `${s.pay_day ? `${s.pay_day} day${s.pay_day === 1 ? '' : 's'} after` : 'On the last day of'} each period of ${s.frequency === 'week' ? 'a week' : s.frequency === 'fortnight' ? 'two weeks' : 'four weeks'}, from ${WEEKDAYS[weekday(s.anchor)]} to ${WEEKDAYS[(weekday(s.anchor) + 6) % 7]}`);

function DayForm({ s }: { s?: ScheduleRow }) {
  return <Form act={scheduleForm} keep={!!s} label={s ? s.name : 'New pay day'}>{s && <input type="hidden" name="id" value={s.id} />}
    <Field label="Name" hint="Such as Monthly staff, or Weekly shop staff"><input name="name" defaultValue={s?.name} maxLength={60} required /></Field>
    <Choose name="frequency" label="How often they are paid" value={s?.frequency ?? 'month'} list={Object.entries(FREQUENCIES).map(([id, f]) => ({ id, label: f.name }))}>
      <When is="month"><div className="row"><Field label="Day of the month"><select name="day" defaultValue={s?.frequency === 'month' ? s.pay_day : 28}>{Array.from({ length: 30 }, (_, i) => <option key={i} value={i + 1}>{nth(i + 1)}</option>)}<option value={31}>The last day</option></select></Field><Field label="What it pays for"><select name="covers" defaultValue={s?.in_arrears ? 'before' : 'same'}><option value="same">The month they are paid in</option><option value="before">The month before</option></select></Field></div></When>
      <When is="week fortnight four_weeks"><div className="row"><Field label="First day of a pay period" hint="Any one of them. The rest follow from it."><input type="date" name="anchor" defaultValue={s && s.frequency !== 'month' ? s.anchor : ''} required /></Field><Field label="Days until they are paid" hint="Counted from the last day of the period. 0 is that day."><input name="after" inputMode="numeric" className="n" defaultValue={s && s.frequency !== 'month' ? s.pay_day : 5} required /></Field></div></When>
    </Choose>
    <div className="buttons"><Send>{s ? 'Save this pay day' : 'Add this pay day'}</Send></div>
  </Form>;
}
function EmployerFields({ e, banks, y }: { e: EmployerRow | null; banks: { id: string; label: string }[]; y: (typeof YEARS)[number] }) {
  const had = e?.before ?? {};
  return <>
    <div className="row"><Field label="Employer PAYE reference" hint="Such as 123/AB456. Leave it empty if HMRC hasn't sent it yet."><input name="paye" defaultValue={e?.paye_office ? `${e.paye_office}/${e.paye_reference}` : ''} maxLength={16} autoComplete="off" /></Field><Field label="Accounts Office reference" hint="Such as 123PA00012345. Payments to HMRC quote it."><input name="accounts" defaultValue={e?.accounts_reference ?? ''} maxLength={16} autoComplete="off" /></Field></div>
    <div className="row"><Field label="First pay day here" hint="From then on, NewBooks works out everybody's pay."><input type="date" name="starts" defaultValue={e?.starts_on} required /></Field>{banks.length > 0 && <Field label="People are paid from"><select name="bank" defaultValue={e?.bank_account_id ?? banks[0].id}><Options list={banks} /></select></Field>}</div>
    <fieldset className="choices"><legend>How a pay day shows on your bank statement</legend><label className="tick"><input type="radio" name="each" value="total" defaultChecked={!e?.each_person} /><span>One payment for everybody</span></label><label className="tick"><input type="radio" name="each" value="each" defaultChecked={e?.each_person} /><span>One payment for each person</span></label></fieldset>
    <fieldset className="choices"><legend>How often you pay HMRC</legend><label className="tick"><input type="radio" name="often" value="month" defaultChecked={!e?.quarterly} /><span>Every month</span></label><label className="tick"><input type="radio" name="often" value="quarter" defaultChecked={e?.quarterly} /><span>Every three months<small>If you usually pay less than £1,500 a month, ask HMRC whether you can.</small></span></label></fieldset>
    <fieldset className="choices"><legend>What applies to you</legend>
      <label className="tick"><input type="checkbox" name="allowance" value="yes" defaultChecked={e?.allowance} /><span>We claim the Employment Allowance<small>{`It takes up to ${whole(y.allowance)} a year off your National Insurance. You can't have it if your only employee is the company's only director, or if you do at least half your work for the public sector and aren't a charity. Only one company in a group, and one payroll, can claim it. If you stop, HMRC takes back everything it has given you since 6 April, and the next pay run adds that to what you owe.`}</small></span></label>
      <label className="tick"><input type="checkbox" name="small" value="yes" defaultChecked={e?.small_employer} /><span>We are a small employer<small>{`You paid ${whole(y.recover.smallLimit)} or less of Class 1 National Insurance in the last full tax year. You then get back ${pctText(y.recover.small / 100)} of family leave pay, rather than ${pctText(y.recover.usual / 100)}.`}</small></span></label>
      <Ticked name="levy" label="We pay the Apprenticeship Levy" hint="Only if your pay bill, with any connected companies, is more than £3 million a year." on={e?.levy}><Field label="Your share of the allowance" hint={`Only if you share the ${whole(y.levy.allowance)} with connected companies or another payroll. It can't change until the next tax year.`}><input name="levy_share" inputMode="decimal" className="n" defaultValue={e?.levy_share !== null && e?.levy_share !== undefined ? box(e.levy_share) : ''} placeholder={box(y.levy.allowance)} /></Field></Ticked>
      <label className="tick"><input type="checkbox" name="email" value="yes" defaultChecked={e?.email_slips} /><span>Email payslips to people who don&apos;t sign in here<small>They are attached as a PDF. Email isn&apos;t private, so ask people first. Everybody who signs in finds theirs under My payslips.</small></span></label>
    </fieldset>
    <details><summary>Already claimed or paid this tax year, before the first pay day here</summary><div className="stack below"><p className="sub">Only needed when payroll moves here part way through a tax year. The figures are on the last employer summary from your old system.</p><div className="row">{([['allowance', 'Employment Allowance used'], ['recovered', 'Family leave pay taken back'], ['compensation', 'National Insurance compensation taken back'], ['levy', 'Apprenticeship Levy paid'], ['paybill', 'Pay bill the levy was worked out on']] as const).map(([k, label]) => <Field key={k} label={label}><input name={`had_${k}`} inputMode="decimal" className="n" defaultValue={(had as Record<string, number>)[k] ? box((had as Record<string, number>)[k]) : ''} placeholder="0.00" /></Field>)}</div></div></details>
  </>;
}
export default async function PayrollSettings() {
  const c = await screen('payroll.run', 'payroll'), [e, days, banks, [{ n }]] = await Promise.all([employer(c), schedules(c), bankList(c), c.db.q<{ n: number }>('select count(*) as n from employees where org_id = $1', [c.org.id])]), y = Object.values(YEARS).at(-1)!, live = days.filter((d) => d.active), past = days.filter((d) => !d.active);
  if (!e) return <Page narrow title="Set up payroll" lead="HMRC sent you a letter with both references when you registered as an employer." back={{ href: '/payroll', label: 'Payroll' }}>{missing('hmrc_online', c.org) ? <Note tone="hold"><p>Every payment has to be reported to HMRC on or before the day people are paid. NewBooks works out each report, but this server isn&apos;t set up to send them yet, so you need other software for that. <Link href="/settings/connections">What it needs</Link></p></Note> : <Note><p>Every payment has to be reported to HMRC on or before the day people are paid. NewBooks has each report ready to send once the pay is approved.</p></Note>}<Form act={employerForm}><EmployerFields e={null} banks={banks} y={y} /><div className="buttons"><Send>Set up payroll</Send></div></Form></Page>;
  const [a, b, d] = y.pension.period.month;
  return <Page title="Payroll settings" lead="How people are paid, and what HMRC and the pension need to know about you." actions={live.length > 0 && !n && <><Go href="/payroll/people/import">Bring people in from a file</Go><Go plain href="/payroll/people/new">Add one person</Go></>}>
    <Sect title="When people are paid" lead="If a pay day isn't a working day, the money goes on the last working day before it.">
      {!live.length && <Note tone="hold">Add the first pay day. People can be added after that.</Note>}
      {live.length > 0 && <Table caption="Pay days in use" rows={live} cols={[{ key: 'name', label: 'Pay day', cell: (s) => <>{s.name}<span className="sub">{when(s)}</span></> }, { key: 'next', label: 'This period', cell: (s) => { const p = periodOn(s, c.today); return `${showDate(p.start)} to ${showDate(p.end)}, paid on ${showDate(p.bank)}`; } },
        { key: 'do', label: '', cell: (s) => <div className="row-do"><Over label="Change" title={s.name}><DayForm s={s} /></Over><Form act={useDay} className="plain-form" sure={`Stop using ${s.name}? What was paid on it stays on record.`}><input type="hidden" name="id" value={s.id} /><Send kind="link">Stop using it</Send></Form></div> }]} />}
      <Open label={live.length ? 'Add another pay day' : 'Add a pay day'} kind={live.length ? 'plain' : 'main'}><DayForm /></Open>
      {past.length > 0 && <Table caption="Pay days no longer used" rows={past} cols={[{ key: 'name', label: 'No longer used' }, { key: 'when', label: 'When it was', cell: when }, { key: 'do', label: '', cell: (s) => <Form act={useDay} className="plain-form"><input type="hidden" name="id" value={s.id} /><input type="hidden" name="on" value="yes" /><Send kind="link">Use it again</Send></Form> }]} />}
    </Sect>
    <Sect id="pension" title="Workplace pension" lead={`Anybody from 22 to State Pension age who earns more than ${whole(a)} a month has to be put into one. NewBooks checks each pay day, enrols them and writes the letter the law asks for.`}>
      {!e.pension_name && <Note tone="hold"><p>{`No pension is set up, so nobody is enrolled. Most employers use one that has to accept them, such as Nest.`}</p></Note>}
      <Form act={schemeForm} keep label="Workplace pension">
        <div className="row"><Field label="Pension provider"><input name="name" defaultValue={e.pension_name ?? ''} maxLength={100} required placeholder="Nest" /></Field><Field label="Your reference with them"><input name="reference" defaultValue={e.pension_reference ?? ''} maxLength={60} /></Field></div>
        <Field label="How people reach them" hint="Goes in the letter to people who are enrolled, because that is how they opt out."><input name="contact" defaultValue={e.pension_contact ?? ''} maxLength={200} placeholder="Sign in at nestpensions.org.uk, or phone 0300 020 0090" /></Field>
        <div className="row"><Field label="They pay (%)" hint="With any tax relief in it"><input name="employee" inputMode="decimal" className="n" defaultValue={e.pension_employee !== null ? e.pension_employee / 100 : 5} required /></Field><Field label="You pay (%)" hint="At least 3, and 8 between you"><input name="employer" inputMode="decimal" className="n" defaultValue={e.pension_employer !== null ? e.pension_employer / 100 : 3} required /></Field></div>
        <Field label="Worked out on" hint={`The limits are ${whole(b)} and ${whole(d)} a month.`}><select name="on" defaultValue={e.pension_on ?? 'band'}>{Object.entries(PENSION_ON).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
        <fieldset className="choices"><legend>How their part is taken</legend>{Object.entries(RELIEF).map(([k, l]) => <label key={k} className="tick"><input type="radio" name="relief" value={k} defaultChecked={(e.pension_relief ?? 'relief') === k} /><span>{l}{k === 'relief' && <small>Nest and most other providers work this way.</small>}{k === 'sacrifice' && <small>Each person has to agree to it in writing first.</small>}</span></label>)}</fieldset>
        <div className="row"><Field label="Wait before assessing somebody new"><select name="wait" defaultValue={e.pension_wait}><option value={0}>No wait</option><option value={1}>One month</option><option value={2}>Two months</option><option value={3}>Three months</option></select></Field><Field label="Next re-enrolment date" hint="Every three years, people who left are put back in. It is on your declaration to The Pensions Regulator."><input type="date" name="reenrol" defaultValue={e.reenrol_on ?? ''} /></Field></div>
        <label className="tick"><input type="checkbox" name="occupational" value="yes" defaultChecked={e.pension_occupational} /><span>It is an occupational scheme, run by trustees<small>Nest is one. What people pay into it then comes off before a court order is worked out.</small></span></label>
        <div className="buttons"><Send>{e.pension_name ? 'Save the pension' : 'Set up the pension'}</Send></div>
      </Form>
      {e.pension_name && <Form act={schemeForm} className="below" sure={`Take ${e.pension_name} out? Nobody will be enrolled until another pension is set up.`}><Send kind="link" name="do" value="remove">We no longer have a pension</Send></Form>}
    </Sect>
    <Sect title="You as an employer" aside={e.paye_office ? undefined : <Tell tone="hold">HMRC&apos;s references are missing</Tell>}><Form act={employerForm} keep label="You as an employer"><EmployerFields e={e} banks={banks} y={y} /><div className="buttons"><Send>Save</Send></div></Form></Sect>
    <p className="more">{`NewBooks has HMRC's rates for ${taxYearName(y.year)}, checked on GOV.UK. `}<Link href="/reports?q=payroll">See the payroll reports</Link></p>
  </Page>;
}
