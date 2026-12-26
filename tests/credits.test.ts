import { beforeEach, describe, expect, it } from 'vitest';
import { codes, invariants, world, type World } from './world';
import { grniSchedule } from '@/server/domain/close';
import { acceptDifference, captureInvoice, decideInvoice, eligibility, rejectInvoice, setDispute, type InvoiceIn } from '@/server/domain/payables';
import { correctReceipt, createRequisition, decideRequisition, recordReceipt } from '@/server/domain/purchasing';

// What a supplier's credit note does to the bill it is for, and to the order behind that.
const MON = '24-inch monitor';
let w: World, n = 0;
beforeEach(async () => { w = await world({ today: '2026-10-05' }); n = 0; });
const staff = () => w.as('staff'), clerk = () => w.as('assistant'), mgr = () => w.as('manager');
interface Order { po: string; number: string; line: string; grn: string | null }
const order = async (o: { here?: number; qty?: number; price?: number; what?: string } = {}): Promise<Order> => {
  const what = o.what ?? MON, r = await createRequisition(staff(), { title: what, departmentId: w.dept('IT'), supplierId: w.supplier.screens, lines: [{ description: what, qty: o.qty ?? 10, unitPrice: o.price ?? 200_00, taxCode: 'S', accountId: w.acc('7100') }] });
  const d = await decideRequisition(w.as('holder'), r.id, true), line = (await w.db.q('select id from po_lines where po_id = $1', [d.poId]))[0].id;
  return { po: d.poId!, number: d.poNumber!, line, grn: o.here === 0 ? null : (await recordReceipt(staff(), d.poId!, [{ poLineId: line, qty: o.here ?? 10 }])).id };
};
const L = (qty: number, price = 200_00, what = MON) => ({ description: what, qty, unitPrice: price, taxCode: 'S' });
const bill = (o: Partial<InvoiceIn> & { lines: InvoiceIn['lines'] }) => captureInvoice(clerk(), { supplierId: w.supplier.screens, supplierRef: `NL-${++n}`, invoiceDate: '2026-10-05', ...o });
const credit = (creditsRef: string | null, lines: InvoiceIn['lines'], more: Partial<InvoiceIn> = {}) => bill({ kind: 'credit_note', supplierRef: `C-${n}`, creditsRef, lines, ...more });
const get = async (id: string) => (await w.db.q('select * from ap_invoices where id = $1', [id]))[0];
const state = async (id: string) => { const i = await get(id); return [i.status, i.hold_reason]; };
const at = async (o: Order) => { const [p] = await w.db.q('select received, invoiced, not_billed from po_line_position where po_id = $1', [o.po]); return [p.received, p.invoiced, p.not_billed]; };
const entry = async (id: string) => codes(w, (await get(id)).journal_id);
const accrued = async () => (await grniSchedule(mgr())).map((g) => g.value);
const cost = async () => (await w.db.q("select coalesce(sum(amount), 0) as n from ledger_lines where org_id = $1 and account_code = '7100'", [w.org.id]))[0].n;
const owed = async () => (await w.db.q("select coalesce(sum(case kind when 'invoice' then gross - paid else paid - gross end), 0) as n from ap_invoices where org_id = $1 and status in ('posted','paid')", [w.org.id]))[0].n;
const tasks = async (kind: string) => (await w.db.q("select count(*)::int as n from tasks where org_id = $1 and kind = $2 and status = 'open'", [w.org.id, kind]))[0].n;
const sound = async () => expect(await invariants(w)).toEqual({ ok: true, why: [] });

