import { Ctx, type Role, UserError, asSystem, can, inTx, need, allowed } from '../context';
import { audit, automated, finishTasks, maybe, nextNumber, one, raiseTask, roleFor, second, sendMessage, signOff, turnedDown, unsend } from '../core';
import { type Line, chosen, control, post, postingDate } from './ledger';
import { position } from './budgets';
import { carry, quotesFor, quotesNeeded, sendOn } from './quotes';
import { alreadyCredited, billedOver, rematch } from './payables';
import { heldOf, received, repriced, stockAccount, takeOff, takingOff, type TakenOff } from './stock';
import { addDays, Day, isDay, showDate } from '@/lib/dates';
import { lineTotal, money, qtyText, sum } from '@/lib/money';
import { TAX, type Position, accruedOn, costOf, costVatRate, isTaxCode, sellOnly, toBill } from './tax-codes';
import { rateOn } from './currencies';
import { HOME, cash, foreign, inOwn, toPounds } from '@/lib/currency';
import { full, listed } from '@/lib/words';

export interface ReqLine { description: string; qty: number; unitPrice: number; taxCode: string; accountId: string; fundId?: string | null; /** An item of stock, when the line is for one. It then goes to the stock account whatever account is given. */ itemId?: string | null }
/** Prices are in the request's own currency. What it takes from the budget is worked out in pounds, at the rate for the day it is asked. */
export interface NewRequisition { currency?: string; title: string; justification?: string; neededBy?: Day | null; departmentId: string; supplierId: string; receiverId?: string | null; lines: ReqLine[]; /** The request this one is a changed version of. Its quotes come with it, and it is withdrawn if it is still open. */ replaces?: string | null }
const DIRECTOR_LIMIT = 2_500_000;

export interface BudgetCheck { accountId: string; account: string; asked: number; available: number; enough: boolean }
/** What is asked for includes any VAT that can't be reclaimed, because the budget has to cover that too. */
export async function checkBudget(ctx: Ctx, departmentId: string, lines: { accountId: string; qty: number; unitPrice: number; taxCode: string }[], exceptRequisition?: string): Promise<BudgetCheck[]> {
  const out: BudgetCheck[] = [];
  for (const accountId of new Set(lines.map((l) => l.accountId))) {
    const a = await one(ctx, 'select code, name, type, vat_blocked from accounts where org_id = $1 and id = $2', [ctx.org.id, accountId], 'Choose an account for every line.');
    const asked = sum(lines.filter((l) => l.accountId === accountId), (l) => costOf(l.qty, l.unitPrice, costVatRate(ctx.org, ctx.today, a.vat_blocked, l.taxCode)));
    const p = await position(ctx, accountId, departmentId, ctx.today, exceptRequisition);
    // Capital purchases have no revenue budget to test, so they always go to finance instead.
    out.push({ accountId, account: `${a.code} ${a.name}`, asked, available: a.type === 'expense' ? p.available : 0, enough: a.type === 'expense' && p.available >= asked });
  }
  return out;
}

