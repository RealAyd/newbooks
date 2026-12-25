import { describe, expect, it } from 'vitest';
import { Employer, Past, Person, RunIn, Typed, build, earned, firstPeriod, leastWage, periodName } from '@/server/payroll/build';
import { Schedule, nextPeriod, periodOn } from '@/server/payroll/calendar';
import { partYear } from '@/server/payroll/ni';
import { YEARS } from '@/server/payroll/years';
import type { Day } from '@/lib/dates';

// How somebody's record becomes a payslip, with no database. HMRC's own figures are in payroll-rules.test.ts.
const Y = YEARS[2027], MONTHLY: Schedule = { frequency: 'month', anchor: '2026-04-01', pay_day: 28 }, WEEKLY: Schedule = { frequency: 'week', anchor: '2026-04-06', pay_day: 5 };
const nobody: Person = {
  id: 'p', number: '1', name: 'Anna Tester', born: '1985-05-05', started: '2020-01-06', paidFrom: '2026-04-01', left: null, nino: 'AB123456C', payee: '200000 11112222', bankOn: null, bankBy: null, code: '1257L', week1: false, taxFrom: '2026-04-06', niBasis: 'standard', niUntil: null,
  apprenticeFrom: null, directorFrom: null, directorTo: null, directorWay: 'yearly', plan: null, postgrad: false, earlier: null, pension: 'none', pensionFrom: null, pensionLeft: null, refund: false, pensionEmployee: null, pensionEmployer: null,
  pay: [{ from: '2020-01-06', basis: 'salary', amount: 3_600_000, hours: 37.5, works: [1, 2, 3, 4, 5], departmentId: null, fundId: null }], items: [], orders: [], absences: [], before: null, past: [],
};
const NONE: Employer = { scheme: null, occupational: false, wait: 0, reenrol: null };
/** Pays somebody for a period, and keeps the payslip as one that stands. */
class Payroll {
  constructor(public p: Person, public s: Schedule = MONTHLY, public e: Employer = NONE) {}
  see(on: Day, typed: Typed[] = [], kind: RunIn['kind'] = 'regular', pays?: Day) { const per = periodOn(this.s, on); return build(this.p, { kind, schedule: this.s, period: pays ? { ...per, pays } : per, y: Y }, this.e, typed); }
  pay(on: Day, typed: Typed[] = [], kind: RunIn['kind'] = 'regular', pays?: Day) {
    const b = this.see(on, typed, kind, pays), per = periodOn(this.s, on);
    const past: Past = { year: 2027, pays: pays ?? per.pays, start: per.start, end: per.end, regular: kind === 'regular', code: b.code, letter: b.letter, payee: this.p.payee, gross: b.slip.gross, taxable: b.slip.taxable, niable: b.slip.niable, tax: b.slip.tax.tax, student: b.slip.student, postgrad: b.slip.postgrad, nic: b.slip.ni,
      pension: { employee: b.slip.pension?.employee ?? 0, employer: b.slip.pension?.employer ?? 0, given: b.given }, lines: b.lines.map((l) => ({ key: l.key, kind: l.kind, amount: l.amount, quantity: l.quantity ?? null, itemId: l.itemId ?? null, absenceId: l.absenceId ?? null, byHand: !!l.by })), attachable: b.slip.attachable, orders: b.slip.taken };
    this.p = { ...this.p, past: [...this.p.past, past], orders: this.p.orders.map((o) => { const t = b.slip.taken.find((x) => x.id === o.id); return t ? { ...o, taken: o.taken + t.amount, behind: t.behind, guard: t.guard } : o; }) };
    if (b.enrolled) this.p = { ...this.p, pension: 'in', pensionFrom: b.enrolled };
    return b;
  }
  is(p: Partial<Person>): this { this.p = { ...this.p, ...p }; return this; }
}
const own = (kind: Typed['kind'], amount: number): Typed => ({ key: `own:${kind}`, kind, name: kind, amount, quantity: null, rate: null, accountId: null, note: null, by: 'Tom' });
const lines = (b: ReturnType<Payroll['see']>) => Object.fromEntries(b.lines.map((l) => [l.name, l.amount]));
const said = (b: ReturnType<Payroll['see']>) => b.flags.map((f) => `${f.level}: ${f.text}`).join('\n');

