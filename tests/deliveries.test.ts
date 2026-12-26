import { beforeEach, describe, expect, it } from 'vitest';
import { codes, invariants, world, type World } from './world';
import { addAsset } from '@/server/domain/assets';
import { cashForecast } from '@/server/domain/banking';
import { closePeriod, controlChecks, grniSchedule } from '@/server/domain/close';
import { periodFor } from '@/server/domain/ledger';
import { approveRun, captureInvoice, eligibility, explain, proposeRun, setDispute, type InvoiceIn } from '@/server/domain/payables';
import { runFile } from '@/server/domain/paying';
import { closeOrder, correctReceipt, createRequisition, decideRequisition, noMoreToCome, recordReceipt } from '@/server/domain/purchasing';
import { createSale } from '@/server/domain/receivables';
import { itemOf, movesOf, revalueStock, saveItem } from '@/server/domain/stock';
import { trail } from '@/server/domain/trail';
import { explainAccount } from '@/server/reports/variance';
import { run } from '@/server/reports';
import { showDate, type Day } from '@/lib/dates';

// A delivery that was counted wrong or went back, and an order whose bill will never come.
const MON = '24-inch monitor';
let w: World, n = 0;
beforeEach(async () => { w = await world({ today: '2026-10-05' }); n = 0; });
const staff = () => w.as('staff'), clerk = () => w.as('assistant'), mgr = () => w.as('manager');
interface Order { po: string; number: string; line: string }
/** Ten monitors at £200 for IT, unless it says otherwise. */
const order = async (qty = 10, price = 200_00, o: { account?: string; what?: string; itemId?: string } = {}): Promise<Order> => {
  const what = o.what ?? MON, r = await createRequisition(staff(), { title: what, departmentId: w.dept('IT'), supplierId: w.supplier.screens, lines: [{ description: what, qty, unitPrice: price, taxCode: 'S', accountId: w.acc(o.account ?? '7100'), itemId: o.itemId }] });
  let d = await decideRequisition(w.as('holder'), r.id, true);
  for (const who of ['manager', 'director']) if (!d.poId) d = await decideRequisition(w.as(who), r.id, true);
  return { po: d.poId!, number: d.poNumber!, line: (await w.db.q('select id from po_lines where po_id = $1', [d.poId]))[0].id };
};
const deliver = (o: Order, qty: number, on?: Day) => recordReceipt(staff(), o.po, [{ poLineId: o.line, qty }], on);
const takeOff = (o: Order, grn: string, qty: number, why = 'Only eight were in the van', sentBack?: Day, who = staff()) => correctReceipt(who, grn, [{ poLineId: o.line, qty }], { why, sentBack });
const L = (qty: number, price = 200_00, what = MON) => ({ description: what, qty, unitPrice: price, taxCode: 'S' });
const bill = (o: Partial<InvoiceIn> & { lines: InvoiceIn['lines'] }) => captureInvoice(clerk(), { supplierId: w.supplier.screens, supplierRef: `NL-${++n}`, invoiceDate: '2026-10-12', ...o });
const credit = (creditsRef: string, qty: number, price = 200_00, what = MON) => bill({ kind: 'credit_note', supplierRef: `${creditsRef}C`, creditsRef, lines: [L(qty, price, what)] });
const get = async (id: string) => (await w.db.q('select * from ap_invoices where id = $1', [id]))[0];
const at = async (o: Order) => { const [p] = await w.db.q('select p.po_status, p.received, p.invoiced, p.not_billed from po_line_position p where p.po_id = $1', [o.po]); return [p.po_status, p.received, p.invoiced, p.not_billed]; };
const entry = async (source: string, id: string) => { const [j] = await w.db.q<{ id: string; date: Day }>('select id, date from journals where org_id = $1 and source = $2 and source_id = $3 order by number desc limit 1', [w.org.id, source, id]); return j ? [j.date, await codes(w, j.id)] : null; };
const tasks = async (kind: string) => (await w.db.q<{ title: string; detail: string }>("select title, detail from tasks where org_id = $1 and kind = $2 and status = 'open' order by title", [w.org.id, kind]));
const accrued = async () => (await grniSchedule(mgr())).map((g) => g.value);
const why = async (id: string) => (await eligibility(clerk(), '2026-12-31')).find((e) => e.id === id)?.reason;
const sound = async () => expect(await invariants(w)).toEqual({ ok: true, why: [] });

