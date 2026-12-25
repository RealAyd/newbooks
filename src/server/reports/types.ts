import type { Ctx, Module, Org, Permission } from '../context';
import type { Day } from '@/lib/dates';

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
/** Turns query rows into report rows. Anything a column doesn't name stays available for the link. */
export function make<T extends Record<string, any>>(rows: T[], cols: Col[], o: { href?: (r: T) => string | null; total?: string[]; label?: string; notes?: string[]; headline?: string; style?: (r: T) => Row['style'] } = {}): Result {
  const total = o.total && rows.length ? { [cols[0].key]: o.label ?? 'Total', ...Object.fromEntries(o.total.map((k) => [k, rows.reduce((t, r) => t + (Number(r[k]) || 0), 0)])) } : undefined;
  return { cols, rows: rows.map((r) => ({ cells: Object.fromEntries(cols.map((c) => [c.key, r[c.key] ?? null])), href: o.href?.(r) ?? null, style: o.style?.(r) })), total, notes: o.notes, headline: o.headline };
}
