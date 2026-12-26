import type { Db } from './db/client';
import { Ctx, MODULES, Module, Org, Permission, ROLES, Role, UserError, asSystem, can, hasModule, inTx, need } from './context';
import { EFFORT, audit, finishTasks, keepsMail, linksFrom, maybe, one, whose } from './core';
import { createChart, createYear } from './domain/ledger';
import { reclaimSince } from './domain/tax';
import { abroadAccount } from './domain/payables';
import { mayUse } from './domain/currencies';
import { isLayout } from './paying/files';
import { HOME, nameOf } from '@/lib/currency';
import { money } from '@/lib/money';
import { choose, hashPassword, lendPassword } from './auth';
import { mark, placeOf, within } from './limits';
import { Day, addDays, fyOf, showDate, today as now } from '@/lib/dates';
import { oneOf } from '@/lib/pick';

/** What has to be right before an organisation can be set up. */
export function sound(o: Pick<NewOrg, 'name' | 'yearStartMonth'>): void {
  if (!o.name.trim()) throw new UserError('Enter the organisation\'s name.');
  if (o.name.trim().length > 200) throw new UserError('Keep the organisation\'s name under 200 characters.');
  if (!Number.isInteger(o.yearStartMonth) || o.yearStartMonth < 1 || o.yearStartMonth > 12) throw new UserError('Choose the month the financial year starts.');
}
export interface NewOrg { name: string; sector: Org['sector']; yearStartMonth: number; vatNumber?: string | null; companyNumber?: string | null; address?: string | null; email?: string | null; modules?: Module[]; settings?: object }
/** A new organisation, ready to use: chart of accounts, two financial years, a bank account and one department. */
export async function createOrganisation(db: Db, o: NewOrg, today: Day = now()): Promise<Org> {
  sound(o);
  // A school has restricted funds and seldom holds stock. A business is the other way round.
  const modules = o.modules ?? (Object.keys(MODULES) as Module[]).filter((m) => (m !== 'education' || o.sector === 'academy') && (m !== 'stock' || o.sector === 'business'));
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
  const [m] = await db.q('select m.*, u.name as user_name, u.temporary, to_jsonb(o) as org from memberships m join users u on u.id = m.user_id join organisations o on o.id = m.org_id where m.org_id = $1 and m.user_id = $2 and m.active', [orgId, userId]);
  return m ? { db, org: m.org, today, userId, userName: m.user_name, temporary: m.temporary, role: m.role, departmentId: m.department_id, supplierId: m.supplier_id, approvalLimit: m.approval_limit } : null;
}

/** New organisations can be created by anyone who can reach NewBooks, unless whoever runs it turns that off. */
export const signUpOpen = (): boolean => process.env.NEWBOOKS_SIGNUP !== 'off';
/** What the person who sets up an organisation can approve, until they choose something else for others. */
export const OWNER_LIMIT = 100_000_000;
const ADDRESS = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** Somebody's name and address as they were typed in. Both can end up in an email, so neither can hold more than one line. */
export function named(p: { name: string; email: string }, whose = 'your'): { name: string; email: string } {
  const name = p.name.replace(/\s+/g, ' ').trim(), email = p.email.trim().toLowerCase();
  if (!name) throw new UserError(`Enter ${whose} name.`);
  if (name.length > 120) throw new UserError('Keep the name under 120 characters.');
  if (!ADDRESS.test(email) || email.length > 200) throw new UserError('Enter a valid email address.');
  return { name, email };
}
/** Why somebody who is signed in can't set up another organisation, or null when they can. */
export async function cantAdd(db: Db, userId: string): Promise<string | null> {
  const [u] = await db.q<{ own: boolean; temporary: boolean; runs: boolean }>(`select password_hash like 'scrypt$%' as own, temporary, exists (select 1 from memberships m join organisations o on o.id = m.org_id
    where m.user_id = u.id and m.active and m.role = 'finance_director' and not coalesce((o.settings->>'demo')::boolean, false) and not coalesce((o.settings->>'trial')::boolean, false)) as runs from users u where id = $1`, [userId]);
  if (!u?.own) return 'You are looking round as one of the demonstration\'s people, who can\'t have an organisation of their own. Sign out, and set one up in your own name.';
  if (u.temporary) return 'Choose your own password first.';
  return signUpOpen() || u.runs ? null : 'New organisations are turned off here. Only the finance director of one that is already here can add another.';
}
/** How many organisations can be set up in a day: by one person who is signed in, and from one place by people who aren't. */
const BY_ONE_PERSON = 20, FROM_ONE_PLACE = 10;
export async function notTooMany(db: Db, by: { userId: string } | { ip: string | null }): Promise<void> {
  const place = 'ip' in by ? placeOf(by.ip) : null, who = 'userId' in by ? `user:${by.userId}` : place && mark('place', place);
  if (who && !(await within(db, who, 'set up', 'userId' in by ? BY_ONE_PERSON : FROM_ONE_PLACE, 'day'))) throw new UserError('Too many organisations have been set up from here today. Try again tomorrow.');
}
/**
 * Sets up an organisation with its first person, who can then ask everyone else to join. `ip` is where somebody who isn't signed in is
 * asking from. `proof` is the hash of the link that was sent to their address, when NewBooks can send one, and it is used up here.
 */