describe('a delivery that was counted wrong', () => {
  it('is put right on the day it came, and the rest is asked for again', async () => {
    const o = await order(), g = await deliver(o, 10, '2026-10-05');
    expect(await tasks('confirm_receipt')).toEqual([]);
    w.at('2026-10-14');
    const x = await takeOff(o, g.id, 2);
    expect(x).toMatchObject({ number: 'GRN-00002', stopped: [] });
    expect(await entry('grn', x.id)).toEqual(['2026-10-05', { 2110: 400_00, 7100: -400_00 }]);
    expect(await at(o)).toEqual(['part_received', 8, 0, 0]); expect(await accrued()).toEqual([1600_00]);
    expect((await tasks('confirm_receipt')).map((t) => t.detail)).toEqual([`Still to confirm from Northlight Displays Ltd: 2 of 10 ${MON}.`]);
    // What hasn't come is promised again, so the budget holder sees it.
    expect((await run(mgr(), 'open-orders')).result.total?.left).toBe(400_00);
    await sound();
  });
  it('goes back to nothing when none of it came', async () => {
    const o = await order(), g = await deliver(o, 10);
    await takeOff(o, g.id, 10, 'It was for the shop next door');
    expect(await at(o)).toEqual(['open', 0, 0, 0]); expect(await accrued()).toEqual([]);
    // The right goods can still be recorded, and the bill is matched to them.
    await deliver(o, 10); expect((await bill({ poNumber: o.number, lines: [L(10)] })).status).toBe('posted'); await sound();
  });
  it('is shown in the story of the order, beside the delivery it corrects', async () => {
    const o = await order(), g = await deliver(o, 10); await takeOff(o, g.id, 2); await takeOff(o, g.id, 1, 'Cracked screen', '2026-10-05');
    const t = await trail(w.as('auditor'), 'po', o.po);
    expect(t.slips.filter((s) => s.stage === 'receipt').map((s) => [s.title, s.number, s.amount, s.lines])).toEqual([
      ['Goods received', 'GRN-00001', 2000_00, [`10 x ${MON}`]],
      ['Delivery corrected', 'GRN-00002', -400_00, [`2 x ${MON} taken off GRN-00001`, 'Only eight were in the van']],
      ['Goods sent back', 'GRN-00003', -200_00, [`1 x ${MON} from GRN-00001`, 'Cracked screen']],
      ['Still to arrive', null, 600_00, [`3 x ${MON}`]]]);
    expect(t.evidence.find((e) => e.what === 'Delivery confirmed')).toMatchObject({ ok: false, detail: `7 of 10 x ${MON}` });
    // It can be opened from the correction as well.
    expect((await trail(w.as('auditor'), 'journal', (await w.db.q("select id from journals where source = 'grn' order by number desc limit 1"))[0].id)).slips[1].number).toBe(o.number);
  });
  it('is dated in the first open month when the month it came in is closed', async () => {
    w = await world({ today: '2026-09-21' });
    const o = await order(), g = await deliver(o, 10); w.at('2026-10-14');
    await closePeriod(mgr(), (await periodFor(mgr(), '2026-09-30')).id);
    const x = await takeOff(o, g.id, 2);
    expect(await entry('grn', x.id)).toEqual(['2026-10-01', { 2110: 400_00, 7100: -400_00 }]);
    expect((await w.db.q('select date from grns where id = $1', [x.id]))[0].date).toBe('2026-09-21'); await sound();
  });
  it('can only have taken off it what is there, by somebody who could have confirmed it', async () => {
    const o = await order(), g = await deliver(o, 6), later = await deliver(o, 4);
    await expect(takeOff(o, g.id, 7)).rejects.toThrow(`GRN-00001 has 6 of ${MON} on it, so 7 can't come off.`);
    await takeOff(o, g.id, 4);
    await expect(takeOff(o, g.id, 3)).rejects.toThrow(`GRN-00001 has 2 of ${MON} left on it, so 3 can't come off.`);
    await expect(takeOff(o, g.id, 1, '  ')).rejects.toThrow('Say what was wrong, for whoever reads this later.');
    await expect(correctReceipt(staff(), g.id, [], { why: 'x' })).rejects.toThrow('Enter how many to take off for at least one item.');
    await expect(takeOff(o, g.id, -1)).rejects.toThrow(`Enter how many of ${MON} to take off as a number above nothing.`);
    await expect(takeOff(o, g.id, 1, 'Broken', '2026-10-06')).rejects.toThrow('Choose the day it went back: today or earlier.');
    w.at('2026-10-14'); await expect(takeOff(o, later.id, 1, 'Broken', '2026-10-04')).rejects.toThrow('It came on 5 Oct 2026, so it can\'t have gone back before that.');
    const fixed = (await w.db.q("select id from grns where number = 'GRN-00003'"))[0].id;
    await expect(takeOff(o, fixed, 1)).rejects.toThrow('GRN-00003 is a correction itself. Record what came as a new delivery.');
    const other = await order(1, 10_00, { what: 'Cable' });
    await expect(correctReceipt(staff(), g.id, [{ poLineId: other.line, qty: 1 }], { why: 'x' })).rejects.toThrow('One of those items is not on GRN-00001.');
    await expect(takeOff(o, g.id, 1, 'x', undefined, w.as('auditor'))).rejects.toThrow('doesn\'t allow this');
    await expect(takeOff(o, g.id, 1, 'x', undefined, { ...staff(), userId: w.as('ceo').userId, departmentId: null })).rejects.toThrow('Only the named receiver, their department or finance can correct this delivery.');
    await takeOff(o, g.id, 1, 'Finance counted them', undefined, clerk()); expect((await at(o)).slice(0, 2)).toEqual(['part_received', 5]); await sound();
  });
});

