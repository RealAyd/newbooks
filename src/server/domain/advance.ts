import { Ctx, UserError, asSystem, inTx, need } from '../context';
import { audit, automated, finishTasks, one, raiseTask } from '../core';
import { usedBy } from './cover';
import { type Line, type Period, control, post } from './ledger';
import { type Day, addDays, daysBetween, endOfMonth, isDay, showDate, showMonth, startOfMonth } from '@/lib/dates';
import { type Pence, money, mulDiv, sum } from '@/lib/money';

// Costs paid in advance and income received in advance. Each amount is shared over the days it covers. The part for later
// months waits in prepayments, or in deferred income, and reaches its own month when that month is closed.

export interface Deferral {
  id: string; kind: 'cost' | 'income'; description: string; bill_line_id: string | null; sale_line_id: string | null; supplier_id: string | null; customer_id: string | null;
  account_id: string; department_id: string | null; fund_id: string | null; amount: Pence; starts: Day; ends: Day; posted_on: Day; opening: Pence; stopped_on: Day | null; stopped_why: string | null;
}
/** One amount as it stood on a day: what the ledger is holding for it, and what it ought to be holding. */
export interface Standing extends Deferral { party: string | null; account: string; department: string | null; doc: string | null; ref: string | null; held: Pence; unused: Pence }

/** What should be waiting at the end of a day. Nothing is until the amount has reached the ledger, or once it has been stopped. */
export const unusedAt = (d: Pick<Deferral, 'amount' | 'starts' | 'ends' | 'posted_on' | 'stopped_on'>, at: Day): Pence => (at < d.posted_on || (d.stopped_on && d.stopped_on <= at) ? 0 : d.amount - usedBy(d.amount, d.starts, d.ends, at));

const ROW = `select d.*, coalesce(s.name, c.name) as party, a.code || ' ' || a.name as account, t.name as department, coalesce('/payables/' || b.invoice_id, '/receivables/' || r.invoice_id) as doc, coalesce(bi.supplier_ref, ri.number) as ref
  from deferrals d join accounts a on a.id = d.account_id left join suppliers s on s.id = d.supplier_id left join customers c on c.id = d.customer_id left join departments t on t.id = d.department_id
  left join ap_invoice_lines b on b.id = d.bill_line_id left join ap_invoices bi on bi.id = b.invoice_id left join ar_invoice_lines r on r.id = d.sale_line_id left join ar_invoices ri on ri.id = r.invoice_id`;
/** Everything with something still waiting on a day, or that should have. The amounts held always add up to what this schedule has put in the ledger. */
export async function schedule(ctx: Ctx, at: Day): Promise<Standing[]> {
  const rows = await ctx.db.q<Omit<Standing, 'unused'>>(
    `select * from (select x.*, x.opening + coalesce((select sum(e.amount) from deferral_entries e join journals j on j.id = e.journal_id where e.deferral_id = x.id and j.date <= $2), 0)::bigint as held from (${ROW} where d.org_id = $1 and d.posted_on <= $2) x) y
     where ends > $2 or held <> 0 order by kind, ends, description, id`, [ctx.org.id, at]);
  return rows.map((d) => ({ ...d, unused: unusedAt(d, at) })).filter((d) => d.held || d.unused);
}
/** Everything with nothing left to do, latest first. */
export async function finished(ctx: Ctx, at: Day, most: number): Promise<(Omit<Standing, 'held' | 'unused'> & { posted: number })[]> {
  const rows = await ctx.db.q(`select * from (select x.*, coalesce((select sum(e.amount) from deferral_entries e where e.deferral_id = x.id), 0) + x.opening as held, (select count(*) from deferral_entries e where e.deferral_id = x.id) as posted from (${ROW} where d.org_id = $1) x) y where held = 0 and (ends <= $2 or stopped_on <= $2) order by coalesce(stopped_on, ends) desc, description, id limit $3`, [ctx.org.id, at, most]);
  return rows;
}
export type Move = Standing & { /** Above zero is put aside for later months. Below zero is charged, or earned, now. */ move: Pence };
/** What a month still needs. It compares what is held with what should be, so a month that was missed, a change of dates and a cancellation all come right by themselves. */
export const movesDue = async (ctx: Ctx, p: Period): Promise<Move[]> => (await schedule(ctx, p.end_date)).map((d) => ({ ...d, move: d.unused - d.held })).filter((d) => d.move);

