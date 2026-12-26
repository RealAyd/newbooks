import type { TaxYear } from './years';
import { LAST, LEL_BEFORE, YEARS } from './years';
import { FREQUENCIES, Frequency, taxYear } from './calendar';
import { Day, addDays, addMonths, daysBetween, weekday } from '@/lib/dates';

/** Time away from work, and the pay the law sets for it. `weeks` is the longest that pay lasts. */
export const LEAVE = {
  sick: { name: 'Sick', pay: 'Statutory sick pay', weeks: 28, line: 'ssp', asks: null },
  maternity: { name: 'Maternity', pay: 'Statutory maternity pay', weeks: 39, line: 'smp', asks: 'Date the baby is due' },
  adoption: { name: 'Adoption', pay: 'Statutory adoption pay', weeks: 39, line: 'sap', asks: 'Date they were matched with the child' },
  paternity: { name: 'Paternity', pay: 'Statutory paternity pay', weeks: 2, line: 'spp', asks: 'Date the baby is due' },
  shared: { name: 'Shared parental', pay: 'Statutory shared parental pay', weeks: 37, line: 'shpp', asks: 'Date the baby is due' },
  bereavement: { name: 'Parental bereavement', pay: 'Statutory parental bereavement pay', weeks: 2, line: 'spbp', asks: 'Date of the bereavement' },
  neonatal: { name: 'Neonatal care', pay: 'Statutory neonatal care pay', weeks: 12, line: 'sncp', asks: 'Date the baby went into neonatal care' },
  unpaid: { name: 'Unpaid leave', pay: null, weeks: 0, line: null, asks: null },
  strike: { name: 'Strike', pay: null, weeks: 0, line: null, asks: null },
} as const;
export type Leave = keyof typeof LEAVE;
/** Why somebody off sick can't have sick pay, where only the employer can know it. Beside each is how HMRC's form SSP1 words it. */
export const NO_SSP: Record<string, string> = {
  'They had Employment and Support Allowance in the last 12 weeks': 'You got Employment and Support Allowance during the last 12 weeks.',
  'They are expecting a baby soon, or have just had one': 'You are expecting a baby soon or you have just had a baby.',
  'A strike or other dispute had begun before they fell ill': 'You were away from work because of a trade dispute which started before the first day you were sick.',
  'They were in custody': 'You were sick while in legal custody. Or you are now in legal custody or have been given a prison sentence.',
  'They were working outside the UK, with no employer National Insurance to pay': 'You were working outside the UK on the day you first became sick and your employer did not have to pay employer\'s class 1 National Insurance contributions on your earnings on that day.',
  'They didn\'t tell you that they were ill': 'You did not tell your employer about your sickness.',
};
export const isFamily = (k: Leave): boolean => !['sick', 'unpaid', 'strike'].includes(k);

/** Average weekly earnings are never rounded, so they are kept in millionths of a pound. */
export type Micro = number;
const PENNY = 10_000n;
/** Any part of a penny in a statutory payment is rounded up. */
const up = (weekly: bigint, days: number, of: number): number => Number((weekly * BigInt(days) + BigInt(of) * PENNY - 1n) / (BigInt(of) * PENNY));

export interface Paid { pays: Day; start: Day; end: Day; niable: number; /** Paid outside the usual pay days. It counts as earnings, but not as a pay day. */ extra?: boolean }
export interface Average { awe: Micro; from: Day; to: Day; total: number; /** What it was divided by, in words. */ over: string; /** Everything the rule looks back at was there. */ whole: boolean }
/** How many calendar months there are after one day and up to another, to the nearest whole one. */
const monthsAfter = (a: Day, b: Day): number => {
  let n = 0;
  while (addMonths(a, n + 1) <= b) n++;
  return daysBetween(addMonths(a, n), b) * 2 < daysBetween(addMonths(a, n), addMonths(a, n + 1)) ? n : n + 1;
};
/**
 * Average weekly earnings: what was paid after the last pay day at least eight weeks before the most recent one, up to that one.
 * Somebody who hasn't been paid for that long is averaged over the days they have been paid for. So is weekly pay when that time isn't a
 * whole number of weeks, which happens when their pay days have changed.
 */