export async function createRequisition(ctx: Ctx, r: NewRequisition): Promise<{ id: string; number: string; status: string; /** Quotes still to get before it goes for approval. */ short: number }> {
  need(ctx, 'req.create');
  if (!r.title.trim()) throw new UserError('Give the request a short title.');
  if (!r.lines.length) throw new UserError('Add at least one item.');
  for (const l of r.lines) {
    if (!l.description.trim()) throw new UserError('Every line needs a description.');
    if (!(l.qty > 0) || !Number.isFinite(l.qty)) throw new UserError(`Enter a quantity for ${l.description}.`);
    if (!Number.isSafeInteger(l.unitPrice) || l.unitPrice < 0) throw new UserError(`Enter a unit price for ${l.description}.`);
    if (!isTaxCode(l.taxCode)) throw new UserError('Choose a VAT rate for every line.');
    if (sellOnly(l.taxCode)) throw new UserError(`${TAX[l.taxCode].label} is for things you sell. Choose another VAT rate for ${l.description}.`);
  }
  if (r.neededBy && !isDay(r.neededBy)) throw new UserError('Enter a valid date for when you need it.');
  return inTx(ctx, async (c) => {
    const s = await one(c, 'select name, active from suppliers where org_id = $1 and id = $2', [c.org.id, r.supplierId], 'Choose a supplier.');
    if (!s.active) throw new UserError(`${s.name} is no longer an active supplier.`);
    const dept = await one(c, 'select * from departments where org_id = $1 and id = $2', [c.org.id, r.departmentId], 'Choose a department.');
    // A line for an item of stock goes to the stock account, and only such a line can.
    const kept = r.lines.some((l) => l.itemId) ? await stockAccount(c, 'stock') : await maybe<{ id: string; code: string; name: string }>(c, "select id, code, name from accounts where org_id = $1 and control = 'stock'", [c.org.id]);
    for (const l of r.lines) {
      if (l.itemId) { await one(c, 'select 1 from stock_items where org_id = $1 and id = $2 and active', [c.org.id, l.itemId], `${l.description} isn't an item that is kept in stock.`); l.accountId = kept!.id; }
      else if (kept && l.accountId === kept.id) throw new UserError(`${kept.code} ${kept.name} is only for items that are kept in stock. Choose the item for ${l.description}, or another account.`);
      else await chosen(c, l.accountId, `Choose an account for ${l.description}.`);
    }
    const cur = r.currency || HOME, fx = await rateOn(c, cur, c.today), lines = r.lines.map((l) => ({ ...l, unitPrice: fx ? toPounds(l.unitPrice, fx) : l.unitPrice, own: fx ? l.unitPrice : null }));
    const checks = await checkBudget(c, r.departmentId, lines);
    const over = checks.some((k) => !k.enough);
    const number = await nextNumber(c, 'requisition');
    const [row] = await c.db.q(
      `insert into requisitions (org_id, number, title, justification, date, needed_by, requester_id, receiver_id, department_id, supplier_id, status, over_budget, currency, rate)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'submitted',$11,$12,$13) returning id`,
      [c.org.id, number, r.title.trim(), r.justification ?? null, c.today, r.neededBy ?? null, c.userId, r.receiverId ?? c.userId, r.departmentId, r.supplierId, over, cur, fx]);
    const blocked = new Set((await c.db.q<{ id: string }>('select id from accounts where org_id = $1 and vat_blocked and id = any($2::uuid[])', [c.org.id, r.lines.map((l) => l.accountId)])).map((a) => a.id));
    let n = 0, total = 0;
    for (const l of lines) {
      const rate = costVatRate(c.org, c.today, blocked.has(l.accountId), l.taxCode);
      total += costOf(l.qty, l.unitPrice, rate);
      await c.db.q('insert into requisition_lines (org_id, requisition_id, line_no, description, qty, unit_price, tax_code, account_id, fund_id, cost_vat_rate, item_id, fx_unit_price) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)', [c.org.id, row.id, ++n, l.description.trim(), l.qty, l.unitPrice, l.taxCode, l.accountId, l.fundId || null, rate, l.itemId || null, l.own]);
    }
    await c.db.q('update requisitions set quotes_needed = $2 where id = $1', [row.id, quotesNeeded(c.org, total)]);
    await audit(c, 'requisition', row.id, 'submitted', `${number} submitted for ${money(total)}${fx ? ` (${cash(sum(r.lines, (l) => lineTotal(l.qty, l.unitPrice)), cur)} before VAT)` : ''}: ${r.title}`);
    const sys = asSystem(c);
    await audit(sys, 'requisition', row.id, 'budget_checked', over
      ? `Budget check: ${checks.filter((k) => !k.enough).map((k) => `${k.account} has ${money(k.available)} left against ${money(k.asked)} requested`).join('; ')}. Sent to finance as well.`
      : `Budget check passed. ${checks.map((k) => `${k.account}: ${money(k.available)} left before this request`).join('; ')}.`, { checks });
    await automated(sys, 'budget_check', 'requisition', row.id);
    await route(sys, row.id, total, over, dept, c.userId!);
    if (r.replaces) await carry(c, r.replaces, { id: row.id, number, supplierId: r.supplierId });
    return { id: row.id, number, status: 'submitted', short: (await sendOn(c, row.id)).short };
  });
}

/** Who needs to approve, and why. Written down as steps so the reason is visible to everyone. */
async function route(ctx: Ctx, id: string, total: number, over: boolean, dept: any, requester: string): Promise<void> {
  let steps: { approver?: string; role?: Role; reason: string }[] = [];
  const holder = dept.manager_user_id ? await maybe(ctx, 'select user_id, role, approval_limit from memberships where org_id = $1 and user_id = $2 and active', [ctx.org.id, dept.manager_user_id]) : null, mgr = holder && can(holder.role, 'req.approve') ? holder : null;
  const ownRequest = mgr?.user_id === requester;
  if (mgr && !ownRequest) steps.push({ approver: mgr.user_id, reason: `${dept.name} budget holder` });
  if (!mgr || ownRequest) steps.push({ role: 'finance_manager', reason: ownRequest ? 'Requested by the budget holder, so finance approves' : `${dept.name} has no budget holder` });
  else if (over) steps.push({ role: 'finance_manager', reason: 'More than the budget available' });
  else if (total > mgr.approval_limit) steps.push({ role: 'finance_manager', reason: `Above the budget holder's ${money(mgr.approval_limit, { round: true })} limit` });
  const dl = Number(ctx.org.settings?.directorLimit ?? DIRECTOR_LIMIT);
  if (total > dl) steps.push({ role: 'finance_director', reason: `Above ${money(dl, { round: true })}` });
  // A step that nobody but the person asking could take is passed over, as long as somebody else still decides.
  let able = await Promise.all(steps.map(async (s) => !s.role || !!(await roleFor(ctx, s.role, [requester], 'req.approve'))));
  if (!able.includes(true)) {
    await signOff(ctx, 'req.approve', requester, 'Someone else needs to approve a request.');
    steps = [{ approver: requester, reason: 'Nobody else can approve it' }]; able = [true];
  }
  for (const [i, s] of steps.entries()) await ctx.db.q('insert into approvals (org_id, entity_type, entity_id, step, reason, approver_id, approver_role, status, comment) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)', [ctx.org.id, 'requisition', id, i + 1, s.reason, s.approver ?? null, s.role ?? null, able[i] ? 'waiting' : 'skipped', able[i] ? null : 'Nobody but the person asking could decide this step']);
}
export interface Step { id: string; step: number; reason: string; approver_id: string | null; approver_role: Role | null; status: 'waiting' | 'approved' | 'rejected' | 'skipped'; decided_by: string | null }
const stepsOf = (ctx: Ctx, id: string): Promise<Step[]> => ctx.db.q<Step>("select * from approvals where org_id = $1 and entity_type = 'requisition' and entity_id = $2 order by step", [ctx.org.id, id]);
/** The role that can take a step now. It may not be the one it was meant for, because nobody approves their own request or decides twice. */
const nextRole = (ctx: Ctx, s: Step, steps: Step[], requester: string): Promise<Role | null> => roleFor(ctx, s.approver_role!, [requester, ...steps.map((x) => x.decided_by)], 'req.approve');
export const askedOf = async (ctx: Ctx, s: Step, steps: Step[], requester: string): Promise<Role | null> => (await nextRole(ctx, s, steps, requester)) ?? roleFor(ctx, s.approver_role!, [], 'req.approve');
/** Puts the request on the list of whoever has the next step. False when every step is done. */
export async function askNext(ctx: Ctx, id: string): Promise<boolean> {
  const steps = await stepsOf(ctx, id), next = steps.find((s) => s.status === 'waiting');
  if (!next) return false;
  const r = await one(ctx, 'select r.number, r.title, r.requester_id, u.name, (select sum(nb_cost(qty, unit_price, cost_vat_rate)) from requisition_lines where requisition_id = r.id) as total from requisitions r join users u on u.id = r.requester_id where r.org_id = $1 and r.id = $2', [ctx.org.id, id]);
  await raiseTask(ctx, { kind: 'approve_requisition', title: `Approve ${r.number}: ${r.title}`, detail: `${money(r.total ?? 0)} requested by ${r.name}.${/budget holder$/.test(next.reason) ? '' : ` ${next.reason}.`}`, entity: 'requisition', entityId: id, assignee: next.approver_id, role: next.approver_role, not: [r.requester_id, ...steps.map((s) => s.decided_by)], due: addDays(ctx.today, 2) });
  return true;
}

