import { Ctx, Forbidden, UserError, allowed, hasModule, still } from '../context';
import { yearOf } from '../domain/ledger';
import { ACCOUNTS } from './accounts';
import { TRADING } from './trading';
import { PAY } from './pay';
import { CONTROL } from './control';
import { Col, Params, Report, Result, Value } from './types';
import { sentence } from './say';
import { lastMonth } from './variance';
import { isDay, showDate } from '@/lib/dates';
import { Sheet, xlsx } from '@/lib/xlsx';
import { toCsv } from '@/lib/csv';

export const REPORTS: Report[] = [...ACCOUNTS, ...TRADING, ...PAY, ...CONTROL];
export const AREAS = [...new Set(REPORTS.map((r) => r.area))];
export const available = (ctx: Ctx): Report[] => REPORTS.filter((r) => allowed(ctx, 'reports.view') && allowed(ctx, r.allow) && (!r.module || hasModule(ctx.org, r.module)) && (!r.sector || r.sector.includes(ctx.org.sector)));
/** What the assistant may read. It never reads payroll, so nobody's pay can end up in an answer, or be sent to Claude. */
export const readable = (ctx: Ctx): Report[] => available(ctx).filter((r) => r.module !== 'payroll');

/** Reports that look back over behaviour need a longer run than one month to say anything. */
export const LONG = ['price-changes', 'payment-performance', 'possible-duplicates', 'bank-detail-changes', 'customer-payment-days', 'work-removed', 'spend-by-supplier', 'spend-without-order', 'quotes', 'sales-by-customer', 'supplier-account', 'customer-account', 'budget-transfers', 'asset-movements', 'paid-in-advance', 'fund-statement', 'cash-movement', 'approvals', 'starters-leavers', 'time-away'];
/** Fills in what wasn't chosen. Reports start with the latest finished month, because part of a month compares badly with a whole one. */
export function params(ctx: Ctx, r: Report, q: Record<string, string | undefined>): Params {
  const m = lastMonth(ctx), pick = (k: string) => (q[k] && /^[0-9a-f-]{36}$/.test(q[k]!) ? q[k]! : null), day = (k: string, d: string) => (q[k] && isDay(q[k]!) ? q[k]! : d);
  const long = LONG.includes(r.id);
  const y = yearOf(ctx, long ? ctx.today : m.to), from = day('from', long ? y.start : m.from), to = day('to', long ? ctx.today : m.to);
  if (from > to) throw new UserError('The first date has to come before the last one.');
  return { from, to, at: day('at', ['aged-creditors', 'aged-debtors', 'corporation-tax', 'hmrc-by-month', 'pay-deductions'].includes(r.id) ? ctx.today : m.to), department: pick('department'), account: pick('account'), supplier: pick('supplier'), customer: pick('customer'), bank: pick('bank') };
}
export const findReport = (ctx: Ctx, id: string): Report => { const r = REPORTS.find((x) => x.id === id); if (!r) throw new UserError('That report does not exist.'); if (!available(ctx).includes(r)) throw new Forbidden('Your role doesn\'t include this report, or its module is switched off.'); return r; };
export const run = (reader: Ctx, id: string, q: Record<string, string | undefined> = {}): Promise<{ report: Report; params: Params; result: Result }> => still(reader, async (ctx) => {
  const report = findReport(ctx, id);
  if (report.usual && !q.from && !q.to) { const u = await report.usual(ctx); q = { ...q, from: u.start, to: u.end }; }
  const p = params(ctx, report, q), result = await report.run(ctx, p);
  // Turning a debit into a credit can leave minus zero, which would print as "-0.00".
  for (const r of result.rows) for (const k in r.cells) if (r.cells[k] === 0) r.cells[k] = 0;
  result.headline ??= sentence(ctx, report, p, result);
  return { report, params: p, result };
});

/** The dates a report covers, in words. */
export const covers = (r: Report, p: Params, today: string): string => (r.needs.includes('range') ? `${showDate(p.from)} to ${showDate(p.to)}` : r.needs.includes('date') ? `At ${showDate(p.at)}` : `As it stands on ${showDate(today)}`);
export function sheet(ctx: Ctx, r: Report, p: Params, x: Result): Sheet {
  const kind = (c: Col): Sheet['cols'][number]['kind'] => ({ money: 'money', qty: 'number', count: 'number', pct: 'percent', date: 'date', text: 'text' } as const)[c.kind ?? 'text'];
  const cells = (v: Record<string, Value>) => x.cols.map((c) => v[c.key] ?? null);
  return { name: r.title, title: `${ctx.org.name}: ${r.title}`, about: [covers(r, p, ctx.today), ...(x.headline ? [x.headline] : [])], cols: x.cols.map((c) => ({ label: c.label, kind: kind(c), width: c.kind && c.kind !== 'text' ? 15 : Math.min(60, Math.max(12, c.label.length + 2, ...x.rows.slice(0, 200).map((w) => String(w.cells[c.key] ?? '').length + 1))) })), rows: [...x.rows.map((w) => ({ cells: cells(w.cells), bold: !!w.style })), ...(x.total ? [{ cells: cells(x.total), bold: true }] : []), ...(x.notes ?? []).map((n) => ({ cells: [n, ...x.cols.slice(1).map(() => null)] }))] };
}
export const asExcel = (ctx: Ctx, r: Report, p: Params, x: Result): Buffer => xlsx([sheet(ctx, r, p, x)]);
/** Plain numbers in pounds, so the file opens cleanly in anything. */
export const asCsv = (x: Result): string => toCsv([x.cols.map((c) => c.label), ...[...x.rows.map((r) => r.cells), ...(x.total ? [x.total] : [])].map((r) => x.cols.map((c) => { const v = r[c.key]; return v === null || v === undefined ? '' : c.kind === 'money' ? (Number(v) / 100).toFixed(2) : c.kind === 'pct' ? Number(v).toFixed(1) : String(v); }))]);
