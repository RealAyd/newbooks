import type { Day } from '@/lib/dates';

/**
 * HMRC's payroll figures for each tax year, in pence and hundredths of a percent. A tax year is named after the calendar year it
 * ends in, so 2027 is 6 April 2026 to 5 April 2027. docs/uk-rules.md says where each one was read. To add a year, copy the last one
 * and change what HMRC has changed. Nothing is ever paid for a year that isn't here.
 */
export type Plan = '1' | '2' | '4' | '5';
export interface TaxYear {
  year: number;
  /** Each band's width, the last without an end, and its rate. `basic` is which of them is the basic rate. */
  tax: Record<'uk' | 'S' | 'C', { bands: [number | null, number][]; basic: number }>;
  /** The most tax that can be taken from one payment. */
  limit: number;
  /** The code for somebody new who has no other job, and for a payment nobody has a code for. */
  emergency: string;
  ni: { lel: number; lelWeek: number; st: number; pt: number; fust: number; uel: number; main: number; reduced: number; deferred: number; upper: number; employer: number };
  loan: Record<Plan, number>; postgrad: number; loanRate: number; postgradRate: number;
  /** Automatic enrolment: what someone earns before they must be enrolled, and the band contributions are worked out on. */
  pension: { trigger: number; lower: number; upper: number; period: Record<'week' | 'fortnight' | 'four_weeks' | 'month', [trigger: number, lower: number, upper: number]>; employer: number; total: number };
  sick: { week: number; share: number };
  /** Maternity, paternity, adoption, shared parental, bereavement and neonatal care pay. */
  family: { week: number; share: number; lel: number };
  recover: { usual: number; small: number; smallLimit: number };
  allowance: number;
  levy: { allowance: number; rate: number };
  /** Minimum wage from each date, by age. */
  wage: { from: Day; adult: number; young: number; child: number; apprentice: number }[];
}

const RUK: TaxYear['tax']['uk'] = { bands: [[3_770_000, 2000], [8_744_000, 4000], [null, 4500]], basic: 0 };
export const YEARS: Record<number, TaxYear> = {
  2027: {
    year: 2027,
    tax: {
      uk: RUK, C: RUK,
      S: { bands: [[396_700, 1900], [1_298_900, 2000], [1_413_600, 2100], [3_133_800, 4200], [6_271_000, 4500], [null, 4800]], basic: 1 },
    },
    limit: 5000, emergency: '1257L',
    ni: { lel: 670_800, lelWeek: 12_900, st: 500_000, pt: 1_257_000, fust: 2_500_000, uel: 5_027_000, main: 800, reduced: 185, deferred: 200, upper: 200, employer: 1500 },
    loan: { 1: 2_690_000, 2: 2_938_500, 4: 3_379_500, 5: 2_500_000 }, postgrad: 2_100_000, loanRate: 900, postgradRate: 600,
    pension: { trigger: 1_000_000, lower: 624_000, upper: 5_027_000, employer: 300, total: 800, period: { week: [19_200, 12_000, 96_700], fortnight: [38_400, 24_000, 193_400], four_weeks: [76_800, 48_000, 386_700], month: [83_300, 52_000, 418_900] } },
    sick: { week: 12_325, share: 8000 },
    family: { week: 19_432, share: 9000, lel: 12_900 },
    recover: { usual: 9200, small: 10_900, smallLimit: 4_500_000 },
    allowance: 1_050_000,
    levy: { allowance: 1_500_000, rate: 50 },
    wage: [{ from: '2026-04-01', adult: 1271, young: 1085, child: 800, apprentice: 800 }],
  },
};
export const LAST = Math.max(...Object.keys(YEARS).map(Number));
/** What `family.lel` was in the years before the first one held here. Leave that starts now can be decided by a week in one of them. */
export const LEL_BEFORE: Record<number, number> = { 2025: 12_300, 2026: 12_500 };
/** The last pay day NewBooks has HMRC's figures for. */
export const PAY_CHECKED_TO: Day = `${LAST}-04-05`;
