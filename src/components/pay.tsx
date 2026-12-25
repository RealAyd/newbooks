import { Choose, Ticked, When } from './choose';
import { Field } from './form';
import { Options, type Pick } from './lines';
import type { PayRow } from '@/server/payroll/build';
import { NI_BASIS } from '@/server/payroll/ni';
import type { EmployeeRow, ScheduleRow } from '@/server/domain/pay-records';
import { Day, showDate } from '@/lib/dates';
import { money, qtyText } from '@/lib/money';

/** Pounds and pence for a box, without the pound sign. */
export const box = (p: number | null | undefined): string => (p === null || p === undefined ? '' : money(p, { symbol: false }));
export const sortText = (s: string | null): string => (s ? s.replace(/(\d\d)(?=\d)/g, '$1-') : '');
/** A National Insurance number the way it is printed on a card. */
export const ninoText = (n: string | null): string => (n ? n.replace(/^(..)(..)(..)(..)(.)$/, '$1 $2 $3 $4 $5') : '');
const DAYS = [[1, 'Mon'], [2, 'Tue'], [3, 'Wed'], [4, 'Thu'], [5, 'Fri'], [6, 'Sat'], [0, 'Sun']] as const;
/** Days of the week in words, with a run of them given by its ends. */
export function daysText(works: number[]): string {
  const at = DAYS.map(([d]) => works.includes(d)), names = DAYS.map(([, n]) => n), out: string[] = [];
  for (let i = 0; i < 7; i++) { if (!at[i]) continue; let j = i; while (at[j + 1]) j++; out.push(j - i > 1 ? `${names[i]} to ${names[j]}` : names.slice(i, j + 1).join(', ')); i = j; }
  return out.join(', ');
}
export const payText = (p: Pick2<PayRow, 'basis' | 'amount'>): string => (p.basis === 'salary' ? `${money(p.amount, { round: p.amount % 100 === 0 })} a year` : `${money(p.amount)} an hour`);
type Pick2<T, K extends keyof T> = { [P in K]: T[P] };

/** Who somebody is, as HMRC asks for it. */
export function PersonFields({ p, days, colleagues, start }: { p?: EmployeeRow; days: ScheduleRow[]; colleagues: Pick[]; start?: Day }) {
  return <>
    <div className="row"><Field label="First names" hint="As on their passport or birth certificate"><input name="first" defaultValue={p?.first_names} maxLength={70} required autoComplete="off" /></Field><Field label="Last name"><input name="last" defaultValue={p?.last_name} maxLength={70} required autoComplete="off" /></Field><Field label="Title" hint="If they use one"><input name="title" defaultValue={p?.title ?? ''} maxLength={35} autoComplete="off" /></Field></div>
    <div className="row"><Field label="Date of birth"><input type="date" name="born" defaultValue={p?.born} required /></Field><Field label="Sex" hint="HMRC takes only these two"><select name="gender" defaultValue={p?.gender ?? ''} required><option value="">Choose</option><option value="F">Female</option><option value="M">Male</option></select></Field><Field label="National Insurance number" hint="Leave it empty if they have none yet"><input name="nino" defaultValue={ninoText(p?.nino ?? null)} maxLength={13} autoComplete="off" /></Field></div>
    <div className="row"><Field label="Address" hint="Up to four lines, without the postcode"><textarea name="address" rows={3} defaultValue={p?.address ?? ''} maxLength={160} /></Field><div className="stack"><Field label="Postcode"><input name="postcode" defaultValue={p?.postcode ?? ''} maxLength={10} autoComplete="off" /></Field><Field label="Country" hint="Only if it is outside the UK"><input name="country" defaultValue={p?.country ?? ''} maxLength={35} autoComplete="off" /></Field></div></div>
    <div className="row"><Field label="Job"><input name="job" defaultValue={p?.job ?? ''} maxLength={100} /></Field><Field label="Start date"><input type="date" name="started" defaultValue={p?.started_on ?? start} required /></Field><Field label="Paid"><select name="schedule" defaultValue={p?.schedule_id ?? (days.length === 1 ? days[0].id : '')} required><Options list={days.filter((d) => d.active || d.id === p?.schedule_id).map((d) => ({ id: d.id, label: d.name }))} none={days.length === 1 ? undefined : 'Choose'} /></select></Field></div>
    <div className="row"><Field label="Email" hint="Payslips can go here"><input type="email" name="email" defaultValue={p?.email ?? ''} maxLength={200} autoComplete="off" /></Field><Field label="Signs in to NewBooks as" hint="They then find their payslips there"><select name="user" defaultValue={p?.user_id ?? ''}><Options list={colleagues} none="Doesn't sign in" /></select></Field></div>
    <label className="tick"><input type="checkbox" name="irregular" value="yes" defaultChecked={p?.irregular} /><span>They work now and then, or won't be paid for three months or more<small>HMRC is told, so that it doesn't treat them as having left.</small></span></label>
    <Ticked name="once" label="They are being paid once, for a single piece of work" hint="HMRC is told that no more will follow. The payment is taxed by itself with code 0T, and there is no P45." on={!!p?.once}><Field label="Last day of the work"><input type="date" name="last_day" defaultValue={p?.once ? p.left_on ?? '' : ''} required /></Field></Ticked>
  </>;
}

