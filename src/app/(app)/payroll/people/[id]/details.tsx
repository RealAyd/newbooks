import { before, contribution, details, leaving, payee, pension, tax } from '../../do';
import { Choose, When } from '@/components/choose';
import { Field, Form, Open, Send } from '@/components/form';
import { BankFields, PersonFields, TaxFields, box, ninoText, sortText } from '@/components/pay';
import { Facts, Note, Sect } from '@/components/ui';
import { people as colleagues } from '@/server/choices';
import type { Ctx } from '@/server/context';
import type { Whole } from '@/server/domain/employees';
import { type EmployeeRow, type EmployerRow, STANDS, cameWithPay, schedules } from '@/server/domain/pay-records';
import { taxYear, taxYearName, taxYearStart } from '@/server/payroll/calendar';
import { LEAVE } from '@/server/payroll/leave';
import { LETTERS, letterFor } from '@/server/payroll/ni';
import { type Day, showDate } from '@/lib/dates';
import { money, pctText, sum } from '@/lib/money';

const STATEMENT = { A: 'Statement A: their first job since 6 April', B: 'Statement B: another job since 6 April, and no P45', C: 'Statement C: another job or a pension' } as const;
interface Earlier { year: number; taxable: number; tax: number; student: number; postgrad: number; pension_net: number; pension_other: number; ni: { letter: string; earned: number; atLel: number; toPt: number; toUel: number; employee: number; employer: number }[]; statutory: Record<string, number> }

function BeforeForm({ id, year, b }: { id: string; year: number; b: Earlier | null }) {
  const cash = (name: string, label: string, v: number | undefined, hint?: string) => <Field key={name} label={label} hint={hint}><input name={name} inputMode="decimal" className="n" defaultValue={v ? box(v) : ''} placeholder="0.00" /></Field>;
  const ni = (n: '' | '2') => { const x = b?.ni[n ? 1 : 0]; return <fieldset className="choices"><legend>{n ? 'A second National Insurance letter, if theirs changed' : 'National Insurance'}</legend><div className="row"><Field label="Letter"><select name={`letter${n}`} defaultValue={x?.letter ?? (n ? '' : 'A')}>{n && <option value="">None</option>}{Object.entries(LETTERS).map(([l, says]) => <option key={l} value={l}>{`${l}, ${says.toLowerCase()}`}</option>)}</select></Field>
    {cash(`earned${n}`, 'Pay it was worked out on', x?.earned)}{cash(`at_lel${n}`, 'At the lower earnings limit', x?.atLel, 'Column 1a')}{cash(`to_pt${n}`, 'Up to the primary threshold', x?.toPt, 'Column 1b')}{cash(`to_uel${n}`, 'Up to the upper earnings limit', x?.toUel, 'Column 1c')}{cash(`employee${n}`, 'What they paid', x?.employee)}{cash(`employer${n}`, 'What you paid', x?.employer)}</div></fieldset>; };
  return <Form act={before} keep><input type="hidden" name="id" value={id} /><input type="hidden" name="year" value={year} />
    <p className="sub">Copy these from the last payslip or the year-to-date report of the system that paid them. Leave out anything from a job with somebody else. If they were paid nothing, save the form as it is.</p>
    <div className="row">{cash('taxable', 'Taxable pay', b?.taxable)}{cash('tax', 'Tax taken', b?.tax)}{cash('student', 'Student loan', b?.student)}{cash('postgrad', 'Postgraduate loan', b?.postgrad)}</div>
    <div className="row">{cash('pension_net', 'Pension taken before tax', b?.pension_net)}{cash('pension_other', 'Pension taken after tax', b?.pension_other)}</div>
    {ni('')}
    <details><summary>A second letter, or family leave pay</summary><div className="stack below">{ni('2')}<fieldset className="choices"><legend>Family leave pay so far</legend><div className="row">{(['maternity', 'adoption', 'paternity', 'shared', 'bereavement', 'neonatal'] as const).map((k) => cash(LEAVE[k].line, LEAVE[k].name, b?.statutory[LEAVE[k].line]))}</div></fieldset></div></details>
    <div className="buttons"><Send>Save these figures</Send></div>
  </Form>;
}

