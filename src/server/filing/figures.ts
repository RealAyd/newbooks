import { type Detail, detailOf } from './detail';
import { HEADINGS, type Heading, type Held, type Leaf, className, headingOf, place, toPounds } from './headings';
import { type Day, addDays, addMonths, daysBetween, endOfMonth, startOfMonth } from '@/lib/dates';
import { sum } from '@/lib/money';

export type Framework = 'micro' | 'small';
/** Whole pounds, each counted in its own usual direction: income, costs, what is owned and what is owed are all positive. */
export type Amounts = Partial<Record<Heading, number>>;
export interface Move { start: number; added: number; gone: number; end: number }
export interface AssetClass { code: string; name: string; kind: 'tangible' | 'intangible' | 'investments'; cost: Move; used: Move }
export interface Figures {
  from: Day; to: Day; amounts: Amounts;
  /** What the profit and loss account held on the first morning, and what was paid out of it to shareholders. */
  opening: number; dividends: number;
  assets: AssetClass[];
  /** Every account behind the profit. It isn't there for figures copied in from accounts that were made somewhere else. */
  detail?: Detail[];
}

const TAX: Heading[] = ['tax', 'tax_later'];
const way = (h: Heading): 1 | -1 => (['asset', 'expense'].includes(HEADINGS[h].of) ? 1 : -1);
const nought = (n: number): number => n || 0;

export interface YearIn {
  from: Day; to: Day;
  /** Everything the ledger held on the last day, with income and costs only for the period, and earlier profits and dividends in the profit and loss account. */
  held: Held[];
  /** What was sold or scrapped in the period, by account, in pence. */
  gone: Record<string, number>;
  /** The part of the long-term loans that is due within a year, in pence. */
  soon?: number;
  /** What the period began with, in whole pounds: from last year's signed accounts, or from the ledger. */
  opening: number | null; classes: Record<string, { cost: number; used: number }>;
}
/** The year's figures in whole pounds, and the accounts behind each of them in pence. */
export function yearOf(x: YearIn): { figures: Figures; leaves: Leaf[] } {
  const leaves = place(x.held, x.soon), fixed: Record<string, number> = {};
  if (sum(leaves, (l) => l.amount) !== 0) throw new Error('These balances don\'t add up to nothing, so they can\'t be made into accounts.');
  if (x.opening !== null) fixed.retained = nought(-x.opening);
  // Something that didn't move keeps the figure it was signed with, so rounding never makes it look as if a pound was spent.
  for (const l of leaves) if (l.asset) {
    const was = x.classes[l.asset.code], at = was && (l.asset.part === 'cost' ? was.cost : -was.used);
    if (was && Math.abs(l.amount - at * 100) < 100 && !sum(l.from, (f) => x.gone[f.id] ?? 0)) fixed[l.key] = at;
  }
  // The profit before tax is settled first, because the tax is worked out from it. Then the tax, and then everything the company owns and owes.
  const profits = leaves.filter((l) => ['income', 'expense'].includes(HEADINGS[l.heading].of) && !TAX.includes(l.heading)), taxes = leaves.filter((l) => TAX.includes(l.heading)), rest = leaves.filter((l) => !profits.includes(l) && !taxes.includes(l));
  const pounds: Record<string, number> = toPounds(profits, Math.round(sum(profits, (l) => l.amount) / 100));
  for (const l of taxes) pounds[l.key] = Math.round(l.amount / 100);
  Object.assign(pounds, toPounds(rest, -sum(Object.values(pounds), (v) => v), fixed));
  const amounts: Amounts = {}, classes = new Map<string, AssetClass>();
  for (const l of leaves) {
    const v = pounds[l.key];
    amounts[l.heading] = nought((amounts[l.heading] ?? 0) + v * way(l.heading));
    if (!l.asset) continue;
    const was = x.classes[l.asset.code] ?? { cost: 0, used: 0 }, a = classes.get(l.asset.code) ?? { code: l.asset.code, name: l.asset.name, kind: l.heading as AssetClass['kind'], cost: still(was.cost), used: still(was.used) };
    const gone = Math.round(sum(l.from, (f) => x.gone[f.id] ?? 0) / 100), end = l.asset.part === 'cost' ? v : -v, start = l.asset.part === 'cost' ? was.cost : was.used;
    a[l.asset.part] = { start, added: nought(end - start + gone), gone, end: nought(end) };
    classes.set(l.asset.code, a);
  }
  // Everything of one kind can have been sold in the year. It still belongs in the note, because it was there at the start.
  for (const [code, was] of Object.entries(x.classes)) if ((was.cost || was.used) && !classes.has(code)) {
    const a = x.held.find((h) => h.code === code);
    classes.set(code, { code, name: a ? className(a.name) : code, kind: a ? headingOf(a) as AssetClass['kind'] : 'tangible', cost: { start: was.cost, added: 0, gone: was.cost, end: 0 }, used: { start: was.used, added: 0, gone: was.used, end: 0 } });
  }
  const opening = amounts.retained ?? 0, dividends = nought(-(amounts.dividends ?? 0));
  amounts.retained = nought(opening - dividends + totals(amounts).profit);
  delete amounts.dividends;
  return { figures: { from: x.from, to: x.to, amounts, opening, dividends, assets: [...classes.values()].sort((a, b) => (a.code < b.code ? -1 : 1)), detail: detailOf(leaves, pounds, x.held) }, leaves };
}
const still = (n: number): Move => ({ start: n, added: 0, gone: n, end: 0 });

