import { Ctx, UserError, inTx, need, asSystem } from '../context';
import { audit, finishTasks, maybe, nextNumber, one, raiseTask, signOff, turnedDown } from '../core';
import { createYear, yearOf } from './ledger';
import { addDays, Day, fyLabel } from '@/lib/dates';
import { bp, money, sum } from '@/lib/money';

export interface Position { budget: number; actual: number; committed: number; reserved: number; available: number }
/**
 * What is left to spend. Committed is ordered and not yet delivered; delivered goods are already in
 * actual through the goods-received accrual, so nothing is counted twice. Reserved is requested and not yet ordered.
 */
export async function position(ctx: Ctx, accountId: string | null, departmentId: string | null, at: Day, exceptRequisition?: string): Promise<Position> {
  const y = yearOf(ctx, at);
  const [r] = await ctx.db.q<{ budget: number; actual: number; committed: number; reserved: number }>(
    `select
      (select coalesce(sum(b.amount),0) from budgets b join accounts a on a.id = b.account_id where b.org_id = $1 and b.fy = $4 and a.type = 'expense' and ($2::uuid is null or b.account_id = $2) and ($3::uuid is null or b.department_id = $3)) as budget,
      (select coalesce(sum(l.amount),0) from ledger_totals l where l.org_id = $1 and l.date between $5 and $6 and l.account_type = 'expense' and ($2::uuid is null or l.account_id = $2) and ($3::uuid is null or l.department_id = $3)) as actual,
      (select coalesce(sum(nb_cost(p.qty - p.received, p.unit_price, p.cost_vat_rate)),0) from po_line_position p join accounts a on a.id = p.account_id where p.org_id = $1 and p.po_status in ('open','part_received') and a.type = 'expense' and p.po_date >= $5 and ($2::uuid is null or p.account_id = $2) and ($3::uuid is null or p.department_id = $3)) as committed,
      (select coalesce(sum(nb_cost(l.qty, l.unit_price, l.cost_vat_rate)),0) from requisition_lines l join requisitions q on q.id = l.requisition_id join accounts a on a.id = l.account_id where l.org_id = $1 and q.status in ('submitted','approved') and a.type = 'expense' and q.id is distinct from $7::uuid and ($2::uuid is null or l.account_id = $2) and ($3::uuid is null or q.department_id = $3)) as reserved`,
    [ctx.org.id, accountId, departmentId, y.fy, y.start, y.end, exceptRequisition ?? null]);
  return { ...r, available: r.budget - r.actual - r.committed - r.reserved };
}

export interface BudgetRow { account_id: string; code: string; name: string; department_id: string; department: string; budget: number; ytd_budget: number; actual: number; committed: number; reserved: number; available: number }
export async function byAccount(ctx: Ctx, at: Day, departmentId?: string | null): Promise<BudgetRow[]> {
  const y = yearOf(ctx, at);
  const rows = await ctx.db.q<Omit<BudgetRow, 'available'>>(
    `with b as (
       select b.account_id, b.department_id, sum(b.amount) as budget, coalesce(sum(b.amount) filter (where p.start_date <= $5), 0) as ytd
       from budgets b left join periods p on p.org_id = b.org_id and p.fy = b.fy and p.number = b.period_no where b.org_id = $1 and b.fy = $2 group by 1, 2),
     l as (select account_id, department_id, sum(amount) as actual from ledger_totals where org_id = $1 and date between $3 and $4 and account_type = 'expense' and department_id is not null group by 1, 2),
     o as (select account_id, department_id, sum(nb_cost(qty - received, unit_price, cost_vat_rate)) as committed from po_line_position where org_id = $1 and po_status in ('open','part_received') group by 1, 2),
     q as (select l.account_id, q.department_id, sum(nb_cost(l.qty, l.unit_price, l.cost_vat_rate)) as reserved from requisition_lines l join requisitions q on q.id = l.requisition_id where q.org_id = $1 and q.status in ('submitted','approved') group by 1, 2),
     k as (select account_id, department_id from b union select account_id, department_id from l union select account_id, department_id from o union select account_id, department_id from q)
     select a.id as account_id, a.code, a.name, d.id as department_id, d.name as department, coalesce(b.budget, 0) as budget, coalesce(b.ytd, 0) as ytd_budget,
       coalesce(l.actual, 0) as actual, coalesce(o.committed, 0) as committed, coalesce(q.reserved, 0) as reserved
     from k join accounts a on a.id = k.account_id join departments d on d.id = k.department_id
       left join b on b.account_id = a.id and b.department_id = d.id left join l on l.account_id = a.id and l.department_id = d.id
       left join o on o.account_id = a.id and o.department_id = d.id left join q on q.account_id = a.id and q.department_id = d.id
     where a.type = 'expense' and ($6::uuid is null or d.id = $6) order by d.name, a.code`, [ctx.org.id, y.fy, y.start, y.end, at, departmentId ?? null]);
  return rows.map((r) => ({ ...r, available: r.budget - r.actual - r.committed - r.reserved }));
}

