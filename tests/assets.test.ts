import { beforeEach, describe, expect, it } from 'vitest';
import { invariants, world, type World } from './world';
import { addAsset, correctAsset, disposeAsset, notOnRegister, runDepreciation, unlisted } from '@/server/domain/assets';
import { closeChecks, controlChecks } from '@/server/domain/close';
import { balanceOf, decideJournal, periodFor, submitJournal } from '@/server/domain/ledger';
import { captureInvoice, decideInvoice } from '@/server/domain/payables';
import { createRequisition, decideRequisition, recordReceipt } from '@/server/domain/purchasing';
import { createSale } from '@/server/domain/receivables';
import { itemOf, saveItem, stockAgrees } from '@/server/domain/stock';
import { ctxFor, saveOrg } from '@/server/org';
import { endOfMonth, type Day } from '@/lib/dates';

// What is on the asset register, and what the ledger says about it.
let w: World;
const acc = () => w.as('accountant'), mgr = () => w.as('manager');
const book = async (date: Day, description: string, lines: [code: string, amount: number][]) => decideJournal(mgr(), (await submitJournal(acc(), { date, description, lines: lines.map(([code, n]) => ({ accountId: w.acc(code), ...(n > 0 ? { debit: n } : { credit: -n }) })) })).id, true);
const month = async (d: Day) => periodFor(mgr(), d);
const run = async (...ends: Day[]) => { for (const d of ends) await runDepreciation(acc(), (await month(d)).id); };
/** What an account moved by in one month. */
const moved = async (code: string, m: Day) => (await balanceOf(mgr(), w.acc(code), endOfMonth(m))) - (await balanceOf(mgr(), w.acc(code), `${m.slice(0, 8)}01` > '2026-04-01' ? endOfMonth(`${m.slice(0, 5)}${String(Number(m.slice(5, 7)) - 1).padStart(2, '0')}-01`) : '2000-01-01'));
const months = (code: string, ...ms: Day[]) => Promise.all(ms.map((m) => moved(code, m)));
const off = async () => (await controlChecks(mgr(), mgr().today)).filter((k) => k.difference);
const sound = async () => expect(await invariants(w)).toEqual({ ok: true, why: [] });
/** £1,200 over a year from June: £100 a month. */
const van = async (extra = {}) => { await book('2026-06-10', 'Van bought', [['0020', 120_000], ['1200', -120_000]]); return addAsset(acc(), { name: 'Van', costAccountId: w.acc('0020'), acquired: '2026-06-10', cost: 120_000, lifeMonths: 12, ...extra }); };
beforeEach(async () => { w = await world(); });

