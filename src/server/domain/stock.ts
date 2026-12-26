import { type Ctx, UserError, asSystem, hasModule, inTx, need } from '../context';
import { audit, finishTasks, maybe, nextNumber, one, raiseTask, signOff } from '../core';
import { type Account, type Line, type Source, control, madeFor, post, postingDate } from './ledger';
import { type Day, isDay, showDate } from '@/lib/dates';
import { money } from '@/lib/money';
import { listed } from '@/lib/words';

/**
 * Stock: things that are bought to be sold or used up. Each item is held at the average of what was paid for it, and the ledger's stock
 * account always holds exactly what the items come to, because every movement changes both in one change. Deliveries, supplier
 * invoices and sales move stock by themselves. A person only steps in to count it, to write something off, or to ask for more.
 */
export interface Item {
  id: string; code: string; name: string; unit: string; on_hand: number; /** What everything held is in the books at, in pence: what it cost, less anything written down. */ value: number; /** What is left of write-downs on what is held. */ written_down: number;
  reorder_at: number | null; reorder_qty: number | null; supplier_id: string | null; buy_price: number | null;
  sell_price: number | null; tax_code: string; income_account_id: string | null; department_id: string | null; active: boolean;
}
export interface Move { id: number; item_id: string; date: Day; kind: 'opening' | 'receipt' | 'price' | 'issue' | 'return' | 'adjust' | 'count'; qty: number; value: number; source: string | null; source_id: string | null; journal_id: string | null; note: string | null; at: string }
export const qtyOf = (n: number): string => Number(n.toFixed(3)).toLocaleString('en-GB', { maximumFractionDigits: 3 });
/** How many, in words: "3 sheets", or "3" where the unit is each. */
export const held = (n: number, unit: string): string => (unit === 'each' ? qtyOf(n) : `${qtyOf(n)} ${n === 1 ? unit : several(unit)}`);
/** More than one of a unit: boxes, metres, sheets. Short ones such as kg and m stay as they are. */
export const several = (unit: string): string => (unit.length < 3 || /s$/.test(unit) ? unit : /(x|ch|sh)$/.test(unit) ? `${unit}es` : `${unit}s`);
/** What one costs now, in pence: the average of what was paid for those that are held. */
export const unitCost = (i: Pick<Item, 'on_hand' | 'value'>): number | null => (i.on_hand > 0 ? Math.round(i.value / i.on_hand) : null);
/** What some of an item cost. The last of it takes whatever is left, so that nothing held is ever worth something. */
const costOf = (i: Pick<Item, 'on_hand' | 'value'>, qty: number): number => (qty >= i.on_hand ? i.value : Math.round((i.value * qty) / i.on_hand));

type Kind = 'stock' | 'stock_cost' | 'stock_adjust';
const WANTED: Record<Kind, Parameters<typeof madeFor>[2]> = { stock: [1000, 'Stock', 'asset', 'stock'], stock_cost: [5005, 'Cost of stock sold', 'expense', 'cost_of_sales'], stock_adjust: [5006, 'Stock written off', 'expense', 'cost_of_sales'] };
/** One of the three accounts that stock needs. Books that were set up before there was stock get it the first time it is wanted. */
export const stockAccount = (c: Ctx, k: Kind): Promise<Account> => madeFor(c, k, WANTED[k], 'stock needs it');

// Items -------------------------------------------------------------------------------------------

