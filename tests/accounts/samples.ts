import { CHART } from '@/server/domain/ledger';
import { type AccountsIn, accountsPage, type Small, type Told } from '@/server/filing/accounts';
import { type Figures, yearOf } from '@/server/filing/figures';
import type { Held } from '@/server/filing/headings';
import { forCompaniesHouse } from '@/server/filing/ixbrl';

/** A trial balance: pence by account code, with debits positive. */
export const held = (tb: Record<string, number>): Held[] => Object.entries(tb).map(([code, amount]) => {
  const [, name, type, fs_line, control, ct, heading] = CHART.find((c) => c[0] === code) ?? (() => { throw new Error(`No account ${code}`); })();
  return { id: code, code, name, type, fs_line, control: control ?? null, ct_treatment: ct ?? 'allowable', heading: heading ?? null, amount };
});
/** Whatever is left over is in the bank, so that a made-up trial balance always balances. */
export const balanced = (tb: Record<string, number>): Record<string, number> => ({ ...tb, 1200: (tb[1200] ?? 0) - Object.values(tb).reduce((a, b) => a + b, 0) });
/** What a year's profit leaves behind for the next one. */
export const kept = (tb: Record<string, number>): number => Object.entries(tb).filter(([c]) => ['3050', '3100'].includes(c) || +c >= 4000).reduce((a, [, v]) => a + v, 0);
export const classesOf = (f: Figures): Record<string, { cost: number; used: number }> => Object.fromEntries(f.assets.map((a) => [a.code, { cost: a.cost.end, used: a.used.end }]));
/** Two years, one after the other, the second carrying on from the first. */
export function years(first: Record<string, number>, second: Record<string, number>, gone: Record<string, number> = {}, soon = 0): [Figures, Figures] {
  const a = yearOf({ from: '2025-04-01', to: '2026-03-31', held: held(first), gone: {}, opening: null, classes: {}, soon }).figures;
  return [a, yearOf({ from: '2026-04-01', to: '2027-03-31', held: held(second), gone, opening: a.amounts.retained ?? 0, classes: classesOf(a), soon }).figures];
}

const none: Told = { people: 4, people_before: 3, dormant: false, trading: 'yes', winding_up: false, length: '', loans: [], guarantees: [], commitments: [], security: '', elsewhere: '', show_profit: false };
const quiet: Small = {
  doubts: '', policies: { turnover: 'Turnover is what the company has earned from its customers, excluding VAT', assets: 'Fixed assets are shown at cost less depreciation, which is charged in equal amounts over the time they are expected to last', stock: 'Stocks are valued at cost, or at what they could be sold for if that is less', leases: 'Rent under a lease of a year or less is charged evenly over the lease', pensions: 'The company pays into its staff\'s own pension pots and charges what it pays as a cost', tax: 'The tax charge is the corporation tax on the year\'s profit, and deferred tax' },
  lives: {}, secured: 0, secured_on: '', five_years: 0, late_debtors: 0, short_leases: { cost: 0, within: 0, between: 0, after: 0 }, related: [], events: '', exceptional: '', shares: [], donations: [], parent: '', tax: null, tax_before: null,
};