/** Whether the two accounts hold only what is on the schedule. A journal posted to them by hand isn't on it. */
export async function offSchedule(ctx: Ctx, at: Day): Promise<{ name: string; ledger: Pence; schedule: Pence; difference: Pence; accountId: string }[]> {
  const all = await schedule(ctx, at);
  return Promise.all((['cost', 'income'] as const).map(async (kind) => {
    const a = await control(ctx, kind === 'cost' ? 'prepayments' : 'deferred');
    const [{ b }] = await ctx.db.q<{ b: number }>('select coalesce(sum(amount), 0) as b from ledger_totals where org_id = $1 and account_id = $2 and date <= $3', [ctx.org.id, a.id, at]);
    const ledger = (kind === 'cost' ? b : -b) || 0, held = sum(all.filter((d) => d.kind === kind), (d) => d.held);
    return { name: a.name, ledger, schedule: held, difference: ledger - held, accountId: a.id };
  }));
}

/** Posts a month's movements in one journal. An amount put aside leaves its cost or income account, and an amount used goes back to it. */
async function postMoves(c: Ctx, p: Period, only?: string[]): Promise<{ count: number; aside: Pence; used: Pence; number: string | null }> {
  const due = (await movesDue(c, p)).filter((d) => !only || only.includes(d.id));
  if (!due.length) return { count: 0, aside: 0, used: 0, number: null };
  const waits = { cost: (await control(c, 'prepayments')).id, income: (await control(c, 'deferred')).id }, sys = asSystem(c);
  const lines = due.flatMap((d): Line[] => {
    const v = Math.abs(d.move), both = { fundId: d.fund_id, supplierId: d.supplier_id, customerId: d.customer_id, description: d.description };
    const waiting = { accountId: waits[d.kind], ...both }, own = { accountId: d.account_id, departmentId: d.department_id, ...both };
    return (d.kind === 'cost') === d.move > 0 ? [{ ...waiting, debit: v }, { ...own, credit: v }] : [{ ...own, debit: v }, { ...waiting, credit: v }];
  });
  const j = await post(sys, { date: p.end_date, description: `Paid in advance, ${p.name}`, source: 'prepayment', sourceId: p.id, lines });
  for (const d of due) {
    await c.db.q('insert into deferral_entries (org_id, deferral_id, journal_id, period_id, amount) values ($1,$2,$3,$4,$5)', [c.org.id, d.id, j.id, p.id, d.move]);
    await audit(sys, 'deferral', d.id, 'posted', `${money(Math.abs(d.move))} ${d.move > 0 ? 'put aside for later months' : d.kind === 'cost' ? `charged to ${p.name}` : `counted as income in ${p.name}`} by ${j.number}`);
    await automated(sys, 'advance', 'deferral', d.id);
  }
  const aside = sum(due.filter((d) => d.move > 0), (d) => d.move), used = -sum(due.filter((d) => d.move < 0), (d) => d.move) || 0;
  await audit(c, 'period', p.id, 'advance', `${[aside && `${money(aside)} put aside for later months`, used && `${money(used)} brought into ${p.name}`].filter(Boolean).join(' and ')} by ${j.number}`);
  return { count: due.length, aside, used, number: j.number };
}
async function openMonth(c: Ctx, id: string): Promise<Period> {
  const p = await one<Period>(c, 'select * from periods where org_id = $1 and id = $2', [c.org.id, id]);
  if (p.start_date > c.today) throw new UserError(`${p.name} hasn't started yet.`);
  return p;
}
export async function postAdvance(ctx: Ctx, periodId: string) {
  need(ctx, 'journal.draft');
  return inTx(ctx, async (c) => postMoves(c, await openMonth(c, periodId)));
}

// Finding them --------------------------------------------------------------------------------