export function average(paid: Paid[], f: Frequency, upTo: Day): Average | null {
  const usual = paid.filter((p) => p.pays <= upTo && !p.extra).sort((a, b) => (a.pays < b.pays ? -1 : 1)), last = usual.at(-1);
  if (!last) return null;
  const eight = addDays(last.pays, -56), start = usual.findLast((p) => p.pays <= eight), after = (p: Paid) => !start || p.pays > start.pays, used = usual.filter(after), total = paid.filter((p) => p.pays <= last.pays && after(p)).reduce((a, p) => a + p.niable, 0);
  const share = (n: number, of: number): Micro => Number((BigInt(Math.max(0, total)) * PENNY * BigInt(n)) / BigInt(of));
  const range = { from: start ? addDays(start.pays, 1) : used[0].start, to: last.pays, total, whole: !!start };
  if (!start) { const days = daysBetween(used[0].start, last.end) + 1; return { ...range, awe: share(7, days), over: `${days} days, times 7` }; }
  if (f === 'month') { const n = monthsAfter(start.pays, last.pays); return { ...range, awe: share(12, n * 52), over: `${n} months, times 12, over 52` }; }
  const days = daysBetween(start.pays, last.pays);
  return days % 7 ? { ...range, awe: share(7, days), over: `${days} days, times 7` } : { ...range, awe: share(7, days), over: `${days / 7} weeks` };
}

const saturday = (d: Day): Day => addDays(d, 6 - weekday(d));
/** The Saturday that decides whether somebody has worked here long enough, and which pay their average comes from. */
export function testDay(k: Leave, about: Day): Day {
  if (k === 'maternity' || k === 'paternity' || k === 'shared') return addDays(saturday(about), -15 * 7);
  return k === 'adoption' ? saturday(about) : addDays(saturday(about), -7);
}
/** What somebody has to have earned a week, on average, to have family pay. It is National Insurance's lower earnings limit on the day that decides it, which can be in the tax year before the leave. */
export const leastEarned = (test: Day): number => { const y = taxYear(test); return YEARS[Math.min(y, LAST)]?.family.lel ?? LEL_BEFORE[y] ?? LEL_BEFORE[Math.min(...Object.keys(LEL_BEFORE).map(Number))]; };
/** Twenty-six weeks up to and into the week that counts. A week they started part way through is a whole one. */
export const longEnough = (started: Day, test: Day): boolean => started <= addDays(test, -25 * 7);

const FIRST = Math.min(...Object.keys(YEARS).map(Number));
/** Days before the first year held here are only counted. They were paid somewhere else, so their rate doesn't matter. */
const rates = (d: Day): TaxYear => { const y = YEARS[Math.max(FIRST, taxYear(d))]; if (!y) throw new RangeError(`Statutory pay for ${d} isn't known`); return y; };
const least = (a: bigint, b: bigint): bigint => (a < b ? a : b);
const share = (awe: Micro, rate: number): bigint => (BigInt(awe) * BigInt(rate)) / 10_000n;
/** Sick pay became a share of earnings on this day. Somebody already off sick and paid by the old rules, which took average earnings of £125 a week, keeps the flat rate until they are back. */
const SHARED: Day = '2026-04-06', OLD_LEAST: Micro = 125_000_000;
/** Weekly sick pay in millionths of a pound. */
export const sickWeek = (y: TaxYear, awe: Micro, began?: Day): bigint => (began && began < SHARED && awe >= OLD_LEAST ? BigInt(y.sick.week) * PENNY : least(BigInt(y.sick.week) * PENNY, share(awe, y.sick.share)));
/** Weekly pay for family leave. Maternity and adoption pay are more for the first six weeks. `week` counts from nought. */
export const familyWeek = (y: TaxYear, k: Leave, awe: Micro, week: number): bigint => { const most = share(awe, y.family.share); return (k === 'maternity' || k === 'adoption') && week < 6 ? most : least(BigInt(y.family.week) * PENNY, most); };

/** Time away as the rules for family pay need it. `linkedTo` is earlier leave for the same child. */
export interface Spell { id: string; kind: Leave; start: Day; end: Day | null; linkedTo: string | null; void: boolean }
export interface Weeks { /** The first day of the first week, which can be before the leave when that week was not worked. */ from: Day; /** The last day of the last week, or null while the leave has no last day. */ to: Day | null; /** The last day of all that the pay can run to, when the law fixes it. */ until: Day | null; counts: (d: Day) => boolean; /** The first days of weeks with no pay because they worked in them. */ lost: Day[] }
/**
 * The weeks that family pay covers. It is for whole weeks, counted from the day it began, and there is none for a week in which they work.
 * Maternity and adoption pay stop 39 weeks after they began, however many of those weeks were lost by coming back.
 */