export interface ItemIn { code: string; name: string; unit?: string; reorderAt?: number | null; reorderQty?: number | null; supplierId?: string | null; buyPrice?: number | null; sellPrice?: number | null; taxCode?: string; incomeAccountId?: string | null; departmentId?: string | null; active?: boolean }
export async function saveItem(ctx: Ctx, o: ItemIn, id?: string): Promise<string> {
  need(ctx, 'stock.edit');
  const code = o.code.trim().toUpperCase(), name = o.name.trim(), unit = (o.unit ?? 'each').trim().toLowerCase() || 'each';
  if (!code || !name) throw new UserError('Give the item a code and a name.');
  if (code.length > 30 || /\s/.test(code)) throw new UserError('A code is up to 30 letters and digits, with no spaces.');
  for (const [v, what] of [[o.reorderAt, 'The level to reorder at'], [o.reorderQty, 'How many to reorder'], [o.buyPrice, 'The price it is bought for'], [o.sellPrice, 'The price it is sold for']] as const) if (v !== null && v !== undefined && (!Number.isFinite(v) || v < 0)) throw new UserError(`${what} can't be less than nothing.`);
  if ((o.reorderAt ?? null) !== null && !(o.reorderQty! > 0)) throw new UserError('Say how many to ask for when it runs low.');
  return inTx(ctx, async (c) => {
    if (await maybe(c, 'select 1 from stock_items where org_id = $1 and code = $2 and id is distinct from $3', [c.org.id, code, id ?? null])) throw new UserError(`Another item already has the code ${code}.`);
    const v = [code, name, unit, o.reorderAt ?? null, o.reorderAt === null || o.reorderAt === undefined ? null : o.reorderQty ?? null, o.supplierId || null, o.buyPrice ?? null, o.sellPrice ?? null, o.taxCode ?? 'S', o.incomeAccountId || null, o.departmentId || null, o.active ?? true];
    if (id) {
      const was = await one<Item>(c, 'select * from stock_items where org_id = $1 and id = $2 for update', [c.org.id, id]);
      if (o.active === false && was.on_hand > 0) throw new UserError(`${held(was.on_hand, was.unit)} of ${was.name} ${was.on_hand === 1 ? 'is' : 'are'} still held. Sell it or write it off before putting the item away.`);
      await c.db.q('update stock_items set code = $3, name = $4, unit = $5, reorder_at = $6, reorder_qty = $7, supplier_id = $8, buy_price = $9, sell_price = $10, tax_code = $11, income_account_id = $12, department_id = $13, active = $14 where org_id = $1 and id = $2', [c.org.id, id, ...v]);
      await audit(c, 'stock_item', id, 'updated', `${code} ${name} changed`, { was: { code: was.code, name: was.name, unit: was.unit, reorderAt: was.reorder_at, reorderQty: was.reorder_qty, buyPrice: was.buy_price, sellPrice: was.sell_price, active: was.active } });
      await remind(c);
      return id;
    }
    await stockAccount(c, 'stock');
    const [r] = await c.db.q<{ id: string }>('insert into stock_items (org_id, code, name, unit, reorder_at, reorder_qty, supplier_id, buy_price, sell_price, tax_code, income_account_id, department_id, active) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) returning id', [c.org.id, ...v]);
    await audit(c, 'stock_item', r.id, 'added', `${code} ${name} added to the stock list`);
    return r.id;
  });
}
export interface Held extends Item { supplier: string | null; /** Ordered and not yet delivered. */ on_order: number; /** Asked for and not yet ordered. */ asked: number }
const HELD = `select i.*, s.name as supplier,
  coalesce((select sum(p.qty - p.received) from po_line_position p join po_lines l on l.id = p.po_line_id join purchase_orders o on o.id = p.po_id where l.org_id = i.org_id and l.item_id = i.id and o.status in ('open','part_received')), 0) as on_order,
  coalesce((select sum(l.qty) from requisition_lines l join requisitions r on r.id = l.requisition_id where l.org_id = i.org_id and l.item_id = i.id and r.status in ('submitted','approved') and not exists (select 1 from purchase_orders o where o.requisition_id = r.id)), 0) as asked
  from stock_items i left join suppliers s on s.id = i.supplier_id where i.org_id = $1`;
export const items = (ctx: Ctx, all = false): Promise<Held[]> => ctx.db.q<Held>(`${HELD} ${all ? '' : 'and i.active'} order by i.code`, [ctx.org.id]);
export const itemOf = (ctx: Ctx, id: string): Promise<Held> => one<Held>(ctx, `${HELD} and i.id = $2`, [ctx.org.id, id], 'That item isn\'t in stock here.');
export const movesOf = (ctx: Ctx, id: string, limit = 60): Promise<(Move & { journal: string | null; by_name: string | null })[]> => ctx.db.q(`select m.*, j.number as journal, u.name as by_name from stock_moves m left join journals j on j.id = m.journal_id left join users u on u.id = m.by where m.org_id = $1 and m.item_id = $2 order by m.id desc limit $3`, [ctx.org.id, id, limit]);
/** Whether the item should be asked for: what is held, on order and asked for has fallen to the level that was set. */
export const low = (i: Held): boolean => i.active && i.reorder_at !== null && i.on_hand + i.on_order + i.asked <= i.reorder_at;

/** What all the stock cost, and what the ledger says it cost. They are the same unless something outside NewBooks has changed one of them. */
const there = (i: Item): string => (i.on_hand ? `Only ${held(i.on_hand, i.unit)} of ${i.name} ${i.on_hand === 1 ? 'is' : 'are'}` : `No ${i.name} is`);
/** Whether NewBooks keeps the stock account itself. Where Stock is switched off and nothing is held, it is an account like any other, kept by hand. */
export const keepsStock = async (ctx: Ctx): Promise<boolean> => hasModule(ctx.org, 'stock') || !!(await maybe(ctx, 'select 1 from stock_items where org_id = $1 and on_hand > 0 limit 1', [ctx.org.id]));
export async function stockAgrees(ctx: Ctx, at?: Day): Promise<{ items: number; ledger: number; account: Account | null }> {
  const account = await maybe<Account>(ctx, "select * from accounts where org_id = $1 and control = 'stock' order by code limit 1", [ctx.org.id]);
  const [{ v }] = await ctx.db.q<{ v: number }>('select coalesce(sum(value), 0) as v from stock_moves where org_id = $1 and ($2::date is null or date <= $2)', [ctx.org.id, at ?? null]);
  const [{ l }] = account ? await ctx.db.q<{ l: number }>("select coalesce(sum(l.debit - l.credit), 0) as l from journal_lines l join journals j on j.id = l.journal_id where j.org_id = $1 and j.status = 'posted' and l.account_id = $2 and ($3::date is null or j.date <= $3)", [ctx.org.id, account.id, at ?? null]) : [{ l: 0 }];
  return { items: v, ledger: l, account };
}

// Movements ---------------------------------------------------------------------------------------

