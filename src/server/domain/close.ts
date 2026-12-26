import { Ctx, UserError, allowed, asSystem, hasModule, inTx, need, still, usesCurrencies } from '../context';
import { audit, maybe, one } from '../core';
import { balanceOf, control, post, reverse, Period, balanceSheet, periodFor } from './ledger';
import { bankAccounts, reconcile } from './banking';
import { depreciationDue, registerAgrees, unlisted } from './assets';
import { movesDue, offSchedule, suggestAdvance } from './advance';
import { everyMonth } from './again';
import { usedBy } from './cover';
import { kindOf, plain } from './coding';
import { accruedOn, reclaims, toBill } from './tax-codes';
import { openPurchases, openSales } from './receivables';
import { keepsStock, stockAgrees } from './stock';
import { payChecks } from './pay-owed';
import { revaluationDue } from './currencies';
import { cash, nameOf } from '@/lib/currency';
import { addDays, addMonths, Day, showDate } from '@/lib/dates';
import { lineTotal, money, sum } from '@/lib/money';
import { few, listed } from '@/lib/words';

export interface Check { key: string; title: string; state: 'done' | 'todo' | 'note'; detail: string; href?: string; /** What the link does, when it does more than open something. */ go?: string; action?: 'depreciation' | 'accruals' | 'advance' | 'revalue' }

/** Goods received and not invoiced, line by line, less any that nobody will bill, and the credits owed for what was billed and isn't here. It must always equal the accrual account. */
export async function grniSchedule(ctx: Ctx) {
  const rows = await ctx.db.q<any>("select p.*, s.name as supplier from po_line_positions p join suppliers s on s.id = p.supplier_id where p.org_id = $1 and p.received <> p.invoiced + p.not_billed order by p.po_number, p.line_no", [ctx.org.id]);
  return rows.map((r) => ({ ...r, left: toBill(r), value: accruedOn(r) })) as (typeof rows[number] & { left: number; value: number })[];
}
export async function controlChecks(ctx: Ctx, at: Day): Promise<{ name: string; ledger: number; detail: number; difference: number; href: string }[]> {
  const bal = async (c: string, d: Day | null) => (await ctx.db.q<{ b: number }>('select coalesce(sum(amount),0) as b from ledger_totals where org_id = $1 and control = $2 and ($3::date is null or date <= $3)', [ctx.org.id, c, d]))[0].b;
  const ap = -(await bal('ap', at)), apl = sum(await openPurchases(ctx, at), (i) => i.outstanding);
  const ar = await bal('ar', at), arl = sum(await openSales(ctx, at), (i) => i.outstanding);
  // Quantities are held as they stand now, so this one is compared across the whole ledger.
  const gr = -(await bal('grni', null)), grl = sum(await grniSchedule(ctx), (g) => g.value);
  // What the stock list comes to on the day, against the account that holds what all of it cost. Only where stock is kept.
  const st = await keepsStock(ctx) ? await stockAgrees(ctx, at) : null;
  // The asset register, once something is on it. Two accounts can be out and hide each other in the total, so any that differ are named.
  const fixed = await keepsAssets(ctx) ? await registerAgrees(ctx) : [], out = fixed.filter((a) => a.ledger !== a.register), net = sum(fixed, (a) => a.ledger);
  return [
    { name: 'Trade creditors', ledger: ap, detail: apl, difference: ap - apl, href: '/reports/aged-creditors' },
    { name: 'Trade debtors', ledger: ar, detail: arl, difference: ar - arl, href: '/reports/aged-debtors' },
    { name: 'Goods received not invoiced', ledger: gr, detail: grl, difference: gr - grl, href: '/reports/grni' },
    ...(st?.account && (st.items || st.ledger) ? [{ name: 'Stock', ledger: st.ledger, detail: st.items, difference: st.ledger - st.items, href: '/stock' }] : []),
    ...(out.length ? out.map((a) => ({ name: `${a.code} ${a.name}`, ledger: a.ledger, detail: a.register, difference: a.ledger - a.register, href: '/assets' })) : fixed.length ? [{ name: 'Fixed assets', ledger: net, detail: net, difference: 0, href: '/assets' }] : []),
  ];
}
/** Whether an asset register is kept here. Where nothing is on it, the accounts for fixed assets are like any others. */
const keepsAssets = async (ctx: Ctx): Promise<boolean> => hasModule(ctx.org, 'assets') && !!(await maybe(ctx, 'select 1 from assets where org_id = $1 limit 1', [ctx.org.id]));

