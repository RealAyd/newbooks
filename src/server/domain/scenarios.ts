import { Ctx, UserError, inTx, need } from '../context';
import { audit, one } from '../core';
import { FsLine, Statement, periods, profitAndLoss, yearOf, Account } from './ledger';
import { Day, showMon } from '@/lib/dates';
import { bp, money } from '@/lib/money';

/** One "what if": an account goes up or down by a percentage, or by an amount a month, from a month onwards. */
export interface Change { accountId: string; kind: 'percent' | 'amount'; value: number; from: number }
export interface Scenario { id: string; fy: number; name: string; base: 'budget' | 'trend'; changes: Change[] }
export interface Outlook { fy: number; label: string; months: { number: number; name: string; actual: boolean; profit: number }[]; done: number; statement: Statement; soFar: Statement; budget: Statement; accounts: { id: string; code: string; name: string; type: string; fs_line: FsLine; months: number[]; total: number }[]; notes: string[] }

/**
 * The whole year: what has happened in finished months, then a view of the rest. The rest is either the budget
 * or the average of the last three finished months, with any changes applied on top. It never alters the ledger.
 */
export async function outlook(ctx: Ctx, base: Scenario['base'] = 'budget', changes: Change[] = [], at: Day = ctx.today): Promise<Outlook> {
  const y = yearOf(ctx, at), ps = (await periods(ctx)).filter((p) => p.fy === y.fy), done = ps.filter((p) => p.end_date < at).length;
  const acts = await ctx.db.q<Account & { n: number; v: number }>("select a.*, l.period_no as n, sum(case when a.type = 'income' then -l.amount else l.amount end) as v from accounts a join ledger_totals l on l.account_id = a.id where a.org_id = $1 and l.org_id = $1 and l.fy = $2 and a.type in ('income','expense') group by a.id, l.period_no", [ctx.org.id, y.fy]);
  const plan = await ctx.db.q<{ account_id: string; n: number; v: number }>('select account_id, period_no as n, sum(amount) as v from budgets where org_id = $1 and fy = $2 group by 1, 2', [ctx.org.id, y.fy]);
  const all = await ctx.db.q<Account>("select * from accounts where org_id = $1 and type in ('income','expense') order by code", [ctx.org.id]);
  const act = new Map(acts.map((a) => [`${a.id}:${a.n}`, a.v])), bud = new Map(plan.map((b) => [`${b.account_id}:${b.n}`, b.v]));
  const recent = Math.min(3, done);
  const accounts = all.map((a) => {
    const mean = recent ? Math.round(Array.from({ length: recent }, (_, i) => act.get(`${a.id}:${done - i}`) ?? 0).reduce((x, v) => x + v, 0) / recent) : 0;
    const months = ps.map((p) => {
      if (p.number <= done) return act.get(`${a.id}:${p.number}`) ?? 0;
      // Corporation tax is worked out once, at the year end, so it is never projected from an average month.
      let v = base === 'budget' ? bud.get(`${a.id}:${p.number}`) ?? 0 : a.fs_line === 'tax' ? 0 : mean;
      for (const c of changes) if (c.accountId === a.id && p.number >= c.from) v += c.kind === 'percent' ? bp(v, c.value) : c.value;
      return v;
    });
    return { id: a.id, code: a.code, name: a.name, type: a.type, fs_line: a.fs_line as FsLine, months, total: months.reduce((x, v) => x + v, 0) };
  });
  const as = (f: (a: (typeof accounts)[number]) => number) => profitAndLoss(accounts.map((x) => ({ ...all.find((a) => a.id === x.id)!, amount: f(x) })));
  return {
    fy: y.fy, label: y.label, done, accounts: accounts.filter((a) => a.total || a.months.some(Boolean)),
    months: ps.map((p, i) => ({ number: p.number, name: showMon(p.start_date), actual: p.number <= done, profit: as((a) => a.months[i]).operating })),
    statement: as((a) => a.total), soFar: as((a) => a.months.slice(0, done).reduce((x, v) => x + v, 0)), budget: as((a) => ps.reduce((x, p) => x + (bud.get(`${a.id}:${p.number}`) ?? 0), 0)),
    notes: [done ? `${done} finished month${done === 1 ? '' : 's'} at actual cost, then ${ps.length - done} month${ps.length - done === 1 ? '' : 's'} ${base === 'budget' ? 'at budget' : `at the average of the last ${recent}`}.` : 'No month has finished yet, so this is the budget.', 'Corporation tax is only included once it has been provided.'],
  };
}

const parse = (r: any): Scenario => ({ ...r, changes: typeof r.changes === 'string' ? JSON.parse(r.changes) : r.changes });
export const scenarios = async (ctx: Ctx, fy: number): Promise<Scenario[]> => (await ctx.db.q('select id, fy, name, base, changes from scenarios where org_id = $1 and fy = $2 order by created_at, name, id', [ctx.org.id, fy])).map(parse);

export async function saveScenario(ctx: Ctx, s: Omit<Scenario, 'id' | 'fy'>, id?: string): Promise<string> {
  need(ctx, 'budget.edit');
  if (!s.name.trim()) throw new UserError('Give the scenario a name.');
  if (!s.changes.length) throw new UserError('Add at least one change.');
  for (const c of s.changes) {
    const a = await one<{ type: string }>(ctx, 'select type from accounts where org_id = $1 and id = $2', [ctx.org.id, c.accountId], 'Choose an account for each change.');
    if (!['income', 'expense'].includes(a.type)) throw new UserError('Scenarios work on income and cost accounts.');
    if (!Number.isSafeInteger(c.value) || !c.value) throw new UserError('Enter how much each change is.');
    if (c.kind === 'percent' && c.value < -10_000) throw new UserError('An account can\'t fall by more than 100%.');
    if (!(c.from >= 1 && c.from <= 12)) throw new UserError('Choose the month each change starts in.');
  }
  return inTx(ctx, async (c) => {
    const fy = yearOf(c, c.today).fy, taken = await c.db.q('select id from scenarios where org_id = $1 and fy = $2 and lower(name) = lower($3)', [c.org.id, fy, s.name.trim()]);
    if (taken.some((t) => t.id !== id)) throw new UserError('There is already a scenario with that name.');
    const [r] = id ? await c.db.q('update scenarios set name = $3, base = $4, changes = $5 where org_id = $1 and id = $2 returning id', [c.org.id, id, s.name.trim(), s.base, JSON.stringify(s.changes)])
      : await c.db.q('insert into scenarios (org_id, fy, name, base, changes, created_by) values ($1,$2,$3,$4,$5,$6) returning id', [c.org.id, fy, s.name.trim(), s.base, JSON.stringify(s.changes), c.userId]);
    if (!r) throw new UserError('That scenario was not found.');
    await audit(c, 'scenario', r.id, 'saved', `Scenario "${s.name.trim()}" saved`);
    return r.id;
  });
}
export async function deleteScenario(ctx: Ctx, id: string): Promise<void> {
  need(ctx, 'budget.edit');
  await inTx(ctx, async (c) => {
    const s = await one<{ name: string }>(c, 'delete from scenarios where org_id = $1 and id = $2 returning name', [c.org.id, id], 'That scenario was not found.');
    await audit(c, 'scenario', id, 'deleted', `Scenario "${s.name}" deleted`);
  });
}
/** A change in words, for the screen and the pack. */
export const describeChange = (c: Change, account: string, month: string): string => `${account} ${c.value > 0 ? 'up' : 'down'} ${c.kind === 'percent' ? `${Math.abs(c.value) / 100}%` : `${money(Math.abs(c.value))} a month`} from ${month}`;