describe('a credit note beside a bill that is on hold', () => {
  it('lets the bill through when it is for the ones that didn\'t come', async () => {
    const o = await order({ here: 8 }), i = await bill({ poNumber: o.number, lines: [L(10)] }), c = await credit('NL-1', [L(2)]);
    expect([(await state(i.id))[0], c.status]).toEqual(['posted', 'posted']); expect(await at(o)).toEqual([8, 8, 0]); expect([await accrued(), await cost(), await owed()]).toEqual([[], 1600_00, 1920_00]);
    expect(await tasks('credit_due')).toBe(0); await sound();
  });
  it('doesn\'t let it through by taking money off the price of goods that never came', async () => {
    const o = await order({ here: 0 }), i = await bill({ poNumber: o.number, lines: [L(10)] }), c = await credit('NL-1', [L(10, 20_00)]);
    expect(await state(i.id)).toEqual(['on_hold', `Nothing has been confirmed as received for 10 x ${MON}.`]); expect(await state(c.id)).toEqual(['on_hold', 'Waiting for invoice NL-1, which is still on hold.']);
    // Both go in once the goods are here.
    await recordReceipt(staff(), o.po, [{ poLineId: o.line, qty: 10 }]);
    expect([(await state(i.id))[0], (await state(c.id))[0]]).toEqual(['posted', 'posted']); expect(await at(o)).toEqual([10, 10, 0]); expect([await accrued(), await cost(), await owed()]).toEqual([[], 1800_00, 2160_00]); await sound();
  });
  it('lets it through when it brings the price down to what was ordered', async () => {
    const o = await order(), i = await bill({ poNumber: o.number, lines: [L(10, 220_00)] });
    expect((await state(i.id))[1]).toBe(`${MON} was ordered at £200.00 and invoiced at £220.00, £200.00 more in total.`); expect(await tasks('price_query')).toBe(1);
    await credit('NL-1', [L(10, 15_00)]);
    expect((await state(i.id))[1]).toBe(`${MON} was ordered at £200.00 and invoiced at £220.00, £50.00 more in total after what has been credited.`);
    // The rest of it can come on another credit note, and in other words.
    const c = await bill({ kind: 'credit_note', supplierRef: 'C-9', creditsRef: 'NL-1', lines: [{ ...L(1, 50_00, 'Price correction'), accountId: w.acc('7100') }] });
    expect([(await state(i.id))[0], c.status]).toEqual(['posted', 'posted']); expect(await tasks('price_query')).toBe(0); expect(await at(o)).toEqual([10, 10, 0]); expect([await accrued(), await cost(), await owed()]).toEqual([[], 2000_00, 2400_00]); await sound();
  });
  it('asks when the supplier keeps back part of the price of the ones that didn\'t come', async () => {
    const o = await order({ here: 8 }), i = await bill({ poNumber: o.number, lines: [L(10)] }), c = await credit('NL-1', [L(2, 150_00)]);
    expect((await state(i.id))[1]).toBe(`What was credited for ${MON} leaves £100.00 more to pay than the ones received were ordered at.`); expect((await state(c.id))[0]).toBe('on_hold');
    await acceptDifference(mgr(), i.id, 'They charge a quarter for restocking');
    // The credit goes in with it, and isn't left waiting.
    expect([(await state(i.id))[0], (await state(c.id))[0]]).toEqual(['posted', 'posted']); expect(await at(o)).toEqual([8, 8, 0]); expect([await accrued(), await cost(), await owed()]).toEqual([[], 1700_00, 2040_00]); await sound();
  });
  it('settles something nobody ordered when it credits that in full', async () => {
    const o = await order(), i = await bill({ poNumber: o.number, lines: [L(10), L(1, 25_00, 'Express handling')] }); expect((await state(i.id))[0]).toBe('on_hold'); expect(await tasks('line_query')).toBe(1);
    await credit('NL-1', [L(1, 25_00, 'Express handling')]);
    expect((await state(i.id))[0]).toBe('posted'); expect(await tasks('line_query')).toBe(0); expect([await accrued(), await cost(), await owed()]).toEqual([[], 2000_00, 2400_00]); await sound();
  });
  it('never takes back more than was billed', async () => {
    const o = await order({ here: 0 }), i = await bill({ poNumber: o.number, lines: [L(5)] }), a = await credit('NL-1', [L(2)]), b = await bill({ kind: 'credit_note', supplierRef: 'C-9', creditsRef: 'NL-1', lines: [L(5)] });
    // Three of the five are left to credit, so the second one isn't for goods on this bill, whatever it says. Finance can see both.
    expect(await at(o)).toEqual([0, 0, 0]); expect([(await state(i.id))[0], (await state(a.id))[0], (await state(b.id))[0]]).toEqual(['on_hold', 'on_hold', 'on_hold']);
    await rejectInvoice(clerk(), b.id, 'It replaces C-1'); await bill({ kind: 'credit_note', supplierRef: 'C-10', creditsRef: 'NL-1', lines: [L(3)] });
    expect((await state(i.id))[0]).toBe('posted'); expect(await at(o)).toEqual([0, 0, 0]); expect([await accrued(), await cost(), await owed()]).toEqual([[], 0, 0]); await sound();
  });
  it('is turned down along with it', async () => {
    const o = await order({ here: 8 }), i = await bill({ poNumber: o.number, lines: [L(9)] }), c = await credit('NL-1', [L(1, 20_00)]);
    await rejectInvoice(clerk(), i.id, 'They sent a new one'); expect(await state(c.id)).toEqual(['rejected', 'Invoice NL-1 was rejected, so there is nothing for it to credit.']); expect(await owed()).toBe(0); await sound();
  });
  it('can\'t be let through by itself', async () => {
    const o = await order({ here: 0 }); await bill({ poNumber: o.number, lines: [L(5)] }); const c = await credit('NL-1', [L(2)]);
    await expect(acceptDifference(mgr(), c.id, 'Fine')).rejects.toThrow('PIN-00002 goes in with the invoice it is for. Settle that one first.');
  });
  it('is left out while it is in dispute itself', async () => {
    const o = await order({ here: 7 }), i = await bill({ poNumber: o.number, lines: [L(10)] }), c = await credit('NL-1', [L(2)]); expect((await state(i.id))[0]).toBe('on_hold');
    await setDispute(clerk(), c.id, true, 'It should be three'); await recordReceipt(staff(), o.po, [{ poLineId: o.line, qty: 1 }]); expect((await state(i.id))[0]).toBe('on_hold');
    await setDispute(clerk(), c.id, false); expect([(await state(i.id))[0], (await state(c.id))[0]]).toEqual(['posted', 'posted']); expect(await at(o)).toEqual([8, 8, 0]); await sound();
  });
  it('waits for a bill that somebody has still to approve', async () => {
    const i = await bill({ departmentId: w.dept('IT'), lines: [{ ...L(1, 500_00, 'Survey'), accountId: w.acc('7100') }] }); expect((await state(i.id))[0]).toBe('approval');
    const c = await credit('NL-1', [L(1, 100_00, 'Survey')]); expect(await state(c.id)).toEqual(['on_hold', 'Waiting for invoice NL-1, which is waiting for approval.']); expect(await owed()).toBe(0);
    await decideInvoice(w.as('holder'), i.id, true); expect((await state(c.id))[0]).toBe('posted'); expect(await owed()).toBe(480_00); await sound();
    const x = await bill({ departmentId: w.dept('IT'), lines: [{ ...L(1, 500_00, 'Second survey'), accountId: w.acc('7100') }] }), k = await credit(`NL-${n}`, [L(1, 100_00, 'Second survey')]);
    await decideInvoice(w.as('holder'), x.id, false, 'We never asked for it'); expect((await state(k.id))[0]).toBe('rejected'); expect(await owed()).toBe(480_00); await sound();
  });
});

