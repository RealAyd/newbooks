import type { TaxYear } from './years';
import { FREQUENCIES, Frequency, Period, Schedule, nextPeriod, periodOn, taxMonth, taxWeek, taxYear, taxYearEnd, taxYearStart } from './calendar';
import { NI_BASIS, NiBasis, LETTERS, Letter, ageOn, letterFor } from './ni';
import { LEAVE, Leave, Micro, Weeks, isFamily, payWeeks, statutory, workDays } from './leave';
import { Held, Order, OrderKind, ORDERS, STANDING, Scheme, Standing, Taken, standing } from './deductions';
import { ENDING, LINES, Line, LineKind, NiToDate, STATUTORY, Slip, SlipIn, WAGES, work } from './slip';
import { readCode } from './paye';
import type { Plan } from './years';
import { Day, addDays, addMonths, daysBetween, showDate, showMonth, showDay, weekday } from '@/lib/dates';
import { lineTotal, money, mulDiv, qtyText, sum } from '@/lib/money';
import { listed } from '@/lib/words';

/** Turns what is known about somebody into the lines of one payslip, and says what a person should look at. No database here. */
export interface PayRow { from: Day; basis: 'salary' | 'hourly'; amount: number; /** A week. None for somebody whose hours vary. */ hours: number | null; works: number[]; departmentId: string | null; fundId: string | null; /** Who entered it. */ by?: string | null }
export interface Item { id: string; kind: 'bonus' | 'commission' | 'other' | 'benefit' | 'expenses' | 'sacrifice' | 'deduct'; name: string; amount: number; from: Day; to: Day | null; /** Ends once this much has gone through in total. */ stopAt: number | null; accountId: string | null }
export interface OrderRow { id: string; kind: OrderKind; payee: string; received: Day; amount: number; protect: number; owed: number | null; fee: boolean; from: Day; to: Day | null; /** Taken on earlier payslips. */ taken: number; /** Carried from the last one. */ behind: number; guard: number }
export interface Absence { id: string; kind: Leave; start: Day; end: Day | null; entitled: boolean; awe: Micro | null; fullPay: boolean; weeks: number | null; had: number; /** Earlier leave for the same child, or sickness this carries on from. */ linkedTo: string | null; settledTo: Day | null; void: boolean }
export interface PastLine { key: string; kind: LineKind; amount: number; quantity: number | null; itemId: string | null; absenceId: string | null; byHand: boolean }
/** An earlier payslip that still stands. */
export interface Past {
  year: number; pays: Day; start: Day; end: Day; regular: boolean; code: string; letter: Letter; /** The account it was paid to. */ payee: string | null;
  gross: number; taxable: number; niable: number; tax: number; student: number; postgrad: number; nic: { employee: number; employer: number; atLel: number; toPt: number; toUel: number };
  pension: { employee: number; employer: number; given: number }; lines: PastLine[]; /** Pay that orders could be taken from, and what each one took. */ attachable: number; orders: Omit<Taken, 'behind' | 'guard'>[];
}
export interface Before { year: number; taxable: number; tax: number; leaving: number; ni: NiToDate[] }
export interface Person {
  id: string; number: string; name: string; born: Day; started: Day; /** The first day paid here. Anything earlier was paid somewhere else. */ paidFrom: Day; left: Day | null; /** Their last day is the day they died. */ died?: boolean; /** Taken on for one payment only, which has rules of its own. */ once?: boolean; nino: string | null; payee: string | null; bankOn: Day | null; bankBy: string | null;
  code: string; week1: boolean; taxFrom: Day; niBasis: NiBasis; niUntil: Day | null; apprenticeFrom: Day | null; directorFrom: Day | null; directorTo: Day | null; directorWay: 'yearly' | 'usual';
  plan: Plan | null; postgrad: boolean; earlier: { year: number; pay: number; tax: number } | null;
  pension: 'assess' | 'in' | 'out' | 'none'; pensionFrom: Day | null; pensionLeft: Day | null; /** They opted out in time to have everything back. */ refund: boolean; pensionEmployee: number | null; pensionEmployer: number | null;
  pay: PayRow[]; items: Item[]; orders: OrderRow[]; absences: Absence[]; before: Before | null; past: Past[];
}
export interface Employer { scheme: Scheme | null; occupational: boolean; /** Months before somebody new is assessed for a pension. */ wait: number; reenrol: Day | null }
export interface RunIn { kind: 'regular' | 'extra'; schedule: Schedule; period: Pick<Period, 'start' | 'end' | 'pays'>; y: TaxYear }
/** A line somebody typed: a change to one that NewBooks works out, or one of their own. */
export interface Typed { key: string; kind: LineKind; name: string; amount: number; quantity: number | null; rate: number | null; accountId: string | null; note: string | null; by: string }
export interface Made extends Line { key: string; absenceId?: string | null; by?: string | null; was?: number | null; note?: string | null }
/** Who has to hear when less than an order asks for could be taken. */
const COURT = (taken: number): string => (taken ? '' : 'Tell the courts\' payment office (CAPS) that nothing could be taken, and why.'), BENEFIT = (taken: number): string => (taken ? '' : 'Tell DWP that nothing was taken, and why.');
const TELL: Record<OrderKind, (taken: number) => string> = { child: () => 'Send the Child Maintenance Service an updated payment schedule.', court: COURT, debt: COURT, fine: COURT, council: () => '', council_wales: () => '', benefit: BENEFIT, benefit_higher: BENEFIT, benefit_fixed: BENEFIT };
export type Level = 'stop' | 'look' | 'note';
/** `known` is set when the list of changes from last time gives the reason as well, so a pay run doesn't say it twice. */
export interface Flag { level: Level; text: string; known?: boolean }
export const NO_HOURS = 'Enter the hours they worked. Enter 0 if there were none.';
export interface Built {
  slip: Slip; lines: Made[]; in: SlipIn; code: string; week1: boolean; letter: Letter; after: boolean; final: boolean; enrolled: Day | null; standing: Standing; hours: number | null;
  pay: PayRow | null; given: number; flags: Flag[]; /** There is a day in this period that they haven't been paid for yet. */ due: boolean;
}

