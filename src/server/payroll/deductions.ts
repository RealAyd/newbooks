import type { Plan, TaxYear } from './years';
import { FREQUENCIES, Frequency } from './calendar';
import { ageOn, pensionDay } from './ni';
import type { Day } from '@/lib/dates';
import { bp } from '@/lib/money';

/** Student loans. Each threshold is the yearly one shared out and rounded down to the penny, and each deduction is rounded down to the pound. */
export function loans(y: TaxYear, plan: Plan | null, postgrad: boolean, earned: number, f: Frequency, covers = 1): { student: number; postgrad: number } {
  const times = FREQUENCIES[f].times, over = (year: number, rate: number) => Math.floor((Math.max(0, earned - Math.floor(year / times) * covers) * rate) / 10_000 / 100) * 100;
  return { student: plan ? over(y.loan[plan], y.loanRate) : 0, postgrad: postgrad ? over(y.postgrad, y.postgradRate) : 0 };
}

export const RELIEF = { relief: 'Taken after tax. The provider claims basic rate relief', net: 'Taken before tax (net pay arrangement)', sacrifice: 'Given up from salary before tax and National Insurance' } as const;
export type Relief = keyof typeof RELIEF;
export const PENSION_ON = { band: 'Earnings between the lower and upper limits', basic: 'All of basic pay', all: 'All pay' } as const;
export type PensionOn = keyof typeof PENSION_ON;
export interface Scheme { relief: Relief; on: PensionOn; /** Hundredths of a percent. The employee's includes any tax relief. */ employer: number; employee: number }
export interface Contribution { on: number; /** Taken from the employee, or given up. */ employee: number; employer: number }
/** `usual` is what they would have been paid if they weren't on paid family leave. The employer carries on contributing on that. */
export function pension(y: TaxYear, s: Scheme, f: Frequency, covers: number, pay: { all: number; basic: number }, usual = 0): Contribution {
  const [, lower, upper] = y.pension.period[f], counts = (all: number, basic: number) => Math.max(0, s.on === 'band' ? Math.min(all, upper * covers) - lower * covers : s.on === 'basic' ? basic : all);
  const on = counts(pay.all, pay.basic), theirs = bp(on, s.employee), ours = bp(Math.max(on, usual ? counts(usual, usual) : 0), s.employer);
  return { on, employee: s.relief === 'relief' ? bp(theirs, 8000) : theirs, employer: ours };
}

/** Whether somebody has to be enrolled in a pension, or may ask to join one. */
export type Standing = 'must' | 'may_opt' | 'may_join' | 'none';
export const STANDING: Record<Standing, string> = { must: 'Has to be enrolled', may_opt: 'Can ask to join, with your contributions', may_join: 'Can ask to join. You don\'t have to contribute', none: 'Outside the age range' };
export function standing(y: TaxYear, born: Day, on: Day, earned: number, f: Frequency, covers = 1): Standing {
  const age = ageOn(born, on), [trigger, lower] = y.pension.period[f];
  if (age < 16 || age >= 75) return 'none';
  if (earned <= lower * covers) return 'may_join';
  return earned > trigger * covers && age >= 22 && on < pensionDay(born) ? 'must' : 'may_opt';
}