describe('a credit note for a bill that is in the ledger', () => {
  const short = async () => { const o = await order(), i = await bill({ poNumber: o.number, lines: [L(10)] }); await correctReceipt(staff(), o.grn!, [{ poLineId: o.line, qty: 2 }], { why: 'Two were broken' }); return { o, i }; };
  it('settles what isn\'t here when it doesn\'t say which bill it is for', async () => {
    const { o, i } = await short(); expect(await accrued()).toEqual([-400_00]);
    const c = await credit(null, [{ ...L(2), accountId: w.acc('7100') }]);
    expect(await entry(c.id)).toEqual({ 2100: 480_00, 2110: -400_00, 2201: -80_00 }); expect(await at(o)).toEqual([8, 8, 0]); expect((await get(c.id)).po_id).toBe(o.po);
    expect((await eligibility(clerk(), '2026-12-31')).find((e) => e.id === i.id)?.reason).toBeNull(); expect(await tasks('credit_due')).toBe(0); await sound();
  });
  it('settles as much as isn\'t here when it is for more', async () => {
    const { o } = await short(), c = await credit('NL-1', [L(3)]);
    expect(await entry(c.id)).toEqual({ 2100: 720_00, 2110: -400_00, 2201: -120_00, 7100: -200_00 }); expect(await accrued()).toEqual([]); expect(await tasks('credit_due')).toBe(0); await sound();
    // The third one goes back a day later, and that is settled already.
    await correctReceipt(staff(), o.grn!, [{ poLineId: o.line, qty: 1 }], { why: 'And another', sentBack: '2026-10-05' });
    expect(await at(o)).toEqual([7, 7, 0]); expect([await accrued(), await cost()]).toEqual([[], 1400_00]); expect(await tasks('credit_due')).toBe(0); await sound();
  });
  it('is money off when it is for a small part of the price', async () => {
    const { o } = await short(), c = await credit('NL-1', [L(2, 20_00)]);
    expect(await entry(c.id)).toEqual({ 2100: 48_00, 2201: -8_00, 7100: -40_00 }); expect(await at(o)).toEqual([8, 10, 0]); expect(await tasks('credit_due')).toBe(1); await sound();
  });
  it('leaves what the supplier keeps back as a cost', async () => {
    const { o } = await short(), c = await credit('NL-1', [L(2, 150_00)]);
    expect(await entry(c.id)).toEqual({ 2100: 360_00, 2110: -400_00, 2201: -60_00, 7100: 100_00 }); expect(await at(o)).toEqual([8, 8, 0]); expect(await tasks('credit_due')).toBe(0); await sound();
  });
});
