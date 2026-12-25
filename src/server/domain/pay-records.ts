import { Ctx, UserError, asSystem } from '../context';
import { audit, maybe } from '../core';
import { Account, PAY_ACCOUNTS, PayAccount } from './ledger';
import { Employer, Past, Person, countsFrom, weeksFor } from '../payroll/build';
import { Frequency, Schedule, taxYear, taxYearStart } from '../payroll/calendar';
import { LEAVE, Leave, average, isFamily, longEnough, statutory, testDay } from '../payroll/leave';
import type { Scheme } from '../payroll/deductions';
import { LAST, YEARS } from '../payroll/years';
import { Day, addDays, addMonths, daysBetween, showDate } from '@/lib/dates';
import { money } from '@/lib/money';

// What payroll keeps on record: the employer, pay days, people and their time away. Changes are made in employees.ts and payroll.ts.

export interface EmployerRow {
  org_id: string; paye_office: string | null; paye_reference: string | null; accounts_reference: string | null; starts_on: Day; small_employer: boolean; allowance: boolean; levy: boolean; quarterly: boolean;
  before: { year?: number; allowance?: number; recovered?: number; compensation?: number; levy?: number; paybill?: number }; pension_name: string | null; pension_reference: string | null; pension_relief: Scheme['relief'] | null; pension_on: Scheme['on'] | null;
  pension_employer: number | null; pension_employee: number | null; pension_occupational: boolean; pension_wait: number; reenrol_on: Day | null; bank_account_id: string | null; each_person: boolean; /** Their part of the levy allowance, when connected employers share it. */ levy_share: number | null;
  /** How people reach the pension provider to opt out. */ pension_contact: string | null; email_slips: boolean;
}
export interface ScheduleRow extends Schedule { id: string; name: string; active: boolean }
export const employer = (ctx: Ctx): Promise<EmployerRow | null> => maybe<EmployerRow>(ctx, 'select * from payroll_employer where org_id = $1', [ctx.org.id]);
export const schedules = (ctx: Ctx): Promise<ScheduleRow[]> => ctx.db.q<ScheduleRow>('select * from pay_schedules where org_id = $1 order by active desc, name, id', [ctx.org.id]);
export const theEmployer = async (ctx: Ctx): Promise<EmployerRow> => { const e = await employer(ctx); if (!e) throw new UserError('Payroll hasn\'t been set up yet.'); return e; };
export const schemeOf = (e: EmployerRow): Scheme | null => (e.pension_name ? { relief: e.pension_relief!, on: e.pension_on!, employer: e.pension_employer!, employee: e.pension_employee! } : null);
export const asEmployer = (e: EmployerRow): Employer => ({ scheme: schemeOf(e), occupational: e.pension_occupational, wait: e.pension_wait, reenrol: e.reenrol_on });
/** Somebody who was paid somewhere else earlier in the tax year payroll moved here. Their tax and National Insurance carry on from there. */
export const cameWithPay = (e: Pick<EmployerRow, 'starts_on'>, p: { started_on: Day; paid_from: Day }): boolean => p.started_on < p.paid_from && p.paid_from > taxYearStart(taxYear(e.starts_on)) && taxYear(p.paid_from) === taxYear(e.starts_on);
export const yearFor = (d: Day): (typeof YEARS)[number] => {
  const y = YEARS[taxYear(d)];
  if (!y) throw new UserError(`NewBooks has HMRC's rates up to 5 April ${LAST}, so it can't work out pay for ${showDate(d)}. ${taxYear(d) > LAST ? 'Install the version of NewBooks that has the new rates.' : 'Earlier pay stays in the system it was paid from.'}`);
  return y;
};