/** A person outside finance sees what they asked for, what they receive, and what their department buys. */
export const OWN = "(r.requester_id = $2 or r.receiver_id = $2 or r.department_id = $3 or exists (select 1 from departments m where m.id = r.department_id and m.manager_user_id = $2))";
/** The same rule for a list. It always uses $2 and $3, for the person and their department. */
export const scope = (ctx: Ctx): string => (allowed(ctx, 'ap.view') ? '($2::uuid is not null or $3::uuid is null)' : OWN);
export async function mayOpen(ctx: Ctx, type: 'requisition' | 'po', id: string): Promise<boolean> {
  need(ctx, 'purchasing.view');
  if (allowed(ctx, 'ap.view')) return true;
  const own = type === 'requisition' ? 'select 1 from requisitions r where r.org_id = $1 and r.id = $4' : 'select 1 from purchase_orders o join requisitions r on r.id = o.requisition_id where o.org_id = $1 and o.id = $4';
  return !!(await maybe(ctx, `${own} and ${OWN}`, [ctx.org.id, ctx.userId, ctx.departmentId, id]))
    || (type === 'po' && !!(await maybe(ctx, 'select 1 from purchase_orders where org_id = $1 and id = $2 and (receiver_id = $3 or department_id = $4)', [ctx.org.id, id, ctx.userId, ctx.departmentId])));
}
/** The person who asked can change their mind until it has been approved. The budget it held is released. */
export async function withdraw(ctx: Ctx, id: string): Promise<void> {
  need(ctx, 'req.create');
  await inTx(ctx, async (c) => {
    const r = await one(c, 'select * from requisitions where org_id = $1 and id = $2 for update', [c.org.id, id]);
    if (r.requester_id !== c.userId) throw new UserError('Only the person who asked can withdraw a request.');
    if (!['draft', 'submitted'].includes(r.status)) throw new UserError(`${r.number} has already been ${r.status === 'rejected' ? 'declined' : r.status}.`);
    await withdrawn(c, r, `${r.number} withdrawn by the person who asked`);
  });
}
export async function withdrawn(ctx: Ctx, r: { id: string }, summary: string): Promise<void> {
  await ctx.db.q("update requisitions set status = 'cancelled' where id = $1", [r.id]);
  await ctx.db.q("update approvals set status = 'skipped' where org_id = $1 and entity_type = 'requisition' and entity_id = $2 and status = 'waiting'", [ctx.org.id, r.id]);
  await finishTasks(ctx, 'approve_requisition', r.id, 'cancelled'); await decided(ctx, r.id, 'cancelled');
  await audit(ctx, 'requisition', r.id, 'withdrawn', summary);
}
/** Nobody has to gather prices for something that is settled. */
async function decided(ctx: Ctx, id: string, how: 'done' | 'cancelled'): Promise<void> { await finishTasks(ctx, ['get_quotes', 'enter_quote'], id, how); await unsend(ctx, 'quote_request', id); }

