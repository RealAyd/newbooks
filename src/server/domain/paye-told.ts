import { createHash } from 'node:crypto';
import type { Ctx } from '../context';
import { isTest, practises } from '../connect/services';
import { EmployeeRow, EmployerRow, STANDS, ScheduleRow, schedules } from './pay-records';
import { type Run, expected, nextUnpaid } from './payroll';
import type { NiYear, PayYear } from './pay-year';
import { Paid, NiPaid, NiSoFar, Final, Inactive, Stat, levyDue } from '../payroll/rti';
import { Frequency, taxMonth, taxMonthDates, taxYear, taxYearEnd, taxYearName } from '../payroll/calendar';
import { STATUTORY } from '../payroll/slip';
import { type Plan, YEARS } from '../payroll/years';
import { Day, addDays, showDate } from '@/lib/dates';
import { bp, sum } from '@/lib/money';

// What HMRC has been told about pay, and what it still has to be told. Nothing is changed here.

/** One person's figures for one pay run. */
export interface Figures extends Paid { ni: Record<string, NiPaid> }
/** What a report said about one person, kept beside it so that the next report carries on from there. */
export interface Told {
  /** What HMRC has for them from the pay run once it has this report. A correction only sends the difference, and this is still the whole. */ run: Figures | null;
  number: string; title: string | null; first: string; last: string; born: Day; gender: 'F' | 'M' | null; started: boolean; left: Day | null; /** The other parent, by name. */ partner: string | null; /** The week they became a director. */ week: boolean; /** What an earlier system called them. */ moved: boolean;
  after: boolean; /** Totals for the year, and National Insurance letters, that have to be given from now on. */ known: string[]; letters: string[];
}

const NOW = ['taxable', 'tax', 'student', 'postgrad', 'benefits', 'pensionNet', 'pensionOther', 'nonTax', 'fromNet'] as const, NI = ['earned', 'employee', 'employer'] as const;
export const nothing = (): Figures => ({ taxable: 0, tax: 0, student: 0, postgrad: 0, benefits: 0, pensionNet: 0, pensionOther: 0, nonTax: 0, fromNet: 0, ni: {} });
export function plus(a: Figures, b: Figures, sign: 1 | -1 = 1): Figures {
  const out = nothing();
  for (const k of NOW) out[k] = a[k] + sign * b[k] || 0;
  for (const l of new Set([...Object.keys(a.ni), ...Object.keys(b.ni)])) out.ni[l] = Object.fromEntries(NI.map((k) => [k, (a.ni[l]?.[k] ?? 0) + sign * (b.ni[l]?.[k] ?? 0) || 0])) as unknown as NiPaid;
  return out;
}
export const isNothing = (f: Figures): boolean => NOW.every((k) => !f[k]) && Object.values(f.ni).every((n) => NI.every((k) => !n[k]));

// What has been sent -------------------------------------------------------------------------------

