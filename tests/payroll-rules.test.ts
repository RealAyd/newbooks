import { describe, expect, it } from 'vitest';
import { YEARS } from '@/server/payroll/years';
import { bankHolidays, nextPeriod, payeDue, periodOn, taxMonth, taxMonthDates, taxPeriod, taxWeek, taxYear, workingDay } from '@/server/payroll/calendar';
import { forOne, readCode, taxFor, taxOn } from '@/server/payroll/paye';
import { limits, letterFor, nicOn, partYear, pensionDay, yearly } from '@/server/payroll/ni';
import { Order, byTable, loans, orders, pension, standing } from '@/server/payroll/deductions';
import { Spell, average, longEnough, payWeeks, sickEnds, statutory, testDay } from '@/server/payroll/leave';
import { Line, SlipIn, work } from '@/server/payroll/slip';
import type { Day } from '@/lib/dates';

const y = YEARS[2027], code = (t: string) => readCode(t)!;
const tax = (t: string, pay: number, n: number, of: 12 | 52 = 12) => taxOn(y, code(t), pay, n, of).due;

describe('The payroll calendar', () => {
  it('starts each tax year, month and week on the 6th', () => {
    expect([taxYear('2026-04-05'), taxYear('2026-04-06'), taxYear('2027-01-01')]).toEqual([2026, 2027, 2027]);
    expect(['2026-04-06', '2026-05-05', '2026-05-06', '2027-01-01', '2027-04-05'].map(taxMonth)).toEqual([1, 1, 2, 9, 12]);
    expect(['2026-04-06', '2026-04-12', '2026-04-13', '2027-04-04', '2027-04-05'].map(taxWeek)).toEqual([1, 1, 2, 52, 53]);
    expect(taxMonthDates(2027, 9)).toEqual({ start: '2026-12-06', end: '2027-01-05' });
  });
  it('gives an extra pay day at the end of the year its own number', () => {
    expect(taxPeriod('2027-04-05', 'week')).toEqual({ number: 1, of: 52, extra: true, told: 53 });
    expect(taxPeriod('2027-04-05', 'fortnight')).toEqual({ number: 2, of: 52, extra: true, told: 54 });
    expect(taxPeriod('2027-04-05', 'four_weeks')).toEqual({ number: 4, of: 52, extra: true, told: 56 });
    expect(taxPeriod('2027-04-05', 'month')).toMatchObject({ number: 12, extra: false, told: 12 });
  });
  it('knows the bank holidays, and moves the money to the working day before', () => {
    // GOV.UK's list for England and Wales.
    expect([...bankHolidays(2026)].sort()).toEqual(['2026-01-01', '2026-04-03', '2026-04-06', '2026-05-04', '2026-05-25', '2026-08-31', '2026-12-25', '2026-12-28']);
    expect([...bankHolidays(2027)].sort()).toEqual(['2027-01-01', '2027-03-26', '2027-03-29', '2027-05-03', '2027-05-31', '2027-08-30', '2027-12-27', '2027-12-28']);
    expect([...bankHolidays(2022)].filter((d) => d > '2022-12')).toEqual(['2022-12-26', '2022-12-27']);
    expect(workingDay('2026-12-28')).toBe('2026-12-24');
    // The 22nd of November 2026 is a Sunday.
    expect(payeDue(2027, 7)).toBe('2026-11-20');
  });
  it('keeps the usual pay day for tax and pays on the last working day before it', () => {
    const month = { frequency: 'month' as const, anchor: '2026-04-01', pay_day: 31 };
    expect(periodOn(month, '2026-05-14')).toEqual({ start: '2026-05-01', end: '2026-05-31', pays: '2026-05-31', bank: '2026-05-29' });
    expect(nextPeriod(month, periodOn(month, '2026-05-14')).pays).toBe('2026-06-30');
    expect(periodOn({ ...month, pay_day: 7, in_arrears: true }, '2026-05-14')).toMatchObject({ start: '2026-05-01', pays: '2026-06-07', bank: '2026-06-05' });
    const two = { frequency: 'fortnight' as const, anchor: '2026-04-06', pay_day: 5 };
    expect(periodOn(two, '2026-04-20')).toEqual({ start: '2026-04-20', end: '2026-05-03', pays: '2026-05-08', bank: '2026-05-08' });
    expect(periodOn(two, '2026-04-01').start).toBe('2026-03-23');
  });
});