/** What somebody is paid, how many hours it is for, and where the cost goes. */
export function RateFields({ p, departments, funds }: { p?: PayRow; departments: Pick[]; funds: Pick[] }) {
  return <>
    <Choose name="basis" label="How they are paid" value={p?.basis ?? 'salary'} list={[{ id: 'salary', label: 'A salary' }, { id: 'hourly', label: 'By the hour' }]}>
      <div className="row">
        <When is="salary"><Field label="Salary for a year"><input name="amount" inputMode="decimal" className="n" defaultValue={p?.basis === 'salary' ? box(p.amount) : ''} placeholder="0.00" required /></Field></When>
        <When is="hourly"><Field label="Pay for an hour"><input name="amount" inputMode="decimal" className="n" defaultValue={p?.basis === 'hourly' ? box(p.amount) : ''} placeholder="0.00" required /></Field></When>
        <When is="salary"><Field label="Hours a week" hint="To check the minimum wage"><input name="hours" inputMode="decimal" className="n" defaultValue={p?.hours ? qtyText(p.hours) : ''} placeholder="37.5" /></Field></When>
        <When is="hourly"><Field label="Hours a week" hint="Leave it empty if they change, and enter them each time"><input name="hours" inputMode="decimal" className="n" defaultValue={p?.hours ? qtyText(p.hours) : ''} /></Field></When>
      </div>
    </Choose>
    <fieldset className="choices"><legend>Days they usually work</legend><div className="days">{DAYS.map(([d, n]) => <label key={d} className="tick"><input type="checkbox" name="works" value={d} defaultChecked={(p?.works ?? [1, 2, 3, 4, 5]).includes(d)} /><span>{n}</span></label>)}</div></fieldset>
    {(departments.length > 0 || funds.length > 0) && <div className="row">{departments.length > 0 && <Field label="Department" hint="Their cost goes here"><select name="department" defaultValue={p?.departmentId ?? ''}><Options list={departments} none="None" /></select></Field>}{funds.length > 0 && <Field label="Fund"><select name="fund" defaultValue={p?.fundId ?? ''}><Options list={funds} none="No fund" /></select></Field>}</div>}
  </>;
}