export async function canDecide(ctx: Ctx, requisitionId: string): Promise<{ ok: boolean; why?: string; step?: Step }> {
  const r = await one(ctx, 'select * from requisitions where org_id = $1 and id = $2', [ctx.org.id, requisitionId]);
  if (r.status !== 'submitted') return { ok: false };
  const steps = await stepsOf(ctx, requisitionId);
  const step = steps.find((s) => s.status === 'waiting');
  if (!step) return { ok: false };
  const mine = step.approver_id ? step.approver_id === ctx.userId : step.approver_role === ctx.role || (step.approver_role === 'finance_manager' && ctx.role === 'finance_director') || (await askedOf(ctx, step, steps, r.requester_id)) === ctx.role;
  if (!mine || !allowed(ctx, 'req.approve')) return { ok: false, step };
  const alone = await second(ctx, 'req.approve', r.requester_id, 'You raised this request, so someone else needs to approve it.');
  if (!alone.ok) return { ok: false, step, why: alone.why };
  if (steps.some((s) => s.decided_by === ctx.userId)) return { ok: false, step, why: 'You approved an earlier step, so a different person needs to approve this one.' };
  const q = await quotesFor(ctx, requisitionId);
  if (q.short && !q.reason) return { ok: false, step, why: `It needs ${q.needed} quotes and has ${q.has}, so it isn't ready for a decision.` };
  return { ok: true, step, why: alone.why };
}

export async function decideRequisition(ctx: Ctx, id: string, approve: boolean, comment = ''): Promise<{ poId?: string; poNumber?: string }> {
  need(ctx, 'req.approve');
  return inTx(ctx, async (c) => {
    const r = await one(c, 'select * from requisitions where org_id = $1 and id = $2 for update', [c.org.id, id]);
    const d = await canDecide(c, id);
    if (!d.ok || !d.step) throw new UserError(d.why ?? 'This request is not waiting for you.');
    if (!approve && !comment.trim()) throw new UserError('Say why you are turning it down, so the requester knows what to change.');
    // Where the organisation asks for quotes, taking a dearer one is a judgement that somebody has to put into words.
    const q = await quotesFor(c, id);
    if (approve && q.needed && q.cheaper && !comment.trim() && !(await maybe(c, "select 1 from approvals where org_id = $1 and entity_type = 'requisition' and entity_id = $2 and status = 'approved' and comment is not null", [c.org.id, id]))) throw new UserError(`${q.cheaper.company} is ${money(q.saving)} cheaper. Say why ${q.rows[0].company} is the better choice.`);
    await c.db.q('update approvals set status = $2, decided_by = $3, decided_at = nb_now(), comment = $4 where id = $1', [d.step.id, approve ? 'approved' : 'rejected', c.userId, comment || null]);
    const alone = await signOff(c, 'req.approve', r.requester_id, 'You raised this request, so someone else needs to approve it.');
    await audit(c, 'requisition', id, approve ? 'approved' : 'rejected', `${r.number} ${approve ? `approved${alone}` : 'turned down'}${comment ? `: ${comment}` : ''}`);
    await finishTasks(c, 'approve_requisition', id);
    const sys = asSystem(c);
    if (!approve) {
      await decided(sys, id, 'cancelled');
      await c.db.q("update requisitions set status = 'rejected' where id = $1", [id]);
      await turnedDown(c, { entity: 'requisition', entityId: id, title: `${r.number} was turned down: ${r.title}`, why: comment, to: r.requester_id });
      return {};
    }
    // A director's approval as finance also counts as the director's own. So does anyone's, when nobody else is left to ask.
    const steps = await stepsOf(c, id);
    for (const s of steps) if (s.status === 'waiting' && s.approver_role && ((d.step.approver_role && s.approver_role === c.role) || !(await nextRole(c, s, steps, r.requester_id)))) await c.db.q("update approvals set status = 'skipped', comment = $2 where id = $1", [s.id, `${c.userName} had already approved it`]);
    if (await askNext(sys, id)) return {};
    await decided(sys, id, 'done');
    await c.db.q("update requisitions set status = 'approved' where id = $1", [id]);
    return raiseOrder(sys, id);
  });
}

async function raiseOrder(ctx: Ctx, requisitionId: string): Promise<{ poId: string; poNumber: string }> {
  const r = await one(ctx, 'select r.*, s.name as supplier, s.email as supplier_email from requisitions r join suppliers s on s.id = r.supplier_id where r.org_id = $1 and r.id = $2', [ctx.org.id, requisitionId]);
  const lines = await ctx.db.q('select * from requisition_lines where requisition_id = $1 order by line_no', [requisitionId]);
  const number = await nextNumber(ctx, 'po');
  const [po] = await ctx.db.q('insert into purchase_orders (org_id, number, date, requisition_id, supplier_id, department_id, receiver_id, title, needed_by, currency, rate) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning id',
    [ctx.org.id, number, ctx.today, requisitionId, r.supplier_id, r.department_id, r.receiver_id, r.title, r.needed_by, r.currency, r.rate]);
  for (const l of lines) await ctx.db.q('insert into po_lines (org_id, po_id, line_no, description, qty, unit_price, tax_code, account_id, fund_id, cost_vat_rate, item_id, fx_unit_price) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)', [ctx.org.id, po.id, l.line_no, l.description, l.qty, l.unit_price, l.tax_code, l.account_id, l.fund_id, l.cost_vat_rate, l.item_id, l.fx_unit_price]);
  await ctx.db.q("update requisitions set status = 'ordered' where id = $1", [requisitionId]);
  const price = (l: any) => inOwn(l, 'unit_price'), total = sum(lines, (l: any) => lineTotal(l.qty, price(l)));
  await audit(ctx, 'po', po.id, 'raised', `${number} raised from ${r.number}. ${money(sum(lines, (l: any) => costOf(l.qty, l.unit_price, l.cost_vat_rate)))} of budget is now committed.`);
  await automated(ctx, 'po_raised', 'po', po.id);
  await sendMessage(ctx, {
    kind: 'purchase_order', to: r.supplier_email, status: 'queued', entity: 'po', entityId: po.id, supplierId: r.supplier_id, subject: `Purchase order ${number} from ${ctx.org.name}`,
    body: `Please supply the following and quote ${number} on your delivery note and invoice.\n\n${lines.map((l: any) => `${qtyText(l.qty)} x ${l.description} at ${cash(price(l), r.currency)} each`).join('\n')}\n\nTotal ${cash(total, r.currency)} excluding VAT.${foreign(r) ? ` Please invoice in ${r.currency}.` : ''}${r.needed_by ? `\nDelivery needed by ${showDate(r.needed_by)}.` : ''}\n\n${ctx.org.name}`,
  });
  await askReceiver(ctx, po.id);
  return { poId: po.id, poNumber: number };
}