describe('Income tax', () => {
  it('reads every kind of code, and refuses what isn\'t one', () => {
    expect(readCode('1257l')).toMatchObject({ text: '1257L', region: 'uk', kind: 'allowance', number: 1257, week1: false });
    expect(readCode('S1257L M1')).toMatchObject({ region: 'S', number: 1257, week1: true });
    expect(readCode('1257L W1/M1')).toMatchObject({ text: '1257L', week1: true });
    expect(readCode('CK100X')).toMatchObject({ region: 'C', kind: 'K', number: 100, week1: true });
    expect([readCode('BR'), readCode('SD3'), readCode('D1')].map((c) => [c!.kind, c!.number])).toEqual([['flat', 0], ['flat', 4], ['flat', 2]]);
    for (const bad of ['', '1257', 'L1257', 'D2', 'SNT', 'K', 'K0', '12 57', 'BRL']) expect(readCode(bad), bad).toBeNull();
  });
  it('shares an allowance out the way the tax tables do', () => {
    // HMRC's Tables A: codes 1, 257 and 500 in week 1 and month 1, and what each whole table of 500 codes adds up to. Codes above 500 are made of parts.
    expect([1, 257, 500].map((c) => forOne(c, 52))).toEqual([37, 4960, 9633]);
    expect([1, 257, 500].map((c) => forOne(c, 12))).toEqual([159, 21_492, 41_742]);
    const table = (of: 12 | 52) => Array.from({ length: 500 }, (_, i) => forOne(i + 1, of)).reduce((a, b) => a + b, 0);
    expect([table(52), table(12)]).toEqual([2_417_538, 10_475_167]);
    expect([forOne(1257, 52), forOne(1257, 12), forOne(0, 52)]).toEqual([4960 + 2 * 9616, 21_492 + 2 * 41_667, 0]);
  });
  // The worked examples in HMRC's "Taxable Pay Tables Manual Method" for April 2026.
  it.each([[3, '431L', 203_000, 11, 52, 22_320], [4, 'BR', 150_000, 11, 52, 30_000], [5, '0T', 2_030_000, 4, 12, 560_666], [6, '0T', 4_921_400, 4, 12, 1_754_730], [7, 'S431L', 161_200, 18, 52, 2204],
    [8, 'S0T', 413_300, 4, 12, 81_337], [9, 'S0T', 4_921_400, 4, 12, 1_950_083], [12, 'C0T', 2_030_000, 4, 12, 560_666], [13, 'C0T', 4_921_400, 4, 12, 1_754_730]] as const)('agrees with HMRC\'s example %i', (_n, c, pay, n, of, due) => expect(tax(c, pay, n, of)).toBe(due));
  it('taxes a year of pay at each country\'s rates', () => {
    // £60,000 with a code of 1257L leaves £47,420 after twelve lots of £1,048.26.
    expect(tax('1257L', 6_000_000, 12)).toBe(754_000 + (47_420 - 37_700) * 40);
    expect(tax('C1257L', 6_000_000, 12)).toBe(tax('1257L', 6_000_000, 12));
    expect(tax('S1257L', 6_000_000, 12)).toBe(632_009 + (47_420 - 31_092) * 42);
    expect(tax('0T', 15_000_000, 12)).toBe(4_251_600 + (150_000 - 125_140) * 45);
    expect(tax('BR', 123_499, 1)).toBe(24_680);
    expect([tax('D0', 100_000, 1), tax('D1', 100_000, 1), tax('SD0', 100_000, 1), tax('SD3', 100_000, 1), tax('NT', 100_000, 1)]).toEqual([40_000, 45_000, 21_000, 48_000, 0]);
    expect(tax('K100', 100_000, 1)).toBe(1084 * 20);
    expect(tax('1257L', 104_826, 1)).toBe(0);
  });
  it('adds up over the year to what one payment would have been taxed, except for the pence', () => {
    let pay = 0, paid = 0;
    for (let n = 1; n <= 12; n++) { const t = taxFor(y, { code: code('1257L'), week1: false, pay: 350_000, number: n, of: 12, covers: 1, payBefore: pay, taxBefore: paid }); pay += 350_000; paid += t.tax; }
    expect(paid).toBe(tax('1257L', 4_200_000, 12));
  });
  it('gives tax back when pay falls, but not on a week 1 code', () => {
    const t = { code: code('1257L'), pay: 0, number: 2, of: 12 as const, covers: 1, payBefore: 400_000, taxBefore: 59_020 };
    expect(taxFor(y, { ...t, week1: false }).tax).toBeLessThan(0);
    expect(taxFor(y, { ...t, week1: true }).tax).toBe(0);
  });
  it('never takes more than half of a payment, leaving out benefits', () => {
    const t = { code: code('K2000'), week1: false, number: 1, of: 12 as const, covers: 1, payBefore: 0, taxBefore: 0 };
    expect(taxFor(y, { ...t, pay: 50_001 })).toMatchObject({ tax: 25_000, limited: true });
    expect(taxFor(y, { ...t, pay: 150_000, benefit: 100_000 }).tax).toBe(25_000);
  });
  it('treats an extra pay day as a week on its own', () => {
    const t = taxFor(y, { code: code('1257L'), week1: false, pay: 50_000, number: 1, of: 52, extra: true, covers: 1, payBefore: 2_600_000, taxBefore: 268_000 });
    expect(t).toMatchObject({ tax: 51 * 100 + 60, cumulative: false });
  });
});

