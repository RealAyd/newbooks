import { describe, expect, test } from 'vitest';
import { coverOf, usedBy } from '@/server/domain/cover';
import { addDays, addMonths, endOfMonth, type Day } from '@/lib/dates';

const ON = '2026-11-12';
const says = (text: string, on: Day = ON) => { const c = coverOf(text, on); return c && `${c.from} to ${c.to}`; };

describe('what a line says it covers', () => {
  test.each([
    // Both ends given, in the ways suppliers write them.
    ['Business insurance, 1 December 2026 to 30 November 2027', '2026-12-01 to 2027-11-30'], ['Support contract 01/12/2026 - 30/11/2027', '2026-12-01 to 2027-11-30'], ['Support contract 01/12/26-30/11/27', '2026-12-01 to 2027-11-30'],
    ['Hosting 2026-12-01 to 2027-11-30', '2026-12-01 to 2027-11-30'], ['Hosting 1.12.2026 – 30.11.2027', '2026-12-01 to 2027-11-30'], ['CAD licences, 1st Dec 2026 until 30th Nov 2027', '2026-12-01 to 2027-11-30'],
    ['Licence December 2026 to November 2027', '2026-12-01 to 2027-11-30'], ['Rent, Dec 26 - Feb 27', '2026-12-01 to 2027-02-28'], ['Rent Dec-Feb 2027', '2026-12-01 to 2027-02-28'], ['Rent, 1 December to 28 February', '2026-12-01 to 2027-02-28'],
    ['Skip hire, 1 to 31 December 2026', '2026-12-01 to 2026-12-31'], ['Conference, 14-16 January 2027', '2027-01-14 to 2027-01-16'], ['Licence December 1, 2026 to November 30, 2027', '2026-12-01 to 2027-11-30'],
    // One end and a length.
    ['Business insurance premium, quarter from October 2026', '2026-10-01 to 2026-12-31'], ['12 months from 15 March 2027', '2027-03-15 to 2028-03-14'], ['Membership, year to 31 March 2027', '2026-04-01 to 2027-03-31'], ['Rates for the quarter ending 31 December 2026', '2026-10-01 to 2026-12-31'],
    ['Three years\' warranty from 1 January 2027', '2027-01-01 to 2029-12-31'], ['Six months from 1 December', '2026-12-01 to 2027-05-31'], ['Vehicle cover until 30 April 2027', '2026-11-12 to 2027-04-30'], ['Certificate, expires 01/06/2027', '2026-11-12 to 2027-06-01'],
    // One date, and words for something that lasts.
    ['Annual licence, December 2026', '2026-12-01 to 2027-11-30'], ['Domain renewal 3 December 2026, 2 years', '2026-12-03 to 2028-12-02'],
    // A length and no date starts with the bill.
    ['Annual software licence', '2026-11-12 to 2027-11-11'], ['12 month support plan', '2026-11-12 to 2027-11-11'], ['Trade body membership 2026/27', '2026-04-01 to 2027-03-31'], ['Business rates 2026-27', '2026-04-01 to 2027-03-31'], ['Annual service contract, lift', '2026-11-12 to 2027-11-11'], ['Quarterly rent', '2026-11-12 to 2027-02-11'],
    // A month, or a day still to come.
    ['Rent for December 2026', '2026-12-01 to 2026-12-31'], ['Rent, December', '2026-12-01 to 2026-12-31'], ['Electricity, November 2026', '2026-11-01 to 2026-11-30'], ['First aid course, 14 January 2027', '2027-01-14 to 2027-01-14'],
  ])('%s', (text, want) => { expect(says(text)).toBe(want); });
  test.each([
    'Paper, toner and kitchen supplies', '27 inch monitor', 'Lift maintenance, quarterly visit', 'Annual boiler service', 'Agency staff, two site carpenters, 4 weeks', 'Annual accounts', 'Electricity, quarterly, meter 20261', 'Payment due 14 January 2027', 'Items that may be needed', 'Invoice dated 3 December 2026',
    'Order 4471 of 30 October 2026', 'Bolts, M10 x 30', 'Design work, 12 hours', 'Insurance from 1 December 2026', 'Cover 1 December 2026 to 30 November 2016', 'Archive 1 January 1998 to 31 December 1999',
    'Annual leave cover, night shift', 'Audit 2026/27', 'Conference on 29 February', 'Rent from 1 February 2027 to 29 February 2027',
  ])('nothing, when it doesn\'t say: %s', (text) => { expect(says(text)).toBeNull(); });
  test('a school\'s year starts in September', () => { expect(coverOf('Data licence 2026/27', ON, 9)).toEqual({ from: '2026-09-01', to: '2027-08-31' }); });
  test('long gaps and long text are no trouble', () => {
    const at = Date.now(); expect(says(`Licence from${' '.repeat(200_000)}1 December 2026`)).toBeNull(); expect(says(`Licence, year from${' '.repeat(200_000)}1 December 2026`)).toBe('2026-12-01 to 2027-11-30');
    coverOf('from the '.repeat(50_000), ON); coverOf('12 months 1 '.repeat(50_000), ON); expect(Date.now() - at).toBeLessThan(1_000);
  });
  test('a year that is left out is the nearest one to the bill', () => {
    expect(says('Rent for January', '2026-12-20')).toBe('2027-01-01 to 2027-01-31'); expect(says('Rent for December', '2027-01-04')).toBe('2026-12-01 to 2026-12-31');
    expect(says('1 November to 31 January', '2027-01-20')).toBe('2026-11-01 to 2027-01-31');
  });
});

describe('sharing an amount over the days it covers', () => {
  const months = (amount: number, from: Day, to: Day) => { const out: number[] = []; let done = 0; for (let m = endOfMonth(from); ; m = endOfMonth(addDays(m, 1))) { const u = usedBy(amount, from, to, m); out.push(u - done); done = u; if (m >= to) return out; } };
  test('whole months are equal, whatever their length', () => {
    expect(months(1_200_00, '2026-12-01', '2027-11-30')).toEqual(Array(12).fill(100_00));
    expect(months(2_460_00, '2026-10-01', '2026-12-31')).toEqual([820_00, 820_00, 820_00]);
  });
  test('part of a month counts by its days', () => {
    // 17 of 31 days, eleven whole months, and the other 14 of 31.
    const m = months(1_200_00, '2026-03-15', '2027-03-14');
    expect(m).toHaveLength(13); expect(m[0]).toBe(54_84); expect(m.slice(1, 12).every((x) => x === 100_00)).toBe(true); expect(m[12]).toBe(45_16);
  });
  test('nothing before it starts, all of it when it ends, and every penny in between', () => {
    for (const amount of [1, 7, 99, 1_000_01, 98_765_43, 123_456_789_01]) for (const [from, to] of [['2026-10-01', '2026-12-31'], ['2027-01-31', '2027-02-01'], ['2027-12-15', '2028-03-01'], ['2026-02-28', '2036-02-27'], ['2026-11-12', '2026-11-12']]) {
      expect(usedBy(amount, from, to, addDays(from, -1))).toBe(0); expect(usedBy(amount, from, to, to)).toBe(amount); expect(usedBy(amount, from, to, addMonths(to, 5))).toBe(amount);
      const m = months(amount, from, to); expect(m.reduce((a, b) => a + b, 0)).toBe(amount); expect(m.every((x) => x >= 0)).toBe(true);
    }
  });
});
