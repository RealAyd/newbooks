import { beforeAll, describe, expect, it } from 'vitest';
import { World, codes, freshDb, invariants, world } from './world';
import { Ctx } from '@/server/context';
import { ctxFor, saveOrg } from '@/server/org';
import { sweep } from '@/server/domain/automation';
import { codeLine, importStatement, unmatch } from '@/server/domain/banking';
import { position } from '@/server/domain/budgets';
import { grniSchedule, suggestAccruals } from '@/server/domain/close';
import { pdfText } from '@/server/domain/documents';
import { periodFor } from '@/server/domain/ledger';
import { document } from '@/server/domain/papers';
import { captureInvoice, decideInvoice } from '@/server/domain/payables';
import { checkBudget, createRequisition, decideRequisition, recordReceipt } from '@/server/domain/purchasing';
import { createSale } from '@/server/domain/receivables';
import { claimLines, declared, finaliseVat, nextVatPeriod, noNeedToRegister, pastReturns, turnover, vatReturn } from '@/server/domain/tax';
import { costOf } from '@/server/domain/tax-codes';
import { run } from '@/server/reports';
import { explainAccount } from '@/server/reports/variance';

/** The person as they are after a change in Settings. */
const now = async (w: World, who: string): Promise<Ctx> => (await ctxFor(w.db, w.org.id, w.as(who).userId!, w.as(who).today))!;
const onVat = async (w: World): Promise<number> => (await w.db.q("select coalesce(sum(amount),0) as v from ledger_totals where org_id = $1 and control in ('vat_in','vat_out')", [w.org.id]))[0].v;
const details = (w: World, more: object = {}) => ({ name: 'Test Ltd', vatNumber: '', companyNumber: '', address: '', email: '', ...more });
const booked = async (w: World, id: string) => codes(w, (await w.db.q('select journal_id from ap_invoices where id = $1', [id]))[0].journal_id);
const ok = async (w: World) => expect(await invariants(w)).toEqual({ ok: true, why: [] });
async function order(w: World, lines: { description: string; qty: number; unitPrice: number; code?: string }[]): Promise<{ po: string; line: string[]; number: string }> {
  const r = await createRequisition(w.as('staff'), { title: lines[0].description, departmentId: w.dept('IT'), supplierId: w.supplier.screens, lines: lines.map((l) => ({ ...l, taxCode: 'S', accountId: w.acc(l.code ?? '7100') })) });
  const d = await decideRequisition(w.as('holder'), r.id, true);
  return { po: d.poId!, number: d.poNumber!, line: (await w.db.q('select id from po_lines where po_id = $1 order by line_no', [d.poId])).map((l) => l.id) };
}