/** A percentage kept in hundredths, without needless noughts. */
const share = (bp: number | null): string => pctText((bp ?? 0) / 100, bp && bp % 100 ? 2 : 0);
/** What somebody has chosen, or been put in, for their pension. */
function Pension({ e, p, us, run, now }: { e: EmployeeRow; p: Whole; us: EmployerRow | null; run: boolean; now: Day }) {
  if (!us?.pension_name && p.pension !== 'in') return <p>{run ? 'There is no pension yet. Add the one you use under Payroll settings, and NewBooks checks everybody for it.' : 'There is no pension yet.'}</p>;
  const own = e.pension_employee !== null || e.pension_employer !== null, theirs = e.pension_employee ?? us?.pension_employee ?? 0, yours = e.pension_employer ?? us?.pension_employer ?? 0, act = (choice: string, children: React.ReactNode, label: string, sure?: string) => <Form act={pension} sure={sure}><input type="hidden" name="id" value={e.id} /><input type="hidden" name="choice" value={choice} />{children}<div className="buttons"><Send>{label}</Send></div></Form>;
  const says = { in: `They pay into ${us?.pension_name} from ${showDate(e.pension_from)}: ${share(theirs)} from them and ${share(yours)} from you${own ? ', which is their own arrangement' : ''}.`, out: `They ${e.pension_refund ? 'opted out' : 'left'} on ${showDate(e.pension_left)}.${e.pension_refund ? ' What they had paid in goes back to them.' : ''}${us?.reenrol_on && us.reenrol_on > now ? ` Everybody who qualifies is put back in on ${showDate(us.reenrol_on)}.` : ''}`, assess: 'They aren\'t in it yet. NewBooks checks their age and pay on every pay day, and enrols them when the law says so.', none: `They aren't checked for the pension. ${e.pension_why ?? ''}` }[p.pension];
  return <><p>{says}</p>{e.pension_why && p.pension === 'out' && <p className="sub">{e.pension_why}</p>}
    {run && <div className="buttons below">
      {p.pension === 'in' ? <><Open label="They are leaving it">{act('leave', <><Field label="Day they told you" hint="Within a month of being enrolled, or of the letter if that came later, everything they paid in goes back to them"><input type="date" name="on" defaultValue={now} required /></Field><Field label="Anything to note"><input name="why" maxLength={200} /></Field></>, 'Take them out')}</Open>
        <Open label="Change what is paid in"><Form act={contribution}><input type="hidden" name="id" value={e.id} /><Choose name="own" label="What is paid in" value={own ? 'own' : 'same'} list={[{ id: 'same', label: 'The same as everybody else', what: `${share(us?.pension_employee ?? 0)} from them and ${share(us?.pension_employer ?? 0)} from you.` }, { id: 'own', label: 'Their own percentages', what: 'They can\'t be less than the law asks for.' }]}><When is="own"><div className="row"><Field label="From them, with any tax relief" hint="As a percentage"><input name="employee" inputMode="decimal" className="n" defaultValue={theirs / 100} required /></Field><Field label="From you" hint="As a percentage"><input name="employer" inputMode="decimal" className="n" defaultValue={yours / 100} required /></Field></div></When></Choose><div className="buttons"><Send>Save</Send></div></Form></Open></>
        : <><Open label="Put them in it">{act('join', <Field label="First day" hint="The day they asked, or the day they qualify"><input type="date" name="on" defaultValue={now} required /></Field>, 'Put them in')}</Open>
          {p.pension === 'none' ? act('assess', null, 'Check them again') : p.pension === 'assess' && <Open label="They don't have to be checked">{act('none', <Field label="Why" hint="Such as a director with no contract of employment"><input name="why" required maxLength={200} /></Field>, 'Leave them out')}</Open>}</>}
    </div>}</>;
}