export interface Accrual { key: string; why: string; description: string; accountId: string; account: string; departmentId: string | null; fundId: string | null; supplierId: string; supplier: string; amount: number }
/** Costs that belong to the month but have no entry yet: invoices still waiting, and regular bills that haven't come. */
export async function suggestAccruals(ctx: Ctx, p: Period): Promise<Accrual[]> {
  const out: Accrual[] = [];
  const done = new Set((await ctx.db.q<{ description: string }>("select l.description from ledger_lines l where l.org_id = $1 and l.source = 'accrual' and l.date = $2 and l.debit > 0", [ctx.org.id, p.end_date])).map((r) => r.description));
  const unposted = await ctx.db.q<any>("select l.id, l.description, l.net + case when a.vat_blocked or not $4::boolean then l.vat else 0 end as cost, l.account_id, l.department_id, l.fund_id, a.code, a.name, l.covers_from, l.covers_to, i.supplier_ref, i.supplier_id, s.name as supplier, i.status from ap_invoice_lines l join ap_invoices i on i.id = l.invoice_id join accounts a on a.id = l.account_id join suppliers s on s.id = i.supplier_id where l.org_id = $1 and i.kind = 'invoice' and i.po_id is null and i.status in ('captured','on_hold','approval') and i.invoice_date between $2 and $3 and a.type = 'expense' and l.net > 0 order by s.name, i.number, l.line_no", [ctx.org.id, p.start_date, p.end_date, reclaims(ctx.org, p.end_date)]);
  for (const u of unposted) {
    // A bill for December that comes in November belongs to December, so only what it covers by the end of this month is missing.
    const part = u.covers_to > p.end_date, amount = part ? usedBy(u.cost, u.covers_from, u.covers_to, p.end_date) : u.cost;
    if (amount) out.push({ key: `inv:${u.id}`, why: `Invoice ${u.supplier_ref} has arrived and is waiting for approval${part ? `. This is the part of its ${money(u.cost)} that belongs to the months up to now` : ''}`, description: `${u.supplier} ${u.supplier_ref}: ${u.description}`, accountId: u.account_id, account: `${u.code} ${u.name}`, departmentId: u.department_id, fundId: u.fund_id, supplierId: u.supplier_id, supplier: u.supplier, amount });
  }
  // A regular bill is the same kind of charge from the same supplier, billed at least three times in the last three
  // months. Counting bills and not months means one that came late doesn't hide the next one that goes missing.
  const bills = await ctx.db.q<any>(
    `select l.supplier_id, s.name as supplier, l.account_id, l.account_code as code, l.account_name as name, l.department_id, l.fund_id, l.source_id, l.date, coalesce(l.description, l.account_name) as description, l.amount
     from ledger_lines l join suppliers s on s.id = l.supplier_id where l.org_id = $1 and l.source = 'ap_invoice' and l.account_type = 'expense' and l.date >= $2 and l.date <= $3 order by l.date, l.number, l.line_no`, [ctx.org.id, addMonths(p.start_date, -3), p.end_date]);
  const groups = new Map<string, any[]>();
  for (const x of bills) { const k = `${x.supplier_id}:${x.account_id}:${x.department_id ?? ''}:${kindOf(x.description)}`; groups.set(k, [...(groups.get(k) ?? []), x]); }
  for (const [k, xs] of groups) {
    const before = xs.filter((x) => x.date < p.start_date), n = new Set(before.map((x) => x.source_id)).size, r = xs[xs.length - 1], total = sum(before, (x) => x.amount);
    if (n < 3 || total <= 0 || xs.some((x) => x.date >= p.start_date && x.amount > 0) || unposted.some((u) => u.supplier_id === r.supplier_id && u.account_id === r.account_id)) continue;
    out.push({ key: `reg:${k}`, why: `${n} of these came in the last three months and none has arrived for this one. The amount is their average.`, description: `${r.supplier}: ${plain(r.description)}, ${p.name}`, accountId: r.account_id, account: `${r.code} ${r.name}`, departmentId: r.department_id, fundId: r.fund_id, supplierId: r.supplier_id, supplier: r.supplier, amount: Math.round(total / n) });
  }
  return out.filter((a) => !done.has(a.description));
}