export type Key = `${'bill' | 'sale'}:${string}`;
export interface Later { key: Key; kind: Deferral['kind']; description: string; party: string; ref: string; doc: string; account: string; amount: Pence; from: Day; to: Day; /** The part for the months after this one. */ later: Pence; /** What credit notes have taken off the whole bill or sale since. */ credited: Pence }
/** Smaller amounts than this aren't worth a line in every month's accounts. It can be changed in Settings. */
export const SMALL = 100_00;
export const smallest = (ctx: Pick<Ctx, 'org'>): Pence => ctx.org.settings?.advanceFrom ?? SMALL;
const LINES = {
  bill: "select l.id, l.line_no, l.invoice_id, i.invoice_date as dated, l.description, l.net + l.cost_vat + l.reverse_kept as amount, l.covers_from, l.covers_to, l.kept_whole, l.account_id, l.department_id, l.fund_id, a.type, a.code || ' ' || a.name as account, i.id as doc, i.supplier_ref as ref, i.number, i.kind as doc_kind, i.status, i.opening, i.gross, i.supplier_id as party_id, s.name as party, least(j.date, (select max(g.date) from grn_lines gl join journals g on g.org_id = gl.org_id and g.source = 'grn' and g.source_id = gl.grn_id where gl.po_line_id = l.po_line_id)) as posted_on, coalesce((select sum(x.gross) from ap_invoices x where x.org_id = l.org_id and x.credits_invoice_id = i.id and x.kind = 'credit_note' and x.status in ('posted','paid')), 0) as credited from ap_invoice_lines l join ap_invoices i on i.id = l.invoice_id join accounts a on a.id = l.account_id join suppliers s on s.id = i.supplier_id left join journals j on j.id = i.journal_id",
  sale: "select l.id, l.line_no, l.invoice_id, i.invoice_date as dated, l.description, l.net as amount, l.covers_from, l.covers_to, l.kept_whole, l.account_id, l.department_id, l.fund_id, a.type, a.code || ' ' || a.name as account, i.id as doc, i.number as ref, i.number, i.kind as doc_kind, i.status, i.opening, i.gross, i.customer_id as party_id, s.name as party, j.date as posted_on, coalesce((select sum(x.gross) from ar_invoices x where x.org_id = l.org_id and x.credits_invoice_id = i.id and x.kind = 'credit_note' and x.status <> 'draft'), 0) as credited from ar_invoice_lines l join ar_invoices i on i.id = l.invoice_id join accounts a on a.id = l.account_id join customers s on s.id = i.customer_id left join journals j on j.id = i.journal_id",
};
interface DocLine { dated: Day; id: string; description: string; amount: Pence; covers_from: Day | null; covers_to: Day | null; kept_whole: boolean; account_id: string; department_id: string | null; fund_id: string | null; type: string; account: string; doc: string; ref: string; number: string; doc_kind: string; status: string; opening: boolean; gross: Pence; party_id: string; party: string; posted_on: Day | null; credited: Pence }
/** Bills and sales in the ledger whose own words say they cover months after this one, and that nobody has decided about. */
export async function suggestAdvance(ctx: Ctx, p: Period): Promise<Later[]> {
  const out: Later[] = [], least = smallest(ctx);
  for (const what of ['bill', 'sale'] as const) {
    const rows = await ctx.db.q<DocLine>(`${LINES[what]} where l.org_id = $1 and l.covers_to > $2 and not l.kept_whole and i.kind = 'invoice' and not i.opening and i.journal_id is not null and j.date <= $2 and a.type = $3 and l.net > 0 and not exists (select 1 from deferrals d where d.${what}_line_id = l.id) order by i.invoice_date, i.number, l.line_no`, [ctx.org.id, p.end_date, what === 'bill' ? 'expense' : 'income']);
    for (const l of rows) {
      const later = l.amount - usedBy(l.amount, l.covers_from!, l.covers_to!, p.end_date);
      if (later < least || l.credited >= l.gross) continue;
      out.push({ key: `${what}:${l.id}`, kind: what === 'bill' ? 'cost' : 'income', description: l.description, party: l.party, ref: l.ref, doc: `/${what === 'bill' ? 'payables' : 'receivables'}/${l.doc}`, account: l.account, amount: l.amount, from: l.covers_from!, to: l.covers_to!, later, credited: l.credited });
    }
  }
  return out;
}
const split = (key: string): ['bill' | 'sale', string] => { const m = /^(bill|sale):([0-9a-f-]{36})$/i.exec(key); if (!m) throw new UserError('That line was not found.'); return [m[1] as 'bill' | 'sale', m[2]]; };
const lineOf = async (c: Ctx, key: string) => { const [what, id] = split(key); return { what, l: await one<DocLine>(c, `${LINES[what]} where l.org_id = $1 and l.id = $2`, [c.org.id, id], 'That line was not found.') }; };