export async function setBudget(ctx: Ctx, fy: number, accountId: string, departmentId: string, months: number[]): Promise<void> {
  need(ctx, 'budget.edit');
  if (months.length !== 12 || months.some((m) => !Number.isSafeInteger(m))) throw new UserError('Enter an amount for each of the twelve months.');
  await inTx(ctx, async (c) => {
    await changeable(c, fy);
    for (let i = 0; i < 12; i++)
      await c.db.q('insert into budgets (org_id, fy, period_no, account_id, department_id, amount) values ($1,$2,$3,$4,$5,$6) on conflict (org_id, fy, period_no, account_id, department_id) do update set amount = excluded.amount', [c.org.id, fy, i + 1, accountId, departmentId, months[i]]);
    const a = await one(c, 'select code, name from accounts where org_id = $1 and id = $2', [c.org.id, accountId]);
    await audit(c, 'budget', accountId, 'set', `Budget set for ${a.code} ${a.name}: ${money(months.reduce((x, y) => x + y, 0))}`, { fy, departmentId, months });
  });
}

// Preparing and approving a year ---------------------------------------------------------------

export interface BudgetYear { id: string | null; fy: number; label: string; status: 'draft' | 'submitted' | 'approved'; submitted_by: string | null; submitted: string | null; submitted_on: Day | null; approved: string | null; approved_on: Day | null; /** What was said the last time it was sent back, until it is approved. */ back: { by: string; on: Day; why: string } | null }
export async function budgetYear(ctx: Ctx, fy: number): Promise<BudgetYear> {
  const y = await maybe(ctx, `select y.*, s.name as submitted, a.name as approved,
    case when y.status <> 'approved' then (select jsonb_build_object('by', g.actor_name, 'on', nb_day(g.at), 'why', substr(g.summary, strpos(g.summary, ' sent back: ') + 12)) from audit_log g where g.org_id = y.org_id and g.entity_type = 'budget_year' and g.entity_id = y.id and g.action = 'returned' order by g.id desc limit 1) end as back
    from budget_years y left join users s on s.id = y.submitted_by left join users a on a.id = y.approved_by where y.org_id = $1 and y.fy = $2`, [ctx.org.id, fy]);
  return { id: null, submitted_by: null, submitted: null, submitted_on: null, approved: null, approved_on: null, back: null, status: 'draft', ...y, fy, label: fyLabel(fy, ctx.org.year_start_month) } as BudgetYear;
}
async function changeable(ctx: Ctx, fy: number): Promise<void> {
  const y = await budgetYear(ctx, fy);
  if (y.status === 'approved') throw new UserError(`The ${y.label} budget has been approved. Ask for a transfer to move money between budgets.`);
  if (y.status === 'submitted') throw new UserError(`The ${y.label} budget is waiting for approval, so it can't change until that is decided.`);
}
export interface BudgetLine { account_id: string; code: string; name: string; type: 'income' | 'expense'; department_id: string; department: string; months: number[]; total: number }
/** The whole budget for a year, income first, with an amount for each month. */
export async function budgetLines(ctx: Ctx, fy: number, departmentId?: string | null): Promise<BudgetLine[]> {
  const rows = await ctx.db.q<BudgetLine & { period_no: number; amount: number }>("select b.account_id, a.code, a.name, a.type, b.department_id, d.name as department, b.period_no, b.amount from budgets b join accounts a on a.id = b.account_id join departments d on d.id = b.department_id where b.org_id = $1 and b.fy = $2 and ($3::uuid is null or b.department_id = $3) order by (a.type = 'income') desc, a.code, d.name, b.department_id, b.period_no", [ctx.org.id, fy, departmentId ?? null]);
  const by = new Map<string, BudgetLine>();
  for (const { period_no, amount, ...r } of rows) {
    const k = `${r.account_id}:${r.department_id}`, l = by.get(k) ?? { ...r, months: Array<number>(12).fill(0), total: 0 };
    l.months[period_no - 1] = amount; l.total += amount; by.set(k, l);
  }
  return [...by.values()].filter((l) => l.months.some(Boolean));
}
/**
 * A first draft of a year, from the year before. "budget" carries the budget forward. "actual" uses what really
 * happened in the months that have finished, and the budget for the rest. Depreciation and tax are left out of "actual"
 * where there is no department to give them to.
 */