describe('a bill for goods that turn out not to be here', () => {
  it('is held to what came, whether it comes later or is waiting already', async () => {
    const o = await order(), g = await deliver(o, 6), i = await bill({ poNumber: o.number, lines: [L(8)] });
    expect((await get(i.id)).hold_reason).toBe(`Invoiced for 8 x ${MON}, 6 received.`);
    await takeOff(o, g.id, 2);
    expect((await get(i.id)).hold_reason).toBe(`Invoiced for 8 x ${MON}, 4 received.`); await sound();
  });
  it('is stopped when it was posted already, and paid less the credit once that comes', async () => {
    const o = await order(), g = await deliver(o, 10), i = await bill({ poNumber: o.number, lines: [L(10)] });
    expect(i.status).toBe('posted'); expect(await why(i.id)).toBeNull();
    w.at('2026-10-14');
    expect((await takeOff(o, g.id, 2)).stopped).toEqual(['NL-1']);
    // The supplier owes a credit for two, so the accrual is the other way round until it comes.
    expect(await accrued()).toEqual([-400_00]); await sound();
    const said = `10 x ${MON} billed for ${o.number}, and 8 received.`;
    expect(await why(i.id)).toBe(`In dispute: ${said}`);
    expect((await explain(clerk(), i.id)).external).toBe(`Invoice NL-1 for £2,400.00 is on hold. Our records for order ${o.number} show 8 received out of the 10 you have invoiced (${MON}). Please send a credit note for the difference, or tell us when the rest will arrive.`);
    expect(await tasks('credit_due')).toEqual([{ title: 'Ask Northlight Displays Ltd for a credit note', detail: `They have billed 10 x ${MON} on ${o.number} and 8 are here. The other 2 came to £400.00 before VAT. This closes by itself when the credit note is entered or the rest comes. If none is coming, close the order and say so there.` }]);
    const [m] = await w.db.q("select status, subject, body from messages where kind = 'about_bill' and entity_id = $1", [i.id]);
    expect(m).toMatchObject({ status: 'draft', subject: 'Your invoice NL-1' }); expect(m.body).toContain(`show 8 received out of the 10 you have invoiced (${MON}). Please send a credit note for the difference`);
    const c = await credit('NL-1', 2);
    expect(c.status).toBe('posted'); expect((await entry('ap_credit', c.id))![1]).toEqual({ 2100: 480_00, 2110: -400_00, 2201: -80_00 });
    expect(await at(o)).toEqual(['part_received', 8, 8, 0]); expect(await accrued()).toEqual([]);
    expect([await why(i.id), await why(c.id)]).toEqual([null, null]); expect(await tasks('credit_due')).toEqual([]);
    expect((await w.db.q("select status from messages where kind = 'about_bill' and entity_id = $1", [i.id]))[0].status).toBe('discarded');
    expect((await proposeRun(clerk(), '2026-12-01', w.bank)).total).toBe(1920_00); await sound();
  });
  it('is paid in full after all when the rest comes', async () => {
    const o = await order(), g = await deliver(o, 10), i = await bill({ poNumber: o.number, lines: [L(10)] });
    await takeOff(o, g.id, 2); await deliver(o, 1);
    expect(await why(i.id)).toBe(`In dispute: 10 x ${MON} billed for ${o.number}, and 9 received.`);
    await deliver(o, 1);
    expect(await why(i.id)).toBeNull(); expect(await tasks('credit_due')).toEqual([]); expect(await at(o)).toEqual(['received', 10, 10, 0]); expect(await accrued()).toEqual([]); await sound();
  });
  it('comes out of a payment run that is waiting', async () => {
    const o = await order(), g = await deliver(o, 10), i = await bill({ poNumber: o.number, lines: [L(10)] }), two = await order(1, 100_00, { what: 'Dock' });
    await deliver(two, 1); await bill({ poNumber: two.number, lines: [L(1, 100_00, 'Dock')] });
    const r = await proposeRun(clerk(), '2026-12-01', w.bank); expect(r.total).toBe(2520_00);
    await takeOff(o, g.id, 2); await approveRun(mgr(), r.id);
    expect((await w.db.q('select sum(amount) as n from payment_run_items where run_id = $1 and included', [r.id]))[0].n).toBe(120_00); expect(await why(i.id)).toMatch(/^In dispute/);
  });
  it('says so when the money may be on its way already', async () => {
    const o = await order(), g = await deliver(o, 10), i = await bill({ poNumber: o.number, lines: [L(10)] }), r = await proposeRun(clerk(), '2026-12-01', w.bank);
    await approveRun(mgr(), r.id); await runFile(clerk(), r.id); expect((await takeOff(o, g.id, 2)).stopped).toEqual(['NL-1']);
    const late = `NL-1: A file has been made for ${r.number} with it in. If one is at the bank already, it will still be paid. Nothing more can be sent to the bank from ${r.number} until this is settled or taken out.`;
    expect((await tasks('credit_due'))[0].detail).toContain(late); await deliver(o, 1); expect((await tasks('credit_due'))[0].detail).toContain(late);
    await expect(runFile(clerk(), r.id)).rejects.toThrow(/in dispute/i); await deliver(o, 1); expect((await runFile(clerk(), r.id)).text).toContain('2400.00'); expect(await why(i.id)).toMatch(/run/i);
  });
  it('stops the latest bills first, and no more of them than it takes', async () => {
    const o = await order(), g = await deliver(o, 10); const ids: string[] = [];
    for (const [i, qty] of [4, 3, 3].entries()) ids.push((await bill({ poNumber: o.number, invoiceDate: `2026-10-0${i + 1}`, lines: [L(qty)] })).id);
    const held = async () => (await Promise.all(ids.map(why))).map((x) => !!x);
    expect((await takeOff(o, g.id, 2)).stopped).toEqual(['NL-3']); expect(await held()).toEqual([false, false, true]);
    expect((await takeOff(o, g.id, 3)).stopped).toEqual(['NL-2']); expect(await held()).toEqual([false, true, true]);
    await credit('NL-3', 3); expect(await held()).toEqual([false, true, false]); await credit('NL-2', 2); expect(await held()).toEqual([false, false, false]); await sound();
  });
  it('is left as somebody else marked it, and when somebody has settled it', async () => {
    const o = await order(), g = await deliver(o, 10), i = await bill({ poNumber: o.number, lines: [L(10)] });
    await setDispute(clerk(), i.id, true, 'Wrong model');
    await takeOff(o, g.id, 2); expect(await why(i.id)).toBe('In dispute: Wrong model');
    await deliver(o, 2); expect(await why(i.id)).toBe('In dispute: Wrong model');
    await setDispute(clerk(), i.id, false); expect(await why(i.id)).toBeNull(); await sound();
  });
  it('asks for a credit even when the bill has been paid', async () => {
    const o = await order(), g = await deliver(o, 10), i = await bill({ poNumber: o.number, lines: [L(10)] });
    await w.db.q("update ap_invoices set paid = gross, status = 'paid' where id = $1", [i.id]);
    expect((await takeOff(o, g.id, 2)).stopped).toEqual([]);
    expect(await tasks('credit_due')).toHaveLength(1); expect((await get(i.id)).disputed).toBe(false);
    expect((await w.db.q("select status from messages where kind = 'about_bill' and entity_id = $1", [i.id]))).toEqual([{ status: 'draft' }]);
  });
  it('is not credited twice when the credit note came before anybody said the goods had gone', async () => {
    const o = await order(), g = await deliver(o, 10), i = await bill({ poNumber: o.number, lines: [L(10)] }), c = await credit('NL-1', 2);
    expect((await entry('ap_credit', c.id))![1]).toEqual({ 2100: 480_00, 2201: -80_00, 7100: -400_00 });
    const x = await takeOff(o, g.id, 2, 'Dead on arrival', '2026-10-05');
    expect(await entry('grn', x.id)).toBeNull(); expect(await at(o)).toEqual(['part_received', 8, 8, 0]);
    expect(await accrued()).toEqual([]); expect(await tasks('credit_due')).toEqual([]); expect(await why(i.id)).toBeNull(); await sound();
  });
});