/** "October 2026 to December 2026" when it is whole months, and the days when it isn't. */
export function says(from: Day, to: Day): string {
  if (from === to) return showDate(from);
  if (from !== startOfMonth(from) || to !== endOfMonth(to)) return `${showDate(from)} to ${showDate(to)}`;
  return startOfMonth(to) === from ? showMonth(from) : `${from.slice(0, 4) === to.slice(0, 4) ? showMonth(from).replace(/ \d+$/, '') : showMonth(from)} to ${showMonth(to)}`;
}
function check(from: Day, to: Day): void {
  if (!isDay(from) || !isDay(to)) throw new UserError('Enter the first and last day it covers.');
  if (to < from) throw new UserError('The last day it covers must be on or after the first.');
  if (daysBetween(from, to) > 3660) throw new UserError('Nothing is shared over more than ten years. Check the dates.');
}
const add = async (c: Ctx, d: Omit<Deferral, 'id' | 'stopped_on' | 'stopped_why'>): Promise<string> => (await c.db.q<{ id: string }>('insert into deferrals (org_id, kind, description, bill_line_id, sale_line_id, supplier_id, customer_id, account_id, department_id, fund_id, amount, starts, ends, posted_on, opening, created_by) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) returning id',
  [c.org.id, d.kind, d.description, d.bill_line_id, d.sale_line_id, d.supplier_id, d.customer_id, d.account_id, d.department_id, d.fund_id, d.amount, d.starts, d.ends, d.posted_on, d.opening, c.userId]))[0].id;

export interface LineCover { id: string; key: Key; description: string; amount: Pence; from: Day | null; to: Day | null; shared: { id: string; from: Day; to: Day; stopped: Day | null } | null; /** It is in the ledger as a cost or as income, so it could be shared out. */ can: boolean }
/** The lines of a bill or a sale that are shared out, that say they cover later months, or that could be shared out. */
export async function coversFor(ctx: Ctx, what: 'bill' | 'sale', docId: string): Promise<LineCover[]> {
  const rows = await ctx.db.q<DocLine & { shared: string | null; starts: Day; ends: Day; stopped_on: Day | null }>(`select l.*, d.id as shared, d.starts, d.ends, d.stopped_on from (${LINES[what]} where l.org_id = $1 and i.id = $2) l left join deferrals d on d.${what}_line_id = l.id order by l.line_no`, [ctx.org.id, docId]);
  return rows.map((l) => {
    const later = l.covers_to && l.covers_to > endOfMonth(l.dated) ? { from: l.covers_from, to: l.covers_to } : { from: null, to: null };
    return { id: l.id, key: `${what}:${l.id}`, description: l.description, amount: l.amount, ...later, shared: l.shared ? { id: l.shared, from: l.starts, to: l.ends, stopped: l.stopped_on } : null, can: !l.shared && inLedger(what, l) && l.doc_kind === 'invoice' && !l.opening && l.type === (what === 'bill' ? 'expense' : 'income') && l.amount > 0 };
  });
}
/** Goods can reach the ledger before their bill does, so what matters is the bill itself. */
const inLedger = (what: 'bill' | 'sale', l: Pick<DocLine, 'posted_on' | 'status'>): boolean => !!l.posted_on && (what === 'bill' ? ['posted', 'paid'].includes(l.status) : l.status !== 'draft');

