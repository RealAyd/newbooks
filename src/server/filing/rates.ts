import { type Day, addDays, addMonths, daysBetween, endOfMonth, longDate, startOfMonth } from '@/lib/dates';

/**
 * Corporation tax rates by HMRC financial year, which starts on 1 April. Checked on GOV.UK and legislation.gov.uk on 25 December 2026.
 * Sources are listed in docs/uk-rules.md. Add a row when a Finance Act changes them, and leave the earlier rows for the years they cover.
 */
export interface CtRates { from: Day; main: number; small: number; lower: number; upper: number; fraction: readonly [number, number] }
export const CT_RATES: CtRates[] = [
  { from: '2023-04-01', main: 2500, small: 1900, lower: 5_000_000, upper: 25_000_000, fraction: [3, 200] },
];
/**
 * The last day whose rules are all law. The Finance Act 2026 sets the tax rates for a year more, but the writing-down rate below was only
 * announced in the Budget of autumn 2026, so no return for a period that goes past this day can be finished until it has been checked again.
 */
export const CT_CHECKED_TO = '2027-03-31';
export const AIA_LIMIT = 100_000_000;
/** Above this, tax is normally paid in instalments that start before the year ends. Associated companies share it, as they share the other limits. */
export const CT_INSTALMENTS = 150_000_000;

/**
 * The main pool's writing-down rate in hundredths of a percent, by the day it starts. The cut to 12% was announced in the Budget of autumn 2026:
 * https://www.gov.uk/government/publications/reduce-the-main-rate-writing-down-allowance-and-increase-the-main-rate-first-year-allowance
 */
export const WDA_RATES: readonly { from: Day; rate: number; /** Announced, and not law yet when it was checked. */ planned?: boolean }[] = [{ from: '2012-04-01', rate: 1800 }, { from: '2026-04-01', rate: 1400 }, { from: '2027-04-01', rate: 1200, planned: true }];
/** The rate for a period. When it changes part-way through, HMRC mixes the two by days and rounds up to two decimals. */
export function wdaRate(start: Day, end: Day): number {
  const days = WDA_RATES.map((r, i) => { const from = i && r.from > start ? r.from : start, next = WDA_RATES[i + 1]?.from, to = next && next <= end ? addDays(next, -1) : end; return { rate: r.rate, n: from > to ? 0 : daysBetween(from, to) + 1 }; });
  return Math.ceil(days.reduce((t, d) => t + d.n * d.rate, 0) / (daysBetween(start, end) + 1));
}
/** Says why a period has the rate it has, when it isn't simply the one in force. */
export function wdaWhy(start: Day, end: Day): string {
  const i = WDA_RATES.findIndex((r) => r.from > start && r.from <= end), late = WDA_RATES.find((r) => r.planned && r.from <= end), pc = (n: number) => `${n / 100}%`;
  return [i > 0 && `This is HMRC's hybrid rate, because the year includes the change from ${pc(WDA_RATES[i - 1].rate)} to ${pc(WDA_RATES[i].rate)} on ${longDate(WDA_RATES[i].from)}.`, late && `The cut to ${pc(late.rate)} was announced in the Budget of autumn 2026 and wasn't law when this was checked.`].filter(Boolean).join(' ');
}
export const SPECIAL_RATE = 600;
/** Pools no bigger than this, in pounds, can be written off in one go. */
export const SMALL_POOL = 1000;
/** New cars with no emissions are written off in full if they were bought by this day. */
export const ZERO_CARS_UNTIL = '2027-03-31';
/** What a company pays on money it has lent to its directors and other owners, in hundredths of a percent, by the day it was lent. */
export const LOAN_RATES = [{ from: '2022-04-06', rate: 3375 }, { from: '2026-04-06', rate: 3575 }] as const;
/** HMRC's service can't take the new rate on loans before this day. */
export const LOANS_FROM = '2027-04-06';

/** How much of a year a period is. A period of whole calendar months counts by months, and any other one by days. */
export function partOfYear(from: Day, to: Day): [number, number] {
  if (addDays(addMonths(from, 12), -1) === to) return [12, 12];
  if (from === startOfMonth(from) && to === endOfMonth(to)) for (let m = 1; m < 12; m++) if (addDays(addMonths(from, m), -1) === to) return [m, 12];
  const days = daysBetween(from, to) + 1;
  return [Math.min(days, 365), 365];
}
/** The most a period can claim in one go, in whole pounds. HMRC counts by days, or by months where that gives more, and rounds up. */
export function aiaLimit(from: Day, to: Day): number {
  const [m, of] = partOfYear(from, to), days = daysBetween(from, to) + 1, most = AIA_LIMIT / 100;
  return Math.min(most, Math.max(Math.ceil((most * days) / (days === 366 ? 366 : 365)), of === 12 ? Math.ceil((most * m) / 12) : 0));
}
