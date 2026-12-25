import { describe, expect, it } from 'vitest';
import { CHART } from '@/server/domain/ledger';
import { counts, firstEnd, type Size, sizeOf, spanOf, totals, whole, within, yearOf } from '@/server/filing/figures';
import { headingOf, HEADINGS, type Held, isHeading, place, toPounds } from '@/server/filing/headings';
import { sum } from '@/lib/money';
import { bakery, balanced, builders, held } from './accounts/samples';

const at = (tb: Record<string, number>, soon = 0) => Object.fromEntries(place(held(tb), soon).map((l) => [l.key, l.amount]));

describe('where accounts go', () => {
  it('gives every account in the standard chart a heading of its own kind', () => {
    for (const [code, name, type, , , , heading] of CHART) {
      const [a] = held({ [code]: 1 });
      expect(HEADINGS[headingOf(a)].of, `${code} ${name}`).toBe(type);
      if (heading) { expect(isHeading(heading), code).toBe(true); expect(headingOf(a), code).toBe(heading); }
    }
  });
  it('follows what somebody chose, unless it is for another kind of account', () => {
    const [a] = held({ 7000: 1 });
    expect(headingOf(a)).toBe('overheads'); expect(headingOf({ ...a, heading: 'direct' })).toBe('direct'); expect(headingOf({ ...a, heading: 'turnover' })).toBe('overheads'); expect(headingOf({ ...a, heading: 'nonsense' })).toBe('overheads');
  });
  it('counts VAT as one amount, owed or due back', () => {
    expect(at({ 2200: -500_00, 2201: 320_00, 2202: -10_00 })).toEqual({ tax_due: -190_00 });
    expect(at({ 2200: -100_00, 2201: 320_00, 2210: -50_00 })).toEqual({ other_debtors: 220_00, tax_due: -50_00 });
  });
  it('moves a balance that is on the other side from usual', () => {
    expect(at({ 1200: 900_00, 1210: -250_00 })).toEqual({ cash: 900_00, loans: -250_00 });
    expect(at({ 1100: -40_00, 2100: 70_00, 2240: 15_00 })).toEqual({ other_creditors: -40_00, other_debtors: 85_00 });
  });
  it('puts a loss on selling equipment with depreciation, and a gain with other income', () => {
    expect(at({ 4920: 60_00, 8000: 100_00 })).toEqual({ depreciation: 160_00 }); expect(at({ 4920: -60_00, 4900: -5_00 })).toEqual({ other_income: -65_00 });
  });
  it('takes the part of a loan that is due within a year out of the rest, and never more than there is', () => {
    expect(at({ 2300: -30_000_00 }, 10_000_00)).toEqual({ loans_later: -20_000_00, loans: -10_000_00 }); expect(at({ 2300: -4_000_00 }, 10_000_00)).toEqual({ loans: -4_000_00 });
  });
  it('keeps what equipment cost apart from how much of it is used up', () => {
    const [cost, used] = place(held({ '0040': 5_000_00, '0041': -1_200_00 }));
    expect(cost).toMatchObject({ heading: 'tangible', amount: 5_000_00, asset: { code: '0040', name: 'Plant and machinery', part: 'cost' } }); expect(used).toMatchObject({ heading: 'tangible', amount: -1_200_00, asset: { code: '0040', part: 'used' } });
  });
});

