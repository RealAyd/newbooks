import type { Plan, TaxYear } from './years';
import { FREQUENCIES, Frequency, taxPeriod } from './calendar';
import { TaxOut, readCode, taxFor } from './paye';
import { Letter, Limits, Nic, limits, limitsOver, nicOn, partYear } from './ni';
import { Contribution, Held, Order, Scheme, Taken, loans, orders, pension } from './deductions';
import type { Day } from '@/lib/dates';
import { bp, sum } from '@/lib/money';

/** What each kind of line on a payslip counts towards. Everything on a payslip is worked out from its lines. */
const PAY = { tax: true, ni: true, cash: true, basic: false, attach: true };
const FAMILY = { ...PAY, basic: true, attach: false };
export const LINES = {
  salary: { name: 'Salary', ...PAY, basic: true }, hours: { name: 'Hours worked', ...PAY, basic: true }, overtime: { name: 'Overtime', ...PAY }, bonus: { name: 'Bonus', ...PAY }, commission: { name: 'Commission', ...PAY },
  holiday: { name: 'Holiday pay', ...PAY, basic: true }, notice: { name: 'Pay in place of notice', ...PAY }, other: { name: 'Other pay', ...PAY }, away: { name: 'Time off', ...PAY, basic: true },
  ssp: { name: 'Statutory sick pay', ...PAY, basic: true }, smp: { name: 'Statutory maternity pay', ...FAMILY }, sap: { name: 'Statutory adoption pay', ...FAMILY }, spp: { name: 'Statutory paternity pay', ...FAMILY }, shpp: { name: 'Statutory shared parental pay', ...FAMILY },
  spbp: { name: 'Statutory parental bereavement pay', ...FAMILY }, sncp: { name: 'Statutory neonatal care pay', ...FAMILY },
  sacrifice: { name: 'Given up from salary', ...PAY }, benefit: { name: 'Taxed benefit', ...PAY, ni: false, cash: false, attach: false },
  expenses: { name: 'Expenses repaid', tax: false, ni: false, cash: true, basic: false, attach: false }, leaving: { name: 'Compensation for losing their job', tax: false, ni: false, cash: true, basic: false, attach: true }, redundancy: { name: 'Statutory redundancy pay', tax: false, ni: false, cash: true, basic: false, attach: false },
  deduct: { name: 'Deduction', tax: false, ni: false, cash: true, basic: false, attach: false },
} as const;
export type LineKind = keyof typeof LINES;
/** Paid because a job has ended. The part above the first £30,000 is taxed. */
export const ENDING: readonly LineKind[] = ['leaving', 'redundancy'];
export const STATUTORY = ['smp', 'sap', 'spp', 'shpp', 'spbp', 'sncp'] as const;
/** Wages somebody was expecting. Anything else paid after they have left is a one-off. */
export const WAGES: readonly LineKind[] = ['salary', 'hours', 'overtime', 'commission'];
export interface Line { kind: LineKind; name: string; amount: number; quantity?: number | null; rate?: number | null; itemId?: string | null; accountId?: string | null }
/** Compensation up to this much, across every payment for the same job, is free of tax. */
export const LEAVING_FREE = 3_000_000;

export interface NiToDate extends Nic { letter: Letter; earned: number }
export interface SoFar { taxable: number; tax: number; ni: NiToDate[]; leaving: number }
export interface SlipIn {
  y: TaxYear; pays: Day; frequency: Frequency; /** Pay periods this covers, normally one. */ covers: number; code: string; week1: boolean; letter: Letter;
  /** A director's National Insurance is worked out over the year, or over the weeks left when they were appointed. */ director?: { weeks: number; way: 'yearly' | 'usual'; last: boolean } | null;
  /** Days that National Insurance and student loans are worked out over, when it isn't the pay period: a week for a one-off payment after somebody has left, or the length of the job for somebody who is paid once. */ span?: number | null; /** The weeks of the job, for the tax of somebody who is paid once. */ weeks?: number | null;
  plan: Plan | null; postgrad: boolean; scheme: Scheme | null; usual?: number; /** Whether pension contributions come off before court orders are worked out. */ occupational?: boolean;
  /** Contributions to give back to somebody who has opted out, in place of new ones. */ refund?: { employee: number; employer: number } | null;
  /** What has been paid already for the same week or month. National Insurance, loans and pensions are worked out on the two together. */ with?: Already | null;
  lines: Line[]; orders: Order[]; /** What orders and loans have already taken for the same week or month. */ held?: Held | null; /** How far this pay is above the minimum wage, before anything given up for a pension. Empty when it isn't known. */ spare?: number | null; /** A payment outside the usual pay days. */ extra?: boolean; before: SoFar;
}
export interface Already { niable: number; nic: Nic; student: number; postgrad: number; pension: { employee: number; employer: number }; all: number; basic: number }
export interface Slip {
  /** Pay before deductions. */ gross: number; taxable: number; niable: number; basic: number; tax: TaxOut; letter: Letter; limits: Limits; ni: Nic; class1a: number;
  student: number; postgrad: number; pension: Contribution | null; /** Salary given up for the pension, which is in the employer's contribution. */ given: number; taken: Taken[]; deducted: number; net: number; attachable: number;
}