const later = (...d: (Day | null | undefined)[]): Day => d.filter((x): x is Day => !!x).reduce((a, b) => (a > b ? a : b)), sooner = (a: Day, b: Day | null | undefined): Day => (b && b < a ? b : a);
/** "November 2026" for a month, "week to 13 November" for a week. */
export const periodName = (s: Pick<Schedule, 'frequency'>, p: Pick<Period, 'start' | 'end'>): string => (s.frequency === 'month' ? showMonth(p.start) : `${s.frequency === 'week' ? 'week' : `${FREQUENCIES[s.frequency].weeks} weeks`} to ${showDay(p.end)}`);
/** Payments in the same one of these are added together for National Insurance: a tax month, or tax weeks counted off from 6 April. */
export const earningsPeriod = (f: Frequency, d: Day): string => `${taxYear(d)}/${f === 'month' ? taxMonth(d) : Math.ceil(taxWeek(d) / FREQUENCIES[f].weeks)}`;
const PER = { salary: 'a year', hourly: 'an hour' };
/** The pay period that pays on or after a day. */
export function firstPeriod(s: Schedule, from: Day): Period { let p = periodOn(s, addMonths(from, -2)); while (p.pays < from) p = nextPeriod(s, p); return p; }

/** A pay period, and the days of it that its own pay is for. Those are all of them, unless somebody has moved to other pay days and had been paid for some already. */
export interface Span { start: Day; end: Day; from: Day; to: Day }
/**
 * Shares out every day up to the end of a pay period, so that each is paid for once however often somebody's pay days have changed. Periods
 * that have been paid keep the dates they had then. After them come any that were missed, by the pay days they are on now, and this one is last.
 */
export function spans(p: Pick<Person, 'past' | 'paidFrom' | 'started'>, s: Schedule, per: Pick<Period, 'start' | 'end'>): { back: Span[]; now: Span } {
  const back: Span[] = [], paid = new Set(p.past.flatMap((x) => [...(x.regular ? [x.start] : []), ...x.lines.flatMap((l) => (l.key.startsWith('back:') ? [l.key.slice(5)] : []))]));
  // Somebody's pay periods are all as long as each other, so one can only share the first days of another, or the last.
  const rest = (k: Pick<Period, 'start' | 'end'>): Span => ({ start: k.start, end: k.end, from: back.reduce((d, x) => (x.start <= k.start && x.end >= k.start ? later(d, addDays(x.end, 1)) : d), k.start), to: back.reduce((d, x) => (x.start <= k.end && x.end >= k.end ? sooner(d, addDays(x.start, -1)) : d), k.end) });
  for (const d of paid) back.push(rest(periodOn({ ...s, anchor: d }, d)));
  for (let k = periodOn(s, later(p.paidFrom, p.started)); k.start < per.start; k = nextPeriod(s, k)) { const x = rest(k); if (!paid.has(k.start) && x.from <= x.to) back.push(x); }
  const now = rest(per);
  return { back: back.sort((a, b) => (a.start < b.start ? -1 : 1)), now };
}

