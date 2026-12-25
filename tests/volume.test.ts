import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { captureInvoice, decideInvoice, undoPayment } from '@/server/domain/payables';
import { createSale, openPurchases, openSales, recordReceipt, undoReceipt } from '@/server/domain/receivables';
import { post } from '@/server/domain/ledger';
import { World, invariants, openItemsOff, world } from './world';

// NewBooks stays quick with years of records by keeping daily totals and by looking only at items that could be open.
// Every scenario in these tests, and all of the demonstration data, compares both with the long way round (world.ts).
describe('the daily totals', () => {
  let w: World; beforeAll(async () => { w = await world(); }); afterAll(() => w.db.close());
  it('cannot be changed by anything except posting a journal', async () => {
    await recordReceipt(w.as('assistant'), { customerId: w.customer.harbour, date: '2026-10-01', amount: 5_000, bankAccountId: w.bank });
    for (const sql of ['update ledger_days set debit = debit + 1', 'delete from ledger_days', "insert into ledger_days select org_id, date - 1, period_id, account_id, department_id, fund_id, 1, 1 from ledger_days limit 1"]) await expect(w.db.q(sql), sql).rejects.toThrow('NB: Ledger totals are kept by posting journals');
  });
});

// An invoice that is settled today can still have been open, or paid twice over, on an earlier day.
describe('what was owed on an earlier day', () => {
  const DAYS = ['2026-09-30', '2026-10-01', '2026-10-02', '2026-10-04', '2026-10-05', '2026-10-11', '2026-10-12', '2026-10-14'];
  let w: World; beforeAll(async () => { w = await world(); }); afterAll(() => w.db.close());
  it('counts a sale paid by a receipt that came back and by an earlier one found later', async () => {
    const c = w.as('assistant'), { id } = await createSale(c, { customerId: w.customer.council, date: '2026-10-01', lines: [{ description: 'Survey', qty: 1, unitPrice: 75_000, taxCode: 'S', accountId: w.acc('4000') }] });
    const receipt = (date: string) => recordReceipt(c, { customerId: w.customer.council, date, amount: 90_000, bankAccountId: w.bank, allocate: [{ invoiceId: id, amount: 90_000 }] });
    await undoReceipt(c, (await receipt('2026-10-02')).id, { reason: 'The bank returned it', date: '2026-10-12', returned: true });
    await receipt('2026-10-05');
    const owed = async (at: string) => (await openSales(c, at)).find((i) => i.id === id)?.outstanding ?? 0;
    expect(await Promise.all(DAYS.map(owed))).toEqual([0, 90_000, 0, 0, -90_000, -90_000, 0, 0]);
    expect(await openItemsOff(c, DAYS)).toEqual([]);
  });
  it('counts a bill in the same way', async () => {
    const m = w.as('manager'), { id } = await captureInvoice(w.as('assistant'), { supplierId: w.supplier.clean, supplierRef: 'BW-77', invoiceDate: '2026-10-01', lines: [{ description: 'Deep clean', qty: 1, unitPrice: 50_000, taxCode: 'S', accountId: w.acc('7040'), departmentId: w.dept('OPS') }] });
    await decideInvoice(m, id, true);
    // Payment runs are always dated today or later, so these two are put in directly, as records from another system would be.
    const pay = async (number: string, date: string) => {
      const [p] = await w.db.q('insert into payments (org_id, number, supplier_id, date, amount) values ($1,$2,$3,$4,60000) returning id', [w.org.id, number, w.supplier.clean, date]);
      const j = await post(m, { date, description: number, source: 'payment', sourceId: p.id, lines: [{ accountId: w.acc('2100'), debit: 60_000 }, { accountId: w.acc('1200'), credit: 60_000 }] });
      await w.db.q('update payments set journal_id = $2 where id = $1', [p.id, j.id]); await w.db.q('insert into payment_allocations (org_id, payment_id, invoice_id, amount) values ($1,$2,$3,60000)', [w.org.id, p.id, id]);
      await w.db.q("update ap_invoices set paid = gross, status = 'paid' where id = $1", [id]); return p.id as string;
    };
    await undoPayment(m, await pay('PAY-1', '2026-10-02'), { reason: 'Account closed', date: '2026-10-12', returned: true });
    await pay('PAY-2', '2026-10-05');
    const owed = async (at: string) => (await openPurchases(m, at)).find((i) => i.id === id)?.outstanding ?? 0;
    expect(await Promise.all(DAYS.map(owed))).toEqual([0, 60_000, 0, 0, -60_000, -60_000, 0, 0]);
    expect(await openItemsOff(m, DAYS)).toEqual([]); expect(await invariants(w)).toEqual({ ok: true, why: [] });
  });
});