describe('directors', () => {
  // HMRC's guide CA44 for 2026 to 2027, "Quick guide to pro rata annual earnings periods": weeks left, then LEL, PT, ST, FUST and UEL in pounds.
  const CA44 = [[51, 6579, 12329, 4904, 24520, 49304], [50, 6450, 12087, 4808, 24039, 48337], [49, 6321, 11845, 4712, 23558, 47370], [48, 6192, 11604, 4616, 23077, 46404], [47, 6063, 11362, 4520, 22597, 45437], [46, 5934, 11120, 4424, 22116, 44470], [45, 5805, 10878, 4327, 21635, 43503], [44, 5676, 10637, 4231, 21154, 42537], [43, 5547, 10395, 4135, 20674, 41570], [42, 5418, 10153, 4039, 20193, 40603], [41, 5289, 9911, 3943, 19712, 39636], [40, 5160, 9670, 3847, 19231, 38670], [39, 5031, 9428, 3750, 18750, 37703], [38, 4902, 9186, 3654, 18270, 36736], [37, 4773, 8945, 3558, 17789, 35770], [36, 4644, 8703, 3462, 17308, 34803], [35, 4515, 8461, 3366, 16827, 33836], [34, 4386, 8219, 3270, 16347, 32869], [33, 4257, 7978, 3174, 15866, 31903], [32, 4128, 7736, 3077, 15385, 30936], [31, 3999, 7494, 2981, 14904, 29969], [30, 3870, 7252, 2885, 14424, 29002], [29, 3741, 7011, 2789, 13943, 28036], [28, 3612, 6769, 2693, 13462, 27069], [27, 3483, 6527, 2597, 12981, 26102], [26, 3354, 6285, 2500, 12500, 25135], [25, 3225, 6044, 2404, 12020, 24169], [24, 3096, 5802, 2308, 11539, 23202], [23, 2967, 5560, 2212, 11058, 22235], [22, 2838, 5319, 2116, 10577, 21269], [21, 2709, 5077, 2020, 10097, 20302], [20, 2580, 4835, 1924, 9616, 19335], [19, 2451, 4593, 1827, 9135, 18368], [18, 2322, 4352, 1731, 8654, 17402], [17, 2193, 4110, 1635, 8174, 16435], [16, 2064, 3868, 1539, 7693, 15468], [15, 1935, 3626, 1443, 7212, 14501], [14, 1806, 3385, 1347, 6731, 13535], [13, 1677, 3143, 1250, 6250, 12568], [12, 1548, 2901, 1154, 5770, 11601], [11, 1419, 2660, 1058, 5289, 10635], [10, 1290, 2418, 962, 4808, 9668], [9, 1161, 2176, 866, 4327, 8701], [8, 1032, 1934, 770, 3847, 7734], [7, 903, 1693, 674, 3366, 6768], [6, 774, 1451, 577, 2885, 5801], [5, 645, 1209, 481, 2404, 4834], [4, 516, 967, 385, 1924, 3867], [3, 387, 726, 289, 1443, 2901], [2, 258, 484, 193, 962, 1934], [1, 129, 242, 97, 481, 967]];
  it('have HMRC\'s limits for however much of the year is left', () => {
    // For one week the table rounds £96.15 up to £97, but HMRC's specification for software, NICs guidance 2026 to 2027, says to use the nearest pound there.
    for (const [weeks, lel, pt, up, fust, uel] of CA44) { const st = weeks === 1 ? 96 : up, l = partYear(Y, weeks); expect([weeks, l.lel / 100, l.pt / 100, l.st / 100, l.fust / 100, l.uel / 100]).toEqual([weeks, lel, pt, st, fust, uel]); }
  });
  it('pay nothing until their pay for the year reaches the threshold', () => {
    const d = new Payroll(nobody).is({ directorFrom: '2019-01-01' });
    // £3,000 a month reaches £12,570 in the fifth month.
    expect([1, 2, 3, 4, 5].map((n) => d.pay(`2026-0${n + 3}-10` as Day).slip.ni.employee)).toEqual([0, 0, 0, 0, Math.round((1_500_000 - 1_257_000) * 0.08)]);
  });
  it('have the year they were appointed counted from the week it happened', () => {
    const d = new Payroll(nobody);
    d.pay('2026-04-10'); d.pay('2026-05-10');
    d.is({ directorFrom: '2026-06-08' }); // Tax week 10, so 43 weeks are left.
    const june = d.pay('2026-06-10');
    expect([june.in.director?.weeks, june.slip.limits.pt, june.slip.ni.employee]).toEqual([43, 1_039_500, 0]);
    // What they earned before that has had its own National Insurance, and isn't counted again.
    const rest = ['2026-07-10', '2026-08-10', '2026-09-10'].map((x) => d.pay(x as Day).slip.ni.employee);
    expect(rest).toEqual([0, 0, Math.round((1_200_000 - 1_039_500) * 0.08)]);
  });
  it('can be charged a month at a time, with the year put right at the end', () => {
    const d = new Payroll(nobody).is({ directorFrom: '2019-01-01', directorWay: 'usual' });
    let paid = 0;
    for (let k = periodOn(MONTHLY, '2026-04-10'); k.pays <= '2027-03-28'; k = nextPeriod(MONTHLY, k)) { const b = d.pay(k.start); if (k.start === '2026-04-01') expect(b.slip.ni.employee).toBe(15_616); paid += b.slip.ni.employee; }
    expect(paid).toBe(Math.round((3_600_000 - 1_257_000) * 0.08));
  });
});

