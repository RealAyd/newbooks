import type { Pick } from '@/components/lines';
import { Ctx, ROLES, Role, allowed } from './context';

const GROUP: Record<string, string> = { income: 'Income', expense: 'Costs', asset: 'Things owned and amounts due in', liability: 'Amounts owed', equity: 'Capital and reserves' };
/** Accounts that make sense for a job, so nobody has to pick from the whole chart. Finance sees codes. Everyone else sees names. */
export async function accountsFor(c: Ctx, job: 'buying' | 'selling' | 'coding' | 'all'): Promise<Pick[]> {
  const where = { buying: "((type = 'expense' and fs_line not in ('depreciation','tax')) or ct_treatment = 'capital')", selling: "type = 'income' and control is null", coding: "(control is null or control not in ('bank','ap','ar','grni'))", all: 'true' }[job];
  const rows = await c.db.q<{ id: string; code: string; name: string; type: string }>(`select id, code, name, type from accounts where org_id = $1 and active and ${where} order by code`, [c.org.id]);
  const finance = allowed(c, 'ledger.view'), list = rows.map((a) => ({ id: a.id, label: finance ? `${a.code} ${a.name}` : a.name, group: a.type === 'asset' && job === 'buying' ? 'Equipment kept for years' : GROUP[a.type] }));
  return job === 'buying' ? [...list.filter((a) => a.group === 'Costs'), ...list.filter((a) => a.group !== 'Costs')] : list;
}
const named = (c: Ctx, sql: string, ...p: unknown[]): Promise<Pick[]> => c.db.q<Pick>(sql, [c.org.id, ...p]);
export const departmentList = (c: Ctx) => named(c, 'select id, name as label from departments where org_id = $1 order by name');
export const supplierList = (c: Ctx) => named(c, 'select id, name as label from suppliers where org_id = $1 and active order by name');
export const customerList = (c: Ctx) => named(c, 'select id, name as label from customers where org_id = $1 and active order by name');
export const bankList = (c: Ctx) => named(c, 'select b.id, b.name as label from bank_accounts b join accounts a on a.id = b.account_id where b.org_id = $1 order by a.code');
export const fundList = (c: Ctx) => (c.org.modules.includes('education') || c.org.sector !== 'business' ? named(c, "select id, name || case when restricted then ' (restricted)' else '' end as label from funds where org_id = $1 order by name") : Promise.resolve([] as Pick[]));
/** Colleagues, without suppliers or visiting auditors. */
export async function people(c: Ctx, roles?: Role[]): Promise<Pick[]> {
  const rows = await c.db.q<{ id: string; name: string; role: Role }>("select u.id, u.name, m.role from memberships m join users u on u.id = m.user_id where m.org_id = $1 and m.active and m.role not in ('supplier','auditor') order by u.name", [c.org.id]);
  return rows.filter((r) => !roles || roles.includes(r.role)).map((r) => ({ id: r.id, label: roles ? r.name : `${r.name}, ${ROLES[r.role].toLowerCase()}` }));
}