export async function prepareBudget(ctx: Ctx, fy: number, from: 'budget' | 'actual', change: { income: number; costs: number }): Promise<number> {
  need(ctx, 'budget.edit');
  for (const v of [change.income, change.costs]) if (!Number.isInteger(v) || Math.abs(v) > 10_000) throw new UserError('Enter a change between -100% and 100%.');
  const now = yearOf(ctx, ctx.today).fy;
  if (fy < now || fy > now + 1) throw new UserError('A budget can be prepared for this year or next year.');
  return inTx(ctx, async (c) => {
    await changeable(c, fy);
    await createYear(c, fy);
    const base = new Map((await budgetLines(c, fy - 1)).map((l) => [`${l.account_id}:${l.department_id}`, { account: l.account_id, department: l.department_id, type: l.type as string, months: l.months }]));
    if (from === 'actual') {
      const done = (await c.db.q<{ number: number }>('select number from periods where org_id = $1 and fy = $2 and end_date < $3', [c.org.id, fy - 1, c.today])).map((p) => p.number);
      if (!done.length) throw new UserError('No month of the year before has finished yet. Start from its budget instead.');
      for (const b of base.values()) for (const n of done) b.months[n - 1] = 0;
      const acts = await c.db.q<{ account_id: string; department_id: string; type: string; period_no: number; amount: number }>("select account_id, department_id, account_type as type, period_no, sum(case when account_type = 'income' then -amount else amount end) as amount from ledger_totals where org_id = $1 and fy = $2 and period_no = any($3::int[]) and account_type in ('income','expense') and department_id is not null group by 1, 2, 3, 4", [c.org.id, fy - 1, done]);
      for (const a of acts) { const k = `${a.account_id}:${a.department_id}`, b = base.get(k) ?? { account: a.account_id, department: a.department_id, type: a.type, months: Array<number>(12).fill(0) }; b.months[a.period_no - 1] = a.amount; base.set(k, b); }
    }
    if (!base.size) throw new UserError('There is nothing in the year before to start from. Enter the budget a line at a time.');
    await c.db.q('delete from budgets where org_id = $1 and fy = $2', [c.org.id, fy]);
    // Whole pounds are easier to discuss, and a plan isn't accurate to the penny.
    const planned = (v: number, p: number) => Math.round((v + bp(v, p)) / 100) * 100;
    for (const b of base.values()) await c.db.q('insert into budgets (org_id, fy, period_no, account_id, department_id, amount) select $1, $2, x.n, $3, $4, x.v from unnest($5::int[], $6::bigint[]) as x(n, v)', [c.org.id, fy, b.account, b.department, b.months.map((_, i) => i + 1), b.months.map((v) => planned(v, b.type === 'income' ? change.income : change.costs))]);
    const y = await yearRow(c, fy);
    await audit(c, 'budget_year', y.id, 'prepared', `${fyLabel(fy, c.org.year_start_month)} budget drafted from last year's ${from === 'budget' ? 'budget' : 'results so far and budget'}`, { from, change });
    return base.size;
  });
}
const yearRow = async (ctx: Ctx, fy: number): Promise<{ id: string; status: string; submitted_by: string | null }> => { await ctx.db.q('insert into budget_years (org_id, fy) values ($1,$2) on conflict do nothing', [ctx.org.id, fy]); return one(ctx, 'select * from budget_years where org_id = $1 and fy = $2 for update', [ctx.org.id, fy]); };
export async function submitBudget(ctx: Ctx, fy: number): Promise<void> {
  need(ctx, 'budget.edit');
  await inTx(ctx, async (c) => {
    await changeable(c, fy);
    const lines = await budgetLines(c, fy), label = fyLabel(fy, c.org.year_start_month);
    if (!lines.length) throw new UserError(`Nothing has been entered for ${label} yet.`);
    const income = sum(lines.filter((l) => l.type === 'income'), (l) => l.total), costs = sum(lines.filter((l) => l.type === 'expense'), (l) => l.total), y = await yearRow(c, fy);
    await c.db.q("update budget_years set status = 'submitted', submitted_by = $2, submitted_on = $3, approved_by = null, approved_on = null, one_person = false where id = $1", [y.id, c.userId, c.today]);
    await audit(c, 'budget_year', y.id, 'submitted', `${label} budget sent for approval: income ${money(income)}, costs ${money(costs)}`);
    await finishTasks(c, 'budget_returned', y.id);
    await raiseTask(c, { not: [c.userId], kind: 'approve_budget', title: `Approve the ${label} budget`, detail: `Income ${money(income, { round: true })}, costs ${money(costs, { round: true })}. Prepared by ${c.userName}.`, entity: 'budget_year', entityId: y.id, role: 'finance_director', due: addDays(c.today, 10) });
  });
}
export async function decideBudget(ctx: Ctx, fy: number, approve: boolean, comment = ''): Promise<void> {
  need(ctx, 'budget.approve');
  await inTx(ctx, async (c) => {
    const y = await yearRow(c, fy), label = fyLabel(fy, c.org.year_start_month);
    if (y.status !== 'submitted') throw new UserError(`The ${label} budget isn't waiting for approval.`);
    const alone = await signOff(c, 'budget.approve', y.submitted_by, 'You sent this budget for approval, so someone else needs to approve it.');
    if (!approve && !comment.trim()) throw new UserError('Say what needs to change, so it can be corrected.');
    await c.db.q('update budget_years set status = $2, approved_by = $3, approved_on = $4, one_person = $5 where id = $1', [y.id, approve ? 'approved' : 'draft', approve ? c.userId : null, approve ? c.today : null, approve && !!alone]);
    await audit(c, 'budget_year', y.id, approve ? 'approved' : 'returned', `${label} budget ${approve ? `approved${alone}` : 'sent back'}${comment.trim() ? `: ${comment.trim()}` : ''}`);
    await finishTasks(c, 'approve_budget', y.id);
    if (!approve) await raiseTask(asSystem(c), { kind: 'budget_returned', title: `Change the ${label} budget`, detail: comment.trim(), entity: 'budget_year', entityId: y.id, assignee: y.submitted_by, due: addDays(c.today, 5) });
    else await finishTasks(c, 'budget_returned', y.id);
  });
}