/** Everything the two layouts add up. */
export function totals(a: Amounts) {
  const n = (h: Heading) => a[h] ?? 0;
  const direct = n('materials') + n('direct_staff') + n('direct'), gross = n('turnover') - direct, admin = n('staff') + n('overheads') + n('depreciation'), operating = gross - n('distribution') - admin + n('other_income');
  const before = operating + n('interest_in') - n('interest_out'), tax = n('tax') + n('tax_later'), profit = before - tax;
  const fixed = n('intangible') + n('tangible') + n('investments'), debtors = n('trade_debtors') + n('other_debtors') + n('prepayments'), current = n('stock') + debtors + n('cash');
  const owedSoon = n('loans') + n('trade_creditors') + n('tax_due') + n('other_creditors'), owedLater = n('loans_later') + n('other_later'), provisions = n('provisions') + n('deferred_tax');
  const net = n('capital_unpaid') + fixed + current - owedSoon - n('accruals') - owedLater - provisions;
  const equity = n('share_capital') + n('share_premium') + n('revaluation') + n('other_reserves') + n('retained');
  return { direct, gross, admin, operating, before, tax, profit, fixed, debtors, current, owedSoon, owedLater, provisions, net, equity, /** Everything the company owns, which is one of the tests of its size. */ gross_assets: n('capital_unpaid') + fixed + current };
}
export type Totals = ReturnType<typeof totals>;

/** The lines of last year's accounts that somebody has to copy in when NewBooks didn't make them up. A micro-entity's accounts show fewer. */
export const ASKED: Record<Framework, [Heading, string][]> = {
  micro: [['turnover', 'Turnover'], ['other_income', 'Other income'], ['materials', 'Cost of raw materials and consumables'], ['staff', 'Staff costs'], ['depreciation', 'Depreciation and other amounts written off assets'], ['overheads', 'Other charges'], ['tax', 'Tax'],
    ['capital_unpaid', 'Called up share capital not paid'], ['tangible', 'Fixed assets'], ['cash', 'Current assets'], ['prepayments', 'Prepayments and accrued income'], ['other_creditors', 'Creditors: amounts falling due within one year'], ['loans_later', 'Creditors: amounts falling due after more than one year'], ['provisions', 'Provisions for liabilities'], ['accruals', 'Accruals and deferred income'], ['retained', 'Capital and reserves']],
  small: [['turnover', 'Turnover'], ['materials', 'Cost of sales'], ['distribution', 'Distribution costs'], ['overheads', 'Administrative expenses'], ['other_income', 'Other operating income'], ['interest_in', 'Interest receivable and similar income'], ['interest_out', 'Interest payable and similar expenses'], ['tax', 'Tax on profit'],
    ['capital_unpaid', 'Called up share capital not paid'], ['intangible', 'Intangible assets'], ['tangible', 'Tangible assets'], ['investments', 'Investments'], ['stock', 'Stocks'], ['trade_debtors', 'Debtors: trade'], ['prepayments', 'Debtors: prepayments and accrued income'], ['other_debtors', 'Debtors: other'], ['cash', 'Cash at bank and in hand'],
    ['loans', 'Within one year: bank loans and overdrafts'], ['trade_creditors', 'Within one year: trade creditors'], ['tax_due', 'Within one year: taxation and social security'], ['accruals', 'Within one year: accruals and deferred income'], ['other_creditors', 'Within one year: other creditors'],
    ['loans_later', 'After more than one year: bank loans'], ['other_later', 'After more than one year: other creditors'], ['deferred_tax', 'Deferred tax'], ['provisions', 'Other provisions'], ['share_capital', 'Called up share capital'], ['share_premium', 'Share premium account'], ['revaluation', 'Revaluation reserve'], ['other_reserves', 'Other reserves'], ['retained', 'Profit and loss account']],
};