describe('something bought to keep, or to sell', () => {
  it('keeps the asset register in step from the day it goes back', async () => {
    const o = await order(2, 1000_00, { account: '0020', what: 'Server' }), g = await deliver(o, 2), i = await bill({ poNumber: o.number, lines: [L(2, 1000_00, 'Server')] });
    const id = await addAsset(w.as('accountant'), { name: 'Two servers', costAccountId: w.acc('0020'), acquired: '2026-10-05', cost: 2000_00, lifeMonths: 36, invoiceId: i.id });
    const out = async () => (await controlChecks(mgr(), mgr().today)).filter((k) => k.difference);
    expect(await out()).toEqual([]);
    await takeOff(o, g.id, 1, 'It won\'t start', '2026-10-05'); expect(await out()).toEqual([]);
    await credit('NL-1', 1, 1000_00, 'Server'); expect(await out()).toEqual([]);
    expect((await w.db.q('select cost from assets where id = $1', [id]))[0].cost).toBe(1000_00); await sound();
  });
  const oak = async () => saveItem(clerk(), { code: 'OAK', name: 'Oak board', unit: 'board', supplierId: w.supplier.screens, buyPrice: 40_00, sellPrice: 75_00, incomeAccountId: w.acc('4000') });
  const buy = async (id: string, qty: number, price: number) => { const o = await order(qty, price, { what: 'Oak board', itemId: id, account: '1000' }); return { o, g: await deliver(o, qty) }; };
  const sell = (id: string, qty: number) => createSale(clerk(), { customerId: w.customer.harbour, date: '2026-10-05', lines: [{ description: 'Oak board', qty, unitPrice: 75_00, taxCode: 'S', accountId: w.acc('4000'), itemId: id }] });
  const state = async (id: string) => { const i = await itemOf(mgr(), id); return [i.on_hand, i.value]; };
  it('leaves stock at what it came in at', async () => {
    const id = await oak(); await buy(id, 10, 40_00); const { o, g } = await buy(id, 10, 46_00);
    const x = await takeOff(o, g.id, 2, 'Eight in the bundle');
    expect(await entry('grn', x.id)).toEqual(['2026-10-05', { 1000: -92_00, 2110: 92_00 }]); expect(await state(id)).toEqual([18, 768_00]);
    expect((await movesOf(mgr(), id))[0]).toMatchObject({ kind: 'receipt', qty: -2, value: -92_00, note: `Taken off GRN-00002, ${o.number}` }); await sound();
  });
  it('puts right what was charged for the ones already sold, when none are left', async () => {
    const id = await oak(); await buy(id, 10, 40_00); const { o, g } = await buy(id, 10, 46_00); await sell(id, 18);
    // Eighteen went out at the average of £43. If only eighteen had come they would have cost £768.
    const x = await takeOff(o, g.id, 2);
    expect(await entry('grn', x.id)).toEqual(['2026-10-05', { 1000: -86_00, 2110: 92_00, 5005: -6_00 }]); expect(await state(id)).toEqual([0, 0]); await sound();
  });
  it('gives back its share of what was written down', async () => {
    const id = await oak(), { o, g } = await buy(id, 10, 46_00); await revalueStock(w.as('accountant'), { itemId: id, value: 100_00, reason: 'Warped' });
    const x = await takeOff(o, g.id, 8, 'The mill took them back', '2026-10-05');
    expect(await entry('grn', x.id)).toEqual(['2026-10-05', { 1000: -80_00, 2110: 368_00, 5006: -288_00 }]); expect(await state(id)).toEqual([2, 20_00]);
    expect((await itemOf(mgr(), id)).written_down).toBe(72_00); await sound();
  });
  it('can\'t leave stock when it isn\'t in it', async () => {
    const id = await oak(), { o, g } = await buy(id, 10, 40_00); await sell(id, 9);
    await expect(takeOff(o, g.id, 2)).rejects.toThrow('Only 1 board of Oak board is in stock, so 2 boards can\'t be taken off. Count the stock first.');
    expect(await at(o)).toEqual(['received', 10, 0, 0]); await sound();
  });
  it('comes off what is held when the credit note was there first', async () => {
    const id = await oak(), { o, g } = await buy(id, 10, 40_00); await bill({ poNumber: o.number, lines: [L(10, 40_00, 'Oak board')] });
    const c = await credit('NL-1', 2, 40_00, 'Oak board'); expect((await entry('ap_credit', c.id))![1]).toEqual({ 2100: 96_00, 2201: -16_00, 5005: -80_00 });
    const x = await takeOff(o, g.id, 2, 'Split', '2026-10-05');
    expect(await entry('grn', x.id)).toEqual(['2026-10-05', { 1000: -80_00, 5005: 80_00 }]); expect(await state(id)).toEqual([8, 320_00]); expect(await accrued()).toEqual([]); await sound();
  });
});