describe('whole pounds', () => {
  const pounds = (xs: Record<string, number>, total: number, fixed = {}) => toPounds(Object.entries(xs).map(([key, amount]) => ({ key, amount })), total, fixed);
  it('go to the nearest pound where they can, and always add up', () => {
    expect(pounds({ a: 10_40, b: 20_40, c: 30_40, d: -61_20 }, 0)).toEqual({ a: 10, b: 20, c: 31, d: -61 });
    expect(pounds({ a: 100_50, b: -100_50 }, 0)).toEqual({ a: 101, b: -101 });
  });
  it('leave whole amounts alone', () => { expect(pounds({ a: 100_00, b: 50_60, c: -150_60 }, 0)).toEqual({ a: 100, b: 51, c: -151 }); });
  it('keep what has been signed already', () => { expect(pounds({ a: 10_40, b: 20_40, c: -30_80 }, 0, { c: -30 })).toEqual({ a: 10, b: 20, c: -30 }); });
  it('let the biggest amount take up a few pounds of old rounding, but no more than that', () => {
    expect(pounds({ a: 9_000_00, b: -9_000_00 }, 0, { b: -8_997 })).toEqual({ a: 8_997, b: -8_997 }); expect(pounds({ a: 9_000_00, b: -9_000_00 }, 0, { b: -8_990 })).toEqual({ a: 9_000, b: -9_000 });
  });
  it('are always within a pound, whatever the amounts', () => {
    let seed = 7; const next = () => (seed = (seed * 48271) % 2147483647);
    for (let i = 0; i < 300; i++) {
      const xs = Array.from({ length: 2 + (next() % 14) }, (_, k) => ({ key: `k${k}`, amount: (next() % 5_000_00) - 2_500_00 }));
      xs.push({ key: 'z', amount: -sum(xs, (x) => x.amount) });
      const out = toPounds(xs, 0);
      expect(sum(Object.values(out), (v) => v)).toBe(0);
      for (const x of xs) expect(Math.abs(out[x.key] * 100 - x.amount)).toBeLessThan(100);
    }
  });
});

describe('a year\'s figures', () => {
  it('carry on from the year before', () => {
    const { now, before } = builders();
    expect(now.opening).toBe(before!.amounts.retained); expect(now.dividends).toBe(20_000); expect(now.amounts.dividends).toBeUndefined();
    for (const a of now.assets) { const was = before!.assets.find((b) => b.code === a.code)!; expect([a.cost.start, a.used.start]).toEqual([was.cost.end, was.used.end]); expect(a.cost.start + a.cost.added - a.cost.gone).toBe(a.cost.end); expect(a.used.start + a.used.added - a.used.gone).toBe(a.used.end); }
    expect(sum(now.assets, (a) => a.cost.end - a.used.end)).toBe(now.amounts.tangible);
  });
  it('have the same profit before tax whether or not the tax has been posted', () => {
    const tb = balanced({ 1100: 2_010_49, 2100: -310_51, 3000: -100_00, 4000: -9_010_27, 5000: 1_020_74, 6000: 2_200_33, 7600: 311_60, 8000: 30_33 }), without = yearOf({ from: '2026-04-01', to: '2027-03-31', held: held(tb), gone: {}, opening: null, classes: {} }).figures;
    for (const tax of [1, 49, 50, 1_035_13, 1_035_77]) {
      const { figures } = yearOf({ from: '2026-04-01', to: '2027-03-31', held: held({ ...tb, 2240: -tax, 9000: tax }), gone: {}, opening: null, classes: {} }), t = totals(figures.amounts);
      expect(t.before).toBe(totals(without.amounts).before); expect(t.before).toBe(Math.round(5_447_27 / 100)); expect(t.tax).toBe(Math.round(tax / 100)); expect(t.net).toBe(t.equity);
    }
  });
  it('show what was sold in the year, even when nothing of its kind is left', () => {
    const { figures } = yearOf({ from: '2026-04-01', to: '2027-03-31', held: held(balanced({ '0020': 0, '0021': 0, 3000: -100_00 })), gone: {}, opening: null, classes: { '0020': { cost: 4_000, used: 3_100 } } });
    expect(figures.assets).toEqual([{ code: '0020', name: 'Computer equipment', kind: 'tangible', cost: { start: 4_000, added: 0, gone: 4_000, end: 0 }, used: { start: 3_100, added: 0, gone: 3_100, end: 0 } }]);
  });
  it('don\'t show a pound spent on something that didn\'t move', () => {
    const { figures } = yearOf({ from: '2026-04-01', to: '2027-03-31', held: held(balanced({ '0040': 10_000_50, '0041': -2_000_49, 3000: -100_00 })), gone: {}, opening: null, classes: { '0040': { cost: 10_000, used: 1_500 } } });
    expect(figures.assets[0].cost).toEqual({ start: 10_000, added: 0, gone: 0, end: 10_000 });
  });
  it('are refused when the balances don\'t add up', () => { expect(() => yearOf({ from: '2026-04-01', to: '2027-03-31', held: held({ 1200: 100 }), gone: {}, opening: null, classes: {} })).toThrow('don\'t add up'); });
  it('need no account to have a code of four digits in order', () => {
    const own: Held = { id: 'x', code: '0055', name: 'Vans: cost', type: 'asset', fs_line: 'fixed_assets', control: null, ct_treatment: 'capital', heading: null, amount: 100_00 };
    expect(place([own])[0].asset).toEqual({ code: '0055', name: 'Vans', part: 'cost' });
  });
});