export interface Filed { id: string; kind: 'fps' | 'eps'; entity_id: string; tax_year: number; tax_month: number; status: string; said: any; /** The run it told HMRC about, and cancelled ones it took back. */ run: string | null; back: string[] }
/** Whether a report went to HMRC, its test service or the practice copy. Only what went to the same place counts as told. */
export const placeNow = (ctx: Ctx): { practice: boolean; test: boolean } => { const practice = practises(ctx.org); return { practice, test: !practice && isTest('hmrc_online') }; };
/** Everything HMRC has been told, or is being told, oldest first. */
export async function filed(c: Ctx): Promise<Filed[]> {
  const at = placeNow(c);
  return c.db.q<Filed>(`select f.id, f.kind, f.entity_id, f.tax_year, f.tax_month, f.status, f.said, (select r.run_id from filing_runs r where r.filing_id = f.id and r.way = 1) as run, coalesce((select jsonb_agg(r.run_id order by r.run_id) from filing_runs r where r.filing_id = f.id and r.way = -1), '[]') as back
    from filings f left join pay_runs p on p.id = f.entity_id where f.org_id = $1 and f.kind in ('fps','eps') and f.status <> 'refused' and f.practice = $2 and f.test = $3 order by f.sent_at, p.pay_day nulls last, p.number, f.tax_year, f.tax_month, f.id`, [c.org.id, at.practice, at.test]);
}
export interface State {
  last: Told | null; started: boolean; moved: boolean; partner: string | null; left: Day | null; /** Tax years they were told of as a new director in. */ weeks: number[]; /** The latest tax year HMRC has them in. */ year: number | null;
  years: Record<number, { known: string[]; letters: string[] }>; runs: Map<string, { year: number; figures: Figures; after: boolean }>;
}
const both = (a: string[], b: string[]): string[] => [...new Set([...a, ...b])];
/** What HMRC knows of one person, from every report in order. One that was refused isn't there, so whatever it would have said for the first time is still to say. */
export function stateOf(filings: Filed[], rows: Map<string, Told>): State {
  const s: State = { last: null, started: false, moved: false, partner: null, left: null, weeks: [], year: null, years: {}, runs: new Map() };
  for (const f of filings) {
    if (f.kind !== 'fps') continue;
    const t = rows.get(f.id), had = f.back.flatMap((b) => s.runs.get(b) ?? []);
    for (const b of f.back) s.runs.delete(b);
    // Anybody left out of a correction is still as HMRC had them before it.
    const now = t ? t.run : had.length ? had.reduce((n, x) => plus(n, x.figures), nothing()) : null;
    if (f.run && now) s.runs.set(f.run, { year: f.tax_year, figures: now, after: t ? t.after : had.some((x) => x.after) });
    if (!t) continue;
    const y = (s.years[f.tax_year] ??= { known: [], letters: [] });
    y.known = both(y.known, t.known); y.letters = both(y.letters, t.letters);
    Object.assign(s, { last: t, started: s.started || t.started, moved: s.moved || t.moved, partner: t.partner ?? s.partner, left: t.left, year: Math.max(s.year ?? 0, f.tax_year) });
    if (t.week) s.weeks.push(f.tax_year);
  }
  return s;
}
export async function states(c: Ctx, filings: Filed[], ids: string[]): Promise<Map<string, State>> {
  const rows = await c.db.q<{ filing_id: string; employee_id: string; said: Told }>('select filing_id, employee_id, said from filing_people where org_id = $1 and employee_id = any($2::uuid[]) and filing_id = any($3::uuid[])', [c.org.id, ids, filings.map((f) => f.id)]), by = Map.groupBy(rows, (r) => r.employee_id);
  return new Map(ids.map((id) => [id, stateOf(filings, new Map((by.get(id) ?? []).map((r) => [r.filing_id, r.said])))]));
}

// Pay days still to tell ---------------------------------------------------------------------------

export type TheRun = Run & { schedule: ScheduleRow; /** Somebody has a figure on it that isn't nothing. */ some: boolean };
/** One report to make: of a run (1), taking back a run that was cancelled after HMRC was told of it (-1), or only of people who have left (0). */
export interface Job { way: 1 | -1 | 0; run: TheRun; /** Cancelled runs for the same pay day that HMRC still has, which this one replaces. */ back: TheRun[]; /** People whose leaving hasn't been told, and who aren't otherwise on it. */ leavers: string[]; year: number }
export interface Jobs { jobs: Job[]; waits: { run: TheRun; text: string }[]; /** Runs that say just what a cancelled one before them said, so HMRC has them already. */ same: Map<string, TheRun>; filings: Filed[] }

const SLIP = `select s.*, r.tax_year, r.pay_day, r.number as run_number, r.starts_on, r.ends_on, (select coalesce(sum(l.amount), 0) from payslip_lines l where l.payslip_id = s.id and l.kind = 'benefit')::bigint as benefits,
  exists (select 1 from payslip_lines l join absences a on a.id = l.absence_id where l.payslip_id = s.id and a.kind = 'strike') as strike from payslips s join pay_runs r on r.id = s.run_id`;
