import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { World, freshDb, invariants, world } from './world';
import type { Db } from '@/server/db/client';
import { cashForecast } from '@/server/domain/banking';
import { chargeOf, contractFor, contracts, decideContract, regular, saveContract, worthReviewing, ContractIn } from '@/server/domain/contracts';
import { captureInvoice } from '@/server/domain/payables';

describe('a supplier with more than one contract', () => {
  let w: World, db: Db, n = 0;
  // One database for the file, and a new organisation in it for each test.
  beforeAll(async () => { db = await freshDb(); });
  beforeEach(async () => { w = await world({ db }); });
  afterAll(() => db.close());
  const contract = (title: string, supplier: string, annualValue: number, o: Partial<ContractIn> = {}) =>
    saveContract(w.as('accountant'), { title, supplierId: w.supplier[supplier], departmentId: w.dept('OPS'), start: '2026-04-01', end: '2027-03-31', noticeDays: 30, autoRenews: false, annualValue, ...o });
  /** What became of a bill with no order: its state, what it was matched to, and whose budget it went to. */
  const bill = async (supplier: string, net: number, invoiceDate: string, dept?: string) => {
    const i = await captureInvoice(w.as('assistant'), { supplierId: w.supplier[supplier], supplierRef: `K-${++n}`, invoiceDate, departmentId: dept && w.dept(dept), lines: [{ description: 'Charge', qty: 1, unitPrice: net, taxCode: 'S', accountId: w.acc('7040') }] });
    const [l] = await w.db.q('select l.match_note as note, d.code from ap_invoice_lines l left join departments d on d.id = l.department_id where l.invoice_id = $1', [i.id]);
    return [i.status, l.note, l.code];
  };

  it('says how often a bill comes from how close it is to the agreed amount', () => {
    const k = { annual_value: 960_000 };
    expect([80_000, 88_000, 240_000, 480_000, 960_000].map((x) => { const c = chargeOf(x, k)!; return [c.every, c.over]; })).toEqual([['monthly', 0], ['monthly', 96_000], ['quarterly', 0], ['half-yearly', 0], ['annual', 0]]);
    expect(chargeOf(80_000, { annual_value: 0 })).toBeNull(); expect(chargeOf(0, k)).toBeNull();
    // Energy goes up and down with use. A one-off job twice the monthly charge says nothing about when the next bill is due.
    expect([60_000, 110_000, 160_000].map((x) => regular(x, k))).toEqual([true, true, false]);
  });

  it('matches each bill to its own contract, and counts what has been billed under each', async () => {
    await contract('Cleaning', 'clean', 960_000); await contract('Security', 'clean', 360_000, { departmentId: w.dept('IT') });
    expect(await bill('clean', 80_000, '2026-10-01')).toEqual(['posted', 'Agreed monthly charge under CON-00001', 'OPS']);
    expect(await bill('clean', 90_000, '2026-10-02')).toEqual(['posted', 'Agreed quarterly charge under CON-00002', 'IT']);
    expect((await bill('clean', 250_000, '2026-10-03'))[0]).toBe('approval');
    for (let i = 0; i < 3; i++) expect((await bill('clean', 90_000, '2026-10-04'))[0]).toBe('posted');
    // Four quarters have been billed, so a fifth needs a person. The cleaning still has room.
    expect((await bill('clean', 90_000, '2026-10-05'))[0]).toBe('approval'); expect((await bill('clean', 80_000, '2026-10-05'))[0]).toBe('posted');
    expect(await invariants(w)).toEqual({ ok: true, why: [] });
  });

  it('puts a bill that could be under either of two contracts to the one due first', async () => {
    await contract('Van one', 'clean', 360_000); await contract('Van two', 'clean', 360_000); await contract('Trailer', 'clean', 120_000);
    const under: unknown[] = []; for (const day of ['2026-07-01', '2026-07-01', '2026-07-02', '2026-08-01', '2026-08-01', '2026-09-01', '2026-09-01', '2026-10-01', '2026-10-01', '2026-10-02']) under.push((await bill('clean', 30_000, day))[1]);
    const [one, two, trailer] = ['monthly charge under CON-00001', 'monthly charge under CON-00002', 'quarterly charge under CON-00003'].map((x) => `Agreed ${x}`);
    expect(under).toEqual([one, two, trailer, one, two, one, two, one, two, trailer]);
  });
  it('asks a person when two departments could be paying, unless the bill says which', async () => {
    await contract('Printer upstairs', 'small', 360_000); const two = await contract('Printer downstairs', 'small', 360_000, { departmentId: w.dept('IT') });
    expect(await bill('small', 30_000, '2026-09-01')).toEqual(['approval', null, null]);
    expect(await bill('small', 30_000, '2026-09-01', 'IT')).toEqual(['posted', 'Agreed monthly charge under CON-00002', 'IT']); expect(await bill('small', 30_000, '2026-09-01', 'OPS')).toEqual(['posted', 'Agreed monthly charge under CON-00001', 'OPS']);
    // Once one of them is ending, only the other can still charge without anyone being asked.
    await decideContract(w.as('accountant'), two, 'end', 'Nobody prints downstairs'); expect(await bill('small', 30_000, '2026-10-01')).toEqual(['posted', 'Agreed monthly charge under CON-00001', 'OPS']);
    expect(await invariants(w)).toEqual({ ok: true, why: [] });
  });

  it('notices a price rise on the contract it belongs to, and not on the other one', async () => {
    const looks = async () => (await worthReviewing(w.as('accountant'))).map((r) => [r.contract.title, r.saving, r.reasons]);
    await contract('Cleaning', 'clean', 960_000); await contract('Security', 'clean', 360_000); await contract('Reception', 'clean', 1_080_000);
    await bill('clean', 80_000, '2026-10-01'); await bill('clean', 90_000, '2026-10-02'); expect(await looks()).toEqual([]);
    await bill('clean', 33_000, '2026-10-03'); await bill('clean', 80_000, '2026-10-12');
    expect(await looks()).toEqual([['Security', 36_000, ['the latest bill of £330.00 is above the agreed £300.00, which adds £360.00 a year']]]);
    const all = await contracts(w.as('accountant')), of = (net: number) => contractFor({ supplier_id: w.supplier.clean, department_id: null, date: '2026-10-10', net }, all)?.title;
    expect([29_000, 80_000, 84_000, 90_000].map((x) => of(x))).toEqual(['Security', 'Cleaning', 'Cleaning', 'Reception']);
  });

  it('expects each contract at its own price and pace, counts a late bill, and says what it could not include', async () => {
    await contract('Cleaning', 'clean', 960_000); await contract('Security', 'clean', 360_000);
    await bill('clean', 90_000, '2026-09-01'); await bill('clean', 80_000, '2026-10-05');
    // October's bill for this one should have come by the 10th. The other two follow on from each other, at a new price.
    await contract('Waste', 'small', 120_000); await bill('small', 10_000, '2026-09-10');
    await contract('Lease', 'screens', 120_000, { start: '2025-11-01', end: '2026-10-31' }); await bill('screens', 10_000, '2026-10-03'); await contract('New lease', 'screens', 150_000, { start: '2026-11-01', end: '2027-10-31' });
    const f = await cashForecast(w.as('manager'), '2026-10-14'), due = f.weeks.flatMap((x) => x.items).filter((i) => i.kind === 'Contracts').sort((a, b) => a.date.localeCompare(b.date)).map((i) => [i.date, i.what, i.amount]);
    expect(due).toEqual([
      ['2026-11-09', 'Fern Sole Trader, Waste', -12_000], ['2026-12-03', 'Northlight Displays Ltd, New lease', -15_000], ['2026-12-05', 'Brightway Cleaning Ltd, Cleaning', -96_000], ['2026-12-10', 'Fern Sole Trader, Waste', -12_000],
      ['2026-12-31', 'Brightway Cleaning Ltd, Security', -108_000], ['2027-01-02', 'Northlight Displays Ltd, New lease', -15_000], ['2027-01-04', 'Brightway Cleaning Ltd, Cleaning', -96_000], ['2027-01-09', 'Fern Sole Trader, Waste', -12_000],
    ]);
    const says = 'Contract charges continue at their latest invoiced amount until the contract ends. A renewal is expected at its new amount.'; expect(f.assumptions).toContain(says);
    await contract('Franking machine', 'small', 9_000_000); expect((await cashForecast(w.as('manager'), '2026-10-14')).assumptions).toContain(`${says} Nothing is included for Franking machine, because no bill shows when it is paid.`);
  });
});
