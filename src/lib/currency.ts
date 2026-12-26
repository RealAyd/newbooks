import { mulDiv, money, parseMoney, type Pence } from './money';

/** What the books are kept in. Everything in another currency is kept beside it, never instead of it. */
export const HOME = 'GBP';
interface Kind { /** What several of them are called: "US dollars". */ name: string; /** What goes before an amount. Without one the code does. */ sign?: string; /** False where the currency has no smaller coin. */ coins?: false }
/** The currencies a document can be in. Those with three decimal places are left out, because amounts here are whole hundredths. */
export const CURRENCIES: Record<string, Kind> = {
  GBP: { name: 'pounds', sign: '£' }, EUR: { name: 'euros', sign: '€' }, USD: { name: 'US dollars', sign: 'US$' }, AED: { name: 'UAE dirhams' }, AUD: { name: 'Australian dollars', sign: 'A$' }, BRL: { name: 'Brazilian reais', sign: 'R$' },
  CAD: { name: 'Canadian dollars', sign: 'C$' }, CHF: { name: 'Swiss francs' }, CNY: { name: 'Chinese yuan', sign: 'CN¥' }, CZK: { name: 'Czech koruna' }, DKK: { name: 'Danish kroner' }, HKD: { name: 'Hong Kong dollars', sign: 'HK$' },
  HUF: { name: 'Hungarian forints' }, ILS: { name: 'Israeli shekels', sign: '₪' }, INR: { name: 'Indian rupees', sign: '₹' }, JPY: { name: 'Japanese yen', sign: '¥', coins: false }, KRW: { name: 'South Korean won', sign: '₩', coins: false }, MXN: { name: 'Mexican pesos', sign: 'MX$' },
  MYR: { name: 'Malaysian ringgit' }, NOK: { name: 'Norwegian kroner' }, NZD: { name: 'New Zealand dollars', sign: 'NZ$' }, PHP: { name: 'Philippine pesos', sign: '₱' }, PLN: { name: 'Polish zloty' }, RON: { name: 'Romanian lei' }, SAR: { name: 'Saudi riyals' },
  SEK: { name: 'Swedish kronor' }, SGD: { name: 'Singapore dollars', sign: 'S$' }, THB: { name: 'Thai baht', sign: '฿' }, TRY: { name: 'Turkish lira', sign: '₺' }, TWD: { name: 'Taiwan dollars', sign: 'NT$' }, ZAR: { name: 'South African rand' },
};
export const isCurrency = (c: unknown): c is string => typeof c === 'string' && Object.hasOwn(CURRENCIES, c);
export const nameOf = (c: string): string => CURRENCIES[c]?.name ?? c;

/** An amount in its own currency. Pounds look exactly as they do everywhere else. */
export function cash(amount: number, currency: string = HOME, opts: { symbol?: boolean; round?: boolean } = {}): string {
  if (currency === HOME) return money(amount, opts);
  const k = CURRENCIES[currency], body = money(Math.abs(amount), { symbol: false, round: opts.round || k?.coins === false }), neg = amount < 0 && /[1-9]/.test(body) ? '-' : '';
  return `${neg}${opts.symbol === false ? '' : k?.sign ?? `${currency} `}${body}`;
}
/** Reads what somebody typed or a paper printed, with or without the currency's sign or code. A sign that belongs to another currency can't be read. */
export function amountIn(text: unknown, currency: string = HOME): number | null {
  if (typeof text !== 'string') return parseMoney(text);
  if (currency === HOME) return parseMoney(text);
  let s = text.trim();
  for (const x of [currency, CURRENCIES[currency]?.sign, inDollars(currency) ? '$' : undefined]) if (x) s = s.split(x).join('');
  if (/£/.test(s)) return null;
  return parseMoney(s);
}

