import { describe, expect, it } from 'vitest';
import { allowances, type Bought, compute, inTime, isKind, KINDS, kindsFor, type Lent, loanTax, payBy, PLANT, rule, type Sold, type TaxIn, taxOn, taxPeriods, typedKinds, usual } from '@/server/filing/computation';
import { AIA_LIMIT, aiaLimit, partOfYear, wdaRate } from '@/server/filing/rates';
import { CHART } from '@/server/domain/ledger';
import { headingOf } from '@/server/filing/headings';
import { addDays, addMonths, type Day, daysBetween } from '@/lib/dates';
import { sum } from '@/lib/money';

// Examples marked with a page of HMRC's manuals are HMRC's own. The rest were worked out by hand.

const owed = (ys: ReturnType<typeof taxOn>) => sum(ys, (y) => y.tax) - sum(ys, (y) => y.relief);
const NONE = { main: 0, special: 0 };

describe('the tax on a profit', () => {
  it('takes marginal relief off the main rate, and counts exempt dividends towards the limits (CTM03925)', () => {
    const years = taxOn(90_000, 8_000, '2025-10-01', '2026-09-30');
    expect(years.map((y) => [y.year, y.days, y.band])).toEqual([[2025, 182, 'between'], [2026, 183, 'between']]);
    expect(sum(years, (y) => y.tax)).toBe(22_500_00); expect(Math.round(sum(years, (y) => y.relief) / 100)).toBe(2094);
    expect(Math.round(owed(years) / 100)).toBe(20_406);
  });
  it('has a rate of its own for small profits, and none of the relief above the upper limit', () => {
    const at = (profit: number) => owed(taxOn(profit, 0, '2026-04-01', '2027-03-31'));
    expect(at(0)).toBe(0); expect(at(1)).toBe(19); expect(at(50_000)).toBe(9_500_00);
    // One pound more: 25% of £50,001 less 3/200 of £199,999.
    expect(at(50_001)).toBe(12_500_25 - 2_999_99); expect(at(250_000)).toBe(62_500_00); expect(at(250_001)).toBe(62_500_25);
    // In between, every extra pound costs 26.5p.
    expect(at(150_000) - at(140_000)).toBe(2_650_00);
  });
  it('makes the limits smaller for a short period (CTM03930, counted in days as the law asks)', () => {
    const [y, more] = taxOn(55_000, 0, '2024-01-01', '2024-09-30');
    expect([y.year, y.days, more.year, more.days]).toEqual([2023, 91, 2024, 183]);
    // HMRC's example counts nine months, which gives £1,987.50. 274 days gives 3/200 of £250,000 x 274/365 less £55,000.
    expect(y.relief + more.relief).toBe(Math.round((3 / 200) * ((250_000 * 274) / 365 - 55_000) * 100));
    expect(y.lower + more.lower).toBe(Math.round((50_000 * 274) / 365));
  });
  it('shares the limits between companies under the same control (CTM03935)', () => {
    const [y] = taxOn(20_000, 0, '2023-04-01', '2024-03-31', { associated: 3 });
    expect([y.lower, y.upper, y.band]).toEqual([12_500, 62_500, 'between']);
  });
  it('always charges a company that only holds investments the main rate (CTM03951)', () => {
    expect(owed(taxOn(10_000, 0, '2026-04-01', '2027-03-31', { holding: true }))).toBe(2_500_00);
  });
  it('shares the profit between HMRC\'s years by days, and rounds a half up', () => {
    const [a, b] = taxOn(100_001, 0, '2026-01-01', '2026-12-31');
    expect([a.days, b.days]).toEqual([90, 275]); expect(a.profit).toBe(Math.round((100_001 * 90) / 365)); expect(a.profit + b.profit).toBe(100_001);
  });
  it('agrees with the way HMRC checks marginal relief, for any profit and any period', () => {
    // Written again from HMRC's description of its own check, in ordinary decimals and with none of the code above.
    const theirs = (profit: number, exempt: number, from: Day, to: Day, others: number) => {
      const days = daysBetween(from, to) + 1, first = Math.min(days, daysBetween(from, `${+from.slice(0, 4) + (from.slice(5) < '04-01' ? 0 : 1)}-03-31`) + 1);
      return sum([first, days - first].filter(Boolean), (d) => {
        const p = ((profit + exempt) * d) / days, i = (profit * d) / days, lower = (50_000 * d) / (days === 366 ? 366 : 365) / (1 + others), upper = lower * 5;
        return p > lower && p < upper + 0.01 ? (upper - p) * (i / p) * (3 / 200) : 0;
      });
    };
    let seed = 7; const next = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
    let some = 0;
    for (let i = 0; i < 5000; i++) {
      const from = addDays('2023-04-01', next(1300)), to = next(3) ? addDays(addMonths(from, 12), -1) : addDays(from, next(364)), profit = 1 + next(300_000), exempt = next(4) ? 0 : next(60_000), others = next(3) ? 0 : next(5);
      const mine = sum(taxOn(profit, exempt, from, to, { associated: others }), (y) => y.relief) / 100, check = theirs(profit, exempt, from, to, others);
      if (check) some++;
      expect(Math.abs(mine - check), `${from} to ${to}, ${profit} and ${exempt} exempt, ${others} others`).toBeLessThan(0.0101);
    }
    expect(some).toBeGreaterThan(1500);
  });
});