/** A bakery run by one family, small enough to be a micro-entity. */
export function bakery(): AccountsIn {
  const first = balanced({ '0040': 38_400_00, '0041': -7_200_33, 1100: 2_010_49, 2100: -4_210_51, 2210: -1_020_02, 2300: -11_000_00, 3000: -100_00, 3100: -6_020_00, 4000: -290_110_27, 5000: 118_020_74, 6000: 91_200_13, 7000: 40_000_00, 7600: 11_000_60, 8000: 7_200_33 });
  const second = balanced({ '0040': 41_900_00, '0041': -13_800_67, 1100: 2_310_20, 1150: 900_50, 2100: -3_120_90, 2120: -450_50, 2210: -2_101_44, 2240: -6_012_10, 2300: -8_000_00, 3000: -100_00, 3100: kept(first), 4000: -318_260_51, 4900: -1_200_49, 4910: -34_12, 5000: 121_004_77, 5010: 310_50, 6000: 98_450_49, 7000: 40_000_00, 7600: 21_002_36, 8000: 7_600_34, 9000: 6_012_10 });
  const [before, now] = years(first, second, { '0040': 2_000_00, '0041': 1_000_00 });
  return { framework: 'micro', company: { name: 'Hollin Bakery Ltd', number: '99034567', registered_in: 'EW', limited_by: 'shares', office: ['7 Market Hill', 'Tarnwick TW1 5HB'], activity: 'Baking bread and cakes, and selling them' },
    officers: [{ id: 'm', name: 'Martha Hollin', role: 'director' }, { id: 'z', name: 'Zoë O\'Brien & Co <test>', role: 'director', joined: '2026-06-03' }], now, before,
    told: { ...none, loans: [{ officer: 'm', terms: 'Interest at 3.75% a year, repayable on demand', start: 500, lent: 3000, repaid: 3200, dropped: 0 }], commitments: [{ what: 'Rent of the shop until June 2028', amount: 21_000, before: 38_000, kind: 'other' }], security: 'a charge over the ovens' }, signed: { on: '2027-06-12', by: 'm' } };
}

