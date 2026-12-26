import type { Pick, StockPick } from '@/components/lines';
import { Ctx, ROLES, Role, allowed, hasModule } from './context';

const GROUP: Record<string, string> = { income: 'Income', expense: 'Costs', asset: 'Things owned and amounts due in', liability: 'Amounts owed', equity: 'Capital and reserves' };
/** Accounts that make sense for a job, so nobody has to pick from the whole chart. Finance sees codes. Everyone else sees names. */
export async function accountsFor(c: Ctx, job: 'buying' | 'selling' | 'coding' | 'all'): Promise<Pick[]> {
  // The accounts that stock keeps for itself aren't ones to choose.
  const where = { buying: "((type = 'expense' and fs_line not in ('depreciation','tax')) or ct_treatment = 'capital') and (control is null or control not like 'stock%')", selling: "type = 'income' and control is null", coding: "(control is null or control not in ('bank','ap','ar','grni','stock'))", all: 'true' }[job];
  const rows = await c.db.q<{ id: string; code: string; name: string; type: string }>(`select id, code, name, type from accounts where org_id = $1 and active and ${where} order by code`, [c.org.id]);
  const finance = allowed(c, 'ledger.view'), list = rows.map((a) => ({ id: a.id, label: finance ? `${a.code} ${a.name}` : a.name, group: a.type === 'asset' && job === 'buying' ? 'Equipment kept for years' : GROUP[a.type] }));
  return job === 'buying' ? [...list.filter((a) => a.group === 'Costs'), ...list.filter((a) => a.group !== 'Costs')] : list;
}
const named = (c: Ctx, sql: string, ...p: unknown[]): Promise<Pick[]> => c.db.q<Pick>(sql, [c.org.id, ...p]);
export const departmentList = (c: Ctx) => named(c, 'select id, name as label from departments where org_id = $1 order by name, id');
export const supplierList = (c: Ctx) => named(c, 'select id, name as label from suppliers where org_id = $1 and active order by name, id');
export const customerList = (c: Ctx) => named(c, 'select id, name as label from customers where org_id = $1 and active order by name, id');
/** Items of stock for a line of a request or a sales invoice, with what choosing one fills in. Nothing where stock isn't kept. */
export async function stockList(c: Ctx, job: 'buying' | 'selling'): Promise<StockPick[]> {
  if (!hasModule(c.org, 'stock')) return [];
  const rows = await c.db.q<{ id: string; code: string; name: string; unit: string; on_hand: number; buy_price: number | null; sell_price: number | null; tax_code: string; income_account_id: string | null }>('select id, code, name, unit, on_hand, buy_price, sell_price, tax_code, income_account_id from stock_items where org_id = $1 and active order by code', [c.org.id]);
  const price = (p: number | null) => (p === null ? '' : (p / 100).toFixed(2));
  return rows.map((i) => ({ id: i.id, label: `${i.code} ${i.name}${job === 'selling' ? `, ${Number(i.on_hand.toFixed(3))} held` : ''}`, description: i.name, price: price(job === 'buying' ? i.buy_price : i.sell_price), taxCode: i.tax_code, accountId: job === 'selling' ? i.income_account_id ?? '' : '' }));
}
export const bankList = (c: Ctx) => named(c, 'select b.id, b.name as label from bank_accounts b join accounts a on a.id = b.account_id where b.org_id = $1 order by a.code');
export const fundList = (c: Ctx) => (c.org.modules.includes('education') || c.org.sector !== 'business' ? named(c, "select id, name || case when restricted then ' (restricted)' else '' end as label from funds where org_id = $1 order by name, id") : Promise.resolve([] as Pick[]));
/** Colleagues, without suppliers or visiting auditors. */
export async function people(c: Ctx, roles?: Role[]): Promise<Pick[]> {
  const rows = await c.db.q<{ id: string; name: string; role: Role }>("select u.id, u.name, m.role from memberships m join users u on u.id = m.user_id where m.org_id = $1 and m.active and m.role not in ('supplier','auditor') order by u.name, u.id", [c.org.id]);
  return rows.filter((r) => !roles || roles.includes(r.role)).map((r) => ({ id: r.id, label: roles ? r.name : `${r.name}, ${ROLES[r.role].toLowerCase()}` }));
}
/** What each role is for, in the words shown to whoever gives it to someone. It has to say the same as the permissions in context.ts. */
export const rolePicks = (c: Ctx): { id: Role; label: string; what: string; limit?: string; holds?: boolean; supplier?: boolean }[] => {
  const runsPay = hasModule(c.org, 'payroll'), buys = hasModule(c.org, 'payables'), pay = runsPay || buys ? `The largest ${[buys && 'payment run', runsPay && 'pay run'].filter(Boolean).join(' or ')} they can approve.` : undefined;
  return ([
    { id: 'finance_assistant', what: 'Enters invoices, receipts and bank statements, prepares payment runs and answers suppliers. Can\'t approve payments or journals.' },
    { id: 'management_accountant', what: `Does what a finance assistant does, and works on ${runsPay ? 'payroll, ' : ''}budgets, contracts, assets, tax, management accounts and moving records in.` },
    { id: 'finance_manager', what: `Does what a management accountant does, approves requests, payments, ${runsPay ? 'pay, ' : ''}journals and budgets, closes months and manages settings.`, limit: pay },
    { id: 'finance_director', what: 'Does what a finance manager does, approves the largest requests, and is the only one who can change the access of senior people.', limit: pay },
    { id: 'ceo', what: `Reads all the finance records, and approves requests, payments${runsPay ? ', pay' : ''} and budgets. Can't enter transactions.`, limit: pay },
    { id: 'practice_accountant', what: `For an accountant outside the organisation. Reads all the finance records, drafts journals, and works on ${runsPay ? 'payroll, ' : ''}tax, assets, management accounts, moving records in and answers for auditors.` },
    { id: 'budget_holder', what: 'Asks for things, confirms deliveries, approves their department\'s requests and sees what is left to spend.', limit: 'Requests above this also go to the finance manager.', holds: true },
    { id: 'staff', what: 'Asks for things and confirms deliveries. Sees only their own requests and what their department buys.' },
    { id: 'auditor', what: `Reads all the finance records${runsPay ? ', and everybody\'s pay' : ''}, picks samples and asks for evidence. Can't change anything.` },
    { id: 'supplier', what: 'For someone at a supplier. Sees that supplier\'s own invoices, orders and payments, and nothing else.', supplier: true },
  ] as { id: Role; what: string; limit?: string; holds?: boolean; supplier?: boolean }[]).map((r) => ({ ...r, label: ROLES[r.id] }));
};