describe('figures from another system', () => {
  const before = { year: 2027, taxable: 1_800_000, tax: 234_180, leaving: 0, ni: [] };
  it('count in the year they are for', () => {
    expect(new Payroll({ ...nobody, paidFrom: '2026-10-01', before }).see('2026-10-10').in.before).toMatchObject({ taxable: 1_800_000, tax: 234_180 });
  });
  it('don\'t count in any other', () => {
    expect(new Payroll({ ...nobody, before: { ...before, year: 2026 } }).see('2026-10-10').in.before).toMatchObject({ taxable: 0, tax: 0 });
  });
});

describe('leaving', () => {
  it('counts every payment for the same job against the £30,000 that is free of tax', () => {
    const p = new Payroll(nobody).is({ left: '2026-04-30' });
    p.pay('2026-04-10', [own('leaving', 2_500_000)]);
    // The first £25,000 was in one tax year, and the rest comes in another.
    p.is({ past: p.p.past.map((x) => ({ ...x, year: 2026 })) });
    const b = p.see('2026-06-10', [own('leaving', 800_000)], 'extra', '2026-06-10');
    expect([b.slip.taxable, b.slip.niable, b.slip.class1a, b.slip.gross]).toEqual([300_000, 0, 45_000, 800_000]);
  });
  it('uses a week\'s limits for one-off pay, and the usual ones for wages', () => {
    const p = new Payroll({ ...nobody, plan: '2' }).is({ left: '2026-04-30' });
    p.pay('2026-04-10');
    // £1,000 against a week's limits: 8% from £242 to £967 and 2% of the rest. The loan is 9% of what is over £565.09.
    const bonus = p.see('2026-06-10', [own('bonus', 100_000)], 'extra', '2026-06-10'), owed = p.see('2026-06-10', [own('salary', 100_000)], 'extra', '2026-06-10');
    expect([bonus.slip.ni.employee, bonus.slip.student, bonus.slip.tax.tax]).toEqual([5_800 + 66, 3_900, 20_000]);
    expect(said(bonus)).toContain('a week\'s limits are used for National Insurance. If they were expecting this bonus, enter it as commission instead');
    expect([owed.slip.ni.employee, owed.slip.student, owed.slip.tax.tax]).toEqual([0, 0, 20_000]);
    // With wages on the same day, the two are added together and the month's limits are used.
    const first = p.pay('2026-06-10', [own('salary', 100_000)], 'extra', '2026-06-10').slip.ni, then = p.see('2026-06-10', [own('bonus', 100_000)], 'extra', '2026-06-10').slip.ni;
    expect([first.employee + then.employee, first.atLel + then.atLel, first.toPt + then.toPt]).toEqual([Math.round((200_000 - 104_800) * 0.08), 55_900, 48_900]);
  });
  const baby = { id: 'a', kind: 'maternity' as const, start: '2026-05-01', end: null, entitled: true, awe: 700_000_000, fullPay: false, weeks: null, had: 0, linkedTo: null, settledTo: null, void: false };
  it('goes on paying maternity pay after they have left, with a month\'s limits', () => {
    const p = new Payroll(nobody).is({ left: '2026-05-15', absences: [baby] });
    p.pay('2026-04-10');
    const may = p.pay('2026-05-10'), june = p.pay('2026-06-10');
    // Six weeks at nine tenths of £700 is £630. All of May is due, though they left half way through it.
    expect([may.final, lines(may)['Statutory maternity pay']]).toEqual([true, 63_000 * 31 / 7]);
    expect(said(may)).toContain('Their statutory maternity pay goes on until 28 Jan 2027, unless they start work for somebody else first.');
    // 11 more days of June at £630 a week, then 19 at £194.32.
    expect([june.after, june.code, june.week1, lines(june)]).toEqual([true, '0T', true, { 'Statutory maternity pay': june.slip.gross }]);
    expect(june.slip.gross).toBe(Math.ceil((63_000 * 42) / 7) - 63_000 * 31 / 7 + Math.ceil((19_432 * 19) / 7));
    // 8% of what is above £1,048 is £37.5552. HMRC looks only at the third figure, and drops a 5.
    expect([june.slip.gross, june.slip.ni.employee, june.slip.ni.atLel]).toEqual([151_744, 3_755, 55_900]);
    // Sick pay ends with the job.
    const off = new Payroll(nobody).is({ left: '2026-05-15', absences: [{ ...baby, kind: 'sick', awe: 700_000_000 }] });
    off.pay('2026-04-10'); off.pay('2026-05-10');
    expect(off.see('2026-06-10').lines).toEqual([]);
  });
  it('takes nothing for National Insurance or loans after somebody has died', () => {
    const p = new Payroll({ ...nobody, plan: '2', postgrad: true }).is({ left: '2026-05-06', died: true, absences: [{ ...baby, start: '2026-05-04' }] });
    p.pay('2026-04-10');
    const last = p.pay('2026-05-10');
    expect([last.final, last.letter, last.slip.ni, last.slip.student, last.slip.postgrad, last.code]).toEqual([true, 'X', { employee: 0, employer: 0, atLel: 0, toPt: 0, toUel: 0 }, 0, 0, '1257L']);
    // Their usual code still applies to it. Two months of free pay against £3,772.86 leaves £1,676 to tax at 20%, less the £390.20 already taken.
    expect([last.slip.taxable, last.slip.tax.tax]).toEqual([77_286, 33_520 - 39_020]);
    // Family pay is due to the end of the week they died in.
    expect(lines(last)['Statutory maternity pay']).toBe(63_000);
    expect(said(last)).toContain('look: They died on 6 May 2026. Nothing is due for National Insurance or student loans, and there is no P45.');
    const later = p.see('2026-06-10', [own('holiday', 100_000)], 'extra', '2026-06-10');
    expect([later.letter, later.code, later.week1, later.slip.ni.employer, later.slip.student, later.slip.tax.tax]).toEqual(['X', '0T', true, 0, 0, 20_000]);
    // Leave that was still to come never started.
    const never = new Payroll(nobody).is({ left: '2026-05-06', died: true, absences: [{ ...baby, start: '2026-05-11' }] });
    never.pay('2026-04-10');
    expect(Object.keys(lines(never.see('2026-05-10')))).toEqual(['Salary, 4 of 21 working days']);
  });
  it('pays only the days they were here', () => {
    const b = new Payroll(nobody).is({ paidFrom: '2026-06-01', left: '2026-06-12' }).see('2026-06-20');
    expect([lines(b), b.final]).toEqual([{ 'Salary, 10 of 22 working days': 136_364 }, true]);
  });
});