const PLANS: Pick[] = [{ id: '1', label: 'Plan 1' }, { id: '2', label: 'Plan 2' }, { id: '4', label: 'Plan 4' }, { id: '5', label: 'Plan 5' }];
/** Their tax code and where it came from, their National Insurance and their student loan. */
export function TaxFields({ p, year, today }: { p?: EmployeeRow; /** The first day of the tax year they start in. */ year: Day; today: Day }) {
  return <>
    <Choose name="from" label="Where their tax code comes from" value={p ? 'code' : 'p45'} list={[
      { id: 'p45', label: 'Their P45', what: `From a job they left on or after ${showDate(year)}. If they have two, use the later one.` },
      { id: 'checklist', label: 'HMRC\'s starter checklist', what: 'When they have no P45, or it is from an earlier tax year.' },
      { id: 'code', label: p ? 'The code they have now, or a new one from HMRC' : 'A code from HMRC', what: 'A notice from HMRC wins over a P45 that arrives later.' }]}>
      <When is="checklist"><Choose name="statement" label="Which statement did they choose?" list={[
        { id: 'A', label: 'Statement A', what: 'This is their first job since 6 April, and they haven\'t had Jobseeker\'s Allowance, Employment and Support Allowance or Incapacity Benefit since then.' },
        { id: 'B', label: 'Statement B', what: 'They have had another job since 6 April but have no P45, or they have had one of those benefits since then.' },
        { id: 'C', label: 'Statement C', what: 'They have another job, or get a State, workplace or private pension.' },
        { id: '', label: 'They didn\'t choose one', what: 'They are taxed with code 0T, without any allowance, until HMRC sends a code.' }]} /></When>
      <When is="p45 code"><div className="row"><Field label="Tax code" hint="Such as 1257L, BR or S1257L"><input name="code" defaultValue={p?.tax_code ?? ''} maxLength={12} required autoComplete="off" /></Field><When is="code"><Field label="Counts from" hint="The day on the notice"><input type="date" name="on" defaultValue={p ? today : ''} /></Field></When></div>
        <label className="tick"><input type="checkbox" name="week1" value="yes" defaultChecked={p?.tax_week1} /><span>Week 1 or month 1<small>The code has W1, M1 or X beside it. Each pay day is then taxed by itself.</small></span></label></When>
      {!p?.p45 && <When is="code"><Field label="Statement on their starter checklist" hint="HMRC is told this once, with their first pay"><select name="statement" defaultValue={p?.statement ?? ''}><Options none="None, or not known" list={[{ id: 'A', label: 'A: their first job since 6 April' }, { id: 'B', label: 'B: another job since 6 April, and no P45' }, { id: 'C', label: 'C: another job or a pension' }]} /></select></Field></When>}
      <When is="p45"><div className="row"><Field label="Total pay to date" hint="From the P45, but only without week 1 or month 1"><input name="earlier_pay" inputMode="decimal" className="n" placeholder="0.00" /></Field><Field label="Total tax to date"><input name="earlier_tax" inputMode="decimal" className="n" placeholder="0.00" /></Field></div></When>
    </Choose>
    <Choose name="ni" label="National Insurance" hint="NewBooks works out the letter from this and their age, and changes it when they turn 21, 25 or State Pension age." value={p?.ni_basis ?? 'standard'} list={Object.entries(NI_BASIS).map(([id, label]) => ({ id, label }))}>
      <When is="apprentice"><Field label="Apprenticeship began"><input type="date" name="apprentice" defaultValue={p?.apprentice_from ?? ''} /></Field></When>
      <When is="freeport freeport_reduced freeport_deferred zone zone_reduced zone_deferred"><Field label="Postcode of the site they work at"><input name="workplace" defaultValue={p?.workplace_postcode ?? ''} maxLength={10} required /></Field></When>
      <When is="apprentice veteran deferred reduced freeport freeport_reduced freeport_deferred zone zone_reduced zone_deferred"><Field label="Until" hint="The last day it applies, if you know it"><input type="date" name="ni_until" defaultValue={p?.ni_until ?? ''} /></Field></When>
    </Choose>
    <Ticked name="director" label="They are a company director" hint="A director's National Insurance is worked out on the whole year." on={!!p?.director_from}>
      <div className="row"><Field label="Director from"><input type="date" name="director_from" defaultValue={p?.director_from ?? ''} required /></Field><Field label="Until" hint="If they have stopped"><input type="date" name="director_to" defaultValue={p?.director_to ?? ''} /></Field></div>
      <fieldset className="choices"><legend>How it is taken</legend><label className="tick"><input type="radio" name="director_way" value="yearly" defaultChecked={p?.director_way !== 'usual'} /><span>On the year so far<small>They pay nothing until their pay passes the limit for the year, and then the full rate.</small></span></label><label className="tick"><input type="radio" name="director_way" value="usual" defaultChecked={p?.director_way === 'usual'} /><span>Like everybody else, and put right in the last pay of the year<small>They have to agree to this.</small></span></label></fieldset>
    </Ticked>
    <Field label="Student loan" hint="From the starter checklist or HMRC's notice. If they aren't sure which plan it is, HMRC says to use Plan 5. A box 5 with Y on a P45 means that they have a loan."><select name="plan" defaultValue={p?.loan_plan ?? ''}><Options list={PLANS} none="None" /></select></Field>
    <label className="tick"><input type="checkbox" name="postgrad" value="yes" defaultChecked={p?.postgrad} /><span>They have a postgraduate loan</span></label>
  </>;
}
export function BankFields({ p, need }: { p?: EmployeeRow; need?: boolean }) {
  return <div className="row"><Field label="Sort code"><input name="sort" inputMode="numeric" defaultValue={sortText(p?.sort_code ?? null)} maxLength={10} required={need} autoComplete="off" placeholder="00-00-00" /></Field><Field label="Account number"><input name="account" inputMode="numeric" defaultValue={p?.account_number ?? ''} maxLength={12} required={need} autoComplete="off" /></Field><Field label="Name on the account" hint="If it isn't their own"><input name="account_name" defaultValue={p?.account_name ?? ''} maxLength={70} autoComplete="off" /></Field></div>;
}
