/** All money in NewBooks is an integer number of pence. Nothing here ever holds pounds as a float. */
export type Pence = number;

const whole = new Intl.NumberFormat('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const round = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 0 });

export function money(p: Pence, opts: { symbol?: boolean; round?: boolean } = {}): string {
  const { symbol = true, round: r = false } = opts;
  const abs = Math.abs(p);
  const body = r ? round.format(Math.round(abs / 100)) : whole.format(abs / 100);
  const neg = p < 0 && body !== '0';
  return `${neg ? '-' : ''}${symbol ? '£' : ''}${body}`;
}

/** What a customer owes. After a credit note it can be the other way round. */
export const owes = (customer: string, p: Pence): string => (p < 0 ? `${customer} is owed ${money(-p)}` : `${customer} owes ${p ? money(p) : 'nothing'}`);
/** What a supplier is owed, or owes. */
export const isOwed = (supplier: string, p: Pence): string => (p < 0 ? `${supplier} owes you ${money(-p)}` : `${supplier} is owed ${p ? money(p) : 'nothing'}`);

/** Accounting style: brackets for negatives, no symbol. Used in statements and tables. */
export function acc(p: Pence, r = false): string {
  if (p === 0) return '–';
  const s = money(Math.abs(p), { symbol: false, round: r });
  return p < 0 ? `(${s})` : s;
}

/** Parses "1,234.56", "£1234.5", "(12.00)" or "-3". Returns null for anything it cannot read exactly. */
export function parseMoney(input: unknown): Pence | null {
  if (typeof input === 'number') return Number.isFinite(input) ? toPence(String(input)) : null;
  if (typeof input !== 'string') return null;
  let s = input.trim().replace(/[£,\s]/g, '');
  if (!s) return null;
  let sign = 1;
  if (/^\(.*\)$/.test(s)) { sign = -1; s = s.slice(1, -1); }
  if (s.endsWith('-')) { sign = -1; s = s.slice(0, -1); }
  const v = toPence(s);
  return v === null ? null : sign * v || 0;
}

function toPence(s: string): Pence | null {
  const m = /^([+-]?)(\d*)(?:\.(\d*))?$/.exec(s);
  if (!m || (!m[2] && !m[3])) return null;
  const frac = (m[3] ?? '').padEnd(2, '0');
  if (/[1-9]/.test(frac.slice(2))) return null; // Never silently drop part of a penny.
  const v = Number(m[2] || '0') * 100 + Number(frac.slice(0, 2));
  if (!Number.isSafeInteger(v)) return null;
  return m[1] === '-' ? -v : v;
}

/** quantity (up to 3 decimals) x unit price, rounded half away from zero to the penny. */
export function lineTotal(qty: number, unit: Pence): Pence {
  const milli = Math.round(qty * 1000);
  return divRound(BigInt(milli) * BigInt(unit), 1000n);
}

/** Basis points of an amount: 20% = 2000. */
export function bp(amount: Pence, basisPoints: number): Pence {
  return divRound(BigInt(amount) * BigInt(basisPoints), 10000n);
}

/** a x b / c without floating point. */
export function mulDiv(a: number, b: number, c: number): number {
  return divRound(BigInt(a) * BigInt(b), BigInt(c));
}

function divRound(n: bigint, d: bigint): number {
  const neg = n < 0n !== d < 0n;
  const an = n < 0n ? -n : n, ad = d < 0n ? -d : d;
  const q = (an * 2n + ad) / (ad * 2n);
  return Number(neg ? -q : q) || 0;
}

/** Splits a total into n parts that add back to exactly the total. */
export function spread(total: Pence, n: number): Pence[] {
  const out: Pence[] = [];
  let done = 0;
  for (let i = 1; i <= n; i++) { const upTo = mulDiv(total, i, n); out.push(upTo - done); done = upTo; }
  return out;
}

export const sum = <T>(xs: readonly T[], f: (x: T) => number): number => xs.reduce((a, x) => a + f(x), 0);
export const pct = (part: number, of: number): number | null => (of === 0 ? null : (part / of) * 100);
export const pctText = (p: number | null, dp = 0): string => (p === null ? 'n/a' : `${p.toFixed(dp)}%`);
/** Hours as people write them, 37.5 or 37:30. Null when it is neither. */
export function parseHours(v: string): number | null { const t = v.trim(), clock = /^(\d{1,3}):([0-5]\d)$/.exec(t); return clock ? +clock[1] + +clock[2] / 60 : /^(\d{1,3}(\.\d*)?|\.\d+)$/.test(t) ? Number(t) : null; }
export const qtyText = (q: number): string => String(Number(q.toFixed(3)));
