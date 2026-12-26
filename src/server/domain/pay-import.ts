import { Ctx, UserError, asSystem, inTx, need } from '../context';
import { audit, automated, one } from '../core';
import { BeforeIn, PayIn, TaxIn, addPerson, firstHere, saveBefore, setLeaving } from './employees';
import { schedules, theEmployer } from './pay-records';
import { redraft } from './payroll';
import { paperwork } from './pay-papers';
import { FREQUENCIES, taxYear, taxYearName, taxYearStart } from '../payroll/calendar';
import { LETTERS, Letter, NI_BASIS, NiBasis, letterFor } from '../payroll/ni';
import type { Plan } from '../payroll/years';
import { Day, addDays, addMonths, parseDate, showDate } from '@/lib/dates';
import { normaliseHeader, parseCsv } from '@/lib/csv';
import { parseHours, parseMoney } from '@/lib/money';
import { linesOf, listed } from '@/lib/words';
import { oneOf } from '@/lib/pick';

/** What a file of people can hold, with the headings other payroll systems use for the same thing. */
interface Column { key: string; label: string; also?: string; what: string; need?: true; soFar?: true }
export const COLUMNS: readonly Column[] = [
  { key: 'number', label: 'Payroll number', also: 'payroll id, payroll no, employee number, employee no, employee id, employee code, works number, staff number, reference, ref, number', what: 'Keep the number HMRC already knows them by. NewBooks gives one if this is empty.' },
  { key: 'old_number', label: 'Old payroll number', also: 'previous payroll id, old payroll id, previous payroll number, previous employee number', what: 'Only if they are getting a new payroll number here. HMRC is told once that it changed.' },
  { key: 'title', label: 'Title', what: 'Ms, Mr, Dr and so on.' },
  { key: 'first', label: 'First names', also: 'first name, forename, forenames, given name, given names', what: 'As on their passport or birth certificate.', need: true },
  { key: 'last', label: 'Last name', also: 'surname, family name', what: 'As on their passport or birth certificate.', need: true },
  { key: 'nino', label: 'NI number', also: 'national insurance number, national insurance no, nino, ni no, n i number', what: 'Two letters, six figures and a letter.' },
  { key: 'born', label: 'Date of birth', also: 'dob, birth date, birthday', what: 'Day first, such as 05/11/1988.', need: true },
  { key: 'sex', label: 'Sex', also: 'gender', what: 'F or M. HMRC asks for it as on their passport or birth certificate.', need: true },
  { key: 'address', label: 'Address', also: 'address 1, address line 1, home address, street', what: 'Up to four lines, with commas between them. Separate columns for each line work too.' },
  { key: 'postcode', label: 'Postcode', also: 'post code, postal code, zip', what: 'For a UK address.' },
  { key: 'country', label: 'Country', what: 'Only for an address abroad.' },
  { key: 'email', label: 'Email', also: 'email address, e mail, work email, personal email', what: 'Where payslips and letters can go.' },
  { key: 'job', label: 'Job title', also: 'job, position, role', what: 'What they do.' },
  { key: 'department', label: 'Department', also: 'dept, cost centre, cost center', what: 'Its code or name here. Their pay is charged to it.' },
  { key: 'start', label: 'Start date', also: 'date started, date joined, joined, joining date, employment start date, start, hire date', what: 'The day the job began, even if that was years ago.', need: true },
  { key: 'left', label: 'Leaving date', also: 'leave date, date left, date of leaving, left, leaver date, termination date, employment end date', what: 'Only for people who have left or are about to. Anybody who had left before payroll moved here is passed over.' },
  { key: 'schedule', label: 'Paid', also: 'pay schedule, schedule, pay day, pay frequency, frequency, pay group, payroll', what: 'The name of a pay day here, or monthly, weekly and so on. It can be empty if there is only one.' },
  { key: 'salary', label: 'Annual salary', also: 'salary, annual pay, gross salary, basic salary', what: 'For a year, before anything is taken off.' },
  { key: 'rate', label: 'Hourly rate', also: 'rate, pay rate, hourly pay', what: 'For people paid by the hour.' },
  { key: 'hours', label: 'Hours a week', also: 'weekly hours, hours per week, hours, contracted hours, contract hours', what: 'Their usual hours. NewBooks checks the minimum wage with them.' },
  { key: 'days', label: 'Working days', also: 'days worked, work days, working pattern', what: 'Such as Mon to Fri, or Mon, Tue, Thu. Monday to Friday if it is empty.' },
  { key: 'code', label: 'Tax code', also: 'code, current tax code', what: 'The code in use now, with W1 or M1 after it if it has one.', need: true },
  { key: 'letter', label: 'NI letter', also: 'ni category, ni category letter, ni table, ni table letter, ni code, nic letter, nic category, national insurance category, national insurance letter', what: 'The letter in use now, such as A or M.' },
  { key: 'workplace', label: 'Workplace postcode', also: 'employee workplace postcode, freeport postcode, investment zone postcode, site postcode', what: 'Only for people who work in a freeport or an investment zone.' },
  { key: 'director', label: 'Director since', also: 'director from, directorship start, director start date, date appointed director', what: 'For company directors only.' },
  { key: 'loan', label: 'Student loan', also: 'student loan plan, student loan type, loan plan', what: 'The plan: 1, 2, 4 or 5. Leave it empty if they have none.' },
  { key: 'postgrad', label: 'Postgraduate loan', also: 'postgrad loan, pgl', what: 'Yes or no.' },
  { key: 'pension', label: 'Pension', also: 'in pension, pension status, auto enrolment status, ae status', what: 'In, out or not yet. Not yet means they are assessed each pay day.' },
  { key: 'pension_since', label: 'Pension since', also: 'pension joined, joined pension, pension start date, pension joining date, enrolment date, opt out date, pension left', what: 'The day they joined it, or the day they left it.' },
  { key: 'sort', label: 'Sort code', also: 'bank sort code', what: 'Six figures.' },
  { key: 'account', label: 'Account number', also: 'bank account number, bank account, account no', what: 'Eight figures.' },
  { key: 'account_name', label: 'Account name', also: 'bank account name, name on account', what: 'Only if it isn\'t in their own name.' },
  { key: 'earlier_pay', label: 'Earlier job pay', also: 'previous employment pay, previous pay, p45 pay, prev emp taxable pay', what: 'From the P45 of a job they left this tax year.' },
  { key: 'earlier_tax', label: 'Earlier job tax', also: 'previous employment tax, previous tax, p45 tax, prev emp tax', what: 'From the same P45.' },
  { key: 'taxable', label: 'Taxable pay so far', also: 'taxable pay to date, taxable pay ytd, taxable gross ytd, taxable pay td, ytd taxable pay', what: 'Paid by you since 6 April, without any earlier job.', soFar: true },
  { key: 'tax', label: 'Tax so far', also: 'tax to date, tax ytd, paye ytd, tax paid ytd, tax paid to date, ytd tax, paye to date', what: 'Taken by you since 6 April.', soFar: true },
  { key: 'earned', label: 'NI pay so far', also: 'niable pay ytd, niable pay to date, gross for ni ytd, earnings for ni to date, ni earnings ytd, niable gross ytd', what: 'Earnings that National Insurance was worked out on.', soFar: true },
  { key: 'at_lel', label: 'Earnings at LEL so far', also: 'earnings at lel ytd, at lel ytd, earnings to lel ytd, ni 1a ytd, lel ytd, earnings at the lel', what: 'Up to the lower earnings limit.', soFar: true },
  { key: 'to_pt', label: 'LEL to PT so far', also: 'earnings lel to pt ytd, lel to pt ytd, earnings to pt ytd, ni 1b ytd, earnings above lel to pt', what: 'Between that and the primary threshold.', soFar: true },
  { key: 'to_uel', label: 'PT to UEL so far', also: 'earnings pt to uel ytd, pt to uel ytd, earnings to uel ytd, ni 1c ytd, earnings above pt to uel', what: 'Between that and the upper earnings limit.', soFar: true },
  { key: 'employee_ni', label: 'Employee NI so far', also: 'employee ni ytd, employee ni to date, ee ni ytd, employee nic ytd, ni employee ytd, ees ni ytd', what: 'Taken from their pay.', soFar: true },
  { key: 'employer_ni', label: 'Employer NI so far', also: 'employer ni ytd, employer ni to date, er ni ytd, employer nic ytd, ni employer ytd, ers ni ytd', what: 'Paid by you on top.', soFar: true },
  { key: 'student', label: 'Student loan so far', also: 'student loan ytd, student loan to date, student loan deductions ytd', what: 'Taken since 6 April.', soFar: true },
  { key: 'postgraduate', label: 'Postgraduate loan so far', also: 'postgraduate loan ytd, postgraduate loan to date, postgrad loan ytd, pgl ytd', what: 'Taken since 6 April.', soFar: true },
  { key: 'pension_net', label: 'Pension before tax so far', also: 'net pay pension ytd, employee pension net pay ytd', what: 'Contributions that came off pay before tax was worked out.', soFar: true },
  { key: 'pension_other', label: 'Other pension so far', also: 'employee pension ytd, employee pension to date, ee pension ytd, relief at source pension ytd, pension employee ytd', what: 'Any other contributions they have made.', soFar: true },
  ...([['smp', 'Maternity'], ['sap', 'Adoption'], ['spp', 'Paternity'], ['shpp', 'Shared parental'], ['spbp', 'Parental bereavement'], ['sncp', 'Neonatal care']] as const).map(([key, name]) => ({ key, label: `${name} pay so far`, also: `${key} ytd, ${key} to date, statutory ${name} pay ytd`, what: `Statutory ${name.toLowerCase()} pay since 6 April.`, soFar: true as const })),
];
const KEY = new Map(COLUMNS.flatMap((c) => [c.key, c.label, ...(c.also?.split(',') ?? [])].map((h) => [normaliseHeader(h), c.key] as const)));
const MORE = ['address_2', 'address_3', 'address_4', 'address_line_2', 'address_line_3', 'address_line_4', 'town', 'city', 'county'];