/** Shares one line of a bill or a sale over the days it covers. What belongs to later months is put aside at month end. */
export async function shareOut(ctx: Ctx, key: string, from: Day, to: Day, amount?: Pence): Promise<string> {
  need(ctx, 'journal.draft');
  check(from, to);
  return inTx(ctx, async (c) => {
    const { what, l } = await lineOf(c, key), bill = what === 'bill';
    if (l.doc_kind !== 'invoice' || !inLedger(what, l) || l.opening) throw new UserError(`${l.number} ${l.opening ? 'came from the old system. Add what is left of it by hand' : l.doc_kind === 'invoice' ? 'isn\'t in the ledger yet' : 'is a credit note'}.`);
    if (l.type !== (bill ? 'expense' : 'income')) throw new UserError(`${l.account} isn't ${bill ? 'a cost' : 'an income'} account, so there is nothing to share out.`);
    if ((await c.db.q(`select 1 from deferrals where org_id = $1 and ${what}_line_id = $2`, [c.org.id, l.id])).length) throw new UserError(`${l.description} is already shared out.`);
    const v = amount ?? l.amount;
    if (!(v > 0) || v > l.amount) throw new UserError(`The amount to share out can't be more than the line, which is ${money(l.amount)}.`);
    if (to <= endOfMonth(l.posted_on!)) throw new UserError(`All of it falls by the end of ${showMonth(l.posted_on!)}, the month it is already in.`);
    const id = await add(c, { kind: bill ? 'cost' : 'income', description: l.description, bill_line_id: bill ? l.id : null, sale_line_id: bill ? null : l.id, supplier_id: bill ? l.party_id : null, customer_id: bill ? null : l.party_id, account_id: l.account_id, department_id: l.department_id, fund_id: l.fund_id, amount: v, starts: from, ends: to, posted_on: l.posted_on!, opening: 0 });
    await c.db.q(`update ${bill ? 'ap' : 'ar'}_invoice_lines set covers_from = $2, covers_to = $3, kept_whole = false where id = $1`, [l.id, from, to]);
    await audit(c, 'deferral', id, 'added', `${money(v)} for ${l.description} (${l.party}, ${l.ref}) shared over ${says(from, to)}`);
    return id;
  });
}
/** Shares out the suggestions somebody has agreed to, and puts aside this month's part of each. */
export async function shareOutNow(ctx: Ctx, periodId: string, picks: { key: string; from: Day; to: Day }[]) {
  need(ctx, 'journal.draft');
  return inTx(ctx, async (c) => {
    const p = await openMonth(c, periodId), ids: string[] = [];
    for (const k of picks) ids.push(await shareOut(c, k.key, k.from, k.to));
    return postMoves(c, p, ids);
  });
}
/** Somebody has decided that a line belongs in the month it was billed, whatever its words say. It can still be shared out from its own page. */
export async function keepWhole(ctx: Ctx, key: string): Promise<void> {
  need(ctx, 'journal.draft');
  await inTx(ctx, async (c) => {
    const { what, l } = await lineOf(c, key);
    if (l.kept_whole) return;
    await c.db.q(`update ${what === 'bill' ? 'ap' : 'ar'}_invoice_lines set kept_whole = true where id = $1`, [l.id]);
    await audit(c, what === 'bill' ? 'ap_invoice' : 'ar_invoice', l.doc, 'kept_whole', `${l.description}, ${money(l.amount)}, left in the month it was billed`);
  });
}

