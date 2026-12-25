import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { World, codes, invariants, world } from './world';
import { addAsset, disposeAsset } from '@/server/domain/assets';
import { codeLine, importStatement, unmatch } from '@/server/domain/banking';
import { decideJournal, submitJournal } from '@/server/domain/ledger';
import { captureInvoice, decideInvoice } from '@/server/domain/payables';
import { createSale, recordReceipt, writeOff } from '@/server/domain/receivables';
import { claimLines, declared, finaliseVat, pastReturns, vatReturn } from '@/server/domain/tax';
import { ctxFor, saveOrg } from '@/server/org';
import { run } from '@/server/reports';

const ok = async (w: World) => expect(await invariants(w)).toEqual({ ok: true, why: [] });
/** A line on the statement, coded straight to an account. Returns its entry in the ledger. */
const bank = async (w: World, date: string, description: string, amount: number, code: string, taxCode: string): Promise<string> => {
  await importStatement(w.as('assistant'), w.bank, [{ date, description, amount }]);
  const [t] = await w.db.q('select id from bank_transactions where org_id = $1 and description = $2 order by date desc limit 1', [w.org.id, description]);
  await codeLine(w.as('assistant'), t.id, { accountId: w.acc(code), taxCode });
  return (await w.db.q('select journal_id from bank_transactions where id = $1', [t.id]))[0].journal_id;
};
const boxes = async (w: World, start = '2026-10-01', end = '2026-12-31') => { const v = await vatReturn(w.as('manager'), start, end); expect(v.difference).toBe(0); return [v.box1, v.box4, v.box6, v.box7]; };