/** The accounts payroll posts to. Any that an organisation has never had, or has stopped using, are put in place. */
export async function payAccounts(c: Ctx): Promise<Record<PayAccount, Account>> {
  const want: Record<PayAccount, [string, string, Account['type'], string]> = { wages: ['2230', 'Net wages', 'liability', 'creditors'], paye: ['2210', 'PAYE and National Insurance', 'liability', 'creditors'], pensions: ['2220', 'Pension contributions', 'liability', 'creditors'], pay_other: ['2231', 'Other deductions from pay', 'liability', 'creditors'], salaries: ['6000', 'Salaries', 'expense', 'staff_costs'], employer_ni: ['6010', 'Employer National Insurance', 'expense', 'staff_costs'], employer_pension: ['6020', 'Employer pension', 'expense', 'staff_costs'] };
  const out = {} as Record<PayAccount, Account>;
  for (const k of PAY_ACCOUNTS) {
    let a = await maybe<Account>(c, 'select * from accounts where org_id = $1 and control = $2 order by code limit 1', [c.org.id, k]);
    if (!a) {
      const [code, name, type, fs] = want[k];
      [a] = await c.db.q<Account>("insert into accounts (org_id, code, name, type, fs_line, control) select $1, (select lpad(n::text, 4, '0') from generate_series($2::int, 9999) n where not exists (select 1 from accounts x where x.org_id = $1 and x.code = lpad(n::text, 4, '0')) order by n limit 1), $3, $4, $5, $6 returning *", [c.org.id, +code, name, type, fs, k]);
      await audit(asSystem(c), 'account', a.id, 'added', `${a.code} ${a.name} added for payroll`);
    } else if (!a.active) { await c.db.q('update accounts set active = true where id = $1', [a.id]); await audit(asSystem(c), 'account', a.id, 'updated', `${a.code} ${a.name}, back in use for payroll`); }
    out[k] = a;
  }
  return out;
}

// Reading people ---------------------------------------------------------------------------------