export interface ByHand { kind: Deferral['kind']; description: string; accountId: string; departmentId?: string | null; fundId?: string | null; supplierId?: string | null; customerId?: string | null; amount: Pence; from: Day; to: Day; postedOn: Day; /** It is in prepayments or deferred income already, and the amount is only what is left. */ waiting?: boolean }
/** For anything that didn't come from a bill or a sale in NewBooks, such as a card payment, or a balance brought from another system. */
export async function addAdvance(ctx: Ctx, d: ByHand): Promise<string> {
  need(ctx, 'journal.draft');
  if (!d.description.trim()) throw new UserError('Say what it is for.');
  if (!(d.amount > 0)) throw new UserError('Enter the amount.');
  check(d.from, d.to);
  if (!isDay(d.postedOn) || d.postedOn > ctx.today) throw new UserError('Enter the day it went into the ledger, today or earlier.');
  return inTx(ctx, async (c) => {
    const a = await one(c, 'select id, code, name, type from accounts where org_id = $1 and id = $2 and active', [c.org.id, d.accountId], 'Choose an account.');
    if (a.type !== (d.kind === 'cost' ? 'expense' : 'income')) throw new UserError(`${a.code} ${a.name} isn't ${d.kind === 'cost' ? 'a cost' : 'an income'} account.`);
    if (d.kind === 'cost' && d.supplierId) await one(c, 'select id from suppliers where org_id = $1 and id = $2', [c.org.id, d.supplierId], 'That is a cost, so choose a supplier or leave it empty.');
    if (d.kind === 'income' && d.customerId) await one(c, 'select id from customers where org_id = $1 and id = $2', [c.org.id, d.customerId], 'That is income, so choose a customer or leave it empty.');
    if (d.to <= endOfMonth(d.postedOn) && !d.waiting) throw new UserError(`All of it falls by the end of ${showMonth(d.postedOn)}, the month it is already in.`);
    const id = await add(c, { kind: d.kind, description: d.description.trim(), bill_line_id: null, sale_line_id: null, supplier_id: d.kind === 'cost' ? d.supplierId || null : null, customer_id: d.kind === 'income' ? d.customerId || null : null, account_id: a.id, department_id: d.departmentId || null, fund_id: d.fundId || null, amount: d.amount, starts: d.from, ends: d.to, posted_on: d.postedOn, opening: d.waiting ? d.amount : 0 });
    await audit(c, 'deferral', id, 'added', `${money(d.amount)} for ${d.description.trim()} shared over ${says(d.from, d.to)}${d.waiting ? `. It was already in ${(await control(c, d.kind === 'cost' ? 'prepayments' : 'deferred')).name.toLowerCase()}` : ''}`);
    return id;
  });
}

/** What another system had left when somebody moved in. It is in the opening balances already, and covers the days after them. */
export async function bringIn(c: Ctx, cutover: Day, from: string, rows: { description: string; accountId: string; supplierId: string | null; customerId: string | null; end: Day; amount: Pence }[]): Promise<void> {
  for (const r of rows) {
    const { type } = await one<{ type: string }>(c, 'select type from accounts where org_id = $1 and id = $2', [c.org.id, r.accountId]), cost = type === 'expense', starts = addDays(cutover, 1);
    const id = await add(c, { kind: cost ? 'cost' : 'income', description: r.description, bill_line_id: null, sale_line_id: null, supplier_id: cost ? r.supplierId : null, customer_id: cost ? null : r.customerId, account_id: r.accountId, department_id: null, fund_id: null, amount: r.amount, starts, ends: r.end, posted_on: cutover, opening: r.amount });
    await audit(asSystem(c), 'deferral', id, 'brought_forward', `${money(r.amount)} left in ${from} on ${showDate(cutover)}, shared over ${says(starts, r.end)}`);
  }
}

// Changing them -------------------------------------------------------------------------------

