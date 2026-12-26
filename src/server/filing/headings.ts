import type { Account, FsLine } from '../domain/ledger';
import { sum } from '@/lib/money';

/**
 * Where each account goes in the yearly accounts. Company law sets out two layouts that matter here: the one for small companies, and a
 * shorter one for micro-entities. One heading per account is enough to make up either of them.
 */
export const HEADINGS = {
  turnover: { name: 'Turnover', of: 'income' }, other_income: { name: 'Other income', of: 'income' }, interest_in: { name: 'Interest received', of: 'income' },
  materials: { name: 'Materials, and goods bought to sell', of: 'expense' }, direct_staff: { name: 'Pay of the people who make or deliver what is sold', of: 'expense' }, direct: { name: 'Other direct costs', of: 'expense' },
  distribution: { name: 'Getting goods to customers', of: 'expense' }, staff: { name: 'Pay, National Insurance and pensions', of: 'expense' }, overheads: { name: 'Overheads', of: 'expense' },
  depreciation: { name: 'Depreciation and amounts written off', of: 'expense' }, interest_out: { name: 'Interest paid', of: 'expense' }, tax: { name: 'Tax on profit', of: 'expense' }, tax_later: { name: 'Deferred tax charge', of: 'expense' },
  capital_unpaid: { name: 'Share capital not paid yet', of: 'asset' }, intangible: { name: 'Goodwill and other intangible assets', of: 'asset' }, tangible: { name: 'Equipment, vehicles and property', of: 'asset' }, investments: { name: 'Investments kept for the long term', of: 'asset' },
  stock: { name: 'Stock', of: 'asset' }, trade_debtors: { name: 'Customers', of: 'asset' }, other_debtors: { name: 'Other amounts owed to the company', of: 'asset' }, prepayments: { name: 'Prepayments and accrued income', of: 'asset' }, cash: { name: 'Cash at bank and in hand', of: 'asset' },
  loans: { name: 'Bank loans and overdrafts, due within a year', of: 'liability' }, trade_creditors: { name: 'Suppliers', of: 'liability' }, tax_due: { name: 'Tax and National Insurance', of: 'liability' }, other_creditors: { name: 'Other amounts owed, due within a year', of: 'liability' }, accruals: { name: 'Accruals and deferred income', of: 'liability' },
  loans_later: { name: 'Bank loans, due after a year', of: 'liability' }, other_later: { name: 'Other amounts owed, due after a year', of: 'liability' }, deferred_tax: { name: 'Deferred tax', of: 'liability' }, provisions: { name: 'Provisions', of: 'liability' },
  share_capital: { name: 'Share capital', of: 'equity' }, share_premium: { name: 'Share premium', of: 'equity' }, revaluation: { name: 'Revaluation reserve', of: 'equity' }, other_reserves: { name: 'Other reserves', of: 'equity' }, retained: { name: 'Profit and loss account', of: 'equity' }, dividends: { name: 'Dividends', of: 'equity' },
} as const satisfies Record<string, { name: string; of: Account['type'] }>;
export type Heading = keyof typeof HEADINGS;
export const isHeading = (h: string): h is Heading => Object.hasOwn(HEADINGS, h);

export type Placed = Pick<Account, 'code' | 'type' | 'control' | 'ct_treatment' | 'heading'> & { fs_line: string };
const BY_CONTROL: Record<string, Heading> = {
  stock: 'stock', ar: 'trade_debtors', prepayments: 'prepayments', bank: 'cash', ap: 'trade_creditors', grni: 'accruals', accruals: 'accruals', deferred: 'accruals',
  vat_out: 'tax_due', vat_in: 'tax_due', vat_hmrc: 'tax_due', paye: 'tax_due', ct_liability: 'tax_due', retained: 'retained', salaries: 'staff', employer_ni: 'staff', employer_pension: 'staff', disposal: 'other_income',
};
const BY_LINE: Record<FsLine, Heading> = {
  turnover: 'turnover', cost_of_sales: 'materials', other_income: 'other_income', staff_costs: 'staff', premises: 'overheads', it: 'overheads', admin: 'overheads', depreciation: 'depreciation', tax: 'tax',
  fixed_assets: 'tangible', stock: 'stock', debtors: 'other_debtors', cash: 'cash', creditors: 'other_creditors', long_term: 'loans_later', provisions: 'provisions', equity: 'other_reserves',
};
/** The heading an account was given, or the usual one for its kind. */
export function headingOf(a: Placed): Heading {
  if (a.heading && isHeading(a.heading) && HEADINGS[a.heading].of === a.type) return a.heading;
  const usual = (a.control ? BY_CONTROL[a.control] : undefined) ?? BY_LINE[a.fs_line as FsLine];
  return HEADINGS[usual].of === a.type ? usual : BY_LINE[a.fs_line as FsLine];
}
/** What an account can be moved to. The two accounts of a fixed asset go together, so only the first of them can be moved. */
export const choicesFor = (type: Account['type']): Heading[] => (Object.keys(HEADINGS) as Heading[]).filter((h) => HEADINGS[h].of === type);