/** Posts the accrual on the last day of the month and its reversal on the first day of the next. */
export async function postAccrual(ctx: Ctx, periodId: string, key: string, amount?: number): Promise<string> {
  need(ctx, 'journal.draft');
  return inTx(ctx, async (c) => {
    const p = await one<Period>(c, 'select * from periods where org_id = $1 and id = $2', [c.org.id, periodId]);
    const s = (await suggestAccruals(c, p)).find((x) => x.key === key);
    if (!s) throw new UserError('That accrual is no longer needed. It may already have been posted.');
    const value = amount ?? s.amount;
    if (!(value > 0)) throw new UserError('Enter an amount to accrue.');
    const acc = await control(c, 'accruals');
    const j = await post(c, { date: p.end_date, description: `Accrual: ${s.description}`, source: 'accrual', lines: [{ accountId: s.accountId, debit: value, departmentId: s.departmentId, fundId: s.fundId, supplierId: s.supplierId, description: s.description }, { accountId: acc.id, credit: value, fundId: s.fundId, supplierId: s.supplierId, description: s.description }] });
    const next = await periodFor(c, addDays(p.end_date, 1));
    await reverse(asSystem(c), j.id, next.start_date, 'the accrual ends with the month');
    await audit(c, 'period', p.id, 'accrued', `${money(value)} accrued for ${s.description}. It reverses on ${showDate(next.start_date)}.`);
    return j.number;
  });
}

/** What is owed or held in other currencies has to be in the books at what it is worth on the last day. */
async function ratesCheck(ctx: Ctx, p: Period): Promise<Check[]> {
  if (!usesCurrencies(ctx.org)) return [];
  const { held, due, missing } = await revaluationDue(ctx, p.end_date), title = 'Other currencies at the month end rate', href = `/rates?month=${p.end_date.slice(0, 7)}`;
  if (!held.length && !due.length) return [];
  if (missing.length) return [{ key: 'rates', title, state: 'todo', detail: `There is no rate for ${listed(missing.map(nameOf))} at ${showDate(p.end_date)}.`, href }];
  const rough = [...new Set(held.filter((h) => h.close!.how !== 'day').map((h) => h.currency))], [{ last }] = await ctx.db.q<{ last: Day }>('select max(end_date) as last from periods where org_id = $1 and fy = $2', [ctx.org.id, p.fy]);
  // The rate on the day itself is what the accounts for the year are meant to use. For the months between, HMRC's is close enough.
  const ask = rough.length && p.end_date === last ? ` The year ends here, so enter the rate on the day for ${listed(rough.map(nameOf))} if it was different from HMRC's.` : '', change = sum(due, (d) => d.amount);
  return [{ key: 'rates', title, state: due.length ? 'todo' : ask ? 'note' : 'done', href, action: due.length ? 'revalue' : undefined, detail: due.length ? `${change === 0 ? 'Gains and losses that cancel out have' : `${change > 0 ? 'A gain' : 'A loss'} of ${money(Math.abs(change))} has`} still to be posted, because the rates have moved.${ask}` : `Everything is in the books at what it was worth on ${showDate(p.end_date)}.${ask}` }];
}