export interface Row { line: number; name: string; problems: string[]; notes: string[] }
export interface Imported {
  people: number; /** Left before payroll moved here, so not brought in. */ gone: number; rows: Row[]; /** Headings that mean nothing here, so nobody thinks they were read. */ ignored: string[]; /** To compare with the last report from the old system. */ soFar: { taxable: number; tax: number; employeeNi: number; employerNi: number } | null; year: string; kept: boolean;
}
class Undo extends Error {}
/** Puts back the zeros a spreadsheet drops from the front of a number. Older accounts with six or seven figures are written with them too. */
const filled = (s: string | undefined, least: number, long: number): string => { const n = (s ?? '').replace(/[\s-]/g, ''); return /^\d+$/.test(n) && n.length >= least ? n.padStart(long, '0') : s ?? ''; };
const NONE = /^(no|none|n|n\/a|nil|0|-|false)$/i, YES = /^(yes|y|true|1|x)$/i, DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
/** Working days, written as a span, a list or both. Sunday is 0. Null when it can't be read. */
export function workingDays(s: string): number[] | null {
  const out = new Set<number>(), text = s.toLowerCase().replace(/\s*(?:to|-|–|until)\s*(?=[a-z])/g, '-').replace(/\band\b|[,;/&+]/g, ' ');
  if (text.trim() === '5') return [1, 2, 3, 4, 5];
  for (const w of text.split(/\s+/).filter(Boolean)) {
    const [a, b] = w.split('-').map((x) => DAYS.indexOf(x.slice(0, 3)));
    if (a < 0 || b === -1) return null;
    for (let d = a; ; d = (d + 1) % 7) { out.add(d); if (b === undefined || d === b) break; }
  }
  return out.size ? [...out].sort() : null;
}
/** Which kind of National Insurance gives a letter at somebody's age. Null when none does. */
export function basisFor(letter: Letter, born: Day, on: Day): NiBasis | null {
  return (Object.keys(NI_BASIS) as NiBasis[]).find((b) => letterFor(born, b, null, on) === letter) ?? null;
}