describe('National Insurance', () => {
  it('has HMRC\'s thresholds for every pay period', () => {
    const show = (n: number, of: 12 | 52) => Object.values(limits(y, n, of)).map((x) => x / 100);
    expect(show(1, 52)).toEqual([129, 96, 242, 481, 967]);
    expect(show(2, 52)).toEqual([258, 193, 484, 962, 1934]);
    expect(show(4, 52)).toEqual([516, 385, 967, 1924, 3867]);
    expect(show(1, 12)).toEqual([559, 417, 1048, 2083, 4189]);
    expect(show(3, 12)).toEqual([1677, 1250, 3143, 6250, 12568]);
    expect(show(6, 12)).toEqual([3354, 2500, 6285, 12500, 25135]);
    expect(Object.values(yearly(y)).map((x) => x / 100)).toEqual([6708, 5000, 12570, 25000, 50270]);
  });
  // The worked examples in HMRC's "National Insurance contributions guidance for software developers", 2026 to 2027. Two of the totals
  // printed there don't agree with their own steps (examples 3 and 5). These are the steps.
  it.each([
    [1, 'A', 12_953, limits(y, 1, 52), 0, 503], [2, 'A', 100_000, limits(y, 1, 52), 5866, 13_560], [3, 'B', 50_800, limits(y, 2, 52), 44, 4725], [4, 'M', 100_400, limits(y, 1, 52), 5874, 555],
    [5, 'A', 3_764_300, partYear(y, 18), 144_882, 538_680], [6, 'M', 5_200_000, yearly(y), 305_060, 25_950], [7, 'H', 25_000, limits(y, 1, 52), 64, 0], [8, 'F', 500_000, limits(y, 1, 12), 26_750, 43_755],
    [9, 'I', 500_000, limits(y, 1, 12), 7433, 43_755], [10, 'K', 500_000, limits(y, 1, 12), 0, 43_755], [11, 'D', 500_000, limits(y, 1, 12), 7904, 43_755], [12, 'V', 500_000, limits(y, 1, 12), 26_750, 12_165],
  ] as const)('agrees with HMRC\'s example %i', (_n, letter, pay, l, employee, employer) => expect(nicOn(y, letter, pay, l)).toMatchObject({ employee, employer }));
  it('shows the bands HMRC asks for', () => {
    expect(nicOn(y, 'A', 100_000, limits(y, 1, 52))).toMatchObject({ atLel: 12_900, toPt: 11_300, toUel: 72_500 });
    expect(nicOn(y, 'A', 12_899, limits(y, 1, 52))).toMatchObject({ atLel: 0, toPt: 0, toUel: 0 });
    expect(nicOn(y, 'X', 500_000, limits(y, 1, 12))).toEqual({ employee: 0, employer: 0, atLel: 0, toPt: 0, toUel: 0 });
  });
  it('works out State Pension age from the timetable', () => {
    expect(['1955-02-28', '1960-04-05', '1960-04-06', '1960-07-31', '1961-03-05', '1961-03-06', '1977-04-05', '1977-04-06', '1978-04-05', '1978-04-06'].map(pensionDay))
      .toEqual(['2021-02-28', '2026-04-05', '2026-05-06', '2026-11-30', '2028-02-05', '2028-03-06', '2044-04-05', '2044-05-06', '2046-03-06', '2046-04-06']);
    expect(pensionDay('1956-02-29')).toBe('2022-03-01');
  });
  it('changes the letter by itself as people get older', () => {
    expect(letterFor('2006-01-10', 'standard', null, '2027-01-09')).toBe('M');
    expect(letterFor('2006-01-10', 'standard', null, '2027-01-10')).toBe('A');
    expect(letterFor('2002-06-01', 'apprentice', null, '2026-12-25')).toBe('H');
    expect(letterFor('2001-06-01', 'apprentice', null, '2026-12-25')).toBe('A');
    expect(letterFor('2005-06-01', 'apprentice', '2026-11-30', '2026-12-25')).toBe('A');
    expect(letterFor('1960-07-31', 'standard', null, '2026-11-29')).toBe('A');
    expect(letterFor('1960-07-31', 'freeport', null, '2026-11-30')).toBe('S');
    expect(letterFor('1990-07-31', 'veteran', '2026-10-01', '2026-12-25')).toBe('A');
    expect(letterFor('2011-07-31', 'standard', null, '2026-12-25')).toBe('X');
    expect(letterFor('2007-07-31', 'deferred', null, '2026-12-25')).toBe('Z');
  });
});