/** Keeps the receiver's task in step with what is still outstanding, and says who is waiting for it. */
export async function askReceiver(ctx: Ctx, poId: string): Promise<void> {
  const po = await one(ctx, 'select o.*, s.name as supplier from purchase_orders o join suppliers s on s.id = o.supplier_id where o.org_id = $1 and o.id = $2', [ctx.org.id, poId]);
  const pos = await ctx.db.q('select * from po_line_position where org_id = $1 and po_id = $2 order by line_no', [ctx.org.id, poId]);
  const out = pos.filter((l) => l.received < l.qty);
  if (!out.length || ['closed', 'cancelled'].includes(po.status)) { await finishTasks(ctx, 'confirm_receipt', poId); return; }
  const held = await ctx.db.q("select number, supplier_ref from ap_invoices where org_id = $1 and po_id = $2 and status = 'on_hold' and kind = 'invoice' order by number", [ctx.org.id, poId]);
  const items = out.map((l) => `${qtyText(l.qty - l.received)} of ${qtyText(l.qty)} ${l.description}`).join(', ');
  const existed = await maybe(ctx, "select 1 from tasks where org_id = $1 and kind = 'confirm_receipt' and entity_id = $2 and status = 'open'", [ctx.org.id, poId]);
  await raiseTask(ctx, {
    kind: 'confirm_receipt', entity: 'po', entityId: poId, assignee: po.receiver_id, role: po.receiver_id ? null : 'finance_assistant', high: held.length > 0, due: po.needed_by ?? addDays(ctx.today, 14),
    title: `Confirm what has arrived on ${po.number}`,
    detail: `Still to confirm from ${po.supplier}: ${items}.${held.length ? ` Invoice ${held.map((h) => h.supplier_ref).join(', ')} can't be paid until you do.` : ''}`,
  });
  if (!existed) await automated(ctx, 'receipt_request', 'po', poId);
}