/** A company that builds exhibition stands, too big for the short layout, with something in every note. */
export function builders(): AccountsIn {
  const first = balanced({ '0010': 40_000_00, '0011': -12_000_00, '0020': 30_110_40, '0021': -18_000_20, '0040': 42_000_00, '0041': -12_000_00, 1100: 180_210_80, 2100: -50_210_30, 2120: -12_456_70, 2210: -18_020_90, 2240: -22_002_00, 2300: -40_000_00, 3000: -1_000_00, 3100: -95_000_40, 4000: -1_900_100_10, 5000: 780_000_20, 6000: 640_000_70, 6010: 60_120_30, 7000: 140_000_00, 7010: 20_000_00, 7300: 130_420_10, 8000: 20_110_20, 9000: 22_002_00 });
  const second = balanced({ '0010': 40_000_00, '0011': -16_000_00, '0020': 36_210_40, '0021': -22_100_20, '0040': 50_000_00, '0041': -21_000_00, 1100: 233_420_00, 1150: 12_011_30, 1210: -10_00, 2100: -39_860_64, 2110: -4_021_40, 2120: -56_200_10, 2200: -61_020_00, 2201: 21_499_24, 2210: -17_010_55, 2220: -4_020_90, 2240: -38_153_05, 2300: -30_000_00, 3000: -1_000_00, 3050: 20_000_00, 3100: kept(first), 4000: -1_900_450_20, 4010: -200_000_00, 4900: -2_500_00, 4910: -1_210_10, 4920: 400_00, 5000: 801_200_40, 5010: 90_110_10, 6000: 660_000_20, 6010: 60_400_70, 7000: 149_999_60, 7010: 20_000_40, 7300: 144_622_30, 8000: 22_100_20, 9000: 38_153_05 });
  const [before, now] = years(first, second, { '0020': 6_000_00, '0021': 5_000_00 }, 10_000_00);
  return { framework: 'small', company: { name: 'Calder & Finch Ltd', number: '99012345', registered_in: 'EW', limited_by: 'shares', office: ['Unit 4, Canal Wharf', 'Tarnwick', 'TW2 9AA'], activity: 'Designing and fitting exhibition stands' },
    officers: [{ id: 'h', name: 'Helen Calder', role: 'director' }, { id: 'd', name: 'Daniel Reeve', role: 'director' }, { id: 'g', name: 'Grace Okafor', role: 'secretary' }], now, before,
    told: { ...none, people: 24, people_before: 22, loans: [{ officer: 'h', terms: 'No interest, repayable on demand', start: 0, lent: 5000, repaid: 1000, dropped: 0 }, { officer: 'h', terms: 'Interest at 3.75% a year, repayable by 2029', start: 2000, lent: 0, repaid: 500, dropped: 100 }], guarantees: [{ officer: 'd', terms: 'The bank can ask the company to repay Daniel\'s car loan', most: 9000, paid: 0 }], commitments: [{ what: 'Machines ordered but not delivered', amount: 12_000, before: 0, kind: 'other' }], elsewhere: 'The company stores goods for a customer, who carries the risk of losing them', small: { ...quiet,
      doubts: 'One customer brings in a third of the turnover and its contract ends in 2028', lives: { '0010': '10 years', '0020': '3 years', '0040': '5 to 8 years' }, secured: 40_000, secured_on: 'the bank has a charge over everything the company owns', five_years: 2000, late_debtors: 1500, short_leases: { cost: 4100, within: 1200, between: 0, after: 0 },
      related: [{ who: 'Finch Properties Ltd, which a director controls', what: 'The company rents its workshop from it', amount: 24_000, owed: 2000, terms: 'Rent is payable a quarter in advance' }], events: 'The workshop roof was damaged in May 2027. Repairs will cost about £15,000', exceptional: 'Overheads include £12,000 for moving the workshop', shares: [{ kind: 'Ordinary shares of £1 each', number: 1000, nominal: 1000 }], donations: [{ to: 'A local party', amount: 2500 }], parent: '',
      tax: { rate: 25, current: 38_153, earlier: 0, deferred: 0, steps: [{ what: 'Costs that can\'t be deducted for tax', amount: 1010, tag: 'TaxIncreaseDecreaseFromEffectExpensesNotDeductibleInDeterminingTaxableProfitOrLoss' }, { what: 'Marginal relief', amount: -900 }] }, tax_before: { rate: 25, current: 22_002, earlier: 0, deferred: 0, steps: [] } } }, signed: { on: '2027-07-20', by: 'h' } };
}
/** A company that has never done anything. */
export function sleeper(): AccountsIn {
  const b = bakery(), { figures } = yearOf({ from: '2026-04-01', to: '2027-03-31', held: held({ 1200: 100_00, 3000: -100_00 }), gone: {}, opening: null, classes: {} });
  return { ...b, now: figures, before: null, told: { ...none, people: 0, people_before: null, dormant: true, trading: 'never' }, officers: b.officers.slice(0, 1) };
}
/** A first period longer than a year, in Scotland, by guarantee, making a loss. */
export function newcomer(): AccountsIn {
  const b = bakery(), { figures } = yearOf({ from: '2025-12-04', to: '2027-03-31', held: held(balanced({ 2100: -8_450_20, 4000: -12_400_30, 7000: 19_650_10 })), gone: {}, opening: null, classes: {} });
  return { ...b, company: { ...b.company, name: 'Tarnwick Tool Library', registered_in: 'SC', number: 'SC099012', limited_by: 'guarantee' }, now: figures, before: null, told: { ...none, people: 0, people_before: null, show_profit: true, length: 'It starts on the day the company was formed, and the company\'s year ends on 31 March' } };
}
/** Every kind of set, as it goes to shareholders and as it goes on the public record. */
export function pages(): Record<string, string> {
  const all: [string, AccountsIn][] = [['micro', bakery()], ['small', builders()], ['dormant', sleeper()], ['first', newcomer()]];
  return Object.fromEntries([...all.flatMap(([n, x]) => [[`${n}-members`, accountsPage(x, 'members')], [`${n}-public`, forCompaniesHouse(accountsPage(x, 'public'))]]),
    ['micro-with-profit', forCompaniesHouse(accountsPage({ ...bakery(), told: { ...bakery().told, show_profit: true } }, 'public'))], ['small-with-profit', forCompaniesHouse(accountsPage({ ...builders(), told: { ...builders().told, show_profit: true } }, 'public'))], ['small-draft', accountsPage({ ...builders(), signed: null }, 'members')]]);
}