const quoted = (s: string): string => s.replace(/[$.*+?^()|[\]\\{}]/g, '\\$&');
/** Any currency's sign or code as a printed amount starts with it. "US$" comes before "$", so that the longer one is found first. */
export const SIGNS = [...new Set([...Object.values(CURRENCIES).flatMap((k) => (k.sign ? [k.sign] : [])), 'US$', 'AU$', 'CA$', '$', ...Object.keys(CURRENCIES)])].sort((a, b) => b.length - a.length).map(quoted).join('|');
/** What a sign or a code on a paper stands for. A plain "$" is several currencies', so it stays as it is until something says whose. */
export function signIs(s: string): string {
  const x = s.toUpperCase();
  return x === '$' ? '$' : x === 'AU$' ? 'AUD' : x === 'CA$' ? 'CAD' : Object.entries(CURRENCIES).find(([c, k]) => c === x || k.sign?.toUpperCase() === x)?.[0] ?? x;
}
/** Whether a currency's own sign is some kind of dollar. */
export const inDollars = (c: string | null | undefined): boolean => !!c && /\$$/.test(CURRENCIES[c]?.sign ?? '');

/** Exact to a millionth, which is more than any published rate has. A rate is how much of the currency £1 buys. */
const exact = (rate: number): number => Math.round(rate * 1_000_000);
export const toPounds = (amount: number, rate: number): Pence => mulDiv(amount, 1_000_000, exact(rate));
export const fromPounds = (pence: Pence, rate: number): number => mulDiv(pence, exact(rate), 1_000_000);
/** What the rate was, from two amounts that were worth the same. */
export const rateFrom = (amount: number, pence: Pence): number => mulDiv(amount, 1_000_000, pence) / 1_000_000;
export const rateText = (rate: number, places = 2): string => { const s = rate.toFixed(6).replace(/0+$/, ''), [a, b = ''] = s.split('.'); return `${a}.${b.padEnd(places, '0')}`; };
export const isRate = (r: unknown): r is number => typeof r === 'number' && Number.isFinite(r) && r >= 0.0001 && r < 100_000_000;

/** Shares a total out over some parts, in proportion, so that the shares add back to exactly the total. */
export function shares(parts: readonly number[], total: number): number[] {
  const whole = parts.reduce((a, b) => a + b, 0);
  if (!whole) return parts.map(() => 0);
  let seen = 0, done = 0;
  return parts.map((p) => { seen += p; const upTo = mulDiv(total, seen, whole), mine = upTo - done; done = upTo; return mine; });
}
/**
 * What part of a document's pounds goes when some of its own currency is settled. The last part takes whatever is left, so nothing
 * is ever left over. Until then a penny stays, so that something still owed is never worth nothing.
 */
export function partOf(d: { total: Pence; inOwn: number; paid: Pence; paidInOwn: number }, amount: number): Pence {
  const done = d.paidInOwn + amount;
  return done >= d.inOwn ? d.total - d.paid : Math.max(0, Math.min(mulDiv(d.total, done, d.inOwn), d.total - 1) - d.paid);
}

/** Anything kept in pounds that may also have its own currency. */
export interface Own { currency?: string | null }
/** An amount of a document in the document's own currency: `own(invoice, 'gross')`. */
export const inOwn = (d: any, k: string): number => d[`fx_${k}`] ?? d[k];
export const own = (d: any, k: string): string => cash(inOwn(d, k), d.currency ?? HOME);
/** The same with the pounds it is in the books at: "US$1,200.00 (£950.00)". */
export const both = (d: any, k: string): string => (foreign(d) ? `${own(d, k)} (${money(d[k])})` : own(d, k));
export const foreign = (d: Own): boolean => !!d.currency && d.currency !== HOME;
/** Totals of things that may be in several currencies: "£120.00 and US$45.00". */
export function totals<T extends Own>(xs: readonly T[], f: (x: T) => number): string {
  const by = new Map<string, number>();
  for (const x of xs) by.set(x.currency ?? HOME, (by.get(x.currency ?? HOME) ?? 0) + f(x));
  const said = [...by].sort(([a], [b]) => Number(b === HOME) - Number(a === HOME) || a.localeCompare(b)).map(([c, n]) => cash(n, c));
  return said.length < 2 ? said[0] ?? money(0) : `${said.slice(0, -1).join(', ')} and ${said.at(-1)}`;
}