export async function recordReceipt(ctx: Ctx, poId: string, lines: { poLineId: string; qty: number }[], date: Day = ctx.today, note = ''): Promise<{ id: string; number: string; released: string[] }> {
  need(ctx, 'grn.record');
  const got = lines.filter((l) => l.qty !== 0);
  if (!got.length) throw new UserError('Enter how many arrived for at least one item.');
  if (!isDay(date)) throw new UserError('Enter the date the goods arrived.');
  if (date > ctx.today) throw new UserError('Goods can only be recorded once they have arrived. Choose today or earlier.');
  return inTx(ctx, async (c) => {
    const po = await one(c, 'select o.*, s.name as supplier from purchase_orders o join suppliers s on s.id = o.supplier_id where o.org_id = $1 and o.id = $2 for update of o', [c.org.id, poId]);
    if (!['open', 'part_received'].includes(po.status)) throw new UserError(`${po.number} is ${po.status === 'received' ? 'already fully received' : po.status}.`);
    if (date < po.date) throw new UserError(`${po.number} was raised on ${showDate(po.date)}, so goods can't have arrived before that.`);
    if (!allowed(c, 'ap.process') && po.receiver_id !== c.userId && po.department_id !== c.departmentId) throw new UserError('Only the named receiver, their department or finance can confirm this delivery.');
    const pos = await c.db.q('select * from po_line_position where org_id = $1 and po_id = $2', [c.org.id, poId]);
    const number = await nextNumber(c, 'grn');
    const [grn] = await c.db.q('insert into grns (org_id, number, po_id, date, received_by, note) values ($1,$2,$3,$4,$5,$6) returning id', [c.org.id, number, poId, date, c.userId, note || null]);
    const debits: any[] = [];
    let total = 0;
    const said: string[] = [], items = new Map((await c.db.q<{ id: string; item_id: string | null }>('select id, item_id from po_lines where org_id = $1 and po_id = $2', [c.org.id, poId])).map((l) => [l.id, l.item_id])), stocked: { itemId: string; qty: number; value: number; note: string }[] = [];
    for (const l of got) {
      const p = pos.find((x) => x.po_line_id === l.poLineId);
      if (!p) throw new UserError('One of those items is not on this order.');
      if (!(l.qty > 0)) throw new UserError(`Enter a positive quantity for ${p.description}.`);
      if (l.qty > p.qty - p.received + 1e-9) throw new UserError(`Only ${qtyText(p.qty - p.received)} of ${p.description} ${p.qty - p.received === 1 ? 'is' : 'are'} still outstanding on ${po.number}.`);
      await c.db.q('insert into grn_lines (org_id, grn_id, po_line_id, qty) values ($1,$2,$3,$4)', [c.org.id, grn.id, l.poLineId, l.qty]);
      // Cumulative less previous, so part deliveries always add back to the order value to the penny.
      const value = costOf(p.received + l.qty, p.unit_price, p.cost_vat_rate) - costOf(p.received, p.unit_price, p.cost_vat_rate);
      total += value;
      if (value) debits.push({ accountId: p.account_id, debit: value, departmentId: po.department_id, fundId: p.fund_id, supplierId: po.supplier_id, description: `${qtyText(l.qty)} x ${p.description}` });
      said.push(`${qtyText(l.qty)} x ${p.description}`);
      if (items.get(l.poLineId)) stocked.push({ itemId: items.get(l.poLineId)!, qty: l.qty, value, note: `Delivered on ${number}, ${po.number}` });
    }
    await audit(c, 'grn', grn.id, 'recorded', `${number}: ${said.join(', ')} received on ${po.number}`, { poId });
    const sys = asSystem(c);
    // The entry and the stock list both have it from this day, so they agree at the end of every month.
    let entry: string | null = null;
    const on = await postingDate(c, date);
    if (total) {
      const grni = await control(c, 'grni');
      const j = await post(sys, { date: on, description: `Goods received ${number}, ${po.supplier}, ${po.number}`, source: 'grn', sourceId: grn.id, lines: [...debits, { accountId: grni.id, credit: total, supplierId: po.supplier_id }] });
      entry = j.id;
      await audit(sys, 'grn', grn.id, 'accrued', `${money(total)} accrued by ${j.number}. The same amount has left commitments.`);
      await automated(sys, 'accrual', 'grn', grn.id);
    }
    // What arrived for an item of stock is in stock from this moment, at what the order says it costs.
    for (const x of stocked) await received(sys, { ...x, date: on, grnId: grn.id, journalId: entry });
    const [{ left }] = await c.db.q<{ left: number }>('select coalesce(sum(qty - received),0) as left from po_line_position where org_id = $1 and po_id = $2', [c.org.id, poId]);
    await c.db.q('update purchase_orders set status = $2 where id = $1', [poId, left > 0 ? 'part_received' : 'received']);
    const released = await rematch(sys, poId);
    await billedOver(sys, poId);
    await askReceiver(sys, poId);
    return { id: grn.id, number, released };
  });
}

interface OrderLine extends Position { po_line_id: string; description: string; qty: number; account_id: string; fund_id: string | null; item_id: string | null }
const linesOn = (ctx: Ctx, poId: string): Promise<OrderLine[]> => ctx.db.q<OrderLine>('select p.*, l.item_id from po_line_position p join po_lines l on l.id = p.po_line_id where p.org_id = $1 and p.po_id = $2 order by p.line_no', [ctx.org.id, poId]);
/** What was paid, or will be, for the ones that came. Any that nobody will bill cost nothing. */
const cameAt = (p: Position): number => costOf(p.received, p.unit_price, p.cost_vat_rate) - costOf(Math.max(0, p.not_billed), p.unit_price, p.cost_vat_rate);

/**
 * Takes something off a delivery that was recorded: it was counted wrong, or it went back. What was first recorded stays as it was, and
 * a note of its own says what came off. A wrong count is put right on the day the goods came, and goods that went back on the day they
 * went. Whatever the accounts kept for its bill goes, the receiver is asked about the rest again, and a bill that charged for it already
 * waits until the supplier has credited it.
 */