// Moving money between budgets ------------------------------------------------------------------

export interface NewTransfer { amount: number; reason: string; fromAccount: string; fromDepartment: string; toAccount: string; toDepartment: string; /** The one this takes the place of: turned down, withdrawn, or still waiting. */ replaces?: string | null }
export async function requestTransfer(ctx: Ctx, t: NewTransfer): Promise<string> {
  if (ctx.role !== 'budget_holder') need(ctx, 'budget.edit');
  if (ctx.role === 'budget_holder' && t.fromDepartment !== ctx.departmentId) throw new UserError('You can only move money out of your own budget.');
  if (!(t.amount > 0)) throw new UserError('Enter an amount to transfer.');
  if (!t.reason.trim()) throw new UserError('Say why the budget needs to move.');
  if (t.fromAccount === t.toAccount && t.fromDepartment === t.toDepartment) throw new UserError('Choose a different budget to move the money to.');
  return inTx(ctx, async (c) => {
    const old = t.replaces ? await one(c, 'select t.*, (select n.number from budget_transfers n where n.replaces = t.id) as newer from budget_transfers t where t.org_id = $1 and t.id = $2 for update of t', [c.org.id, t.replaces]) : null;
    if (old && old.requested_by !== c.userId) throw new UserError('Only the person who asked for a transfer can change it and ask again.');
    if (old?.newer) throw new UserError(`${old.number} has already been asked for again, as ${old.newer}.`);
    if (old?.status === 'approved') throw new UserError(`${old.number} was approved, so the money has already moved.`);
    if (old?.status === 'requested') await withdrawn(c, old, 'replaced by the person who asked');
    const p = await position(c, t.fromAccount, t.fromDepartment, c.today);
    if (p.available < t.amount) throw new UserError(`Only ${money(p.available)} is left in that budget once orders and requests are counted.`);
    const y = yearOf(c, c.today);
    const per = await one(c, 'select number from periods where org_id = $1 and $2::date between start_date and end_date', [c.org.id, c.today]);
    const number = await nextNumber(c, 'transfer');
    const [r] = await c.db.q('insert into budget_transfers (org_id, number, fy, period_no, amount, reason, from_account_id, from_department_id, to_account_id, to_department_id, requested_by, date, replaces) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) returning id',
      [c.org.id, number, y.fy, per.number, t.amount, t.reason, t.fromAccount, t.fromDepartment, t.toAccount, t.toDepartment, c.userId, c.today, old?.id ?? null]);
    if (old) await finishTasks(c, 'turned_down', old.id);
    await audit(c, 'budget_transfer', r.id, 'requested', `${number}: ${money(t.amount)} requested${old ? ` in place of ${old.number}` : ''}. ${t.reason}`);
    await raiseTask(c, { not: [c.userId], kind: 'approve_transfer', title: `Approve budget transfer ${number}`, detail: `${money(t.amount)}. ${t.reason}`, entity: 'budget_transfer', entityId: r.id, role: 'finance_manager', due: addDays(c.today, 5) });
    return r.id as string;
  });
}
async function withdrawn(c: Ctx, t: { id: string; number: string }, how: string): Promise<void> {
  await c.db.q("update budget_transfers set status = 'withdrawn' where id = $1", [t.id]);
  await audit(c, 'budget_transfer', t.id, 'withdrawn', `${t.number} ${how}`);
  await finishTasks(c, 'approve_transfer', t.id, 'cancelled');
}
/** Whoever asked can change their mind for as long as nobody has decided. */
export async function withdrawTransfer(ctx: Ctx, id: string): Promise<void> {
  if (ctx.role !== 'budget_holder') need(ctx, 'budget.edit');
  await inTx(ctx, async (c) => {
    const t = await one(c, 'select id, number, status, requested_by from budget_transfers where org_id = $1 and id = $2 for update', [c.org.id, id]);
    if (t.requested_by !== c.userId) throw new UserError('Only the person who asked can withdraw it.');
    if (t.status !== 'requested') throw new UserError(`${t.number} has already been decided.`);
    await withdrawn(c, t, 'withdrawn by the person who asked');
  });
}
export async function decideTransfer(ctx: Ctx, id: string, approve: boolean, comment = ''): Promise<void> {
  need(ctx, 'budget.approve');
  await inTx(ctx, async (c) => {
    const t = await one(c, 'select * from budget_transfers where org_id = $1 and id = $2 for update', [c.org.id, id]);
    if (t.status !== 'requested') throw new UserError(`${t.number} has already been ${t.status === 'withdrawn' ? 'withdrawn' : 'decided'}.`);
    const alone = await signOff(c, 'budget.approve', t.requested_by, 'You asked for this transfer, so someone else needs to approve it.');
    if (approve) {
      const p = await position(c, t.from_account_id, t.from_department_id, c.today);
      if (p.available < t.amount) throw new UserError(`Only ${money(p.available)} is still available in the budget it comes from.`);
      for (const [a, d, amt] of [[t.from_account_id, t.from_department_id, -t.amount], [t.to_account_id, t.to_department_id, t.amount]])
        await c.db.q('insert into budgets (org_id, fy, period_no, account_id, department_id, amount) values ($1,$2,$3,$4,$5,$6) on conflict (org_id, fy, period_no, account_id, department_id) do update set amount = budgets.amount + excluded.amount', [c.org.id, t.fy, t.period_no, a, d, amt]);
    }
    const why = comment.trim();
    if (!approve && !why) throw new UserError('Say why you are turning it down, so whoever asked knows what to change.');
    await c.db.q('update budget_transfers set status = $2, decided_by = $3, declined_why = $4 where id = $1', [id, approve ? 'approved' : 'rejected', c.userId, approve ? null : why]);
    await audit(c, 'budget_transfer', id, approve ? 'approved' : 'rejected', `${t.number} ${approve ? `approved${alone}` : 'turned down'}${why ? `: ${why}` : ''}`);
    await finishTasks(c, 'approve_transfer', id);
    if (!approve) await turnedDown(c, { entity: 'budget_transfer', entityId: id, title: `${t.number} was turned down: moving ${money(t.amount)} between budgets`, why, to: t.requested_by });
    if (approve) await audit(asSystem(c), 'budget_transfer', id, 'applied', `Moved ${money(t.amount)} between budgets`);
  });
}
