import { describe, expect, it } from 'vitest';
import { type World, codes, invariants, world } from './world';
import { submitJournal } from '@/server/domain/ledger';
import { captureInvoice, saveSupplier } from '@/server/domain/payables';
import { createRequisition, decideRequisition, recordReceipt } from '@/server/domain/purchasing';
import { createSale } from '@/server/domain/receivables';
import { adjustStock, cancelCount, countOf, enterCount, handOver, itemOf, items, low, movesOf, openStock, postCount, revalueStock, saveItem, startCount, stockAgrees, toAsk, unitCost } from '@/server/domain/stock';
import { run } from '@/server/reports';

const DAY = '2026-11-16';
/** A business that keeps oak boards in stock, bought from the timber merchant and sold to customers. */
async function ready(o: { reorder?: boolean } = {}): Promise<{ w: World; oak: string; stock: string }> {
  const w = await world({ today: DAY });
  w.supplier.timber = await saveSupplier(w.as('assistant'), { name: 'Old Mill Timber', email: 'accounts@oldmill.example', vatNumber: 'GB444555666', termsDays: 30, sortCode: '20-00-00', accountNumber: '87654321' });
  const oak = await saveItem(w.as('assistant'), { code: 'oak-27', name: 'Oak board 27mm', unit: 'board', supplierId: w.supplier.timber, buyPrice: 40_00, sellPrice: 75_00, incomeAccountId: w.acc('4000'), ...(o.reorder ? { reorderAt: 4, reorderQty: 10 } : {}) });
  return { w, oak, stock: w.acc('1000') };
}
/** Orders some of an item, has it approved, and gives the order and its line. */
async function order(w: World, itemId: string, qty: number, unitPrice: number): Promise<{ po: string; line: string }> {
  const r = await createRequisition(w.as('staff'), { title: 'Oak boards', departmentId: w.dept('IT'), supplierId: w.supplier.timber, lines: [{ description: 'Oak board 27mm', qty, unitPrice, taxCode: 'S', accountId: w.acc('7100'), itemId }] });
  let d = await decideRequisition(w.as('holder'), r.id, true);
  // Stock has no budget of its own, so finance looks at the request as well.
  if (!d.poId) d = await decideRequisition(w.as('manager'), r.id, true);
  return { po: d.poId!, line: (await w.db.q('select id from po_lines where po_id = $1', [d.poId]))[0].id };
}
const deliver = async (w: World, x: { po: string; line: string }, qty: number) => recordReceipt(w.as('staff'), x.po, [{ poLineId: x.line, qty }]);
const sell = (w: World, itemId: string, qty: number, o: { price?: number; credits?: string } = {}) => createSale(w.as('assistant'), { ...(o.credits ? { kind: 'credit_note' as const, creditsInvoiceId: o.credits } : {}), customerId: w.customer.harbour, date: DAY, lines: [{ description: 'Oak board 27mm', qty, unitPrice: o.price ?? 75_00, taxCode: 'S', accountId: w.acc('4000'), itemId }] });
const state = async (w: World, id: string) => { const i = await itemOf(w.as('manager'), id); return [i.on_hand, i.value, unitCost(i)]; };
const journalOf = async (w: World, source: string, id: string) => (await w.db.q<{ id: string }>('select id from journals where org_id = $1 and source = $2 and source_id = $3 order by created_at desc, number desc limit 1', [w.org.id, source, id]))[0]?.id;
const balanced = async (w: World) => expect(await invariants(w)).toEqual({ ok: true, why: [] });
const tasks = async (w: World, kind: string) => (await w.db.q<{ title: string; detail: string; assignee_role: string | null }>("select title, detail, assignee_role from tasks where org_id = $1 and status = 'open' and kind = $2 order by title", [w.org.id, kind]));