export async function correctReceipt(ctx: Ctx, grnId: string, lines: { poLineId: string; qty: number }[], o: { why: string; /** The day it went back. Nothing when it was counted wrong. */ sentBack?: Day | null }): Promise<{ id: string; number: string; /** Bills that can't be paid until this is settled with the supplier. */ stopped: string[]; /** What came off, in words. */ said: string }> {
  need(ctx, 'grn.record');
  const off = lines.filter((l) => l.qty !== 0), why = o.why.trim();
  if (!off.length) throw new UserError('Enter how many to take off for at least one item.');
  if (!why) throw new UserError('Say what was wrong, for whoever reads this later.');
  if (o.sentBack && (!isDay(o.sentBack) || o.sentBack > ctx.today)) throw new UserError('Choose the day it went back: today or earlier.');
  return inTx(ctx, async (c) => {
    const g = await one<{ id: string; number: string; po_id: string; date: Day; corrects: string | null }>(c, 'select id, number, po_id, date, corrects from grns where org_id = $1 and id = $2', [c.org.id, grnId], 'That delivery was not found.');
    const po = await one(c, 'select o.*, s.name as supplier from purchase_orders o join suppliers s on s.id = o.supplier_id where o.org_id = $1 and o.id = $2 for update of o', [c.org.id, g.po_id]);
    if (!allowed(c, 'ap.process') && po.receiver_id !== c.userId && po.department_id !== c.departmentId) throw new UserError('Only the named receiver, their department or finance can correct this delivery.');
    if (g.corrects) throw new UserError(`${g.number} is a correction itself. Record what came as a new delivery.`);
    if (o.sentBack && o.sentBack < g.date) throw new UserError(`It came on ${showDate(g.date)}, so it can't have gone back before that.`);
    const on = new Map((await c.db.q<{ id: string; came: number; left: number }>('select l.po_line_id as id, sum(l.qty) filter (where g.id = $2) as came, sum(l.qty) as left from grn_lines l join grns g on g.id = l.grn_id where l.org_id = $1 and (g.id = $2 or g.corrects = $2) group by l.po_line_id', [c.org.id, grnId])).map((l) => [l.id, l]));
    const was = await linesOn(c, po.id), number = await nextNumber(c, 'grn'), date = o.sentBack ?? g.date;
    const [fix] = await c.db.q<{ id: string }>('insert into grns (org_id, number, po_id, date, received_by, note, corrects, went_back) values ($1,$2,$3,$4,$5,$6,$7,$8) returning id', [c.org.id, number, po.id, date, c.userId, why, grnId, !!o.sentBack]);
    for (const l of off) {
      const there = on.get(l.poLineId), p = was.find((x) => x.po_line_id === l.poLineId);
      if (!there || !p) throw new UserError(`One of those items is not on ${g.number}.`);
      if (!(l.qty > 0)) throw new UserError(`Enter how many of ${p.description} to take off as a number above nothing.`);
      if (l.qty > there.left + 1e-9) throw new UserError(`${g.number} has ${qtyText(there.left)} of ${p.description} ${there.left < there.came ? 'left on it' : 'on it'}, so ${qtyText(l.qty)} can't come off.`);
      there.left = Number((there.left - l.qty).toFixed(3));
      await c.db.q('insert into grn_lines (org_id, grn_id, po_line_id, qty) values ($1,$2,$3,$4)', [c.org.id, fix.id, l.poLineId, -l.qty]);
      // The ones nobody was going to bill are the first to go, because nothing is kept for them.
      await c.db.q('update po_lines set not_billed = not_billed - least($3, greatest(0, not_billed)) where org_id = $1 and id = $2', [c.org.id, l.poLineId, l.qty]);
    }
    await alreadyCredited(asSystem(c), po.id);
    const now = await linesOn(c, po.id), sys = asSystem(c), said: string[] = [], costs: Line[] = [], stocked: TakenOff[] = [];
    let total = 0;
    for (const p of was) {
      const q = now.find((x) => x.po_line_id === p.po_line_id)!, gone = Number((p.received - q.received).toFixed(3)), expected = accruedOn(p) - accruedOn(q), label = `${qtyText(gone)} x ${p.description}`;
      if (!gone) continue;
      said.push(label); total += expected;
      if (p.item_id) stocked.push({ itemId: p.item_id, qty: gone, cost: cameAt(p) - cameAt(q), expected, label, departmentId: po.department_id, fundId: p.fund_id });
      else if (expected) costs.push({ accountId: p.account_id, ...(expected > 0 ? { credit: expected } : { debit: -expected }), departmentId: po.department_id, fundId: p.fund_id, supplierId: po.supplier_id, description: label });
    }
    const day = await postingDate(c, date), back = await takingOff(c, stocked), entry = [...(total ? [{ accountId: (await control(c, 'grni')).id, ...(total > 0 ? { debit: total } : { credit: -total }), supplierId: po.supplier_id }] : []), ...costs, ...back.lines];
    await audit(c, 'grn', fix.id, o.sentBack ? 'sent_back' : 'corrected', `${number}: ${listed(said)} ${o.sentBack ? 'sent back from' : 'taken off'} ${g.number}, ${po.number}. ${full(why)}`, { poId: po.id, corrects: g.id });
    let journal: string | null = null;
    if (entry.length) {
      const j = await post(sys, { date: day, description: `${o.sentBack ? 'Goods sent back' : 'Delivery corrected'} ${number}, ${po.supplier}, ${po.number}`, source: 'grn', sourceId: fix.id, lines: entry });
      journal = j.id;
      if (total) await audit(sys, 'grn', fix.id, 'accrued', `${money(Math.abs(total))} ${total > 0 ? 'taken off' : 'added to'} what is accrued, by ${j.number}`);
    }
    await takeOff(sys, back.moves, { date: day, grnId: fix.id, journalId: journal, note: `${o.sentBack ? 'Sent back from' : 'Taken off'} ${g.number}, ${po.number}` });
    if (po.status !== 'closed') await c.db.q('update purchase_orders set status = $2 where id = $1', [po.id, now.every((p) => p.received >= p.qty) ? 'received' : now.some((p) => p.received > 0) ? 'part_received' : 'open']);
    await rematch(sys, po.id);
    const stopped = await billedOver(sys, po.id, true);
    await askReceiver(sys, po.id);
    return { id: fix.id, number, stopped, said: `${listed(said)} ${o.sentBack ? 'sent back from' : 'taken off'} ${g.number}` };
  });
}