interface Change { itemId: string; date: Day; kind: Move['kind']; qty: number; value: number; source?: string; sourceId?: string | null; journalId?: string | null; note?: string }
/** Changes what is held of one item and what it cost, and writes down why. Always inside the change that posts the same amount to the ledger. */
async function change(c: Ctx, m: Change): Promise<Item> {
  const i = await one<Item>(c, 'select * from stock_items where org_id = $1 and id = $2 for update', [c.org.id, m.itemId], 'That item isn\'t in stock here.');
  const qty = Number((i.on_hand + m.qty).toFixed(3)), value = i.value + m.value;
  if (qty < 0) throw new UserError(`${there(i)} in stock, so ${held(-m.qty, i.unit)} can't leave it. Record the delivery first, or count the stock.`);
  if (value < 0 || (qty === 0 && value !== 0)) throw new Error(`Stock for ${i.code} would be ${qty} worth ${value}`);
  // A write-down belongs to the stock it was made on: it grows and shrinks with a revaluation, and leaves in proportion when stock leaves.
  const revalued = m.kind === 'adjust' && m.qty === 0, down = revalued ? Math.max(0, i.written_down - m.value) : m.qty < 0 && i.on_hand > 0 ? (qty === 0 ? 0 : Math.round((i.written_down * qty) / i.on_hand)) : i.written_down;
  await c.db.q('update stock_items set on_hand = $3, value = $4, written_down = $5 where org_id = $1 and id = $2', [c.org.id, i.id, qty, value, down]);
  await c.db.q('insert into stock_moves (org_id, item_id, date, kind, qty, value, source, source_id, journal_id, note, by) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)', [c.org.id, i.id, m.date, m.kind, m.qty, m.value, m.source ?? null, m.sourceId ?? null, m.journalId ?? null, m.note ?? null, c.system ? null : c.userId]);
  return { ...i, on_hand: qty, value, written_down: down };
}

/** A delivery put some of an item into stock, at what the order says it costs. The delivery's own entry has already put the same amount in the ledger. */
export async function received(c: Ctx, m: { itemId: string; qty: number; value: number; date: Day; grnId: string; journalId: string | null; note: string }): Promise<void> {
  await change(c, { itemId: m.itemId, date: m.date, kind: 'receipt', qty: m.qty, value: m.value, source: 'grn', sourceId: m.grnId, journalId: m.journalId, note: m.note });
  await remind(c);
}
/** Part of a delivery that was counted wrong or went back. */
export interface TakenOff { itemId: string; qty: number; /** What it came in at. */ cost: number; /** What comes off the bill that was expected for it. Nothing, when it was billed and credited already. */ expected: number; label: string; departmentId: string | null; fundId: string | null }
/**
 * What the ledger has to say when part of a delivery is taken off. It leaves stock at what it came in at, less its share of whatever was
 * written down since. When that isn't what is left, because the rest was sold at an average or credited before it went, the difference
 * belongs to the cost of what was sold. Gives the lines beside the accrual's, and what `takeOff` then does to the stock list.
 */
export async function takingOff(c: Ctx, parts: TakenOff[]): Promise<{ lines: Line[]; moves: { itemId: string; qty: number; value: number }[] }> {
  const lines: Line[] = [], moves: { itemId: string; qty: number; value: number }[] = [], now = new Map<string, Item>();
  if (!parts.length) return { lines, moves };
  const stock = await stockAccount(c, 'stock'), sale = await stockAccount(c, 'stock_cost'), off = await stockAccount(c, 'stock_adjust');
  for (const p of parts) {
    const i = now.get(p.itemId) ?? await one<Item>(c, 'select * from stock_items where org_id = $1 and id = $2 for update', [c.org.id, p.itemId], 'That item isn\'t in stock here.');
    if (p.qty > i.on_hand + 1e-9) throw new UserError(`${there(i)} in stock, so ${held(p.qty, i.unit)} can't be taken off. Count the stock first.`);
    const left = Number((i.on_hand - p.qty).toFixed(3)), down = left ? Math.round((i.written_down * left) / i.on_hand) : 0;
    const lost = Math.min(p.cost, i.written_down - down), value = left ? Math.min(i.value, p.cost - lost) : i.value, where = { departmentId: i.department_id ?? p.departmentId, fundId: p.fundId };
    const add = (accountId: string, credit: number, extra: Partial<Line> = {}) => { if (credit) lines.push({ accountId, ...(credit > 0 ? { credit } : { debit: -credit }), description: p.label, ...extra }); };
    add(stock.id, value); add(off.id, lost, where); add(sale.id, p.expected - value - lost, where);
    moves.push({ itemId: i.id, qty: -p.qty, value: -value });
    now.set(i.id, { ...i, on_hand: left, value: i.value - value, written_down: down });
  }
  return { lines, moves };
}
/** Takes it out of the stock list, beside the entry that says the same. */
export async function takeOff(c: Ctx, moves: { itemId: string; qty: number; value: number }[], m: { date: Day; grnId: string; journalId: string | null; note: string }): Promise<void> {
  for (const x of moves) await change(c, { ...x, date: m.date, kind: 'receipt', source: 'grn', sourceId: m.grnId, journalId: m.journalId, note: m.note });
  if (moves.length) await remind(c);
}
/**
 * What a delivery cost turned out to be more or less than the order said, or nothing at all because it will never be billed, and an entry
 * has put the difference in the stock account. While any of the item is still held the difference becomes part of what it cost. Whatever
 * can't be, because it has all gone, is a cost of what was sold.
 */