export interface EmployeeRow {
  id: string; number: string; user_id: string | null; schedule_id: string; title: string | null; first_names: string; last_name: string; nino: string | null; born: Day; gender: 'F' | 'M' | null; address: string | null; postcode: string | null; country: string | null; email: string | null; job: string | null;
  started_on: Day; paid_from: Day; left_on: Day | null; died: boolean; tax_code: string; tax_week1: boolean; tax_from: Day; ni_basis: Person['niBasis']; ni_until: Day | null; apprentice_from: Day | null; workplace_postcode: string | null; director_from: Day | null; director_to: Day | null; director_way: 'yearly' | 'usual'; loan_plan: Person['plan']; postgrad: boolean;
  /** What the system before called them. */ old_number: string | null; /** Taken on for one payment only. */ once: boolean;
  statement: 'A' | 'B' | 'C' | null; /** They gave us the P45 from their last job. */ p45: boolean; earlier_year: number | null; earlier_pay: number; earlier_tax: number; irregular: boolean; pension: Person['pension']; pension_from: Day | null; pension_left: Day | null; pension_refund: boolean; pension_why: string | null; pension_told: Day | null; pension_notice: Day | null; pension_employee: number | null; pension_employer: number | null;
  sort_code: string | null; account_number: string | null; account_name: string | null; bank_by: string | null; bank_on: Day | null;
}
export const fullName = (e: Pick<EmployeeRow, 'first_names' | 'last_name'>): string => `${e.first_names} ${e.last_name}`;
/** Payslips that people have been given. */
export const STANDS = "('approved','paid')";
/** Everything a payslip follows from, for several people at once. Only payslips that still stand count as past. */
export async function load(c: Ctx, ids: string[], not?: string): Promise<(Person & { row: EmployeeRow })[]> {
  if (!ids.length) return [];
  const q = <T>(sql: string) => c.db.q<T & { employee_id: string }>(sql, [c.org.id, ids]);
  const rows = await c.db.q<EmployeeRow & { bank_name: string | null }>('select e.*, u.name as bank_name from employees e left join users u on u.id = e.bank_by where e.org_id = $1 and e.id = any($2::uuid[]) order by lower(e.last_name), lower(e.first_names), e.number', [c.org.id, ids]);
  const [pay, items, orders, absences, before, slips, lines, held] = await Promise.all([
    q<any>('select p.*, u.name as who from employee_pay p left join users u on u.id = p.created_by where p.org_id = $1 and p.employee_id = any($2::uuid[]) order by p.from_date'), q<any>('select * from employee_items where org_id = $1 and employee_id = any($2::uuid[]) order by created_at, name, id'),
    q<any>(`select o.*, coalesce((select sum(t.amount) from payslip_orders t join payslips s on s.id = t.payslip_id join pay_runs r on r.id = s.run_id where t.order_id = o.id and r.status in ${STANDS}), 0) as taken, coalesce(l.behind, 0) as behind, coalesce(l.guard, 0) as guard from employee_orders o left join lateral (select t.behind, t.guard from payslip_orders t join payslips s on s.id = t.payslip_id join pay_runs r on r.id = s.run_id where t.order_id = o.id and r.status in ${STANDS} order by r.pay_day desc, r.number desc limit 1) l on true where o.org_id = $1 and o.employee_id = any($2::uuid[]) order by o.received_on, o.id`),
    q<any>('select * from absences where org_id = $1 and employee_id = any($2::uuid[]) order by starts_on, created_at, id'), q<any>('select * from employee_before where org_id = $1 and employee_id = any($2::uuid[])'),
    c.db.q<any>(`select s.*, r.tax_year, r.pay_day, r.starts_on, r.ends_on, r.kind from payslips s join pay_runs r on r.id = s.run_id where s.org_id = $1 and s.employee_id = any($2::uuid[]) and r.status in ${STANDS} and r.id is distinct from $3 order by r.pay_day, r.number`, [c.org.id, ids, not ?? null]),
    c.db.q<any>(`select l.payslip_id, l.key, l.kind, l.amount, l.quantity, l.item_id, l.absence_id, l.by_hand is not null as by_hand from payslip_lines l join payslips s on s.id = l.payslip_id join pay_runs r on r.id = s.run_id where l.org_id = $1 and s.employee_id = any($2::uuid[]) and r.status in ${STANDS} and r.id is distinct from $3 order by l.payslip_id, l.line_no`, [c.org.id, ids, not ?? null]),
    c.db.q<any>(`select o.* from payslip_orders o join payslips s on s.id = o.payslip_id join pay_runs r on r.id = s.run_id where o.org_id = $1 and s.employee_id = any($2::uuid[]) and r.status in ${STANDS} and r.id is distinct from $3 order by o.payslip_id, o.order_id`, [c.org.id, ids, not ?? null]),
  ]);
  const by = <T extends { employee_id: string }>(xs: T[]) => Map.groupBy(xs, (x) => x.employee_id), P = by(pay), I = by(items), O = by(orders), A = by(absences), S = by(slips), L = Map.groupBy(lines, (l) => l.payslip_id as string), H = Map.groupBy(held, (o) => o.payslip_id as string);
  return rows.map((e) => {
    const b = before.filter((x) => x.employee_id === e.id).sort((x, y) => y.year - x.year)[0];
    return {
      row: e, id: e.id, number: e.number, name: fullName(e), born: e.born, started: e.started_on, paidFrom: e.paid_from, left: e.left_on, died: e.died, once: e.once, nino: e.nino, payee: e.account_number ? `${e.sort_code} ${e.account_number}` : null, bankOn: e.bank_on, bankBy: e.bank_name,
      code: e.tax_code, week1: e.tax_week1, taxFrom: e.tax_from, niBasis: e.ni_basis, niUntil: e.ni_until, apprenticeFrom: e.apprentice_from, directorFrom: e.director_from, directorTo: e.director_to, directorWay: e.director_way, plan: e.loan_plan, postgrad: e.postgrad,
      earlier: e.earlier_year ? { year: e.earlier_year, pay: e.earlier_pay, tax: e.earlier_tax } : null, pension: e.pension, pensionFrom: e.pension_from, pensionLeft: e.pension_left, refund: e.pension_refund, pensionEmployee: e.pension_employee, pensionEmployer: e.pension_employer,
      pay: (P.get(e.id) ?? []).map((x) => ({ from: x.from_date, basis: x.basis, amount: x.amount, hours: x.hours, works: [...x.works].map(Number), departmentId: x.department_id, fundId: x.fund_id, by: x.who })),
      items: (I.get(e.id) ?? []).map((x) => ({ id: x.id, kind: x.kind, name: x.name, amount: x.amount, from: x.starts_on, to: x.ends_on, stopAt: x.stop_at, accountId: x.account_id })),
      orders: (O.get(e.id) ?? []).map((x) => ({ id: x.id, kind: x.kind, payee: x.payee, received: x.received_on, amount: x.amount, protect: x.protect, owed: x.owed, fee: x.fee, from: x.starts_on, to: x.ends_on, taken: x.taken, behind: x.behind, guard: x.guard })),
      absences: (A.get(e.id) ?? []).map((x) => ({ id: x.id, kind: x.kind, start: x.starts_on, end: x.ends_on, entitled: x.entitled, awe: x.awe, fullPay: x.full_pay, weeks: x.weeks, had: x.had, linkedTo: x.linked_to, settledTo: x.settled_to, void: x.void })),
      before: b ? { year: b.year, taxable: b.taxable, tax: b.tax, leaving: b.leaving, ni: b.ni } : null,
      past: (S.get(e.id) ?? []).map((s): Past => ({
        year: s.tax_year, pays: s.pay_day, start: s.starts_on, end: s.ends_on, regular: s.kind === 'regular', code: s.tax_code, letter: s.ni_letter, payee: s.workings.account ? `${s.workings.sortCode} ${s.workings.account}` : null, gross: s.gross, taxable: s.taxable, niable: s.niable, tax: s.tax, student: s.student, postgrad: s.postgrad,
        nic: { employee: s.ni_employee, employer: s.ni_employer, atLel: s.at_lel, toPt: s.to_pt, toUel: s.to_uel }, pension: { employee: s.pension_employee, employer: s.pension_employer, given: s.pension_given },
        lines: (L.get(s.id) ?? []).map((l) => ({ key: l.key, kind: l.kind, amount: l.amount, quantity: l.quantity, itemId: l.item_id, absenceId: l.absence_id, byHand: l.by_hand })),
        attachable: s.workings.attachable, orders: (H.get(s.id) ?? []).map((o) => ({ id: o.order_id, amount: o.amount, fee: o.fee, asked: o.asked, protect: o.protect })),
      })),
    };
  });
}

