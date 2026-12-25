import type { Db } from './db/client';
import { Ctx, MODULES, Module, Org, ROLES, Role, UserError, inTx, need } from './context';
import { EFFORT, audit, maybe, one } from './core';
import { createChart, createYear } from './domain/ledger';
import { hashPassword } from './auth';
import { Day, fyOf, today as now } from '@/lib/dates';

export interface NewOrg { name: string; sector: Org['sector']; yearStartMonth: number; vatNumber?: string | null; companyNumber?: string | null; address?: string | null; email?: string | null; modules?: Module[]; settings?: object }
/** A new organisation, ready to use: chart of accounts, two financial years, a bank account and one department. */
export async function createOrganisation(db: Db, o: NewOrg, today: Day = now()): Promise<Org> {
  if (!o.name.trim()) throw new UserError('Enter the organisation\'s name.');
  if (!Number.isInteger(o.yearStartMonth) || o.yearStartMonth < 1 || o.yearStartMonth > 12) throw new UserError('Choose the month the financial year starts.');
  const modules = o.modules ?? (Object.keys(MODULES) as Module[]).filter((m) => m !== 'education' || o.sector === 'academy');
  return db.tx(async (d) => {
    const [org] = await d.q<Org>('insert into organisations (name, sector, year_start_month, vat_number, company_number, modules, settings, address, email) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning *', [o.name.trim(), o.sector, o.yearStartMonth, o.vatNumber || null, o.companyNumber || null, modules, JSON.stringify(o.settings ?? {}), o.address || null, o.email || null]);
    const c = systemCtx(d, org, today);
    await createChart(c);
    const fy = fyOf(today, org.year_start_month);
    for (const y of [fy - 1, fy, fy + 1]) await createYear(c, y);
    for (const [name, code] of [['Current account', '1200'], ['Reserve account', '1210']])
      await d.q('insert into bank_accounts (org_id, name, account_id) select $1, $2, id from accounts where org_id = $1 and code = $3', [org.id, name, code]);
    await d.q("insert into departments (org_id, code, name) values ($1,'GEN','General')", [org.id]);
    await audit(c, 'organisation', org.id, 'created', `${org.name} set up`);
    return org;
  });
}
export const systemCtx = (db: Db, org: Org, today: Day = now()): Ctx => ({ db, org, today, userId: null, userName: 'NewBooks', role: 'finance_director', departmentId: null, supplierId: null, approvalLimit: 0, system: true });

export async function ctxFor(db: Db, orgId: string, userId: string, today: Day = now()): Promise<Ctx | null> {
  const [m] = await db.q('select m.*, u.name as user_name, to_jsonb(o) as org from memberships m join users u on u.id = m.user_id join organisations o on o.id = m.org_id where m.org_id = $1 and m.user_id = $2 and m.active', [orgId, userId]);
  return m ? { db, org: m.org, today, userId, userName: m.user_name, role: m.role, departmentId: m.department_id, supplierId: m.supplier_id, approvalLimit: m.approval_limit } : null;
}

/** New organisations can be created by anyone who can reach NewBooks, unless whoever runs it turns that off. */
export const signUpOpen = (): boolean => process.env.NEWBOOKS_SIGNUP !== 'off';
/** Sets up an organisation with its first person, who can then add everyone else. */
export async function signUp(db: Db, p: { name: string; email: string; password: string } | { userId: string }, o: NewOrg, today: Day = now()): Promise<{ userId: string; orgId: string }> {
  if (!('userId' in p)) {
    if (!signUpOpen()) throw new UserError('New accounts are turned off here. Ask your administrator to add you.');
    if (!p.name.trim()) throw new UserError('Enter your name.');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(p.email.trim())) throw new UserError('Enter a valid email address.');
  }
  const hash = 'userId' in p ? '' : await hashPassword(p.password);
  return db.tx(async (d) => {
    let userId = 'userId' in p ? p.userId : '';
    if (!('userId' in p)) {
      const email = p.email.trim().toLowerCase();
      if ((await d.q('select 1 from users where lower(email) = $1', [email])).length) throw new UserError('That email can\'t be used for a new account. If it\'s yours, sign in and add the organisation from there.');
      [{ id: userId }] = await d.q('insert into users (email, name, password_hash) values ($1,$2,$3) returning id', [email, p.name.trim(), hash]);
    }
    const org = await createOrganisation(d, o, today);
    await d.q("insert into memberships (org_id, user_id, role, approval_limit) values ($1,$2,'finance_director',$3)", [org.id, userId, 100_000_000]);
    await audit(systemCtx(d, org, today), 'user', userId, 'added', 'The person who set up this organisation was given access as finance director');
    return { userId, orgId: org.id };
  });
}

// People -----------------------------------------------------------------------------------------