describe('how long a period is', () => {
  it('counts whole months where there are only whole months, and days otherwise', () => {
    expect(partOfYear('2026-04-01', '2027-03-31')).toEqual([12, 12]); expect(partOfYear('2026-07-15', '2027-07-14')).toEqual([12, 12]);
    expect(partOfYear('2026-01-01', '2026-06-30')).toEqual([6, 12]); expect(partOfYear('2026-12-04', '2027-03-31')).toEqual([118, 365]);
  });
  it('makes the annual investment allowance smaller for a short period (CA23085)', () => {
    expect(aiaLimit('2023-01-01', '2023-06-30')).toBe(500_000); expect(aiaLimit('2026-04-01', '2027-03-31')).toBe(AIA_LIMIT / 100);
    expect(aiaLimit('2026-12-04', '2027-03-31')).toBe(Math.ceil((1_000_000 * 118) / 365));
  });
  it('mixes the writing-down rates of a period that spans a change', () => {
    expect(wdaRate('2025-04-01', '2026-03-31')).toBe(1800); expect(wdaRate('2026-04-01', '2027-03-31')).toBe(1400);
    // HMRC's own example for the calendar year 2026.
    expect(wdaRate('2026-01-01', '2026-12-31')).toBe(1499);
    // Announced for April 2027. 90 days at 14% and 275 at 12%.
    expect(wdaRate('2027-01-01', '2027-12-31')).toBe(1250); expect(wdaRate('2027-04-01', '2028-03-31')).toBe(1200);
  });
  it('splits accounts of more than a year into two returns', () => {
    expect(taxPeriods('2026-04-01', '2027-03-31')).toEqual([{ from: '2026-04-01', to: '2027-03-31' }]);
    expect(taxPeriods('2025-12-04', '2027-03-31')).toEqual([{ from: '2025-12-04', to: '2026-12-03' }, { from: '2026-12-04', to: '2027-03-31' }]);
  });
  it('knows when the tax is due, and the last day to pay a loan back', () => {
    expect([payBy('2027-03-31'), inTime('2027-03-31')]).toEqual(['2028-01-01', '2027-12-31']);
    expect([payBy('2026-06-30'), inTime('2026-06-30')]).toEqual(['2027-04-01', '2027-03-31']);
    expect([payBy('2026-12-03'), inTime('2026-12-03')]).toEqual(['2027-09-04', '2027-09-03']);
  });
});

