import type { Detail } from './detail';
import { aiaLimit, CT_CHECKED_TO, CT_RATES, type CtRates, LOAN_RATES, partOfYear, SMALL_POOL, SPECIAL_RATE, wdaRate, ZERO_CARS_UNTIL } from './rates';
import { addDays, addMonths, type Day, daysBetween, longDate } from '@/lib/dates';
import { mulDiv, sum } from '@/lib/money';

// What a company pays corporation tax on, worked out from its yearly accounts in the order HMRC sets out for computations. Whole pounds,
// except for the tax itself, which is in pence. Nothing in here reads the ledger, so every rule can be tested by itself.

// What tax does with an income or a cost ---------------------------------------------------------

/**
 * `part` is where HMRC wants it: 2 is income taken out, 3 costs added back, 4 income added and 5 costs taken off. `line` and `tag` are HMRC's
 * own, from its layout for computations. Whatever has no part stays in the profit as it is.
 */
interface Rule { of: 'income' | 'expense'; name: string; part?: 2 | 3 | 4 | 5; line?: string; tag?: string; hint?: string; /** HMRC wants to see what is in it, even when it's one thing. */ list?: boolean }
export const KINDS = {
  trade: { of: 'income', name: 'Earned by the trade' },
  dividends: { of: 'income', part: 2, name: 'Dividends from other companies', line: 'Investment credit', tag: 'AdjustmentsFrankedInvestmentIncomePerAccounts', hint: 'Most aren\'t taxed, but they count when the rate of tax is chosen.' },
  sale: { of: 'income', part: 2, name: 'Profit on selling equipment', line: 'Tangible fixed asset credit', hint: 'Capital allowances deal with it instead.' },
  interest: { of: 'income', part: 2, name: 'Interest received', line: 'Non-trading loan relationship credit', tag: 'AdjustmentsNon-tradingLoanRelationshipsCreditsPerAccounts', hint: 'Taxed separately from the trade.' },
  rent: { of: 'income', part: 2, name: 'Rent from letting property', line: 'UK property receipts', tag: 'AdjustmentsPropertyReceiptsPerAccounts', hint: 'Taxed separately from the trade.' },
  untaxed: { of: 'income', part: 2, name: 'Other income that isn\'t taxed', line: 'Other income not taxable', tag: 'AdjustmentsOtherIncomeNotTaxable', hint: 'Say why, because HMRC asks.', list: true },
  allowed: { of: 'expense', name: 'A cost of the trade' },
  capital: { of: 'expense', part: 3, name: 'Something bought to keep', line: 'Capital Expenditure', tag: 'AdjustmentsCapitalExpenditure', hint: 'Such as building work, or equipment that was treated as a cost.', list: true },
  private: { of: 'expense', part: 3, name: 'Not wholly for the trade', line: 'Expenditure not wholly and exclusively for purpose of trade', tag: 'AdjustmentsOtherExpenditureNotWhollyAndExclusivelyForPurposesOfTradeOrBusiness', list: true },
  fees: { of: 'expense', part: 3, name: 'Professional fees that can\'t be deducted', line: 'Accountancy, legal & professional fees', tag: 'AdjustmentsAccountancyLegalAndProfessionalFees', hint: 'Such as fees for buying property or issuing shares.', list: true },
  depreciation: { of: 'expense', part: 3, name: 'Depreciation', line: 'Depreciation', tag: 'AdjustmentsDepreciation', hint: 'Capital allowances are claimed instead.' },
  directors: { of: 'expense', part: 3, name: 'Directors\' pay that can\'t be deducted', line: 'Director\'s remuneration', tag: 'AdjustmentsDirectorsRemuneration' },
  gifts: { of: 'expense', part: 3, name: 'Gifts of money to charity', line: 'Donations', tag: 'AdjustmentsDonations', hint: 'Added back here, and then deducted from the company\'s total profits.', list: true },
  entertaining: { of: 'expense', part: 3, name: 'Entertaining customers', line: 'Entertaining', tag: 'AdjustmentsEntertaining', list: true },
  finance: { of: 'expense', part: 3, name: 'Interest and finance charges that can\'t be deducted', line: 'Interest and other financial charges', tag: 'AdjustmentsInterestAndOtherFinancialCharges' },
  cars: { of: 'expense', part: 3, name: 'Leased cars', line: 'Leased cars', tag: 'AdjustmentsLeasedCars', hint: '15% of the rental of a car that gives out more than 50g of CO2 a kilometre.' },
  travel: { of: 'expense', part: 3, name: 'Motor and travel costs that can\'t be deducted', line: 'Motor, travel & subsistence', tag: 'AdjustmentsMotorTravelAndSubsistence' },
  fines: { of: 'expense', part: 3, name: 'Fines and penalties', line: 'Penalties or fines', tag: 'AdjustmentsPenaltiesAndFines' },
  late_pay: { of: 'expense', part: 3, name: 'Pay still owed nine months after the year end', line: 'Remuneration unpaid within 9 months', tag: 'AdjustmentsAdjustmentsForRemunerationUnpaidWithin9Months' },
  share_pay: { of: 'expense', part: 3, name: 'Pay given in shares', line: 'Share-based payment expense', tag: 'AdjustmentsEmployeeShareAcquisitionAdjustment' },
  loss: { of: 'expense', part: 3, name: 'Loss on selling equipment', line: 'Tangible fixed assets debit', hint: 'Capital allowances deal with it instead.' },
  bad_loans: { of: 'expense', part: 3, name: 'Loans written off that aren\'t part of the trade', line: 'Financial asset debit', tag: 'AdjustmentsBadDebts' },
  loan_cost: { of: 'expense', part: 3, name: 'Interest that isn\'t a cost of the trade', line: 'Non-trading loan relationship debit', tag: 'AdjustmentsNon-tradingLoanRelationshipsDebitsPerAccounts', hint: 'Such as interest HMRC charged on late tax. It comes off the interest the company received.' },
  rent_cost: { of: 'expense', part: 3, name: 'Costs of property let to others', line: 'UK property expenses', tag: 'AdjustmentsPropertyExpensesPerAccounts', hint: 'Comes off the rent the company received.' },
  pensions: { of: 'expense', part: 3, name: 'Pension contributions not paid by the year end', line: 'Defined contribution pension accounting debits', tag: 'AdjustmentsPensionContributions', hint: 'They can be deducted in the year they are paid.', list: true },
  other_cost: { of: 'expense', part: 3, name: 'Another cost that can\'t be deducted', line: 'Other disallowable expenditure', tag: 'AdjustmentsOtherAdditions', list: true },
  reserves: { of: 'income', part: 4, name: 'Income put straight into reserves', line: 'Income credited directly to reserves', tag: 'AdjustmentsAdjustmentsForReserves' },
  missing: { of: 'income', part: 4, name: 'Other taxable income that isn\'t in the profit', line: 'Income not otherwise recognised', list: true },
  before_trade: { of: 'expense', part: 5, name: 'Costs from before trading began', line: 'Pre-trade expenses', tag: 'AdjustmentsPre-tradingExpenditure', hint: 'Up to seven years before, if they would have been allowed.' },
  late_paid: { of: 'expense', part: 5, name: 'Pay added back in an earlier year and paid since', line: 'Remuneration unpaid within 9 months now paid' },
  capitalised: { of: 'expense', part: 5, name: 'Repairs that were added to an asset', line: 'Revenue expenditure capitalised', tag: 'AdjustmentsRevenueExpenditureCapitalised' },
  pensions_paid: { of: 'expense', part: 5, name: 'Pension contributions from an earlier year, paid in this one', line: 'Defined contribution pension employer contribution', list: true },
  other_off: { of: 'expense', part: 5, name: 'Another cost that can be deducted', line: 'Other allowable expenditure deducted', tag: 'AdjustmentsOtherDeductions', list: true },
} as const satisfies Record<string, Rule>;
export type Kind = keyof typeof KINDS;
export const isKind = (k: string): k is Kind => Object.hasOwn(KINDS, k);
export const rule = (k: Kind): Rule => KINDS[k];
/** What a whole account can be. The rest are only for amounts somebody types in. */
export const kindsFor = (of: Rule['of']): Kind[] => (Object.keys(KINDS) as Kind[]).filter((k) => rule(k).of === of && (rule(k).part ?? 0) < 4);
export const typedKinds = (): Kind[] => (Object.keys(KINDS) as Kind[]).filter((k) => rule(k).part && !['sale', 'loss', 'depreciation'].includes(k));