export const getAdvance = (ctx: Ctx, id: string): Promise<Omit<Standing, 'held' | 'unused'> & { cost: Pence | null }> => one(ctx, `select x.*, (select net + cost_vat + reverse_kept from ap_invoice_lines where id = x.bill_line_id) as cost from (${ROW} where d.org_id = $1 and d.id = $2) x`, [ctx.org.id, id], 'That was not found.');
/** New dates, or a new amount. Months that are closed stay as they are, and the next month end takes up the difference. */
export async function changeAdvance(ctx: Ctx, id: string, to: { from: Day; to: Day; amount: Pence; why: string }): Promise<void> {
  need(ctx, 'journal.draft');
  check(to.from, to.to);
  if (!to.why.trim()) throw new UserError('Say why it is changing.');
  if (!(to.amount > 0)) throw new UserError('Enter the amount.');
  await inTx(ctx, async (c) => {
    const d = await getAdvance(c, id);
    if (d.stopped_on) throw new UserError('This was stopped. Start it again before you change it.');
    const most = d.bill_line_id || d.sale_line_id ? (await lineOf(c, d.bill_line_id ? `bill:${d.bill_line_id}` : `sale:${d.sale_line_id}`)).l.amount : null;
    if (most !== null && to.amount > most) throw new UserError(`The amount to share out can't be more than the line, which is ${money(most)}.`);
    await finishTasks(c, CHECK, id);
    if (d.starts === to.from && d.ends === to.to && d.amount === to.amount) return;
    await c.db.q('update deferrals set starts = $2, ends = $3, amount = $4 where id = $1', [id, to.from, to.to, to.amount]);
    await audit(c, 'deferral', id, 'changed', `${d.amount === to.amount ? 'Now' : `${money(to.amount)} instead of ${money(d.amount)},`} shared over ${says(to.from, to.to)}${d.starts === to.from && d.ends === to.to ? '' : `, and not ${says(d.starts, d.ends)}`}: ${to.why.trim()}`);
  });
}
/** Whatever is still waiting on that day is charged, or counted as income, in that month. */
export async function stopAdvance(ctx: Ctx, id: string, on: Day, why: string): Promise<void> {
  need(ctx, 'journal.draft');
  if (!why.trim()) throw new UserError('Say why it is stopping.');
  if (!isDay(on)) throw new UserError('Enter the day it stops.');
  await inTx(ctx, async (c) => {
    const d = await getAdvance(c, id);
    if (d.stopped_on) throw new UserError('This has already been stopped.');
    if (on > endOfMonth(c.today)) throw new UserError('It can\'t be stopped in a month that hasn\'t started.');
    const shut = (await c.db.q<{ name: string }>("select name from periods where org_id = $1 and status = 'closed' and $2::date between start_date and end_date", [c.org.id, on]))[0];
    if (shut) throw new UserError(`${shut.name} is closed. Use a day in an open month.`);
    await finishTasks(c, CHECK, id);
    await stop(c, id, on, why.trim());
  });
}
async function stop(c: Ctx, id: string, on: Day, why: string): Promise<void> {
  await c.db.q('update deferrals set stopped_on = $2, stopped_why = $3 where id = $1', [id, on, why]);
  await audit(c, 'deferral', id, 'stopped', `Stopped on ${showDate(on)}: ${why}`);
}
export async function resumeAdvance(ctx: Ctx, id: string): Promise<void> {
  need(ctx, 'journal.draft');
  await inTx(ctx, async (c) => {
    const d = await getAdvance(c, id);
    if (!d.stopped_on) return;
    await c.db.q('update deferrals set stopped_on = null, stopped_why = null where id = $1', [id]);
    await audit(c, 'deferral', id, 'resumed', `Started again. It had stopped on ${showDate(d.stopped_on)}.`);
  });
}

// When the bill or the sale changes ------------------------------------------------------------

/** Somebody has to say what a part credit means for an amount that is still being shared out. */
const CHECK = 'check_advance';
/** A credit note has reached the ledger. If the whole bill or sale is now cancelled nothing is left to share out. If only part is, a person decides. */
export async function afterCredit(ctx: Ctx, what: 'bill' | 'sale', docId: string, on: Day, ref: string): Promise<void> {
  const c = asSystem(ctx), rows = await c.db.q<{ id: string; description: string; amount: Pence; starts: Day; ends: Day; party: string; doc_ref: string; gross: Pence; credited: Pence }>(
    `select d.id, d.description, d.amount, d.starts, d.ends, l.party, l.ref as doc_ref, l.gross, l.credited from deferrals d join (${LINES[what]} where l.org_id = $1 and l.invoice_id = $2) l on l.id = d.${what}_line_id where d.org_id = $1 and d.stopped_on is null and d.ends >= $3 order by d.id`, [c.org.id, docId, startOfMonth(on)]);
  for (const d of rows) {
    if (d.credited >= d.gross) { await finishTasks(c, CHECK, d.id); await stop(c, d.id, on, `Credit note ${ref} cancels ${d.doc_ref}`); continue; }
    await raiseTask(c, { kind: CHECK, title: `Check ${d.description} after credit note ${ref}`, detail: `${money(d.credited)} of ${d.party} ${d.doc_ref}, ${money(d.gross)}, has been credited. ${money(d.amount)} of it is still shared over ${says(d.starts, d.ends)}.`, entity: 'deferral', entityId: d.id, role: 'management_accountant', due: addDays(c.today, 7) });
  }
}
/** Somebody has looked, and the credit note had nothing to do with the amount being shared out. */
export async function leaveAdvance(ctx: Ctx, id: string): Promise<void> {
  need(ctx, 'journal.draft');
  await inTx(ctx, async (c) => {
    const d = await getAdvance(c, id);
    if (await finishTasks(c, CHECK, id)) await audit(c, 'deferral', id, 'checked', `Checked after a credit note, and left at ${money(d.amount)}`);
  });
}
/** What somebody still has to check, if anything. */
export const toCheck = (ctx: Ctx, id: string) => ctx.db.q<{ title: string; detail: string }>("select title, detail from tasks where org_id = $1 and kind = $2 and entity_id = $3 and status = 'open'", [ctx.org.id, CHECK, id]).then((r) => r[0] ?? null);
/** Part of a line has left its cost because the VAT in it can be reclaimed after all. The same part leaves whatever is shared out. */
export async function costChanged(ctx: Ctx, lineId: string, was: Pence, now: Pence): Promise<void> {
  const c = asSystem(ctx);
  for (const d of await c.db.q<{ id: string; amount: Pence }>('select id, amount from deferrals where org_id = $1 and bill_line_id = $2', [c.org.id, lineId])) {
    const amount = mulDiv(d.amount, now, was);
    if (amount === d.amount) continue;
    await c.db.q('update deferrals set amount = $2 where id = $1', [d.id, amount]);
    await audit(c, 'deferral', d.id, 'changed', `${money(amount)} instead of ${money(d.amount)}, because the VAT in it can be reclaimed`);
  }
}