describe('Student loans, pensions and orders', () => {
  it('takes student loans in whole pounds above each threshold', () => {
    // £2,500 a month: plan 2 starts at £2,448.75, plan 1 at £2,241.66 and a postgraduate loan at £1,750.
    expect(loans(y, '2', false, 250_000, 'month')).toEqual({ student: 400, postgrad: 0 });
    expect(loans(y, '1', true, 250_000, 'month')).toEqual({ student: 2300, postgrad: 4500 });
    expect(loans(y, '5', false, 60_000, 'week')).toEqual({ student: 1000, postgrad: 0 });
    expect(loans(y, null, false, 900_000, 'month')).toEqual({ student: 0, postgrad: 0 });
  });
  it('works out pension contributions on the band, on basic pay, and with each kind of tax relief', () => {
    const s = { relief: 'relief' as const, on: 'band' as const, employer: 300, employee: 500 };
    expect(pension(y, s, 'month', 1, { all: 200_000, basic: 200_000 })).toEqual({ on: 148_000, employee: 5920, employer: 4440 });
    expect(pension(y, { ...s, relief: 'net' }, 'month', 1, { all: 200_000, basic: 200_000 }).employee).toBe(7400);
    expect(pension(y, { ...s, on: 'basic' }, 'month', 1, { all: 200_000, basic: 150_000 })).toEqual({ on: 150_000, employee: 6000, employer: 4500 });
    expect(pension(y, s, 'month', 1, { all: 50_000, basic: 50_000 })).toEqual({ on: 0, employee: 0, employer: 0 });
    expect(pension(y, s, 'month', 1, { all: 900_000, basic: 900_000 }).on).toBe(366_900);
    // On paid maternity leave the employer carries on contributing on their normal pay.
    expect(pension(y, s, 'month', 1, { all: 84_000, basic: 84_000 }, 200_000)).toEqual({ on: 32_000, employee: 1280, employer: 4440 });
  });
  it('decides who has to be enrolled', () => {
    expect(standing(y, '1990-01-01', '2026-12-25', 83_301, 'month')).toBe('must');
    expect(standing(y, '1990-01-01', '2026-12-25', 83_300, 'month')).toBe('may_opt');
    expect(standing(y, '2005-01-01', '2026-12-25', 200_000, 'month')).toBe('may_opt');
    expect(standing(y, '1958-01-01', '2026-12-25', 200_000, 'month')).toBe('may_opt');
    expect(standing(y, '1990-01-01', '2026-12-25', 52_000, 'month')).toBe('may_join');
    expect(standing(y, '2011-01-01', '2026-12-25', 200_000, 'month')).toBe('none');
    expect(standing(y, '1950-01-01', '2026-12-25', 200_000, 'month')).toBe('none');
  });
  it('agrees with the examples in DWP\'s guide to benefit debts', () => {
    const of = (net: number, f: 'week' | 'month' | 'four_weeks', covers = 1) => [byTable('benefit', net, f, covers), byTable('benefit_higher', net, f, covers)];
    expect(byTable('benefit', 20_090, 'week')).toBe(1004);
    expect(byTable('benefit', 23_530, 'week')).toBe(1647);
    expect(byTable('benefit', 23_563, 'week')).toBe(1649);
    expect(byTable('benefit', 154_799, 'month')).toBe(17_028);
    expect(of(96_000, 'month')).toEqual([6720, 13_440]);
    expect(of(99_775, 'week', 3)).toEqual([10_974, 21_951]);
    expect(of(162_573, 'month')).toEqual([24_386, 48_772]);
    expect(of(217_573, 'month')).toEqual([32_636, 65_272]);
    expect(of(84_583, 'four_weeks')).toEqual([4228, 8460]);
  });
  it('takes council tax by the table for England or Wales', () => {
    expect(byTable('council', 30_000, 'month')).toBe(0);
    expect(byTable('council', 150_000, 'month')).toBe(25_500);
    expect(byTable('council', 250_000, 'month')).toBe(34_340 + 24_000);
    expect(byTable('council_wales', 150_000, 'month')).toBe(18_000);
    expect(byTable('council', 80_000, 'fortnight')).toBe(2 * 6800);
  });
  it('leaves people what the law says they must be left with', () => {
    const o = (x: Partial<Order>): Order => ({ id: 'a', kind: 'child', received: '2026-05-01', amount: 0, protect: 0, left: null, fee: false, ...x }), none = { student: 0, postgrad: 0 };
    const took = (r: ReturnType<typeof orders>) => r.taken.map((t) => [t.id, t.amount, t.fee]);
    // The Child Maintenance Service's own examples.
    expect(took(orders([o({ amount: 25_000 })], 120_000, none, 'month'))).toEqual([['a', 25_000, 0]]);
    expect(orders([o({ amount: 25_000 })], 50_000, none, 'month').taken).toEqual([{ id: 'a', amount: 20_000, fee: 0, asked: 25_000, protect: 0, behind: 5000, guard: 0 }]);
    expect(took(orders([o({ amount: 3200, fee: true })], 48_000, none, 'week', { covers: 3 }))).toEqual([['a', 9600, 100]]);
    // A court sets the amount to be left. A county court debt comes after everything else, whenever it arrived.
    const both = [o({ id: 'debt', kind: 'debt', received: '2026-01-01', amount: 20_000, protect: 80_000 }), o({ id: 'fine', kind: 'court', amount: 15_000, protect: 90_000 })];
    expect(took(orders(both, 110_000, none, 'month'))).toEqual([['fine', 15_000, 0], ['debt', 15_000, 0]]);
    // Student loans give way to what a court protects, the postgraduate one last. A benefit debt gives way to all of them.
    expect(orders([o({ id: 'fine', kind: 'court', amount: 15_000, protect: 90_000 })], 107_550, { student: 2000, postgrad: 1500 }, 'month')).toMatchObject({ taken: [{ id: 'fine', amount: 15_000 }], student: 1000, postgrad: 1500 });
    expect(took(orders([o({ id: 'dea', kind: 'benefit_fixed', amount: 30_000 }), o({ amount: 25_000 })], 100_000, { student: 3000, postgrad: 0 }, 'month'))).toEqual([['a', 25_000, 0], ['dea', 12_000, 0]]);
    expect(orders([o({ amount: 25_000, left: 4000 })], 120_000, none, 'month').taken[0].amount).toBe(4000);
    expect(took(orders([o({ amount: 25_000 })], -500, none, 'month'))).toEqual([['a', 0, 0]]);
  });
  it('carries on what couldn\'t be taken, as the court and the Child Maintenance Service explain it', () => {
    // GOV.UK's examples for a weekly order of £25 that leaves £150: what is taken, the £1, what is left, and what is carried on.
    let o: Order = { id: 'a', kind: 'court', received: '2026-05-01', amount: 2500, protect: 15_000, left: null, fee: true };
    const week = (net: number) => { const [t] = orders([o], net, { student: 0, postgrad: 0 }, 'week').taken; o = { ...o, behind: t.behind, guard: t.guard }; return [t.amount, t.fee, net - t.amount - t.fee, t.behind, t.guard]; };
    expect(week(19_000)).toEqual([2500, 100, 16_400, 0, 0]);
    expect(week(17_000)).toEqual([2000, 100, 14_900, 500, 0]);
    expect(week(19_000)).toEqual([3000, 100, 15_900, 0, 0]);
    expect(week(14_000)).toEqual([0, 0, 14_000, 2500, 1000]);
    expect(week(19_000)).toEqual([3000, 100, 15_900, 2000, 0]);
    // A shortfall in what they had to be left with adds up until it has been made good.
    o = { ...o, behind: 0, guard: 0 };
    expect([14_000, 14_500, 15_500, 20_000].map((n) => week(n).slice(3))).toEqual([[2500, 1000], [5000, 1500], [7500, 1000], [6000, 0]]);
    // A county court debt starts afresh each time, and so does anything taken by percentage.
    expect(orders([{ ...o, kind: 'debt', behind: 0, guard: 0 }], 17_000, { student: 0, postgrad: 0 }, 'week').taken[0]).toMatchObject({ amount: 2000, behind: 0, guard: 0 });
  });
  it('works out orders on two payments in the same month together', () => {
    // DWP's example: £1,625.73 on the 25th and a bonus of £550 on the 30th.
    const o = (kind: Order['kind'], x: Partial<Order> = {}): Order => ({ id: 'a', kind, received: '2026-05-01', amount: 0, protect: 0, left: null, fee: true, ...x }), none = { student: 0, postgrad: 0 };
    const twice = (x: Order, first: number, second: number, day = false) => {
      const [t] = orders([x], first, none, 'month').taken, had = { net: first, student: 0, postgrad: 0, by: { a: { ...t, day: day ? t.amount : 0 } }, day: { net: day ? first : 0, regular: day } }, [u] = orders([{ ...x, behind: t.behind, guard: t.guard, left: x.left && x.left - t.amount }], second, none, 'month', { had, extra: true }).taken;
      return [t.amount, u.amount, u.fee];
    };
    expect(twice(o('benefit'), 162_573, 55_000)).toEqual([24_386, 8250, 100]);
    expect(twice(o('benefit_higher'), 162_573, 55_000)).toEqual([48_772, 16_500, 100]);
    // A set amount is taken once a month, whatever else is paid. More pay lets it catch up.
    expect(twice(o('child', { amount: 25_000 }), 162_573, 55_000)).toEqual([25_000, 0, 0]);
    expect(twice(o('child', { amount: 25_000 }), 50_000, 10_000)).toEqual([20_000, 4000, 100]);
    expect(twice(o('court', { amount: 25_000, protect: 90_000 }), 100_000, 10_000)).toEqual([10_000, 10_000, 100]);
    // Council tax and fines take a fifth of a payment on a day of its own, and look it up with their pay when it comes on the same day.
    expect(twice(o('council', { left: 500_000 }), 162_573, 55_000)).toEqual([27_637, 11_000, 100]);
    expect(twice(o('council', { left: 500_000 }), 162_573, 55_000, true)).toEqual([27_637, 14_489, 100]); // £421.265 for the two, less £276.37
  });
  it('takes nothing for a benefit debt from low pay, and no £1 that brings somebody below the minimum wage', () => {
    const o = (kind: Order['kind'], amount = 0): Order[] => [{ id: 'a', kind, received: '2026-05-01', amount, protect: 0, left: null, fee: true }], none = { student: 0, postgrad: 0 };
    expect(orders(o('benefit_fixed', 5000), 43_000, none, 'month').taken).toEqual([]);
    expect(orders(o('benefit_fixed', 5000), 43_100, none, 'month').taken[0]).toMatchObject({ amount: 5000, fee: 100 });
    expect(orders(o('benefit_fixed', 5000), 10_000, none, 'week').taken).toEqual([]);
    expect(orders(o('benefit_fixed', 5000), 90_000, none, 'month', { spare: 99 }).taken[0]).toMatchObject({ amount: 5000, fee: 0 });
  });
  it('takes a magistrates\' fine by its own table', () => {
    // The Fines Collection Regulations 2006, tables A and B: the last penny of one band and the first of the next.
    expect([5500, 5600, 10_000, 13_500, 16_500, 26_000, 37_000, 40_000].map((n) => byTable('fine', n, 'week'))).toEqual([0, 168, 300, 675, 1155, 3120, 6290, 7790]);
    expect([22_000, 40_000, 54_000, 66_000, 104_000, 148_000, 200_000].map((n) => byTable('fine', n, 'month'))).toEqual([0, 1200, 2700, 4620, 12_480, 25_160, 51_160]);
  });
});