/** What an account usually is, from what it's for and how it's named. Somebody can always say otherwise. */
export function usual(d: Pick<Detail, 'name' | 'heading' | 'control'>, treatment: string): Kind {
  if (d.control === 'disposal') return d.heading === 'depreciation' ? 'loss' : 'sale';
  if (d.heading === 'interest_in') return 'interest';
  if (d.heading === 'turnover' || d.heading === 'other_income') return d.heading === 'turnover' ? 'trade' : /\brent(s|al)?\b|\blettings?\b/i.test(d.name) ? 'rent' : /\bdividends?\b/i.test(d.name) ? 'dividends' : 'trade';
  if (treatment === 'depreciation' || d.heading === 'depreciation') return 'depreciation';
  if (/\binterest\b.*\b(late|tax)\b|\blate\b.*\binterest\b/i.test(d.name)) return 'loan_cost';
  if (treatment !== 'disallowable') return 'allowed';
  return /\bentertain/i.test(d.name) ? 'entertaining' : /\b(fines?|penalt)/i.test(d.name) ? 'fines' : /\bpolitical\b/i.test(d.name) ? 'private' : /\b(charit|donations?|gifts?)/i.test(d.name) ? 'gifts' : /\b(legal|professional|fees)\b/i.test(d.name) ? 'fees' : 'private';
}

