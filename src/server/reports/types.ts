import type { Ctx, Module, Org, Permission } from '../context';
import { type Day, isDay, showDate } from '@/lib/dates';
import { acc, qtyText } from '@/lib/money';

/** Money is in pence. Percentages are plain numbers, so 12.5 means 12.5%. */
export type Kind = 'text' | 'money' | 'qty' | 'pct' | 'date' | 'count';
export interface Col { key: string; label: string; kind?: Kind }
export type Value = string | number | null;
export interface Row { cells: Record<string, Value>; href?: string | null; style?: 'head' | 'total' | 'sub' }
export interface Result { cols: Col[]; rows: Row[]; total?: Record<string, Value>; notes?: string[]; headline?: string }
export type Need = 'range' | 'date' | 'department' | 'account' | 'supplier' | 'customer' | 'bank';
export interface Params { from: Day; to: Day; at: Day; department?: string | null; account?: string | null; supplier?: string | null; customer?: string | null; bank?: string | null }
export interface Report { id: string; area: string; title: string; what: string; needs: Need[]; allow: Permission; module?: Module; sector?: Org['sector'][]; /** The dates to start with, when the usual ones don't suit. */ usual?(ctx: Ctx): Promise<{ start: Day; end: Day }>; run(ctx: Ctx, p: Params): Promise<Result> }

export const col = (key: string, label: string, kind?: Kind): Col => ({ key, label, kind });
/** A value the way it is printed. */
export function shown(v: Value | undefined, kind?: Kind): string {
  if (v === null || v === undefined || v === '') return '';
  // The word "Total" can stand under a column of dates.
  if (typeof v === 'string') return kind === 'date' && isDay(v) ? showDate(v) : v;
  return kind === 'money' ? acc(v) : kind === 'pct' ? `${v.toFixed(1)}%` : kind === 'qty' ? qtyText(v) : v.toLocaleString('en-GB');
}
/** Statements have headings and subtotals between their rows, so their order carries meaning. */
export const isList = (r: Result): boolean => r.rows.length > 1 && !r.rows.some((x) => x.style);
/** Finds and sorts within a list. The total is worked out again for the rows that are left. */
export function narrow(r: Result, q: { find?: string; sort?: string }): Result {
  if (!isList(r)) return r;
  const words = (q.find ?? '').trim().toLowerCase(), by = r.cols.find((c) => c.key === q.sort?.replace(/^-/, '')), down = q.sort?.startsWith('-');
  let rows = words ? r.rows.filter((x) => r.cols.some((c) => shown(x.cells[c.key], c.kind).toLowerCase().includes(words))) : r.rows;
  if (by) rows = [...rows].sort((a, b) => { const x = a.cells[by.key], y = b.cells[by.key]; if (x === y) return 0; if (x === null || x === '') return 1; if (y === null || y === '') return -1; const n = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), 'en-GB', { numeric: true }); return down ? -n : n; });
  const add = (list: Row[], k: string) => list.reduce((t, x) => t + (Number(x.cells[k]) || 0), 0);
  // Only columns that add up are totalled. A percentage or an average can't be.
  const total = r.total && words ? { ...Object.fromEntries(Object.entries(r.total).filter(([k, v]) => typeof v !== 'number' || (!!rows.length && v === add(r.rows, k))).map(([k, v]) => [k, typeof v === 'number' ? add(rows, k) : v])) } : r.total;
  return { ...r, rows, total: rows.length ? total : undefined };
}
/** The longest lists stop here. Whoever reads one has to be told, because it would look complete. */
export const MOST = 2000;
export const cutOff = (rows: unknown[]): string[] => (rows.length >= MOST ? [`Only the latest ${MOST.toLocaleString('en-GB')} are shown. Choose a shorter period to see the rest.`] : []);
/** Turns query rows into report rows. Anything a column doesn't name stays available for the link. */
export function make<T extends Record<string, any>>(rows: T[], cols: Col[], o: { href?: (r: T) => string | null; total?: string[]; label?: string; notes?: string[]; headline?: string; style?: (r: T) => Row['style'] } = {}): Result {
  const total = o.total && rows.length ? { [cols[0].key]: o.label ?? 'Total', ...Object.fromEntries(o.total.map((k) => [k, rows.reduce((t, r) => t + (Number(r[k]) || 0), 0)])) } : undefined;
  return { cols, rows: rows.map((r) => ({ cells: Object.fromEntries(cols.map((c) => [c.key, r[c.key] ?? null])), href: o.href?.(r) ?? null, style: o.style?.(r) })), total, notes: o.notes, headline: o.headline };
}