export interface SlipRow { id: string; run_id: string; employee_id: string; tax_code: string; tax_week1: boolean; ni_letter: string; frequency: Frequency; after_leaving: boolean; final: boolean; loan_plan: Plan | null; pension_relief: string | null; gross: number; taxable: number; niable: number; tax: number; ni_employee: number; ni_employer: number; student: number; postgrad: number; pension_employee: number; taken: number; deducted: number; net: number; benefits: number; strike: boolean; workings: any; tax_year: number; pay_day: Day; run_number: string; starts_on: Day; ends_on: Day }
export const slipsOf = (c: Ctx, runs: string[]): Promise<SlipRow[]> => c.db.q<SlipRow>(`${SLIP} where s.org_id = $1 and s.run_id = any($2::uuid[]) order by r.pay_day, r.number, s.employee_id`, [c.org.id, runs]);
/** The last payslip each person was given, up to a day. */
export const lastSlips = (c: Ctx, ids: string[]): Promise<SlipRow[]> => c.db.q<SlipRow>(`select distinct on (x.employee_id) x.* from (${SLIP} where s.org_id = $1 and s.employee_id = any($2::uuid[]) and r.status in ${STANDS}) x order by x.employee_id, x.pay_day desc, x.run_number desc`, [c.org.id, ids]);
export function figuresOf(s: SlipRow): Figures {
  const net = s.pension_relief === 'net' ? s.pension_employee : 0, other = s.pension_employee - net;
  return {
    taxable: s.taxable, tax: s.tax, student: s.student, postgrad: s.postgrad, benefits: s.benefits, pensionNet: net, pensionOther: other,
    // Whatever was paid that tax was never due on, and whatever came off after tax.
    nonTax: s.gross - (s.taxable - s.benefits + net), fromNet: other + s.taken + s.deducted, ni: { [s.ni_letter]: { earned: s.niable, employee: s.ni_employee, employer: s.ni_employer } },
  };
}

const before = (a: Pick<Run, 'pay_day' | 'number'>, b: Pick<Run, 'pay_day' | 'number'>): number => (a.pay_day === b.pay_day ? (a.number < b.number ? -1 : a.number > b.number ? 1 : 0) : a.pay_day < b.pay_day ? -1 : 1);
/** Every run, with whether anybody was paid anything. */
export const runsOf = (c: Ctx): Promise<TheRun[]> => c.db.q<TheRun>(`select r.*, to_jsonb(s) as schedule, exists (select 1 from payslips p where p.run_id = r.id and (p.gross <> 0 or p.taxable <> 0 or p.tax <> 0 or p.ni_employee <> 0 or p.ni_employer <> 0 or p.net <> 0)) as some
  from pay_runs r join pay_schedules s on s.id = r.schedule_id where r.org_id = $1 order by r.pay_day, r.number`, [c.org.id]);
const OPEN = ['draft', 'submitted'], STAND = ['approved', 'paid'];
/** Whether anybody has been paid in a tax month, or may still be from a run that is open. */
export const paidIn = async (c: Ctx, year: number, month: number): Promise<boolean> => (await runsOf(c)).some((r) => r.tax_year === year && r.tax_month === month && (OPEN.includes(r.status) || (STAND.includes(r.status) && r.some)));