export async function signUp(db: Db, p: { name: string; email: string; password: string; ip?: string | null; proof?: string } | { userId: string }, o: NewOrg, today: Day = now()): Promise<{ userId: string; orgId: string }> {
  if ('userId' in p) {
    const why = await cantAdd(db, p.userId);
    if (why) throw new UserError(why);
  } else {
    if (!signUpOpen()) throw new UserError('New accounts are turned off here. Ask your administrator to add you.');
    p = { ...p, ...named(p) };
  }
  sound(o);
  const hash = 'userId' in p ? '' : await hashPassword(p.password);
  if ('userId' in p || 'ip' in p) await notTooMany(db, 'userId' in p ? { userId: p.userId } : { ip: p.ip ?? null });
  return db.tx(async (d) => {
    let userId = 'userId' in p ? p.userId : '';
    if (!('userId' in p)) {
      if (p.proof && !(await d.q('delete from signups where token_hash = $1 and expires_at > now() returning email', [p.proof])).length) throw new UserError('This link has been used or has run out. Ask for another.');
      const [had] = await d.q<{ id: string; lost: boolean }>("select id, password_hash like 'scrypt$%' and not exists (select 1 from memberships m where m.user_id = u.id and m.active) as lost from users u where lower(email) = $1", [p.email]);
      if (had && !(p.proof && had.lost)) throw new UserError('That email can\'t be used for a new account. If it\'s yours, sign in, and set up the organisation from the page about your account.');
      // Somebody who has lost their access everywhere can't sign in to do that. They have shown that the address is theirs, so the account is too.
      if (had) { userId = had.id; await choose(d, userId, hash, null); } else [{ id: userId }] = await d.q('insert into users (email, name, password_hash) values ($1,$2,$3) returning id', [p.email, p.name, hash]);
    }
    const org = await createOrganisation(d, o, today);
    await d.q("insert into memberships (org_id, user_id, role, approval_limit) values ($1,$2,'finance_director',$3)", [org.id, userId, OWNER_LIMIT]);
    await audit(systemCtx(d, org, today), 'user', userId, 'added', 'The person who set up this organisation was given access as finance director');
    return { userId, orgId: org.id };
  });
}

// People -----------------------------------------------------------------------------------------

export interface Member { user_id: string; name: string; email: string; role: Role; department_id: string | null; department: string | null; supplier_id: string | null; approval_limit: number; active: boolean }
export const members = (ctx: Ctx): Promise<Member[]> => ctx.db.q<Member>('select m.*, u.name, u.email, d.name as department from memberships m join users u on u.id = m.user_id left join departments d on d.id = m.department_id where m.org_id = $1 order by u.name, u.email', [ctx.org.id]);

export interface Access { role: Role; departmentId?: string | null; supplierId?: string | null; approvalLimit?: number }
export interface MemberIn extends Access { name: string; email: string; password?: string }

