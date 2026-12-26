import { Ctx } from '../context';
import { one } from '../core';
import { kindOf, plain } from '../domain/coding';
import { type Source, yearOf } from '../domain/ledger';
import { Result, Row, col } from './types';
import { addDays, addMonths, Day, monthsBetween, showDate, showMonth, startOfMonth } from '@/lib/dates';
import { money, qtyText, sum } from '@/lib/money';

export interface Link { label: string; href: string }
export interface Reason { text: string; amount: number; links: Link[] }
export interface AccountVariance { accountId: string; code: string; name: string; type: 'income' | 'expense'; departmentId: string | null; department: string | null; actual: number; budget: number; variance: number; worse: boolean }

/**
 * Actual against budget for whole months. The variance is always actual less budget. "Worse" says whether that
 * is bad for profit, because spending more and earning less are both worse but have opposite signs.
 */
export async function againstBudget(ctx: Ctx, from: Day, to: Day, o: { departmentId?: string | null; byDepartment?: boolean } = {}): Promise<AccountVariance[]> {
  const rows = await ctx.db.q<{ id: string; code: string; name: string; type: 'income' | 'expense'; department_id: string | null; department: string | null; actual: number; budget: number }>(
    `with a as (select account_id, ${o.byDepartment ? 'department_id' : 'null::uuid as department_id'}, sum(case when account_type = 'income' then -amount else amount end) as v, 0::numeric as b from ledger_totals where org_id = $1 and date between $2 and $3 and account_type in ('income','expense') and ($4::uuid is null or department_id = $4) group by 1, 2),
      b as (select b.account_id, ${o.byDepartment ? 'b.department_id' : 'null::uuid as department_id'}, 0::numeric as v, sum(b.amount) as b from budgets b join periods p on p.org_id = b.org_id and p.fy = b.fy and p.number = b.period_no where b.org_id = $1 and p.start_date >= $2 and p.end_date <= $3 and ($4::uuid is null or b.department_id = $4) group by 1, 2)
     select x.account_id as id, c.code, c.name, c.type, x.department_id, d.name as department, sum(x.v) as actual, sum(x.b) as budget
     from (select * from a union all select * from b) x join accounts c on c.id = x.account_id left join departments d on d.id = x.department_id
     group by x.account_id, c.code, c.name, c.type, x.department_id, d.name having sum(x.v) <> 0 or sum(x.b) <> 0 order by c.code, d.name nulls first, x.department_id`, [ctx.org.id, from, to, o.departmentId ?? null]);
  return rows.map((r) => ({ accountId: r.id, code: r.code, name: r.name, type: r.type, departmentId: r.department_id, department: r.department, actual: r.actual, budget: r.budget, variance: r.actual - r.budget, worse: r.type === 'income' ? r.actual < r.budget : r.actual > r.budget }));
}

export interface Explained { account: { id: string; code: string; name: string; type: string }; department: string | null; from: Day; to: Day; actual: number; budget: number; variance: number; usual: number; months: number; reasons: Reason[] }
interface Entry { id: string; journal_id: string; number: string; date: Day; amount: number; source: string; source_id: string | null; supplier: string | null; supplier_id: string | null; customer?: string | null; customer_id?: string | null; description: string; journal_description: string; po_id: string | null; po_number: string | null; ref?: string | null }

/** The document behind a ledger entry, named by the number printed on it. */
export const DOC = "p.id as po_id, p.number as po_number, coalesce(bill.supplier_ref, sale.number) as ref";
export const DOC_FROM = "left join grns g on l.source = 'grn' and g.id = l.source_id left join purchase_orders p on p.id = case when l.source = 'order_closed' then l.source_id else g.po_id end left join ap_invoices bill on l.source in ('ap_invoice','ap_credit') and bill.id = l.source_id left join ar_invoices sale on l.source in ('ar_invoice','ar_credit') and sale.id = l.source_id";
export function linkFor(e: Pick<Entry, 'source' | 'source_id' | 'journal_id' | 'number' | 'po_id' | 'po_number' | 'ref'>): Link {
  if (['ap_invoice', 'ap_credit'].includes(e.source) && e.source_id) return { label: e.ref ?? e.number, href: `/payables/${e.source_id}` };
  if (['ar_invoice', 'ar_credit'].includes(e.source) && e.source_id) return { label: e.ref ?? e.number, href: `/receivables/${e.source_id}` };
  if (['grn', 'order_closed'].includes(e.source) && e.po_id) return { label: e.po_number!, href: `/purchasing/orders/${e.po_id}` };
  return { label: e.number, href: `/ledger/journals/${e.journal_id}` };
}

