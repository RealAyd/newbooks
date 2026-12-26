import { compute, type Entry, taxPeriods, type TaxIn, type Worked } from '@/server/filing/computation';
import type { WorkingsIn } from '@/server/filing/workings';

// Made-up companies, for looking at computations and putting them through HMRC's checks. None of the names, numbers or people are real.

const NONE = { main: 0, special: 0 };
let n = 0;
const line = (name: string, heading: Entry['heading'], amount: number, kind: Entry['kind'], more: Partial<Entry> = {}): Entry => ({ id: `a${++n}`, code: String(4000 + n), name, heading, control: null, amount, kind, ...more });
const year = { from: '2026-04-01', to: '2027-03-31' };
const given = (o: Partial<TaxIn>): TaxIn => ({ ...year, accounts: year, before: 0, entries: [], extras: [], bought: [], sold: [], pools: NONE, others: 0, losses: { early: 0, later: 0 }, use_loss: true, associated: 0, holding: false, lent: [], owing: 0, paid: 0, ...o });
export interface Sample { name: string; company: { name: string; number: string }; utr: string; worked: Worked; note: string }

/** A small bakery with little to adjust. */
const bakery: Sample = {
  name: 'bakery', company: { name: 'Hollin Bakery Ltd', number: '99034567' }, utr: '8596148860', note: '',
  worked: compute(given({ before: 41_350, entries: [line('Sales', 'turnover', 318_260, 'trade'), line('Bank interest received', 'interest_in', 212, 'interest'), line('Depreciation of equipment', 'depreciation', 4_800, 'depreciation')], bought: [{ id: 'mixer', name: 'Spiral mixer', on: '2026-09-14', cost: 3_250, plant: 'main' }], pools: { main: 9_600, special: 0 } })),
};
/** Nearly every line that a small company can have. */
const builders: Sample = {
  name: 'builders', company: { name: 'Marlow & Pike Builders Ltd', number: '99011223' }, utr: '1234567895', note: 'The company moved its yard in June 2026. The cost of moving is in overheads, and £4,200 of it was for the new gates, which are in the additions.',
  worked: compute(given({
    before: 128_400,
    entries: [line('Contract income', 'turnover', 912_000, 'trade'), line('Rent of the flat above the yard', 'other_income', 7_200, 'rent'), line('Dividends received', 'other_income', 6_000, 'dividends'), line('Profit on disposal', 'other_income', 1_450, 'sale', { control: 'disposal' }), line('Bank interest received', 'interest_in', 640, 'interest'),
      line('Depreciation of plant', 'depreciation', 18_300, 'depreciation'), line('Depreciation of vehicles', 'depreciation', 11_250, 'depreciation'), line('Entertaining customers', 'overheads', 2_310, 'entertaining'), line('Gifts to charity', 'overheads', 1_500, 'gifts'), line('Repairs to the flat', 'overheads', 900, 'rent_cost'), line('Fines and penalties', 'overheads', 130, 'fines'), line('Interest HMRC charged on late tax', 'interest_out', 75, 'loan_cost')],
    extras: [{ kind: 'private', label: 'Director\'s phone bills', amount: 240, why: 'half of them are personal' }, { kind: 'fees', label: 'Solicitor\'s fee for buying the yard', amount: 1_850 }, { kind: 'capital', label: 'New gates', amount: 4_200, why: 'charged to repairs in the accounts' }, { kind: 'untaxed', label: 'Compensation for the closed road', amount: 3_000, why: 'paid by the council for lost goodwill' }, { kind: 'capitalised', label: 'Roof repairs added to the yard\'s cost', amount: 2_600 }],
    bought: [{ id: 'g', name: 'Yard gates', on: '2026-06-20', cost: 4_200, plant: 'main' }, { id: 'd', name: 'Digger', on: '2026-07-02', cost: 38_500, plant: 'main' }, { id: 'h', name: 'Heating in the office', on: '2026-08-11', cost: 9_400, plant: 'special' }, { id: 'e', name: 'Electric car', on: '2026-10-05', cost: 31_000, plant: 'zero' }, { id: 'c', name: 'Estate car', on: '2026-11-16', cost: 22_750, plant: 'high' }, { id: 'y', name: 'The yard', on: '2026-06-01', cost: 180_000, plant: 'none' }],
    sold: [{ id: 'v', name: 'Old van', on: '2026-10-05', cost: 16_000, got: 6_250, plant: 'main' }], pools: { main: 21_400, special: 3_900 }, losses: { early: 12_000, later: 8_500 }, associated: 1,
    lent: [{ name: 'Joan Pike', owed: 9_000, early: 2_000, back: [{ on: '2027-05-14', amount: 4_000, how: 'repaid' }] }], owing: 9_000, paid: 5_000_00,
  })),
};
/** Made a loss, sold more than was in its pool, and gets nothing from the gift it made. */
const cafe: Sample = {
  name: 'cafe', company: { name: 'Tarn Side Cafe Ltd', number: '99045678' }, utr: '8765432106', note: '',
  worked: compute(given({ from: '2026-01-01', to: '2026-12-31', accounts: { from: '2026-01-01', to: '2026-12-31' }, before: -14_900, entries: [line('Takings', 'turnover', 96_200, 'trade'), line('Bank interest received', 'interest_in', 85, 'interest'), line('Depreciation', 'depreciation', 2_100, 'depreciation'), line('Gifts to charity', 'overheads', 100, 'gifts')], sold: [{ id: 'o', name: 'Coffee machine', on: '2026-03-03', cost: 8_000, got: 5_100, plant: 'main' }], pools: { main: 3_000, special: 800 }, losses: { early: 0, later: 4_400 } })),
};
/** Its first accounts are longer than a year, so they need two returns. */
const long = { from: '2025-12-04', to: '2027-03-31' }, [first, second] = taxPeriods(long.from, long.to);
const start = { accounts: long, before: 61_700, entries: [line('Fees', 'turnover', 148_000, 'trade'), line('Bank interest received', 'interest_in', 310, 'interest', { first: 190 }), line('Depreciation of computers', 'depreciation', 1_900, 'depreciation')], bought: [{ id: 'l1', name: 'Laptops', on: '2026-01-15', cost: 4_600, plant: 'main' as const }, { id: 'l2', name: 'Desk', on: '2027-01-20', cost: 780, plant: 'main' as const }, { id: 'l3', name: 'Used electric car', on: '2026-05-06', cost: 14_000, plant: 'low' as const }] };
const one = compute(given({ ...start, ...first })), two = compute(given({ ...start, ...second, pools: one.left.pools, losses: one.left.losses }));
const studio = (part: string, worked: Worked): Sample => ({ name: `studio-${part}`, company: { name: 'Larkfield Studio Ltd', number: 'SC990123' }, utr: '4455667787', note: '', worked });