describe('hours and part periods', () => {
  it('shares a salary out by the days somebody works, not by the calendar', () => {
    const p = { ...nobody, started: '2026-06-17', paidFrom: '2026-06-17', pay: [{ ...nobody.pay[0], from: '2026-06-17', works: [1, 2, 3] }] };
    // June 2026 has five Mondays, five Tuesdays and four Wednesdays. From the 17th there are two of each.
    expect(earned(p, MONTHLY, periodOn(MONTHLY, '2026-06-20'))[0]).toMatchObject({ days: 6, of: 14, amount: Math.round(300_000 * 6 / 14) });
  });
  it('splits a period when a rate changes inside it', () => {
    const p = { ...nobody, paidFrom: '2026-06-01', pay: [...nobody.pay, { ...nobody.pay[0], from: '2026-06-15', amount: 4_800_000 }] }, b = new Payroll(p).see('2026-06-20');
    expect(lines(b)).toEqual({ 'Salary, 10 of 22 working days': 136_364, 'Salary, 12 of 22 working days': 218_182 });
  });
  it('pays a week by the hours in it', () => {
    const p = { ...nobody, paidFrom: '2026-04-13', pay: [{ ...nobody.pay[0], basis: 'hourly' as const, amount: 1_500, hours: 40 }] }, b = new Payroll(p, WEEKLY).see('2026-04-15');
    expect([lines(b), b.hours, periodName(WEEKLY, periodOn(WEEKLY, '2026-04-15'))]).toEqual([{ 'Hours worked': 60_000 }, 40, 'week to 19 Apr']);
  });
  it('starts with the first pay day here, not the first one there ever was', () => {
    expect(firstPeriod(MONTHLY, '2026-05-01').start).toBe('2026-05-01');
    expect(firstPeriod(MONTHLY, '2026-04-28').start).toBe('2026-04-01');
    expect(firstPeriod(WEEKLY, '2026-04-20').start).toBe('2026-04-13');
  });
  it('knows the least the law allows, and says so', () => {
    expect([leastWage(Y, nobody, '2026-04-01'), leastWage(Y, { born: '2007-05-05', apprenticeFrom: null }, '2026-06-01'), leastWage(Y, { born: '2009-05-05', apprenticeFrom: null }, '2026-06-01'), leastWage(Y, { born: '2000-01-01', apprenticeFrom: '2026-05-01' }, '2026-06-01')]).toEqual([1_271, 1_085, 800, 800]);
    expect(said(new Payroll({ ...nobody, pay: [{ ...nobody.pay[0], amount: 2_400_000, hours: 40 }] }).see('2026-06-10'))).toContain('look: They are paid £11.53 an hour. The least the law allows for them is £12.71.');
    // An office isn't a job, so for a director it depends on what NewBooks can't know.
    expect(said(new Payroll({ ...nobody, directorFrom: '2019-01-01', pay: [{ ...nobody.pay[0], amount: 1_260_000, hours: 37.5 }] }).see('2026-06-10'))).toContain('note: They are paid £6.46 an hour. The minimum wage, £12.71 for their age, covers a director only if they have a contract of employment.');
  });
});