/**
 * Why an account differs from its budget, worked out from its own transactions. It starts from what the
 * account usually costs, then measures each supplier or kind of entry against its own usual month, splitting
 * ordered goods into price and quantity. The reasons always add back to the variance exactly.
 */
export async function explainAccount(ctx: Ctx, accountId: string, from: Day, to: Day, departmentId?: string | null): Promise<Explained> {
  const o = ctx.org.id, dept = departmentId ?? null;
  const account = await one<{ id: string; code: string; name: string; type: 'income' | 'expense' }>(ctx, 'select id, code, name, type from accounts where org_id = $1 and id = $2', [o, accountId], 'Choose an account.');
  const department = dept ? (await one<{ name: string }>(ctx, 'select name from departments where org_id = $1 and id = $2', [o, dept], 'Choose a department.')).name : null;
  const sign = account.type === 'income' ? -1 : 1, unit = account.type === 'income' ? 'earned' : 'spent';
  const [{ budget }] = await ctx.db.q<{ budget: number }>('select coalesce(sum(b.amount),0) as budget from budgets b join periods p on p.org_id = b.org_id and p.fy = b.fy and p.number = b.period_no where b.org_id = $1 and b.account_id = $2 and ($3::uuid is null or b.department_id = $3) and p.start_date >= $4 and p.end_date <= $5', [o, accountId, dept, from, to]);
  // "Usual" is the average of up to six earlier months in NewBooks. Balances brought in from an old system don't count.
  const [{ first }] = await ctx.db.q<{ first: Day | null }>("select min(date) as first from journals where org_id = $1 and status = 'posted' and source not in ('opening','opening_item')", [o]);
  const span = Math.max(1, monthsBetween(from, to) + 1);
  let start = addMonths(startOfMonth(from), -6);
  if (first && startOfMonth(first) > start) start = startOfMonth(first);
  const months = first && start < from ? monthsBetween(start, from) : 0;
  const entries = (await ctx.db.q<Entry>(
    `select l.id, l.journal_id, l.number, l.date, l.amount, l.source, l.source_id, s.name as supplier, l.supplier_id, c.name as customer, c.id as customer_id, coalesce(l.description, l.journal_description) as description, l.journal_description, ${DOC}
     from ledger_lines l left join suppliers s on s.id = l.supplier_id ${DOC_FROM} left join customers c on c.id = coalesce(l.customer_id, sale.customer_id)
     where l.org_id = $1 and l.account_id = $2 and ($3::uuid is null or l.department_id = $3) and l.date between $4 and $5 and l.source not in ('opening','opening_item') order by l.date, l.number, l.line_no`, [o, accountId, dept, months ? start : from, to])).map((e) => ({ ...e, amount: sign * e.amount }));
  const key = (e: Entry) => e.supplier_id ?? e.customer_id ?? kindOf(e.source === 'bank' || e.source === 'depreciation' || !e.description ? e.journal_description : e.journal_description || e.description);
  const groups = new Map<string, { name: string; party: boolean; now: Entry[]; then: Entry[] }>();
  for (const e of entries) {
    const g = groups.get(key(e)) ?? { name: e.supplier ?? e.customer ?? plain(e.journal_description), party: !!(e.supplier ?? e.customer), now: [], then: [] };
    (e.date >= from ? g.now : g.then).push(e); groups.set(key(e), g);
  }
  const items = await itemPrices(ctx, accountId, dept, months ? start : from, to);
  const reasons: Reason[] = [];
  let usualTotal = 0;
  for (const [k, g] of groups) {
    const now = sum(g.now, (e) => e.amount), usual = months ? Math.round((sum(g.then, (e) => e.amount) * span) / months) : 0;
    usualTotal += usual;
    let left = now - usual;
    if (!left) continue;
    const biggest = [...g.now].sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount)), links = uniq(biggest.slice(0, 3).map(linkFor));
    for (const it of items.filter((i) => i.supplier_id === k)) {
      const n = it.lines.filter((x) => x.date >= from), p = it.lines.filter((x) => x.date < from);
      const q1 = sum(n, (x) => x.qty), q0 = sum(p, (x) => x.qty);
      // More can go back in a month than came in it, and then there is nothing to compare.
      if (q1 <= 0 || q0 <= 0 || !months || q0 / months < 2) continue;
      const v1 = sum(n, (x) => Math.round(x.qty * x.price)), p0 = sum(p, (x) => x.qty * x.price) / q0, p1 = v1 / q1, usualQty = (q0 * span) / months;
      const price = Math.round(v1 - q1 * p0), volume = Math.round((q1 - usualQty) * p0);
      const at = uniq(n.map((x) => ({ label: x.number, href: `/purchasing/orders/${x.po_id}` }))).slice(0, 3);
      if (Math.abs(p1 / p0 - 1) >= 0.01 && price) { reasons.push({ text: `${it.description} from ${g.name} cost ${money(Math.round(p1))} each${n.some((x) => x.kept) ? ' with VAT' : ''}, ${p1 > p0 ? 'up' : 'down'} from an average of ${money(Math.round(p0))}`, amount: price, links: at }); left -= price; }
      if (Math.abs(q1 / usualQty - 1) >= 0.05 && volume) { reasons.push({ text: `${qtyText(q1)} of ${it.description} from ${g.name}, against a usual ${qtyText(Math.round(usualQty))}`, amount: volume, links: at }); left -= volume; }
    }
    if (!left) continue;
    const what = [...new Set(biggest.filter((e) => e.amount > 0).slice(0, 2).map((e) => e.description.replace(/^1 x /, '')))].join(' and ');
    const text = !g.now.length ? (g.party ? `Nothing from ${g.name}, usually about ${money(usual, { round: true })}` : `${g.name.toLowerCase() === account.name.toLowerCase() ? 'None' : `${g.name}: none`} this time, usually about ${money(usual, { round: true })}`)
      : !g.then.length && months ? `${g.name}: ${what || 'a new cost'}, which is not a regular ${account.type === 'income' ? 'item' : 'cost'}`
      : left !== now - usual ? `Other changes with ${g.name}`
      : now < 0 && usual > 0 ? `${g.name}: ${money(-now, { round: true })} came back, against a usual ${money(usual, { round: true })} ${unit}`
      : `${g.name}: ${money(now, { round: true })} ${unit} against a usual ${money(usual, { round: true })}${what && !what.startsWith(g.name) ? `. ${what}` : ''}`;
    reasons.push({ text, amount: left, links });
  }
  const actual = sum(entries.filter((e) => e.date >= from), (e) => e.amount), base = usualTotal - budget;
  const all = reasons.sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount));
  // Keep what matters, and put the rest on one line so that nothing is lost.
  const floor = Math.max(5_000, Math.abs(actual - budget) * 0.05), keep = all.filter((r, i) => i < 6 && Math.abs(r.amount) >= floor), small = all.filter((r) => !keep.includes(r));
  if (small.length) keep.push(small.length === 1 ? small[0] : { text: `${small.length} smaller changes`, amount: sum(small, (r) => r.amount), links: [] });
  if (base) keep.push({ text: !months ? 'There are no earlier months to compare with, so this is the whole budget' : budget ? `A usual ${span === 1 ? 'month' : `${span} months`} here comes to ${money(usualTotal, { round: true })}, and the budget is ${money(budget, { round: true })}` : `There is no budget here, and a usual ${span === 1 ? 'month' : `${span} months`} comes to ${money(usualTotal, { round: true })}`, amount: base, links: [{ label: 'Budget', href: '/budgets' }] });
  return { account, department, from, to, actual, budget, variance: actual - budget, usual: usualTotal, months, reasons: keep.filter((r) => r.amount) };
}
const uniq = (ls: Link[]) => [...new Map(ls.map((l) => [l.href, l])).values()];