export function payWeeks(a: Spell, all: Spell[], works: (d: Day) => boolean): Weeks {
  const own = all.filter((x) => !x.void && x.kind === a.kind), fixed = a.kind === 'maternity' || a.kind === 'adoption';
  let first: Spell = a;
  for (let x: Spell | undefined = a; fixed && x; x = own.find((y) => y.id === x!.linkedTo && y.start < x!.start)) first = x;
  const start = fixed ? first.start : a.start, week = (d: Day): number => Math.floor(daysBetween(start, d) / 7), day = (k: number, i: number): Day => addDays(start, k * 7 + i);
  const off = (d: Day): boolean => own.some((x) => x.start <= d && (!x.end || x.end >= d)), seen = new Map<number, boolean>();
  const within = (k: number): boolean => k >= 0 && !(fixed && k >= LEAVE[a.kind].weeks), whole = (k: number): boolean => { if (!seen.has(k)) seen.set(k, [0, 1, 2, 3, 4, 5, 6].map((i) => day(k, i)).every((d) => off(d) || !works(d))); return seen.get(k)!; };
  // A week shared by two spells belongs to the earlier one, so that it is paid once.
  const mine = (k: number): boolean => !own.some((x) => x.id !== a.id && x.start < a.start && (!x.end || x.end >= day(k, 0)));
  const ends = [...new Set([week(a.start), ...(a.end ? [week(a.end)] : [])])];
  return { from: day(week(a.start), 0), to: a.end && day(week(a.end), 6), until: fixed ? day(LEAVE[a.kind].weeks - 1, 6) : null, counts: (d) => { const k = week(d); return within(k) && whole(k) && mine(k); }, lost: ends.filter((k) => within(k) && !whole(k)).map((k) => day(k, 0)) };
}

export interface StatPay { amount: number; days: number; /** Weekly rates used, in pence, for the workings. */ rates: number[]; /** Their pay ran out during this time. */ ended: boolean }
export interface Away { kind: Leave; /** The first day counted here. */ start: Day; /** The day it really began, when it was already being paid somewhere else. */ began?: Day; awe: Micro; /** The days of the week they normally work, Sunday 0. Sick pay is only for those. */ works: number[]; /** Days of this pay they had before this absence, in one linked to it. */ had?: number; /** Weeks they are taking, when that is fewer than they could. */ most?: number; /** Which days are in a week that family pay covers. Every one is, when this is left out. */ counts?: (d: Day) => boolean }
/**
 * Statutory pay for the part of an absence between two days. Days are added up week by week, so the same total comes out however
 * the weeks fall across pay days, and only the last part of a penny is rounded up.
 */
export function statutory(a: Away, from: Day, to: Day): StatPay {
  const weeks = Math.min(LEAVE[a.kind].weeks, a.most ?? Infinity), sick = a.kind === 'sick', none: StatPay = { amount: 0, days: 0, rates: [], ended: false };
  if (!weeks || to < a.start || (sick && !a.works.length)) return none;
  const each = sick ? a.works.length : 7, most = weeks * each, seen = new Map<string, { rate: bigint; before: number; upto: number }>();
  let n = a.had ?? 0, days = 0, ended = false;
  for (let d = a.start, i = 0; d <= to; d = addDays(d, 1), i++) {
    if (sick ? !a.works.includes(weekday(d)) : a.counts && !a.counts(d)) continue;
    if (n >= most) { ended ||= d >= from; continue; }
    const week = sick ? 0 : Math.floor(n / 7), rate = sick ? sickWeek(rates(d), a.awe, a.began ?? a.start) : familyWeek(rates(d), a.kind, a.awe, week);
    const key = `${sick ? addDays(d, -weekday(d)) : week}/${rate}`, w = seen.get(key) ?? { rate, before: 0, upto: 0 };
    w.upto++; if (d < from) w.before++; else days++;
    seen.set(key, w); n++;
  }
  const now = [...seen.values()].filter((w) => w.upto > w.before);
  return { amount: now.reduce((s, w) => s + up(w.rate, w.upto, each) - up(w.rate, w.before, each), 0), days, rates: [...new Set(now.map((w) => up(w.rate, 1, 1)))], ended };
}

/** When sick pay runs out for somebody who stays off: the first day there is none, and the first day of its twenty-third week, which is when they need form SSP1 by. */
export function sickEnds(start: Day, works: number[], had: number): { from: Day; by: Day } {
  let n = had, by: Day | null = n >= 22 * works.length ? start : null, d = start;
  for (; works.length && n < 28 * works.length; d = addDays(d, 1)) { if (works.includes(weekday(d))) n++; if (!by && n >= 22 * works.length) by = addDays(d, 1); }
  return { from: d, by: by ?? start };
}

/** Days between two dates that somebody with this working week would work. */
export function workDays(works: number[], from: Day, to: Day): number { let n = 0; for (let d = from; d <= to; d = addDays(d, 1)) if (works.includes(weekday(d))) n++; return n; }