describe('what a person is asked to look at', () => {
  it('says when pay jumps for no reason on record, and not when there is one', () => {
    const p = new Payroll(nobody); p.pay('2026-04-10');
    expect(said(p.see('2026-05-10'))).toBe('');
    expect(said(p.see('2026-05-10', [own('bonus', 100_000)]))).toContain('£1,000.00 more than last time: a line entered by hand.');
    p.is({ items: [{ id: 'i', kind: 'other', name: 'Car allowance', amount: 60_000, from: '2026-05-01', to: null, stopAt: null, accountId: null }] });
    expect(said(p.see('2026-05-10'))).toContain('£600.00 more than last time: Car allowance started.');
    p.pay('2026-05-10'); p.is({ items: [{ ...p.p.items[0], to: '2026-05-31' }] });
    expect(said(p.see('2026-06-10'))).toContain('£600.00 less than last time: Car allowance ended.');
  });
  it('says why pay went back to normal', () => {
    const p = new Payroll(nobody); p.pay('2026-04-10'); p.pay('2026-05-10', [own('bonus', 100_000)]);
    expect(said(p.see('2026-06-10'))).toBe('look: Pay before deductions is £3,000.00, £1,000.00 less than last time: last time included £1,000.00 entered by hand.');
    // The pay run lists what changed, so it needn't say this one twice.
    expect(p.see('2026-06-10').flags[0].known).toBe(true);
    p.pay('2026-06-10');
    p.is({ absences: [{ id: 's', kind: 'unpaid', start: '2026-07-06', end: '2026-07-17', entitled: false, awe: null, fullPay: false, weeks: null, had: 0, linkedTo: null, settledTo: null, void: false }] });
    p.pay('2026-07-10');
    expect(said(p.see('2026-08-10'))).toContain('more than last time: they were away last time.');
  });
  it('waits for the hours before it compares pay with last time', () => {
    const p = new Payroll({ ...nobody, pay: [{ ...nobody.pay[0], basis: 'hourly', amount: 1_600, hours: null }] });
    p.pay('2026-04-10', [{ ...own('hours', 160_000), key: `pay:${nobody.pay[0].from}`, quantity: 100, rate: 1_600 }]);
    expect(said(p.see('2026-05-10'))).toBe('stop: Enter the hours they worked. Enter 0 if there were none.');
  });
  it('compares bank details with the last payslip, so a change on the same day is still seen', () => {
    const p = new Payroll(nobody); p.pay('2026-04-10');
    p.is({ payee: '404040 99998888', bankOn: '2026-04-28', bankBy: 'Priya' });
    expect(said(p.see('2026-05-10'))).toContain('look: Bank details were changed on 28 Apr 2026 by Priya. Check with them in person or on a number you already hold.');
    p.pay('2026-05-10');
    expect(said(p.see('2026-06-10'))).toBe('');
  });
  it('goes back to an ordinary code at the start of a new tax year', () => {
    expect(new Payroll(nobody).is({ week1: true, taxFrom: '2026-01-10' }).see('2026-04-10').week1).toBe(false);
    expect(new Payroll(nobody).is({ week1: true, taxFrom: '2026-05-10' }).see('2026-05-10').week1).toBe(true);
  });
});