interface Part { row: PayRow; from: Day; to: Day; days: number; of: number; amount: number; quantity: number | null }
/** Pay for a period, or for some of its days, in one part for each rate of pay they were on. A part of a period is shared out by the days they work. */
export function earned(p: Person, s: Schedule, per: Pick<Span, 'start' | 'end'> & Partial<Span>): Part[] {
  const from = later(per.from ?? per.start, p.started, p.paidFrom), to = sooner(per.to ?? per.end, p.left), rows = [...p.pay].sort((a, b) => (a.from < b.from ? -1 : 1));
  if (from > to) return [];
  return rows.map((row, i) => ({ row, from: i ? later(from, row.from) : from, to: rows[i + 1] ? sooner(to, addDays(rows[i + 1].from, -1)) : to })).filter((x) => x.from <= x.to).map(({ row, from, to }) => {
    const of = workDays(row.works, per.start, per.end), days = workDays(row.works, from, to);
    if (row.basis === 'salary') { const full = mulDiv(row.amount, 1, FREQUENCIES[s.frequency].times); return { row, from, to, days, of, amount: from === per.start && to === per.end ? full : of ? mulDiv(full, days, of) : 0, quantity: null }; }
    const quantity = row.hours === null ? null : Math.round((row.hours / row.works.length) * days * 100) / 100;
    return { row, from, to, days, of, amount: quantity === null ? 0 : lineTotal(quantity, row.amount), quantity };
  });
}
/** What the days of an absence in a period would have been paid. */
function worth(p: Person, s: Schedule, per: Span, from: Day, to: Day): { days: number; amount: number } {
  let days = 0, amount = 0;
  for (const x of earned(p, s, per)) {
    const a = later(x.from, from), b = sooner(x.to, to);
    if (a > b) continue;
    const n = workDays(x.row.works, a, b);
    days += n;
    if (x.row.basis === 'salary') amount += x.of ? mulDiv(mulDiv(x.row.amount, 1, FREQUENCIES[s.frequency].times), n, x.of) : 0;
    else if (x.row.hours !== null) amount += x.days && n === x.days ? x.amount : lineTotal(Math.round((x.row.hours / x.row.works.length) * n * 100) / 100, x.row.amount);
  }
  return { days, amount };
}
const days = (n: number): string => `${qtyText(n)} day${n === 1 ? '' : 's'}`;
/** The code for pay that has no allowance: 0T, with the letter for Scotland or Wales if they have one. */
export const zero = (code: string): string => ({ S: 'S0T', C: 'C0T', uk: '0T' })[readCode(code)?.region ?? 'uk'];

/** The last day an absence can be paid for. Family pay goes on after somebody leaves, up to the end of the week in which they die. Sick pay ends with the job. */
const lastPaid = (p: Person, a: Absence): Day | null => (!p.left || !isFamily(a.kind) || (p.died && p.left < a.start) ? p.left : !p.died ? null : addDays(a.start, Math.floor(daysBetween(a.start, p.left) / 7) * 7 + 6));
/** The weeks somebody's family pay covers. Nobody works after they have left. */
export function weeksFor(p: Pick<Person, 'pay' | 'left'> & { absences: Pick<Absence, 'id' | 'kind' | 'start' | 'end' | 'linkedTo' | 'void'>[] }, a: Pick<Absence, 'id' | 'kind' | 'start' | 'end' | 'linkedTo' | 'void'>): Weeks {
  const rows = [...p.pay].sort((x, y) => (x.from < y.from ? -1 : 1));
  return payWeeks(a, p.absences, (d) => !(p.left && d > p.left) && !!(rows.findLast((x) => x.from <= d) ?? rows[0])?.works.includes(weekday(d)));
}
/** The first day counted here. What was paid before payroll came to NewBooks is told to us as a number of days, so counting starts the day after. */
export const countsFrom = (a: Pick<Absence, 'start' | 'settledTo'>, w: Weeks | null): Day => (a.settledTo ? addDays(a.settledTo, 1) : w?.from ?? a.start);

/** The last day that somebody's family pay can run to, or null when it has nothing left to run. */
export function familyUntil(p: Person, on: Day): { pay: string; until: Day } | null {
  const runs = p.absences.filter((a) => isFamily(a.kind) && a.entitled && !a.void).map((a) => { const w = weeksFor(p, a); return { pay: LEAVE[a.kind].pay!.toLowerCase(), until: sooner(sooner(sooner(addDays(countsFrom(a, w), Math.min(LEAVE[a.kind].weeks, a.weeks ?? 39) * 7 - a.had - 1), w.until), w.to), lastPaid(p, a)) }; });
  return runs.filter((x) => x.until > on).sort((a, b) => (a.until < b.until ? 1 : -1))[0] ?? null;
}