export async function repriced(c: Ctx, m: { itemId: string; value: number; date: Day; source?: 'ap_invoice' | 'order_closed'; sourceId: string; journalId: string; note: string; /** How much of it belongs to what is still held, where that is known. */ held?: number }): Promise<void> {
  if (!m.value) return;
  const i = await one<Item>(c, 'select * from stock_items where org_id = $1 and id = $2 for update', [c.org.id, m.itemId]), into = i.on_hand > 0 ? Math.max(Math.round(m.value * (m.held ?? 1)), -i.value) : 0, rest = m.value - into;
  if (into) await change(c, { itemId: i.id, date: m.date, kind: 'price', qty: 0, value: into, source: m.source ?? 'ap_invoice', sourceId: m.sourceId, journalId: m.journalId, note: m.note });
  if (!rest) return;
  const stock = await stockAccount(c, 'stock'), cost = await stockAccount(c, 'stock_cost'), amount = Math.abs(rest), two: Line[] = [{ accountId: cost.id, departmentId: i.department_id, description: `${i.code} ${i.name}` }, { accountId: stock.id, description: `${i.code} ${i.name}` }];
  await post(asSystem(c), { date: await postingDate(c, m.date), description: `${m.note}, for stock that had already gone`, source: m.source === 'order_closed' ? m.source : 'stock_price', sourceId: m.sourceId, lines: rest > 0 ? [{ ...two[0], debit: amount }, { ...two[1], credit: amount }] : [{ ...two[1], debit: amount }, { ...two[0], credit: amount }] });
}

/** How much of what an order put into stock is still in it, as a part of one. Whatever has left since took its share of everything held at the time. */
export async function heldOf(c: Ctx, itemId: string, poId: string): Promise<number> {
  const moves = await c.db.q<{ qty: number; mine: boolean }>("select m.qty, (m.source = 'grn' and exists (select 1 from grns g where g.org_id = $1 and g.id = m.source_id and g.po_id = $3)) as mine from stock_moves m where m.org_id = $1 and m.item_id = $2 order by m.id", [c.org.id, itemId, poId]);
  let all = 0, came = 0, left = 0;
  // What was taken off a delivery comes off both, though some of what it left behind may have been sold.
  for (const m of moves) { if (m.mine) { came += m.qty; left = Math.max(0, left + m.qty); } else if (m.qty < 0 && all > 0) left *= Math.max(0, 1 + m.qty / all); all += m.qty; }
  return came > 0 ? Math.min(1, left / came) : 0;
}

export interface SoldLine { itemId: string; qty: number; departmentId?: string | null; fundId?: string | null }
/**
 * A sales invoice took items out of stock, or a credit note put them back. What they cost moves between stock and the cost of what
 * was sold, in an entry of its own beside the invoice's. Something put back comes at what it went out for.
 */