describe('Statutory pay', () => {
  const five = [1, 2, 3, 4, 5];
  it('agrees with HMRC\'s sick pay examples', () => {
    const sick = (awe: number, works: number[], from: string, to: string) => statutory({ kind: 'sick', start: from, awe: awe * 1e6, works }, from, to);
    expect(sick(185, five, '2026-11-02', '2026-11-04').amount).toBe(7395);
    expect(sick(145, [1, 2, 3, 4], '2026-11-02', '2026-11-03').amount).toBe(5800);
    expect(sick(145, five, '2026-11-02', '2026-11-04').amount).toBe(6960);
    // Four days of a six-day week: HMRC's table has £82.17.
    expect(sick(500, [1, 2, 3, 4, 5, 6], '2026-11-02', '2026-11-05').amount).toBe(8217);
    expect(sick(500, five, '2026-11-07', '2026-11-08').days).toBe(0);
  });
  it('gives the same total however the weeks fall across pay days', () => {
    const a = { kind: 'sick' as const, start: '2026-10-28', awe: 500e6, works: [1, 2, 3, 4, 5, 6] }, all = statutory(a, '2026-10-28', '2026-11-14');
    expect(statutory(a, '2026-10-28', '2026-10-31').amount + statutory(a, '2026-11-01', '2026-11-14').amount).toBe(all.amount);
    expect(statutory(a, '2026-10-28', '2026-10-29').amount + statutory(a, '2026-10-30', '2026-11-14').amount).toBe(all.amount);
  });
  it('stops sick pay after 28 weeks, counting an earlier spell it is linked to', () => {
    const a = { kind: 'sick' as const, start: '2026-05-04', awe: 500e6, works: five };
    expect(statutory(a, '2026-05-04', '2027-01-31')).toMatchObject({ days: 140, amount: 28 * 12_325, ended: true });
    expect(statutory({ ...a, had: 138 }, '2026-05-04', '2026-05-08')).toMatchObject({ days: 2, ended: true });
  });
  it('pays maternity at 90% for six weeks and then the standard rate', () => {
    const a = { kind: 'maternity' as const, start: '2026-06-01', awe: 600e6, works: five };
    expect(statutory(a, '2026-06-01', '2026-07-12').amount).toBe(6 * 54_000);
    expect(statutory(a, '2026-07-13', '2026-07-19').amount).toBe(19_432);
    expect(statutory(a, '2026-06-01', '2027-03-31')).toMatchObject({ amount: 6 * 54_000 + 33 * 19_432, days: 273, ended: true });
    // Three days of a week at £194.32 are £83.28 and rise to the next penny.
    expect(statutory(a, '2026-07-13', '2026-07-15').amount).toBe(8328);
    expect(statutory({ ...a, awe: 150e6 }, '2026-07-13', '2026-07-19').amount).toBe(13_500);
    expect(statutory({ ...a, kind: 'paternity' }, '2026-06-01', '2026-07-31')).toMatchObject({ amount: 2 * 19_432, days: 14, ended: true });
  });
  describe('family pay is for whole weeks', () => {
    const on = (d: Day): boolean => five.includes(new Date(d).getUTCDay()), spell = (o: Partial<Spell>): Spell => ({ id: 'a', kind: 'maternity', start: '2026-06-01', end: null, linkedTo: null, void: false, ...o });
    const paid = (a: Spell, all: Spell[] = [a], had = 0): [number, Day[]] => { const w = payWeeks(a, all, on); return [statutory({ kind: a.kind, start: w.from, awe: 600e6, works: five, had, counts: w.counts }, w.from, w.to ?? '2027-12-31').amount, w.lost]; };
    it('so two working weeks are two weeks of pay, and a week they work in is none', () => {
      expect(paid(spell({ kind: 'paternity', start: '2026-10-05', end: '2026-10-16' }))).toEqual([2 * 19_432, []]);
      expect(paid(spell({ kind: 'paternity', start: '2026-10-05', end: '2026-10-14' }))).toEqual([19_432, ['2026-10-12']]);
      expect(paid(spell({ end: '2026-09-23' }))).toEqual([6 * 54_000 + 10 * 19_432, ['2026-09-21']]);
      expect(paid(spell({ end: '2026-09-25' }))).toEqual([6 * 54_000 + 11 * 19_432, []]);
    });
    it('and maternity pay ends 39 weeks after it began, though they came back for part of it', () => {
      // Four weeks off, three back at work, then off again. The higher rate is for the first six weeks that are paid.
      const first = spell({ end: '2026-06-28' }), again = spell({ id: 'b', start: '2026-07-20', linkedTo: 'a' });
      expect(paid(first, [first, again])).toEqual([4 * 54_000, []]);
      expect(paid(again, [first, again], 28)).toEqual([2 * 54_000 + 30 * 19_432, []]);
      expect(payWeeks(again, [first, again], on).until).toBe('2027-02-28');
      // Off again on a Wednesday, so that week isn't paid.
      const late = { ...again, start: '2026-07-22' };
      expect(paid(late, [first, late], 28)).toEqual([2 * 54_000 + 29 * 19_432, ['2026-07-20']]);
    });
    it('and a week that two records share is paid once', () => {
      const first = spell({ end: '2026-06-24' }), rest = spell({ id: 'b', start: '2026-06-25', end: '2026-07-05', linkedTo: 'a' });
      expect([paid(first, [first, rest]), paid(rest, [first, rest], 28)]).toEqual([[4 * 54_000, []], [54_000, []]]);
    });
  });
  it('knows when sick pay runs out, and when form SSP1 is due', () => {
    // Twenty-eight weeks from Monday 4 May end on Friday 13 November. The twenty-third week begins on 5 October.
    expect(sickEnds('2026-05-04', five, 0)).toEqual({ from: '2026-11-14', by: '2026-10-03' });
    expect(sickEnds('2026-05-04', five, 138)).toEqual({ from: '2026-05-06', by: '2026-05-04' });
  });
  it('averages pay over the eight weeks the rules look back at', () => {
    const month = (m: string, niable: number) => ({ pays: `${m}-28`, start: `${m}-01`, end: `${m}-28`, niable });
    const m = average([month('2026-07', 100_000), month('2026-08', 200_000), month('2026-09', 210_000), month('2026-10', 220_000)], 'month', '2026-11-10')!;
    expect(m).toMatchObject({ total: 430_000, from: '2026-08-29', to: '2026-10-28', whole: true });
    expect(m.awe).toBe(Math.floor((4300 * 12 * 1e6) / 104));
    const weeks = Array.from({ length: 12 }, (_, i) => { const d = new Date(Date.UTC(2026, 7, 7 + i * 7)).toISOString().slice(0, 10); return { pays: d, start: d, end: d, niable: 10_000 + i }; });
    expect(average(weeks, 'week', '2026-10-23')).toMatchObject({ over: '8 weeks', total: 8 * 10_000 + 4 + 5 + 6 + 7 + 8 + 9 + 10 + 11 });
    // Somebody new: 17 days' pay, divided by 17 and multiplied by 7.
    expect(average([{ pays: '2026-10-30', start: '2026-10-14', end: '2026-10-30', niable: 170_000 }], 'month', '2026-11-02')).toMatchObject({ awe: 700e6, whole: false });
    expect(average([], 'month', '2026-11-02')).toBeNull();
  });
  it('averages by days, or by whole months, when pay days have changed', () => {
    // Paid on Fridays until 14 August, then on Wednesdays. From 7 August to 7 October is 61 days, which isn't a whole number of weeks.
    const on = (d: string, niable: number) => ({ pays: d, start: d, end: d, niable }), days = ['2026-07-31', '2026-08-07', '2026-08-14', '2026-08-19', '2026-08-26', '2026-09-02', '2026-09-09', '2026-09-16', '2026-09-23', '2026-09-30', '2026-10-07'];
    expect(average(days.map((d) => on(d, 61_000)), 'week', '2026-10-10')).toMatchObject({ from: '2026-08-08', to: '2026-10-07', total: 9 * 61_000, over: '61 days, times 7', awe: 630e6, whole: true });
    // Paid a fortnight late once. The eight weeks up to 9 October have three pay days in them, not four, and are still eight weeks.
    expect(average(['2026-07-31', '2026-08-14', '2026-08-28', '2026-09-25', '2026-10-09'].map((d) => on(d, 100_000)), 'fortnight', '2026-10-10')).toMatchObject({ from: '2026-08-15', total: 300_000, over: '8 weeks', awe: 375e6 });
    // Moved from the 28th to the 15th. From 28 March to 15 June is nearer to three months than to two, and the law counts it so.
    expect(average(['2026-03-28', '2026-04-28', '2026-06-15'].map((d) => on(d, 260_000)), 'month', '2026-06-20')).toMatchObject({ from: '2026-03-29', over: '3 months, times 12, over 52', awe: 400e6 });
    // The last day of the month is a whole month after the last day of the one before, whatever their lengths.
    for (const [a, b] of [['2026-06-30', '2026-08-31'], ['2026-12-31', '2027-02-28'], ['2027-02-28', '2027-04-30']]) expect(average([on(a, 1), on(b, 260_000)], 'month', b)).toMatchObject({ over: '2 months, times 12, over 52' });
  });
  it('finds the week that decides who qualifies', () => {
    // Due on Wednesday 25 November 2026. The fifteenth week before that week ends on 15 August.
    expect(testDay('maternity', '2026-11-25')).toBe('2026-08-15');
    expect(testDay('adoption', '2026-11-25')).toBe('2026-11-28');
    expect(testDay('bereavement', '2026-11-25')).toBe('2026-11-21');
    expect(longEnough('2026-02-21', '2026-08-15')).toBe(true);
    expect(longEnough('2026-02-22', '2026-08-15')).toBe(false);
  });
});