describe('capital allowances', () => {
  const YEAR = ['2026-04-01', '2027-03-31'] as const;
  let n = 0;
  const buy = (plant: Bought['plant'], cost: number, on: Day = '2026-10-01'): Bought => ({ id: `b${++n}`, name: `Item ${n}`, on, cost, plant });
  const sell = (plant: Sold['plant'], cost: number, got: number, on: Day = '2026-10-01'): Sold => ({ id: `s${++n}`, name: `Item ${n}`, on, cost, got, plant });

  it('claims new equipment in full and a share of the pool (CA23230)', () => {
    const a = allowances(...YEAR, [buy('main', 8_000)], [sell('main', 9_000, 3_000)], { main: 12_000, special: 0 });
    expect([a.main.aia, a.main.balance, a.main.written, a.main.end, a.total]).toEqual([8_000, 9_000, 1_260, 7_740, 9_260]);
  });
  it('writes a small pool off in one go, but not one a little bigger (CA23225)', () => {
    const a = allowances(...YEAR, [], [], { main: 1_100, special: 0 });
    expect([a.main.small, a.main.written, a.main.end]).toEqual([false, 154, 946]);
    expect(allowances(...YEAR, [], [], { main: 946, special: 1_000 })).toMatchObject({ main: { small: true, written: 946, end: 0 }, special: { small: true, written: 1_000, end: 0 }, total: 1_946 });
    // Half a year has half the limit.
    expect(allowances('2026-04-01', '2026-09-30', [], [], { main: 600, special: 0 }).main).toMatchObject({ small: false, written: 42 });
  });
  it('puts each kind of thing where it belongs', () => {
    const a = allowances(...YEAR, [buy('main', 5_000), buy('special', 4_000), buy('zero', 30_000), buy('low', 20_000), buy('high', 25_000), buy('none', 90_000)], [], NONE);
    expect(a.main).toMatchObject({ bought: 5_000, aia: 5_000, cars: 20_000, written: 2_800, end: 17_200 });
    expect(a.special).toMatchObject({ bought: 4_000, aia: 4_000, cars: 25_000, written: 1_500, end: 23_500 });
    expect([a.zero, a.aia, a.total]).toEqual([30_000, 9_000, 43_300]);
  });
  it('gives the allowance to the slower pool first when there isn\'t enough for everything', () => {
    const a = allowances(...YEAR, [buy('main', 700_000), buy('special', 500_000)], [], NONE);
    expect([a.over, a.special.aia, a.main.aia, a.main.balance]).toEqual([true, 500_000, 500_000, 200_000]);
    // Companies under the same control share one allowance.
    expect(allowances(...YEAR, [buy('main', 700_000)], [], NONE, 400_000)).toMatchObject({ limit: 600_000, over: true, aia: 600_000 });
  });
  it('charges back what was sold for more than was left, but never more than it cost', () => {
    const a = allowances(...YEAR, [], [sell('main', 10_000, 14_000), sell('high', 20_000, 6_000)], { main: 7_500, special: 9_000 });
    expect(a.main).toMatchObject({ sold: 10_000, balance: -2_500, written: 0, charge: 2_500, end: 0 }); expect(a.special).toMatchObject({ sold: 6_000, balance: 3_000, written: 180, end: 2_820 });
    expect([a.total, a.charges]).toEqual([180, 2_500]);
  });
  it('leaves out what was bought or sold in another period, and stops the full claim on electric cars when the law does', () => {
    const a = allowances('2027-01-01', '2027-12-31', [buy('main', 1_000, '2026-12-31'), buy('zero', 10_000, '2027-03-31'), buy('zero', 10_000, '2027-04-01'), buy('main', 1_000, '2028-01-01')], [sell('main', 500, 100, '2026-12-31')], NONE);
    expect([a.zero, a.main.cars, a.main.bought, a.main.sold, a.bought.length, a.sold.length]).toEqual([10_000, 10_000, 0, 0, 2, 0]);
  });
});

describe('money lent to the company\'s owners', () => {
  const lent = (o: Partial<Lent>): Lent => ({ name: 'Martha Hollin', owed: 0, early: 0, back: [], ...o });
  it('charges each part at the rate of the day it was lent (CTM61505)', () => {
    const t = loanTax('2026-09-30', [lent({ owed: 17_000, early: 7_000 })], 17_000);
    expect(t).toMatchObject({ total: 17_000, tax: 2_362_50 + 3_575_00, relief: 0, due: 5_937_50, owing: 17_000 });
  });
  it('gives the tax back on what was repaid before it was due, and on nothing later', () => {
    const back = (on: Day, amount: number) => ({ on, amount, how: 'repaid' as const });
    const t = loanTax('2026-06-30', [lent({ owed: 10_000, early: 4_000, back: [back('2027-03-31', 6_000), back('2027-04-01', 4_000)] })], 10_000);
    // The oldest money goes back first: £4,000 at 33.75% and £2,000 at 35.75%.
    expect(t).toMatchObject({ back: 6_000, relief: 1_350_00 + 715_00, due: 4_000 * 35.75 });
    expect(loanTax('2026-06-30', [lent({ owed: 5_000, back: [back('2026-12-01', 5_500)] })], 5_000)).toMatchObject({ back: 5_000, due: 0 });
  });
  it('leaves out anybody who owed nothing at the end', () => { expect(loanTax('2026-06-30', [lent({})], 0)).toMatchObject({ lent: [], total: 0, tax: 0, due: 0 }); });
});