async function itemPrices(ctx: Ctx, accountId: string, dept: string | null, from: Day, to: Day) {
  // What one of them really cost, which includes any VAT that can't be reclaimed.
  const rows = await ctx.db.q<{ supplier_id: string; description: string; date: Day; qty: number; price: number; kept: boolean; po_id: string; number: string }>(
    `select o.supplier_id, l.description, g.date, gl.qty, (l.unit_price * (10000 + l.cost_vat_rate) / 10000.0)::float8 as price, l.cost_vat_rate > 0 as kept, o.id as po_id, o.number from grn_lines gl join grns g on g.id = gl.grn_id join po_lines l on l.id = gl.po_line_id join purchase_orders o on o.id = l.po_id
     where gl.org_id = $1 and l.account_id = $2 and ($3::uuid is null or o.department_id = $3) and g.date between $4 and $5 order by g.date, g.number, l.line_no`, [ctx.org.id, accountId, dept, from, to]);
  const by = new Map<string, { supplier_id: string; description: string; lines: typeof rows }>();
  for (const r of rows) { const k = `${r.supplier_id}|${r.description.toLowerCase()}`, v = by.get(k) ?? { supplier_id: r.supplier_id, description: r.description, lines: [] }; v.lines.push(r); by.set(k, v); }
  return [...by.values()];
}