describe('items of stock', () => {
  it('have a code of their own, and say what is wrong with what was typed', async () => {
    const { w, oak } = await ready(), a = w.as('assistant');
    expect(await itemOf(a, oak)).toMatchObject({ code: 'OAK-27', name: 'Oak board 27mm', unit: 'board', on_hand: 0, value: 0, supplier: 'Old Mill Timber', on_order: 0, asked: 0, active: true });
    await expect(saveItem(a, { code: 'OAK-27', name: 'Another' })).rejects.toThrow('Another item already has the code OAK-27.');
    await expect(saveItem(a, { code: 'two words', name: 'x' })).rejects.toThrow('A code is up to 30 letters and digits, with no spaces.');
    await expect(saveItem(a, { code: '', name: 'x' })).rejects.toThrow('Give the item a code and a name.');
    await expect(saveItem(a, { code: 'X', name: 'x', reorderAt: 5 })).rejects.toThrow('Say how many to ask for when it runs low.');
    await expect(saveItem(w.as('staff'), { code: 'X', name: 'x' })).rejects.toThrow('doesn\'t allow this');
    await saveItem(a, { code: 'OAK-27', name: 'Oak board, 27mm', unit: 'board', buyPrice: 41_00 }, oak);
    expect((await itemOf(a, oak)).name).toBe('Oak board, 27mm');
  });

  it('get the accounts they need in books that were set up before there was stock', async () => {
    const w = await world({ today: DAY });
    await w.db.q("delete from accounts where org_id = $1 and control in ('stock','stock_cost','stock_adjust')", [w.org.id]);
    const id = await saveItem(w.as('assistant'), { code: 'A', name: 'A thing', buyPrice: 10_00 });
    await openStock(w.as('manager'), { itemId: id, qty: 3, value: 30_00, date: DAY });
    await adjustStock(w.as('manager'), { itemId: id, qty: -1, reason: 'Broken' });
    expect(await w.db.q("select code, name, type, fs_line, control from accounts where org_id = $1 and control like 'stock%' order by code", [w.org.id])).toEqual([
      { code: '1000', name: 'Stock', type: 'asset', fs_line: 'stock', control: 'stock' }, { code: '5006', name: 'Stock written off', type: 'expense', fs_line: 'cost_of_sales', control: 'stock_adjust' }]);
    await balanced(w);
  });
});