describe('an order that will never be billed for what came', () => {
  it('takes it out of the accounts when it is closed', async () => {
    const o = await order(); await deliver(o, 8);
    await closeOrder(clerk(), o.po, 'They sent the wrong ones and told us to keep them', { noMore: true });
    expect(await entry('order_closed', o.po)).toEqual(['2026-10-05', { 2110: 1600_00, 7100: -1600_00 }]);
    expect(await at(o)).toEqual(['closed', 8, 0, 8]); expect(await accrued()).toEqual([]);
    const t = await trail(w.as('auditor'), 'po', o.po);
    expect(t.slips.map((s) => [s.stage, s.title])).toEqual([['requisition', 'Requisition'], ['order', 'Purchase order'], ['receipt', 'Goods received'], ['journal', 'Never billed']]);
    expect(t.slips[3]).toMatchObject({ amount: -1600_00, lines: [`8 x ${MON}`, 'They sent the wrong ones and told us to keep them'] });
    // The entry leads back to the order.
    expect((await trail(w.as('auditor'), 'journal', t.slips[3].journal!.id)).slips[1].number).toBe(o.number); await sound();
  });
  it('is kept until the bill comes when one is expected, and in the cash forecast', async () => {
    const o = await order(); await deliver(o, 8); await closeOrder(clerk(), o.po, 'Two were discontinued');
    expect(await accrued()).toEqual([1600_00]);
    const items = (await cashForecast(mgr(), '2026-10-05')).weeks.flatMap((x) => x.items).filter((x) => x.kind === 'Orders');
    expect(items.map((x) => [x.what, x.amount])).toEqual([[`Northlight Displays Ltd, ${o.number} ${MON}`, -1920_00]]);
    expect((await trail(w.as('auditor'), 'po', o.po)).slips.at(-1)).toMatchObject({ stage: 'invoice', state: 'waiting' });
    // The bill finds a closed order by itself.
    const i = await bill({ lines: [L(8)] }); expect([i.status, (await get(i.id)).po_id]).toEqual(['posted', o.po]); expect(await accrued()).toEqual([]); await sound();
  });
  it('can be said later, once, and only when the order is closed', async () => {
    const o = await order(); await deliver(o, 8);
    await expect(noMoreToCome(clerk(), o.po, 'Free')).rejects.toThrow(`${o.number} is still open. Close it, and say there that nothing more is coming.`);
    await closeOrder(clerk(), o.po, 'Discontinued');
    await expect(noMoreToCome(staff(), o.po, 'Free')).rejects.toThrow('doesn\'t allow this');
    await expect(noMoreToCome(clerk(), o.po, ' ')).rejects.toThrow('Say how you know that nothing more is coming.');
    await noMoreToCome(clerk(), o.po, 'They agreed to let it go'); expect(await accrued()).toEqual([]);
    await expect(noMoreToCome(clerk(), o.po, 'Again')).rejects.toThrow(`Nothing on ${o.number} is waiting for a bill or a credit note.`); await sound();
  });
  it('still takes a bill that comes after all, at what it says', async () => {
    const o = await order(); await deliver(o, 8); await closeOrder(clerk(), o.po, 'Discontinued', { noMore: true });
    const i = await bill({ lines: [L(5)] }); expect(i.status).toBe('posted');
    expect((await entry('ap_invoice', i.id))![1]).toEqual({ 2100: -1200_00, 2201: 200_00, 7100: 1000_00 }); expect(await at(o)).toEqual(['closed', 8, 5, 3]); expect(await accrued()).toEqual([]);
    await bill({ lines: [L(3)] }); expect(await at(o)).toEqual(['closed', 8, 8, 0]); await sound();
  });
  it('leaves nothing accrued when what came is taken off as well', async () => {
    const o = await order(), g = await deliver(o, 8); await closeOrder(clerk(), o.po, 'Discontinued', { noMore: true });
    const x = await takeOff(o, g.id, 3); expect(await entry('grn', x.id)).toBeNull();
    expect(await at(o)).toEqual(['closed', 5, 0, 5]); expect(await accrued()).toEqual([]); expect(await tasks('credit_due')).toEqual([]); await sound();
  });
  it('is a cost when more was billed than came and no credit is coming', async () => {
    const o = await order(), g = await deliver(o, 10), i = await bill({ poNumber: o.number, lines: [L(10)] }); await takeOff(o, g.id, 2);
    await closeOrder(clerk(), o.po, 'They say all ten were sent', { noMore: true });
    expect((await entry('order_closed', o.po))![1]).toEqual({ 2110: -400_00, 7100: 400_00 }); expect(await at(o)).toEqual(['closed', 8, 10, -2]);
    expect(await accrued()).toEqual([]); expect(await tasks('credit_due')).toEqual([]); expect(await why(i.id)).toBeNull(); await sound();
    // If they change their minds, the credit takes the cost back out.
    const c = await credit('NL-1', 2); expect((await entry('ap_credit', c.id))![1]).toEqual({ 2100: 480_00, 2201: -80_00, 7100: -400_00 }); expect(await at(o)).toEqual(['closed', 8, 8, 0]); await sound();
  });
  it('takes the cost out of stock that is held, and out of the cost of what has been sold', async () => {
    const id = await saveItem(clerk(), { code: 'OAK', name: 'Oak board', unit: 'board', buyPrice: 40_00, sellPrice: 75_00, incomeAccountId: w.acc('4000') });
    const o = await order(10, 40_00, { what: 'Oak board', itemId: id, account: '1000' }); await deliver(o, 10);
    await createSale(clerk(), { customerId: w.customer.harbour, date: '2026-10-05', lines: [{ description: 'Oak board', qty: 4, unitPrice: 75_00, taxCode: 'S', accountId: w.acc('4000'), itemId: id }] });
    await closeOrder(clerk(), o.po, 'A gift from the mill', { noMore: true });
    expect([(await itemOf(mgr(), id)).on_hand, (await itemOf(mgr(), id)).value]).toEqual([6, 0]);
    const cost = async () => (await w.db.q("select coalesce(sum(amount), 0) as n from ledger_lines where org_id = $1 and account_code = '5005'", [w.org.id]))[0].n; expect(await cost()).toBe(0); await sound();
    // A bill for them after all: six boards of it are still held.
    await bill({ lines: [L(10, 40_00, 'Oak board')] }); expect((await itemOf(mgr(), id)).value).toBe(240_00); expect(await cost()).toBe(160_00); await sound();
  });
});