/** Works out one payslip. The same function gives the figures people are paid, the workings they can open, and what HMRC is told. */
export function work(i: SlipIn): Slip {
  const code = readCode(i.code), total = (k: 'tax' | 'ni' | 'cash' | 'basic' | 'attach') => sum(i.lines, (l) => (LINES[l.kind][k] ? l.amount : 0));
  if (!code) throw new RangeError(`${i.code} isn't a tax code`);
  const scheme = i.scheme, w = i.with, given = sum(i.lines, (l) => (l.kind === 'sacrifice' ? l.amount : 0)), due = scheme && !i.refund ? pension(i.y, scheme, i.frequency, i.covers, { all: total('ni') - given + (w?.all ?? 0), basic: total('basic') + (w?.basic ?? 0) }, i.usual) : null;
  const contribution: Contribution | null = i.refund ? { on: 0, employee: -i.refund.employee, employer: -i.refund.employer } : due && w ? { on: due.on, employee: Math.max(0, due.employee - w.pension.employee), employer: Math.max(0, due.employer - w.pension.employer) } : due;
  const upFront = scheme?.relief === 'sacrifice' ? contribution!.employee : 0, beforeTax = scheme?.relief === 'net' ? contribution!.employee : 0;
  const leaving = sum(i.lines, (l) => (ENDING.includes(l.kind) ? l.amount : 0)), over = (n: number) => Math.max(0, n - LEAVING_FREE), taxedLeaving = over(i.before.leaving + leaving) - over(i.before.leaving);
  const benefit = sum(i.lines, (l) => (l.kind === 'benefit' ? l.amount : 0)), taxable = total('tax') + taxedLeaving - upFront - beforeTax, niable = total('ni') - upFront;

  const p = taxPeriod(i.pays, i.frequency), one = i.frequency === 'month' ? 1 : FREQUENCIES[i.frequency].weeks;
  const tax = taxFor(i.y, { code, week1: i.week1, pay: taxable, benefit, number: p.number, of: i.weeks ? 52 : p.of, extra: p.extra, covers: i.weeks ?? one * i.covers, payBefore: i.before.taxable, taxBefore: i.before.tax });

  const yearly = i.director && (i.director.way === 'yearly' || i.director.last), l = yearly ? partYear(i.y, i.director!.weeks) : i.span ? limitsOver(i.y, i.span) : limits(i.y, one * i.covers, p.of);
  let ni = nicOn(i.y, i.letter, niable + (w?.niable ?? 0), l);
  if (w) for (const k of Object.keys(ni) as (keyof Nic)[]) ni[k] = ni[k] - w.nic[k] || 0;
  if (yearly) {
    // Earnings under an earlier letter use up the lower bands first. What has been paid already comes off.
    const mine = i.before.ni.find((x) => x.letter === i.letter), others = sum(i.before.ni.filter((x) => x.letter !== i.letter), (x) => x.earned), all = nicOn(i.y, i.letter, others + (mine?.earned ?? 0) + niable, l), first = nicOn(i.y, i.letter, others, l);
    const now = (k: keyof Nic) => all[k] - first[k] - (mine?.[k] ?? 0) || 0;
    ni = { employee: now('employee'), employer: now('employer'), atLel: now('atLel'), toPt: now('toPt'), toUel: now('toUel') };
  }
  const both = loans(i.y, i.plan, i.postgrad, niable + (w?.niable ?? 0), i.span ? { days: i.span } : i.frequency, i.covers), loan = { student: Math.max(0, both.student - (w?.student ?? 0)), postgrad: Math.max(0, both.postgrad - (w?.postgrad ?? 0)) };
  const attachable = total('attach') - upFront - tax.tax - ni.employee - (i.occupational && scheme?.relief !== 'sacrifice' ? contribution?.employee ?? 0 : 0);
  const held = orders(i.orders, attachable, loan, i.frequency, { covers: i.covers, had: i.held, spare: (i.spare ?? Infinity) - upFront, extra: i.extra }), deducted = -sum(i.lines, (x) => (x.kind === 'deduct' ? x.amount : 0)), gross = total('cash') + deducted - upFront;
  const net = gross - tax.tax - ni.employee - held.student - held.postgrad - (contribution?.employee ?? 0) + upFront - sum(held.taken, (t) => t.amount + t.fee) - deducted;
  return {
    gross, taxable, niable, basic: total('basic'), tax, letter: i.letter, limits: l, ni, class1a: bp(taxedLeaving, i.y.ni.employer), student: held.student, postgrad: held.postgrad,
    pension: contribution && (upFront ? { ...contribution, employer: contribution.employer + upFront, employee: 0 } : contribution), given: upFront, taken: held.taken, deducted, net, attachable,
  };
}