export interface Member { user_id: string; name: string; email: string; role: Role; department_id: string | null; department: string | null; supplier_id: string | null; approval_limit: number; active: boolean }
export const members = (ctx: Ctx): Promise<Member[]> => ctx.db.q<Member>('select m.*, u.name, u.email, d.name as department from memberships m join users u on u.id = m.user_id left join departments d on d.id = m.department_id where m.org_id = $1 order by u.name', [ctx.org.id]);

export interface MemberIn { name: string; email: string; role: Role; departmentId?: string | null; supplierId?: string | null; approvalLimit?: number; password?: string }
export async function addMember(ctx: Ctx, m: MemberIn): Promise<string> {
  need(ctx, 'settings.manage');
  const email = m.email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new UserError('Enter a valid email address.');
  if (!(m.role in ROLES)) throw new UserError('Choose a role.');
  if (m.role === 'supplier' && !m.supplierId) throw new UserError('Choose which supplier this person belongs to.');
  if (m.role === 'budget_holder' && !m.departmentId) throw new UserError('Choose which department\'s budget this person holds.');
  return inTx(ctx, async (c) => {
    let u = await maybe<{ id: string; name: string }>(c, 'select id, name from users where lower(email) = $1', [email]);
    if (!u) {
      if (!m.name.trim()) throw new UserError('Enter their name.');
      if (!m.password) throw new UserError('Set a first password for them.');
      [u] = await c.db.q('insert into users (email, name, password_hash) values ($1,$2,$3) returning id, name', [email, m.name.trim(), await hashPassword(m.password)]);
    }
    if (await maybe(c, 'select 1 from memberships where org_id = $1 and user_id = $2', [c.org.id, u!.id])) throw new UserError(`${email} already has access.`);
    await c.db.q('insert into memberships (org_id, user_id, role, department_id, supplier_id, approval_limit) values ($1,$2,$3,$4,$5,$6)', [c.org.id, u!.id, m.role, m.departmentId || null, m.role === 'supplier' ? m.supplierId : null, m.approvalLimit ?? 0]);
    if (m.role === 'budget_holder') await c.db.q('update departments set manager_user_id = $3 where org_id = $1 and id = $2 and manager_user_id is null', [c.org.id, m.departmentId, u!.id]);
    await audit(c, 'user', u!.id, 'added', `${u!.name} given access as ${ROLES[m.role].toLowerCase()}`);
    return u!.id;
  });
}
export async function updateMember(ctx: Ctx, userId: string, m: { role: Role; departmentId?: string | null; approvalLimit: number; active: boolean }): Promise<void> {
  need(ctx, 'settings.manage');
  if (!(m.role in ROLES)) throw new UserError('Choose a role.');
  if (!(m.approvalLimit >= 0)) throw new UserError('Enter an approval limit of zero or more.');
  // Otherwise one person could prepare a payment run, raise their own limit and approve it from a second role.
  if (userId === ctx.userId) throw new UserError('You can\'t change your own access. Ask someone else who manages settings.');
  await inTx(ctx, async (c) => {
    const old = await one(c, 'select m.*, u.name from memberships m join users u on u.id = m.user_id where m.org_id = $1 and m.user_id = $2 for update of m', [c.org.id, userId]);
    if (old.role === 'supplier' !== (m.role === 'supplier')) throw new UserError('A supplier login can\'t become a staff login, or the other way round. Add a new person instead.');
    await c.db.q('update memberships set role = $3, department_id = $4, approval_limit = $5, active = $6 where org_id = $1 and user_id = $2', [c.org.id, userId, m.role, m.departmentId || null, m.approvalLimit, m.active]);
    if (!m.active) await c.db.q('delete from sessions where user_id = $1 and org_id = $2', [userId, c.org.id]);
    await audit(c, 'user', userId, m.active ? 'updated' : 'removed', `${old.name}: ${m.active ? `now ${ROLES[m.role].toLowerCase()}, approval limit £${(m.approvalLimit / 100).toLocaleString('en-GB')}` : 'access removed'}`, { was: { role: old.role, limit: old.approval_limit, active: old.active } });
  });
}

// Settings ---------------------------------------------------------------------------------------