// Time away ----------------------------------------------------------------------------------------

export interface AbsenceRow { id: string; employee_id: string; kind: Leave; starts_on: Day; ends_on: Day | null; about: Day | null; entitled: boolean; why_not: string | null; awe: number | null; awe_how: string | null; awe_typed: boolean; full_pay: boolean; weeks: number | null; linked_to: string | null; had: number; settled_to: Day | null; ssp1_on: Day | null; void: boolean; /** The other parent, whom HMRC asks about for shared parental pay. */ partner_first: string | null; partner_last: string | null; partner_nino: string | null; /** For bereavement pay in Northern Ireland. */ ni_postcode: string | null; miscarriage: boolean | null }
/** How each reason for having no sick pay begins, which is also how the right box on form SSP1 is found. */
export const NO_SICK = { baby: 'There is no sick pay in the 39 weeks', years: 'This is one of a series of linked spells', had: 'They have had the most sick pay there is', nothing: 'They were paid nothing in the eight weeks before' } as const;
const spell = (x: AbsenceRow) => ({ id: x.id, kind: x.kind, start: x.starts_on, end: x.ends_on, linkedTo: x.linked_to, void: x.void });
type Decision = Pick<AbsenceRow, 'entitled' | 'why_not' | 'awe' | 'awe_how' | 'linked_to' | 'had'>;
/**
 * Works out whether somebody can have the pay the law sets for time away, and the average earnings it follows from.
 * An average that can't be known from the pay held here is left empty, and somebody is asked for it.
 */