/** The reports on pay that HMRC hasn't had, in the order they should go. */
export async function runsDue(c: Ctx, e: EmployerRow): Promise<Jobs> {
  const [filings, runs, plans] = await Promise.all([filed(c), runsOf(c), schedules(c)]), has = new Set<string>(), one = new Map(runs.map((r) => [r.id, r]));
  for (const f of filings) if (f.kind === 'fps') { for (const b of f.back) has.delete(b); if (f.run) has.add(f.run); }
  const twin = (a: TheRun, b: TheRun) => a.schedule_id === b.schedule_id && a.pay_day === b.pay_day, gone = [...has].map((id) => one.get(id)!).filter((r) => r.status === 'cancelled').sort(before), waits: Jobs['waits'] = [], same: Jobs['same'] = new Map(), jobs: Job[] = [], taken = new Set<string>();
  for (const r of runs.filter((x) => STAND.includes(x.status) && x.some && !has.has(x.id))) {
    const back = gone.filter((g) => twin(g, r) && !taken.has(g.id));
    for (const g of back) taken.add(g.id);
    if (back.length && (await unchanged(c, filings, r, back))) { same.set(r.id, back.at(-1)!); continue; }
    jobs.push({ way: 1, run: r, back, leavers: [], year: r.tax_year });
  }
  for (const g of gone.filter((x) => !taken.has(x.id))) {
    const open = runs.find((r) => OPEN.includes(r.status) && twin(r, g));
    if (open) waits.push({ run: g, text: `HMRC has been told about ${g.number}, which was cancelled. ${open.number} is for the same day, so its report will put both right.` });
    else jobs.push({ way: -1, run: g, back: [], leavers: [], year: g.tax_year });
  }
  jobs.sort((a, b) => before(a.run, b.run));

  // People who have left, when no pay run is going to say so.
  const left = await c.db.q<EmployeeRow>('select e.* from employees e where e.org_id = $1 and e.left_on is not null and not e.once and exists (select 1 from filing_people p where p.employee_id = e.id and p.filing_id = any($2::uuid[])) order by lower(e.last_name), lower(e.first_names), e.number', [c.org.id, filings.map((f) => f.id)]);
  if (left.length) {
    const [known, on] = await Promise.all([states(c, filings, left.map((x) => x.id)), c.db.q<{ id: string }>('select distinct employee_id as id from payslips where org_id = $1 and run_id = any($2::uuid[])', [c.org.id, [...runs.filter((r) => OPEN.includes(r.status)).map((r) => r.id), ...jobs.filter((j) => j.way === 1).map((j) => j.run.id)]])]), coming = new Set(on.map((x) => x.id)), next = new Map<string, Day>();
    for (const s of plans) if (s.active) next.set(s.id, (await nextUnpaid(c, s, e)).start);
    const own = new Map<number, { ids: string[]; run: TheRun }>();
    for (const p of left) {
      const s = known.get(p.id)!, first = next.get(p.schedule_id), name = `${p.first_names} ${p.last_name}`;
      if (s.left || coming.has(p.id) || (first && first <= p.left_on!)) continue;
      const year = Math.max(s.year!, taxYear(p.left_on!)), last = [...s.runs.keys()].map((id) => one.get(id)!).sort(before).at(-1);
      if (!last) continue;
      const with_ = jobs.find((j) => j.way === 1 && j.year === year && j.run.pay_day >= (last.tax_year === year ? last.pay_day : j.run.pay_day));
      if (with_) { with_.leavers.push(p.id); continue; }
      // It can go with the next pay day when there is one soon.
      const soon = [addDays(c.today, 31), taxYearEnd(year)].sort()[0], open = runs.find((r) => OPEN.includes(r.status) && r.tax_year === year), day = open?.pay_day ?? (await Promise.all(plans.filter((x) => x.active).map((x) => expected(c, x, e, soon)))).filter((d): d is Day => !!d && taxYear(d) === year).sort()[0];
      if (day || p.left_on! > c.today) { waits.push({ run: last, text: `${name} ${p.left_on! > c.today ? 'leaves' : 'left'} on ${showDate(p.left_on)}. ${day ? `The report of pay on ${showDate(day)} will tell HMRC.` : 'HMRC can be told once that day has come.'}` }); continue; }
      const o = own.get(year) ?? { ids: [], run: last };
      o.ids.push(p.id); if (before(o.run, last) < 0) o.run = last;
      own.set(year, o);
    }
    for (const [year, o] of [...own].sort(([a], [b]) => a - b)) jobs.push({ way: 0, run: o.run, back: [], leavers: o.ids, year });
  }
  return { jobs, waits, same, filings };
}
/** Whether a run says exactly what HMRC already has from the cancelled ones it replaces. */
async function unchanged(c: Ctx, filings: Filed[], r: TheRun, back: TheRun[]): Promise<boolean> {
  const slips = await slipsOf(c, [r.id, ...back.map((b) => b.id)]), ids = [...new Set(slips.map((s) => s.employee_id))], known = await states(c, filings, ids);
  return ids.every((id) => {
    const s = slips.find((x) => x.run_id === r.id && x.employee_id === id), had = back.reduce((n, b) => plus(n, known.get(id)!.runs.get(b.id)?.figures ?? nothing()), nothing());
    return isNothing(plus(s ? figuresOf(s) : nothing(), had, -1)) && !(s?.final && !known.get(id)!.left);
  });
}
/** Nobody else will be paid in this tax year after a run, so its report is the year's last. */
export async function isLast(c: Ctx, e: EmployerRow, r: Pick<Run, 'pay_day' | 'number' | 'tax_year' | 'tax_month'>): Promise<boolean> {
  if (r.tax_month !== 12) return false;
  const [runs, plans, used] = await Promise.all([runsOf(c), schedules(c), c.db.q<{ id: string }>('select distinct schedule_id as id from employees where org_id = $1 and not once and (left_on is null or left_on > $2)', [c.org.id, r.pay_day])]);
  if (runs.some((x) => x.tax_year === r.tax_year && x.status !== 'cancelled' && (OPEN.includes(x.status) || before(r, x) < 0))) return false;
  for (const s of plans) if (s.active && used.some((u) => u.id === s.id) && (await nextUnpaid(c, s, e)).pays <= taxYearEnd(r.tax_year)) return false;
  return true;
}