// The period -------------------------------------------------------------------------------------

/**
 * The first accounts run from the day the company was formed to the end of a financial year. Company law wants them to cover more than six
 * months and no more than eighteen, so a company formed shortly before a year end carries on to the next one.
 */
export function firstEnd(formed: Day, yearEnds: Day): Day {
  let end = yearEnds;
  while (end <= addMonths(formed, 6)) end = endOfMonth(addMonths(startOfMonth(end), 12));
  while (addMonths(formed, 6) < endOfMonth(addMonths(startOfMonth(end), -12))) end = endOfMonth(addMonths(startOfMonth(end), -12));
  return end;
}
export const whole = (from: Day, to: Day): boolean => addDays(addMonths(from, 12), -1) === to;
/** How the period is said in the accounts: a year, or a period with both of its dates. */
export const spanOf = (from: Day, to: Day): 'year' | 'period' => (whole(from, to) ? 'year' : 'period');

// Size -------------------------------------------------------------------------------------------

/** Two of these three have to be met. Checked on GOV.UK on 25 December 2026; the sources are in docs/uk-rules.md. */
export interface Limits { from: Day; micro: [number, number, number]; small: [number, number, number] }
export const LIMITS: Limits[] = [
  { from: '2016-01-01', micro: [632_000, 316_000, 10], small: [10_200_000, 5_100_000, 50] },
  { from: '2025-04-06', micro: [1_000_000, 500_000, 10], small: [15_000_000, 7_500_000, 50] },
];
const limitsAt = (from: Day): Limits => LIMITS.filter((l) => l.from <= from).at(-1) ?? LIMITS[0];
export interface Size { from: Day; to: Day; turnover: number; assets: number; people: number }
/** Whether a year is within the limits that apply to years starting on `at`. The one for turnover is shared out by days when the period isn't a year long. */
export function within(kind: Framework, s: Size, at: Day = s.from): boolean {
  const [turnover, assets, people] = limitsAt(at)[kind], days = daysBetween(s.from, s.to) + 1, most = whole(s.from, s.to) ? turnover : (turnover * days) / 365;
  return [s.turnover <= most, s.assets <= assets, s.people <= people].filter(Boolean).length >= 2;
}
/**
 * Whether a company counts as that size. A first year is judged by itself. After that a company keeps the size it had until it has been
 * the other side of the limits two years running, so one unusual year changes nothing. When the limits change, last year is judged by the
 * new ones as well. `had` is what last year's accounts were made up as, when that is known.
 */
export function counts(kind: Framework, now: Size, then: Size | null, had: boolean | null): boolean {
  if (!then) return within(kind, now);
  const a = within(kind, now), b = within(kind, then, now.from);
  return a === b ? a : b || (had ?? true);
}
export const sizeOf = (f: Figures, people: number): Size => ({ from: f.from, to: f.to, turnover: f.amounts.turnover ?? 0, assets: totals(f.amounts).gross_assets, people });