/** Everything held about somebody, apart from what they are paid. */
export async function DetailsView({ c, p, us, run }: { c: Ctx; p: Whole; us: EmployerRow | null; run: boolean }) {
  const e = p.row, year = us ? taxYear(us.starts_on) : 0, [days, team, [b], [used], [bank]] = await Promise.all([
    schedules(c), colleagues(c), c.db.q<Earlier>('select * from employee_before where org_id = $1 and employee_id = $2 and year = $3', [c.org.id, p.id, year]),
    c.db.q<{ number: string }>(`select r.number from payslips s join pay_runs r on r.id = s.run_id where s.org_id = $1 and s.employee_id = $2 and r.tax_year = $3 and r.status in ${STANDS} order by r.pay_day, r.number limit 1`, [c.org.id, p.id, year]),
    e.bank_by ? c.db.q<{ name: string }>('select name from users where id = $1', [e.bank_by]) : [],
  ]);
  const letter = letterFor(p.born, p.niBasis, p.niUntil, c.today), early = !!us && (cameWithPay(us, e) || !!b), final = p.past.length > 0 && !!p.left && p.past.some((x) => x.end >= p.left!), ni = b ? sum(b.ni, (n) => n.employee) : 0, leave = b ? sum(Object.values(b.statutory), (n) => n) : 0;
  return <>
    <Sect title="About them"><Facts items={[['Name', [e.title, e.first_names, e.last_name].filter(Boolean).join(' ')], ['Born', showDate(e.born)], ['Sex', e.gender === 'F' ? 'Female' : e.gender === 'M' ? 'Male' : <b key="s">Missing, and HMRC asks for it</b>], ['National Insurance number', ninoText(e.nino) || 'None yet'], ['Address', [e.address, e.postcode, e.country].filter(Boolean).join(', ').replace(/\n/g, ', ')], ['Email', e.email], ['Signs in as', e.user_id ? team.find((t) => t.id === e.user_id)?.label ?? 'Somebody who no longer can' : 'Doesn\'t sign in'], ['Job', e.job], ['Paid', days.find((d) => d.id === e.schedule_id)?.name], ['Started', showDate(e.started_on)], ['Paid here from', e.paid_from > e.started_on ? showDate(e.paid_from) : null], ['Works now and then', e.irregular && 'Yes']]} />
      {run && <Open label="Change these details"><Form act={details} keep><input type="hidden" name="id" value={p.id} /><PersonFields p={e} days={days} colleagues={team} /><div className="buttons"><Send>Save</Send></div></Form></Open>}</Sect>
    <Sect title="Tax and National Insurance"><Facts items={[['Tax code', `${e.tax_code}${e.tax_week1 ? ', on a week 1 or month 1 basis' : ''}`], ['Counts from', showDate(e.tax_from)], ['Came from', e.p45 ? 'The P45 from their last job' : e.statement ? STATEMENT[e.statement] : null], ['Earlier job this tax year', e.earlier_year === taxYear(c.today) ? `${money(e.earlier_pay)} of pay and ${money(e.earlier_tax)} of tax` : null], ['National Insurance letter', `${letter}, ${LETTERS[letter].toLowerCase()}`], ['Until', showDate(e.ni_until)], ['Site they work at', e.workplace_postcode], ['Director', e.director_from ? `From ${showDate(e.director_from)}${e.director_to ? ` to ${showDate(e.director_to)}` : ''}, ${e.director_way === 'yearly' ? 'on the year so far' : 'like everybody else until the last pay of the year'}` : null], ['Student loan', [e.loan_plan && `Plan ${e.loan_plan}`, e.postgrad && 'Postgraduate loan'].filter(Boolean).join(' and ') || 'None']]} />
      {run && <Open label="Change their tax or National Insurance"><Form act={tax} keep><input type="hidden" name="id" value={p.id} /><TaxFields p={e} year={taxYearStart(taxYear(e.started_on))} today={c.today} /><div className="buttons"><Send>Save</Send></div></Form></Open>}</Sect>
    <Sect title="Bank account">{e.account_number ? <Facts items={[['Sort code', sortText(e.sort_code)], ['Account number', run ? e.account_number : `Ends in ${e.account_number.slice(-4)}`], ['Name on the account', e.account_name ?? `${e.first_names} ${e.last_name}`], ['Entered', e.bank_on ? `${showDate(e.bank_on)}${bank ? ` by ${bank.name}` : ''}` : null]]} /> : <Note tone="hold">There are no bank details, so they can&apos;t be paid by bank transfer.</Note>}
      {run && <div className="buttons below"><Open label={e.account_number ? 'Change the bank details' : 'Add bank details'} kind={e.account_number ? 'plain' : 'main'}><Form act={payee}><input type="hidden" name="id" value={p.id} />{e.account_number && <p className="sub">Check a change with them in person or by phone, on a number you already had. An email asking for one is a common fraud.</p>}<BankFields p={e} need /><div className="buttons"><Send>Save the bank details</Send></div></Form></Open>
        {e.account_number && <Form act={payee} className="plain-form" sure="Take off their bank details? They can't be paid by bank transfer without them."><input type="hidden" name="id" value={p.id} /><input type="hidden" name="do" value="remove" /><Send kind="link">Take them off</Send></Form>}</div>}</Sect>
    <Sect title="Pension"><Pension e={e} p={p} us={us} run={run} now={c.today} /></Sect>
    {early && <Sect title={`Paid earlier in ${taxYearName(year)}`} lead={b ? undefined : `They were paid by another system before ${showDate(e.paid_from)}. Tax and National Insurance are worked out on the year so far, so they can't be paid until these figures are here.`}>
      {b && <Facts items={[['Taxable pay', money(b.taxable)], ['Tax taken', money(b.tax)], ['National Insurance', money(ni)], ['Student and postgraduate loans', b.student + b.postgrad ? money(b.student + b.postgrad) : null], ['Pension', b.pension_net + b.pension_other ? money(b.pension_net + b.pension_other) : null], ['Family leave pay', leave ? money(leave) : null]]} />}
      {b && used && <p className="sub below">{`${used.number} was worked out from these, so they can't be changed.`}</p>}
      {run && !used && <Open label={b ? 'Change these figures' : 'Enter what they were paid'} kind={b ? 'plain' : 'main'}><BeforeForm id={p.id} year={year} b={b ?? null} /></Open>}</Sect>}
    <Sect title="Leaving">{e.left_on ? <><p>{e.died ? `They died on ${showDate(e.left_on)}.` : `Their last day ${e.left_on < c.today ? 'was' : 'is'} ${showDate(e.left_on)}.`}{!final && !e.died && ' Their P45 is made once their final pay is approved.'}</p>
      {run && !final && <div className="buttons below"><Open label="Change the day"><Leaving id={p.id} on={e.left_on} died={e.died} /></Open><Form act={leaving} className="plain-form" sure="Record that they aren't leaving?"><input type="hidden" name="id" value={p.id} /><input type="hidden" name="do" value="undo" /><Send kind="link">They aren&apos;t leaving</Send></Form></div>}</>
      : run ? <Open label="They are leaving"><Leaving id={p.id} on={null} died={false} /></Open> : <p>They work here.</p>}</Sect>
  </>;
}
function Leaving({ id, on, died }: { id: string; on: Day | null; died: boolean }) {
  return <Form act={leaving} label="Leaving"><input type="hidden" name="id" value={id} /><Choose name="why" label="What happened" value={died ? 'died' : 'left'} list={[{ id: 'left', label: 'They are leaving, or have left', what: 'Pay stops on their last day. Holiday they haven\'t taken, notice pay and redundancy are added to the pay run.' }, { id: 'died', label: 'They have died', what: 'There is no National Insurance or student loan on anything paid afterwards, and no P45. What is owed goes to whoever is dealing with their affairs.' }]}>
    <When is="left"><Field label="Last day they work here"><input type="date" name="on" defaultValue={on ?? ''} required /></Field></When><When is="died"><Field label="Day they died"><input type="date" name="on" defaultValue={on ?? ''} required /></Field></When></Choose><div className="buttons"><Send>Save</Send></div></Form>;
}
export const lastWord = (e: EmployeeRow, now: Day): string | null => (!e.left_on ? null : e.died ? `Died on ${showDate(e.left_on)}` : e.left_on < now ? `Left on ${showDate(e.left_on)}` : `Leaves on ${showDate(e.left_on)}`);