/**
 * Adds everybody in a file, or nobody. The first pass keeps nothing, so that whatever is wrong can be put right in the file and the totals compared with the old system.
 */
export async function importPeople(ctx: Ctx, csv: string, keep: boolean): Promise<Imported> {
  need(ctx, 'payroll.run');
  const raw = parseCsv(csv);
  if (!raw.length) throw new UserError('There is nobody in that file. It needs a row of headings, then a row for each person. If it is a spreadsheet, save it as CSV first.');
  if (raw.length > 2_000) throw new UserError('Split the file, so that each has up to 2,000 people.');
  const heads = Object.keys(raw[0]), known = new Set(heads.map((h) => KEY.get(h)).filter(Boolean)), lacks = COLUMNS.filter((c) => c.need && !known.has(c.key));
  if (lacks.length) throw new UserError(`That file has no column for ${listed(lacks.map((c) => c.label.toLowerCase().replace(/^ni /, 'NI ')))}. Every column NewBooks reads is listed on this page.`);
  let out!: Imported;
  try {
    await inTx(ctx, async (c) => {
      const e = await theEmployer(c), all = (await schedules(c)).filter((s) => s.active), year = taxYear(e.starts_on), depts = await c.db.q<{ id: string; code: string; name: string }>('select id, code, name from departments where org_id = $1', [c.org.id]);
      if (!all.length) throw new UserError('Set up when people are paid first, under Payroll settings.');
      const logins = new Map((await c.db.q<{ id: string; email: string }>("select u.id, lower(u.email) as email from memberships m join users u on u.id = m.user_id where m.org_id = $1 and m.active and m.role <> 'supplier' and not exists (select 1 from employees e where e.org_id = m.org_id and e.user_id = u.id) order by u.id", [c.org.id])).map((u) => [u.email, u.id])), emails = raw.map((r) => Object.entries(r).find(([h, x]) => x && KEY.get(h) === 'email')?.[1].toLowerCase());
      const rows: Row[] = [], soFar = { taxable: 0, tax: 0, employeeNi: 0, employerNi: 0 };
      let early = false, gone = 0;
      const took: string[] = [];
      for (const [i, r] of raw.entries()) {
        const v: Record<string, string> = {};
        for (const [h, x] of Object.entries(r)) { const k = KEY.get(h); if (k && !v[k]) v[k] = x; }
        const row: Row = { line: i + 2, name: [v.first, v.last].filter(Boolean).join(' ') || `Row ${i + 2}`, problems: [], notes: [] }, wrong = (t: string) => { row.problems.push(t); return null; };
        // A year with two figures is taken to be this century unless that is years away.
        const date = (k: string, what: string, last = addMonths(c.today, 120)): Day | null => { if (!v[k]) return null; const d = parseDate(v[k]); return d ? (d > last && !/\d{4}/.test(v[k]) ? addMonths(d, -1200) : d) : wrong(`${what} "${v[k]}" isn't a date NewBooks can read. Write it as 05/11/1988.`); };
        const cash = (k: string): number => { if (!v[k] || NONE.test(v[k])) return 0; const n = parseMoney(v[k].replace(/^£/, '')); if (n === null) wrong(`${COLUMNS.find((x) => x.key === k)!.label} "${v[k]}" isn't an amount.`); return n ?? 0; };
        const born = date('born', 'The date of birth', c.today), start = date('start', 'The start date'), left = date('left', 'The leaving date'), sex = /^(f|female|woman)$/i.test(v.sex ?? '') ? 'F' : /^(m|male|man)$/i.test(v.sex ?? '') ? 'M' : null;
        const paid = (v.schedule ?? '').trim().toLowerCase(), like = paid.replace(/[^a-z]/g, ''), when = !paid && all.length === 1 ? all[0] : all.find((s) => s.name.toLowerCase() === paid) ?? ((xs) => (xs.length === 1 ? xs[0] : null))(all.filter((s) => { const n = FREQUENCIES[s.frequency].name.toLowerCase().replace(/[^a-z]/g, ''); return !!like && (n === like || (s.frequency === 'fortnight' && /^(fortnight|biweek|2week|twoweek)/.test(like)) || (s.frequency === 'four_weeks' && /^(four|lunar)/.test(like)) || (s.frequency === 'month' && /^month|^calendarmonth/.test(like)) || (s.frequency === 'week' && /^week/.test(like))); }));
        if (left && left < (when ? [when] : all).map((s) => firstHere(s, e.starts_on).start).sort()[0]) { gone++; rows.push({ ...row, problems: [], notes: [`Left on ${showDate(left)}, before payroll moved here, so they aren't brought in.`] }); continue; }
        if (!v.born) wrong('The date of birth is missing.');
        if (!v.start) wrong('The start date is missing.');
        if (!when) wrong(paid ? `"${v.schedule}" isn't one of your pay days, which are ${listed(all.map((s) => s.name))}.` : `Say when they are paid. Your pay days are ${listed(all.map((s) => s.name))}.`);
        const dept = v.department ? depts.find((d) => [d.code, d.name].some((x) => x.toLowerCase() === v.department.toLowerCase())) ?? wrong(`"${v.department}" isn't a department here. Add it under Settings, or change the file.`) : null;
        const salary = cash('salary'), rate = cash('rate'), hours = v.hours ? parseHours(v.hours.replace(/\s*h(ou)?rs?\b.*$/i, '')) ?? wrong(`"${v.hours}" isn't a number of hours.`) : null, works = v.days ? workingDays(v.days) ?? wrong(`"${v.days}" doesn't say which days they work. Write them as Mon to Fri, or Mon, Tue, Thu.`) : undefined;
        if (!salary === !rate) wrong(salary ? 'There is a salary and an hourly rate. Leave one of them empty.' : 'There is no salary or hourly rate.');
        const letter = (v.letter ?? '').trim().toUpperCase().slice(0, 1) as Letter, age = born ? letterFor(born, 'standard', null, c.today) : 'A';
        let basis: NiBasis = 'standard';
        if (letter && !oneOf(LETTERS, letter)) wrong(`"${v.letter}" isn't a National Insurance letter.`);
        else if (letter && born) { const b = basisFor(letter, born, c.today); if (b) basis = b; else row.notes.push(`The file says National Insurance letter ${letter} (${LETTERS[letter][0].toLowerCase()}${LETTERS[letter].slice(1)}), but at their age it is ${age}. NewBooks uses ${age}.`); }
        if (letter === 'H') row.notes.push('Check the day their apprenticeship began, on their page. NewBooks has used their start date.');
        // The postgraduate loan is called plan 3 in some systems.
        const loan = (v.loan ?? '').trim(), after = /3|post|pg/i.test(loan) || YES.test(v.postgrad ?? ''), plans = [...new Set(loan.replace(/\d{3,}/g, '').match(/[1245]/g) ?? [])] as Plan[], plan = plans.length === 1 ? plans[0] : !loan || NONE.test(loan) || (!plans.length && after) ? null : wrong(plans.length ? `"${v.loan}" is more than one student loan plan. Give the one HMRC told you to use.` : `"${v.loan}" isn't a student loan plan. It is 1, 2, 4 or 5.`);
        const director = date('director', 'The day they became a director'), since = date('pension_since', 'The day they joined or left the pension'), said = (v.pension ?? '').trim().toLowerCase(), state = !said || /^(not|assess|no|n|n\/a|none|eligible|entitled|non[- ]eligible|postponed|deferred|worker)\b/.test(said) ? 'assess' : /^(in|yes|y|enrolled|member|active|opted in|joined)\b/.test(said) || (e.pension_name && said === e.pension_name.toLowerCase()) ? 'in' : /^(out|opted out|left|ceased|opt out)\b/.test(said) ? 'out' : wrong(`"${v.pension}" doesn't say whether they are in the pension. Write in, out or not yet.`);
        if (state === 'in' && !e.pension_name) wrong('They are in a pension, but none has been set up here. Add it under Payroll settings first.');
        const address = v.address?.includes('\n') ? v.address.split('\n') : (v.address ?? '').split(','), lines = linesOf(...address, ...MORE.map((k) => r[k])).map((l) => l.trim()).filter(Boolean);
        const pay = { taxable: cash('taxable'), tax: cash('tax'), student: cash('student'), postgrad: cash('postgraduate'), pensionNet: cash('pension_net'), pensionOther: cash('pension_other') }, ni = { earned: cash('earned'), atLel: cash('at_lel'), toPt: cash('to_pt'), toUel: cash('to_uel'), employee: cash('employee_ni'), employer: cash('employer_ni') };
        const statutory = Object.fromEntries((['smp', 'sap', 'spp', 'shpp', 'spbp', 'sncp'] as const).map((k) => [k, cash(k)]).filter(([, n]) => n)), any = [...Object.values(pay), ...Object.values(ni), ...Object.values(statutory)].some(Boolean);
        if ((ni.employee || ni.employer) && !ni.earned) wrong('National Insurance so far needs the earnings it was worked out on, and how they fall between the limits.');
        const [oldPay, oldTax] = [cash('earlier_pay'), cash('earlier_tax')], p45 = !!(oldPay || oldTax) && !!start && taxYear(start) >= year;
        if ((oldPay || oldTax) && !p45) row.notes.push('Pay from an earlier job only counts in the tax year they started, so it was left out.');
        if (left && start && left < start) wrong('The leaving date is before the start date.');
        rows.push(row);
        if (row.problems.length || !born || !start || !when) continue;
        const sort = filled(v.sort, 5, 6), account = filled(v.account, 6, 8), mail = v.email?.toLowerCase(), login = mail && emails.filter((x) => x === mail).length === 1 ? logins.get(mail) : undefined;
        for (const [what, was, now] of [['sort code', v.sort, sort], ['account number', v.account, account]] as const) if (was && now.length > was.replace(/\D/g, '').length) row.notes.push(`Their ${what} was ${was} in the file. NewBooks put back the 0 at the front, which spreadsheets drop.`);
        try {
          await inTx(c, async (d) => {
            const money: PayIn = { from: start, basis: salary ? 'salary' : 'hourly', amount: salary || rate, hours: hours || null, works: works ?? undefined, departmentId: dept?.id ?? null };
            const tax: TaxIn = { from: p45 ? 'p45' : 'code', code: v.code, earlierPay: oldPay, earlierTax: oldTax, niBasis: basis, directorFrom: director, plan: plan as Plan | null, postgrad: after, workplace: v.workplace };
            const { id } = await addPerson(d, { details: { title: v.title, firstNames: v.first ?? '', lastName: v.last ?? '', nino: v.nino, born, gender: sex, address: lines.length > 4 ? [...lines.slice(0, 3), lines.slice(3).join(', ')].join('\n') : lines.join('\n'), postcode: v.postcode, country: /^(uk|united kingdom|england|scotland|wales|northern ireland|great britain|gb)$/i.test(v.country ?? '') ? null : v.country, email: v.email, job: v.job, scheduleId: when.id, startedOn: start, userId: login, oldNumber: v.old_number }, pay: money, tax, bank: sort || account ? { sortCode: sort, accountNumber: account, accountName: v.account_name } : null, number: v.number }, true);
            const p = await one<{ paid_from: Day }>(d, 'select paid_from from employees where org_id = $1 and id = $2', [d.org.id, id]), moved = p.paid_from > start, owes = moved && p.paid_from > taxYearStart(year);
            if (left) await setLeaving(d, id, left);
            if (login) row.notes.push('They sign in here with that email address, so they see their own payslips when they do.');
            // Whoever joined under the old payroll was written to by it. Anybody who joins from here on has a letter from NewBooks.
            const joined = state !== 'in' ? null : since ?? (moved ? addDays(p.paid_from, -1) : start);
            if (state !== 'assess') await d.db.q('update employees set pension = $2, pension_from = $3, pension_told = $4, pension_left = $5 where id = $1', [id, state, joined, joined && joined < p.paid_from ? joined : null, state === 'out' ? since : null]);
            if (joined && !since) row.notes.push(`The file doesn't say when they joined the pension. NewBooks has used ${showDate(joined)}.`);
            if (any && moved && !owes) early = true;
            else if (any && !moved) row.notes.push('They started after payroll moved here, so their figures so far were left out.');
            else if (any) {
              const b: BeforeIn = { year, ...pay, ni: ni.earned ? [{ letter: letter || age, ...ni }] : [], statutory };
              await saveBefore(d, id, b, true);
              soFar.taxable += pay.taxable; soFar.tax += pay.tax; soFar.employeeNi += ni.employee; soFar.employerNi += ni.employer;
            } else if (owes) row.notes.push(`The file doesn't say what they were paid earlier in ${taxYearName(year)}. NewBooks asks for that before they can be paid.`);
            if (!v.account) row.notes.push('No bank details.');
            took.push(id);
          });
        } catch (x) { if (!(x instanceof UserError)) throw x; row.problems.push(x.message); }
      }
      const bad = rows.some((x) => x.problems.length);
      out = { people: rows.length - gone, gone, rows: rows.filter((x) => x.problems.length || x.notes.length), ignored: heads.filter((h) => !KEY.has(h) && !MORE.includes(h)).map((h) => h.replace(/_/g, ' ')), soFar: soFar.taxable || soFar.tax || soFar.employeeNi ? soFar : null, year: taxYearName(year), kept: keep && !bad };
      if (early) out.rows.unshift({ line: 0, name: 'Everybody', problems: [], notes: [`Payroll starts here with the first pay of ${taxYearName(year)}, so figures from earlier weren't needed and have been left out.`] });
      if (!out.kept) throw new Undo();
      if (!took.length) throw new UserError('Everybody in that file had left before payroll moved here.');
      await audit(c, 'payroll', c.org.id, 'updated', `${took.length} ${took.length === 1 ? 'person' : 'people'} brought in from a file`);
      for (const id of took) await automated(asSystem(c), 'person_in', 'employee', id);
      await redraft(c);
      await paperwork(c);
    });
  } catch (x) { if (!(x instanceof Undo)) throw x; }
  return out;
}