describe('what moves stock by itself', () => {
  it('puts a delivery into stock at what the order says it costs, and averages what was paid', async () => {
    const { w, oak, stock } = await ready(), first = await order(w, oak, 10, 40_00);
    // Asked for, then on order, and in neither case in stock yet.
    expect(await itemOf(w.as('manager'), oak)).toMatchObject({ on_hand: 0, on_order: 10, asked: 0 });
    const g = await deliver(w, first, 6);
    expect(await codes(w, (await journalOf(w, 'grn', g.id))!)).toEqual({ 1000: 240_00, 2110: -240_00 });
    expect(await state(w, oak)).toEqual([6, 240_00, 40_00]);
    await deliver(w, first, 4);
    // The next lot costs more, and every board is now worth the average of the two.
    const second = await order(w, oak, 10, 46_00); await deliver(w, second, 10);
    expect(await state(w, oak)).toEqual([20, 860_00, 43_00]);
    expect((await movesOf(w.as('manager'), oak)).map((m) => [m.kind, m.qty, m.value, m.note])).toEqual([['receipt', 10, 460_00, 'Delivered on GRN-00003, PO-00002'], ['receipt', 4, 160_00, 'Delivered on GRN-00002, PO-00001'], ['receipt', 6, 240_00, 'Delivered on GRN-00001, PO-00001']]);
    expect(await stockAgrees(w.as('manager'))).toMatchObject({ items: 860_00, ledger: 860_00 });
    expect(stock).toBeTruthy(); await balanced(w);
  });

  it('adds what an invoice charges above the order to the cost of what is held', async () => {
    const { w, oak } = await ready(), o = await order(w, oak, 10, 40_00);
    await deliver(w, o, 10);
    // The merchant charges £42 a board where the order said £40. Somebody accepts the difference, and it becomes part of the cost.
    const inv = await captureInvoice(w.as('assistant'), { supplierId: w.supplier.timber, supplierRef: 'OM-1', invoiceDate: DAY, poNumber: 'PO-00001', lines: [{ description: 'Oak board 27mm', qty: 10, unitPrice: 42_00, taxCode: 'S' }], vat: 84_00, gross: 504_00 });
    const { acceptDifference } = await import('@/server/domain/payables');
    if (inv.status !== 'posted') await acceptDifference(w.as('manager'), inv.id, 'The price went up');
    expect(await state(w, oak)).toEqual([10, 420_00, 42_00]);
    expect((await movesOf(w.as('manager'), oak))[0]).toMatchObject({ kind: 'price', qty: 0, value: 20_00, note: 'Old Mill Timber OM-1 came to more than the order for Oak board 27mm' });
    await balanced(w);
  });

  it('charges the difference to what was sold when none of it is left', async () => {
    const { w, oak } = await ready(), o = await order(w, oak, 4, 40_00);
    await deliver(w, o, 4); await sell(w, oak, 4);
    const inv = await captureInvoice(w.as('assistant'), { supplierId: w.supplier.timber, supplierRef: 'OM-2', invoiceDate: DAY, poNumber: 'PO-00001', lines: [{ description: 'Oak board 27mm', qty: 4, unitPrice: 42_00, taxCode: 'S' }], vat: 33_60, gross: 201_60 });
    const { acceptDifference } = await import('@/server/domain/payables');
    if (inv.status !== 'posted') await acceptDifference(w.as('manager'), inv.id, 'The price went up');
    expect(await state(w, oak)).toEqual([0, 0, null]);
    expect(await codes(w, (await journalOf(w, 'stock_price', inv.id))!)).toEqual({ 1000: -8_00, 5005: 8_00 });
    await balanced(w);
  });

  it('takes what is sold out of stock at its average cost, in an entry beside the invoice\'s', async () => {
    const { w, oak } = await ready(), a = await order(w, oak, 3, 40_00), b = await order(w, oak, 3, 50_00);
    await deliver(w, a, 3); await deliver(w, b, 3);
    const s = await sell(w, oak, 4);
    expect(await codes(w, (await journalOf(w, 'stock_issue', s.id))!)).toEqual({ 1000: -180_00, 5005: 180_00 });
    expect(await state(w, oak)).toEqual([2, 90_00, 45_00]);
    // The last of it takes whatever is left, to the penny.
    await sell(w, oak, 2);
    expect(await state(w, oak)).toEqual([0, 0, null]);
    await expect(sell(w, oak, 1)).rejects.toThrow('No Oak board 27mm is in stock, so 1 board can\'t be sold. Record the delivery first, or count the stock.');
    await balanced(w);
  });

  it('costs the same item twice on one invoice in turn, and an odd number of pence stays with what is held', async () => {
    const { w, oak } = await ready(), o = await order(w, oak, 3, 33_33);
    await deliver(w, o, 3);
    const s = await createSale(w.as('assistant'), { customerId: w.customer.harbour, date: DAY, lines: [1, 1].map(() => ({ description: 'Oak board 27mm', qty: 1, unitPrice: 75_00, taxCode: 'S', accountId: w.acc('4000'), itemId: oak })) });
    expect((await movesOf(w.as('manager'), oak)).slice(0, 2).map((m) => [m.kind, m.qty, m.value])).toEqual([['issue', -1, -33_33], ['issue', -1, -33_33]]);
    expect([await state(w, oak), await codes(w, (await journalOf(w, 'stock_issue', s.id))!)]).toEqual([[1, 33_33, 33_33], { 1000: -66_66, 5005: 66_66 }]);
    await balanced(w);
  });

  it('puts back what a credit note returns, at what it went out for', async () => {
    const { w, oak } = await ready(), a = await order(w, oak, 4, 40_00);
    await deliver(w, a, 4);
    const s = await sell(w, oak, 3);
    // More arrives at another price before the customer sends one back.
    const b = await order(w, oak, 4, 60_00); await deliver(w, b, 4);
    expect(await state(w, oak)).toEqual([5, 280_00, 56_00]);
    const c = await sell(w, oak, 1, { credits: s.id });
    expect(await codes(w, (await journalOf(w, 'stock_issue', c.id))!)).toEqual({ 1000: 40_00, 5005: -40_00 });
    expect(await state(w, oak)).toEqual([6, 320_00, 53_33]);
    await sell(w, oak, 2, { credits: s.id });
    await expect(sell(w, oak, 1, { credits: s.id })).rejects.toThrow(/Only 0 boards of Oak board 27mm from that invoice are left to put back|can't come to more than the invoice/);
    await balanced(w);
  });
});

describe('what a person does to stock', () => {
  it('writes stock off at its average cost, with a reason, and only somebody who may', async () => {
    const { w, oak } = await ready(), o = await order(w, oak, 10, 40_00);
    await deliver(w, o, 10);
    await expect(adjustStock(w.as('assistant'), { itemId: oak, qty: -2, reason: 'Water damage' })).rejects.toThrow('doesn\'t allow this');
    await expect(adjustStock(w.as('manager'), { itemId: oak, qty: -2, reason: ' ' })).rejects.toThrow('Say why, for whoever reads this later.');
    await expect(adjustStock(w.as('manager'), { itemId: oak, qty: -11, reason: 'x' })).rejects.toThrow('Only 10 boards of Oak board 27mm are in stock.');
    await adjustStock(w.as('manager'), { itemId: oak, qty: -2, reason: 'Water damage' });
    expect(await state(w, oak)).toEqual([8, 320_00, 40_00]);
    expect(await codes(w, (await journalOf(w, 'stock_adjust', oak))!)).toEqual({ 1000: -80_00, 5006: 80_00 });
    // What is found comes in at the same average, so the cost of each doesn't change.
    await adjustStock(w.as('manager'), { itemId: oak, qty: 1, reason: 'Found behind the rack' });
    expect(await state(w, oak)).toEqual([9, 360_00, 40_00]);
    expect((await w.db.q<{ summary: string }>("select summary from audit_log where org_id = $1 and entity_type = 'stock_item' and action = 'adjusted' order by at, id", [w.org.id])).map((x) => x.summary)).toEqual(['2 boards of OAK-27 Oak board 27mm written off, £80.00. Water damage', '1 board of OAK-27 Oak board 27mm found, £40.00. Found behind the rack']);
    await balanced(w);
  });

  it('writes the cost down when stock would fetch less than it cost, and never up beyond it', async () => {
    const { w, oak } = await ready(), o = await order(w, oak, 10, 40_00), m = w.as('manager');
    await deliver(w, o, 10);
    await expect(revalueStock(w.as('assistant'), { itemId: oak, value: 250_00, reason: 'Marked' })).rejects.toThrow('doesn\'t allow this');
    await expect(revalueStock(m, { itemId: oak, value: 450_00, reason: 'Worth more' })).rejects.toThrow('10 boards of Oak board 27mm cost £400.00, and stock can\'t be held at more than it cost.');
    await revalueStock(m, { itemId: oak, value: 250_00, reason: 'Water marked, to be sold as seconds' });
    expect(await state(w, oak)).toEqual([10, 250_00, 25_00]);
    expect(await codes(w, (await journalOf(w, 'stock_adjust', oak))!)).toEqual({ 1000: -150_00, 5006: 150_00 });
    // It was the wrong pile. The write-down is taken back, as far as it went and no further.
    await expect(revalueStock(m, { itemId: oak, value: 420_00, reason: 'Wrong pile' })).rejects.toThrow('£150.00 of what was written down is left on what is held, so Oak board 27mm can go back up to £400.00 and no further.');
    await revalueStock(m, { itemId: oak, value: 400_00, reason: 'Wrong pile' });
    expect(await state(w, oak)).toEqual([10, 400_00, 40_00]);
    await expect(revalueStock(m, { itemId: oak, value: 400_01, reason: 'x' })).rejects.toThrow('10 boards of Oak board 27mm cost £400.00, and stock can\'t be held at more than it cost.');
    // Written down again, and four of the ten sold at the lower cost. Four tenths of the write-down left with them.
    await revalueStock(m, { itemId: oak, value: 300_00, reason: 'Sold as seconds after all' }); await sell(w, oak, 4, { price: 35_00 });
    expect(await state(w, oak)).toEqual([6, 180_00, 30_00]);
    expect((await itemOf(w.as('manager'), oak)).written_down).toBe(60_00);
    // The six that are left cost £240, so that is as far as they can come back up.
    await expect(revalueStock(m, { itemId: oak, value: 240_01, reason: 'x' })).rejects.toThrow('£60.00 of what was written down is left on what is held, so Oak board 27mm can go back up to £240.00 and no further.');
    await revalueStock(m, { itemId: oak, value: 240_00, reason: 'The marks sanded out' });
    expect(await state(w, oak)).toEqual([6, 240_00, 40_00]);
    expect((await itemOf(w.as('manager'), oak)).written_down).toBe(0);
    // When the last of it goes, nothing of a write-down is left behind.
    await revalueStock(m, { itemId: oak, value: 120_00, reason: 'Marked again' }); await sell(w, oak, 6, { price: 30_00 });
    expect([(await itemOf(w.as('manager'), oak)).on_hand, (await itemOf(w.as('manager'), oak)).value, (await itemOf(w.as('manager'), oak)).written_down]).toEqual([0, 0, 0]);
    await balanced(w);
  });

  it('says what stock was worth on any day, and what moved it', async () => {
    const { w, oak } = await ready(), o = await order(w, oak, 10, 40_00);
    w.at('2026-11-17'); await deliver(w, o, 10);
    w.at('2026-11-20'); await createSale(w.as('assistant'), { customerId: w.customer.harbour, date: '2026-11-20', lines: [{ description: 'Oak board 27mm', qty: 3, unitPrice: 75_00, taxCode: 'S', accountId: w.acc('4000'), itemId: oak }] });
    const at = async (day: string) => { const r = (await run(w.as('manager'), 'stock-valuation', { at: day })).result; return [r.rows.map((x) => [x.cells.item, x.cells.qty, x.cells.each, x.cells.value]), r.total?.value, r.notes?.[0]]; };
    // Before anything was delivered there is nothing to list, and so no total.
    expect(await at('2026-11-16')).toEqual([[], undefined, 'The ledger\'s stock account had the same on 16 Nov 2026.']);
    expect(await at('2026-11-18')).toEqual([[['OAK-27 Oak board 27mm', 10, 40_00, 400_00]], 400_00, 'The ledger\'s stock account had the same on 18 Nov 2026.']);
    expect(await at('2026-11-20')).toEqual([[['OAK-27 Oak board 27mm', 7, 40_00, 280_00]], 280_00, 'The ledger\'s stock account had the same on 20 Nov 2026.']);
    const moved = (await run(w.as('manager'), 'stock-movements', { from: '2026-11-01', to: '2026-11-30' })).result;
    expect(moved.rows.map((x) => [x.cells.date, x.cells.what, x.cells.qty, x.cells.value])).toEqual([['2026-11-17', 'Delivered', 10, 400_00], ['2026-11-20', 'Sold', -3, -120_00]]);
    // Somebody who can't see finance can't see what stock cost.
    await expect(run(w.as('staff'), 'stock-valuation', {})).rejects.toThrow();
  });

  it('never lets the stock account be changed by hand', async () => {
    const { w, oak, stock } = await ready(), o = await order(w, oak, 2, 40_00);
    const g = await deliver(w, o, 2), why = '1000 Stock is kept in step with the stock list, so nothing is posted to it by hand';
    await expect(submitJournal(w.as('accountant'), { date: DAY, description: 'Stock up', lines: [{ accountId: stock, debit: 100_00 }, { accountId: w.acc('5000'), credit: 100_00 }] })).rejects.toThrow(why);
    await expect(createRequisition(w.as('staff'), { title: 'Boards', departmentId: w.dept('IT'), supplierId: w.supplier.timber, lines: [{ description: 'Boards', qty: 1, unitPrice: 40_00, taxCode: 'S', accountId: stock }] })).rejects.toThrow('1000 Stock is only for items that are kept in stock. Choose the item for Boards, or another account.');
    // An invoice from the timber merchant would be taken for the order, which is right. One from anybody else can't be coded to stock.
    await expect(captureInvoice(w.as('assistant'), { supplierId: w.supplier.screens, supplierRef: 'NL-9', invoiceDate: DAY, lines: [{ description: 'Boards', qty: 1, unitPrice: 40_00, taxCode: 'S', accountId: stock }], vat: 8_00, gross: 48_00 })).rejects.toThrow('1000 Stock is kept up to date by NewBooks.');
    const { reverse } = await import('@/server/domain/ledger');
    await expect(reverse(w.as('manager'), (await journalOf(w, 'grn', g.id))!, DAY, 'Wrong')).rejects.toThrow(`${why}, and an entry that moved stock can't be taken out.`);
    await balanced(w);
  });

  it('counts the stock: one person counts, another accepts the differences', async () => {
    const { w, oak } = await ready(), o = await order(w, oak, 10, 40_00);
    await deliver(w, o, 10);
    const pine = await saveItem(w.as('assistant'), { code: 'PINE', name: 'Pine batten', buyPrice: 3_00 }), glue = await saveItem(w.as('assistant'), { code: 'GLUE', name: 'Wood glue', buyPrice: 6_00 });
    await openStock(w.as('manager'), { itemId: pine, qty: 20, value: 60_00, date: DAY });
    const id = await startCount(w.as('assistant'), { note: 'November' });
    await expect(startCount(w.as('assistant'))).rejects.toThrow('CNT-00001 is still open. Finish it, or put it aside, before starting another.');
    expect((await countOf(w.as('assistant'), id)).lines.map((l) => [l.code, l.expected, l.counted])).toEqual([['GLUE', 0, null], ['OAK-27', 10, null], ['PINE', 20, null]]);
    await expect(postCount(w.as('manager'), id)).rejects.toThrow('Nothing has been counted yet.');
    // Two boards are missing, four tubes of glue nobody knew about turn up, and the battens aren't counted.
    await enterCount(w.as('assistant'), id, [{ itemId: oak, counted: 8 }, { itemId: glue, counted: 4 }, { itemId: pine, counted: null }]);
    await handOver(w.as('assistant'), id);
    expect(await tasks(w, 'post_count')).toMatchObject([{ title: 'Look at the stock count CNT-00001 and accept its differences', assignee_role: 'management_accountant' }]);
    await expect(postCount(w.as('assistant'), id)).rejects.toThrow('doesn\'t allow this');
    // A board is sold while the count waits. Only the difference that was found is applied to what is there now.
    await sell(w, oak, 1);
    expect(await postCount(w.as('accountant'), id)).toEqual({ changed: 2, value: -56_00, skipped: 1 });
    expect([await state(w, oak), await state(w, glue), await state(w, pine)]).toEqual([[7, 280_00, 40_00], [4, 24_00, 6_00], [20, 60_00, 3_00]]);
    expect(await codes(w, (await journalOf(w, 'stock_count', id))!)).toEqual({ 1000: -56_00, 5006: 56_00 });
    expect([(await countOf(w.as('manager'), id)).count.status, await tasks(w, 'post_count')]).toEqual(['posted', []]);
    expect((await w.db.q<{ summary: string }>("select summary from audit_log where org_id = $1 and entity_type = 'stock_count' order by at, id", [w.org.id])).map((x) => x.summary).at(-1)).toBe('CNT-00001 finished: 2 differences, £56.00 written off. 1 item wasn\'t counted');
    await expect(enterCount(w.as('assistant'), id, [])).rejects.toThrow('CNT-00001 is finished, so it can\'t be changed.');
    // A count can be put aside, and nothing changes.
    const next = await startCount(w.as('accountant')); await cancelCount(w.as('accountant'), next);
    await expect(postCount(w.as('manager'), next)).rejects.toThrow('CNT-00002 is already put aside.');
    await balanced(w);
  });

  it('won\'t let whoever counted accept their own count, unless nobody else could', async () => {
    const { w, oak } = await ready(), o = await order(w, oak, 5, 40_00);
    await deliver(w, o, 5);
    const id = await startCount(w.as('accountant')); await enterCount(w.as('accountant'), id, [{ itemId: oak, counted: 4 }]);
    await expect(postCount(w.as('accountant'), id)).rejects.toThrow('You counted this stock, so someone else needs to accept the differences.');
    expect(await postCount(w.as('manager'), id)).toMatchObject({ changed: 1, value: -40_00 });
  });
});

describe('running low', () => {
  it('asks for more when what is held and on its way falls to the level, and stops asking once it is ordered', async () => {
    const { w, oak } = await ready({ reorder: true }), o = await order(w, oak, 6, 40_00);
    await deliver(w, o, 6);
    expect([low(await itemOf(w.as('manager'), oak)), await tasks(w, 'reorder')]).toEqual([false, []]);
    await sell(w, oak, 2);
    expect(await tasks(w, 'reorder')).toEqual([{ title: 'Running low: Oak board 27mm, 4 boards left', detail: 'OAK-27 Oak board 27mm is at or below 4 boards, and none is on order. The usual request is for 10 boards from Old Mill Timber.', assignee_role: 'finance_assistant' }]);
    expect(await toAsk(w.as('assistant'))).toEqual([{ supplierId: w.supplier.timber, supplier: 'Old Mill Timber', lines: [{ itemId: oak, code: 'OAK-27', description: 'Oak board 27mm', qty: 10, unitPrice: 40_00, taxCode: 'S' }] }]);
    // Somebody asks for ten more. From then on it is on its way, so there is nothing to ask.
    const r = await createRequisition(w.as('staff'), { title: 'More oak', departmentId: w.dept('IT'), supplierId: w.supplier.timber, lines: [{ description: 'Oak board 27mm', qty: 10, unitPrice: 40_00, taxCode: 'S', accountId: w.acc('7100'), itemId: oak }] });
    await saveItem(w.as('assistant'), { code: 'OAK-27', name: 'Oak board 27mm', unit: 'board', supplierId: w.supplier.timber, buyPrice: 40_00, reorderAt: 4, reorderQty: 10 }, oak);
    expect([(await itemOf(w.as('manager'), oak)).asked, await tasks(w, 'reorder'), await toAsk(w.as('assistant')), r.status]).toEqual([10, [], [], 'submitted']);
    expect((await items(w.as('manager'))).map((i) => i.code)).toEqual(['OAK-27']);
  });
});