export interface Spending { from: Day; to: Day; label: string; actual: number; budget: number; variance: number; accounts: Explained[]; rest: { count: number; variance: number } }
/** Total spending against budget, with the accounts behind most of the difference explained. */
export async function explainSpending(ctx: Ctx, from: Day, to: Day, departmentId?: string | null, top = 6): Promise<Spending> {
  const rows = (await againstBudget(ctx, from, to, { departmentId })).filter((r) => r.type === 'expense' && r.code !== '9000');
  const actual = sum(rows, (r) => r.actual), budget = sum(rows, (r) => r.budget);
  const ranked = [...rows].sort((a, b) => Math.abs(b.variance) - Math.abs(a.variance)).filter((r) => r.variance), picked = ranked.slice(0, top);
  const accounts: Explained[] = [];
  for (const r of picked) accounts.push(await explainAccount(ctx, r.accountId, from, to, departmentId));
  const rest = ranked.slice(top);
  return { from, to, label: monthsBetween(from, to) === 0 ? showMonth(from) : `${showDate(from)} to ${showDate(to)}`, actual, budget, variance: actual - budget, accounts, rest: { count: rest.length, variance: sum(rest, (r) => r.variance) } };
}

export interface Cause extends Explained { effect: number }
/** Why the result differs from budget: income and costs together, ranked by what each did to the bottom line. */
export async function explainResult(ctx: Ctx, from: Day, to: Day, departmentId?: string | null, top = 6): Promise<{ actual: number; budget: number; variance: number; causes: Cause[]; rest: { count: number; effect: number } }> {
  const rows = (await againstBudget(ctx, from, to, { departmentId })).filter((r) => r.code !== '9000').map((r) => ({ ...r, sign: r.type === 'income' ? 1 : -1 }));
  const ranked = rows.filter((r) => r.variance).sort((a, b) => Math.abs(b.variance) - Math.abs(a.variance)), causes: Cause[] = [];
  for (const r of ranked.slice(0, top)) causes.push({ ...(await explainAccount(ctx, r.accountId, from, to, departmentId)), effect: r.sign * r.variance });
  const rest = ranked.slice(top), actual = sum(rows, (r) => r.sign * r.actual), budget = sum(rows, (r) => r.sign * r.budget);
  return { actual, budget, variance: actual - budget, causes, rest: { count: rest.length, effect: sum(rest, (r) => r.sign * r.variance) } };
}

const COMPARED = 'Reasons compare each supplier or cost with its own average over up to six earlier months. They always add up to the difference.';
/** Causes and their reasons as rows: each account in bold, with what lies behind it underneath. */
export function reasonsTable(why: Awaited<ReturnType<typeof explainResult>>, from: Day, to: Day): Result {
  return {
    cols: [col('what', 'Account and reason'), col('actual', 'Actual', 'money'), col('budget', 'Budget', 'money'), col('effect', 'Effect on the result', 'money')],
    rows: why.causes.flatMap((c): Row[] => [
      { cells: { what: c.account.name, actual: c.actual, budget: c.budget, effect: c.effect }, href: `/ledger/accounts/${c.account.id}?from=${from}&to=${to}`, style: 'sub' },
      ...c.reasons.map((r) => ({ cells: { what: r.text, effect: c.account.type === 'income' ? r.amount : -r.amount }, href: r.links[0]?.href ?? null })),
    ]),
    total: { what: `Total difference${why.rest.count ? `, with ${why.rest.count} other account${why.rest.count === 1 ? '' : 's'}` : ''}`, actual: why.actual, budget: why.budget, effect: why.variance }, notes: [COMPARED],
  };
}
/** The same for a single account. */
export function accountTable(e: Explained): Result {
  return { cols: [col('what', 'Reason'), col('amount', 'Effect', 'money')], rows: [{ cells: { what: 'Budget', amount: e.budget }, style: 'sub', href: '/budgets' }, ...e.reasons.map((r): Row => ({ cells: { what: r.text, amount: r.amount }, href: r.links[0]?.href ?? null }))], total: { what: 'Actual', amount: e.actual }, notes: [COMPARED] };
}