function decide(p: Person, a: AbsenceRow, all: AbsenceRow[], f: Frequency): Decision {
  const k = LEAVE[a.kind], no = (why_not: string): Decision => ({ entitled: false, why_not, awe: null, awe_how: null, linked_to: null, had: a.had }), typed = a.awe_typed ? { awe: a.awe, awe_how: a.awe_how } : null;
  if (!k.line) return { entitled: false, why_not: null, awe: null, awe_how: null, linked_to: null, had: 0 };
  const rest = all.filter((x) => x.id !== a.id && !x.void && x.starts_on < a.starts_on), y = YEARS[Math.max(taxYear(a.starts_on), Math.min(...Object.keys(YEARS).map(Number)))] ?? Object.values(YEARS).at(-1)!;
  const works = p.pay.findLast((x) => x.from <= a.starts_on)?.works ?? p.pay[0]?.works ?? [1, 2, 3, 4, 5], weeks = (x: AbsenceRow) => weeksFor({ pay: p.pay, left: p.left, absences: all.map(spell) }, spell(x));
  const used = (x: AbsenceRow): number => { if (x.awe === null || !x.entitled) return 0; const w = isFamily(x.kind) ? weeks(x) : null, first = countsFrom({ start: x.starts_on, settledTo: x.settled_to }, w); return statutory({ kind: x.kind, start: first, awe: x.awe, works, had: x.had, most: x.weeks ?? undefined, counts: w?.counts }, first, w?.to ?? x.ends_on ?? addDays(a.starts_on, -1)).days; };
  // Sickness within eight weeks of an earlier spell carries on from it. So does family leave for the same child.
  const before = rest.filter((x) => x.kind === a.kind && (a.kind === 'sick' ? x.ends_on && daysBetween(x.ends_on, a.starts_on) - 1 <= 56 : x.about === a.about)).sort((x, z) => (x.starts_on < z.starts_on ? 1 : -1))[0];
  const link = before ? { linked_to: before.id, had: before.had + used(before) } : { linked_to: null, had: a.had };
  if (a.kind === 'sick') {
    // Maternity pay has the 39 weeks to itself, even for somebody who came back early. Adoption pay gives way to sick pay instead.
    const baby = rest.find((x) => x.kind === 'maternity' && x.entitled && weeks(x).until! >= a.starts_on);
    if (baby) return no(`${NO_SICK.baby} that maternity pay runs for, which end on ${showDate(weeks(baby).until)}. Record this as maternity leave with the same date for the baby, and their maternity pay goes on.`);
    let first: AbsenceRow | undefined = before;
    while (first?.linked_to) { const id: string = first.linked_to; first = all.find((x) => x.id === id); }
    if (first && first.starts_on < addMonths(a.starts_on, -36)) return no(`${NO_SICK.years} of sickness that has gone on for more than three years.`);
    if (link.had >= 28 * works.length) return { ...no(`${NO_SICK.had}, which is 28 weeks in this and the spells linked to it.`), linked_to: link.linked_to };
  } else {
    if (!a.about) return no(`${k.asks} is needed to decide this.`);
    const test = testDay(a.kind, a.about);
    if (!longEnough(p.started, test)) return no(`They had to be working here by ${showDate(addDays(test, -25 * 7))} to have it, and started on ${showDate(p.started)}.`);
    if (p.left && ['maternity', 'adoption', 'paternity', 'shared'].includes(a.kind) && p.left < addDays(test, -6)) return no(`They had left by the week of ${showDate(test)}, which decides this.`);
    // Other family pay goes on after somebody leaves. Shared parental pay does only for leave that starts in the week after.
    if (p.left && a.kind === 'shared' && p.left < addDays(a.starts_on, -7)) return no(`They left on ${showDate(p.left)}, more than a week before this leave starts.`);
    if (p.left && (a.kind === 'bereavement' || a.kind === 'neonatal') && p.left < a.about) return no(`They had left by ${showDate(a.about)}, which decides this.`);
  }
  if (before && before.awe !== null && !a.awe_typed) return { entitled: true, why_not: null, awe: before.awe, awe_how: `the same as for the ${a.kind === 'sick' ? 'sickness' : 'leave'} that began on ${showDate(before.starts_on)}`, ...link };
  const upTo = a.kind === 'sick' ? addDays(a.starts_on, -1) : testDay(a.kind, a.about!), known = average(p.past.map((x) => ({ pays: x.pays, start: x.start < p.started ? p.started : x.start, end: x.end, niable: x.niable, extra: !x.regular })), f, upTo), here = p.paidFrom <= p.started, rate = p.pay.findLast((x) => x.from <= a.starts_on) ?? p.pay[0];
  const found = typed ?? (known && (known.whole || here) ? { awe: known.awe, awe_how: `${money(known.total)} paid from ${showDate(known.from)} to ${showDate(known.to)}, over ${known.over}` }
    // Nobody has paid them yet, so what they agreed to is what counts.
    : a.kind === 'sick' && here && !known && rate && (rate.basis === 'salary' || rate.hours) ? { awe: Math.floor(((rate.basis === 'salary' ? rate.amount / 52 : rate.amount * rate.hours!)) * 10_000), awe_how: rate.basis === 'salary' ? 'their salary, over 52, because they hadn\'t been paid yet' : 'their usual hours at their hourly rate, because they hadn\'t been paid yet' }
      : { awe: null, awe_how: null });
  if (a.kind === 'sick' && found.awe === 0) return { ...no(`${NO_SICK.nothing}, and sick pay is a share of that.`), awe: 0, awe_how: found.awe_how };
  if (isFamily(a.kind) && found.awe !== null && found.awe < y.family.lel * 10_000) return { ...no(`They earned ${money(Math.floor(found.awe / 10_000))} a week on average, and it has to be at least ${money(y.family.lel)}.`), awe: found.awe, awe_how: found.awe_how };
  return { entitled: true, why_not: null, ...found, ...link };
}
/** Marks a reason that a person gave, so that NewBooks doesn't decide it again. */
export const TOLD = 'As entered: ';
export const absencesOf = (c: Ctx, employeeId: string): Promise<AbsenceRow[]> => c.db.q<AbsenceRow>('select * from absences where org_id = $1 and employee_id = $2 order by starts_on, created_at, id', [c.org.id, employeeId]);
/** Decides each of somebody's absences again, oldest first, because a later one can follow from an earlier one. A person's own decision stands. */
export async function decideAll(c: Ctx, employeeId: string, only?: 'open'): Promise<void> {
  const [p] = await load(c, [employeeId]), all = await absencesOf(c, employeeId), s = (await schedules(c)).find((x) => x.id === p.row.schedule_id)!;
  for (const a of all) {
    if (a.void || (a.why_not?.startsWith(TOLD) ?? false) || (only === 'open' && a.awe !== null)) continue;
    const d = decide(p, a, all, s.frequency);
    if (['entitled', 'why_not', 'awe', 'awe_how', 'linked_to', 'had'].every((k) => (a as any)[k] === (d as any)[k])) continue;
    await c.db.q('update absences set entitled = $2, why_not = $3, awe = $4, awe_how = $5, linked_to = $6, had = $7 where id = $1', [a.id, d.entitled, d.why_not, d.awe, d.awe_how, d.linked_to, d.had]);
    Object.assign(a, d);
  }
}