/** An account with what it held: its balance on the last day, or for income and costs what went through it in the period. Debits are positive. */
export interface Held extends Placed { id: string; name: string; amount: number }
export interface Source { id: string; code: string; name: string; amount: number }
export interface Leaf { key: string; heading: Heading; /** Debits are positive. */ amount: number; from: Source[]; asset?: { code: string; name: string; part: 'cost' | 'used' } }

/** HMRC settles VAT as one amount, though the ledger keeps it in three accounts. */
const VAT = ['vat_out', 'vat_in', 'vat_hmrc'];
export const className = (name: string): string => name.replace(/: (cost|depreciation)$/i, '');

/**
 * Puts every account under its heading. A balance can also be on the other side from usual, and then it belongs somewhere else: an
 * overdrawn bank account is money owed, and VAT to be repaid is money due. `soon` is the part of the long-term loans due within a year.
 */
export function place(accounts: Held[], soon = 0): Leaf[] {
  const out = new Map<string, Leaf>();
  const add = (heading: Heading, amount: number, from: Source[], extra: Partial<Leaf> = {}) => {
    const key = extra.key ?? heading, had = out.get(key);
    if (had) { had.amount += amount; had.from.push(...from); } else out.set(key, { key, heading, amount, from: [...from], ...extra });
  };
  const source = (a: Held): Source => ({ id: a.id, code: a.code, name: a.name, amount: a.amount }), vat = accounts.filter((a) => a.control && VAT.includes(a.control));
  // What something cost and how much of it has been used up sit in two accounts, one code after the other.
  const costs = new Map(accounts.filter((a) => a.fs_line === 'fixed_assets' && a.ct_treatment === 'capital').map((a) => [Number(a.code), a]));
  const turn = (h: Heading, amount: number): Heading => {
    if (amount < 0) return h === 'cash' ? 'loans' : ['trade_debtors', 'other_debtors', 'prepayments'].includes(h) ? 'other_creditors' : h;
    return amount > 0 && ['tax_due', 'trade_creditors', 'other_creditors', 'other_later'].includes(h) ? 'other_debtors' : h;
  };
  for (const a of accounts) {
    if (!a.amount || vat.includes(a)) continue;
    if (a.fs_line === 'fixed_assets') {
      const before = a.ct_treatment === 'capital' ? undefined : costs.get(Number(a.code) - 1), first = before ?? a, h = headingOf(first), part = before || a.amount < 0 ? 'used' : 'cost';
      add(h, a.amount, [source(a)], { key: `${h}.${first.code}.${part}`, asset: { code: first.code, name: className(first.name), part } });
    } else if (a.control === 'disposal') add(a.amount > 0 ? 'depreciation' : 'other_income', a.amount, [source(a)]);
    else add(turn(headingOf(a), a.amount), a.amount, [source(a)]);
  }
  const owed = sum(vat, (a) => a.amount);
  if (owed) add(turn('tax_due', owed), owed, vat.filter((a) => a.amount).map(source));
  const later = out.get('loans_later');
  if (soon && later) {
    const part = Math.max(-soon, later.amount);
    if (part < 0) { later.amount -= part; add('loans', part, later.from.map((f) => ({ ...f, amount: part }))); if (!later.amount) out.delete('loans_later'); }
  }
  return [...out.values()].filter((l) => l.amount || l.from.length > 1);
}

/** How many pounds the biggest amount can take up when the rest can't. Years of rounding can leave the signed figures that far from the ledger. */
const SLACK = 5;
/**
 * Whole pounds that add up to `total`. Every amount goes to the pound just above or below it, and the ones nearest to the next pound go up
 * first. Amounts in `fixed` have already been signed, so they stay as they are, unless the ledger has moved too far away from them.
 */
export function toPounds(xs: { key: string; amount: number }[], total: number, fixed: Record<string, number> = {}): Record<string, number> {
  const share = (held: Record<string, number>, slack: number) => {
    const free = xs.filter((x) => !(x.key in held)).map((x) => { const down = Math.floor(x.amount / 100); return { key: x.key, down, over: x.amount - down * 100, size: Math.abs(x.amount) }; });
    const parts = free.filter((f) => f.over), needed = total - sum(Object.values(held), (v) => v) - sum(free, (f) => f.down), up = Math.max(0, Math.min(needed, parts.length)), left = needed - up;
    if (Math.abs(left) > slack || (left && !free.length)) return null;
    const lucky = new Set([...parts].sort((a, b) => b.over - a.over || b.size - a.size || (a.key < b.key ? -1 : 1)).slice(0, up).map((f) => f.key)), biggest = [...free].sort((a, b) => b.size - a.size || (a.key < b.key ? -1 : 1))[0]?.key;
    return { ...held, ...Object.fromEntries(free.map((f) => [f.key, f.down + (lucky.has(f.key) ? 1 : 0) + (f.key === biggest ? left : 0)])) };
  };
  const known = Object.fromEntries(Object.entries(fixed).filter(([k]) => xs.some((x) => x.key === k)));
  return share(known, SLACK) ?? share({}, Infinity) ?? {};
}
