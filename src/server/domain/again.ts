import { Ctx, need } from '../context';
import { maybe, one } from '../core';
import { kindOf, plain } from './coding';
import { FATE, Fate, Period, TAKEN_OUT, correctable } from './ledger';
import { Day, addMonths, endOfMonth, monthsBetween, moveMonths, sameDayIn, startOfMonth } from '@/lib/dates';
import { money } from '@/lib/money';

type Known = { id: string }[];
export interface Entry { accountId: string; departmentId: string; fundId: string; description: string; debit: string; credit: string }
export interface Before { id: string; number: string; date: Day; description: string }
export interface Again {
  from: Before; date: Day; description: string; reverse: boolean; lines: Entry[];
  /** It takes the place of one that was turned down, withdrawn or taken out, so it keeps its date and its words. */
  correction: boolean;
  /** That one is still waiting, and is withdrawn when this is sent. */
  waiting: boolean;
  why: string | null;
  /** Accounts, departments and funds that can't be chosen any more. */
  gone: string[];
  /** A more recent one of the same kind, which is the better one to start from. */
  later: Before | null;
}
/** An earlier journal ready to be sent again: instead of itself, put right, or as the start of another. Null when it can't be, because it still stands, was never approved, or has been corrected already. */
export async function again(ctx: Ctx, id: string, can: { accounts: Known; departments: Known; funds: Known }, { instead = false, into }: { instead?: boolean; into?: Day } = {}): Promise<Again | null> {
  need(ctx, 'journal.draft');
  const j = await one<Fate & Before & { auto_reverse_on: Day | null; declined_why: string | null }>(ctx, `select j.id, j.number, j.source, j.status, j.created_by, j.date, j.description, j.auto_reverse_on, j.declined_why, ${FATE} from journals j where j.org_id = $1 and j.id = $2 and j.source = 'manual'`, [ctx.org.id, id]);
  if (instead ? !correctable(ctx, j) : !['pending', 'posted'].includes(j.status) || j.taken_out) return null;
  const open = async (d: Day) => (await maybe<{ status: string }>(ctx, 'select status from periods where org_id = $1 and $2::date between start_date and end_date', [ctx.org.id, d]))?.status !== 'closed';
  const date = instead ? ((await open(j.date)) ? j.date : ctx.today) : await nextDate();
  /** The same day in the month after, if that is open and not long past. Otherwise in this month. */
  async function nextDate(): Promise<Day> {
    if (into && (await open(into))) return sameDayIn(j.date, into);
    const next = sameDayIn(j.date, addMonths(startOfMonth(j.date), 1));
    if (monthsBetween(next, ctx.today) > 1 || !(await open(next))) return sameDayIn(j.date, ctx.today);
    // Something that names its month comes round every month. Anything else is more likely to be wanted now than in a month that hasn't begun.
    return next > endOfMonth(ctx.today) && moveMonths(j.description, j.date, next) === j.description ? ctx.today : next;
  }
  const rows = await ctx.db.q('select l.*, a.code, a.name as account, d.name as department, f.name as fund from journal_lines l join accounts a on a.id = l.account_id left join departments d on d.id = l.department_id left join funds f on f.id = l.fund_id where l.org_id = $1 and l.journal_id = $2 order by l.line_no', [ctx.org.id, id]);
  const gone = new Set<string>(), known = Object.fromEntries((['accounts', 'departments', 'funds'] as const).map((k) => [k, new Set(can[k].map((x) => x.id))])) as Record<keyof typeof can, Set<string>>;
  const still = (k: keyof typeof can, x: string | null, name: string): string => { if (!x || known[k].has(x)) return x ?? ''; gone.add(name); return ''; };
  const words = (s: string) => (instead ? s : moveMonths(s, j.date, date)), amount = (n: number) => (n ? money(n, { symbol: false }) : '');
  const lines = rows.map((l) => ({
    accountId: still('accounts', l.account_id, `${l.code} ${l.account}`), departmentId: still('departments', l.department_id, l.department), fundId: still('funds', l.fund_id, l.fund),
    // A line without details of its own takes the journal's, whatever that is changed to.
    description: l.description && l.description !== j.description ? words(l.description) : '', debit: amount(l.debit), credit: amount(l.credit),
  }));
  const later = instead ? null : (await ctx.db.q<Before>(`select j.id, j.number, j.date, j.description from journals j where j.org_id = $1 and j.source = 'manual' and j.status in ('pending','posted') and j.date > $2 and not ${TAKEN_OUT} order by j.date desc, j.number desc`, [ctx.org.id, j.date])).find((x) => alike(x.description, j.description)) ?? null;
  return { from: { id: j.id, number: j.number, date: j.date, description: j.description }, date, description: words(j.description), reverse: !!j.auto_reverse_on, lines, correction: instead, waiting: instead && j.status === 'pending', why: j.status === 'rejected' ? j.declined_why : null, gone: [...gone], later };
}
/** The same kind of entry. A description that is only a date or a number says nothing about its kind. */
const alike = (a: string, b: string): boolean => a === b || (!!kindOf(a) && kindOf(a) === kindOf(b));

const byKind = <T extends Before>(rows: T[]): T[][] => [...Map.groupBy(rows.filter((r) => kindOf(r.description)), (r) => kindOf(r.description)).values()];
const live = (ctx: Ctx, from: Day, to: Day): Promise<Before[]> =>
  ctx.db.q<Before>(`select j.id, j.number, j.date, j.description from journals j where j.org_id = $1 and j.source = 'manual' and j.status in ('draft','pending','posted') and j.date between $2 and $3 and not ${TAKEN_OUT} order by j.date, j.number`, [ctx.org.id, from, to]);