/** A year that ended in 2026: an electric car, and a director who borrowed before and after the tax on loans went up. */
const calendar = { from: '2026-01-01', to: '2026-12-31' };
const work: Partial<TaxIn> = { ...calendar, accounts: calendar, before: 58_200, entries: [line('Repairs and servicing', 'turnover', 286_400, 'trade'), line('Depreciation of equipment', 'depreciation', 6_300, 'depreciation')],
  bought: [{ id: 'r', name: 'Vehicle ramp', on: '2026-03-02', cost: 7_900, plant: 'main' }, { id: 'e', name: 'Electric courtesy car', on: '2026-05-18', cost: 24_500, plant: 'zero' }], pools: { main: 12_250, special: 0 } };
const garage = (name: string, more: Partial<TaxIn>): Sample => ({ name, company: { name: 'Fellside Garage Ltd', number: '99056789' }, utr: '2233445566', note: '', worked: compute(given({ ...work, ...more })) });

export const SAMPLES: Sample[] = [bakery, builders, cafe, studio('first', one), studio('second', two), garage('garage', { lent: [{ name: 'Owen Fell', owed: 10_000, early: 4_000, back: [] }], owing: 10_000 }), garage('garage-no-loan', {})];
export const workings = (s: Sample, draft = false): WorkingsIn => ({ company: s.company, utr: s.utr, worked: s.worked, note: s.note, draft });