/** Each month an amount belongs to: its share, what is left afterwards, and what was posted. */
export async function monthsOf(ctx: Ctx, d: Deferral): Promise<{ month: Day; share: Pence; left: Pence; posted: { journal_id: string; number: string; amount: Pence }[] }[]> {
  const done = await ctx.db.q<{ date: Day; journal_id: string; number: string; amount: Pence }>('select j.date, j.id as journal_id, j.number, e.amount from deferral_entries e join journals j on j.id = e.journal_id where e.org_id = $1 and e.deferral_id = $2 order by j.date, j.number', [ctx.org.id, d.id]);
  const first = [d.starts, d.posted_on, ...done.map((e) => e.date)].reduce((a, b) => (a < b ? a : b)), last = [d.ends, ...done.map((e) => e.date)].reduce((a, b) => (a > b ? a : b)), out = [];
  for (let m = startOfMonth(first); m <= last; m = addDays(endOfMonth(m), 1)) {
    const end = endOfMonth(m), share = usedBy(d.amount, d.starts, d.ends, end) - usedBy(d.amount, d.starts, d.ends, addDays(m, -1));
    out.push({ month: m, share, left: unusedAt(d, end), posted: done.filter((e) => e.date >= m && e.date <= end) });
  }
  return out;
}
/** What was waiting at the start and end of some dates, and what moved in between. */
export async function advanceMovement(ctx: Ctx, from: Day, to: Day): Promise<(Omit<Standing, 'unused' | 'held'> & { start: Pence; aside: Pence; used: Pence; end: Pence })[]> {
  const rows = await ctx.db.q(
    `select x.*, case when x.posted_on < $2 then x.opening else 0 end + coalesce(m.before, 0) as start, case when x.posted_on >= $2 then x.opening else 0 end + coalesce(m.aside, 0) as aside, coalesce(m.used, 0) as used from (${ROW} where d.org_id = $1 and d.posted_on <= $3) x
     left join (select e.deferral_id, sum(e.amount) filter (where j.date < $2) as before, sum(e.amount) filter (where j.date >= $2 and e.amount > 0) as aside, -sum(e.amount) filter (where j.date >= $2 and e.amount < 0) as used from deferral_entries e join journals j on j.id = e.journal_id where e.org_id = $1 and j.date <= $3 group by e.deferral_id) m on m.deferral_id = x.id
     order by x.kind, x.ends, x.description, x.id`, [ctx.org.id, from, to]);
  return rows.map((r) => ({ ...r, start: Number(r.start), aside: Number(r.aside), used: Number(r.used), end: Number(r.start) + Number(r.aside) - Number(r.used) })).filter((r) => r.start || r.aside || r.used);
}