describe('what the reports say about it', () => {
  it('never gives less than none as what was bought', async () => {
    w = await world({ today: '2026-08-03' });
    const months: Day[] = ['2026-08-03', '2026-09-01', '2026-10-01'];
    let last!: { o: Order; g: { id: string } };
    for (const [i, day] of months.entries()) { w.at(day); const o = await order(i === 2 ? 12 : 4); last = { o, g: await deliver(o, i === 2 ? 12 : 4) }; }
    w.at('2026-11-05'); await takeOff(last.o, last.g.id, 8, 'We only wanted four', '2026-11-05');
    const said = async (from: Day, to: Day) => (await explainAccount(mgr(), w.acc('7100'), from, to)).reasons.map((r) => r.text).join('\n');
    expect(await said('2026-11-01', '2026-11-30')).toMatch(/^Northlight Displays Ltd: £1,600 came back, against a usual £1,333 spent$/m); expect(await said('2026-10-01', '2026-10-31')).toMatch(/^12 of 24-inch monitor from Northlight Displays Ltd, against a usual 4$/m); await sound();
  });
  it('gives every kind of entry a name', async () => {
    const o = await order(); await deliver(o, 8); await closeOrder(clerk(), o.po, 'Free', { noMore: true });
    const rows = (await run(mgr(), 'journals', { from: '2026-10-01', to: '2026-10-31' })).result.rows.map((r) => r.cells.source);
    expect(rows).toContain('Order closed'); expect(rows.filter((s) => /_/.test(String(s)))).toEqual([]); expect(showDate('2026-10-05')).toBe('5 Oct 2026');
  });
});
