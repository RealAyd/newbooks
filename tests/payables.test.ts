import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { World, codes, invariants, world } from './world';
import { closeOrder, createRequisition, decideRequisition, recordReceipt } from '@/server/domain/purchasing';
import { InvoiceIn, acceptDifference, approveRun, captureInvoice, decideInvoice, eligibility, explain, proposeRun, releaseRun, saveSupplier, setDispute, toggleRunItem, verifyBank } from '@/server/domain/payables';
import { saveContract } from '@/server/domain/contracts';
import { trail } from '@/server/domain/trail';
import { dayOf, showDate } from '@/lib/dates';

describe('payables', () => {
  let w: World, n = 0;
  beforeAll(async () => { w = await world(); });
  afterAll(() => w.db.close());
  const ok = async () => expect(await invariants(w)).toEqual({ ok: true, why: [] });
  const order = async (lines: [string, number, number][], o: { supplier?: string; receive?: number[] } = {}) => {
    const r = await createRequisition(w.as('staff'), { title: lines[0][0], departmentId: w.dept('IT'), supplierId: o.supplier ?? w.supplier.screens, lines: lines.map(([description, qty, unitPrice]) => ({ description, qty, unitPrice, taxCode: 'S', accountId: w.acc('7100') })) });
    const d = await decideRequisition(w.as('holder'), r.id, true);
    const ls = await w.db.q('select id from po_lines where po_id = $1 order by line_no', [d.poId]);
    if (o.receive) await recordReceipt(w.as('staff'), d.poId!, o.receive.map((qty, i) => ({ poLineId: ls[i].id, qty })));
    return { po: d.poId!, number: d.poNumber!, lines: ls.map((l) => l.id as string) };
  };
  const bill = (o: Partial<InvoiceIn> & { lines: InvoiceIn['lines'] }) => captureInvoice(w.as('assistant'), { supplierId: w.supplier.screens, supplierRef: `R-${++n}`, invoiceDate: '2026-10-12', ...o });
  const L = (description: string, qty: number, unitPrice: number, taxCode = 'S') => ({ description, qty, unitPrice, taxCode });
  const get = async (id: string) => (await w.db.q('select * from ap_invoices where id = $1', [id]))[0];

  it('posts a full match straight away', async () => {
    const o = await order([['Docking station', 4, 9_999]], { receive: [4] });
    const i = await bill({ poNumber: o.number, lines: [L('Docking station', 4, 9_999)] });
    expect(i.status).toBe('posted'); await ok();
  });
  it('clears the accrual to the penny when thirds are delivered and billed separately', async () => {
    const o = await order([['Cable drum', 1, 10_000]]);
    for (const q of [0.333, 0.333, 0.334]) { await recordReceipt(w.as('staff'), o.po, [{ poLineId: o.lines[0], qty: q }]); await ok(); }
    for (const q of [0.5, 0.25, 0.25]) { expect((await bill({ poNumber: o.number, lines: [L('Cable drum', q, 10_000)] })).status).toBe('posted'); await ok(); }
  });
  it('holds a price rise, blocks the person who entered it, and posts the difference to cost once accepted', async () => {
    const o = await order([['Headset', 10, 4_000]], { receive: [10] });
    const i = await bill({ poNumber: o.number, lines: [L('Headset', 10, 4_600)] });
    expect(i.status).toBe('on_hold');
    expect((await get(i.id)).hold_reason).toBe('Headset was ordered at £40.00 and invoiced at £46.00, £60.00 more in total.');
    await expect(acceptDifference(w.as('assistant'), i.id, 'agreed')).rejects.toThrow(/role/);
    await acceptDifference(w.as('manager'), i.id, 'Supplier gave notice in September');
    expect(await codes(w, (await get(i.id)).journal_id)).toEqual({ 2100: -55_200, 2110: 40_000, 2201: 9_200, 7100: 6_000 });
    await ok();
  });
  it('accepts a difference inside the tolerance', async () => {
    const o = await order([['Mouse', 10, 2_000]], { receive: [10] });
    expect((await bill({ poNumber: o.number, lines: [L('Mouse', 10, 2_010)] })).status).toBe('posted'); await ok();
  });
  it('pays for what arrived when a credit note covers the rest', async () => {
    const o = await order([['Webcam', 10, 5_000]], { receive: [8] });
    const i = await bill({ supplierRef: 'WC-1', poNumber: o.number, lines: [L('Webcam', 10, 5_000)] });
    expect(i.status).toBe('on_hold');
    const c = await bill({ kind: 'credit_note', supplierRef: 'WC-1C', creditsRef: 'WC-1', lines: [L('Webcam', 2, 5_000)] });
    expect(c.status).toBe('posted'); expect((await get(i.id)).status).toBe('posted');
    await ok();
  });
  it('credits cost when the original invoice was already posted', async () => {
    const o = await order([['Printer', 2, 15_000]], { receive: [2] });
    await bill({ supplierRef: 'PR-1', poNumber: o.number, lines: [L('Printer', 2, 15_000)] });
    const c = await bill({ kind: 'credit_note', supplierRef: 'PR-1C', creditsRef: 'PR-1', lines: [L('Printer', 1, 15_000)] });
    expect(await codes(w, (await get(c.id)).journal_id)).toEqual({ 2100: 18_000, 2201: -3_000, 7100: -15_000 });
    await ok();
  });
  it('spots a duplicate however the number is punctuated', async () => {
    await expect(bill({ supplierRef: 'wc 1', lines: [L('Webcam', 10, 5_000)] })).rejects.toThrow(/already recorded/);
  });
  it('finds the order when the supplier forgets to quote it', async () => {
    const o = await order([['Laser pointer', 6, 1_250]], { receive: [6] });
    const i = await bill({ lines: [L('Laser pointers', 6, 1_250)] });
    expect(i.status).toBe('posted'); expect((await get(i.id)).po_id).toBe(o.po);
  });
  it('flags an item nobody ordered', async () => {
    const o = await order([['Keyboard', 3, 3_000]], { receive: [3] });
    const i = await bill({ poNumber: o.number, lines: [L('Keyboard', 3, 3_000), L('Express handling', 1, 2_500)] });
    expect((await get(i.id)).hold_reason).toContain(`"Express handling" is not on ${o.number}`);
    const [x] = await w.db.q("select id from ap_invoice_lines where invoice_id = $1 and match_status = 'no_line'", [i.id]);
    await acceptDifference(w.as('manager'), i.id, 'Next-day delivery was agreed by phone', { [x.id]: w.acc('7600') });
    expect(await codes(w, (await get(i.id)).journal_id)).toEqual({ 2100: -13_800, 2110: 9_000, 2201: 2_300, 7600: 2_500 }); await ok();
  });
  it('never accepts a missing delivery', async () => {
    const o = await order([['Projector', 2, 30_000]], { receive: [1] });
    const i = await bill({ supplierRef: 'PJ-1', poNumber: o.number, lines: [L('Projector', 2, 30_000)] });
    await expect(acceptDifference(w.as('manager'), i.id, 'ok')).rejects.toThrow(/needs a delivery or a credit note/);
  });
  it('will not add up a wrong invoice', async () => {
    await expect(bill({ lines: [{ ...L('Thing', 3, 1_000), net: 3_500 }] })).rejects.toThrow(/is £30.00, but the line says £35.00/);
    await expect(bill({ lines: [L('Desk lamp', 1, 10_000)], gross: 12_500 })).rejects.toThrow(/add up to £120.00/);
    await expect(bill({ lines: [L('Desk lamp', 1, 10_000)], vat: 1_500 })).rejects.toThrow(/VAT on the lines/);
  });
  it('sends an invoice without an order to the budget holder, then to finance if it is above their limit', async () => {
    const i = await bill({ departmentId: w.dept('IT'), lines: [{ ...L('Server room survey', 1, 600_000), accountId: w.acc('7300') }] });
    expect(i.status).toBe('approval');
    await expect(decideInvoice(w.as('staff'), i.id, true)).rejects.toThrow(/someone else/);
    await decideInvoice(w.as('holder'), i.id, true);
    expect((await get(i.id)).status).toBe('approval');
    await decideInvoice(w.as('manager'), i.id, true);
    expect((await get(i.id)).status).toBe('posted'); await ok();
  });
  it('will not let the person who entered an invoice approve it', async () => {
    const i = await captureInvoice(w.as('manager'), { supplierId: w.supplier.screens, supplierRef: 'SELF-1', invoiceDate: '2026-10-12', lines: [{ ...L('Advice', 1, 10_000), accountId: w.acc('7300') }] });
    await expect(decideInvoice(w.as('manager'), i.id, true)).rejects.toThrow(/You entered this invoice/);
  });
  it('posts an agreed contract charge without asking anyone, but not one above the agreed amount', async () => {
    await saveContract(w.as('accountant'), { title: 'Office cleaning', supplierId: w.supplier.clean, departmentId: w.dept('OPS'), start: '2026-04-01', end: '2027-03-31', noticeDays: 90, autoRenews: true, annualValue: 960_000 });
    const line = (p: number) => [{ ...L('Cleaning, October', 1, p), accountId: w.acc('7040'), departmentId: w.dept('OPS') }];
    expect((await bill({ supplierId: w.supplier.clean, lines: line(80_000) })).status).toBe('posted');
    expect((await bill({ supplierId: w.supplier.clean, lines: line(95_000) })).status).toBe('approval'); await ok();
  });
  it('keeps blocked VAT on client entertaining in the cost', async () => {
    const i = await captureInvoice(w.as('assistant'), { supplierId: w.supplier.small, supplierRef: 'DIN-1', invoiceDate: '2026-10-10', lines: [{ ...L('Client dinner', 1, 20_000), accountId: w.acc('7210') }] });
    await decideInvoice(w.as('manager'), i.id, true);
    expect(await codes(w, (await get(i.id)).journal_id)).toEqual({ 2100: -24_000, 7210: 24_000 }); await ok();
  });
  it('stops payment while an invoice is disputed or the bank details are unverified', async () => {
    const o = await order([['Lens kit', 5, 10_000]], { receive: [5] });
    const i = await bill({ poNumber: o.number, invoiceDate: '2026-09-10', lines: [L('Lens kit', 5, 10_000)] });
    const why = async () => (await eligibility(w.as('assistant'), '2026-10-14')).find((e) => e.id === i.id)!.reason;
    expect(await why()).toBeNull();
    const slip = async () => { const s = (await trail(w.as('auditor'), 'ap_invoice', i.id)).slips.find((x) => x.stage === 'payment')!; return [s.state, ...s.lines]; }; expect(await slip()).toEqual(['waiting', 'Ready for the next payment run']);
    await setDispute(w.as('assistant'), i.id, true, 'Scratched'); expect(await why()).toBe('In dispute: Scratched'); expect(await slip()).toEqual(['held', 'Waiting until the dispute is settled']);
    expect((await explain(w.as('assistant'), i.id)).external).not.toContain('Scratched');
    await setDispute(w.as('assistant'), i.id, false); expect(await why()).toBeNull();
    await saveSupplier(w.as('assistant'), { name: 'Northlight Displays Ltd', email: 'accounts@screens.example', vatNumber: 'GB987654321', termsDays: 30, sortCode: '30-00-00', accountNumber: '99999999' }, w.supplier.screens);
    expect(await why()).toBe('The supplier\'s bank details have not been verified.'); expect(await slip()).toEqual(['held', 'Waiting for the supplier\'s bank details to be checked']);
    await expect(verifyBank(w.as('assistant'), w.supplier.screens, 'I called them')).rejects.toThrow(/role/);
    await verifyBank(w.as('manager'), w.supplier.screens, 'Called 0113 496 0000, spoke to accounts');
  });
  it('refuses a run above the approver\'s limit, and lets an item be taken out', async () => {
    w.at('2026-12-01');
    const r = await proposeRun(w.as('assistant'), '2026-12-01', w.bank);
    const items = await w.db.q('select x.id, i.supplier_ref, i.id as invoice from payment_run_items x join ap_invoices i on i.id = x.invoice_id where run_id = $1', [r.id]);
    expect((await trail(w.as('auditor'), 'ap_invoice', items.find((x) => x.supplier_ref === 'DIN-1')!.invoice)).slips.find((s) => s.stage === 'payment')).toMatchObject({ state: 'waiting', lines: ['In payment run RUN-00001, to pay on 1 Dec 2026'] });
    await toggleRunItem(w.as('assistant'), r.id, items.find((x) => x.supplier_ref === 'DIN-1')?.id ?? items[0].id, false);
    await expect(approveRun({ ...w.as('manager'), approvalLimit: 100 }, r.id)).rejects.toThrow(/above your £1.00 limit/);
    // Only the item taken out is free for another run.
    expect(await proposeRun(w.as('accountant'), '2026-12-02', w.bank)).toMatchObject({ count: 1, total: 24_000 });
    await expect(proposeRun(w.as('accountant'), '2026-12-02', w.bank)).rejects.toThrow(/Nothing can be paid/);
    await approveRun(w.as('manager'), r.id); await releaseRun(w.as('assistant'), r.id); await ok();
  });
  it('follows a price rise from the invoice back to the request', async () => {
    const t = await trail(w.as('auditor'), 'ap_invoice', (await w.db.q("select id from ap_invoices where supplier_ref = 'WC-1'"))[0].id);
    expect(t.slips.map((s) => s.stage)).toEqual(['requisition', 'order', 'receipt', 'receipt', 'invoice', 'credit', 'payment', 'bank']);
    expect(t.evidence.filter((e) => !e.ok).map((e) => e.what)).toEqual(['Invoice WC-1 on file', 'Credit note WC-1C on file', expect.stringMatching(/bank statement/)]);
  });
  it('shows what is still owed on an order when only part of it has been paid', async () => {
    const o = await order([['Desk lamp', 4, 5_000]], { receive: [4] }), half = [L('Desk lamp', 2, 5_000)];
    await bill({ supplierRef: 'DL-1', poNumber: o.number, invoiceDate: '2026-10-20', lines: half }); await bill({ supplierRef: 'DL-2', poNumber: o.number, invoiceDate: '2026-11-30', lines: half });
    const owed = async () => (await trail(w.as('auditor'), 'po', o.po)).slips.filter((s) => s.stage === 'payment').map((s) => [s.title, s.state, s.amount, s.date]);
    expect(await owed()).toEqual([['Payment', 'waiting', 24_000, '2026-11-19']]);
    const r = await proposeRun(w.as('assistant'), '2026-12-01', w.bank); await approveRun(w.as('manager'), r.id); await releaseRun(w.as('assistant'), r.id);
    expect(await owed()).toEqual([['Payment', 'done', 12_000, '2026-12-01'], ['Still to pay', 'waiting', 12_000, '2026-12-30']]); await ok();
  });
  it('says what let each bill in, and never claims a match or an approval that did not happen', async () => {
    const on = showDate(dayOf(new Date().toISOString())), one = async (where: string) => (await w.db.q(`select i.id from ap_invoices i join ap_invoice_lines l on l.invoice_id = i.id where ${where} order by i.number limit 1`))[0].id as string;
    const says = async (id: string) => { const t = await trail(w.as('auditor'), 'ap_invoice', id), s = t.slips.find((x) => x.entity?.id === id)!, e = t.evidence.find((x) => x.what.startsWith(`${s.number} `))!; return [s.lines[0], e.what.slice(s.number!.length + 1), e.ok, e.detail]; };
    expect(await says(await one("i.supplier_ref = 'R-1'"))).toEqual(['Matched to the order and delivery', 'matched and posted', true, 'Every line agreed']);
    expect(await says(await one("i.override_reason = 'Supplier gave notice in September'"))).toEqual(['Matched to the order, with a difference accepted', 'matched and posted', true, 'manager accepted the difference: Supplier gave notice in September']);
    expect(await says(await one("l.match_note like 'Agreed%'"))).toEqual(['Agreed monthly charge under CON-00001', 'matched and posted', true, 'Agreed monthly charge under CON-00001']);
    expect(await says(await one("i.supplier_ref = 'DIN-1'"))).toEqual(['Approved by manager, without an order', 'approved by someone other than whoever entered it', true, `manager, ${on}`]);
    expect(await says(await one("l.description = 'Server room survey'"))).toEqual(['Approved by holder and manager, without an order', 'approved by someone other than whoever entered it', true, `holder, ${on}; manager, ${on}`]);
    const waits = 'Waiting for the finance manager to approve. There is no purchase order.'; expect(await says(await one("l.description = 'Cleaning, October' and i.status = 'approval'"))).toEqual([waits, 'approved and posted', false, waits]);
    const k = await bill({ kind: 'credit_note', creditsRef: 'DIN-1', supplierId: w.supplier.small, lines: [{ ...L('One guest fewer', 1, 2_000), accountId: w.acc('7210') }] }); expect(k.status).toBe('posted'); expect(await says(k.id)).toEqual(['Takes off what is owed', 'posted', true, 'It reduces what is owed, so nobody has to approve it']); await ok();
  });
  it('routes requests over budget or over a limit through more people', async () => {
    const steps = async (qty: number, price: number, who = 'staff') => { const r = await createRequisition(w.as(who), { title: 'Laptops', departmentId: w.dept('IT'), supplierId: w.supplier.screens, lines: [{ description: 'Dock', qty, unitPrice: price, taxCode: 'S', accountId: w.acc('7100') }] }); const s = (await w.db.q('select reason, approver_role from approvals where entity_id = $1 order by step', [r.id])); await w.db.q("update requisitions set status = 'cancelled' where id = $1", [r.id]); return s.map((x) => x.reason); };
    expect(await steps(1, 10_000)).toEqual(['IT budget holder']);
    expect(await steps(60, 10_000)).toEqual(['IT budget holder', 'Above the budget holder\'s £5,000 limit']);
    expect(await steps(300, 10_000)).toEqual(['IT budget holder', 'More than the budget available', 'Above £25,000']);
    expect(await steps(1, 10_000, 'holder')).toEqual(['Requested by the budget holder, so finance approves']);
  });
  it('releases the budget when the rest of an order is not coming', async () => {
    const o = await order([['Tripod', 4, 2_500]], { receive: [1] });
    await closeOrder(w.as('assistant'), o.po, 'Discontinued');
    expect((await w.db.q("select count(*) as n from tasks where entity_id = $1 and status = 'open'", [o.po]))[0].n).toBe(0); await ok();
    expect((await bill({ poNumber: o.number, lines: [L('Tripod', 1, 2_500)] })).status).toBe('posted'); await ok();
  });
});