describe('something that is sold, scrapped or lost', () => {
  it('is charged for the months before it went, and never again', async () => {
    const id = await van(); await run('2026-06-30', '2026-07-31', '2026-08-31');
    // September's depreciation hasn't been run when it goes on 5 October.
    await disposeAsset(acc(), id, '2026-10-05', 0, null, 'Scrapped');
    expect(await months('8000', '2026-06-01', '2026-07-01', '2026-08-01', '2026-09-01', '2026-10-01')).toEqual([10_000, 10_000, 10_000, 10_000, 0]);
    expect(await moved('4920', '2026-10-01')).toBe(80_000);
    expect(await runDepreciation(acc(), (await month('2026-09-30')).id)).toEqual({ count: 0, total: 0 });
    expect(await runDepreciation(acc(), (await month('2026-10-31')).id)).toEqual({ count: 0, total: 0 });
    expect([await balanceOf(mgr(), w.acc('0020'), '2026-10-31'), await balanceOf(mgr(), w.acc('0021'), '2026-10-31')]).toEqual([0, 0]);
    expect(await off()).toEqual([]); await sound();
  });
  it('gives back what was charged for months after it went, when finance hears late', async () => {
    const id = await van(); await run('2026-06-30', '2026-07-31', '2026-08-31', '2026-09-30', '2026-10-31');
    await disposeAsset(acc(), id, '2026-09-05', 30_000, w.bank, 'Sold to a neighbour');
    // Nothing for the month it went in or the one after, each put right in its own month.
    expect(await months('8000', '2026-08-01', '2026-09-01', '2026-10-01')).toEqual([10_000, 0, 0]);
    expect(await months('4920', '2026-09-01', '2026-10-01')).toEqual([60_000, 0]);
    expect([await balanceOf(mgr(), w.acc('0020'), '2026-09-30'), await balanceOf(mgr(), w.acc('0021'), '2026-09-30')]).toEqual([0, 0]);
    expect(await off()).toEqual([]); await sound();
  });
  it('puts a month that was missed back where it belongs, when a later one had caught up', async () => {
    const id = await van(); await run('2026-06-30', '2026-07-31', '2026-08-31', '2026-10-31');
    expect(await months('8000', '2026-09-01', '2026-10-01')).toEqual([0, 20_000]);
    await disposeAsset(acc(), id, '2026-10-05', 0, null, 'Stolen');
    expect(await months('8000', '2026-09-01', '2026-10-01')).toEqual([10_000, 0]); expect(await moved('4920', '2026-10-01')).toBe(80_000);
    expect(await off()).toEqual([]); await sound();
  });
  it('is charged in the first open month for months that are closed', async () => {
    await book('2026-06-10', 'Van bought', [['0020', 120_000], ['1200', -120_000]]);
    await w.db.q("update periods set status = 'closed' where org_id = $1 and end_date <= '2026-09-30'", [w.org.id]);
    const id = await addAsset(acc(), { name: 'Van', costAccountId: w.acc('0020'), acquired: '2026-06-10', cost: 120_000, lifeMonths: 12 });
    await disposeAsset(acc(), id, '2026-10-05', 0, null, 'Scrapped');
    expect([await moved('8000', '2026-09-01'), await moved('8000', '2026-10-01'), await moved('4920', '2026-10-01')]).toEqual([0, 40_000, 80_000]);
    expect(await off()).toEqual([]); await sound();
  });
  it('has nothing charged when it goes in the month it came', async () => {
    const id = await van(); await run('2026-06-30');
    await disposeAsset(acc(), id, '2026-06-20', 0, null, 'Written off in a crash');
    expect([await moved('8000', '2026-06-01'), await moved('4920', '2026-06-01')]).toEqual([0, 120_000]); expect(await off()).toEqual([]);
  });
});

describe('the register beside the ledger', () => {
  const check = async (key: string) => (await closeChecks(mgr(), await month('2026-06-30'))).find((k) => k.key === key);
  it('is agreed at month end, account by account', async () => {
    await van(); await run('2026-06-30');
    expect(await check('control:Fixed assets')).toMatchObject({ state: 'done', detail: 'Both are £1,100.00.' });
    // Something registered that nobody posted, and something posted that nobody registered, hide each other in the total.
    await addAsset(acc(), { name: 'Desk', costAccountId: w.acc('0030'), acquired: '2026-06-12', cost: 50_000, lifeMonths: 60 });
    await book('2026-06-12', 'Server', [['0020', 50_000], ['1200', -50_000]]);
    expect(await off()).toEqual([
      { name: '0020 Computer equipment: cost', ledger: 170_000, detail: 120_000, difference: 50_000, href: '/assets' },
      { name: '0030 Furniture and fittings: cost', ledger: 0, detail: 50_000, difference: -50_000, href: '/assets' },
    ]);
    expect(await check('control:0020 Computer equipment: cost')).toMatchObject({ state: 'todo', title: '0020 Computer equipment: cost agreed to the detail' });
  });
  it('says when depreciation in the ledger isn\'t what the register has charged', async () => {
    await van(); await run('2026-06-30'); await book('2026-06-30', 'Extra depreciation', [['8000', 5_000], ['0021', -5_000]]);
    expect(await off()).toEqual([{ name: '0021 Computer equipment: depreciation', ledger: -15_000, detail: -10_000, difference: -5_000, href: '/assets' }]);
  });
});