export async function saveModules(ctx: Ctx, modules: string[]): Promise<void> {
  need(ctx, 'settings.manage');
  const ok = modules.filter((m): m is Module => m in MODULES);
  await inTx(ctx, async (c) => {
    await c.db.q('update organisations set modules = $2 where id = $1', [c.org.id, ok]);
    await audit(c, 'organisation', c.org.id, 'modules', `Modules in use: ${ok.map((m) => MODULES[m].name).join(', ') || 'core only'}`);
  });
}
/** Merges one set of settings at a time, under a lock, so two people saving at once don't undo each other. */
export async function saveSettings(ctx: Ctx, patch: { directorLimit?: number; priceTolerancePercent?: number; priceTolerancePence?: number; ai?: boolean; hourlyCost?: number; effort?: Record<string, number> }): Promise<void> {
  need(ctx, 'settings.manage');
  for (const [k, v] of Object.entries(patch)) if (typeof v === 'number' && !(v >= 0)) throw new UserError(`${k === 'priceTolerancePercent' ? 'The price tolerance' : 'Each amount'} must be zero or more.`);
  if ((patch.priceTolerancePercent ?? 0) > 25) throw new UserError('A price tolerance above 25% would let real errors through.');
  const effort = patch.effort && Object.fromEntries(Object.entries(patch.effort).filter(([k, v]) => k in EFFORT && Number.isFinite(v) && v >= 0));
  await inTx(ctx, async (c) => {
    const o = await one(c, 'select settings from organisations where id = $1 for update', [c.org.id]);
    const next = { ...o.settings, ...patch, ...(effort ? { effort: { ...(o.settings.effort ?? {}), ...effort } } : {}) };
    await c.db.q('update organisations set settings = $2 where id = $1', [c.org.id, JSON.stringify(next)]);
    await audit(c, 'organisation', c.org.id, 'settings', 'Settings changed', { was: Object.fromEntries(Object.keys(patch).map((k) => [k, o.settings[k] ?? null])), now: patch });
  });
}
export async function saveOrg(ctx: Ctx, o: { name: string; vatNumber: string; companyNumber: string; address: string; email: string }): Promise<void> {
  need(ctx, 'settings.manage');
  if (!o.name.trim()) throw new UserError('Enter the organisation\'s name.');
  await inTx(ctx, async (c) => {
    await c.db.q('update organisations set name = $2, vat_number = $3, company_number = $4, address = $5, email = $6 where id = $1', [c.org.id, o.name.trim(), o.vatNumber.trim() || null, o.companyNumber.trim() || null, o.address.trim() || null, o.email.trim() || null]);
    await audit(c, 'organisation', c.org.id, 'updated', 'Organisation details changed');
  });
}
export async function saveBank(ctx: Ctx, id: string, b: { name: string; sortCode: string; accountNumber: string }): Promise<void> {
  need(ctx, 'settings.manage');
  const sc = b.sortCode.replace(/\D/g, ''), an = b.accountNumber.replace(/\D/g, '');
  if (!b.name.trim()) throw new UserError('Name the account.');
  if ((sc && sc.length !== 6) || (an && an.length !== 8)) throw new UserError('A sort code has six digits and an account number has eight.');
  await inTx(ctx, async (c) => {
    await one(c, 'select id from bank_accounts where org_id = $1 and id = $2 for update', [c.org.id, id]);
    await c.db.q('update bank_accounts set name = $2, sort_code = $3, account_number = $4 where id = $1', [id, b.name.trim(), sc || null, an || null]);
    await audit(c, 'bank_account', id, 'updated', `Details of ${b.name.trim()} changed. Customers are asked to pay into the account shown here.`);
  });
}
export interface Department { id: string; code: string; name: string; manager_user_id: string | null; manager?: string | null }
export const departments = (ctx: Ctx): Promise<Department[]> => ctx.db.q<Department>('select d.*, u.name as manager from departments d left join users u on u.id = d.manager_user_id where d.org_id = $1 order by d.name', [ctx.org.id]);
export async function saveDepartment(ctx: Ctx, d: { code: string; name: string; managerId?: string | null }, id?: string): Promise<string> {
  need(ctx, 'settings.manage');
  if (!d.code.trim() || !d.name.trim()) throw new UserError('Enter a code and a name.');
  return inTx(ctx, async (c) => {
    const code = d.code.trim().toUpperCase();
    if (await maybe(c, 'select 1 from departments where org_id = $1 and code = $2 and id is distinct from $3', [c.org.id, code, id ?? null])) throw new UserError(`The code ${code} is already used.`);
    if (d.managerId) await one(c, 'select 1 from memberships where org_id = $1 and user_id = $2 and active', [c.org.id, d.managerId], 'Choose a budget holder from your own people.');
    const [r] = id ? await c.db.q('update departments set code = $3, name = $4, manager_user_id = $5 where org_id = $1 and id = $2 returning id', [c.org.id, id, code, d.name.trim(), d.managerId || null])
      : await c.db.q('insert into departments (org_id, code, name, manager_user_id) values ($1,$2,$3,$4) returning id', [c.org.id, code, d.name.trim(), d.managerId || null]);
    if (!r) throw new UserError('That department was not found.');
    await audit(c, 'department', r.id, id ? 'updated' : 'created', `${d.name} ${id ? 'updated' : 'added'}`);
    return r.id as string;
  });
}
