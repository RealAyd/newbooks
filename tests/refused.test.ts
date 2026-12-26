import { describe, expect, it } from 'vitest';
import { type World, invariants, world } from './world';
import { acceptDifference, captureInvoice, recodeInvoice } from '@/server/domain/payables';
import { createRequisition, decideRequisition, recordReceipt } from '@/server/domain/purchasing';
import { allocate, createSale, issueSale, recordReceipt as takeMoney } from '@/server/domain/receivables';

// The pages never offer any of these. A form can still be sent with anything in it, so the server has to refuse them as well.
const ok = async (w: World) => expect(await invariants(w)).toEqual({ ok: true, why: [] });
const KEPT = ['1100', '1200', '2100', '2110', '2200', '2201'];
const kept = /is kept up to date by NewBooks\. Choose /;
const work = (w: World, account = '4000') => [{ description: 'Work', qty: 1, unitPrice: 100_000, taxCode: 'S', accountId: w.acc(account) }];

describe('a credit note', () => {
  it('can only be for an invoice that has been sent', async () => {
    const w = await world(), a = w.as('assistant'), of = { customerId: w.customer.harbour, date: '2026-10-10' };
    const draft = await createSale(a, { ...of, lines: work(w) }, false), credit = { ...of, kind: 'credit_note' as const, creditsInvoiceId: draft.id, lines: work(w) };
    for (const now of [true, false]) await expect(createSale(a, credit, now)).rejects.toThrow(`${draft.number} hasn't been issued, so there is nothing to credit. Discard it instead.`);
    expect((await w.db.q('select count(*) as n from ar_invoices where org_id = $1', [w.org.id]))[0].n).toBe(1); await ok(w);
    await issueSale(a, draft.id); await createSale(a, credit); await ok(w);
  });
});

describe('money from a customer', () => {
  it('can only pay an invoice of theirs that has been sent', async () => {
    const w = await world(), a = w.as('assistant'), of = { customerId: w.customer.harbour, date: '2026-10-10' };
    const theirs = await createSale(a, { ...of, lines: work(w) }), draft = await createSale(a, { ...of, lines: work(w) }, false), other = await createSale(a, { ...of, customerId: w.customer.council, lines: work(w) });
    const credit = await createSale(a, { ...of, kind: 'credit_note', creditsInvoiceId: theirs.id, lines: [{ ...work(w)[0], unitPrice: 10_000 }] });
    const pay = (invoiceId: string, amount = 50_000) => takeMoney(a, { ...of, amount: 60_000, bankAccountId: w.bank, allocate: [{ invoiceId, amount }] });
    await expect(pay(other.id)).rejects.toThrow(`${other.number} belongs to a different customer.`);
    await expect(pay(draft.id)).rejects.toThrow(`${draft.number} hasn't been issued, so nothing can be paid against it.`);
    await expect(pay(credit.id)).rejects.toThrow(`${credit.number} is a credit note, so it can't be paid.`);
    expect((await w.db.q('select count(*) as n from receipts where org_id = $1', [w.org.id]))[0].n).toBe(0);
    const r = await pay(theirs.id), put = (invoiceId: string) => allocate(a, r.id, [{ invoiceId, amount: 5_000 }]);
    await expect(put(other.id)).rejects.toThrow(/different customer/); await expect(put(draft.id)).rejects.toThrow(/hasn't been issued/); await expect(put(credit.id)).rejects.toThrow(/is a credit note/);
    await put(theirs.id); await ok(w);
  });
});

describe('an account NewBooks keeps up to date', () => {
  const order = async (w: World) => {
    const r = await createRequisition(w.as('staff'), { title: 'Docks', departmentId: w.dept('IT'), supplierId: w.supplier.screens, lines: [{ description: 'Docking station', qty: 2, unitPrice: 10_000, taxCode: 'S', accountId: w.acc('7100') }] });
    const d = await decideRequisition(w.as('holder'), r.id, true), [l] = await w.db.q('select id from po_lines where po_id = $1', [d.poId]);
    await recordReceipt(w.as('staff'), d.poId!, [{ poLineId: l.id, qty: 2 }]);
    return d.poNumber!;
  };
  it('can\'t be where something that wasn\'t ordered is charged', async () => {
    const w = await world(), bill = await captureInvoice(w.as('assistant'), { supplierId: w.supplier.screens, supplierRef: 'D-1', invoiceDate: '2026-10-12', poNumber: await order(w), lines: [{ description: 'Docking station', qty: 2, unitPrice: 10_000, taxCode: 'S' }, { description: 'Next-day delivery', qty: 1, unitPrice: 1_500, taxCode: 'S' }] });
    expect(bill.status).toBe('on_hold');
    const [extra] = await w.db.q("select id from ap_invoice_lines where invoice_id = $1 and match_status = 'no_line'", [bill.id]);
    for (const code of KEPT) await expect(acceptDifference(w.as('manager'), bill.id, 'Agreed by phone', { [extra.id]: w.acc(code) })).rejects.toThrow(kept);
    await acceptDifference(w.as('manager'), bill.id, 'Agreed by phone', { [extra.id]: w.acc('7600') }); await ok(w);
  });
  it('can\'t be chosen for a bill, a request or a sale', async () => {
    const w = await world(), a = w.as('assistant');
    const bill = (ref: string, account: string) => captureInvoice(a, { supplierId: w.supplier.clean, supplierRef: ref, invoiceDate: '2026-10-12', departmentId: w.dept('IT'), lines: [{ description: 'Deep clean', qty: 1, unitPrice: 5_000, taxCode: 'S', accountId: w.acc(account) }] });
    const good = await bill('C-1', '7100'), [line] = await w.db.q('select id from ap_invoice_lines where invoice_id = $1', [good.id]);
    for (const code of KEPT) {
      await expect(bill(`C-${code}`, code)).rejects.toThrow(kept);
      await expect(recodeInvoice(a, good.id, [{ id: line.id, accountId: w.acc(code), departmentId: w.dept('IT') }])).rejects.toThrow(kept);
      await expect(createRequisition(w.as('staff'), { title: 'Docks', departmentId: w.dept('IT'), supplierId: w.supplier.screens, lines: [{ description: 'Dock', qty: 1, unitPrice: 10_000, taxCode: 'S', accountId: w.acc(code) }] })).rejects.toThrow(kept);
      await expect(createSale(a, { customerId: w.customer.harbour, date: '2026-10-10', lines: work(w, code) })).rejects.toThrow(kept);
    }
    await ok(w);
  });
});
