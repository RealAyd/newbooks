import type { Pick, StockPick } from '@/components/lines';
import type { Trade } from '@/components/currency';
import { Ctx, ROLES, Role, allowed, currenciesOf, hasModule } from './context';
import { ratesFrom } from './domain/currencies';
import { HOME, nameOf } from '@/lib/currency';
import { addMonths, startOfMonth } from '@/lib/dates';
import { upper } from '@/lib/words';

const GROUP: Record<string, string> = { income: 'Income', expense: 'Costs', asset: 'Things owned and amounts due in', liability: 'Amounts owed', equity: 'Capital and reserves' };
/** Accounts that make sense for a job, so nobody has to pick from the whole chart. Finance sees codes. Everyone else sees names. */
export async function accountsFor(c: Ctx, job: 'buying' | 'selling' | 'coding' | 'all'): Promise<Pick[]> {
  // The accounts that stock and exchange rates keep for themselves aren't ones to choose.
  const where = { buying: "((type = 'expense' and fs_line not in ('depreciation','tax')) or ct_treatment = 'capital') and (control is null or (control not like 'stock%' and control not like '%exchange'))", selling: "type = 'income' and control is null", coding: "(control is null or control not in ('bank','ap','ar','grni','stock','ap_exchange','ar_exchange'))", all: 'true' }[job];
  const rows = await c.db.q<{ id: string; code: string; name: string; type: string }>(`select id, code, name, type from accounts where org_id = $1 and active and ${where} order by code`, [c.org.id]);
  const finance = allowed(c, 'ledger.view'), list = rows.map((a) => ({ id: a.id, label: finance ? `${a.code} ${a.name}` : a.name, group: a.type === 'asset' && job === 'buying' ? 'Equipment kept for years' : GROUP[a.type] }));
  return job === 'buying' ? [...list.filter((a) => a.group === 'Costs'), ...list.filter((a) => a.group !== 'Costs')] : list;
}
const named = (c: Ctx, sql: string, ...p: unknown[]): Promise<Pick[]> => c.db.q<Pick>(sql, [c.org.id, ...p]);
export const departmentList = (c: Ctx) => named(c, 'select id, name as label from departments where org_id = $1 order by name, id');
export const supplierList = (c: Ctx) => named(c, 'select id, name as label from suppliers where org_id = $1 and active order by name, id');
export const customerList = (c: Ctx) => named(c, 'select id, name as label from customers where org_id = $1 and active order by name, id');
/** What a form needs when somebody is abroad or uses another currency. Undefined when nobody does, so the form says nothing about it. */
export async function trade(c: Ctx, job: 'buying' | 'selling'): Promise<Trade | undefined> {
  const on = currenciesOf(c.org), away = await c.db.q<{ id: string; currency: string; abroad: string | null }>(`select id, currency, abroad from ${job === 'buying' ? 'suppliers' : 'customers'} where org_id = $1 and active and (currency <> $2 or abroad is not null)`, [c.org.id, HOME]);
  if (!on.length && !away.length) return undefined;
  const rates = on.length ? await ratesFrom(c, addMonths(startOfMonth(c.today), -13)) : [];
  return { currencies: currencyList(c), usual: Object.fromEntries(away.map((a) => [a.id, { currency: on.includes(a.currency) ? a.currency : HOME, abroad: a.abroad }])), rates: rates.filter((r) => r.kind === 'use').map((r) => ({ currency: r.currency, from: r.from_day, to: r.to_day, rate: r.rate, hmrc: r.source === 'hmrc' })) };
}
/** The currencies that are switched on, other than pounds. */
export const currencyList = (c: Ctx): Pick[] => currenciesOf(c.org).map((id) => ({ id, label: upper(nameOf(id)) }));
/** Items of stock for a line of a request or a sales invoice, with what choosing one fills in. Nothing where stock isn't kept. */
export async function stockList(c: Ctx, job: 'buying' | 'selling'): Promise<StockPick[]> {
  if (!hasModule(c.org, 'stock')) return [];
  const rows = await c.db.q<{ id: string; code: string; name: string; unit: string; on_hand: number; buy_price: number | null; sell_price: number | null; tax_code: string; income_account_id: string | null }>('select id, code, name, unit, on_hand, buy_price, sell_price, tax_code, income_account_id from stock_items where org_id = $1 and active order by code', [c.org.id]);
  const price = (p: number | null) => (p === null ? '' : (p / 100).toFixed(2));
  return rows.map((i) => ({ id: i.id, label: `${i.code} ${i.name}${job === 'selling' ? `, ${Number(i.on_hand.toFixed(3))} held` : ''}`, description: i.name, price: price(job === 'buying' ? i.buy_price : i.sell_price), taxCode: i.tax_code, accountId: job === 'selling' ? i.income_account_id ?? '' : '' }));
}
export const bankList = (c: Ctx) => c.db.q<Pick & { currency: string }>("select b.id, b.name || case when b.currency = 'GBP' then '' else ' (' || b.currency || ')' end as label, b.currency from bank_accounts b join accounts a on a.id = b.account_id where b.org_id = $1 order by a.code", [c.org.id]);
export const fundList = (c: Ctx) => (c.org.modules.includes('education') || c.org.sector !== 'business' ? named(c, "select id, name || case when restricted then ' (restricted)' else '' end as label from funds where org_id = $1 order by name, id") : Promise.resolve([] as Pick[]));
/** Colleagues, without suppliers or visiting auditors. */
export async function people(c: Ctx, roles?: Role[]): Promise<Pick[]> {
  const rows = await c.db.q<{ id: string; name: string; role: Role }>("select u.id, u.name, m.role from memberships m join users u on u.id = m.user_id where m.org_id = $1 and m.active and m.role not in ('supplier','auditor') order by u.name, u.id", [c.org.id]);
  return rows.filter((r) => !roles || roles.includes(r.role)).map((r) => ({ id: r.id, label: roles ? r.name : `${r.name}, ${ROLES[r.role].toLowerCase()}` }));
}
/** What each role is for, in the words shown to whoever gives it to someone. It has to say the same as the permissions in context.ts. */
export const rolePicks = (c: Ctx): { id: Role; label: string; what: string; limit?: string; holds?: boolean; supplier?: boolean }[] => {
  const runsPay = hasModule(c.org, 'payroll'), buys = hasModule(c.org, 'payables'), pay = runsPay || buys ? `The largest ${[buys && 'payment run', runsPay && 'pay run'].filter(Boolean).join(' or ')} they can approve. Left empty, they can't approve any.` : undefined;
  return ([
    { id: 'finance_assistant', what: 'Enters invoices, receipts and bank statements, prepares payment runs and answers suppliers. Can\'t approve payments or journals.' },
    { id: 'management_accountant', what: `Does what a finance assistant does, and works on ${runsPay ? 'payroll, ' : ''}budgets, contracts, assets, tax, management accounts and moving records in.` },
    { id: 'finance_manager', what: `Does what a management accountant does, approves requests, payments, ${runsPay ? 'pay, ' : ''}journals and budgets, closes months and manages settings.`, limit: pay },
    { id: 'finance_director', what: 'Does what a finance manager does, approves the largest requests, and is the only one who can choose who prepares and who approves payments and pay.', limit: pay },
    { id: 'ceo', what: `Reads all the finance records, and approves requests, payments${runsPay ? ', pay' : ''} and budgets. Can't enter transactions.`, limit: pay },
    { id: 'practice_accountant', what: `For an accountant outside the organisation. Reads all the finance records, drafts journals, and works on ${runsPay ? 'payroll, ' : ''}tax, assets, management accounts, moving records in and answers for auditors.` },
    { id: 'budget_holder', what: 'Asks for things, confirms deliveries, approves their department\'s requests and sees what is left to spend.', limit: 'Requests above this also go to the finance manager. Left empty, all of them do.', holds: true },
    { id: 'staff', what: 'Asks for things and confirms deliveries. Sees only their own requests and what their department buys.' },
    { id: 'auditor', what: `Reads all the finance records${runsPay ? ', and everybody\'s pay' : ''}, picks samples and asks for evidence. Can't change anything.` },
    { id: 'supplier', what: 'For someone at a supplier. Sees that supplier\'s own invoices, orders and payments, and nothing else.', supplier: true },
  ] as { id: Role; what: string; limit?: string; holds?: boolean; supplier?: boolean }[]).map((r) => ({ ...r, label: ROLES[r.id] }));
};