export async function sold(c: Ctx, s: { invoiceId: string; number: string; date: Day; credit: boolean; creditsInvoiceId?: string | null; lines: SoldLine[] }): Promise<void> {
  if (!s.lines.length) return;
  const stock = await stockAccount(c, 'stock'), cost = await stockAccount(c, 'stock_cost'), out: Line[] = [], made: Change[] = [];
  // The same item can be on two lines. Each is costed after the one before, so what is held is followed here as the lines are read.
  const now = new Map<string, Item>(), back = new Map<string, number>();
  for (const l of s.lines) {
    const i = now.get(l.itemId) ?? await one<Item>(c, 'select * from stock_items where org_id = $1 and id = $2 for update', [c.org.id, l.itemId], 'That item isn\'t in stock here.'), label = `${held(l.qty, i.unit)} x ${i.code} ${i.name}`, where = { departmentId: l.departmentId ?? i.department_id, fundId: l.fundId ?? null };
    if (s.credit) {
      const [was] = await c.db.q<{ qty: number; value: number; back: number }>(`select coalesce(-sum(m.qty), 0) as qty, coalesce(-sum(m.value), 0) as value,
        coalesce((select sum(r.qty) from stock_moves r join ar_invoices n on n.id = r.source_id where r.org_id = $1 and r.item_id = $2 and r.kind = 'return' and n.credits_invoice_id = $3), 0) as back
        from stock_moves m where m.org_id = $1 and m.item_id = $2 and m.kind = 'issue' and m.source = 'ar_invoice' and m.source_id = $3`, [c.org.id, i.id, s.creditsInvoiceId ?? null]);
      const left = was.qty - was.back - (back.get(i.id) ?? 0);
      if (l.qty > left + 1e-9) throw new UserError(`${was.qty ? left > 0 ? `Only ${held(left, i.unit)} of ${i.name} from that invoice ${left === 1 ? 'is' : 'are'} left to put back` : `All of the ${i.name} from that invoice has been put back` : `${i.name} wasn't sold from stock on that invoice`}. Credit the rest on a line that isn't for a stock item.`);
      const value = Math.round((was.value * l.qty) / was.qty);
      back.set(i.id, (back.get(i.id) ?? 0) + l.qty);
      made.push({ itemId: i.id, date: s.date, kind: 'return', qty: l.qty, value, source: 'ar_invoice', sourceId: s.invoiceId, note: `Put back by ${s.number}` });
      now.set(i.id, { ...i, on_hand: Number((i.on_hand + l.qty).toFixed(3)), value: i.value + value });
      out.push({ accountId: stock.id, debit: value, description: label }, { accountId: cost.id, credit: value, ...where, description: label });
    } else {
      if (l.qty > i.on_hand + 1e-9) throw new UserError(`${there(i)} in stock, so ${held(l.qty, i.unit)} can't be sold. Record the delivery first, or count the stock.`);
      const value = costOf(i, l.qty);
      made.push({ itemId: i.id, date: s.date, kind: 'issue', qty: -l.qty, value: -value, source: 'ar_invoice', sourceId: s.invoiceId, note: `Sold on ${s.number}` });
      now.set(i.id, { ...i, on_hand: Number((i.on_hand - l.qty).toFixed(3)), value: i.value - value });
      out.push({ accountId: cost.id, debit: value, ...where, description: label }, { accountId: stock.id, credit: value, description: label });
    }
  }
  const lines = out.filter((l) => (l.debit ?? 0) + (l.credit ?? 0) > 0);
  const j = lines.length ? await post(asSystem(c), { date: await postingDate(c, s.date), description: `${s.credit ? 'Stock put back by' : 'Cost of stock sold on'} ${s.number}`, source: 'stock_issue', sourceId: s.invoiceId, lines }) : null;
  for (const m of made) await change(c, { ...m, journalId: j?.id ?? null });
  await remind(c);
}

// What a person does ------------------------------------------------------------------------------

/**
 * Writes stock off, or brings in stock that was found. What is written off leaves at the average cost. What is found comes at the
 * average cost too, or at a cost the person gives when none of it is held. The other side is the account for stock written off.
 */
export async function adjustStock(ctx: Ctx, a: { itemId: string; qty: number; date?: Day; reason: string; unitCost?: number | null }): Promise<void> {
  need(ctx, 'stock.adjust');
  const date = a.date ?? ctx.today;
  if (!Number.isFinite(a.qty) || !a.qty) throw new UserError('Say how many more or fewer there are.');
  if (!a.reason.trim()) throw new UserError('Say why, for whoever reads this later.');
  if (!isDay(date) || date > ctx.today) throw new UserError('Choose today or an earlier day.');
  await inTx(ctx, async (c) => {
    const i = await one<Item>(c, 'select * from stock_items where org_id = $1 and id = $2 for update', [c.org.id, a.itemId], 'That item isn\'t in stock here.');
    const value = await worth(i, a.qty, a.unitCost), on = await postingDate(c, date), j = await entry(c, [{ item: i, value }], on, `${a.qty < 0 ? 'Stock written off' : 'Stock found'}: ${held(Math.abs(a.qty), i.unit)} x ${i.code} ${i.name}. ${a.reason.trim()}`, 'stock_adjust', i.id);
    await change(c, { itemId: i.id, date: on, kind: 'adjust', qty: a.qty, value, source: 'stock_adjust', sourceId: i.id, journalId: j, note: because(a.reason, date, on) });
    await audit(c, 'stock_item', i.id, 'adjusted', `${held(Math.abs(a.qty), i.unit)} of ${i.code} ${i.name} ${a.qty < 0 ? 'written off' : 'found'}, ${money(Math.abs(value))}. ${a.reason.trim()}`);
    await remind(c);
  });
}
/**
 * Says what everything held of an item is worth now, when that is less than it cost: it is out of date, damaged, or sells for less.
 * How many are held doesn't change. The difference goes to stock written off. If it later turns out to be worth more, the write-down can
 * be taken back, as far as what is left of it on the stock still held, so stock is never in the books at more than it cost.
 */
export async function revalueStock(ctx: Ctx, a: { itemId: string; value: number; reason: string; date?: Day }): Promise<void> {
  need(ctx, 'stock.adjust');
  const date = a.date ?? ctx.today;
  if (!Number.isSafeInteger(a.value) || a.value < 0) throw new UserError('Enter what everything held is worth now.');
  if (!a.reason.trim()) throw new UserError('Say why, for whoever reads this later.');
  await inTx(ctx, async (c) => {
    const i = await one<Item>(c, 'select * from stock_items where org_id = $1 and id = $2 for update', [c.org.id, a.itemId], 'That item isn\'t in stock here.');
    if (!(i.on_hand > 0)) throw new UserError(`None of ${i.name} is held, so there is nothing to value.`);
    const diff = a.value - i.value, down = i.written_down;
    if (!diff) throw new UserError(`${i.name} is already held at ${money(i.value)}.`);
    if (diff > down) throw new UserError(down ? `${money(down)} of what was written down is left on what is held, so ${i.name} can go back up to ${money(i.value + down)} and no further.` : `${held(i.on_hand, i.unit)} of ${i.name} cost ${money(i.value)}, and stock can't be held at more than it cost.`);
    const on = await postingDate(c, date), j = await entry(c, [{ item: i, value: diff }], on, `${diff < 0 ? 'Stock written down' : 'Stock written back up'}: ${i.code} ${i.name}, to ${money(a.value)}. ${a.reason.trim()}`, 'stock_adjust', i.id);
    await change(c, { itemId: i.id, date: on, kind: 'adjust', qty: 0, value: diff, source: 'stock_adjust', sourceId: i.id, journalId: j, note: because(a.reason, date, on) });
    await audit(c, 'stock_item', i.id, 'revalued', `${i.code} ${i.name} written ${diff < 0 ? 'down' : 'back up'} by ${money(Math.abs(diff))}, to ${money(a.value)} for ${held(i.on_hand, i.unit)}. ${a.reason.trim()}`);
  });
}
/** Why something changed, with the day it happened when that is in a month that is closed and it went into the accounts later. */
const because = (why: string, happened: Day, on: Day): string => `${why.trim()}${happened === on ? '' : `, on ${showDate(happened)}`}`;
/** What a change in how many are held is worth, in pence, with its sign. */
async function worth(i: Item, qty: number, unit?: number | null): Promise<number> {
  if (qty < 0) { if (-qty > i.on_hand + 1e-9) throw new UserError(`Only ${held(i.on_hand, i.unit)} of ${i.name} ${i.on_hand === 1 ? 'is' : 'are'} in stock.`); return -costOf(i, -qty); }
  const each = unitCost(i) ?? unit ?? i.buy_price;
  if (each === null || each === undefined || !Number.isFinite(each) || each < 0) throw new UserError(`None of ${i.name} is held, so there is no cost to go by. Say what each one cost.`);
  return i.on_hand > 0 ? Math.round((i.value * qty) / i.on_hand) : Math.round(each * qty);
}
/** One entry for stock that was written off or found: stock on one side, and the account for stock written off on the other. Gives the entry, or null when it all came to nothing. */
async function entry(c: Ctx, changes: { item: Item; value: number }[], date: Day, description: string, source: Source, sourceId: string): Promise<string | null> {
  const stock = await stockAccount(c, 'stock'), off = await stockAccount(c, 'stock_adjust'), lines: Line[] = [];
  for (const { item: i, value } of changes) {
    if (!value) continue;
    const label = `${i.code} ${i.name}`, amount = Math.abs(value);
    lines.push(value > 0 ? { accountId: stock.id, debit: amount, description: label } : { accountId: off.id, debit: amount, departmentId: i.department_id, description: label });
    lines.push(value > 0 ? { accountId: off.id, credit: amount, departmentId: i.department_id, description: label } : { accountId: stock.id, credit: amount, description: label });
  }
  return lines.length ? (await post(asSystem(c), { date: await postingDate(c, date), description, source, sourceId, lines })).id : null;
}

/**
 * Stock that is already held when an item is first kept here. If the ledger has more stock than the list explains, as it does after
 * moving in or when somebody kept the account by hand, this explains some of it and nothing is posted. Whatever the ledger doesn't have
 * goes in against suspense, for whoever enters the opening balances to explain.
 */
export async function openStock(ctx: Ctx, o: { itemId: string; qty: number; value: number; date: Day }): Promise<number> {
  need(ctx, 'stock.adjust');
  return inTx(ctx, (c) => opened(c, o));
}
/** The same, inside another change. Returns what had to be put in the ledger. */
export async function opened(c: Ctx, o: { itemId: string; qty: number; value: number; date: Day }): Promise<number> {
  if (!(o.qty > 0) || !Number.isSafeInteger(o.value) || o.value < 0) throw new UserError('Enter how many are held and what they cost in all.');
  const i = await one<Item>(c, 'select * from stock_items where org_id = $1 and id = $2 for update', [c.org.id, o.itemId], 'That item isn\'t in stock here.');
  if (await maybe(c, 'select 1 from stock_moves where org_id = $1 and item_id = $2 limit 1', [c.org.id, i.id])) throw new UserError(`${i.name} already has stock here. Change it with a count, or by writing some off.`);
  const has = await stockAgrees(c), put = Math.max(0, o.value - Math.max(0, has.ledger - has.items));
  // What the ledger already has stays on the day it was held. What has to be posted goes on the list from the day of its entry.
  const on = put ? await postingDate(c, o.date) : o.date;
  let j: string | null = null;
  if (put) {
    const stock = await stockAccount(c, 'stock'), other = await control(c, 'suspense');
    j = (await post(asSystem(c), { date: on, description: `Stock already held: ${held(o.qty, i.unit)} x ${i.code} ${i.name}`, source: 'stock_opening', sourceId: i.id, lines: [{ accountId: stock.id, debit: put, description: `${i.code} ${i.name}` }, { accountId: other.id, credit: put, description: `${i.code} ${i.name}` }] })).id;
  }
  await change(c, { itemId: i.id, date: on, kind: 'opening', qty: o.qty, value: o.value, source: 'stock_opening', sourceId: i.id, journalId: j, note: because('Already held', o.date, on) });
  await audit(c, 'stock_item', i.id, 'opened', `${held(o.qty, i.unit)} of ${i.code} ${i.name} already held, ${money(o.value)}${put ? `, ${put === o.value ? 'put' : `${money(put)} of it put`} in the ledger against suspense` : ', which the ledger already had'}`);
  return put;
}

// Counting ----------------------------------------------------------------------------------------

export interface Count { id: string; number: string; date: Day; status: 'open' | 'posted' | 'cancelled'; note: string | null; started_by: string | null; started_at: string; posted_at: string | null; journal_id: string | null; by?: string | null; journal?: string | null }
export interface CountLine { item_id: string; code: string; name: string; unit: string; expected: number; counted: number | null; /** What one costs now, to show what a difference is worth. */ each: number | null; on_hand: number }
export const counts = (ctx: Ctx): Promise<Count[]> => ctx.db.q<Count>('select k.*, u.name as by, j.number as journal from stock_counts k left join users u on u.id = k.started_by left join journals j on j.id = k.journal_id where k.org_id = $1 order by k.started_at desc, k.id', [ctx.org.id]);
export async function countOf(ctx: Ctx, id: string): Promise<{ count: Count; lines: CountLine[] }> {
  const count = await one<Count>(ctx, 'select k.*, u.name as by, j.number as journal from stock_counts k left join users u on u.id = k.started_by left join journals j on j.id = k.journal_id where k.org_id = $1 and k.id = $2', [ctx.org.id, id], 'That count wasn\'t found.');
  const lines = await ctx.db.q<CountLine>('select l.item_id, i.code, i.name, i.unit, l.expected, l.counted, i.on_hand, case when i.on_hand > 0 then round(i.value / i.on_hand) else i.buy_price end as each from stock_count_lines l join stock_items i on i.id = l.item_id where l.org_id = $1 and l.count_id = $2 order by i.code', [ctx.org.id, id]);
  return { count, lines };
}
/** Starts a count of everything that is kept in stock, and notes what NewBooks expects of each item at that moment. */
export async function startCount(ctx: Ctx, o: { note?: string } = {}): Promise<string> {
  need(ctx, 'stock.edit');
  return inTx(ctx, async (c) => {
    const open = await maybe<{ number: string }>(c, "select number from stock_counts where org_id = $1 and status = 'open'", [c.org.id]);
    if (open) throw new UserError(`${open.number} is still open. Finish it, or put it aside, before starting another.`);
    const all = await c.db.q<Item>('select * from stock_items where org_id = $1 and active order by code', [c.org.id]);
    if (!all.length) throw new UserError('There are no items to count yet.');
    const number = await nextNumber(c, 'count'), [k] = await c.db.q<{ id: string }>('insert into stock_counts (org_id, number, date, note, started_by) values ($1,$2,$3,$4,$5) returning id', [c.org.id, number, c.today, o.note?.trim() || null, c.userId]);
    for (const i of all) await c.db.q('insert into stock_count_lines (org_id, count_id, item_id, expected) values ($1,$2,$3,$4)', [c.org.id, k.id, i.id, i.on_hand]);
    await audit(c, 'stock_count', k.id, 'started', `${number} started: ${all.length} item${all.length === 1 ? '' : 's'} to count`);
    return k.id;
  });
}
/** Keeps what somebody found. An item left empty hasn't been counted, and nothing is done about it. */
export async function enterCount(ctx: Ctx, id: string, found: { itemId: string; counted: number | null }[]): Promise<void> {
  need(ctx, 'stock.edit');
  await inTx(ctx, async (c) => {
    const k = await one<Count>(c, 'select * from stock_counts where org_id = $1 and id = $2 for update', [c.org.id, id], 'That count wasn\'t found.');
    if (k.status !== 'open') throw new UserError(`${k.number} is ${k.status === 'posted' ? 'finished' : 'put aside'}, so it can't be changed.`);
    for (const f of found) {
      if (f.counted !== null && (!Number.isFinite(f.counted) || f.counted < 0)) throw new UserError('What was counted can\'t be less than nothing.');
      await c.db.q('update stock_count_lines set counted = $4 where org_id = $1 and count_id = $2 and item_id = $3', [c.org.id, id, f.itemId, f.counted]);
    }
    await audit(c, 'stock_count', id, 'counted', `${k.number}: ${found.filter((f) => f.counted !== null).length} item${found.filter((f) => f.counted !== null).length === 1 ? '' : 's'} counted`);
  });
}
/**
 * Finishes a count. Each difference between what was expected and what was found changes what is held, in one entry. Whatever has
 * moved since the count began is left as it moved: only the difference is applied. Somebody other than whoever counted has to do this.
 */
export async function postCount(ctx: Ctx, id: string): Promise<{ changed: number; value: number; skipped: number }> {
  need(ctx, 'stock.adjust');
  return inTx(ctx, async (c) => {
    const k = await one<Count>(c, 'select * from stock_counts where org_id = $1 and id = $2 for update', [c.org.id, id], 'That count wasn\'t found.');
    if (k.status !== 'open') throw new UserError(`${k.number} is already ${k.status === 'posted' ? 'finished' : 'put aside'}.`);
    const alone = await signOff(c, 'stock.adjust', k.started_by, 'You counted this stock, so someone else needs to accept the differences.');
    const lines = await c.db.q<{ item_id: string; expected: number; counted: number | null }>('select item_id, expected, counted from stock_count_lines where org_id = $1 and count_id = $2 order by item_id', [c.org.id, id]);
    if (!lines.some((l) => l.counted !== null)) throw new UserError('Nothing has been counted yet.');
    const changes: { item: Item; qty: number; value: number }[] = [];
    for (const l of lines) {
      const diff = l.counted === null ? 0 : Number((l.counted - l.expected).toFixed(3));
      if (!diff) continue;
      const i = await one<Item>(c, 'select * from stock_items where org_id = $1 and id = $2 for update', [c.org.id, l.item_id]);
      if (diff < 0 && -diff > i.on_hand + 1e-9) throw new UserError(`${held(l.expected - l.counted!, i.unit)} of ${i.name} were found missing, and since the count began only ${held(i.on_hand, i.unit)} ${i.on_hand === 1 ? 'is' : 'are'} left. Count it again.`);
      changes.push({ item: i, qty: diff, value: await worth(i, diff) });
    }
    const j = await entry(c, changes.map((x) => ({ item: x.item, value: x.value })), c.today, `Stock count ${k.number}: ${changes.length} difference${changes.length === 1 ? '' : 's'}`, 'stock_count', id);
    for (const x of changes) await change(c, { itemId: x.item.id, date: c.today, kind: 'count', qty: x.qty, value: x.value, source: 'stock_count', sourceId: id, journalId: j, note: `Counted in ${k.number}` });
    await c.db.q("update stock_counts set status = 'posted', posted_by = $3, posted_at = nb_now(), journal_id = $4 where org_id = $1 and id = $2", [c.org.id, id, c.userId, j]);
    const value = changes.reduce((t, x) => t + x.value, 0), skipped = lines.filter((l) => l.counted === null).length;
    await audit(c, 'stock_count', id, 'posted', `${k.number} finished${alone}: ${changes.length ? `${changes.length} difference${changes.length === 1 ? '' : 's'}, ${money(Math.abs(value))} ${value < 0 ? 'written off' : value > 0 ? 'found' : 'in all'}` : 'everything was as expected'}${skipped ? `. ${skipped} item${skipped === 1 ? ' wasn\'t' : 's weren\'t'} counted` : ''}`);
    await finishTasks(asSystem(c), 'post_count', id);
    await remind(c);
    return { changed: changes.length, value, skipped };
  });
}
export async function cancelCount(ctx: Ctx, id: string): Promise<void> {
  need(ctx, 'stock.edit');
  await inTx(ctx, async (c) => {
    const k = await one<Count>(c, 'select * from stock_counts where org_id = $1 and id = $2 for update', [c.org.id, id], 'That count wasn\'t found.');
    if (k.status !== 'open') throw new UserError(`${k.number} is already ${k.status === 'posted' ? 'finished' : 'put aside'}.`);
    await c.db.q("update stock_counts set status = 'cancelled' where org_id = $1 and id = $2", [c.org.id, id]);
    await audit(c, 'stock_count', id, 'cancelled', `${k.number} put aside. Nothing was changed.`);
    await finishTasks(asSystem(c), 'post_count', id, 'cancelled');
  });
}
/** Says that a count is ready for somebody else to look at and accept. */
export async function handOver(ctx: Ctx, id: string): Promise<void> {
  need(ctx, 'stock.edit');
  await inTx(ctx, async (c) => {
    const k = await one<Count>(c, 'select * from stock_counts where org_id = $1 and id = $2', [c.org.id, id], 'That count wasn\'t found.');
    if (k.status !== 'open') throw new UserError(`${k.number} is already ${k.status === 'posted' ? 'finished' : 'put aside'}.`);
    await raiseTask(asSystem(c), { kind: 'post_count', title: `Look at the stock count ${k.number} and accept its differences`, detail: 'Somebody has counted the stock. Whatever differs from what NewBooks expected is written off or brought in when you accept it.', entity: 'stock_count', entityId: id, role: 'management_accountant', not: k.started_by ? [k.started_by] : undefined });
    await audit(c, 'stock_count', id, 'handed', `${k.number} is ready for somebody to accept`);
  });
}

// Running low -------------------------------------------------------------------------------------

/** Keeps one piece of work on somebody's list for each item that has run low, and takes it away once more is on its way. */
export async function remind(c: Ctx): Promise<void> {
  const sys = asSystem(c), all = await items(c), want = new Set<string>();
  for (const i of all.filter(low)) {
    want.add(i.id);
    await raiseTask(sys, { kind: 'reorder', title: `Running low: ${i.name}, ${held(i.on_hand, i.unit)} left`, detail: `${i.code} ${i.name} is at or below ${held(i.reorder_at!, i.unit)}, and none is on order. The usual request is for ${held(i.reorder_qty ?? 0, i.unit)}${i.supplier ? ` from ${i.supplier}` : ''}.`, entity: 'stock_item', entityId: i.id, role: 'finance_assistant' });
  }
  for (const t of await c.db.q<{ entity_id: string }>("select entity_id from tasks where org_id = $1 and status = 'open' and kind = 'reorder'", [c.org.id])) if (!want.has(t.entity_id)) await finishTasks(sys, 'reorder', t.entity_id);
}
/** What to ask one supplier for: every item of theirs that has run low, with how many and at what price. */
export async function toAsk(ctx: Ctx): Promise<{ supplierId: string | null; supplier: string | null; lines: { itemId: string; code: string; description: string; qty: number; unitPrice: number; taxCode: string }[] }[]> {
  const out = new Map<string, { supplierId: string | null; supplier: string | null; lines: { itemId: string; code: string; description: string; qty: number; unitPrice: number; taxCode: string }[] }>();
  for (const i of (await items(ctx)).filter(low)) {
    const k = i.supplier_id ?? '', g = out.get(k) ?? { supplierId: i.supplier_id, supplier: i.supplier, lines: [] };
    g.lines.push({ itemId: i.id, code: i.code, description: i.name, qty: i.reorder_qty ?? 1, unitPrice: i.buy_price ?? unitCost(i) ?? 0, taxCode: i.tax_code });
    out.set(k, g);
  }
  return [...out.values()].sort((a, b) => (a.supplier ?? '').localeCompare(b.supplier ?? ''));
}
export const describeLow = (xs: Held[]): string => listed(xs.map((i) => i.name));