// Equipment --------------------------------------------------------------------------------------

/** How something the company bought counts for capital allowances. */
export const PLANT = {
  main: { name: 'Ordinary equipment', hint: 'Machines, tools, furniture, computers, vans, lorries and motorbikes.', pool: 'main', car: false },
  special: { name: 'Built into a building, or long-lasting', hint: 'Heating, wiring, lighting, plumbing, lifts, air conditioning, insulation and solar panels.', pool: 'special', car: false },
  zero: { name: 'New car with no emissions', hint: 'Unused when it was bought.', pool: 'main', car: true },
  low: { name: 'Car, up to 50g/km', hint: 'Or a used electric car.', pool: 'main', car: true },
  high: { name: 'Car, over 50g/km', hint: 'Or one whose emissions aren\'t known.', pool: 'special', car: true },
  none: { name: 'Nothing can be claimed', hint: 'Land, buildings, decorating, goodwill, and gifts to the company.', pool: null, car: false },
} as const satisfies Record<string, { name: string; hint: string; pool: 'main' | 'special' | null; car: boolean }>;
export type Plant = keyof typeof PLANT;
export const isPlant = (k: string): k is Plant => Object.hasOwn(PLANT, k);
export interface Bought { id: string; name: string; on: Day; cost: number; plant: Plant }
export interface Sold { id: string; name: string; on: Day; cost: number; /** What it was sold for, without VAT. */ got: number; plant: Plant }