export interface Regular { what: string; last: Before }
/** What has been entered by hand more than once in the last year, with the latest of each. */
export const oftenEntered = async (ctx: Ctx, most = 6): Promise<Regular[]> =>
  byKind(await live(ctx, addMonths(ctx.today, -12), addMonths(ctx.today, 12))).filter((g) => g.length > 1).map((g) => ({ what: plain(g.at(-1)!.description), last: g.at(-1)! })).sort((a, b) => b.last.date.localeCompare(a.last.date) || b.last.number.localeCompare(a.last.number)).slice(0, most);
/** The kinds of journal entered in each of the three months before this one, and whether this month has its own yet. */
export async function everyMonth(ctx: Ctx, p: Pick<Period, 'start_date' | 'end_date'>): Promise<(Regular & { here: boolean })[]> {
  return byKind(await live(ctx, addMonths(p.start_date, -3), p.end_date)).flatMap((g) => {
    const before = g.filter((r) => r.date < p.start_date);
    return new Set(before.map((r) => startOfMonth(r.date))).size === 3 ? [{ what: plain(before.at(-1)!.description), last: before.at(-1)!, here: g.length > before.length }] : [];
  });
}

/** SQL: what each kind of record came to, who turned it down and why. The record is `x`. */
const SAYS = {
  journal: ['journals', '(select sum(l.debit) from journal_lines l where l.org_id = x.org_id and l.journal_id = x.id)', 'x.declined_by', 'x.declined_why'],
  requisition: ['requisitions', '(select sum(nb_cost(l.qty, l.unit_price, 0)) from requisition_lines l where l.org_id = x.org_id and l.requisition_id = x.id)', ...['decided_by', 'comment'].map((k) => `(select p.${k} from approvals p where p.org_id = x.org_id and p.entity_type = 'requisition' and p.entity_id = x.id and p.status = 'rejected' limit 1)`)],
  budget_transfer: ['budget_transfers', 'x.amount', 'x.decided_by', 'x.declined_why'],
  bursary: ['bursary_awards', 'x.award', 'x.approved_by', 'x.declined_why'],
} as const;
export interface Earlier { id: string; number: string; amount: number; declined: boolean; by: string | null; why: string | null }
/** What something takes the place of, latest first, back to the beginning. Taking it back and sending it again doesn't lose what was said the first time. */
export async function earlier(ctx: Ctx, kind: keyof typeof SAYS, id: string): Promise<Earlier[]> {
  const [table, amount, by, why] = SAYS[kind];
  return ctx.db.q<Earlier>(`with recursive back as (select replaces as id, 1 as n from ${table} where org_id = $1 and id = $2 union all select r.replaces, b.n + 1 from back b join ${table} r on r.org_id = $1 and r.id = b.id where b.n < 50)
    select x.id, x.number, coalesce(${amount}, 0) as amount, x.status = 'rejected' as declined, u.name as by, ${why} as why from back b join ${table} x on x.org_id = $1 and x.id = b.id left join users u on u.id = ${by} order by b.n`, [ctx.org.id, id]);
}

export interface Background {
  /** What it was filled in from, so whoever approves it can see whether anything was left as it was. */
  from: (Before & { total: number; same: boolean }) | null;
  before: Earlier[];
  /** It does the same as the one it takes the place of. */
  unchanged: boolean;
  /** Other entries that look like this one, in the same month. */
  like: Before[];
}
/** SQL: what a journal (`j`) does, whatever order its lines are in. */
const MARKS = "(select string_agg(concat_ws(':', l.account_id, coalesce(l.department_id::text, '-'), l.debit, l.credit), ' ' order by l.account_id, l.department_id, l.debit, l.credit) from journal_lines l where l.org_id = j.org_id and l.journal_id = j.id) as marks";
/** What whoever approves a journal would want to know about it, and would otherwise have to look for. */
export async function background(ctx: Ctx, id: string): Promise<Background> {
  const j = await one<Before & { period_id: string; replaces: string | null; started_from: string | null; marks: string }>(ctx, `select j.id, j.number, j.date, j.description, j.period_id, j.replaces, j.started_from, ${MARKS} from journals j where j.org_id = $1 and j.id = $2`, [ctx.org.id, id]);
  const from = j.started_from ? await one<Before & { marks: string; total: number }>(ctx, `select j.id, j.number, j.date, j.description, (select sum(l.debit) from journal_lines l where l.journal_id = j.id) as total, ${MARKS} from journals j where j.org_id = $1 and j.id = $2`, [ctx.org.id, j.started_from]) : null;
  const last = j.replaces ? await one<{ marks: string }>(ctx, `select ${MARKS} from journals j where j.org_id = $1 and j.id = $2`, [ctx.org.id, j.replaces]) : null;
  const others = await ctx.db.q<Before & { marks: string }>(`select j.id, j.number, j.date, j.description, ${MARKS} from journals j where j.org_id = $1 and j.source = 'manual' and j.status in ('pending','posted') and j.period_id = $2 and j.id <> $3 and not ${TAKEN_OUT} order by j.date, j.number`, [ctx.org.id, j.period_id, id]);
  const words = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');
  // The same amounts with a different week or number in the words were told apart by whoever wrote them.
  const like = others.filter((x) => words(x.description) === words(j.description) || (x.marks === j.marks && kindOf(x.description) !== kindOf(j.description)));
  return { from: from && { id: from.id, number: from.number, date: from.date, description: from.description, total: from.total, same: from.marks === j.marks }, before: last ? await earlier(ctx, 'journal', id) : [], unchanged: last?.marks === j.marks, like: like.map(({ marks: _m, ...x }) => x) };
}