describe('time away', () => {
  const away = { id: 'a', kind: 'maternity' as const, start: '2026-06-01', end: null, entitled: true, awe: 692_307_692, fullPay: false, weeks: null, had: 0, linkedTo: null, settledTo: null, void: false };
  it('pays maternity leave for 39 weeks and then nothing', () => {
    const p = new Payroll(nobody).is({ absences: [away] }), paid: number[] = [];
    p.pay('2026-04-10'); p.pay('2026-05-10');
    for (let k = periodOn(MONTHLY, '2026-06-10'); k.start <= '2027-03-01'; k = nextPeriod(MONTHLY, k)) { const b = p.pay(k.start); expect(b.lines.find((l) => l.kind === 'away')?.amount).toBe(-300_000); paid.push(b.lines.find((l) => l.kind === 'smp')?.amount ?? 0); }
    // Six weeks at 90% of £692.31, then 33 at £194.32, and every part week rounded up to the next penny as it is paid.
    const weeks = 6 * 0.9 * 692.307692 + 33 * 194.32;
    expect(paid.reduce((a, b) => a + b) / 100).toBeGreaterThanOrEqual(weeks);
    expect(paid.reduce((a, b) => a + b) / 100).toBeLessThan(weeks + 0.7);
    // 39 weeks from 1 June end on 28 February.
    expect(paid.at(-1)).toBe(0);
  });
  it('pays the last weekend of family leave with the month it falls in, and says when a week is lost', () => {
    // Back on Monday 2 November, so the week from 26 October is paid in full, with its Sunday in November.
    const p = new Payroll(nobody).is({ paidFrom: '2026-10-01', absences: [{ ...away, kind: 'paternity', start: '2026-10-19', end: '2026-10-30' }] });
    expect(lines(p.pay('2026-10-10'))['Statutory paternity pay']).toBe(19_432 + 16_656);
    expect(lines(p.pay('2026-11-10'))).toEqual({ Salary: 300_000, 'Statutory paternity pay': 19_432 - 16_656 });
    // They came back on the Thursday after all.
    p.is({ absences: [{ ...away, kind: 'paternity', start: '2026-10-19', end: '2026-10-28' }] });
    const b = p.see('2026-12-10');
    expect(lines(b)['Statutory paternity pay']).toBe(-19_432);
    const k = new Payroll(nobody).is({ paidFrom: '2026-10-01', absences: [{ ...away, kind: 'paternity', start: '2026-10-19', end: '2026-10-28' }] }).see('2026-10-10');
    expect([lines(k)['Statutory paternity pay'], said(k)]).toEqual([19_432, expect.stringContaining('look: There is no statutory paternity pay for the week that began on 26 Oct 2026, because they worked in it.')]);
  });
  it('takes nothing off somebody on full pay, and shows what part of it is statutory', () => {
    const b = new Payroll(nobody).is({ paidFrom: '2026-06-01', absences: [{ ...away, kind: 'sick', end: '2026-06-05', awe: 692_307_692, fullPay: true }] }).see('2026-06-10');
    expect([b.slip.gross, lines(b)]).toEqual([300_000, { Salary: 300_000, 'Sick: statutory pay is part of your normal pay': -12_325, 'Statutory sick pay': 12_325 }]);
  });
  it('takes off what a strike or unpaid leave cost, and pays nothing for it', () => {
    const b = new Payroll(nobody).is({ paidFrom: '2026-06-01', absences: [{ ...away, kind: 'strike', start: '2026-06-10', end: '2026-06-11', entitled: false, awe: null }] }).see('2026-06-10');
    expect(lines(b)).toEqual({ Salary: 300_000, 'Strike, 2 days': -27_273 });
  });
});