describe('the period', () => {
  it('runs for more than six months and no more than eighteen the first time', () => {
    expect(firstEnd('2025-12-04', '2026-03-31')).toBe('2027-03-31'); expect(firstEnd('2025-06-10', '2026-03-31')).toBe('2026-03-31'); expect(firstEnd('2025-09-30', '2026-03-31')).toBe('2026-03-31'); expect(firstEnd('2025-10-01', '2026-03-31')).toBe('2027-03-31');
    // Any year end will do to start from, however far away it is.
    expect(firstEnd('2025-12-04', '2030-03-31')).toBe('2027-03-31'); expect(firstEnd('2025-12-04', '2020-03-31')).toBe('2027-03-31'); expect(firstEnd('2027-08-15', '2026-02-28')).toBe('2028-02-29');
  });
  it('is called a year only when it is one', () => {
    expect(whole('2026-04-01', '2027-03-31')).toBe(true); expect(whole('2027-03-01', '2028-02-29')).toBe(true); expect(spanOf('2026-04-01', '2027-03-31')).toBe('year'); expect(spanOf('2026-04-02', '2027-03-31')).toBe('period'); expect(spanOf('2026-04-01', '2027-04-07')).toBe('period');
  });
});

describe('size', () => {
  const size = (turnover: number, assets: number, people: number, from = '2026-04-01', to = '2027-03-31'): Size => ({ from, to, turnover, assets, people }), last = (t: number, a: number, p: number) => size(t, a, p, '2025-04-01', '2026-03-31');
  it('needs two of the three limits, and being on a limit counts', () => {
    expect(within('micro', size(1_000_000, 500_000, 10))).toBe(true); expect(within('micro', size(1_000_001, 500_000, 10))).toBe(true); expect(within('micro', size(1_000_001, 500_001, 10))).toBe(false);
    expect(within('small', size(15_000_000, 7_500_000, 50))).toBe(true); expect(within('small', size(15_000_001, 7_500_000, 51))).toBe(false);
  });
  it('shares the limit for turnover out by days when the period isn\'t a year', () => {
    expect(within('micro', size(499_000, 600_000, 5, '2026-10-01', '2027-03-31'))).toBe(false); expect(within('micro', size(498_000, 600_000, 5, '2026-10-01', '2027-03-31'))).toBe(true);
  });
  it('used lower limits for years that started before 6 April 2025', () => { expect(within('micro', last(700_000, 400_000, 5))).toBe(false); expect(within('micro', { ...last(700_000, 400_000, 5), from: '2025-04-06' })).toBe(true); });
  it('only changes after two years running', () => {
    const big = size(2_000_000, 900_000, 20), little = size(200_000, 90_000, 2);
    expect(counts('micro', little, null, null)).toBe(true); expect(counts('micro', big, null, null)).toBe(false);
    expect(counts('micro', big, last(200_000, 90_000, 2), true)).toBe(true); expect(counts('micro', big, last(2_000_000, 900_000, 20), true)).toBe(false);
    expect(counts('micro', little, last(2_000_000, 900_000, 20), false)).toBe(false); expect(counts('micro', little, last(200_000, 90_000, 2), false)).toBe(true);
  });
  it('judges last year by the new limits too, the first time they apply', () => { expect(counts('micro', size(700_000, 400_000, 5), last(700_000, 400_000, 5), false)).toBe(true); });
  it('counts everything the company owns, before what it owes', () => { const { now } = bakery(); expect(sizeOf(now, 4)).toEqual({ from: now.from, to: now.to, turnover: 318_261, assets: totals(now.amounts).fixed + totals(now.amounts).current, people: 4 }); });
});