/** Whether something came on an order and hasn't been billed, or was billed and isn't here, so that a bill or a credit note is still to come. */
export const moreToCome = async (ctx: Ctx, poId: string): Promise<{ line: OrderLine; qty: number; amount: number }[]> => (await linesOn(ctx, poId)).map((line) => ({ line, qty: toBill(line), amount: accruedOn(line) })).filter((x) => x.qty);
async function settleFirst(c: Ctx, poId: string): Promise<void> {
  const held = await stillHeld(c, poId);
  if (held) throw new UserError(`${held.kind === 'credit_note' ? 'Credit note' : 'Invoice'} ${held.supplier_ref} is still on hold against this order. Resolve that first.`);
}
/** A bill or a credit note that an order can't be closed without settling. */
export const stillHeld = (c: Ctx, poId: string): Promise<{ id: string; supplier_ref: string; kind: string } | null> => maybe(c, "select id, supplier_ref, kind from ap_invoices where org_id = $1 and po_id = $2 and status = 'on_hold' order by number limit 1", [c.org.id, poId]);
/**
 * Closes an order that will never be completed, releasing whatever budget it still holds. What came and hasn't been billed stays in the
 * accounts until its bill comes, unless whoever closes it knows that none will.
 */
export async function closeOrder(ctx: Ctx, poId: string, reason: string, o: { /** No bill or credit note is coming for what is left. */ noMore?: boolean } = {}): Promise<void> {
  need(ctx, 'ap.process');
  if (!reason.trim()) throw new UserError('Say why the rest of this order is no longer needed.');
  await inTx(ctx, async (c) => {
    const po = await one(c, 'select * from purchase_orders where org_id = $1 and id = $2 for update', [c.org.id, poId]);
    if (!['open', 'part_received', 'received'].includes(po.status)) throw new UserError(`${po.number} is already ${po.status}.`);
    await settleFirst(c, poId);
    await c.db.q("update purchase_orders set status = 'closed' where id = $1", [poId]);
    await unsend(c, 'purchase_order', poId);
    await audit(c, 'po', poId, 'closed', `${po.number} closed: ${reason}`);
    await finishTasks(asSystem(c), 'confirm_receipt', poId, 'cancelled');
    if (o.noMore) await neverBilled(c, po, reason);
    await billedOver(asSystem(c), poId);
  });
}
/** Says that no bill, or no credit note, is coming after all for what an order that is already closed still has in the accounts. */
export async function noMoreToCome(ctx: Ctx, poId: string, reason: string): Promise<void> {
  need(ctx, 'ap.process');
  if (!reason.trim()) throw new UserError('Say how you know that nothing more is coming.');
  await inTx(ctx, async (c) => {
    const po = await one(c, 'select * from purchase_orders where org_id = $1 and id = $2 for update', [c.org.id, poId]);
    if (po.status !== 'closed') throw new UserError(po.status === 'cancelled' ? `${po.number} is cancelled.` : `${po.number} is still open. Close it, and say there that nothing more is coming.`);
    await settleFirst(c, poId);
    if (!(await neverBilled(c, po, reason))) throw new UserError(`Nothing on ${po.number} is waiting for a bill or a credit note.`);
    await billedOver(asSystem(c), poId);
  });
}
/**
 * Takes what was kept for a bill out of the accounts, because it isn't coming, so what came turned out to cost nothing. For something
 * billed that isn't here and won't be credited it is the other way round: it was paid for, so it is a cost. If a bill or a credit note
 * does come later, it is taken at what it says.
 */
async function neverBilled(c: Ctx, po: Record<string, any>, reason: string): Promise<boolean> {
  const left = await moreToCome(c, po.id);
  if (!left.length) return false;
  const grni = await control(c, 'grni'), lines: Line[] = [], items: { itemId: string; value: number; label: string; held: number }[] = [];
  for (const { line: p, qty, amount } of left) {
    const label = `${qtyText(Math.abs(qty))} x ${p.description}`, side = (n: number) => (n > 0 ? { debit: n } : { credit: -n });
    if (amount) lines.push({ accountId: grni.id, ...side(amount), supplierId: po.supplier_id, description: reason.trim() }, { accountId: p.account_id, ...side(-amount), departmentId: po.department_id, fundId: p.fund_id, supplierId: po.supplier_id, description: label });
    if (p.item_id && amount) items.push({ itemId: p.item_id, value: -amount, label, held: amount > 0 ? await heldOf(c, p.item_id, po.id) : 0 });
    await c.db.q('update po_lines set not_billed = not_billed + $3 where org_id = $1 and id = $2', [c.org.id, p.po_line_id, qty]);
  }
  const said = left.map((x) => `${qtyText(Math.abs(x.qty))} x ${x.line.description}`), total = sum(left, (x) => x.amount);
  const j = lines.length ? await post(asSystem(c), { date: await postingDate(c, c.today), description: `${po.number} closed with nothing more to come`, source: 'order_closed', sourceId: po.id, lines }) : null;
  for (const x of items) await repriced(asSystem(c), { itemId: x.itemId, value: x.value, held: x.held, date: await postingDate(c, c.today), source: 'order_closed', sourceId: po.id, journalId: j!.id, note: `${x.label} on ${po.number} ${x.value < 0 ? 'won\'t be billed' : 'won\'t be credited'}` });
  await audit(c, 'po', po.id, 'nothing_more', `${po.number}: no ${left.every((x) => x.qty > 0) ? 'bill' : left.every((x) => x.qty < 0) ? 'credit note' : 'bill or credit note'} is coming for ${listed(said)}${j ? `. ${money(Math.abs(total))} ${total > 0 ? 'taken out of the accounts' : 'charged as a cost'} by ${j.number}` : ''}. ${full(reason.trim())}`);
  return true;
}