/** The lines that follow from what is on record. Anything paid late, or paid wrongly before, comes out as the difference. */
function automatic(p: Person, r: RunIn): { lines: Made[]; flags: Flag[]; family: number; normal: number; due: boolean; /** This period, or the one before it, was shared with other pay days. */ shared: boolean } {
  const lines: Made[] = [], flags: Flag[] = [], s = r.schedule, per = r.period, { back, now: mine } = spans(p, s, per), now = earned(p, s, mine), normal = sum(now, (x) => x.amount), start = later(p.paidFrom, p.started), due = later(mine.from, start) <= sooner(mine.to, p.left);
  const short = (k: Span): boolean => k.from > k.start || k.to < k.end, before = p.past.findLast((x) => x.regular)?.start;
  if (due && short(mine)) {
    // They have just moved here from other pay days, whose weeks began on another day.
    const n = sum(earned(p, s, { start: per.start, end: per.end }), (x) => x.days) - sum(now, (x) => x.days), week = s.frequency === 'week' ? 'this week' : `these ${FREQUENCIES[s.frequency].weeks} weeks`;
    if (now.some((x) => x.quantity === null && x.row.basis === 'hourly')) flags.push({ level: 'look', text: `They have already been paid for part of ${week}, because their pay days changed. Enter only the hours they worked from ${showDate(mine.from)} to ${showDate(mine.to)}.` });
    else if (n) flags.push({ level: 'look', text: `They have already been paid for ${days(n)} of ${week}, because their pay days changed.` });
  }
  for (const x of now) {
    const whole = now.length === 1 && x.days === x.of, key = `pay:${x.row.from}`;
    lines.push(x.row.basis === 'salary' ? { key, kind: 'salary', name: whole ? 'Salary' : `Salary, ${x.days} of ${x.of} working days`, amount: x.amount } : { key, kind: 'hours', name: whole ? 'Hours worked' : `Hours worked from ${showDate(x.from)}`, amount: x.amount, quantity: x.quantity ?? 0, rate: x.row.amount });
  }
  // Earlier periods, worked out again from what is on record now.
  const recent = addMonths(per.start, -12);
  for (const k of back.filter((b) => b.start >= recent)) {
    const parts = earned(p, s, k), was = p.past.flatMap((x) => (x.regular && x.start === k.start ? x.lines.filter((l) => l.key.startsWith('pay:')) : []).concat(x.lines.filter((l) => l.key === `back:${k.start}`)));
    // Somebody decided what those lines should be, or the hours were only known then.
    if (was.some((l) => l.byHand) || parts.some((x) => x.row.basis === 'hourly' && x.row.hours === null)) continue;
    const more = sum(parts, (x) => x.amount) - sum(was, (l) => l.amount);
    if (more) lines.push({ key: `back:${k.start}`, kind: parts[0]?.row.basis === 'hourly' ? 'hours' : 'salary', name: more > 0 ? `Back pay, ${periodName(s, k)}` : `Paid too much, ${periodName(s, k)}`, amount: more });
  }
  let family = 0;
  for (const a of p.absences) {
    const kind = LEAVE[a.kind], weeks = isFamily(a.kind) && a.entitled ? weeksFor(p, a) : null, first = countsFrom(a, weeks), from = later(a.start, a.settledTo && addDays(a.settledTo, 1), start), last = weeks ? weeks.to : a.end, all = [...back, mine].filter((k) => k.from <= k.to && k.to >= later(first, start) && !(last && k.from > last)), done = p.past.flatMap((x) => x.lines.filter((l) => l.absenceId === a.id));
    let off = 0, stat = 0, away = 0, on = 0, now = 0;
    if (!a.void) for (const k of all) {
      // Whole weeks are paid for, so family pay can cover days on either side of the leave that they don't work.
      const stop = lastPaid(p, a), f = later(from, k.from), t = sooner(sooner(k.to, a.end), stop), pf = later(first, start, k.from), pt = sooner(sooner(k.to, last), stop);
      if (f > t && pf > pt) continue;
      const w = f > t ? { days: 0, amount: 0 } : worth(p, s, k, f, t), rows = [...p.pay].sort((x, y) => (x.from < y.from ? -1 : 1)), works = (rows.findLast((x) => x.from <= f) ?? rows[0]).works;
      const paid = kind.line && a.entitled && a.awe !== null && pf <= pt ? statutory({ kind: a.kind, start: first, began: a.start, awe: a.awe, works, had: a.had, most: a.weeks ?? undefined, counts: weeks?.counts }, pf, pt) : { amount: 0, days: 0 };
      off += w.days; stat += paid.amount; on += paid.days;
      away += a.fullPay ? Math.min(paid.amount, w.amount) : w.amount;
      if (k === mine) now = paid.amount;
      if (kind.line && a.entitled && a.awe === null && k === mine) flags.push({ level: 'stop', text: `Enter their average weekly earnings for the ${kind.name.toLowerCase()} absence that began on ${showDate(a.start)}.` });
    }
    for (const d of a.void || a.awe === null ? [] : weeks?.lost ?? []) if (d <= per.end && addDays(d, 6) >= per.start) flags.push({ level: 'look', text: `There is no ${kind.pay!.toLowerCase()} for the week that began on ${showDate(d)}, because they ${p.absences.some((x) => x.kind === 'sick' && x.entitled && !x.void && x.start <= addDays(d, 6) && (!x.end || x.end >= d)) ? 'had sick pay' : 'worked'} in it.` });
    const had = (k: 'away' | 'stat') => done.filter((l) => (l.kind === 'away') === (k === 'away'));
    const less = away + sum(had('away'), (l) => l.amount), more = stat - sum(had('stat'), (l) => l.amount), n = off - sum(had('away'), (l) => l.quantity ?? 0), m = on - sum(had('stat'), (l) => l.quantity ?? 0);
    if (less) lines.push({ key: `away:${a.id}`, kind: 'away', name: a.fullPay ? `${kind.name}: statutory pay is part of your normal pay` : `${kind.name}, ${days(Math.abs(n))}${less < 0 ? ' put back' : ''}`, amount: -less, quantity: n, absenceId: a.id });
    if (more && kind.line) lines.push({ key: `stat:${a.id}`, kind: kind.line, name: kind.pay!, amount: more, quantity: m, absenceId: a.id });
    if (isFamily(a.kind)) family += now;
  }
  for (const i of p.items) {
    if (!due || i.from > per.end || (i.to && i.to < per.start)) continue;
    const had = sum(p.past.flatMap((x) => x.lines.filter((l) => l.itemId === i.id)), (l) => Math.abs(l.amount)), amount = i.stopAt === null ? i.amount : Math.min(i.amount, i.stopAt - had);
    if (amount > 0) lines.push({ key: `item:${i.id}`, kind: i.kind, name: i.name, amount: ['sacrifice', 'deduct'].includes(i.kind) ? -amount : amount, itemId: i.id, accountId: i.accountId });
  }
  return { lines, flags, family, normal, due, shared: short(mine) || back.some((k) => k.start === before && short(k)) };
}

