import type { TaxYear } from './years';
import { Day, addDays, addMonths } from '@/lib/dates';

/** Class 1 National Insurance by HMRC's "exact percentage method", with its own rounding: half a penny or less is dropped. */
export const LETTERS = {
  A: 'Standard', B: 'Married women and widows paying a reduced rate', C: 'Over State Pension age', D: 'Investment zone, deferred', E: 'Investment zone, reduced rate', F: 'Freeport',
  H: 'Apprentice under 25', I: 'Freeport, reduced rate', J: 'Deferred, because it is paid in another job', K: 'Investment zone, over State Pension age', L: 'Freeport, deferred',
  M: 'Under 21', N: 'Investment zone', S: 'Freeport, over State Pension age', V: 'Veteran in the first year out of the forces', X: 'No National Insurance', Z: 'Under 21, deferred',
} as const;
export type Letter = keyof typeof LETTERS;
type Rate = 'main' | 'reduced' | 'deferred' | null;
const EMPLOYEE: Record<Letter, Rate> = { A: 'main', F: 'main', H: 'main', M: 'main', N: 'main', V: 'main', B: 'reduced', E: 'reduced', I: 'reduced', D: 'deferred', J: 'deferred', L: 'deferred', Z: 'deferred', C: null, K: null, S: null, X: null };
/** What the employer doesn't pay on: nothing, earnings up to the freeport threshold, or earnings up to the upper limit. */
const SPARED: Record<Letter, 'none' | 'zone' | 'upper'> = { A: 'none', B: 'none', C: 'none', J: 'none', X: 'none', D: 'zone', E: 'zone', F: 'zone', I: 'zone', K: 'zone', L: 'zone', N: 'zone', S: 'zone', H: 'upper', M: 'upper', V: 'upper', Z: 'upper' };

/** Why somebody isn't on the standard rate. The letter itself follows from this and their age, so it changes by itself. */
export const NI_BASIS = {
  standard: 'Standard', apprentice: 'Apprentice', veteran: 'Veteran in the first year out of the forces', deferred: 'Deferred, because it is paid in another job', reduced: 'Reduced rate for some married women and widows',
  freeport: 'Works in a freeport', freeport_reduced: 'Freeport, reduced rate', freeport_deferred: 'Freeport, deferred', zone: 'Works in an investment zone', zone_reduced: 'Investment zone, reduced rate', zone_deferred: 'Investment zone, deferred', none: 'No National Insurance',
} as const;
export type NiBasis = keyof typeof NI_BASIS;

/** The day somebody reaches State Pension age, by the timetable in the Pensions Acts for anybody born since 6 October 1954. */
export function pensionDay(born: Day): Day {
  const at = (y: number, m = 0): Day => {
    const d = addMonths(born, y * 12 + m);
    // Someone born on a day that month doesn't have reaches it on the last day of the month, except on a birthday, when it is the day after.
    return m || d.slice(8) === born.slice(8) ? d : addDays(d, 1);
  };
  if (born < '1960-04-06') return at(66);
  if (born < '1961-03-06') { const [y, m, d] = born.split('-').map(Number); return at(66, (y - 1960) * 12 + m - (d >= 6 ? 3 : 4)); }
  if (born < '1977-04-06') return at(67);
  if (born < '1978-04-06') { const [y, m, d] = born.split('-').map(Number), n = (y - 1977) * 12 + m - (d >= 6 ? 4 : 5); return addMonths('2044-05-06', n * 2); }
  return at(68);
}
export const ageOn = (born: Day, on: Day): number => +on.slice(0, 4) - +born.slice(0, 4) - (on.slice(5) < born.slice(5) ? 1 : 0);
/** The National Insurance letter for a pay day. */
export function letterFor(born: Day | null, basis: NiBasis, until: Day | null, on: Day): Letter {
  const b: NiBasis = until && on > until ? 'standard' : basis, age = born ? ageOn(born, on) : 30;
  if (b === 'none' || age < 16) return 'X';
  if (born && on >= pensionDay(born)) return b.startsWith('freeport') ? 'S' : b.startsWith('zone') ? 'K' : 'C';
  if (b === 'apprentice' && age < 25) return 'H';
  if (b === 'veteran') return 'V';
  if (age < 21) return b.endsWith('deferred') ? 'Z' : 'M';
  return ({ deferred: 'J', reduced: 'B', freeport: 'F', freeport_reduced: 'I', freeport_deferred: 'L', zone: 'N', zone_reduced: 'E', zone_deferred: 'D' } as Partial<Record<NiBasis, Letter>>)[b] ?? 'A';
}