/** A bill coded to equipment, approved by whoever may. */
const bill = async (ref: string, lines: { what: string; price: number; code?: string; tax?: 'S' | 'O' }[], more: object = {}) => {
  const i = await captureInvoice(w.as('assistant'), { supplierId: w.supplier.screens, supplierRef: ref, invoiceDate: '2026-10-05', departmentId: w.dept('IT'), lines: lines.map((l) => ({ description: l.what, qty: 1, unitPrice: l.price, taxCode: l.tax ?? 'S', accountId: w.acc(l.code ?? '0020') })), ...more });
  if ((await w.db.q('select status from ap_invoices where id = $1', [i.id]))[0].status === 'approval') await approve(i.id);
  return i.id;
};
const approve = (id: string) => decideInvoice(w.as('director'), id, true);
const asset = async (id: string) => (await w.db.q('select name, cost, accumulated, disposed_on, proceeds, cost_account_id, dep_account_id, invoice_id from assets where id = $1', [id]))[0];
const task = async (id: string) => (await w.db.q("select title, detail, status from tasks where kind = 'register_asset' and entity_id = $1", [id]))[0];
const register = async (invoiceId: string, name: string, cost: number, more: object = {}) => addAsset(acc(), { name, costAccountId: w.acc('0020'), acquired: '2026-10-05', cost, lifeMonths: 36, invoiceId, ...more });