export async function closeChecks(ctx: Ctx, p: Period): Promise<Check[]> {
  const out: Check[] = [];
  const at = p.end_date;
  const earlier = await maybe<{ name: string }>(ctx, "select name from periods where org_id = $1 and status = 'open' and end_date < $2 and exists (select 1 from journals j where j.period_id = periods.id and j.status = 'posted') order by start_date limit 1", [ctx.org.id, p.start_date]);
  out.push({ key: 'order', title: 'Earlier months closed', state: earlier ? 'todo' : 'done', detail: earlier ? `${earlier.name} is still open. Close it first.` : 'Nothing earlier is open.', href: '/close' });
  const jn = await ctx.db.q<{ number: string }>("select number from journals where org_id = $1 and period_id = $2 and status in ('draft','pending') order by number", [ctx.org.id, p.id]);
  out.push({ key: 'journals', title: 'Journals approved', state: jn.length ? 'todo' : 'done', detail: jn.length ? `${jn.map((j) => j.number).join(', ')} ${jn.length === 1 ? 'is' : 'are'} waiting for approval.` : 'No journals are waiting.', href: '/ledger/journals' });
  // Nobody notices a journal that isn't there, so the ones that come every month are looked for.
  const pay = await payChecks(ctx, p), all = await everyMonth(ctx, p);
  // Once pay is run here, nobody will enter the payroll journal that used to come every month.
  const old = pay.length ? new Set((await ctx.db.q<{ id: string }>("select distinct l.journal_id as id from journal_lines l join accounts a on a.id = l.account_id where l.org_id = $1 and l.journal_id = any($2::uuid[]) and a.control = 'wages'", [ctx.org.id, all.map((r) => r.last.id)])).map((x) => x.id)) : new Set<string>();
  const usual = all.filter((r) => r.here || !old.has(r.last.id)), missing = usual.filter((r) => !r.here);
  for (const r of missing) out.push({ key: `usual:${r.last.id}`, title: `${r.what}: no journal yet`, state: 'note', detail: `One was entered in each of the last three months, most recently ${r.last.number}.`, ...(allowed(ctx, 'journal.draft') ? { href: `/ledger/journals/new?from=${r.last.id}&month=${p.start_date}`, go: 'Enter it' } : { href: `/ledger/journals/${r.last.id}` }) });
  if (usual.length && !missing.length) out.push({ key: 'usual', title: 'Regular journals entered', state: 'done', detail: `${usual.length === 1 ? 'This comes every month and is in' : 'These come every month and are in'}: ${listed(usual.map((r) => r.what))}.`, href: '/ledger/journals' });
  out.push(...pay);
  for (const b of await bankAccounts(ctx)) {
    const r = await reconcile(ctx, b.id, at);
    const lines = r.notInLedger.length;
    const bad = r.difference !== 0;
    // An account with no movement in its statement or ledger has nothing to reconcile.
    const idle = !r.lastLine && r.ledger === r.statement;
    const stale = !idle && (!r.lastLine || r.lastLine < p.start_date) && r.notAtBank.length > 0;
    out.push({ key: `bank:${b.id}`, title: `${b.name} reconciled`, state: bad || lines || stale ? 'todo' : 'done', href: `/banking?account=${b.id}`,
      detail: bad ? `There is an unexplained difference of ${cash(Math.abs(r.difference), b.currency)}.` : lines ? `${lines} statement line${lines === 1 ? '' : 's'} still to match.` : stale ? 'No statement has been imported for this month.' : r.notAtBank.length ? `Agreed. ${r.notAtBank.length} entr${r.notAtBank.length === 1 ? 'y has' : 'ies have'} not reached the bank yet, ${cash(sum(r.notAtBank, (x) => x.amount), b.currency)} in total.` : `Agreed at ${cash(r.statement, b.currency)}.` });
  }
  out.push(...await ratesCheck(ctx, p));
  for (const c of await controlChecks(ctx, at)) out.push({ key: `control:${c.name}`, title: `${c.name} agreed to the detail`, state: c.difference ? 'todo' : 'done', detail: c.difference ? `The ledger says ${money(c.ledger)} and the detail adds up to ${money(c.detail)}.` : `Both are ${money(c.ledger)}.`, href: c.href });
  const sus = await control(ctx, 'suspense'), held = await balanceOf(ctx, sus.id, at);
  out.push({ key: 'suspense', title: 'Suspense cleared', state: held ? 'todo' : 'done', detail: held ? `${money(Math.abs(held))} is in suspense and needs its proper account.` : 'Nothing is in suspense.', href: `/ledger/accounts/${sus.id}` });
  const dep = await depreciationDue(ctx, p);
  out.push({ key: 'depreciation', title: 'Depreciation posted', state: dep.length ? 'todo' : 'done', detail: dep.length ? `${money(sum(dep, (d) => d.amount))} to post on ${dep.length} asset${dep.length === 1 ? '' : 's'}.` : 'Nothing left to post.', href: '/assets', action: dep.length ? 'depreciation' : undefined });
  if (hasModule(ctx.org, 'assets')) {
    // Depreciation can only be charged on what is on the register, so a month can look finished while something is missing from it.
    const waiting = await unlisted(ctx), [none] = await keepsAssets(ctx) ? [] : await ctx.db.q<{ n: number }>("select coalesce(sum(t.amount), 0) as n from ledger_totals t join accounts a on a.id = t.account_id where t.org_id = $1 and a.fs_line = 'fixed_assets'", [ctx.org.id]), held = none ? none.n - sum(waiting, (w) => w.amount) : 0;
    const say = [waiting.length && `${money(sum(waiting, (w) => w.amount))} of what was bought isn't on the asset register yet, so no depreciation is charged on it: ${few([...new Set(waiting.map((w) => w.what))], 4)}.`, held && `The ledger has ${money(held)} of fixed assets and none of it is on the asset register, so no depreciation is worked out.`].filter(Boolean);
    if (say.length) out.push({ key: 'register', title: 'Everything bought to keep is on the asset register', state: 'note', detail: say.join(' '), href: '/assets' });
  }
  const acc = await suggestAccruals(ctx, p);
  out.push({ key: 'accruals', title: 'Missing costs accrued', state: acc.length ? 'note' : 'done', detail: acc.length ? `${acc.length} cost${acc.length === 1 ? '' : 's'} may be missing, about ${money(sum(acc, (a) => a.amount))}.` : 'No missing costs were found.', action: acc.length ? 'accruals' : undefined });
  const moves = await movesDue(ctx, p), later = await suggestAdvance(ctx, p), odd = (await offSchedule(ctx, at)).filter((o) => o.difference), n = moves.length;
  out.push({ key: 'advance', title: 'Amounts paid in advance shared out', state: n ? 'todo' : later.length || odd.length ? 'note' : 'done', href: '/advance', action: n || later.length ? 'advance' : undefined,
    detail: [n && `${money(sum(moves, (m) => Math.abs(m.move)))} to move between months, on ${n} item${n === 1 ? '' : 's'}.`, later.length && `${later.length} bill${later.length === 1 ? ' or sale covers' : 's or sales cover'} later months, with ${money(sum(later, (l) => l.later))} that belongs to them.`, ...odd.map((o) => `${o.name} has ${money(o.ledger)} in the ledger and ${money(o.schedule)} on the schedule.`)].filter(Boolean).join(' ') || 'Every cost and sale is in the months it covers.' });
  const wait = await ctx.db.q<{ n: number }>("select count(*) as n from tasks where org_id = $1 and kind = 'confirm_receipt' and status = 'open' and due_on <= $2", [ctx.org.id, at]);
  out.push({ key: 'receipts', title: 'Deliveries confirmed', state: wait[0].n ? 'note' : 'done', detail: wait[0].n ? `${wait[0].n} deliver${wait[0].n === 1 ? 'y was' : 'ies were'} due by month end and ${wait[0].n === 1 ? 'has' : 'have'} not been confirmed. Reminders are going out.` : 'Nothing due by month end is unconfirmed.', href: '/work' });
  const bs = await balanceSheet(ctx, at);
  out.push({ key: 'balance', title: 'The balance sheet balances', state: bs.balances ? 'done' : 'todo', detail: `Net assets ${money(bs.netAssets)}, capital and reserves ${money(bs.equity)}.`, href: '/reports/balance-sheet' });
  return out;
}