describe('VAT that comes without an invoice', () => {
  let w: World, trainline = '';
  beforeAll(async () => { w = await world(); });

  it('puts card purchases and till takings in all four boxes, whatever their rate', async () => {
    trainline = await bank(w, '2026-10-05', 'CARD PRINT SHOP', -12_000, '7600', 'S'); expect(await codes(w, trainline)).toEqual({ 1200: -12_000, 2201: 2_000, 7600: 10_000 });
    expect(await boxes(w)).toEqual([0, 2_000, 0, 10_000]);
    await bank(w, '2026-10-06', 'CARD RAILWAY', -5_000, '7200', 'Z'); await bank(w, '2026-10-06', 'CARD HEATING OIL', -21_000, '7020', 'R'); expect(await boxes(w)).toEqual([0, 3_000, 0, 35_000]);
    await bank(w, '2026-10-07', 'TILL TAKINGS', 60_000, '4000', 'S'); await bank(w, '2026-10-07', 'TRAINING DAY', 30_000, '4010', 'E'); expect(await boxes(w)).toEqual([10_000, 3_000, 80_000, 35_000]);
    // Wages and the like have nothing to do with VAT.
    await bank(w, '2026-10-07', 'BANK FEE', -900, '7500', 'O'); expect(await boxes(w)).toEqual([10_000, 3_000, 80_000, 35_000]);
    expect((await vatReturn(w.as('manager'), '2026-10-01', '2026-12-31')).warnings.join(' ')).toMatch(/£300\.00 of these sales are exempt/); await ok(w);
  });
  it('takes a refund off the box the money first went in', async () => {
    const back = await bank(w, '2026-10-08', 'PRINT SHOP REFUND', 1_200, '7600', 'S'); expect(await codes(w, back)).toEqual({ 1200: 1_200, 2201: -200, 7600: -1_000 });
    expect(await boxes(w)).toEqual([10_000, 2_800, 80_000, 34_000]);
    const given = await bank(w, '2026-10-08', 'TILL REFUND', -6_000, '4000', 'S'); expect(await codes(w, given)).toEqual({ 1200: -6_000, 2200: 1_000, 4000: 5_000 });
    expect(await boxes(w)).toEqual([9_000, 2_800, 75_000, 34_000]); await ok(w);
  });
  it('counts entertaining before VAT, and reclaims none of it', async () => {
    expect(await codes(w, await bank(w, '2026-10-09', 'CARD RESTAURANT', -24_000, '7210', 'S'))).toEqual({ 1200: -24_000, 7210: 24_000 });
    expect(await boxes(w)).toEqual([9_000, 2_800, 75_000, 54_000]); await ok(w);
  });
  it('charges VAT on equipment it sells, and keeps it out of the profit', async () => {
    const own = async (name: string) => { const id = await addAsset(w.as('accountant'), { name, costAccountId: w.acc('0020'), acquired: '2026-10-01', cost: 100_000, lifeMonths: 36, departmentId: w.dept('IT') }); await decideJournal(w.as('manager'), (await submitJournal(w.as('accountant'), { date: '2026-10-01', description: `${name} bought`, lines: [{ accountId: w.acc('0020'), debit: 100_000 }, { accountId: w.acc('1200'), credit: 100_000 }] })).id, true); return id; };
    const a = await own('Plotter'), b = await own('Old server');
    await disposeAsset(w.as('accountant'), a, '2026-10-10', 90_000, w.bank, 'Sold to a printer', 'S');
    const [j] = await w.db.q("select id from journals where source = 'disposal' and source_id = $1", [a]);
    expect(await codes(w, j.id)).toEqual({ '0020': -100_000, 1200: 90_000, 2200: -15_000, 4920: 25_000 });
    expect((await w.db.q('select proceeds from assets where id = $1', [a]))[0].proceeds).toBe(75_000); expect(await boxes(w)).toEqual([24_000, 2_800, 150_000, 54_000]);
    expect((await w.db.q("select summary from audit_log where entity_id = $1 and action = 'disposed'", [a]))[0].summary).toContain('for £750.00 and £150.00 of VAT, a loss of £250.00');
    // Scrapped for nothing: no sale, so nothing for the return.
    await disposeAsset(w.as('accountant'), b, '2026-10-10', 0, null, 'Recycled', 'S'); expect(await boxes(w)).toEqual([24_000, 2_800, 150_000, 54_000]);
    await expect(disposeAsset(w.as('accountant'), await own('Desk'), '2026-10-10', 100, w.bank, 'Sold', 'X')).rejects.toThrow('Choose a VAT rate.'); await ok(w);
  });
  it('leaves journals posted to a VAT account by hand in boxes 1 and 4 only', async () => {
    await decideJournal(w.as('manager'), (await submitJournal(w.as('accountant'), { date: '2026-10-11', description: 'Fuel scale charge', lines: [{ accountId: w.acc('7200'), debit: 700 }, { accountId: w.acc('2200'), credit: 700 }] })).id, true);
    expect(await boxes(w)).toEqual([24_700, 2_800, 150_000, 54_000]);
    const v = await vatReturn(w.as('manager'), '2026-10-01', '2026-12-31'), kinds = (t: string) => v.docs.filter((d) => d.type === t).length; expect([kinds('sale'), kinds('purchase'), kinds('entry')]).toEqual([4, 5, 1]);
    const r = await run(w.as('manager'), 'vat-transactions', { from: '2026-10-01', to: '2026-12-31' }); expect(r.result.total).toMatchObject({ net: 204_000, vat: 27_500 });
    expect(r.result.rows.filter((x) => x.cells.late === 'Not from an invoice')).toHaveLength(9); await ok(w);
  });
  it('freezes what was declared, and corrects a mistake on the next one', async () => {
    w.at('2027-01-10'); await finaliseVat(w.as('manager'), '2026-10-01', '2026-12-31');
    const [p] = await pastReturns(w.as('manager')); expect([p.boxes.box1, p.boxes.box4, p.boxes.box6, p.boxes.box7]).toEqual([24_700, 2_800, 150_000, 54_000]); expect(await declared(w.as('manager'), p)).toHaveLength(10);
    expect(await boxes(w, '2027-01-01', '2027-03-31')).toEqual([0, 0, 0, 0]);
    const [t] = await w.db.q('select id from bank_transactions where journal_id = $1', [trainline]);
    await unmatch(w.as('assistant'), t.id, 'It was for the design studio'); expect(await boxes(w, '2027-01-01', '2027-03-31')).toEqual([0, -2_000, 0, -10_000]);
    await codeLine(w.as('assistant'), t.id, { accountId: w.acc('7600'), taxCode: 'Z' }); expect(await boxes(w, '2027-01-01', '2027-03-31')).toEqual([0, -2_000, 0, 2_000]);
    expect(await declared(w.as('manager'), p)).toHaveLength(10); await ok(w);
  });
  it('finds the same entries when an older database is brought up to date', async () => {
    const kept = await w.db.q('select journal_id, box, tax_code, net, vat from vat_entries where vat <> 0 and org_id = $1 and journal_id in (select id from journals where source in (\'bank\', \'reversal\')) order by journal_id', [w.org.id]); expect(kept.length).toBeGreaterThan(5);
    await w.db.exec('delete from vat_entries'); await w.db.exec(readFileSync('src/server/db/migrations/0007_vat_without_invoice.sql', 'utf8').split('-- Bank lines coded')[1].replace(/^.*\n/, ''));
    expect(await w.db.q('select journal_id, box, tax_code, net, vat from vat_entries order by journal_id')).toEqual(kept);
  });
});

