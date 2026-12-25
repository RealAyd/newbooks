import { Day, addDays, addMonths, daysBetween, endOfMonth, startOfMonth, weekday } from '@/lib/dates';

/** How often people are paid. HMRC's codes for these are W1, W2, W4 and M1. */
export const FREQUENCIES = {
  week: { name: 'Weekly', code: 'W1', weeks: 1, times: 52 }, fortnight: { name: 'Every two weeks', code: 'W2', weeks: 2, times: 26 },
  four_weeks: { name: 'Every four weeks', code: 'W4', weeks: 4, times: 13 }, month: { name: 'Monthly', code: 'M1', weeks: 0, times: 12 },
} as const;
export type Frequency = keyof typeof FREQUENCIES;

/** The year a pay day falls in, named after the calendar year it ends in. */
export const taxYear = (d: Day): number => (d.slice(5) >= '04-06' ? +d.slice(0, 4) + 1 : +d.slice(0, 4));
export const taxYearStart = (y: number): Day => `${y - 1}-04-06`;
export const taxYearEnd = (y: number): Day => `${y}-04-05`;
export const taxYearName = (y: number): string => `${y - 1} to ${y}`;
/** 1 to 12. Each starts on the 6th. */
export const taxMonth = (d: Day): number => ((+d.slice(5, 7) - (+d.slice(8) >= 6 ? 4 : 5) + 12) % 12) + 1;
export const taxMonthDates = (y: number, m: number): { start: Day; end: Day } => { const start = addMonths(taxYearStart(y), m - 1); return { start, end: addDays(addMonths(start, 1), -1) }; };
/** 1 to 53. The odd day or two at the end of the year are week 53. */
export const taxWeek = (d: Day): number => Math.floor(daysBetween(taxYearStart(taxYear(d)), d) / 7) + 1;
/** PAYE for a tax month has to reach HMRC by the 22nd after it ends, or the bank's last working day before. */
export const payeDue = (y: number, m: number): Day => workingDay(`${taxMonthDates(y, m).end.slice(0, 8)}22`);

/** Which week or month a pay day counts as for tax. An extra pay day at the end of the year starts again from the beginning on its own. */
export function taxPeriod(d: Day, f: Frequency): { number: number; of: 12 | 52; extra: boolean; /** What HMRC calls it: 53, 54 or 56 for an extra one. */ told: number } {
  if (f === 'month') { const n = taxMonth(d); return { number: n, of: 12, extra: false, told: n }; }
  const w = taxWeek(d), { weeks } = FREQUENCIES[f];
  return w > 52 ? { number: weeks, of: 52, extra: true, told: 52 + weeks } : { number: w, of: 52, extra: false, told: w };
}

/** Easter Sunday, by the usual calculation for the Gregorian calendar. */
function easter(y: number): Day {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, h = (19 * a + b - Math.floor(b / 4) - Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30, l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - (c % 4)) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451), n = h + l - 7 * m + 114;
  return `${y}-${String(Math.floor(n / 31)).padStart(2, '0')}-${String((n % 31) + 1).padStart(2, '0')}`;
}
const firstMonday = (month: Day): Day => addDays(month, (8 - weekday(month)) % 7);
const known = new Map<number, Set<Day>>();
/** The bank holidays every year in England and Wales, with a weekday in place of one at a weekend. One-off holidays aren't known. */
export function bankHolidays(y: number): Set<Day> {
  if (known.has(y)) return known.get(y)!;
  const s = new Set<Day>(), take = (d: Day) => { while ([0, 6].includes(weekday(d)) || s.has(d)) d = addDays(d, 1); s.add(d); };
  take(`${y}-01-01`);
  for (const n of [-2, 1]) s.add(addDays(easter(y), n));
  s.add(firstMonday(`${y}-05-01`));
  for (const m of ['05', '08']) { const last = endOfMonth(`${y}-${m}-01`); s.add(addDays(last, -((weekday(last) + 6) % 7))); }
  take(`${y}-12-25`); take(`${y}-12-26`);
  known.set(y, s);
  return s;
}
export const isWorkingDay = (d: Day): boolean => ![0, 6].includes(weekday(d)) && !bankHolidays(+d.slice(0, 4)).has(d);
/** The same day, or the last one before it that banks are open. */
export function workingDay(d: Day): Day { while (!isWorkingDay(d)) d = addDays(d, -1); return d; }

export interface Schedule { frequency: Frequency; /** The first day of any one of its pay periods. */ anchor: Day; /** For weekly pay, days from the end of the period to pay day. For monthly, the day of the month, and 31 is always the last. */ pay_day: number; /** Monthly pay that comes the month after the work. */ in_arrears?: boolean }
export interface Period { start: Day; end: Day; /** The usual pay day, which is the date that counts for tax. */ pays: Day; /** When the money has to go: the usual day, or the last working day before it. */ bank: Day }
const make = (s: Schedule, start: Day): Period => {
  const end = s.frequency === 'month' ? endOfMonth(start) : addDays(start, FREQUENCIES[s.frequency].weeks * 7 - 1);
  const month = s.in_arrears ? addDays(end, 1) : start;
  const pays = s.frequency === 'month' ? `${month.slice(0, 8)}${String(Math.min(s.pay_day, +endOfMonth(month).slice(8))).padStart(2, '0')}` : addDays(end, s.pay_day);
  return { start, end, pays, bank: workingDay(pays) };
};
/** The pay period that holds a day. */
export function periodOn(s: Schedule, d: Day): Period {
  if (s.frequency === 'month') return make(s, startOfMonth(d));
  const n = FREQUENCIES[s.frequency].weeks * 7;
  return make(s, addDays(s.anchor, Math.floor(daysBetween(s.anchor, d) / n) * n));
}
export const nextPeriod = (s: Schedule, p: Period): Period => periodOn(s, addDays(p.end, 1));