describe('A whole payslip', () => {
  const line = (kind: Line['kind'], amount: number): Line => ({ kind, name: kind, amount }), start = { taxable: 0, tax: 0, ni: [], leaving: 0 };
  const base: SlipIn = { y, pays: '2026-04-30', frequency: 'month', covers: 1, code: '1257L', week1: false, letter: 'A', plan: null, postgrad: false, scheme: null, lines: [line('salary', 300_000)], orders: [], before: start };
  it('adds up', () => {
    const s = work({ ...base, plan: '2', scheme: { relief: 'relief', on: 'band', employer: 300, employee: 500 }, lines: [line('salary', 300_000), line('expenses', 4500), line('deduct', -2000)] });
    // Tax 20% of £1,951 (3,000 less 1,048.26). National Insurance 8% of 1,952. Loan 9% of 551.25. Pension 4% of 2,480.
    expect(s).toMatchObject({ gross: 304_500, taxable: 300_000, niable: 300_000, student: 4900, deducted: 2000 });
    expect([s.tax.tax, s.ni.employee, s.ni.employer, s.pension!.employee, s.pension!.employer]).toEqual([39_020, 15_616, 38_745, 9920, 7440]);
    expect(s.net).toBe(304_500 - 39_020 - 15_616 - 4900 - 9920 - 2000);
  });
  it('takes a pension before tax when the scheme works that way', () => {
    const s = work({ ...base, scheme: { relief: 'net', on: 'all', employer: 500, employee: 500 } });
    expect(s).toMatchObject({ taxable: 285_000, niable: 300_000, gross: 300_000 });
    expect(s.net).toBe(300_000 - s.tax.tax - s.ni.employee - 15_000);
  });
  it('lowers pay, tax and National Insurance when salary is given up', () => {
    const s = work({ ...base, scheme: { relief: 'sacrifice', on: 'all', employer: 500, employee: 500 } });
    expect(s).toMatchObject({ gross: 285_000, taxable: 285_000, niable: 285_000, pension: { employee: 0, employer: 30_000 } });
    expect(s.net).toBe(285_000 - s.tax.tax - s.ni.employee);
  });
  it('taxes a benefit without paying it, and compensation only above £30,000', () => {
    const s = work({ ...base, lines: [line('salary', 300_000), line('benefit', 20_000)] });
    expect(s).toMatchObject({ gross: 300_000, taxable: 320_000, niable: 300_000 });
    const left = work({ ...base, before: { ...start, leaving: 2_500_000 }, lines: [line('leaving', 1_000_000)] });
    expect(left).toMatchObject({ gross: 1_000_000, taxable: 500_000, niable: 0, class1a: 75_000 });
  });
  it('works out a director over the year, so nothing is due until pay passes the yearly threshold', () => {
    const director = { weeks: 52, way: 'yearly' as const, last: false };
    let ni: SlipIn['before']['ni'] = [], employee = 0, employer = 0;
    for (const m of ['04', '05', '06', '07', '08', '09', '10', '11', '12']) {
      const s = work({ ...base, pays: `2026-${m}-28`, director, lines: [line('salary', 500_000)], before: { ...start, ni } });
      if (m === '05') expect([s.ni.employee, s.ni.employer]).toEqual([0, 75_000]);
      employee += s.ni.employee; employer += s.ni.employer;
      const was = ni[0]; ni = [{ letter: 'A', earned: (was?.earned ?? 0) + 500_000, employee, employer, atLel: (was?.atLel ?? 0) + s.ni.atLel, toPt: (was?.toPt ?? 0) + s.ni.toPt, toUel: (was?.toUel ?? 0) + s.ni.toUel }];
    }
    expect(nicOn(y, 'A', 4_500_000, yearly(y))).toMatchObject({ employee, employer, atLel: ni[0].atLel, toPt: ni[0].toPt, toUel: ni[0].toUel });
  });
  it('settles up at the end of the year when a director is paid like everybody else', () => {
    const ni = [{ letter: 'A' as const, earned: 5_500_000, employee: 11 * 26_750, employer: 11 * 68_745, atLel: 11 * 55_900, toPt: 11 * 48_900, toUel: 11 * 314_100 }];
    const s = work({ ...base, pays: '2027-03-31', director: { weeks: 52, way: 'usual', last: true }, lines: [line('salary', 500_000)], before: { ...start, ni } });
    expect(ni[0].employee + s.ni.employee).toBe(nicOn(y, 'A', 6_000_000, yearly(y)).employee);
  });
  it('uses a week\'s limits for a one-off payment after somebody has left', () => {
    // Student loans follow the same week: 9% of the £34.91 above £565.09 is £3.14, taken as £3.
    const s = work({ ...base, code: '0T', week1: true, span: 7, plan: '2', postgrad: true, lines: [line('holiday', 60_000)] });
    expect([s.ni.employee, s.student, s.postgrad, s.tax.tax]).toEqual([2864, 300, 1_100, 12_000]);
  });
});