describe('the whole computation', () => {
  const YEAR = { from: '2026-04-01', to: '2027-03-31' };
  let n = 0;
  const cost = (name: string, amount: number, kind: keyof typeof KINDS, heading: TaxIn['entries'][number]['heading'] = 'overheads') => ({ id: `e${++n}`, code: String(7000 + n), name, heading, control: null, amount, kind });
  const given = (o: Partial<TaxIn>): TaxIn => ({ ...YEAR, accounts: YEAR, before: 0, entries: [], extras: [], bought: [], sold: [], pools: NONE, others: 0, losses: { early: 0, later: 0 }, use_loss: true, associated: 0, holding: false, lent: [], owing: 0, paid: 0, ...o });
  const equal = (w: ReturnType<typeof compute>) => {
    // What HMRC checks when the form arrives.
    expect(w.profit).toBe(w.trading - w.early_used + w.interest + w.rent - w.deficit_used - w.loss_used - w.later_used - w.gifts_used);
    expect(sum(w.years, (y) => y.profit)).toBe(w.profit); expect(w.net).toBe(w.tax - w.relief); expect(w.payable).toBe(w.net + w.loans.due); expect(w.owed - w.back).toBe(w.payable - w.paid);
    expect(Math.min(w.trading, w.loss)).toBe(0); expect(w.left.losses.later).toBe(w.losses.later - w.later_used + w.loss - w.loss_used);
    for (const v of [w.trading, w.loss, w.interest, w.deficit, w.rent, w.gifts_used, w.profit, w.before_gifts, w.left.losses.early, w.left.losses.later, w.left.pools.main, w.left.pools.special]) expect(v).toBeGreaterThanOrEqual(0);
  };

  it('goes from the profit in the accounts to the tax, one step at a time', () => {
    const w = compute(given({
      before: 100_000,
      entries: [cost('Sales', 400_000, 'trade', 'turnover'), cost('Bank interest', 1_200, 'interest', 'interest_in'), cost('Depreciation', 9_000, 'depreciation', 'depreciation'), cost('Entertaining customers', 2_300, 'entertaining'), cost('Gifts to charity', 500, 'gifts'), cost('Rent', 20_000, 'allowed')],
      extras: [{ kind: 'private', label: 'Owner\'s holiday', amount: 700 }], bought: [{ id: 'a', name: 'Oven', on: '2026-06-01', cost: 12_000, plant: 'main' }], pools: { main: 10_000, special: 0 },
    }));
    // 100,000 - 1,200 + 9,000 + 2,300 + 500 + 700 = 111,300. Less 12,000 and 14% of 10,000.
    expect([w.revised, w.plant.total, w.adjusted, w.trading, w.interest, w.gifts_used, w.profit]).toEqual([111_300, 13_400, 97_900, 97_900, 1_200, 500, 98_600]);
    expect(w.rows.map((r) => [r.kind, r.amount])).toEqual([['interest', 1_200], ['private', 700], ['depreciation', 9_000], ['gifts', 500], ['entertaining', 2_300]]);
    // 25% of 98,600 less 3/200 of (250,000 - 98,600).
    expect([w.tax, w.relief, w.net, w.owed]).toEqual([24_650_00, 2_271_00, 22_379_00, 22_379_00]); expect([w.small, w.cant]).toEqual([true, []]); equal(w);
  });
  it('sets this year\'s loss against other income, and carries the rest forward', () => {
    const interest = [cost('Bank interest', 3_000, 'interest', 'interest_in')], w = compute(given({ before: -20_000, entries: interest }));
    expect([w.trading, w.loss, w.interest, w.loss_used, w.profit, w.net]).toEqual([0, 23_000, 3_000, 3_000, 0, 0]); expect(w.left.losses).toEqual({ early: 0, later: 20_000 }); equal(w);
    const kept = compute(given({ before: -20_000, entries: interest, use_loss: false }));
    expect([kept.loss_used, kept.profit, kept.net, kept.left.losses.later]).toEqual([0, 3_000, 570_00, 23_000]); equal(kept);
  });
  it('uses old losses against the trade only, newer ones against everything, and never so much that gifts are wasted', () => {
    const w = compute(given({ before: 30_000, entries: [cost('Bank interest', 2_000, 'interest', 'interest_in'), cost('Gifts to charity', 1_000, 'gifts')], losses: { early: 40_000, later: 5_000 } }));
    // The trade made 29,000, which the old losses clear. That leaves the interest, and the gift needs half of it.
    expect([w.trading, w.early_used, w.income, w.later_used, w.gifts_used, w.profit]).toEqual([29_000, 29_000, 2_000, 1_000, 1_000, 0]); expect(w.left.losses).toEqual({ early: 11_000, later: 4_000 }); equal(w);
  });
  it('takes interest that isn\'t a cost of the trade from the other income', () => {
    const w = compute(given({ before: 9_000, entries: [cost('Interest HMRC charged', 1_000, 'loan_cost')] }));
    expect([w.trading, w.deficit, w.deficit_used, w.profit]).toEqual([10_000, 1_000, 1_000, 9_000]); expect(w.cant).toEqual([]); equal(w);
    expect(compute(given({ before: -2_000, entries: [cost('Interest HMRC charged', 1_000, 'loan_cost')] })).cant.join()).toContain('more than all of the company\'s income');
  });
  it('shares a long set of accounts between two returns', () => {
    const accounts = { from: '2025-12-04', to: '2027-03-31' }, [one, two] = taxPeriods(accounts.from, accounts.to), days = 483;
    const x = { accounts, before: 48_300, entries: [{ ...cost('Bank interest', 700, 'interest', 'interest_in'), first: 500 }], extras: [{ kind: 'gifts' as const, label: 'Gift', amount: 400, first: 0 }], bought: [{ id: 'a', name: 'Van', on: '2026-01-10', cost: 6_000, plant: 'main' as const }, { id: 'b', name: 'Laptop', on: '2027-02-01', cost: 1_000, plant: 'main' as const }] };
    const a = compute(given({ ...x, ...one })), b = compute(given({ ...x, ...two, pools: a.left.pools, losses: a.left.losses }));
    expect(a.revised).toBe(48_000); expect(b.revised).toBe(48_000); expect(a.share).toBe(Math.round((48_000 * 365) / days)); expect((a.share ?? 0) + (b.share ?? 0)).toBe(48_000);
    expect([a.plant.aia, b.plant.aia, a.interest, b.interest, a.gifts_used, b.gifts_used]).toEqual([6_000, 1_000, 500, 200, 0, 400]); equal(a); equal(b);
  });
  it('counts dividends towards the limits without taxing them', () => {
    const w = compute(given({ before: 49_000, entries: [cost('Dividends received', 9_000, 'dividends', 'other_income')] }));
    expect([w.profit, w.exempt, w.years[0].band]).toEqual([40_000, 9_000, 'small']);
    expect(compute(given({ before: 60_000, entries: [cost('Dividends received', 20_000, 'dividends', 'other_income')] })).years[0].band).toBe('between');
  });
  it('adds the tax on loans to owners, and works out what is still to pay or due back', () => {
    const lent = [{ name: 'Martha Hollin', owed: 1_000, early: 0, back: [] }];
    expect(compute(given({ before: 10_000, lent, owing: 1_000, paid: 1_000_00 }))).toMatchObject({ net: 1_900_00, payable: 2_257_50, owed: 1_257_50, back: 0 });
    expect(compute(given({ before: 10_000, paid: 2_000_00 }))).toMatchObject({ payable: 1_900_00, owed: 0, back: 100_00 });
  });
  it('says what it can\'t work out', () => {
    const cant = (o: Partial<TaxIn>) => compute(given(o)).cant.join(' ');
    expect(cant({ entries: [cost('Costs of the flat', 900, 'rent_cost')] })).toContain('Letting property made a loss');
    expect(cant({ bought: [{ id: 'x', name: 'Press', on: '2026-05-01', cost: 1_000_001, plant: 'main' }] })).toContain('£1,000,000 that can be claimed in one go');
    expect(cant({ sold: [{ id: 'x', name: 'Old clock', on: '2026-05-01', cost: 100, got: 101, plant: 'main' }] })).toContain('Old clock was sold for more than it cost');
    expect(cant({ before: 6_000_000, losses: { early: 0, later: 5_000_001 } })).toContain('£5,000,000 of earlier losses');
    expect(cant({ from: '2026-07-01', to: '2027-06-30', accounts: { from: '2026-07-01', to: '2027-06-30' } })).toContain('up to 31 March 2027'); expect(cant({})).toBe('');
  });
  it('never goes wrong on odd figures', () => {
    let seed = 11; const next = (m: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % m; };
    for (let i = 0; i < 2000; i++) equal(compute(given({
      before: next(300_000) - 100_000, entries: [cost('Interest', next(5_000), 'interest', 'interest_in'), cost('Late interest', next(3) ? 0 : next(4_000), 'loan_cost'), cost('Rent received', next(4_000), 'rent', 'other_income'), cost('Gifts', next(3_000), 'gifts'), cost('Depreciation', next(20_000), 'depreciation', 'depreciation')],
      bought: [{ id: 'm', name: 'Machine', on: '2026-08-01', cost: next(40_000), plant: (['main', 'special', 'zero', 'low', 'high', 'none'] as const)[next(6)] }], sold: [{ id: 's', name: 'Old one', on: '2026-08-02', cost: next(9_000), got: next(9_000), plant: next(2) ? 'main' : 'high' }],
      pools: { main: next(20_000), special: next(5_000) }, losses: { early: next(4) ? 0 : next(60_000), later: next(2) ? 0 : next(60_000) }, use_loss: !!next(2), paid: next(20_000_00),
    })));
  });
});