export interface Limits { lel: number; st: number; pt: number; fust: number; uel: number }
/** The thresholds for a stretch of weeks or months: to the nearest pound for one, and up to the next for more. */
export function limits(y: TaxYear, count: number, of: 12 | 52): Limits {
  const n = (year: number) => (count === 1 ? Math.round(year / 100 / of) : Math.ceil((year / 100) * count / of)) * 100;
  return { lel: of === 52 ? y.ni.lelWeek * count : n(y.ni.lel), st: n(y.ni.st), pt: n(y.ni.pt), fust: n(y.ni.fust), uel: n(y.ni.uel) };
}
/** The thresholds for a length of time that isn't a pay period, such as one short job. Odd days count as parts of a week and of 365. */
export function limitsOver(y: TaxYear, days: number): Limits {
  if (days % 7 === 0) return limits(y, days / 7, 52);
  const part = (whole: number, of: number) => Math.floor((whole * days) / of) + (((whole * days) % of) * 2 > of ? 1 : 0);
  return { lel: part(y.ni.lelWeek, 7), st: part(y.ni.st, 365), pt: part(y.ni.pt, 365), fust: part(y.ni.fust, 365), uel: part(y.ni.uel, 365) };
}
export const yearly = (y: TaxYear): Limits => ({ lel: y.ni.lel, st: y.ni.st, pt: y.ni.pt, fust: y.ni.fust, uel: y.ni.uel });
/** Somebody who becomes a director part way through the year: the limits for the weeks that are left. */
export const partYear = (y: TaxYear, weeks: number): Limits => (weeks >= 52 ? yearly(y) : limits(y, weeks, 52));

/** To the nearest penny by looking only at the next figure: five or less is dropped. */
const near = (amount: number, rate: number, more = 0, moreRate = 0): number => { const t = (BigInt(amount) * BigInt(rate) + BigInt(more) * BigInt(moreRate)) / 1000n; return Number(t / 10n) + (t % 10n >= 6n ? 1 : 0); };
export interface Nic { employee: number; employer: number; /** Earnings in the bands HMRC asks for. All nothing when the lower limit isn't reached. */ atLel: number; toPt: number; toUel: number }
export interface NicPart { amount: number; rate: number; ni: number }
export const NO_NIC: Nic = { employee: 0, employer: 0, atLel: 0, toPt: 0, toUel: 0 };
export function nicOn(y: TaxYear, letter: Letter, earned: number, l: Limits): Nic {
  if (letter === 'X' || earned <= 0) return { ...NO_NIC };
  const between = (lo: number, hi: number) => Math.max(0, Math.min(earned, hi) - lo), over = Math.max(0, earned - l.uel), e = EMPLOYEE[letter], s = SPARED[letter], full = y.ni.employer;
  return {
    employee: e ? near(between(l.pt, l.uel), y.ni[e]) + near(over, y.ni.upper) : 0,
    employer: near(between(l.st, l.fust), s === 'none' ? full : 0, between(l.fust, l.uel), s === 'upper' ? 0 : full) + near(over, full),
    atLel: earned >= l.lel ? l.lel : 0, toPt: between(l.lel, l.pt), toUel: between(l.pt, l.uel),
  };
}
/** The same sums in their parts, to show how they were reached. `from` is where the employer starts to pay. */
export function nicParts(y: TaxYear, letter: Letter, earned: number, l: Limits): { employee: NicPart[]; employer: NicPart[]; from: number } {
  const between = (lo: number, hi: number) => Math.max(0, Math.min(earned, hi) - lo), over = Math.max(0, earned - l.uel), e = EMPLOYEE[letter], full = y.ni.employer, from = letter === 'X' ? Infinity : { none: l.st, zone: l.fust, upper: l.uel }[SPARED[letter]];
  const part = (amount: number, rate: number): NicPart => ({ amount, rate, ni: near(amount, rate) });
  return { employee: e ? [part(between(l.pt, l.uel), y.ni[e]), part(over, y.ni.upper)] : [part(0, 0), part(0, 0)], employer: letter === 'X' ? [part(0, 0), part(0, 0)] : [part(from < l.uel ? between(from, l.uel) : 0, full), part(over, full)], from };
}