// Tax months still to tell -------------------------------------------------------------------------

export interface Back { pay: Partial<Record<Stat, number>>; extra: Partial<Record<Stat, number>>; ni: { pay: number; extra: number } | null }
/** What a summary for a tax month said. */
export interface MonthSaid { nobody: boolean; allowance: boolean | null; recovered: Back | null; levy: { due: number; allowance: number } | null; final: Final | null; inactive: Inactive | null }
export interface MonthJob extends MonthSaid { id: string; year: number; month: number; start: Day; end: Day; /** When HMRC wants it by. */ due: Day; /** It changes what an earlier one said. */ again: boolean }
/** Each tax month has a number of its own, the same every time, so that tasks and reports can be about it. */
export const monthId = (orgId: string, year: number, month: number): string => createHash('md5').update(`${orgId} ${year} ${month}`).digest('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
const place = (year: number, month: number): number => year * 12 + month - 1, monthAt = (n: number) => { const year = Math.floor(n / 12), month = (n % 12) + 1; return { year, month, ...taxMonthDates(year, month) }; };
const alike = (a: Back | null, b: Back | null): boolean => { const all = (x: Back | null) => [...STATUTORY.flatMap((k) => [x?.pay[k] ?? 0, x?.extra[k] ?? 0]), x?.ni?.pay ?? 0, x?.ni?.extra ?? 0]; return all(a).every((n, i) => n === all(b)[i]); };

/** The summaries of a tax month that HMRC hasn't had: nobody paid, money reclaimed or held back, the levy, and the end of the year. */
export async function monthsDue(c: Ctx, e: EmployerRow, { filings, jobs: reports }: Pick<Jobs, 'filings' | 'jobs'>): Promise<{ jobs: MonthJob[]; /** Why the summary for a month that is over can't be made yet. */ wait: string | null }> {
  const walked: MonthJob[] = [], now = place(taxYear(c.today), taxMonth(c.today)), begins = place(taxYear(e.starts_on), taxMonth(e.starts_on)) + (monthAt(place(taxYear(e.starts_on), taxMonth(e.starts_on))).start < e.starts_on ? 1 : 0);
  const [runs, statutory, bills, old, plans] = await Promise.all([
    runsOf(c),
    c.db.q<{ y: number; m: number; kind: Stat; amount: number; north: number }>(`select r.tax_year as y, r.tax_month as m, l.kind, sum(l.amount)::bigint as amount, coalesce(sum(l.amount) filter (where a.ni_postcode is not null), 0)::bigint as north from payslip_lines l join payslips s on s.id = l.payslip_id join pay_runs r on r.id = s.run_id left join absences a on a.id = l.absence_id
      where l.org_id = $1 and l.kind = any($2::text[]) and r.status in ${STANDS} group by 1, 2, 3 order by 1, 2, 3`, [c.org.id, [...STATUTORY]]),
    c.db.q<{ y: number; m: number; bill: number }>(`select r.tax_year as y, r.tax_month as m, coalesce(sum(s.niable) filter (where s.ni_letter <> 'X'), 0)::bigint as bill from payslips s join pay_runs r on r.id = s.run_id where s.org_id = $1 and r.status in ${STANDS} group by 1, 2 order by 1, 2`, [c.org.id]),
    c.db.q<{ year: number; statutory: Partial<Record<Stat, number>> }>('select year, statutory from employee_before where org_id = $1 order by employee_id', [c.org.id]), schedules(c),
  ]);
  const stand = runs.filter((r) => STAND.includes(r.status)), first = Math.min(begins, ...stand.map((r) => place(r.tax_year, r.tax_month))), sent = filings.filter((f) => f.kind === 'eps').map((f) => ({ at: place(f.tax_year, f.tax_month), year: f.tax_year, said: f.said as MonthSaid }));
  // Nothing more is owed once HMRC knows that there are no employees, unless somebody has been paid since.
  const quiet = sent.flatMap((s) => s.said.inactive ?? []), ends = filings.flatMap((f) => (f.said.final && 'ceased' in f.said.final ? [f.said.final.ceased as Day] : [])).sort().at(-1), ended = ends && !stand.some((r) => r.some && r.pay_day > ends) ? ends : null;
  const missed = (await Promise.all(plans.filter((s) => s.active).map((s) => expected(c, s, e, monthAt(now).end)))).filter((d): d is Day => !!d).sort()[0] ?? null;
  let wait: string | null = null;
  for (let n = first; n <= now; n++) {
    const { year, month, start, end } = monthAt(n), y = YEARS[year], over = c.today > end, mine = runs.filter((r) => r.tax_year === year && r.tax_month === month);
    if (ended && start > ended) break;
    if (!y) { wait = `NewBooks doesn't have HMRC's rates for ${taxYearName(year)}, so it can't say anything about that tax year. Install the version that has them.`; break; }
    const paid = mine.some((r) => STAND.includes(r.status) && r.some), open = mine.find((r) => OPEN.includes(r.status)), coming = missed && missed <= end;
    if (open || coming || (!over && !paid)) {
      if (over) wait = `${open ? `${open.number} is still open` : `Nobody has been paid for ${showDate(missed)} yet`}, so the summary for ${showDate(start)} to ${showDate(end)} has to wait.`;
      break;
    }
    const was = e.before.year === year ? e.before : {}, had = sent.filter((s) => s.at === n), told = sent.filter((s) => s.year === year), last = <T,>(f: (s: MonthSaid) => T | null): T | null => had.map((s) => f(s.said)).filter((x) => x !== null).at(-1) ?? null;
    const upTo = (m: number): Back => backTo({ ...was, runs: stand.filter((r) => r.tax_year === year && r.tax_month <= m), kinds: [...old.filter((o) => o.year === year).flatMap((o) => STATUTORY.map((k) => ({ kind: k, amount: o.statutory[k] ?? 0, north: 0 }))), ...statutory.filter((s) => s.y === year && s.m <= m)] }, y.recover);
    const truth = upTo(month), before_ = last((s) => s.recovered) ?? upTo(month - 1), reclaim = !alike(truth, before_);
    if (reclaim) for (const s of [...told.map((x) => x.said.recovered), upTo(0)]) { for (const k of STATUTORY) { if (s?.pay[k] !== undefined) truth.pay[k] ??= 0; if (s?.extra[k] !== undefined) truth.extra[k] ??= 0; } if (s?.ni) truth.ni ??= { pay: 0, extra: 0 }; }
    const share = e.levy_share ?? y.levy.allowance, levied = told.some((s) => s.said.levy) || (was.levy ?? 0) > 0, levy = e.levy || levied ? { due: e.levy ? levyDue((was.paybill ?? 0) + sum(bills.filter((b) => b.y === year && b.m <= month), (b) => b.bill), y.levy.rate, share, month) : 0, allowance: share } : null, levyTold = last((s) => s.levy);
    walked.push({
      id: monthId(c.org.id, year, month), year, month, start, end, due: `${end.slice(0, 8)}19`, again: had.some((s) => s.said.recovered || s.said.levy), inactive: null, allowance: null,
      nobody: over && !paid && !had.some((s) => s.said.nobody) && !quiet.some((q) => q.from <= start && q.to >= end),
      recovered: reclaim ? truth : null, levy: levy && (levy.due > 0 || levied) && !(levyTold && levyTold.due === levy.due && levyTold.allowance === levy.allowance) ? levy : null,
      // The report of the year's last pay says that the year is finished. This does when there was none to say it.
      final: month === 12 && over && !filings.some((f) => f.tax_year === year && f.said.final) && !reports.some((j) => j.year === year && j.way === 1) ? { year: true } : null,
    });
  }
  const says = (j: MonthJob) => j.nobody || j.allowance !== null || !!j.recovered || !!j.levy || !!j.final;
  // Employment Allowance is told once a year, with whatever is going. One that was claimed before payroll moved here has been told already.
  for (const [year, list] of Map.groupBy(walked, (j) => j.year)) {
    const was = e.before.year === year ? e.before.allowance ?? 0 : 0, told = sent.filter((s) => s.year === year).map((s) => s.said.allowance).filter((x) => x !== null).at(-1) ?? was > 0;
    const claims = year === taxYear(c.today) ? e.allowance : was + sum(stand.filter((r) => r.tax_year === year), (r) => r.allowance) > 0;
    if (claims !== told) (list.findLast(says) ?? list.at(-1)!).allowance = claims;
  }
  return { jobs: walked.filter(says), wait };
}
/** What has been reclaimed so far in a year, kind by kind, agreeing to the penny with what the pay runs kept back. */
function backTo(x: { recovered?: number; compensation?: number; runs: Run[]; kinds: { kind: Stat; amount: number; north: number }[] }, rate: { usual: number; small: number }): Back {
  const total = (x.recovered ?? 0) + sum(x.runs, (r) => r.recovered), extra = (x.compensation ?? 0) + sum(x.runs, (r) => r.compensation), small = extra > 0, out: Back = { pay: {}, extra: {}, ni: null };
  const share = (rateOf: number, whole: number): { by: Partial<Record<Stat, number>>; north: number } => {
    const by: Partial<Record<Stat, number>> = {};
    for (const k of STATUTORY) { const n = sum(x.kinds.filter((s) => s.kind === k), (s) => s.amount - s.north); if (n) by[k] = bp(n, rateOf); }
    const north = bp(sum(x.kinds, (s) => s.north), rateOf), most = STATUTORY.filter((k) => by[k]).sort((a, b) => by[b]! - by[a]!)[0], odd = whole - sum(Object.values(by), (n) => n) - north;
    // Each kind is rounded by itself, so together they can be a few pennies from what was kept back.
    if (most && odd && Math.abs(odd) <= 5) by[most]! += odd;
    return { by, north };
  };
  const pay = share(small ? 10_000 : rate.usual, total), more = small ? share(rate.small - 10_000, extra) : { by: {}, north: 0 };
  out.pay = pay.by; out.extra = more.by; if (pay.north || more.north) out.ni = { pay: pay.north, extra: more.north };
  return out;
}

export const niSoFar = (y: PayYear | undefined, letter: string): NiSoFar => { const n: NiYear | undefined = y?.ni.find((x) => x.letter === letter); return { earned: n?.earned ?? 0, employee: n?.employee ?? 0, employer: n?.employer ?? 0, atLel: n?.atLel ?? 0, toPt: n?.toPt ?? 0, toUel: n?.toUel ?? 0 }; };