/** What sends money out, whether to suppliers or to the people on the payroll. One person prepares it and another approves it. */
const PREPARES: Permission[] = ['pay.prepare', 'payroll.run'], APPROVES: Permission[] = ['pay.approve', 'payroll.approve'];
const does = (r: Role, what: Permission[]): boolean => what.some((p) => can(r, p));
const TWO = 'It takes one person to prepare a payment and another to approve it, so only a finance director can choose who they are. Ask one to do this.';
/** The roles somebody may give. Whoever approves payments could otherwise make up a colleague to prepare them. */
export const mayHandOut = (from: Role, to: Role): boolean => from === 'finance_director' || !does(to, [...PREPARES, ...APPROVES]);
/** Whether somebody may change what a person with this role can do. */
export const mayChange = (from: Role, role: Role): boolean => from === 'finance_director' || !does(role, APPROVES);
interface Standing { role: Role; limit: number; active: boolean }
/** Only a finance director can hand out more authority than their own, touch the access of the people at the top, or choose who sends money out. */
function mayGive(ctx: Ctx, now: Standing, was?: Standing): void {
  if (ctx.role === 'finance_director') return;
  const top = (r?: Role) => r === 'finance_director' || r === 'ceo';
  if (top(now.role) || top(was?.role)) throw new UserError(`Only a finance director can ${was ? 'change the access of' : 'add'} a finance director or chief executive.`);
  // Taking access away, or leaving somebody the role they have, gives nobody anything.
  const given = now.active && !(was?.active && was.role === now.role);
  if ((given && !mayHandOut(ctx.role, now.role)) || (was && !mayChange(ctx.role, was.role))) throw new UserError(TWO);
  if (now.limit > Math.max(ctx.approvalLimit, was?.limit ?? 0)) throw new UserError(`You can give a limit up to your own, ${money(ctx.approvalLimit, { round: true })}. Ask a finance director to give a higher one.`);
}
/** Checks that somebody may give this access, and that nothing is missing from it. */
export function mayOffer(ctx: Ctx, m: Access): void {
  need(ctx, 'settings.manage');
  if (!oneOf(ROLES, m.role)) throw new UserError('Choose a role.');
  if (!((m.approvalLimit ?? 0) >= 0)) throw new UserError('Enter an approval limit of zero or more.');
  mayGive(ctx, { role: m.role, limit: m.approvalLimit ?? 0, active: true });
  if (m.role === 'supplier' && !m.supplierId) throw new UserError('Choose which supplier this person belongs to.');
  if (m.role === 'budget_holder' && !m.departmentId) throw new UserError('Choose which department\'s budget this person holds.');
}
/** Lets somebody in. Everything has been checked by now. */
export async function letIn(c: Ctx, userId: string, m: Access): Promise<void> {
  await c.db.q('insert into memberships (org_id, user_id, role, department_id, supplier_id, approval_limit) values ($1,$2,$3,$4,$5,$6)', [c.org.id, userId, m.role, m.role === 'supplier' ? null : m.departmentId || null, m.role === 'supplier' ? m.supplierId : null, m.approvalLimit ?? 0]);
  if (m.role === 'budget_holder') await c.db.q('update departments set manager_user_id = $3 where org_id = $1 and id = $2 and manager_user_id is null', [c.org.id, m.departmentId, userId]);
}
/** Adds somebody at once. The demonstration is made this way, and so are the people in tests. Everybody else is asked to join, because an address that is typed in proves nothing about whose it is. */
export async function addMember(ctx: Ctx, m: MemberIn): Promise<string> {
  mayOffer(ctx, m);
  const email = m.email.trim().toLowerCase();
  if (!ADDRESS.test(email)) throw new UserError('Enter a valid email address.');
  return inTx(ctx, async (c) => {
    let u = await maybe<{ id: string; name: string }>(c, 'select id, name from users where lower(email) = $1', [email]);
    if (!u) {
      if (!m.name.trim()) throw new UserError('Enter their name.');
      if (!m.password) throw new UserError('Set a first password for them.');
      // Whoever adds them knows this password, so it is only good for the first sign-in.
      [u] = await c.db.q('insert into users (email, name, password_hash, temporary) values ($1,$2,$3,true) returning id, name', [email, m.name.trim(), await hashPassword(m.password)]);
    }
    if (await maybe(c, 'select 1 from memberships where org_id = $1 and user_id = $2', [c.org.id, u!.id])) throw new UserError(`${email} already has access.`);
    await letIn(c, u!.id, m);
    await audit(c, 'user', u!.id, 'added', `${u!.name} given access as ${ROLES[m.role].toLowerCase()}`);
    return u!.id;
  });
}
export async function updateMember(ctx: Ctx, userId: string, m: { role: Role; departmentId?: string | null; approvalLimit: number; active: boolean }): Promise<{ handedOver: number }> {
  need(ctx, 'settings.manage');
  if (!oneOf(ROLES, m.role)) throw new UserError('Choose a role.');
  if (!(m.approvalLimit >= 0)) throw new UserError('Enter an approval limit of zero or more.');
  // Otherwise one person could prepare a payment run, raise their own limit and approve it from a second role.
  if (userId === ctx.userId) throw new UserError('You can\'t change your own access. Ask someone else who manages settings.');
  return inTx(ctx, async (c) => {
    const old = await one(c, 'select m.*, u.name from memberships m join users u on u.id = m.user_id where m.org_id = $1 and m.user_id = $2 for update of m', [c.org.id, userId]);
    mayGive(c, { role: m.role, limit: m.approvalLimit, active: m.active }, { role: old.role, limit: old.approval_limit, active: old.active });
    if (m.role === 'budget_holder' && !m.departmentId) throw new UserError('Choose which department\'s budget this person holds.');
    if (old.role === 'supplier' !== (m.role === 'supplier')) throw new UserError('A supplier login can\'t become a staff login, or the other way round. Add a new person instead.');
    await c.db.q('update memberships set role = $3, department_id = $4, approval_limit = $5, active = $6 where org_id = $1 and user_id = $2', [c.org.id, userId, m.role, m.departmentId || null, m.approvalLimit, m.active]);
    if (m.role === 'budget_holder' && m.active) await c.db.q('update departments set manager_user_id = $3 where org_id = $1 and id = $2 and manager_user_id is null', [c.org.id, m.departmentId, userId]);
    if (!m.active) await c.db.q('delete from sessions where user_id = $1 and org_id = $2', [userId, c.org.id]);
    await audit(c, 'user', userId, m.active ? 'updated' : 'removed', `${old.name}: ${m.active ? `now ${ROLES[m.role].toLowerCase()}, approval limit £${(m.approvalLimit / 100).toLocaleString('en-GB')}` : 'access removed'}`, { was: { role: old.role, limit: old.approval_limit, active: old.active } });
    await takeBack(c, userId, old.name, { role: m.role, limit: m.approvalLimit, active: m.active });
    const approves = can(m.role, 'req.approve');
    return { handedOver: m.active && approves ? 0 : await handOver(c, userId, old.name, m.active) };
  });
}
/** What somebody has offered to others goes no further once they couldn't offer it any more. */
async function takeBack(c: Ctx, userId: string, name: string, now: Standing): Promise<void> {
  const may = (i: { role: Role; approval_limit: number }) => now.active && can(now.role, 'settings.manage') && mayHandOut(now.role, i.role) && (now.role === 'finance_director' || i.approval_limit <= now.limit);
  for (const i of await c.db.q<{ id: string; email: string; role: Role; approval_limit: number }>("select id, email, role, approval_limit from invitations where org_id = $1 and invited_by = $2 and status = 'waiting' order by email", [c.org.id, userId])) {
    if (may(i)) continue;
    await c.db.q("update invitations set status = 'withdrawn' where id = $1", [i.id]);
    await audit(c, 'invitation', i.id, 'withdrawn', `The invitation to ${i.email} was withdrawn, because ${name}, who sent it, can't give that access any more`);
  }
}
/** Work left with somebody who has gone, or who can't approve any more, would wait for ever. It moves to whoever can finish it. */
async function handOver(c: Ctx, userId: string, name: string, staying: boolean): Promise<number> {
  const holder = 'select d.manager_user_id from departments d where d.id = x.department_id and d.manager_user_id <> $2';
  await c.db.q('update departments set manager_user_id = null where org_id = $1 and manager_user_id = $2', [c.org.id, userId]);
  await c.db.q("update approvals set approver_id = null, approver_role = 'finance_manager', reason = $3 where org_id = $1 and approver_id = $2 and status = 'waiting'", [c.org.id, userId, `${name} ${staying ? 'can\'t approve any more' : 'no longer has access'}, so finance approves`]);
  if (!staying) {
    await c.db.q(`update purchase_orders x set receiver_id = (${holder}) where x.org_id = $1 and x.receiver_id = $2 and x.status in ('open','part_received')`, [c.org.id, userId]);
    await c.db.q(`update requisitions x set receiver_id = (${holder}) where x.org_id = $1 and x.receiver_id = $2 and x.status in ('draft','submitted','approved')`, [c.org.id, userId]);
    await c.db.q("update tasks t set assignee_id = o.receiver_id, assignee_role = case when o.receiver_id is null then 'finance_assistant' end from purchase_orders o where t.org_id = $1 and t.assignee_id = $2 and t.status = 'open' and t.kind = 'confirm_receipt' and o.id = t.entity_id", [c.org.id, userId]);
  }
  if (!staying) {
    await c.db.q('update contracts set owner_id = null where org_id = $1 and owner_id = $2 and end_date >= $3', [c.org.id, userId, c.today]);
    // What they were told no about goes no further. A supplier who can't be paid still needs somebody to find the right details.
    await c.db.q("update tasks t set status = 'cancelled', done_at = nb_now() where t.org_id = $1 and t.assignee_id = $2 and t.status = 'open' and t.kind = 'turned_down' and not exists (select 1 from suppliers s where s.org_id = t.org_id and s.id = t.entity_id and s.bank_account is null)", [c.org.id, userId]);
  }
  const moved = await c.db.q(`update tasks set assignee_id = null, assignee_role = 'finance_manager' where org_id = $1 and assignee_id = $2 and status = 'open' ${staying ? "and kind like '%approve\\_%'" : ''} returning id`, [c.org.id, userId]);
  if (moved.length) await audit(c, 'user', userId, 'handed over', `${moved.length === 1 ? 'One task' : `${moved.length} tasks`} waiting for ${name} moved to ${await whose(c, 'finance_manager')}`);
  return moved.length;
}
/** For someone who can't sign in. The new password lasts for one sign-in, and then they choose their own. */
export async function setPassword(ctx: Ctx, userId: string, password: string): Promise<void> {
  need(ctx, 'settings.manage');
  if (userId === ctx.userId) throw new UserError('Change your own password on your account page.');
  if (ctx.org.settings?.demo) throw new UserError('People in the demonstration sign in with one click and have no password.');
  if (linksFrom() && !keepsMail(ctx.org)) throw new UserError('Send them a link instead. Then nobody but them ever knows their password.');
  const hash = await hashPassword(password);
  await inTx(ctx, async (c) => {
    const m = await one(c, 'select m.role, u.name from memberships m join users u on u.id = m.user_id where m.org_id = $1 and m.user_id = $2 and m.active for update of u', [c.org.id, userId], 'That person was not found.');
    // Until its owner has used it, whoever chose a password can sign in with it.
    if (!mayHandOut(c.role, m.role)) throw new UserError('Only a finance director can give a new password to somebody who prepares or approves payments or pay.');
    if (await maybe(c, 'select 1 from memberships where user_id = $1 and org_id <> $2', [userId, c.org.id])) throw new UserError(`${m.name} also uses NewBooks for another organisation, so only they can change their password.`);
    await lendPassword(c.db, userId, hash);
    await audit(c, 'user', userId, 'password', `${m.name} given a new password for one sign-in, and signed out everywhere`);
  });
}