/** The lowest hourly rate the law allows for somebody in a pay period, or null when it isn't known. */
export function leastWage(y: TaxYear, p: Pick<Person, 'born' | 'apprenticeFrom'>, start: Day): number | null {
  const w = y.wage.filter((x) => x.from <= start).at(-1), age = ageOn(p.born, start);
  if (!w) return null;
  if (p.apprenticeFrom && p.apprenticeFrom <= start && (age < 19 || start < addMonths(p.apprenticeFrom, 12))) return w.apprentice;
  return age >= 21 ? w.adult : age >= 18 ? w.young : w.child;
}

export function build(p: Person, r: RunIn, e: Employer, typed: Typed[]): Built {
  const { y, period: per, schedule: s } = r, flags: Flag[] = [], flag = (level: Level, text: string, known?: boolean) => { flags.push(known ? { level, text, known } : { level, text }); }, regular = r.kind === 'regular';
  const after = !p.once && !!p.left && p.left < per.start, final = regular && !!p.left && p.left >= per.start && p.left <= per.end;
  const auto = regular ? automatic(p, r) : { lines: [] as Made[], flags: [] as Flag[], family: 0, normal: 0, due: true, shared: false };
  flags.push(...auto.flags);
  const lines: Made[] = auto.lines.map((l) => { const t = typed.find((x) => x.key === l.key); return t ? { ...l, amount: t.amount, quantity: t.quantity ?? l.quantity, rate: t.rate ?? l.rate, name: t.name || l.name, by: t.by, was: l.amount, note: t.note } : l; });
  for (const t of typed) if (t.key.startsWith('own:')) lines.push({ key: t.key, kind: t.kind, name: t.name, amount: t.amount, quantity: t.quantity, rate: t.rate, accountId: t.accountId, by: t.by, note: t.note });

  // A code from last year carries on, but always as a cumulative one.
  const read = readCode(p.code), code = after || p.once ? zero(p.code) : p.code, week1 = after || p.once || (p.week1 && taxYear(p.taxFrom) === y.year);
  // Nothing is due for National Insurance or student loans on what is paid after somebody has died.
  const dead = !!p.died && !!p.left && per.pays > p.left, letter: Letter = dead ? 'X' : letterFor(p.born, p.niBasis, p.niUntil, per.pays);
  if (!read) flag('stop', `${p.code} isn't a tax code. Correct it on their record.`);
  const mine = p.past.filter((x) => x.year === y.year), director = p.directorFrom && p.directorFrom <= per.pays && (!p.directorTo || p.directorTo >= taxYearStart(y.year)) ? { weeks: p.directorFrom < taxYearStart(y.year) ? 52 : Math.max(1, 53 - taxWeek(p.directorFrom)), way: p.directorWay, last: final || after || nextPeriod(s, periodOn(s, per.start)).pays > taxYearEnd(y.year) } : null;
  // Figures brought from another system are for one tax year. What a director earned before they were appointed has its own National Insurance.
  const brought = p.before?.year === y.year ? p.before : null, appointed = director && p.directorFrom! > taxYearStart(y.year) ? p.directorFrom : null;
  const counted = appointed ? mine.filter((x) => x.pays >= appointed) : mine, ni = new Map<Letter, NiToDate>();
  for (const x of [...(brought && !(appointed && appointed >= p.paidFrom) ? brought.ni : []), ...counted.map((x) => ({ letter: x.letter, earned: x.niable, ...x.nic }))]) { const h = ni.get(x.letter); ni.set(x.letter, h ? { letter: x.letter, earned: h.earned + x.earned, employee: h.employee + x.employee, employer: h.employer + x.employer, atLel: h.atLel + x.atLel, toPt: h.toPt + x.toPt, toUel: h.toUel + x.toUel } : { ...x }); }
  const same = p.past.filter((x) => earningsPeriod(s.frequency, x.pays) === earningsPeriod(s.frequency, per.pays)), leaving = sum(p.past.flatMap((x) => x.lines), (l) => (ENDING.includes(l.kind) ? l.amount : 0));

  // Somebody taken on for one payment is taxed and insured on the length of the job, which counts as a week at least.
  const until = p.left ?? per.pays, job = p.once ? { days: Math.max(7, daysBetween(p.started, until) + 1), weeks: Math.max(1, taxWeek(until) - (taxYear(p.started) === taxYear(until) ? taxWeek(p.started) : 0)) } : null;
  // After somebody has left, wages still belong to their usual week or month. One-off pay counts as a week's, together with anything else paid that day.
  const wages = (l: { kind: LineKind }, usual: boolean) => WAGES.includes(l.kind) || (usual && (STATUTORY as readonly LineKind[]).includes(l.kind)), together = dead ? [] : after ? same.filter((x) => x.pays === per.pays) : same, oneOff = after && !lines.some((l) => wages(l, regular)) && !together.some((x) => x.lines.some((l) => wages(l, x.regular)));
  const niable = sum(lines, (l) => (LINES[l.kind].ni ? l.amount : 0)), where = after ? 'none' : standing(y, p.born, per.pays, niable, s.frequency), waited = !e.wait || per.end >= addMonths(p.started, e.wait);
  const again = p.pension === 'out' && !!e.reenrol && e.reenrol <= per.end && (!p.pensionLeft || p.pensionLeft <= addMonths(e.reenrol, -12));
  const enrol = regular && !after && !!e.scheme && where === 'must' && waited && (p.pension === 'assess' || again), belongs = !after && (enrol || (p.pension === 'in' && (!p.pensionFrom || p.pensionFrom <= per.end)));
  const at22 = `${+p.born.slice(0, 4) + 22}${p.born.slice(4)}`, enrolled = enrol ? later(per.start, p.started, e.wait ? addMonths(p.started, e.wait) : null, at22 <= per.end ? at22 : null, again ? e.reenrol : null) : null;
  const scheme: Scheme | null = belongs && e.scheme ? { ...e.scheme, employee: p.pensionEmployee ?? e.scheme.employee, employer: p.pensionEmployer ?? e.scheme.employer } : null;
  // Somebody who opts out in their first month gets back everything that was taken. The payslip that does so brings the total to nothing.
  const inside = p.pension === 'out' && p.refund && p.pensionFrom ? p.past.filter((x) => x.end >= p.pensionFrom!) : [];
  const refund = e.scheme && !belongs ? { employee: sum(inside, (x) => x.pension.employee + x.pension.given), employer: sum(inside, (x) => x.pension.employer - x.pension.given) } : { employee: 0, employer: 0 };

  // An order goes on being taken from whatever is paid after somebody leaves. Two regular pay days are two periods, but an extra payment shares one.
  const orders: Order[] = p.orders.filter((o) => o.from <= per.pays && (!o.to || o.to >= per.pays) && (o.owed === null || o.taken < o.owed)).map((o) => ({ id: o.id, kind: o.kind, received: o.received, amount: o.amount, protect: o.protect, left: o.owed === null ? null : o.owed - o.taken, fee: o.fee, behind: o.behind, guard: o.guard }));
  const shared = same.filter((x) => !(x.regular && regular)), by: Held['by'] = {};
  for (const x of shared) for (const t of x.orders) by[t.id] = { amount: (by[t.id]?.amount ?? 0) + t.amount, fee: (by[t.id]?.fee ?? 0) + t.fee, asked: t.asked, protect: t.protect, day: (by[t.id]?.day ?? 0) + (x.pays === per.pays ? t.amount : 0) };
  const rows = [...p.pay].sort((a, b) => (a.from < b.from ? -1 : 1)), upto = sooner(per.end, p.left), pay = rows.findLast((x) => x.from <= upto) ?? rows[0] ?? null, times = FREQUENCIES[s.frequency].times, week = pay?.hours ?? null, least = leastWage(y, p, per.start), rate = !pay ? null : pay.basis === 'hourly' ? pay.amount : week ? Math.floor(pay.amount / 52 / week) : null;
  const worked = !pay ? null : pay.basis === 'hourly' ? sum(lines, (l) => (l.kind === 'hours' ? l.quantity ?? 0 : 0)) : week ? ((52 * week) / times) * Math.min(1, sum(lines, (l) => (l.kind === 'salary' || l.kind === 'away' ? l.amount : 0)) / Math.max(1, pay.amount / times)) : null;
  const spare = least === null || rate === null || worked === null ? null : Math.max(0, Math.floor((rate - least) * worked) + sum(lines, (l) => (['sacrifice', 'bonus', 'commission'].includes(l.kind) ? l.amount : 0)));
  const input: SlipIn = {
    y, pays: per.pays, frequency: s.frequency, covers: 1, code: read ? code : '0T', week1, letter, director, span: job?.days ?? (oneOff ? 7 : null), weeks: job?.weeks ?? null, plan: dead ? null : p.plan, postgrad: !dead && p.postgrad, scheme: scheme ?? (refund.employee || refund.employer ? e.scheme : null), refund: refund.employee || refund.employer ? refund : null,
    usual: auto.family > 0 ? auto.normal : undefined, occupational: e.occupational, lines, orders, spare, extra: !regular,
    held: shared.length ? { net: sum(shared, (x) => x.attachable), student: sum(shared, (x) => x.student), postgrad: sum(shared, (x) => x.postgrad), by, day: { net: sum(shared, (x) => (x.pays === per.pays ? x.attachable : 0)), regular: shared.some((x) => x.regular && x.pays === per.pays) } } : null,
    with: together.length ? { niable: sum(together, (x) => x.niable), nic: { employee: sum(together, (x) => x.nic.employee), employer: sum(together, (x) => x.nic.employer), atLel: sum(together, (x) => x.nic.atLel), toPt: sum(together, (x) => x.nic.toPt), toUel: sum(together, (x) => x.nic.toUel) }, student: sum(together, (x) => x.student), postgrad: sum(together, (x) => x.postgrad), pension: { employee: sum(together, (x) => x.pension.employee + x.pension.given), employer: sum(together, (x) => x.pension.employer - x.pension.given) }, all: sum(together.flatMap((x) => x.lines), (l) => (LINES[l.kind].ni && l.kind !== 'sacrifice' ? l.amount : 0)), basic: sum(together.flatMap((x) => x.lines), (l) => (LINES[l.kind].basic ? l.amount : 0)) } : null,
    before: { taxable: sum(mine, (x) => x.taxable) + (brought?.taxable ?? 0) + (p.earlier?.year === y.year ? p.earlier.pay : 0), tax: sum(mine, (x) => x.tax) + (brought?.tax ?? 0) + (p.earlier?.year === y.year ? p.earlier.tax : 0), ni: [...ni.values()], leaving: leaving + (p.before?.leaving ?? 0) },
  };
  const slip = work(input), given = slip.given;

  // What a person should look at before this is approved.
  const last = p.past.filter((x) => x.regular).at(-1);
  const unsaid = lines.some((l) => l.kind === 'hours' && l.key.startsWith('pay:') && !l.by && rows.find((x) => `pay:${x.from}` === l.key)?.hours === null);
  if (unsaid) flag('stop', NO_HOURS);
  if (slip.net < 0) flag('stop', `Deductions are ${money(-slip.net)} more than their pay.`);
  if (!p.payee) flag('look', 'No bank details, so they can\'t be paid with everybody else.');
  else if (last && last.payee !== p.payee) flag('look', `Bank details were ${last.payee ? 'changed' : 'added'} on ${showDate(p.bankOn)}${p.bankBy ? ` by ${p.bankBy}` : ''}. Check with them in person or on a number you already hold.`);
  if (!p.nino) flag('note', 'No National Insurance number yet.');
  if (regular && !p.past.length && !p.before) flag('note', `First pay here. They started on ${showDate(p.started)}.`);
  if (job) flag('note', `Paid once, for work from ${showDate(p.started)} to ${showDate(until)}. It is taxed with code ${code} by itself, and HMRC is told that no more will follow.${where === 'must' ? ' They earn enough to be put in the pension, unless you write to them within six weeks of the day they started to put it off.' : ''}`);
  if (final) flag(p.died ? 'look' : 'note', p.died ? `They died on ${showDate(p.left)}. ${dead ? 'Nothing is due for National Insurance or student loans, and there is no P45. ' : ''}This is owed to their estate, so ask whoever is dealing with it where to pay it.` : `Final pay. They left on ${showDate(p.left)}.`);
  if (after) flag('look', `They ${p.died ? 'died' : 'left'} on ${showDate(p.left)}, so this is taxed with code ${code} on its own${oneOff && !dead && s.frequency !== 'week' ? ', and a week\'s limits are used for National Insurance' : ''}.${oneOff && !dead && s.frequency !== 'week' && lines.some((l) => l.kind === 'bonus') ? ' If they were expecting this bonus, enter it as commission instead, so that their usual limits are used.' : ''}`);
  const going = (after || final) && regular && !p.died ? familyUntil(p, per.end) : null;
  if (going) flag('note', `Their ${going.pay} goes on until ${showDate(going.until)}, unless they start work for somebody else first.`);
  if (last && regular) {
    const more = slip.gross - last.gross, extra = sum(last.lines, (l) => (l.byHand && l.kind !== 'hours' && LINES[l.kind].cash ? l.amount : 0));
    const began = lines.filter((l) => l.itemId && !last.lines.some((x) => x.itemId === l.itemId)).map((l) => l.name), ended = p.items.filter((i) => last.lines.some((x) => x.itemId === i.id) && !lines.some((l) => l.itemId === i.id)).map((i) => i.name), why = [rows.some((x) => x.from > last.end && x.from <= per.end) && 'their rate of pay changed', lines.some((l) => l.key.startsWith('back:')) && 'an earlier period was put right', lines.some((l) => l.absenceId) && 'time away', lines.some((l) => l.kind === 'hours') && 'different hours', lines.some((l) => l.by && l.kind !== 'hours') && 'a line entered by hand', (final || last.start < p.started || auto.shared) && 'part of a period',
      began.length && `${listed(began)} started`, ended.length && `${listed(ended)} ended`, last.lines.some((l) => l.absenceId) && !lines.some((l) => l.absenceId) && 'they were away last time', extra && `last time included ${money(extra)} entered by hand`].filter(Boolean);
    if (!unsaid && Math.abs(more) > 5_000 && Math.abs(more) * 10 > last.gross) flag('look', `Pay before deductions is ${money(slip.gross)}, ${money(Math.abs(more))} ${more > 0 ? 'more' : 'less'} than last time${why.length ? `: ${why.join(', ')}` : ', and nothing on their record says why'}.`, why.length > 0);
    for (const [i, x] of rows.entries()) if (i && x.from > last.start && x.from <= per.end && !p.past.some((q) => q.regular && q.lines.some((l) => l.key === `pay:${x.from}`)) && (x.amount !== rows[i - 1].amount || x.basis !== rows[i - 1].basis)) flag('look', `Pay changed on ${showDate(x.from)} from ${money(rows[i - 1].amount)} ${PER[rows[i - 1].basis]} to ${money(x.amount)} ${PER[x.basis]}${x.by ? `, entered by ${x.by}` : ''}.`);
    if (last.letter !== letter) flag('look', `Their National Insurance letter is now ${letter}: ${LETTERS[letter].charAt(0).toLowerCase()}${LETTERS[letter].slice(1)}.`);
    if (last.code !== code && !after) flag('note', `Their tax code changed from ${last.code} to ${code}.`);
  }
  if (slip.tax.limited) flag('note', 'Tax was held at half their pay, the most that can be taken at once.');
  if (enrolled) flag('look', `They will be ${again ? 'put back' : 'enrolled'} in the pension from ${showDate(enrolled)}, because they earn enough and are the right age.`);
  else if (where === 'must' && !e.scheme && p.pension === 'assess') flag('look', `${STANDING.must}, but no pension has been set up here.`);
  else if (where === 'must' && p.pension === 'assess' && !waited) flag('note', `They will be assessed for the pension on ${showDate(addMonths(p.started, e.wait))}.`);
  if (refund.employee || refund.employer) flag('note', `They opted out of the pension, so ${money(refund.employee)} goes back to them.`);
  for (const o of p.orders) {
    const on = orders.find((x) => x.id === o.id), t = slip.taken.find((x) => x.id === o.id), had = by[o.id]?.amount ?? 0, due = t ? Math.min(t.asked, on!.left === null ? Infinity : on!.left + had) - had : 0;
    if (!on) continue;
    const short = t && ORDERS[o.kind].fixed ? due - t.amount : 0;
    if (short) flag('look', `${t!.amount ? `Only ${money(t!.amount)} of ${money(due)}` : `None of the ${money(due)}`} could be taken for ${o.payee}, because of what they have to be left with. ${t!.behind ? `${t!.amount ? 'The rest' : 'It'} is carried to their next pay.` : 'It isn\'t carried forward.'} ${TELL[o.kind](t!.amount)}`.trim());
    else if (!t?.amount && !had && regular && (o.kind === 'fine' || o.kind.startsWith('benefit'))) flag('look', `Nothing could be taken for ${o.payee}, because ${t ? 'other orders and loans come first' : 'their pay is too low'}. ${TELL[o.kind](0)}`);
    if (t?.amount && on.fee && !t.fee && spare !== null && spare - given < 100) flag('note', `The £1 for your costs wasn't taken with the money for ${o.payee}, because it would bring them below the minimum wage.`);
  }
  const hours = lines.some((l) => l.kind === 'hours') ? sum(lines, (l) => (l.kind === 'hours' || l.kind === 'overtime' ? l.quantity ?? 0 : 0)) : null, cut = sum(lines, (l) => (l.kind === 'sacrifice' ? -l.amount : 0)) + given;
  if (least && pay && !after && regular && niable) {
    const share = week ? mulDiv(cut * times, 1, Math.max(1, Math.round(52 * week))) : 0, now = (rate ?? Infinity) - share;
    // Somebody who is only a director isn't covered by it, and nothing here says whether they have a contract as well.
    const only = !!p.directorFrom && p.directorFrom <= per.end && (!p.directorTo || p.directorTo >= per.start), says = `They are paid ${money(now)} an hour${share ? ' after what they give up' : ''}.`;
    if (now < least) flag(only ? 'note' : 'look', only ? `${says} The minimum wage, ${money(least)} for their age, covers a director only if they have a contract of employment.` : `${says} The least the law allows for them is ${money(least)}.`);
  }
  for (const l of lines) if (l.by && l.was !== undefined && l.was !== null && l.kind !== 'hours' && l.was !== l.amount) flag('look', `${l.name} was changed by ${l.by} from ${money(l.was)} to ${money(l.amount)}${l.note ? `: ${l.note}` : ''}.`);
  if (p.niBasis !== 'standard' && p.niUntil && p.niUntil >= per.start && p.niUntil <= addMonths(per.end, 1)) flag('note', `${NI_BASIS[p.niBasis]} ends on ${showDate(p.niUntil)}.`);
  return { slip, lines, in: input, code, week1, letter, after, final, enrolled, standing: where, hours, pay, given, flags, due: auto.due };
}