/** One pool of spending, the way HMRC lays it out. `rate` is in hundredths of a percent. */
export interface Pool {
  start: number; /** Added without the annual investment allowance, such as cars. */ cars: number; /** Could have the annual investment allowance. */ bought: number; aia: number;
  sold: number; balance: number; rate: number; /** Written off in one go, because so little was left. */ small: boolean; written: number; charge: number; end: number;
}
export interface Allowances {
  /** What this company can still claim in one go, and what it would be if no other company shared it. */
  limit: number; full: number; /** More was spent than that. */ over: boolean; main: Pool; special: Pool; zero: number;
  /** Each thing with its share of the annual investment allowance, and what else is claimed on it in full. */
  bought: (Bought & { aia: number; all: number })[]; sold: Sold[]; aia: number; total: number; charges: number;
}
function pool(x: Pick<Pool, 'start' | 'cars' | 'bought' | 'aia' | 'sold'>, rate: number, part: [number, number]): Pool {
  const balance = x.start + x.cars + x.bought - x.aia - x.sold, small = balance > 0 && balance * part[1] <= SMALL_POOL * part[0];
  const written = balance <= 0 ? 0 : small ? balance : mulDiv(balance, rate * part[0], 10000 * part[1]);
  return { ...x, balance, rate, small, written, charge: Math.max(0, -balance), end: Math.max(0, balance) - written };
}
/** Everything a company can claim on its equipment. What gains least from waiting is claimed in full first, so the slower pool gets the allowance before the other. */
export function allowances(from: Day, to: Day, bought: Bought[], sold: Sold[], start: Pools, others = 0): Allowances {
  const mine = bought.filter((b) => b.on >= from && b.on <= to), gone = sold.filter((s) => s.on >= from && s.on <= to), cost = (test: (b: Bought) => boolean) => sum(mine.filter(test), (b) => b.cost), part = partOfYear(from, to);
  const quick = (b: Bought) => b.plant === 'zero' && b.on <= ZERO_CARS_UNTIL, zero = cost(quick), full = aiaLimit(from, to), limit = Math.max(0, full - others);
  const special = cost((b) => b.plant === 'special'), main = cost((b) => b.plant === 'main'), first = Math.min(special, limit), second = Math.min(main, limit - first);
  // Nothing that is sold can bring back more than it cost. Anything above that is a capital gain.
  const back = (p: 'main' | 'special') => sum(gone.filter((s) => PLANT[s.plant].pool === p), (s) => Math.min(s.got, s.cost));
  const a = pool({ start: start.main, cars: cost((b) => b.plant === 'low' || (b.plant === 'zero' && !quick(b))), bought: main, aia: second, sold: back('main') }, wdaRate(from, to), part);
  const b = pool({ start: start.special, cars: cost((x) => x.plant === 'high'), bought: special, aia: first, sold: back('special') }, SPECIAL_RATE, part);
  let forSpecial = first, forMain = second;
  const each = mine.map((i) => { const got = Math.min(i.cost, i.plant === 'special' ? forSpecial : i.plant === 'main' ? forMain : 0); if (i.plant === 'special') forSpecial -= got; else forMain -= got; return { ...i, aia: got, all: quick(i) ? i.cost : 0 }; });
  return { limit, full, over: special + main > limit, main: a, special: b, zero, bought: each, sold: gone, aia: first + second, total: first + second + zero + a.written + b.written, charges: a.charge + b.charge };
}

// The tax ----------------------------------------------------------------------------------------

/** One of HMRC's financial years, which start on 1 April, and what falls in it. `rate` is in hundredths of a percent; the tax and the relief are in pence. */
export interface TaxYear { year: number; days: number; profit: number; band: 'small' | 'between' | 'main'; rate: number; tax: number; relief: number; lower: number; upper: number }
const yearStart = (d: Day): number => +d.slice(0, 4) - (d.slice(5) < '04-01' ? 1 : 0);
/**
 * The tax on a period's profit. The profit is shared between HMRC's years by days. Small profits have a rate of their own, and in between the
 * two limits some of the main rate is given back. The limits are shared with any company under the same control. Dividends that aren't taxed
 * still count towards them.
 */