// Settings ---------------------------------------------------------------------------------------

export async function saveModules(ctx: Ctx, modules: string[]): Promise<void> {
  need(ctx, 'settings.manage');
  const ok = modules.filter((m): m is Module => !!oneOf(MODULES, m));
  await inTx(ctx, async (c) => {
    // What is held would drop out of sight while the ledger still had it.
    if (!ok.includes('stock') && hasModule(c.org, 'stock') && await maybe(c, 'select 1 from stock_items where org_id = $1 and on_hand > 0 limit 1', [c.org.id])) throw new UserError('Some items are still held in stock. Sell them or write them off before switching Stock off.');
    await c.db.q('update organisations set modules = $2 where id = $1', [c.org.id, ok]);
    await audit(c, 'organisation', c.org.id, 'modules', `Modules in use: ${ok.map((m) => MODULES[m].name).join(', ') || 'core only'}`);
  });
}
/** Merges one set of settings at a time, under a lock, so two people saving at once don't undo each other. */
export async function saveSettings(ctx: Ctx, patch: { directorLimit?: number; priceTolerancePercent?: number; priceTolerancePence?: number; /** The smallest amount for later months that is worth sharing out. */ advanceFrom?: number; /** How many quotes a request needs above an amount, counting the supplier it names. Null for no rule. */ quotes?: { count: number; above: number } | null; /** One person runs everything here. */ alone?: boolean; ai?: boolean; hourlyCost?: number; effort?: Record<string, number> }): Promise<void> {
  need(ctx, 'settings.manage');
  for (const [k, v] of Object.entries(patch)) if (typeof v === 'number' && !(v >= 0)) throw new UserError(`${k === 'priceTolerancePercent' ? 'The price tolerance' : 'Each amount'} must be zero or more.`);
  if ((patch.priceTolerancePercent ?? 0) > 25) throw new UserError('A price tolerance above 25% would let real errors through.');
  if (patch.quotes && !(Number.isInteger(patch.quotes.count) && patch.quotes.count >= 2 && patch.quotes.count <= 5 && patch.quotes.above >= 0)) throw new UserError('Choose from two to five quotes, and an amount of zero or more.');
  const effort = patch.effort && Object.fromEntries(Object.entries(patch.effort).filter(([k, v]) => oneOf(EFFORT, k) && Number.isFinite(v) && v >= 0));
  await inTx(ctx, async (c) => {
    const o = await one(c, 'select settings from organisations where id = $1 for update', [c.org.id]);
    const next = { ...o.settings, ...patch, ...(effort ? { effort: { ...(o.settings.effort ?? {}), ...effort } } : {}) };
    await c.db.q('update organisations set settings = $2 where id = $1', [c.org.id, JSON.stringify(next)]);
    await audit(c, 'organisation', c.org.id, 'settings', 'Settings changed', { was: Object.fromEntries(Object.keys(patch).map((k) => [k, o.settings[k] ?? null])), now: patch });
  });
}
/** "vatFrom" is only needed by someone who registers after they have started here. It decides which invoices count. Leave it out to keep it as it is. */
export async function saveOrg(ctx: Ctx, o: { name: string; vatNumber: string; companyNumber: string; address: string; email: string; vatFrom?: Day | null }): Promise<{ invoices: number; vat: number }> {
  need(ctx, 'settings.manage');
  if (!o.name.trim()) throw new UserError('Enter the organisation\'s name.');
  const number = o.vatNumber.trim() || null;
  return inTx(ctx, async (c) => {
    const was = await one<Org>(c, 'select * from organisations where id = $1 for update', [c.org.id]), { vatFrom: before, vatAdded, vatException, ...rest } = was.settings;
    const from: Day | null = !number ? null : o.vatFrom === undefined ? before ?? null : o.vatFrom;
    if (number && !was.vat_number && !from && (await maybe(c, "select 1 from journals where org_id = $1 and source in ('ap_invoice','ar_invoice') limit 1", [c.org.id]))) throw new UserError('Enter the day your VAT registration began, so that NewBooks knows which invoices count.');
    if (from && from !== before) {
      // Whatever has VAT to declare before the first day has nowhere to go, unless it has been declared already.
      const [{ n }] = await c.db.q<{ n: number }>("select (select count(*) from ar_invoices where org_id = $1 and status <> 'draft' and not opening and vat <> 0 and vat_return_id is null and invoice_date < $2) + (select count(*) from ap_invoices i where i.org_id = $1 and i.status in ('posted','paid') and not i.opening and i.vat_return_id is null and i.invoice_date < $2 and exists (select 1 from ap_invoice_lines l where l.invoice_id = i.id and (l.vat > l.cost_vat or l.reverse_vat > 0))) + (select count(*) from vat_entries e join journals j on j.id = e.journal_id where e.org_id = $1 and e.vat <> 0 and e.vat_return_id is null and j.date < $2) as n", [c.org.id, from]);
      if (n) throw new UserError(`${n} ${n === 1 ? 'invoice or payment' : 'invoices or payments'} dated before ${showDate(from)} ${n === 1 ? 'has' : 'have'} VAT that hasn't been declared or claimed. Finalise everything up to ${showDate(addDays(from, -1))} first, or enter an earlier day.`);
    }
    const settings = { ...rest, ...(vatException && !number ? { vatException } : {}), ...(from ? { vatFrom: from, vatAdded: from === before ? vatAdded : (await one<{ at: string }>(c, 'select nb_now()::text as at', [])).at } : {}) };
    const [org] = await c.db.q<Org>('update organisations set name = $2, vat_number = $3, company_number = $4, address = $5, email = $6, settings = $7 where id = $1 returning *', [c.org.id, o.name.trim(), number, o.companyNumber.trim() || null, o.address.trim() || null, o.email.trim() || null, JSON.stringify(settings)]);
    await audit(c, 'organisation', c.org.id, 'updated', 'Organisation details changed', { was: { vatNumber: was.vat_number, vatFrom: before ?? null }, now: { vatNumber: number, vatFrom: from } });
    if (number) await finishTasks(c, 'register_vat', c.org.id);
    return from && from !== before ? reclaimSince({ ...asSystem(c), org }, from) : { invoices: 0, vat: 0 };
  });
}
/** Changes an account, or adds one with its own place in the ledger. */
export async function saveBank(ctx: Ctx, id: string | null, b: { name: string; sortCode: string; accountNumber: string; /** Only when it is added. What an account holds never changes. */ currency?: string; iban?: string; bic?: string; /** How it makes many payments at once. Left alone when it isn't given. */ pays?: { file: string; asOne: boolean; serviceUser: string } }): Promise<string> {
  need(ctx, 'settings.manage');
  const sc = b.sortCode.replace(/\D/g, ''), an = b.accountNumber.replace(/\D/g, '');
  if (!b.name.trim()) throw new UserError('Name the account.');
  if ((sc && sc.length !== 6) || (an && an.length !== 8)) throw new UserError('A sort code has six digits and an account number has eight.');
  const away = abroadAccount(b.iban, b.bic);
  mayUse(ctx, b.currency || HOME);
  const su = b.pays?.serviceUser.replace(/\D/g, '') ?? '';
  if (b.pays && !isLayout(b.pays.file)) throw new UserError('Choose which file the bank takes.');
  if (su && su.length !== 6) throw new UserError('A Bacs service user number has six digits.');
  if (b.pays?.file === 'bacs' && !su) throw new UserError('A Bacs file needs your service user number, which your bank gives you.');
  if (b.pays && b.pays.file !== 'list' && !(sc && an)) throw new UserError('The bank\'s file says which account pays, so enter the sort code and account number too.');
  return inTx(ctx, async (c) => {
    if (!id) {
      const used = new Set((await c.db.q<{ code: string }>("select code from accounts where org_id = $1 and code between '1200' and '1299'", [c.org.id])).map((a) => a.code)), code = Array.from({ length: 100 }, (_, i) => String(1200 + i)).find((k) => Number(k) % 10 === 0 && !used.has(k)) ?? Array.from({ length: 100 }, (_, i) => String(1200 + i)).find((k) => !used.has(k));
      if (!code) throw new UserError('Every account code from 1200 to 1299 is in use.');
      const [a] = await c.db.q("insert into accounts (org_id, code, name, type, fs_line, control, ct_treatment) values ($1,$2,$3,'asset','cash','bank','allowable') returning id", [c.org.id, code, b.name.trim()]);
      const [n] = await c.db.q('insert into bank_accounts (org_id, name, sort_code, account_number, account_id, currency, iban, bic) values ($1,$2,$3,$4,$5,$6,$7,$8) returning id', [c.org.id, b.name.trim(), sc || null, an || null, a.id, b.currency || HOME, away.iban, away.bic]);
      await audit(c, 'bank_account', n.id, 'added', `${b.name.trim()} added, as ${code} in the ledger${b.currency && b.currency !== HOME ? `, in ${nameOf(b.currency)}` : ''}`);
      return n.id as string;
    }
    const was = await one(c, 'select * from bank_accounts where org_id = $1 and id = $2 for update', [c.org.id, id]);
    await c.db.q('update bank_accounts set name = $2, sort_code = $3, account_number = $4, iban = $5, bic = $6 where id = $1', [id, b.name.trim(), sc || null, an || null, away.iban, away.bic]);
    if (b.pays) await c.db.q('update bank_accounts set pay_file = $2, pay_as_one = $3, service_user = $4 where id = $1', [id, b.pays.file, b.pays.file === 'bacs' || b.pays.asOne, su || null]);
    await c.db.q('update accounts set name = $2 where id = $1 and name = $3', [was.account_id, b.name.trim(), was.name]);
    await audit(c, 'bank_account', id, 'updated', `Details of ${b.name.trim()} changed`, { was: { name: was.name, sortCode: was.sort_code, accountNumber: was.account_number, payFile: was.pay_file, payAsOne: was.pay_as_one, serviceUser: was.service_user } });
    return id;
  });
}
export interface Department { id: string; code: string; name: string; manager_user_id: string | null; manager?: string | null }
export const departments = (ctx: Ctx): Promise<Department[]> => ctx.db.q<Department>('select d.*, u.name as manager from departments d left join users u on u.id = d.manager_user_id where d.org_id = $1 order by d.name, d.id', [ctx.org.id]);
export async function saveDepartment(ctx: Ctx, d: { code: string; name: string; managerId?: string | null }, id?: string): Promise<string> {
  need(ctx, 'settings.manage');
  if (!d.code.trim() || !d.name.trim()) throw new UserError('Enter a code and a name.');
  return inTx(ctx, async (c) => {
    const code = d.code.trim().toUpperCase();
    if (await maybe(c, 'select 1 from departments where org_id = $1 and code = $2 and id is distinct from $3', [c.org.id, code, id ?? null])) throw new UserError(`The code ${code} is already used.`);
    if (d.managerId) {
      const p = await one(c, 'select m.role, u.name from memberships m join users u on u.id = m.user_id where m.org_id = $1 and m.user_id = $2 and m.active', [c.org.id, d.managerId], 'Choose a budget holder from your own people.');
      if (!can(p.role, 'req.approve')) throw new UserError(`${p.name} can't approve requests as ${ROLES[p.role as Role].toLowerCase()}. Make them a budget holder first.`);
    }
    const [r] = id ? await c.db.q('update departments set code = $3, name = $4, manager_user_id = $5 where org_id = $1 and id = $2 returning id', [c.org.id, id, code, d.name.trim(), d.managerId || null])
      : await c.db.q('insert into departments (org_id, code, name, manager_user_id) values ($1,$2,$3,$4) returning id', [c.org.id, code, d.name.trim(), d.managerId || null]);
    if (!r) throw new UserError('That department was not found.');
    await audit(c, 'department', r.id, id ? 'updated' : 'created', `${d.name} ${id ? 'updated' : 'added'}`);
    return r.id as string;
  });
}