describe('a business that is not registered for VAT', () => {
  let w: World;
  const left = () => position(w.as('manager'), w.acc('7100'), w.dept('IT'), w.as('manager').today);
  beforeAll(async () => { w = await world({ vat: null }); });

  it('counts the VAT against the budget from the first request to the last delivery', async () => {
    const [k] = await checkBudget(w.as('staff'), w.dept('IT'), [{ accountId: w.acc('7100'), qty: 10, unitPrice: 18_500, taxCode: 'S' }]);
    expect(k).toMatchObject({ asked: 222_000, available: 2_400_000, enough: true });
    const r = await createRequisition(w.as('staff'), { title: 'Ten monitors', departmentId: w.dept('IT'), supplierId: w.supplier.screens, lines: [{ description: '27 inch monitor', qty: 10, unitPrice: 18_500, taxCode: 'S', accountId: w.acc('7100') }] });
    expect(await left()).toMatchObject({ reserved: 222_000, available: 2_178_000 });
    const { poId } = await decideRequisition(w.as('holder'), r.id, true), [l] = await w.db.q('select id from po_lines where po_id = $1', [poId]);
    expect(await left()).toMatchObject({ reserved: 0, committed: 222_000, available: 2_178_000 });
    // The supplier is still told the price before VAT, which is what an order quotes.
    expect((await w.db.q("select body from messages where kind = 'purchase_order'"))[0].body).toContain('£1,850.00');
    const g = await recordReceipt(w.as('staff'), poId!, [{ poLineId: l.id, qty: 8 }]);
    expect(await codes(w, (await w.db.q("select id from journals where source = 'grn' and source_id = $1", [g.id]))[0].id)).toEqual({ 2110: -177_600, 7100: 177_600 });
    expect(await left()).toMatchObject({ committed: 44_400, actual: 177_600, available: 2_178_000 });
    expect((await grniSchedule(w.as('manager')))[0].value).toBe(177_600); await ok(w);
    const i = await captureInvoice(w.as('assistant'), { supplierId: w.supplier.screens, supplierRef: 'NL-1', invoiceDate: w.as('staff').today, poNumber: 'PO-00001', lines: [{ description: '27in monitor', qty: 10, unitPrice: 18_500, taxCode: 'S' }], vat: 37_000, gross: 222_000 });
    expect(i.status).toBe('on_hold');
    expect((await recordReceipt(w.as('staff'), poId!, [{ poLineId: l.id, qty: 2 }])).released).toEqual(['NL-1']);
    expect(await booked(w, i.id)).toEqual({ 2100: -222_000, 2110: 222_000 });
    expect(await left()).toMatchObject({ committed: 0, actual: 222_000, available: 2_178_000 });
    expect([await onVat(w), (await w.db.q('select cost_vat from ap_invoice_lines where invoice_id = $1', [i.id]))[0].cost_vat]).toEqual([0, 37_000]); await ok(w);
  });
  it('leaves nothing on the accrual when the supplier rounds the VAT their own way', async () => {
    const o = await order(w, [{ description: 'Cable', qty: 3, unitPrice: 3_333 }]);
    for (const qty of [1, 2]) await recordReceipt(w.as('staff'), o.po, [{ poLineId: o.line[0], qty }]);
    expect((await grniSchedule(w.as('manager')))[0].value).toBe(11_999);
    const i = await captureInvoice(w.as('assistant'), { supplierId: w.supplier.screens, supplierRef: 'NL-2', invoiceDate: '2026-10-14', poNumber: o.number, lines: [{ description: 'Cable', qty: 3, unitPrice: 3_333, taxCode: 'S' }], vat: 1_999, gross: 11_998 });
    expect(await booked(w, i.id)).toEqual({ 2100: -11_998, 2110: 11_999, 7100: -1 });
    expect([await onVat(w), await grniSchedule(w.as('manager'))]).toEqual([0, []]); await ok(w);
  });
  it('puts the VAT on a bill with no order into its cost, and into the limit of whoever approves it', async () => {
    const i = await captureInvoice(w.as('assistant'), { supplierId: w.supplier.small, supplierRef: 'F-1', invoiceDate: '2026-10-12', departmentId: w.dept('IT'), lines: [{ description: 'Support', qty: 1, unitPrice: 450_000, taxCode: 'S', accountId: w.acc('7110') }] });
    // £4,500 is inside the budget holder's £5,000. The £5,400 it costs is not.
    await decideInvoice(w.as('holder'), i.id, true);
    expect((await w.db.q('select status, hold_reason from ap_invoices where id = $1', [i.id]))[0]).toMatchObject({ status: 'approval', hold_reason: expect.stringMatching(/Above their limit/) });
    await decideInvoice(w.as('manager'), i.id, true);
    expect(await booked(w, i.id)).toEqual({ 2100: -540_000, 7110: 540_000 }); await ok(w);
    // A credit note takes the same VAT back out.
    const k = await captureInvoice(w.as('assistant'), { kind: 'credit_note', supplierId: w.supplier.small, supplierRef: 'F-1C', invoiceDate: '2026-10-13', creditsRef: 'F-1', lines: [{ description: 'Support', qty: 1, unitPrice: 50_000, taxCode: 'S' }] });
    expect(await booked(w, k.id)).toEqual({ 2100: 60_000, 7110: -60_000 }); expect(await onVat(w)).toBe(0); await ok(w);
  });
  it('accrues what a bill will cost, whether it is waiting or has not come', async () => {
    for (const m of ['07', '08', '09']) { const i = await captureInvoice(w.as('assistant'), { supplierId: w.supplier.clean, supplierRef: `BW-${m}`, invoiceDate: `2026-${m}-10`, departmentId: w.dept('OPS'), lines: [{ description: 'Office cleaning', qty: 1, unitPrice: 40_000, taxCode: 'S', accountId: w.acc('7040') }] }); await decideInvoice(w.as('manager'), i.id, true); }
    await captureInvoice(w.as('assistant'), { supplierId: w.supplier.small, supplierRef: 'F-2', invoiceDate: '2026-10-13', departmentId: w.dept('OPS'), lines: [{ description: 'Repair', qty: 1, unitPrice: 10_000, taxCode: 'S', accountId: w.acc('7030') }] });
    const s = await suggestAccruals(w.as('manager'), await periodFor(w.as('manager'), '2026-10-31'));
    expect(s.map((a) => [a.description, a.amount])).toEqual([['Fern Sole Trader F-2: Repair', 12_000], ['Brightway Cleaning Ltd: Office cleaning, October 2026', 48_000]]);
  });
  it('takes no VAT out of a card payment, and refuses it on money in', async () => {
    await importStatement(w.as('assistant'), w.bank, [{ date: '2026-10-12', description: 'CARD PAPER SHOP', amount: -6_000 }, { date: '2026-10-13', description: 'TILL TAKINGS', amount: 8_000_000 }]);
    const id = async (d: string) => (await w.db.q('select id from bank_transactions where description = $1', [d]))[0].id;
    await codeLine(w.as('assistant'), await id('CARD PAPER SHOP'), { accountId: w.acc('7600'), departmentId: w.dept('OPS'), taxCode: 'S' });
    expect(await codes(w, (await w.db.q("select journal_id from bank_transactions where description = 'CARD PAPER SHOP'"))[0].journal_id)).toEqual({ 1200: -6_000, 7600: 6_000 });
    await expect(codeLine(w.as('assistant'), await id('TILL TAKINGS'), { accountId: w.acc('4000'), taxCode: 'S' })).rejects.toThrow(/wasn't registered for VAT on 13 Oct 2026/);
    await codeLine(w.as('assistant'), await id('TILL TAKINGS'), { accountId: w.acc('4000') }); expect(await onVat(w)).toBe(0);
  });
  it('cannot put VAT on a sale, and says nothing about VAT on the invoice', async () => {
    const line = { description: 'Design', qty: 1, unitPrice: 500_000, accountId: w.acc('4010') }, sale = { customerId: w.customer.harbour, date: '2026-10-14' };
    await expect(createSale(w.as('assistant'), { ...sale, lines: [{ ...line, taxCode: 'S' }] })).rejects.toThrow('Test Ltd has no VAT number, so it can\'t charge VAT. Choose No VAT, or add the number in Settings.');
    const s = await createSale(w.as('assistant'), { ...sale, lines: [{ ...line, taxCode: 'O' }] }), text = await pdfText((await document(w.as('assistant'), 'ar_invoice', s.id)).data);
    expect(text).toContain('Total due'); expect(text).toContain('£5,000.00'); expect(text).not.toContain('VAT');
    expect((await w.db.q("select body from messages where kind = 'sales_invoice'"))[0].body).not.toContain('VAT');
    await expect(createSale(w.as('assistant'), { ...sale, kind: 'credit_note', creditsInvoiceId: s.id, lines: [{ ...line, unitPrice: 100_000, taxCode: 'S' }] })).rejects.toThrow(/had no VAT on it/);
  });
  it('watches how near sales are to £90,000, however they came in, and leaves out exempt ones', async () => {
    await createSale(w.as('assistant'), { customerId: w.customer.council, date: '2026-10-14', lines: [{ description: 'Training', qty: 1, unitPrice: 2_000_000, taxCode: 'E', accountId: w.acc('4010') }] });
    expect(await turnover(w.as('manager'), '2026-10-14')).toBe(8_500_000);
    const r = await run(w.as('director'), 'vat-return');
    expect(r.result.headline).toBe('Test Ltd isn\'t registered for VAT, so there is no return to make'); expect(r.result.rows.map((x) => x.cells.amount)).toEqual([8_500_000, 9_000_000, 500_000]);
    const asked = async () => w.db.q("select title, detail, assignee_role, due_on from tasks where kind = 'register_vat' and status = 'open'");
    await sweep(w.as('system')); expect(await asked()).toEqual([]);
    await createSale(w.as('assistant'), { customerId: w.customer.council, date: '2026-10-14', lines: [{ description: 'Design', qty: 1, unitPrice: 500_001, taxCode: 'O', accountId: w.acc('4010') }] });
    await sweep(w.as('system')); await sweep(w.as('system'));
    expect(await asked()).toEqual([{ title: 'Register for VAT', assignee_role: 'finance_director', due_on: '2026-11-30', detail: expect.stringContaining('Sales in the 12 months to 14 Oct 2026 come to £90,000.01') }]);
    // Sales from more than a year ago no longer count.
    expect(await turnover(w.as('manager'), '2027-10-14')).toBe(0);
  });
  it('stops asking when HMRC has agreed an exception, until the limit is passed again', async () => {
    const open = async () => (await w.db.q("select count(*) as n from tasks where kind = 'register_vat' and status = 'open'"))[0].n, daily = async (day: string) => { w.at(day); await sweep({ ...w.as('system'), org: (await now(w, 'director')).org }); };
    await expect(noNeedToRegister(w.as('assistant'), 'Letter of 1 October')).rejects.toThrow(/role/); await expect(noNeedToRegister(w.as('director'), ' ')).rejects.toThrow(/Say why/);
    await noNeedToRegister(w.as('director'), 'HMRC letter of 1 October'); expect(await open()).toBe(0);
    expect((await now(w, 'director')).org.settings.vatException).toEqual({ on: '2026-10-14', by: 'director', why: 'HMRC letter of 1 October' });
    await daily('2026-10-14'); expect(await open()).toBe(0);
    // A year on those sales have dropped out, so what was agreed about them has gone too.
    await daily('2027-10-14'); expect((await now(w, 'director')).org.settings.vatException).toBeUndefined();
    w.at('2026-10-14'); await daily('2026-10-14'); expect(await open()).toBe(1);
  });

  it('moves the VAT out of its costs when it registers, from that day and no earlier', async () => {
    const before = (await left()).actual, waiting = await order(w, [{ description: 'Keyboard', qty: 10, unitPrice: 5_000 }]), part = await order(w, [{ description: 'Mouse', qty: 10, unitPrice: 1_000 }]);
    await recordReceipt(w.as('staff'), part.po, [{ poLineId: part.line[0], qty: 4 }]);
    expect(await left()).toMatchObject({ committed: 60_000 + 7_200, actual: before + 4_800 });
    await expect(saveOrg(w.as('manager'), details(w, { vatNumber: 'GB123456789' }))).rejects.toThrow(/day your VAT registration began/);
    // Invoices from 12 October: F-1 £900 less F-1C £100, and the £370 and £19.99 on orders.
    expect(await saveOrg(w.as('manager'), details(w, { vatNumber: 'GB123456789', vatFrom: '2026-10-12' }))).toEqual({ invoices: 4, vat: 90_000 - 10_000 + 37_000 + 1_999 });
    expect(await onVat(w)).toBe(118_999);
    expect(await left()).toMatchObject({ committed: 50_000 + 7_200, actual: before + 4_800 - 37_000 - 1_999 });
    const c = await now(w, 'manager'); expect(await nextVatPeriod(c)).toEqual({ start: '2026-10-12', end: '2026-12-31' });
    const v = await vatReturn(c, '2026-10-12', '2026-12-31');
    expect(v).toMatchObject({ box1: 0, box4: 118_999, difference: 0 }); expect(v.docs.filter((d) => d.type === 'purchase' && !d.direct).map((d) => d.number).sort()).toEqual(['F-1', 'F-1C', 'NL-1', 'NL-2']);
    // The card payment of 12 October counts too. Its VAT was put in the cost, so someone has to code it again to get it back.
    expect(v.docs.filter((d) => d.direct).map((d) => [d.party, d.net, d.vat])).toEqual([['CARD PAPER SHOP', 5_000, 0]]); expect(v.warnings.join(' ')).toContain('1 payment dated from 12 Oct 2026 was coded from the bank before your VAT number was here, so any VAT in it is still part of the cost.');
    expect((await w.db.q("select count(*) as n from tasks where kind = 'register_vat' and status = 'open'"))[0].n).toBe(0); await ok(w);
    // Saving the same details again changes nothing.
    expect(await saveOrg(c, details(w, { vatNumber: 'GB123456789', vatFrom: '2026-10-12' }))).toEqual({ invoices: 0, vat: 0 }); expect(await saveOrg(c, details(w, { vatNumber: 'GB123456789' }))).toEqual({ invoices: 0, vat: 0 });
    expect((await now(w, 'manager')).org.settings.vatFrom).toBe('2026-10-12');
    // What was accrued with VAT is cleared in full, and the VAT comes back out of the cost.
    const a = await now(w, 'assistant'), i = await captureInvoice(a, { supplierId: w.supplier.screens, supplierRef: 'NL-3', invoiceDate: '2026-10-14', poNumber: part.number, lines: [{ description: 'Mouse', qty: 4, unitPrice: 1_000, taxCode: 'S' }] });
    expect(await booked(w, i.id)).toEqual({ 2100: -4_800, 2110: 4_800, 2201: 800, 7100: -800 });
    const [card] = await w.db.q("select id from bank_transactions where description = 'CARD PAPER SHOP'"); await unmatch(a, card.id, 'It has VAT in it'); await codeLine(a, card.id, { accountId: w.acc('7600'), departmentId: w.dept('OPS'), taxCode: 'S' });
    const again = await vatReturn(c, '2026-10-12', '2026-12-31'); expect([again.box4, again.difference]).toEqual([118_999 + 800 + 1_000, 0]); expect(again.warnings.join(' ')).not.toContain('coded from the bank');
    await recordReceipt(await now(w, 'staff'), waiting.po, [{ poLineId: waiting.line[0], qty: 10 }]);
    expect((await grniSchedule(c))[0].value).toBe(50_000); await ok(w);
  });
  it('then charges VAT, and says which sales went out without it', async () => {
    const a = await now(w, 'assistant'), line = { description: 'Design', qty: 1, unitPrice: 100_000, taxCode: 'S', accountId: w.acc('4010') };
    await expect(createSale(a, { customerId: w.customer.harbour, date: '2026-10-11', lines: [line] })).rejects.toThrow(/wasn't registered for VAT on 11 Oct 2026/);
    const s = await createSale(a, { customerId: w.customer.harbour, date: '2026-10-14', lines: [line] }), text = await pdfText((await document(a, 'ar_invoice', s.id)).data);
    expect(text).toContain('VAT invoice'); expect(text).toContain('VAT number GB123456789');
    w.at('2027-01-05'); const c = await now(w, 'manager'), bare = (await w.db.q("select id from ar_invoices where vat = 0 and gross = 500000"))[0].id, v = await vatReturn(c, '2026-10-12', '2026-12-31');
    expect(v).toMatchObject({ box1: 20_000, difference: 0 }); expect(v.warnings.join(' ')).toMatch(/£20,000.00 of these sales are exempt from VAT/);
    // The sale at £5,000 and the one at £5,000.01 were sent before the number was entered.
    expect(v.warnings.join(' ')).toMatch(/2 sales invoices dated from 12 Oct 2026 had no VAT, .* so credit each one and send it again/);
    await createSale(c, { kind: 'credit_note', creditsInvoiceId: bare, customerId: w.customer.harbour, date: '2026-12-01', lines: [{ ...line, unitPrice: 500_000, taxCode: 'O' }] });
    expect((await vatReturn(c, '2026-10-12', '2026-12-31')).warnings.join(' ')).toMatch(/1 sales invoice dated from 12 Oct 2026 had no VAT, .* so credit it and send it again/);
    await finaliseVat(c, '2026-10-12', '2026-12-31'); expect(await nextVatPeriod(c)).toEqual({ start: '2027-01-01', end: '2027-03-31' }); await ok(w);
  });
});

describe('an academy that is not registered for VAT', () => {
  let w: World;
  beforeAll(async () => { w = await world({ sector: 'academy', vat: null, name: 'Test Trust' }); });
  const bill = async (ref: string, date: string, supplier: string, net: number) => { const i = await captureInvoice(w.as('assistant'), { supplierId: w.supplier[supplier], supplierRef: ref, invoiceDate: date, departmentId: w.dept('OPS'), lines: [{ description: `Work ${ref}`, qty: 1, unitPrice: net, taxCode: 'S', accountId: w.acc('7030') }] }); await decideInvoice(w.as('manager'), i.id, true); return i.id; };

  it('keeps the VAT on purchases out of its costs, and claims it on form VAT126', async () => {
    expect(await booked(w, await bill('A-1', '2026-08-03', 'clean', 50_000))).toEqual({ 2100: -60_000, 2201: 10_000, 7030: 50_000 }); await bill('A-2', '2026-09-10', 'small', 20_000);
    const c = w.as('manager'), v = await vatReturn(c, '2026-07-01', '2026-09-30');
    expect(v).toMatchObject({ box1: 0, box4: 14_000, box5: -14_000, difference: 0 });
    expect((await claimLines(c, v.docs)).map((l) => [l.date, l.party, l.vatNumber, l.number, l.what, l.vat])).toEqual([['2026-08-03', 'Brightway Cleaning Ltd', 'GB111222333', 'A-1', 'Work A-1', 10_000], ['2026-09-10', 'Fern Sole Trader', null, 'A-2', 'Work A-2', 4_000]]);
    expect((await run(c, 'vat-return')).result.headline).toMatch(/^£140\.00 to claim back for /);
    await expect(createSale(w.as('assistant'), { customerId: w.customer.council, date: '2026-10-01', lines: [{ description: 'Hall hire', qty: 1, unitPrice: 10_000, taxCode: 'S', accountId: w.acc('4130') }] })).rejects.toThrow(/has no VAT number/);
  });
  it('claims whole months, takes in everything that has ended, and says when a claim is too small', async () => {
    const c = w.as('manager'); w.at('2026-10-14');
    expect(await nextVatPeriod(w.as('manager'))).toEqual({ start: '2026-08-01', end: '2026-09-30' });
    for (const [from, to] of [['2026-08-01', '2026-09-29'], ['2026-09-02', '2026-09-30']]) await expect(finaliseVat(c, from, to)).rejects.toThrow(/at least one whole month, and end on the last day of a month/);
    await expect(finaliseVat(c, '2026-07-01', '2026-07-31')).rejects.toThrow('There is no VAT to claim in these dates.');
    const warn = async (from: string, to: string) => (await vatReturn(c, from, to)).warnings.join(' ');
    expect(await warn('2026-08-01', '2026-09-30')).toBe('Fern Sole Trader charged VAT, but has no VAT number here. A VAT invoice has to show one, so check theirs and add it to the supplier.');
    await captureInvoice(w.as('assistant'), { kind: 'credit_note', supplierId: w.supplier.clean, supplierRef: 'A-1C', invoiceDate: '2026-09-11', creditsRef: 'A-1', lines: [{ description: 'Work A-1', qty: 1, unitPrice: 25_000, taxCode: 'S' }] });
    expect(await warn('2026-08-01', '2026-09-30')).toMatch(/This is under £100\. HMRC takes a claim that small only if it covers at least 12 months, so wait until there is more\./); expect(await warn('2025-10-01', '2026-09-30')).not.toMatch(/£100/);
    await bill('A-1R', '2026-09-12', 'clean', 25_000);
  });
  it('registers once what came before has been claimed, and keeps the two apart', async () => {
    const details = { name: 'Test Trust', vatNumber: 'GB555666777', companyNumber: '', address: '', email: '', vatFrom: '2026-10-01' };
    await expect(saveOrg(w.as('manager'), details)).rejects.toThrow(/^4 invoices or payments dated before 1 Oct 2026 have VAT that hasn't been declared or claimed\. Finalise everything up to 30 Sept 2026 first, or enter an earlier day\.$/);
    await finaliseVat(w.as('manager'), '2026-07-01', '2026-09-30'); await expect(finaliseVat(w.as('manager'), '2026-09-01', '2026-10-31')).rejects.toThrow(/once its period has ended/); await saveOrg(w.as('manager'), details);
    const c = await now(w, 'manager'), [p] = await pastReturns(c); expect(p.boxes.claim).toBe(true);
    // The finished claim still lists its invoices, and so does the report for the same dates.
    expect((await declared(c, p)).map((d) => d.number)).toEqual(['A-1', 'A-2', 'A-1C', 'A-1R']);
    const r = await run(c, 'vat-transactions', { from: '2026-07-01', to: '2026-09-30' }); expect(r.result.cols.map((x) => x.label)).toContain('Their VAT number'); expect(r.result.total).toMatchObject({ vat: 14_000 }); expect(r.result.headline).toBe('4 purchases make up the claim');
    expect(await nextVatPeriod(c)).toEqual({ start: '2026-10-01', end: '2026-12-31' });
    await bill('A-3', '2026-10-05', 'clean', 5_000); expect(await vatReturn(c, '2026-10-01', '2026-12-31')).toMatchObject({ box4: 1_000, difference: 0 });
    expect((await run(c, 'vat-transactions', { from: '2026-10-01', to: '2026-12-31' })).result.cols.map((x) => x.label)).not.toContain('Their VAT number'); await ok(w);
  });
});

it('explains a price rise by what it really cost, with the VAT', async () => {
  const w = await world({ vat: null, today: '2026-06-01' });
  for (const [day, price] of [['2026-06-10', 10_000], ['2026-07-10', 10_000], ['2026-08-10', 10_000], ['2026-09-10', 12_000]] as const) {
    w.at(day); const o = await order(w, [{ description: 'Toner cartridge', qty: 10, unitPrice: price }]);
    await recordReceipt(w.as('staff'), o.po, [{ poLineId: o.line[0], qty: 10 }]); await captureInvoice(w.as('assistant'), { supplierId: w.supplier.screens, supplierRef: `T-${day}`, invoiceDate: day, poNumber: o.number, lines: [{ description: 'Toner cartridge', qty: 10, unitPrice: price, taxCode: 'S' }] });
  }
  w.at('2026-10-14'); const e = await explainAccount(w.as('accountant'), w.acc('7100'), '2026-09-01', '2026-09-30');
  expect([e.actual, e.budget]).toEqual([144_000, 200_000]); expect(e.reasons.reduce((a, r) => a + r.amount, 0)).toBe(e.variance);
  expect(e.reasons.find((r) => /Toner cartridge from .* cost £144\.00 each with VAT, up from an average of £120\.00/.test(r.text))?.amount).toBe(24_000); expect(e.reasons.some((r) => /Other changes/.test(r.text))).toBe(false);
});

it('works out a cost the same way in the database and in the application', async () => {
  const d = await freshDb(), cases: [number, number, number][] = [[3, 3_333, 2_000], [1, 3, 2_000], [0.5, 1, 2_000], [0.333, 99_999, 500], [1, 5, 1_000], [-2, 1_333, 2_000], [12.125, 777, 2_000], [1, 1, 5_000], [7, 0, 2_000]];
  for (let i = 0; i < 300; i++) cases.push([Math.round(((i * 7919) % 5000) + 1) / 1000, (i * 104_729) % 90_001, [0, 500, 2_000][i % 3]]);
  const rows = await d.q<{ i: number; v: number }>('select i, nb_cost(q, p, r) as v from unnest($1::numeric[], $2::bigint[], $3::int[]) with ordinality as t(q, p, r, i) order by i', [cases.map((c) => c[0]), cases.map((c) => c[1]), cases.map((c) => c[2])]);
  expect(rows.map((r) => r.v)).toEqual(cases.map((c) => costOf(...c)));
});