export function taxOn(profit: number, exempt: number, from: Day, to: Day, o: { associated?: number; holding?: boolean; rates?: CtRates[] } = {}): TaxYear[] {
  const days = daysBetween(from, to) + 1, all = profit + exempt, sharers = (o.associated ?? 0) + 1, base = days === 366 ? 366 : 365, rates = o.rates ?? CT_RATES;
  const y = yearStart(from), split = Math.min(days, daysBetween(from, `${y + 1}-03-31`) + 1), first = mulDiv(profit, split, days), out: TaxYear[] = [];
  for (const [year, n, mine] of [[y, split, first], [y + 1, days - split, profit - first]] as const) {
    if (!n) continue;
    const r = rates.filter((x) => x.from <= `${year}-04-01`).at(-1) ?? rates[0], limit = (pence: number) => mulDiv(pence, n, 100 * base * sharers);
    // Compared without rounding: this year's share of the profits against its share of the limit.
    const against = (pence: number) => BigInt(all) * BigInt(100 * base * sharers) - BigInt(pence) * BigInt(days), small = !o.holding && against(r.lower) <= 0n, over = o.holding || against(r.upper) > 0n;
    // 3/200 x (upper limit - profits) x (taxable profits / profits), for this year's share of all three.
    const band = small ? 'small' : over ? 'main' : 'between', relief = band !== 'between' ? 0 : Number(half(BigInt(r.fraction[0]) * BigInt(n) * BigInt(profit) * -against(r.upper), BigInt(r.fraction[1]) * BigInt(base * sharers) * BigInt(days) * BigInt(all)));
    const rate = small ? r.small : r.main;
    out.push({ year, days: n, profit: mine, band, rate, tax: mulDiv(mine, rate, 100), relief, lower: limit(r.lower), upper: limit(r.upper) });
  }
  return out;
}
const half = (n: bigint, d: bigint): bigint => (n * 2n + d) / (d * 2n);

/** Money lent to somebody who owns part of the company, and what they still owed of it when the period ended. */
export interface Lent { name: string; owed: number; /** The part of that which was lent before the rate went up. */ early: number; back: { on: Day; amount: number; how: 'repaid' | 'released' }[] }
export interface LoanTax { lent: Lent[]; total: number; tax: number; back: number; relief: number; due: number; /** Everything still owed at the end of the period, older loans included. */ owing: number }
/** The day the tax on a period has to be paid by: nine months and a day after it ends. After a month end, that is always the first of a month. */
export const payBy = (to: Day): Day => addMonths(addDays(to, 1), 9);
/** The last day on which paying a loan back still takes the tax away before it is due. */
export const inTime = (to: Day): Day => addDays(payBy(to), -1);
export function loanTax(to: Day, lent: Lent[], owing: number): LoanTax {
  const [old, now] = LOAN_RATES.map((r) => r.rate), both = (a: number, b: number) => half(BigInt(a) * BigInt(old) + BigInt(b) * BigInt(now), 100n);
  const mine = lent.filter((l) => l.owed > 0), rows = mine.map((l) => { const back = Math.min(l.owed, sum(l.back.filter((b) => b.on > to && b.on <= inTime(to)), (b) => b.amount)), first = Math.min(back, l.early); return { l, back, first }; });
  const tax = Number(both(sum(mine, (l) => l.early), sum(mine, (l) => l.owed - l.early))), relief = Number(both(sum(rows, (r) => r.first), sum(rows, (r) => r.back - r.first)));
  return { lent: mine, total: sum(mine, (l) => l.owed), tax, back: sum(rows, (r) => r.back), relief, due: Math.max(0, tax - relief), owing };
}

// The whole computation --------------------------------------------------------------------------