/** The month to work on next: the first that has finished, has something in it and is still open. */
export const monthToClose = (ctx: Ctx): Promise<Period | null> => maybe<Period>(ctx, "select p.* from periods p where p.org_id = $1 and p.status = 'open' and p.end_date < $2 and exists (select 1 from journals j where j.period_id = p.id and j.status = 'posted') order by p.start_date limit 1", [ctx.org.id, ctx.today]);
export const closeChecksFor = (reader: Ctx): Promise<{ period: Period; checks: Check[] } | null> => still(reader, async (ctx) => {
  const p = await monthToClose(ctx);
  return p ? { period: p, checks: await closeChecks(ctx, p) } : null;
});
export async function closePeriod(ctx: Ctx, periodId: string): Promise<void> {
  need(ctx, 'period.close');
  await inTx(ctx, async (c) => {
    const p = await one<Period>(c, 'select * from periods where org_id = $1 and id = $2 for update', [c.org.id, periodId]);
    if (p.status === 'closed') throw new UserError(`${p.name} is already closed.`);
    if (p.end_date >= c.today) throw new UserError(`${p.name} hasn't finished yet.`);
    const todo = (await closeChecks(c, p)).filter((k) => k.state === 'todo');
    if (todo.length) throw new UserError(`${p.name} can't be closed until ${todo.length === 1 ? 'this is' : 'these are'} done: ${todo.map((t) => t.title.toLowerCase()).join(', ')}.`);
    await c.db.q("update periods set status = 'closed', closed_at = nb_now(), closed_by = $2 where id = $1", [p.id, c.userId]);
    // Months before the first transaction hold nothing, so they close with it.
    await c.db.q("update periods set status = 'closed', closed_at = nb_now(), closed_by = $3 where org_id = $1 and status = 'open' and end_date < $2", [c.org.id, p.start_date, c.userId]);
    await audit(c, 'period', p.id, 'closed', `${p.name} closed`);
  });
}
export async function reopenPeriod(ctx: Ctx, periodId: string, reason: string): Promise<void> {
  need(ctx, 'period.close');
  if (!reason.trim()) throw new UserError('Say why the month needs to be reopened.');
  await inTx(ctx, async (c) => {
    const p = await one<Period>(c, 'select * from periods where org_id = $1 and id = $2 for update', [c.org.id, periodId]);
    if (p.status !== 'closed') throw new UserError(`${p.name} is already open.`);
    const later = await maybe<{ name: string }>(c, "select name from periods where org_id = $1 and status = 'closed' and start_date > $2 order by start_date desc limit 1", [c.org.id, p.end_date]);
    if (later) throw new UserError(`Reopen ${later.name} first. Months are reopened in reverse order.`);
    const signed = await maybe<{ ends_on: Day }>(c, "select ends_on from yearly_accounts where org_id = $1 and status = 'approved' and starts_on <= $2 and ends_on >= $3", [c.org.id, p.end_date, p.start_date]);
    if (signed) throw new UserError(`${p.name} is part of the yearly accounts to ${showDate(signed.ends_on)}, which the directors have approved. Take the approval back first, or put the change in a later month.`);
    await c.db.q("update periods set status = 'open', closed_at = null, closed_by = null where id = $1", [p.id]);
    await audit(c, 'period', p.id, 'reopened', `${p.name} reopened: ${reason}`);
  });
}