/** Orders to take money from pay. Priority orders are dealt with first, oldest first. */
export const ORDERS = {
  child: { name: 'Child maintenance', first: true, fixed: true }, fine: { name: 'Court order for a fine or maintenance', first: true, fixed: true },
  council: { name: 'Council tax, England', first: true, fixed: false }, council_wales: { name: 'Council tax, Wales', first: true, fixed: false },
  benefit: { name: 'Benefit debt, standard rate', first: false, fixed: false }, benefit_higher: { name: 'Benefit debt, higher rate', first: false, fixed: false }, benefit_fixed: { name: 'Benefit debt, fixed amount', first: false, fixed: true },
  debt: { name: 'County court debt', first: false, fixed: true },
} as const;
export type OrderKind = keyof typeof ORDERS;
type Table = [upTo: number, rate: number][];
const WEEK = { council: [[7_500, 0], [13_500, 300], [18_500, 500], [22_500, 700], [35_500, 1200], [50_500, 1700]], council_wales: [[10_500, 0], [19_000, 300], [26_000, 500], [32_000, 700], [50_500, 1200], [71_500, 1700]], benefit: [[10_000, 0], [16_000, 300], [22_000, 500], [27_000, 700], [37_500, 1100], [52_000, 1500], [Infinity, 2000]], benefit_higher: [[10_000, 500], [16_000, 600], [22_000, 1000], [27_000, 1400], [37_500, 2200], [52_000, 3000], [Infinity, 4000]] } satisfies Record<string, Table>;
const MONTH = { council: [[30_000, 0], [55_000, 300], [74_000, 500], [90_000, 700], [142_000, 1200], [202_000, 1700]], council_wales: [[43_000, 0], [78_000, 300], [105_000, 500], [128_000, 700], [201_000, 1200], [286_000, 1700]], benefit: [[43_000, 0], [69_000, 300], [95_000, 500], [116_000, 700], [161_500, 1100], [224_000, 1500], [Infinity, 2000]], benefit_higher: [[43_000, 500], [69_000, 600], [95_000, 1000], [116_000, 1400], [161_500, 2200], [224_000, 3000], [Infinity, 4000]] } satisfies Record<string, Table>;
/** To the nearest penny, with exactly half a penny dropped. */
const near = (n: number, rate: number): number => Math.floor((n * rate + 4_999) / 10_000);
/** What a percentage order takes from take-home pay. Pay for several weeks is looked up as one and multiplied back. */
export function byTable(kind: keyof typeof WEEK, net: number, f: Frequency, covers = 1): number {
  const n = (FREQUENCIES[f].weeks || 1) * covers, one = Math.ceil(net / n - 0.5), t: Table = f === 'month' ? MONTH[kind] : WEEK[kind], band = t.find(([to]) => one <= to), top = t.at(-1)!;
  return Math.max(0, band ? near(one, band[1]) : near(top[0], top[1]) + near(one - top[0], 5000)) * n;
}

export interface Order { id: string; kind: OrderKind; received: Day; /** For a fixed order: what to take each time, and what they must be left with. */ amount: number; protect: number; /** What is still owed, when the order says. */ left: number | null; /** The £1 the employer may keep each time. */ fee: boolean }
export interface Taken { id: string; amount: number; fee: number }
/** Works out orders and student loans together, because each limits the other. `net` is pay after tax, National Insurance and an occupational pension. */
export function orders(list: Order[], net: number, loan: { student: number; postgrad: number }, f: Frequency, covers = 1): { taken: Taken[]; student: number; postgrad: number } {
  const order = [...list].sort((a, b) => +ORDERS[b.kind].first - +ORDERS[a.kind].first || +(a.kind === 'debt') - +(b.kind === 'debt') || (a.received < b.received ? -1 : a.received > b.received ? 1 : a.id < b.id ? -1 : 1));
  const forty = Math.max(0, net) - Math.ceil((Math.max(0, net) * 60) / 100), taken: Taken[] = [];
  let rest = Math.max(0, net), out = 0, kept = 0, student = loan.student, postgrad = loan.postgrad;
  const take = (o: Order) => {
    const asked = o.kind === 'council' || o.kind === 'council_wales' ? byTable(o.kind, rest, f, covers) : o.kind === 'benefit' || o.kind === 'benefit_higher' ? byTable(o.kind, Math.max(0, net), f, covers) : o.amount * covers;
    // Child maintenance and benefit debts leave at least 60% of pay after everything taken so far. A court sets its own amount.
    const room = o.kind === 'child' || o.kind.startsWith('benefit') ? forty - out : o.protect ? rest - o.protect * covers : rest;
    const amount = Math.max(0, Math.min(asked, room, rest, o.left ?? Infinity));
    if (o.protect) kept = Math.max(kept, o.protect * covers);
    if (amount) { const fee = o.fee && rest - amount >= 100 ? 100 : 0; taken.push({ id: o.id, amount, fee }); rest -= amount + fee; out += amount; }
  };
  for (const o of order.filter((x) => ORDERS[x.kind].first)) take(o);
  // A loan can't take somebody below what a court said they must be left with. The postgraduate one comes first.
  if (kept) { const room = Math.floor(Math.max(0, rest - kept) / 100) * 100; postgrad = Math.min(postgrad, room); student = Math.min(student, room - postgrad); }
  rest -= student + postgrad; out += student + postgrad;
  for (const o of order.filter((x) => !ORDERS[x.kind].first)) take(o);
  return { taken, student, postgrad };
}