describe('what tax does with each income and cost', () => {
  const what = (name: string, heading: TaxIn['entries'][number]['heading'], treatment = 'allowable', control: string | null = null) => usual({ name, heading, control }, treatment);
  it('takes a sensible guess from an account\'s name and place', () => {
    expect(['Sales', 'Rent received'].map((x) => what(x, 'turnover'))).toEqual(['trade', 'trade']);
    expect(['Rent received', 'Lettings income', 'Dividends received', 'Grants', 'Current account rebate'].map((x) => what(x, 'other_income'))).toEqual(['rent', 'rent', 'dividends', 'trade', 'trade']);
    expect(what('Bank interest received', 'interest_in')).toBe('interest'); expect(what('Loan interest', 'interest_out')).toBe('allowed'); expect(what('Interest on late tax', 'interest_out')).toBe('loan_cost');
    expect(what('Depreciation of vans', 'depreciation', 'depreciation')).toBe('depreciation');
    expect(['Entertaining customers', 'Fines and penalties', 'Gifts to charity', 'Political donations', 'Legal fees on buying the shop', 'Personal costs'].map((x) => what(x, 'overheads', 'disallowable'))).toEqual(['entertaining', 'fines', 'gifts', 'private', 'fees', 'private']);
    expect([what('Profit or loss on disposal', 'depreciation', 'allowable', 'disposal'), what('Profit or loss on disposal', 'other_income', 'allowable', 'disposal')]).toEqual(['loss', 'sale']);
  });
  it('knows what to do with every account in a new set of books', () => {
    const guess = CHART.filter(([, , type]) => type === 'income' || type === 'expense').map(([code, name, type, fs_line, control, ct, heading]) => { const at = headingOf({ code, type, fs_line, control: control ?? null, ct_treatment: ct ?? 'allowable', heading: heading ?? null }); return [name, usual({ name, heading: at, control: control ?? null }, ct ?? 'allowable')]; });
    expect(guess.filter(([, k]) => !['trade', 'allowed'].includes(k))).toEqual([['Bank interest', 'interest'], ['Profit or loss on disposal', 'sale'], ['Client entertaining', 'entertaining'], ['Fines and penalties', 'fines'], ['Gifts to charity', 'gifts'], ['Depreciation', 'depreciation']]);
  });
  it('offers a whole account only what makes sense for it', () => {
    expect(kindsFor('income')).toEqual(['trade', 'dividends', 'sale', 'interest', 'rent', 'untaxed']); expect(kindsFor('expense')).toContain('allowed'); expect(kindsFor('expense')).not.toContain('before_trade');
    expect(typedKinds()).toContain('before_trade'); for (const k of ['sale', 'loss', 'depreciation', 'trade', 'allowed'] as const) expect(typedKinds()).not.toContain(k);
    expect(isKind('toString')).toBe(false); expect(Object.keys(PLANT)).toHaveLength(6); for (const k of kindsFor('expense')) expect(rule(k).of).toBe('expense');
  });
});