describe('six months after money was due', () => {
  it('says what VAT to give back, and what can be claimed on debts written off', async () => {
    const w = await world({ today: '2026-05-10' }), warn = async (start: string, end: string) => (await vatReturn(w.as('manager'), start, end)).warnings.filter((x) => /six months/.test(x));
    const bill = async (ref: string, day: string, net: number) => { const i = await captureInvoice(w.as('assistant'), { supplierId: w.supplier.clean, supplierRef: ref, invoiceDate: day, dueDate: '2026-06-09', departmentId: w.dept('OPS'), lines: [{ description: 'Cleaning', qty: 1, unitPrice: net, taxCode: 'S', accountId: w.acc('7040') }] }); await decideInvoice(w.as('manager'), i.id, true); return i.id; };
    await bill('BW-1', '2026-05-10', 50_000); await bill('BW-2', '2026-05-10', 10_000);
    const sale = async (net: number) => (await createSale(w.as('assistant'), { customerId: w.customer.harbour, date: '2026-05-10', dueDate: '2026-06-09', lines: [{ description: 'Design', qty: 1, unitPrice: net, taxCode: 'S', accountId: w.acc('4010') }] })).id;
    const bad = await sale(100_000), late = await sale(20_000); await recordReceipt(w.as('assistant'), { customerId: w.customer.harbour, date: '2026-05-10', amount: 60_000, bankAccountId: w.bank, reference: 'part', allocate: [{ invoiceId: bad, amount: 60_000 }] });
    // Both were due on 9 June, so six months are up on 9 December.
    w.at('2026-12-08'); expect(await warn('2026-10-01', '2026-12-31')).toEqual([]);
    w.at('2026-12-09'); expect(await warn('2026-10-01', '2026-12-31')).toEqual(['2 purchase invoices went six months past due in this period and still aren\'t paid. HMRC wants the VAT you reclaimed on them back until you pay, which is £120.00. NewBooks has not included it. To put it on the return, post a journal to 2201 VAT on purchases.']);
    expect(await warn('2026-07-01', '2026-09-30')).toEqual([]);
    // Half of the £1,200 was paid, so half of its £200 of VAT is lost.
    await writeOff(w.as('manager'), bad, 'The company has closed');
    expect((await warn('2026-10-01', '2026-12-31'))[1]).toBe('Debts you have written off include £100.00 of VAT, and are now more than six months past due. You can usually claim it back as bad debt relief. NewBooks has not included it. To put it on the return, post a journal to 2201 VAT on purchases.');
    // Written off in a later quarter, it belongs there.
    w.at('2027-01-20'); await writeOff(w.as('manager'), late, 'Same company'); expect((await warn('2027-01-01', '2027-03-31')).join()).toContain('£40.00 of VAT'); await ok(w);
  });
});

describe('an academy that is not registered', () => {
  it('claims less when a supplier gives money back, and loses nothing when it registers', async () => {
    const w = await world({ sector: 'academy', vat: null, name: 'Test Trust' });
    await bank(w, '2026-08-05', 'CARD LAB SUPPLIES', -24_000, '7600', 'S'); await bank(w, '2026-08-20', 'LAB SUPPLIES REFUND', 6_000, '7600', 'S');
    await expect(bank(w, '2026-08-21', 'HALL HIRE', 6_000, '4130', 'S')).rejects.toThrow('Test Trust wasn\'t registered for VAT on 21 Aug 2026, so there is no VAT in its sales then. Choose Outside VAT.');
    const c = w.as('manager'), v = await vatReturn(c, '2026-08-01', '2026-09-30'); expect([v.box1, v.box4, v.box5, v.difference]).toEqual([0, 3_000, -3_000, 0]);
    expect((await claimLines(c, v.docs)).map((l) => [l.date, l.party, l.vatNumber, l.vat])).toEqual([['2026-08-05', 'CARD LAB SUPPLIES', null, 4_000], ['2026-08-20', 'LAB SUPPLIES REFUND', null, -1_000]]);
    const details = { name: 'Test Trust', vatNumber: 'GB555666777', companyNumber: '', address: '', email: '', vatFrom: '2026-10-01' };
    await expect(saveOrg(c, details)).rejects.toThrow(/^2 invoices or payments dated before 1 Oct 2026 have VAT that hasn't been declared or claimed/);
    await finaliseVat(c, '2026-08-01', '2026-09-30'); await saveOrg(c, details);
    // A bill from before that arrives afterwards still has VAT to come back, so it goes on the first return.
    const later = (await ctxFor(w.db, w.org.id, c.userId!, '2026-10-14'))!, i = await captureInvoice(later, { supplierId: w.supplier.clean, supplierRef: 'BW-9', invoiceDate: '2026-09-28', departmentId: w.dept('OPS'), lines: [{ description: 'Windows', qty: 1, unitPrice: 50_000, taxCode: 'S', accountId: w.acc('7040') }] });
    await decideInvoice({ ...w.as('director'), org: later.org }, i.id, true);
    const first = await vatReturn(later, '2026-10-01', '2026-12-31'); expect([first.box4, first.difference]).toEqual([10_000, 0]); expect(first.docs.map((d) => [d.number, d.late])).toEqual([['BW-9', true]]);
  });
});