export interface Movement { account: { id: string; code: string; name: string; type: string }; from: Day; to: Day; opening: number; closing: number; rows: { what: string; amount: number; count: number; links: Link[] }[] }
/** The same as SOURCES, for many entries at once. */
const SEVERAL: Record<Source, string> = {
  manual: 'Journals', opening: 'Brought forward', opening_item: 'Brought forward', reversal: 'Reversed',
  grn: 'Goods received', order_closed: 'Orders closed with nothing more to come', ap_invoice: 'Supplier invoices', ap_credit: 'Supplier credit notes', payment: 'Payments to suppliers', payment_run: 'Payments to suppliers',
  ar_invoice: 'Sales invoices', ar_credit: 'Credit notes to customers', receipt: 'Received from customers', refund: 'Paid back', write_off: 'Written off', bank: 'Bank entries',
  accrual: 'Accruals posted', prepayment: 'Moved to the months they cover', depreciation: 'Depreciation', disposal: 'Disposals', revaluation: 'Month end exchange rates', exchange: 'Exchange differences',
  stock_issue: 'Cost of stock sold', stock_adjust: 'Stock written off or found', stock_count: 'Stock counts', stock_opening: 'Stock already held', stock_price: 'Changes in what stock cost',
  payroll: 'Pay runs', pay_payment: 'Pay and deductions paid', vat_return: 'VAT returns', import_vat: 'VAT on goods from abroad', bursary: 'Bursaries approved',
};
const several = (s: string): string => SEVERAL[s as Source] ?? s;
/** Everything that moved a balance between two dates, grouped by what it was. Opening plus the rows is always closing. */
export async function explainMovement(ctx: Ctx, accountId: string, from: Day, to: Day): Promise<Movement> {
  const account = await one<{ id: string; code: string; name: string; type: string }>(ctx, 'select id, code, name, type from accounts where org_id = $1 and id = $2', [ctx.org.id, accountId], 'Choose an account.');
  const sign = ['liability', 'equity', 'income'].includes(account.type) ? -1 : 1, yearly = ['income', 'expense'].includes(account.type) ? yearOf(ctx, from).start : '0001-01-01';
  const [{ opening }] = await ctx.db.q<{ opening: number }>('select coalesce(sum(amount),0) as opening from ledger_totals where org_id = $1 and account_id = $2 and date < $3 and date >= $4', [ctx.org.id, accountId, from, yearly]);
  const es = await ctx.db.q<Entry & { reversed: string | null }>(
    `select l.id, l.journal_id, l.number, l.date, l.amount, l.source, l.source_id, s.name as supplier, l.supplier_id, coalesce(l.description, l.journal_description) as description, l.journal_description, ${DOC}, r.source as reversed
     from ledger_lines l left join suppliers s on s.id = l.supplier_id ${DOC_FROM} left join journals j on j.id = l.journal_id left join journals r on r.id = j.reversal_of
     where l.org_id = $1 and l.account_id = $2 and l.date between $3 and $4 order by l.date, l.number, l.line_no`, [ctx.org.id, accountId, from, to]);
  const by = new Map<string, { what: string; amount: number; count: number; all: Entry[] }>();
  for (const e of es) {
    const kind = e.source === 'reversal' ? `${e.reversed ? several(e.reversed) : 'Entries'}, reversed` : several(e.source);
    const who = ['manual', 'bank', 'accrual', 'reversal'].includes(e.source) ? (e.supplier ?? plain(e.source === 'bank' ? e.journal_description : e.journal_description.replace(/^Reversal of [A-Z]+-\d+[:,]?\s*/i, ''))) : e.supplier;
    const what = who ? `${kind}: ${who}` : kind, v = by.get(what) ?? { what, amount: 0, count: 0, all: [] };
    v.amount += sign * e.amount; v.count++; v.all.push(e); by.set(what, v);
  }
  const rows = [...by.values()].filter((r) => r.amount).sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount)).map(({ all, ...r }) => ({ ...r, links: uniq(all.sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount)).slice(0, 3).map(linkFor)) }));
  const start = sign * opening || 0;
  return { account, from, to, opening: start, closing: start + sum(rows, (r) => r.amount), rows };
}
/** The latest month that has finished. Comparing half a month with a whole month's budget would mislead. */
export function lastMonth(ctx: Ctx): { from: Day; to: Day } {
  const from = addMonths(startOfMonth(ctx.today), -1);
  return { from, to: addDays(startOfMonth(ctx.today), -1) };
}