describe('bought and not on the register yet', () => {
  const note = async () => (await closeChecks(mgr(), await month('2026-10-31'))).find((k) => k.key === 'register');
  it('is a note at month end, not a difference, until somebody adds it', async () => {
    await van(); const id = await bill('NL-1', [{ what: 'Laptop', price: 90_000 }]);
    expect(await off()).toEqual([]); expect(await note()).toMatchObject({ state: 'note', detail: '£900.00 of what was bought isn\'t on the asset register yet, so no depreciation is charged on it: NL-1 from Northlight Displays Ltd.' });
    await register(id, 'Laptop', 90_000); expect(await off()).toEqual([]); expect(await note()).toBeUndefined(); expect((await task(id)).status).toBe('done'); await sound();
  });
  it('stays to be done until everything on the bill has been added', async () => {
    const id = await bill('NL-2', [{ what: 'Laptop', price: 90_000 }, { what: 'Projector', price: 60_000 }]);
    await register(id, 'Laptop', 90_000); expect(await task(id)).toMatchObject({ status: 'open', title: 'Add Projector to the asset register', detail: '£600.00 from Northlight Displays Ltd was posted to fixed assets.' });
    expect((await unlisted(mgr())).map((u) => u.amount)).toEqual([60_000]); expect(await off()).toEqual([]);
    await register(id, 'Projector', 60_000); expect((await task(id)).status).toBe('done'); expect(await off()).toEqual([]);
  });
  it('counts a delivery whose bill hasn\'t come', async () => {
    await van(); const r = await createRequisition(w.as('staff'), { title: 'Server', departmentId: w.dept('IT'), supplierId: w.supplier.screens, lines: [{ description: 'Rack server', qty: 1, unitPrice: 300_000, taxCode: 'S', accountId: w.acc('0020') }] });
    let d = await decideRequisition(w.as('holder'), r.id, true); if (!d.poId) d = await decideRequisition(mgr(), r.id, true);
    const [l] = await w.db.q('select id from po_lines where po_id = $1', [d.poId]); await recordReceipt(w.as('staff'), d.poId!, [{ poLineId: l.id, qty: 1 }]);
    expect(await off()).toEqual([]); expect((await note())!.detail).toMatch(/^£3,000\.00 of what was bought isn't on the asset register yet.*: what came on PO-\d+ from Northlight Displays Ltd\.$/);
  });
  it('can be something already on the register, or nothing to keep for years', async () => {
    const early = await addAsset(acc(), { name: 'Laptop', costAccountId: w.acc('0020'), acquired: '2026-10-05', cost: 90_000, lifeMonths: 36 }), a = await bill('NL-3', [{ what: 'Laptop', price: 90_000 }]), b = await bill('NL-4', [{ what: 'Cables', price: 4_000 }]);
    await notOnRegister(acc(), a, { assetId: early }); expect((await asset(early)).invoice_id).toBe(a); expect((await task(a)).status).toBe('done');
    await expect(notOnRegister(acc(), b, {})).rejects.toThrow('Say why'); await notOnRegister(acc(), b, { why: 'Too small to keep a record of' }); expect((await task(b)).status).toBe('cancelled');
    // The cost is still in the wrong place, and month end says so until a journal moves it.
    expect(await off()).toMatchObject([{ name: '0020 Computer equipment: cost', difference: 4_000 }]); await book('2026-10-05', 'Cables are not equipment', [['7100', 4_000], ['0020', -4_000]]); expect(await off()).toEqual([]);
    await expect(notOnRegister(acc(), b, { why: 'Again' })).rejects.toThrow('nothing on that bill is waiting');
  });
  it('is said when nothing has ever been put on the register', async () => {
    await book('2026-10-01', 'Van bought', [['0020', 120_000], ['1200', -120_000]]);
    expect(await off()).toEqual([]); expect(await note()).toMatchObject({ state: 'note', detail: 'The ledger has £1,200.00 of fixed assets and none of it is on the asset register, so no depreciation is worked out.' });
  });
});

describe('a mistake on the register', () => {
  it('is put right with a reason, and the next month makes up the difference', async () => {
    // The VAT was typed in by mistake: £1,440 for a van that cost £1,200.
    const id = await van({ cost: 144_000 }); await run('2026-06-30'); expect((await asset(id)).accumulated).toBe(12_000); expect(await off()).toMatchObject([{ difference: -24_000 }]);
    const right = { name: 'Van', costAccountId: w.acc('0020'), acquired: '2026-06-10', cost: 120_000, lifeMonths: 12 };
    await expect(correctAsset(acc(), id, right, ' ')).rejects.toThrow('Say what was wrong'); await expect(correctAsset(w.as('assistant'), id, right, 'VAT')).rejects.toThrow(/role/);
    await correctAsset(acc(), id, right, 'The cost was entered with the VAT'); expect(await off()).toEqual([]);
    await run('2026-07-31'); expect(await months('8000', '2026-06-01', '2026-07-01')).toEqual([12_000, 8_000]); await sound();
    const [e] = await w.db.q("select summary from audit_log where entity_id = $1 and action = 'corrected'", [id]); expect(e.summary).toContain('cost £1,200.00 instead of £1,440.00. The cost was entered with the VAT');
  });
  it('moves what was charged when it was under the wrong kind of thing', async () => {
    const id = await van(); await run('2026-06-30', '2026-07-31');
    await correctAsset(acc(), id, { name: 'Van', costAccountId: w.acc('0040'), acquired: '2026-06-10', cost: 120_000, lifeMonths: 12 }, 'It is plant, not a computer');
    expect([await balanceOf(mgr(), w.acc('0021'), '2026-10-31'), await balanceOf(mgr(), w.acc('0041'), '2026-10-31')]).toEqual([0, -20_000]);
    // The cost stays where the entry put it, so month end asks for it to be moved.
    expect((await off()).map((o) => [o.name, o.difference])).toEqual([['0020 Computer equipment: cost', 120_000], ['0040 Plant and machinery: cost', -120_000]]);
  });
  it('gives back what was charged beyond what there was to lose', async () => {
    const id = await van(); await run('2026-06-30', '2026-07-31', '2026-08-31', '2026-09-30');
    await correctAsset(acc(), id, { name: 'Van', costAccountId: w.acc('0020'), acquired: '2026-06-10', cost: 30_000, lifeMonths: 12 }, 'It cost £300');
    expect((await asset(id)).accumulated).toBe(30_000); expect(await moved('8000', '2026-10-01')).toBe(-10_000);
  });
  it('can\'t be changed once it has gone, and land can be kept without losing value', async () => {
    const id = await van(); await disposeAsset(acc(), id, '2026-10-05', 0, null, 'Scrapped');
    await expect(correctAsset(acc(), id, { name: 'Van', costAccountId: w.acc('0020'), acquired: '2026-06-10', cost: 1, lifeMonths: 12 }, 'x')).rejects.toThrow('has gone');
    await book('2026-06-10', 'Yard bought', [['0010', 900_000], ['1200', -900_000]]); await addAsset(acc(), { name: 'Yard', costAccountId: w.acc('0010'), acquired: '2026-06-10', cost: 900_000, residual: 900_000, lifeMonths: 600 });
    expect(await runDepreciation(acc(), (await month('2026-06-30')).id)).toEqual({ count: 0, total: 0 }); expect(await off()).toEqual([]);
  });
});

describe('a credit note for something on the register', () => {
  const credit = (of: string, ref: string, price: number) => bill(ref, [{ what: 'Laptop', price }], { kind: 'credit_note', creditsRef: of });
  it('lowers what it cost there too', async () => {
    const id = await bill('NL-5', [{ what: 'Laptop', price: 90_000 }]), a = await register(id, 'Laptop', 90_000); await run('2026-10-31'); expect((await asset(a)).accumulated).toBe(2_500);
    await credit('NL-5', 'NL-5C', 18_000); expect(await asset(a)).toMatchObject({ cost: 72_000, disposed_on: null }); expect(await off()).toEqual([]); await sound();
  });
  it('takes it off when all of it is credited, with the depreciation given back', async () => {
    const id = await bill('NL-6', [{ what: 'Laptop', price: 90_000 }]), a = await register(id, 'Laptop', 90_000); await run('2026-10-31');
    await credit('NL-6', 'NL-6C', 90_000); expect(await asset(a)).toMatchObject({ cost: 0, accumulated: 0, disposed_on: '2026-10-05' });
    expect([await balanceOf(mgr(), w.acc('0020'), '2026-10-31'), await balanceOf(mgr(), w.acc('0021'), '2026-10-31'), await moved('8000', '2026-10-01')]).toEqual([0, 0, 0]); expect(await off()).toEqual([]); await sound();
  });
});

describe('registering for VAT late', () => {
  const DAY = '2026-11-16';
  /** £200 of the £1,200 can be reclaimed after all, from 1 November. */
  const registerFrom = async (from = '2026-11-01') => { await saveOrg(mgr(), { name: 'Test Ltd', vatNumber: 'GB123456789', companyNumber: '', address: '', email: '', vatFrom: from }); return (await ctxFor(w.db, w.org.id, mgr().userId!, DAY))!; };
  const nothingOff = async (c: Awaited<ReturnType<typeof registerFrom>>) => expect((await controlChecks(c, DAY)).filter((k) => k.difference)).toEqual([]);
  beforeEach(async () => { w = await world({ today: DAY, vat: null }); });
  it('lowers what stock cost on the list as well as in the ledger', async () => {
    const oak = await saveItem(w.as('assistant'), { code: 'oak-27', name: 'Oak board 27mm', unit: 'board', supplierId: w.supplier.screens, buyPrice: 40_00, sellPrice: 75_00, incomeAccountId: w.acc('4000') });
    const order = async (qty: number) => {
      const r = await createRequisition(w.as('staff'), { title: 'Oak boards', departmentId: w.dept('IT'), supplierId: w.supplier.screens, lines: [{ description: 'Oak board 27mm', qty, unitPrice: 40_00, taxCode: 'S', accountId: w.acc('7100'), itemId: oak }] });
      let d = await decideRequisition(w.as('holder'), r.id, true); if (!d.poId) d = await decideRequisition(mgr(), r.id, true);
      const [l] = await w.db.q('select l.id, o.number from po_lines l join purchase_orders o on o.id = l.po_id where l.po_id = $1', [d.poId]); return { po: d.poId!, line: l.id, number: l.number };
    };
    const took = async (o: { po: string; line: string }, qty: number) => recordReceipt(w.as('staff'), o.po, [{ poLineId: o.line, qty }]);
    const billed = (o: { number: string }, ref: string, qty: number, by = w.as('assistant')) => captureInvoice(by, { supplierId: w.supplier.screens, supplierRef: ref, invoiceDate: DAY, poNumber: o.number, lines: [{ description: 'Oak board 27mm', qty, unitPrice: 40_00, taxCode: 'S' }] });
    const one = await order(10); await took(one, 10); await billed(one, 'OM-1', 10); const two = await order(5); await took(two, 5);
    expect((await itemOf(mgr(), oak)).value).toBe(720_00);
    let c = await registerFrom(); expect(await stockAgrees(c)).toMatchObject({ items: 640_00, ledger: 640_00 }); await nothingOff(c);
    // The second order's bill comes after registering, so its VAT leaves the stock when it is posted.
    await billed(two, 'OM-2', 5, (await ctxFor(w.db, w.org.id, w.as('assistant').userId!, DAY))!); c = (await ctxFor(w.db, w.org.id, mgr().userId!, DAY))!; expect(await stockAgrees(c)).toMatchObject({ items: 600_00, ledger: 600_00 }); await nothingOff(c);
  });
  it('shares the VAT between stock that is still held and what has been sold', async () => {
    const oak = await saveItem(w.as('assistant'), { code: 'oak-27', name: 'Oak board 27mm', unit: 'board', supplierId: w.supplier.screens, buyPrice: 40_00, sellPrice: 75_00, incomeAccountId: w.acc('4000') });
    const r = await createRequisition(w.as('staff'), { title: 'Oak boards', departmentId: w.dept('IT'), supplierId: w.supplier.screens, lines: [{ description: 'Oak board 27mm', qty: 10, unitPrice: 40_00, taxCode: 'S', accountId: w.acc('7100'), itemId: oak }] });
    let d = await decideRequisition(w.as('holder'), r.id, true); if (!d.poId) d = await decideRequisition(mgr(), r.id, true);
    const [l] = await w.db.q('select l.id, o.number from po_lines l join purchase_orders o on o.id = l.po_id where l.po_id = $1', [d.poId]); await recordReceipt(w.as('staff'), d.poId!, [{ poLineId: l.id, qty: 10 }]);
    await captureInvoice(w.as('assistant'), { supplierId: w.supplier.screens, supplierRef: 'OM-1', invoiceDate: DAY, poNumber: l.number, lines: [{ description: 'Oak board 27mm', qty: 10, unitPrice: 40_00, taxCode: 'S' }] });
    await createSale(w.as('assistant'), { customerId: w.customer.harbour, date: DAY, lines: [{ description: 'Oak board', qty: 6, unitPrice: 75_00, taxCode: 'O', accountId: w.acc('4000'), itemId: oak }] });
    expect(await stockAgrees(mgr())).toMatchObject({ items: 192_00, ledger: 192_00 }); const c = await registerFrom();
    // Four boards at £40, and six of them sold at that cost too.
    expect(await stockAgrees(c)).toMatchObject({ items: 160_00, ledger: 160_00 }); expect(await balanceOf(c, w.acc('5005'), DAY)).toBe(240_00); await nothingOff(c);
  });
  it('lowers what equipment cost on the register, whether it is still here or has gone', async () => {
    const id = async (ref: string) => { const i = await bill(ref, [{ what: ref, price: 100_000 }], { invoiceDate: '2026-11-03' }); return i; };
    const [a, b, c] = [await id('Laptop'), await id('Camera'), await id('Drone')], laptop = await register(a, 'Laptop', 120_000, { acquired: '2026-11-03', lifeMonths: 12 }), camera = await register(b, 'Camera', 120_000, { acquired: '2026-11-03' });
    await disposeAsset(acc(), camera, '2026-11-10', 0, null, 'Dropped in the river'); await run('2026-11-30'); expect((await asset(laptop)).accumulated).toBe(10_000);
    const now = await registerFrom(); await nothingOff(now);
    expect(await asset(laptop)).toMatchObject({ cost: 100_000 }); expect(await asset(camera)).toMatchObject({ cost: 100_000 }); expect(await balanceOf(now, w.acc('4920'), DAY)).toBe(100_000);
    // Nobody has added the drone yet, so its task says what it costs now.
    expect(await task(c)).toMatchObject({ status: 'open', detail: '£1,000.00 from Northlight Displays Ltd was posted to fixed assets.' });
  });
});