export interface Pools { main: number; special: number }
/** Trading losses of earlier years that haven't been used. The ones from before April 2017 can only be set against the trade. */
export interface Losses { early: number; later: number }
/** One account in the profit. `first` is for accounts longer than a year: how much of it fell in the first twelve months, by its own date. */
export interface Entry extends Detail { kind: Kind; first?: number; /** Why, when HMRC would ask. */ why?: string }
/** Something that isn't a whole account, such as the private part of a bill. */
export interface Extra { kind: Kind; label: string; amount: number; first?: number; why?: string }
export interface Item { label: string; amount: number; why?: string }
export interface TaxIn {
  from: Day; to: Day; accounts: { from: Day; to: Day }; /** Profit before tax in the accounts. */ before: number;
  entries: Entry[]; extras: Extra[];
  bought: Bought[]; sold: Sold[]; pools: Pools; /** How much of the annual investment allowance other companies under the same control have claimed. */ others: number;
  losses: Losses; /** Set this year's loss against other income of the year first. */ use_loss: boolean;
  associated: number; /** Exists mainly to hold investments, so it always pays the main rate. */ holding: boolean;
  lent: Lent[]; owing: number; /** Corporation tax already paid for the period, in pence. */ paid: number;
}
export interface Row { kind: Kind; amount: number; items: Item[] }
export interface Worked {
  from: Day; to: Day; accounts: { from: Day; to: Day }; before: number;
  /** One row for each line of HMRC's layout that has something in it. */
  rows: Row[]; revised: number; /** The part of it that belongs to this period, when the accounts are longer than a year. */ share: number | null;
  /** What the trade sold in this period. Longer accounts are shared out by days, as the profit is. */ turnover: number;
  plant: Allowances; adjusted: number;
  trading: number; loss: number; interest: number; deficit: number; rent: number; gifts: number; exempt: number;
  /** What each part of the income outside the trade was made of. */
  outside: Record<'interest' | 'loan_cost' | 'rent' | 'rent_cost' | 'gifts' | 'dividends', Item[]>;
  losses: Losses; /** How much of earlier losses can be used before the 50% limit comes in. */ allowance: number; early_used: number; deficit_used: number; loss_used: number; later_used: number; gifts_used: number;
  income: number; before_gifts: number; profit: number;
  associated: number; /** The small profits rate or marginal relief was used. */ small: boolean; years: TaxYear[]; tax: number; relief: number; net: number;
  loans: LoanTax; payable: number; paid: number; owed: number; back: number;
  left: { pools: Pools; losses: Losses };
  /** What NewBooks can't work out, in words for whoever is preparing the return. */
  cant: string[];
}

/** The accounting periods HMRC wants returns for. None can be longer than a year, so longer accounts need two. */
export function taxPeriods(from: Day, to: Day): { from: Day; to: Day }[] {
  const end = addDays(addMonths(from, 12), -1);
  return to <= end ? [{ from, to }] : [{ from, to: end }, { from: addDays(end, 1), to }];
}

