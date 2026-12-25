import { Ctx, UserError, still } from '../context';
import { yearOf } from '../domain/ledger';
import { bankAccounts } from '../domain/banking';
import { LONG, available, run, sheet } from './index';
import type { Report } from './types';
import { Sheet, xlsx } from '@/lib/xlsx';
import type { Day } from '@/lib/dates';

/** Reports that are usually wanted together, for one month, in one workbook. */
const SETS: { id: string; title: string; what: string; reports: string[] }[] = [
  { id: 'month-end', title: 'Month end', what: 'The statements, and proof that every ledger agrees to its detail', reports: ['profit-and-loss', 'balance-sheet', 'trial-balance', 'control-accounts', 'bank-reconciliation', 'aged-creditors', 'aged-debtors', 'grni', 'paid-in-advance', 'asset-movements', 'manual-journals'] },
  { id: 'budget', title: 'Budget review', what: 'What was spent against what was planned, and why', reports: ['department-costs', 'budget-variance', 'result-variance', 'budget-position', 'budget-transfers', 'year-end-outlook'] },
  { id: 'cash', title: 'Cash and credit control', what: 'What is coming in, what is going out, and who is late', reports: ['cash-forecast', 'cash-movement', 'aged-debtors', 'customer-payment-days', 'chasing', 'disputed-sales', 'aged-creditors'] },
  { id: 'value', title: 'Buying and value for money', what: 'Where the money goes, and where less could be spent', reports: ['spend-by-supplier', 'price-changes', 'quotes', 'spend-without-order', 'contracts-to-reconsider', 'unused-licences', 'possible-duplicates', 'open-orders'] },
  { id: 'year-end', title: 'Year-end accounts', what: 'What an accountant needs to prepare the accounts and the tax return', reports: ['trial-balance', 'profit-and-loss', 'balance-sheet', 'aged-debtors', 'aged-creditors', 'asset-register', 'asset-movements', 'paid-in-advance', 'corporation-tax', 'contract-register', 'manual-journals'] },
  { id: 'audit', title: 'Audit', what: 'Who did what, who approved it, and what was changed', reports: ['trial-balance', 'journals', 'manual-journals', 'approvals', 'access', 'bank-detail-changes', 'possible-duplicates', 'audit-requests'] },
  { id: 'payroll', title: 'Payroll', what: 'What everybody was paid, what changed, and what has to be sent on', reports: ['pay-runs', 'pay-by-person', 'pay-changes', 'pay-cost', 'hmrc-by-month', 'pension-contributions', 'pay-deductions', 'pay-ledger'] },
  { id: 'vat', title: 'VAT return', what: 'The nine boxes, and every document behind them', reports: ['vat-return', 'vat-transactions'] },
  { id: 'funds', title: 'Funds and bursaries', what: 'What each restricted fund received, spent and still holds', reports: ['fund-statement', 'bursaries', 'budget-position'] },
];
export interface SetOf { id: string; title: string; what: string; reports: Report[] }
/** Only the reports a person may see. A set with fewer than two left isn't offered. */
export function sets(ctx: Ctx): SetOf[] {
  const may = new Map(available(ctx).map((r) => [r.id, r]));
  return SETS.filter((s) => s.id !== 'funds' || may.has('fund-statement')).map((s) => ({ ...s, reports: s.reports.map((r) => may.get(r)).filter((r): r is Report => !!r) })).filter((s) => s.reports.length > 1);
}
export async function runSet(reader: Ctx, id: string, month: { start: Day; end: Day }): Promise<{ title: string; data: Buffer }> {
  const s = sets(reader).find((x) => x.id === id);
  if (!s) throw new UserError('That set of reports was not found, or your role doesn\'t include it.');
  const out: Sheet[] = [], year = yearOf(reader, month.end).start;
  // All from one moment, so the sheets agree with each other.
  await still(reader, async (ctx) => {
    for (const r of s.reports) {
      const q = { ...(r.usual ? {} : { from: LONG.includes(r.id) ? year : month.start, to: month.end }), at: month.end };
      if (!r.needs.includes('bank')) { const x = await run(ctx, r.id, q); out.push(sheet(ctx, x.report, x.params, x.result)); continue; }
      for (const b of await bankAccounts(ctx)) { const x = await run(ctx, r.id, { ...q, bank: b.id }); out.push({ ...sheet(ctx, x.report, x.params, x.result), name: b.name, title: `${ctx.org.name}: ${r.title}, ${b.name}` }); }
    }
  });
  return { title: s.title, data: xlsx(out) };
}