export function compute(x: TaxIn): Worked {
  const long = taxPeriods(x.accounts.from, x.accounts.to).length > 1, opening = x.from === x.accounts.from, cant: string[] = [];
  const all = [...x.entries.map((e): Extra => ({ kind: e.kind, label: e.name, amount: e.amount, first: e.first, why: e.why })), ...x.extras].filter((i) => rule(i.kind).part && i.amount);
  const shown = (items: Extra[]): Item[] => items.map(({ label, amount, why }) => ({ label, amount, ...(why && { why }) }));
  const rows = (Object.keys(KINDS) as Kind[]).map((kind) => { const items = all.filter((i) => i.kind === kind); return { kind, amount: sum(items, (i) => i.amount), items: shown(items) }; }).filter((r) => r.items.length);
  const part = (n: number) => sum(rows.filter((r) => rule(r.kind).part === n), (r) => r.amount), revised = x.before - part(2) + part(3) + part(4) - part(5);
  // The trade is shared out by days. Interest, rent, dividends and gifts belong to the period they fell in.
  const whole = daysBetween(x.accounts.from, x.accounts.to) + 1, inPeriod = (n: number) => (!long ? n : opening ? mulDiv(n, daysBetween(x.from, x.to) + 1, whole) : n - mulDiv(n, daysBetween(x.accounts.from, x.from), whole)), share = long ? inPeriod(revised) : null;
  const turnover = Math.max(0, inPeriod(sum([...x.entries, ...x.extras].filter((i) => i.kind === 'trade'), (i) => i.amount)));
  const mine = (kind: Kind): Item[] => shown(all.filter((i) => i.kind === kind).map((i) => ({ ...i, amount: !long ? i.amount : opening ? i.first ?? 0 : i.amount - (i.first ?? 0) }))).filter((i) => i.amount);
  const outside = { interest: mine('interest'), loan_cost: mine('loan_cost'), rent: mine('rent'), rent_cost: mine('rent_cost'), gifts: mine('gifts'), dividends: mine('dividends') }, own = (k: keyof typeof outside) => sum(outside[k], (i) => i.amount);

  const plant = allowances(x.from, x.to, x.bought, x.sold, x.pools, x.others), adjusted = (share ?? revised) + plant.charges - plant.total, trading = Math.max(0, adjusted), loss = Math.max(0, -adjusted);
  const loans = own('interest') - own('loan_cost'), interest = Math.max(0, loans), deficit = Math.max(0, -loans), let_ = own('rent') - own('rent_cost'), rent = Math.max(0, let_), gifts = own('gifts'), exempt = own('dividends');
  // A company can use £5 million a year of earlier losses in full, and less for a short period.
  const portion = partOfYear(x.from, x.to), allowance = mulDiv(5_000_000, portion[0], portion[1]);
  const early_used = Math.min(x.losses.early, trading), income = trading - early_used + interest + rent, deficit_used = Math.min(deficit, income), loss_used = x.use_loss ? Math.min(loss, income - deficit_used) : 0;
  // Gifts can't be carried forward and losses can, so losses never use up a profit that gifts could have come off.
  const later_used = Math.min(x.losses.later, Math.max(0, income - deficit_used - loss_used - gifts)), before_gifts = income - deficit_used - loss_used - later_used, gifts_used = Math.min(gifts, before_gifts), profit = before_gifts - gifts_used;
  const years = taxOn(profit, exempt, x.from, x.to, x), tax = sum(years, (y) => y.tax), relief = sum(years, (y) => y.relief), net = tax - relief, lent = loanTax(x.to, x.lent, x.owing), payable = net + lent.due;

  if (let_ < 0) cant.push('Letting property made a loss. NewBooks can\'t work out how a property loss is used.');
  if (deficit > income) cant.push('The interest that isn\'t a cost of the trade is more than all of the company\'s income. NewBooks can\'t carry the rest to another year.');
  if (plant.over) cant.push(`More was spent on equipment than the £${plant.limit.toLocaleString('en-GB')} that can be claimed in one go. NewBooks doesn't work out the other first-year allowances.`);
  for (const s of plant.sold) if (s.got > s.cost) cant.push(`${s.name} was sold for more than it cost. There may be a capital gain, which NewBooks doesn't work out.`);
  if (early_used + later_used > allowance) cant.push(`More than £${allowance.toLocaleString('en-GB')} of earlier losses would be used. NewBooks doesn't work out the limit on them.`);
  if (x.holding) cant.push('A company that exists mainly to hold investments claims its costs as expenses of management, not as costs of a trade. NewBooks doesn\'t work that out.');
  if (x.from < CT_RATES[0].from) cant.push(`NewBooks has the tax rules from ${longDate(CT_RATES[0].from)}. A period that began before then has to be done elsewhere.`);
  if (x.to > CT_CHECKED_TO) cant.push(`NewBooks has the tax rules up to ${longDate(CT_CHECKED_TO)}, and this period goes past that. It has to be updated before the return can be finished.`);
  return {
    from: x.from, to: x.to, accounts: x.accounts, before: x.before, rows, revised, share, turnover, plant, adjusted, trading, loss, interest, deficit, rent, gifts, exempt,
    outside, losses: x.losses, allowance, early_used, deficit_used, loss_used, later_used, gifts_used, income, before_gifts, profit,
    associated: x.associated, small: profit > 0 && years.some((y) => y.band !== 'main'), years, tax, relief, net,
    loans: lent, payable, paid: x.paid, owed: Math.max(0, payable - x.paid), back: Math.max(0, x.paid - payable),
    left: { pools: { main: plant.main.end, special: plant.special.end }, losses: { early: x.losses.early - early_used, later: x.losses.later - later_used + loss - loss_used } }, cant,
  };
}
