import { generateKeyPairSync } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { settings, standIns } from './stand-in';
import { type World, invariants, world } from './world';
import { addStaff, payMonth, startPayroll } from './payroll-world';
import type { PracticePay } from '@/server/connect/practice/bank-pay';
import { importStatement } from '@/server/domain/banking';
import { controlChecks } from '@/server/domain/close';
import { approveRun, cancelRun, captureInvoice, decideInvoice, eligibility, finishRun, payList, proposeRun, releaseRun, saveSupplier, setDispute, toggleRunItem, verifyBank } from '@/server/domain/payables';
import { bankPayments, payAtBank, runFile, stopAtBank, wageFile } from '@/server/domain/paying';
import { cancelPay, prepareRun, recordPaid, returnPay, undoPaid } from '@/server/domain/payroll';

// Money that leaves twice can't be put right by the books. Each of these was a way it could happen.
const DAY = '2026-10-14', PEM = generateKeyPairSync('ec', { namedCurve: 'secp521r1' }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
let near: Awaited<ReturnType<typeof standIns>>, back: () => void, ref = 0;
beforeAll(async () => { near = await standIns({ bank_pay: { payments: [] } satisfies PracticePay }, DAY); back = settings({ NEWBOOKS_STAND_IN: near.url, NEWBOOKS_URL: 'https://books.example', TRUELAYER_CLIENT_ID: 'our-id', TRUELAYER_CLIENT_SECRET: 'our-secret', TRUELAYER_SIGNING_KEY: PEM.replace(/\n/g, '\\n'), TRUELAYER_SIGNING_KID: 'our-kid' }); });
afterAll(async () => { back(); await near.close(); });
const bank = (): PracticePay => near.state.bank_pay, ok = async (w: World) => expect(await invariants(w)).toEqual({ ok: true, why: [] });

/** A bill that is in the ledger and due, or a credit note. */
async function bill(w: World, supplier: string, gross: number, o: { ref?: string; date?: string; kind?: 'invoice' | 'credit_note'; credits?: string } = {}): Promise<{ id: string; ref: string }> {
  const plain = supplier === w.supplier.small, name = o.ref ?? `B-${++ref}`;
  const i = await captureInvoice(w.as('assistant'), { kind: o.kind ?? 'invoice', creditsRef: o.credits, supplierId: supplier, supplierRef: name, invoiceDate: o.date ?? '2026-09-10', dueDate: '2026-10-10', lines: [{ description: 'Work done', qty: 1, unitPrice: plain ? gross : gross / 1.2, taxCode: plain ? 'O' : 'S', accountId: w.acc('7040'), departmentId: w.dept('OPS') }], source: 'manual' });
  if (i.status !== 'posted') await decideInvoice({ ...w.as('director'), approvalLimit: 1e12 }, i.id, true, '');
  return { id: i.id, ref: name };
}
const itemOf = async (w: World, run: string, invoice: string): Promise<{ id: string; included: boolean }> => (await w.db.q('select id, included from payment_run_items where run_id = $1 and invoice_id = $2', [run, invoice]))[0];
const statusOf = async (w: World, run: string): Promise<string> => (await w.db.q('select status from payment_runs where id = $1', [run]))[0].status;
const events = async (w: World, id: string): Promise<string[]> => (await w.db.q('select summary from audit_log where org_id = $1 and entity_id = $2 order by at, id', [w.org.id, id])).map((x) => x.summary);
const payTask = async (w: World): Promise<string[]> => (await w.db.q("select detail from tasks where org_id = $1 and kind = 'pay_run' and status = 'open'", [w.org.id])).map((x) => x.detail);
/** Two suppliers owed, in a run that is ready to approve. */
async function two(w: World, o: { approve?: boolean } = {}): Promise<{ run: string; screens: string; clean: string; cleanRef: string }> {
  const a = await bill(w, w.supplier.screens, 120_000), b = await bill(w, w.supplier.clean, 60_000), r = await proposeRun(w.as('assistant'), DAY, w.bank);
  if (o.approve !== false) await approveRun(w.as('manager'), r.id);
  return { run: r.id, screens: a.id, clean: b.id, cleanRef: b.ref };
}

describe('a bill in more than one run', () => {
  it('can\'t go back into a run once another run has it, or has paid it', async () => {
    const w = await world(), { run, clean } = await two(w, { approve: false }), item = await itemOf(w, run, clean);
    await toggleRunItem(w.as('assistant'), run, item.id, false);
    const other = await proposeRun(w.as('assistant'), DAY, w.bank); expect(other.total).toBe(60_000);
    await expect(toggleRunItem(w.as('assistant'), run, item.id, true)).rejects.toThrow(new RegExp(`is in ${other.number}`));
    await approveRun(w.as('manager'), other.id);
    await expect(toggleRunItem(w.as('assistant'), run, item.id, true)).rejects.toThrow(new RegExp(`is in ${other.number}`));
    await releaseRun(w.as('assistant'), other.id);
    await expect(toggleRunItem(w.as('assistant'), run, item.id, true)).rejects.toThrow(/has been paid by PAY-\d+/);
    await approveRun(w.as('manager'), run); expect((await runFile(w.as('assistant'), run)).text).not.toMatch(/Brightway/);
    expect((await releaseRun(w.as('assistant'), run)).total).toBe(120_000); await ok(w);
  });
  it('can go back in while nothing has happened to it', async () => {
    const w = await world(), { run, clean } = await two(w, { approve: false }), item = await itemOf(w, run, clean);
    await toggleRunItem(w.as('assistant'), run, item.id, false); await toggleRunItem(w.as('assistant'), run, item.id, true);
    await approveRun(w.as('manager'), run); expect((await payList(w.as('assistant'), run)).lines).toHaveLength(2);
  });
  it('is looked at again when the run is approved', async () => {
    const w = await world(), { run, clean } = await two(w, { approve: false });
    await w.db.q("update ap_invoices set paid = gross, status = 'paid' where id = $1", [clean]);
    await expect(approveRun(w.as('manager'), run)).rejects.toThrow(/Brightway Cleaning Ltd.*has to come out of this run/);
  });
  it('is refused by the database as well', async () => {
    const w = await world(), { run, clean } = await two(w, { approve: false }), item = await itemOf(w, run, clean);
    await toggleRunItem(w.as('assistant'), run, item.id, false); const other = await proposeRun(w.as('assistant'), DAY, w.bank);
    const put = () => w.db.q('update payment_run_items set included = true where id = $1', [item.id]);
    await expect(put()).rejects.toThrow(/NB: .*another payment run/); await approveRun(w.as('manager'), other.id); await releaseRun(w.as('assistant'), other.id); await expect(put()).rejects.toThrow(/NB: .*not waiting to be paid/);
    const next = await world(), later = await two(next); const out = await itemOf(next, later.run, later.clean);
    await toggleRunItem(next.as('assistant'), later.run, out.id, false); await expect(next.db.q('update payment_run_items set included = true where id = $1', [out.id])).rejects.toThrow(/NB: .*has been approved/);
  });
});

describe('a bill in dispute', () => {
  it('comes out of a run that hasn\'t been approved, and the run says why', async () => {
    const w = await world(), { run, clean, cleanRef } = await two(w, { approve: false });
    expect(await setDispute(w.as('assistant'), clean, true, 'Never cleaned')).toMatch(/taken out of RUN-\d+/);
    expect((await itemOf(w, run, clean)).included).toBe(false); expect((await events(w, run)).at(-1)).toBe(`${cleanRef} taken out of RUN-00001 because it is in dispute`);
    await expect(toggleRunItem(w.as('assistant'), run, (await itemOf(w, run, clean)).id, true)).rejects.toThrow(/is in dispute/);
    await approveRun(w.as('manager'), run); expect((await payList(w.as('assistant'), run)).lines.map((l) => l.amount)).toEqual([120_000]);
  });
  it('comes out of an approved run that nobody has started to pay, which then pays less than was approved', async () => {
    const w = await world(), { run, clean } = await two(w);
    await setDispute(w.as('assistant'), clean, true, 'Never cleaned');
    expect((await payTask(w))[0]).toMatch(/^£1,200.00 to 1 supplier/); expect((await runFile(w.as('assistant'), run)).text).not.toMatch(/Brightway/);
    // Settling it doesn't put it back under an approval that was given without it.
    await setDispute(w.as('assistant'), clean, false); await expect(toggleRunItem(w.as('assistant'), run, (await itemOf(w, run, clean)).id, true)).rejects.toThrow(/has been approved/);
    expect((await proposeRun(w.as('assistant'), DAY, w.bank)).total).toBe(60_000);
  });
  it('ends a run that has nothing else in it', async () => {
    const w = await world(), b = await bill(w, w.supplier.clean, 60_000), r = await proposeRun(w.as('assistant'), DAY, w.bank); await approveRun(w.as('manager'), r.id);
    await setDispute(w.as('assistant'), b.id, true, 'Never cleaned'); expect(await statusOf(w, r.id)).toBe('cancelled'); expect(await payTask(w)).toEqual([]);
  });
  it('takes the supplier out altogether when only credits would be left', async () => {
    const w = await world(), b = await bill(w, w.supplier.clean, 60_000, { ref: 'BC-1' }); await bill(w, w.supplier.clean, 12_000, { kind: 'credit_note', ref: 'BC-1C', credits: 'BC-1' }); await bill(w, w.supplier.screens, 120_000);
    const r = await proposeRun(w.as('assistant'), DAY, w.bank); expect(r.total).toBe(168_000); await approveRun(w.as('manager'), r.id);
    await setDispute(w.as('assistant'), b.id, true, 'Never cleaned'); expect((await payList(w.as('assistant'), r.id)).lines.map((l) => [l.name, l.amount])).toEqual([['Northlight Displays Ltd', 120_000]]);
  });
  it('stays in a run that has gone to the bank, which can\'t be sent again, and what left is still recorded', async () => {
    const w = await world(), { run, clean } = await two(w); await runFile(w.as('assistant'), run);
    expect(await setDispute(w.as('assistant'), clean, true, 'Never cleaned')).toMatch(/A file has been made for RUN-\d+ with it in/);
    await expect(runFile(w.as('assistant'), run)).rejects.toThrow(/is in dispute/); await expect(payAtBank(w.as('assistant'), run, w.supplier.clean, 1)).rejects.toThrow(/is in dispute/);
    expect((await importStatement(w.as('assistant'), w.bank, [{ date: DAY, description: 'BULK PAYMENT', amount: -180_000 }])).matched).toBe(1);
    expect(await statusOf(w, run)).toBe('released'); await ok(w);
    // It was paid, so the question that is left is about getting it back.
    await setDispute(w.as('assistant'), clean, false); expect((await w.db.q('select status, disputed from ap_invoices where id = $1', [clean]))[0]).toEqual({ status: 'paid', disputed: false });
  });
});

describe('taking something out of an approved run', () => {
  it('only ever pays less than was approved', async () => {
    const w = await world(), a = await bill(w, w.supplier.clean, 60_000, { ref: 'BC-1' }), k = await bill(w, w.supplier.clean, 12_000, { kind: 'credit_note', ref: 'BC-1C', credits: 'BC-1' }); await bill(w, w.supplier.screens, 120_000);
    const r = await proposeRun(w.as('assistant'), DAY, w.bank); await approveRun(w.as('manager'), r.id);
    await expect(toggleRunItem(w.as('assistant'), r.id, (await itemOf(w, r.id, k.id)).id, false)).rejects.toThrow(/more than was approved/);
    await expect(toggleRunItem(w.as('holder'), r.id, (await itemOf(w, r.id, a.id)).id, false)).rejects.toThrow(/role/);
    await toggleRunItem(w.as('assistant'), r.id, (await itemOf(w, r.id, a.id)).id, false); expect((await releaseRun(w.as('assistant'), r.id)).total).toBe(120_000); await ok(w);
  });
  it('has to be told that a file isn\'t at the bank', async () => {
    const w = await world(), { run, clean } = await two(w), item = await itemOf(w, run, clean); await runFile(w.as('assistant'), run);
    await expect(toggleRunItem(w.as('assistant'), run, item.id, false)).rejects.toThrow(/A file has been made for RUN-\d+/); await toggleRunItem(w.as('assistant'), run, item.id, false, 1);
    expect((await runFile(w.as('assistant'), run)).text).not.toMatch(/Brightway/);
  });
  it('is too late once the supplier has been paid', async () => {
    const w = await world(), { run, clean } = await two(w), item = await itemOf(w, run, clean); await releaseRun(w.as('assistant'), run, {}, { suppliers: [w.supplier.clean] });
    await expect(toggleRunItem(w.as('assistant'), run, item.id, false)).rejects.toThrow(/has been paid from RUN-\d+/);
  });
});

describe('a run whose file has been made', () => {
  it('needs somebody to say that the file isn\'t at the bank before it is paid another way', async () => {
    bank().payments = []; const w = await world(), { run } = await two(w); await runFile(w.as('assistant'), run);
    await expect(payAtBank(w.as('assistant'), run, w.supplier.clean)).rejects.toThrow(/A file has been made for RUN-\d+, by assistant.*pay Brightway Cleaning Ltd twice/); expect(bank().payments).toEqual([]);
    // Whoever saw one file hasn't seen the second.
    await runFile(w.as('assistant'), run); await expect(payAtBank(w.as('assistant'), run, w.supplier.clean, 1)).rejects.toThrow(/2 files have been made/);
    await payAtBank(w.as('assistant'), run, w.supplier.clean, 2); expect(bank().payments).toHaveLength(1);
  });
  it('needs the same before it is cancelled, or finished without the rest', async () => {
    const w = await world(), { run } = await two(w); await runFile(w.as('assistant'), run);
    await expect(cancelRun(w.as('assistant'), run)).rejects.toThrow(/A file has been made for RUN-\d+/); expect(await statusOf(w, run)).toBe('approved');
    await releaseRun(w.as('assistant'), run, {}, { suppliers: [w.supplier.clean] }); await expect(finishRun(w.as('assistant'), run)).rejects.toThrow(/A file has been made for RUN-\d+/); await finishRun(w.as('assistant'), run, 1); expect(await statusOf(w, run)).toBe('released');
    const v = await world(), other = await two(v); await runFile(v.as('assistant'), other.run); await cancelRun(v.as('assistant'), other.run, 1); expect(await statusOf(v, other.run)).toBe('cancelled');
  });
});

describe('a payment that is stopped while it is being set up', () => {
  it('is called off at the bank as well, and nobody is given the page to agree it', async () => {
    bank().payments = []; const w = await world(), { run } = await two(w);
    bank().during = async () => { const [b] = await bankPayments(w.as('assistant'), run); await stopAtBank(w.as('assistant'), b.id); };
    await expect(payAtBank(w.as('assistant'), run, w.supplier.clean)).rejects.toThrow(/was stopped/);
    expect(bank().payments.map((p) => [p.status, p.reason])).toEqual([['failed', 'canceled']]); expect((await bankPayments(w.as('assistant'), run))[0].status).toBe('failed');
    await payAtBank(w.as('assistant'), run, w.supplier.clean); expect(bank().payments).toHaveLength(2);
  });
  it('gives both the same page when two people press the button at once', async () => {
    bank().payments = []; const w = await world(), { run } = await two(w); let other: Promise<string> | undefined;
    bank().during = async () => { other = payAtBank(w.as('assistant'), run, w.supplier.clean); await other; };
    const page = await payAtBank(w.as('assistant'), run, w.supplier.clean); expect(page).toBe(await other); expect(bank().payments).toHaveLength(1);
  });
});

describe('the account that was approved', () => {
  const moved = { name: 'Brightway Cleaning Ltd', email: 'accounts@clean.example', vatNumber: 'GB111222333', termsDays: 30, sortCode: '20-00-09', accountNumber: '99999999' };
  it('is the only one a run pays, even once a new one has been checked', async () => {
    const w = await world(), { run, clean } = await two(w);
    await saveSupplier(w.as('assistant'), moved, w.supplier.clean); await expect(payList(w.as('assistant'), run)).rejects.toThrow(/bank details changed/);
    await verifyBank(w.as('manager'), w.supplier.clean, 'Called them'); await expect(payList(w.as('assistant'), run)).rejects.toThrow(/bank details changed after RUN-\d+ was approved/); await expect(runFile(w.as('assistant'), run)).rejects.toThrow(/bank details changed/); await expect(payAtBank(w.as('assistant'), run, w.supplier.clean)).rejects.toThrow(/bank details changed/);
    // Everybody else can be paid, and the new account needs an approval of its own.
    await toggleRunItem(w.as('assistant'), run, (await itemOf(w, run, clean)).id, false); expect((await runFile(w.as('assistant'), run)).text).not.toMatch(/Brightway/);
    const next = await proposeRun(w.as('assistant'), DAY, w.bank); await approveRun(w.as('manager'), next.id); expect((await payList(w.as('assistant'), next.id)).lines).toMatchObject([{ sort_code: '200009', account: '99999999', amount: 60_000 }]);
  });
  it('is what a payment made before the change is recorded to, once somebody says so', async () => {
    const w = await world(), { run } = await two(w); await runFile(w.as('assistant'), run);
    await saveSupplier(w.as('assistant'), moved, w.supplier.clean); await expect(releaseRun(w.as('assistant'), run)).rejects.toThrow(/bank details changed.*20-00-00 ending 5678/);
    await releaseRun(w.as('assistant'), run, {}, { went: true }); expect((await w.db.q('select to_sort_code, to_account from payments where run_id = $1 and supplier_id = $2', [run, w.supplier.clean]))[0]).toEqual({ to_sort_code: '200000', to_account: '12345678' }); await ok(w);
  });
  it('can\'t be changed afterwards', async () => {
    const w = await world(), { run } = await two(w); await expect(w.db.q("update payment_run_payees set account = '99999999' where run_id = $1", [run])).rejects.toThrow(/NB: /); await expect(w.db.q('delete from payment_run_payees where run_id = $1', [run])).rejects.toThrow(/NB: /);
  });
});

describe('a payment and the bills it pays', () => {
  const agrees = async (w: World, day: string) => expect((await controlChecks(w.as('manager'), day)).filter((k) => k.difference)).toEqual([]);
  it('leaves a credit note that is dated later for a later run', async () => {
    const w = await world(); await bill(w, w.supplier.clean, 60_000, { ref: 'BC-1' }); const k = await bill(w, w.supplier.clean, 12_000, { kind: 'credit_note', ref: 'BC-1C', credits: 'BC-1', date: '2026-11-05' });
    expect((await eligibility(w.as('assistant'), DAY)).find((e) => e.id === k.id)?.reason).toBe('It is dated 5 Nov 2026, which is after the payment.');
    const r = await proposeRun(w.as('assistant'), DAY, w.bank, '2026-12-31'); expect(r.total).toBe(60_000); await approveRun(w.as('manager'), r.id); await releaseRun(w.as('assistant'), r.id);
    for (const d of ['2026-10-31', '2026-11-05', '2026-11-30']) await agrees(w, d); await ok(w);
  });
  it('can\'t be dated before them by somebody who mistypes the day', async () => {
    const w = await world(); await bill(w, w.supplier.clean, 60_000, { ref: 'BC-1', date: '2026-10-05' }); const r = await proposeRun(w.as('assistant'), DAY, w.bank); await approveRun(w.as('manager'), r.id);
    await expect(releaseRun(w.as('assistant'), r.id, {}, { date: '2026-09-14' })).rejects.toThrow(/BC-1 is dated 5 Oct 2026, so .*earliest/); await releaseRun(w.as('assistant'), r.id, {}, { date: '2026-10-05' });
    for (const d of ['2026-09-30', '2026-10-04', '2026-10-05']) await agrees(w, d); await ok(w);
  });
  it('is entered on the first day both are in the books when the bank paid it sooner', async () => {
    const w = await world(); await bill(w, w.supplier.clean, 60_000, { ref: 'BC-1', date: '2026-10-13' }); const r = await proposeRun(w.as('assistant'), DAY, w.bank); await approveRun(w.as('manager'), r.id);
    w.at(DAY); await w.db.q("update payment_runs set approved_at = '2026-10-12T09:00:00Z' where id = $1", [r.id]);
    expect((await importStatement(w.as('assistant'), w.bank, [{ date: '2026-10-12', description: `BRIGHTWAY CLEANING ${r.number}`, amount: -60_000 }])).matched).toBe(1);
    expect((await w.db.q('select p.date from payments p where p.run_id = $1', [r.id]))[0].date).toBe('2026-10-13'); for (const d of ['2026-10-12', '2026-10-13']) await agrees(w, d); await ok(w);
  });
});

describe('an approval limit', () => {
  it('of nothing means that nothing can be approved alone', async () => {
    const w = await world(), i = await captureInvoice(w.as('assistant'), { supplierId: w.supplier.clean, supplierRef: 'BIG-1', invoiceDate: '2026-10-12', departmentId: w.dept('IT'), lines: [{ description: 'New roof', qty: 1, unitPrice: 5_000_000, taxCode: 'S', accountId: w.acc('7100') }] });
    await decideInvoice({ ...w.as('holder'), approvalLimit: 0 }, i.id, true);
    expect((await w.db.q('select status, hold_reason from ap_invoices where id = $1', [i.id]))[0]).toEqual({ status: 'approval', hold_reason: 'Approved by holder. Above their limit, so finance approves as well.' });
    await decideInvoice(w.as('manager'), i.id, true); expect((await w.db.q('select status from ap_invoices where id = $1', [i.id]))[0].status).toBe('posted'); await ok(w);
  });
});

describe('a pay run that people have been paid from', () => {
  async function pay(): Promise<{ w: World; id: string; ann: string; bea: string }> {
    const w = await world({ today: '2026-10-20' }), s = await startPayroll(w, '2026-10-01', { eachPerson: true }), ann = await addStaff(w, s, 'Ann'), bea = await addStaff(w, s, 'Bea'), id = await payMonth(w, s, '2026-10-20');
    w.at('2026-10-28'); return { w, id, ann, bea };
  }
  it('can\'t be cancelled when some of them have, until the money is back or was never sent', async () => {
    const { w, id, ann } = await pay(); await recordPaid(w.as('accountant'), id, { date: '2026-10-28', employeeIds: [ann] });
    await expect(cancelPay(w.as('manager'), id, 'Wrong hours')).rejects.toThrow(/Some of PYR-\d+ has been paid/); await expect(w.db.q("update pay_runs set status = 'cancelled' where id = $1", [id])).rejects.toThrow(/NB: .*has been paid/);
    await returnPay(w.as('accountant'), id, { employeeId: ann, date: '2026-10-28', why: 'Account closed' }); await cancelPay(w.as('manager'), id, 'Wrong hours'); await ok(w);
  });
  it('can be cancelled once a record of payment has been taken back', async () => {
    const { w, id, ann } = await pay(); await recordPaid(w.as('accountant'), id, { date: '2026-10-28', employeeIds: [ann] }); await undoPaid(w.as('manager'), id, 'Never sent'); await cancelPay(w.as('manager'), id, 'Wrong hours'); await ok(w);
  });
  it('has to be told that a file isn\'t at the bank', async () => {
    const { w, id } = await pay(); await wageFile(w.as('accountant'), id);
    await expect(cancelPay(w.as('manager'), id, 'Wrong hours')).rejects.toThrow(/A file has been made for PYR-\d+/); await cancelPay(w.as('manager'), id, 'Wrong hours', 1);
    const again = await prepareRun(w.as('accountant'), (await w.db.q('select schedule_id from pay_runs where id = $1', [id]))[0].schedule_id); expect(again).toBeTruthy();
  });
  it('gives its file only to people who pay', async () => {
    const { w, id } = await pay(); await expect(wageFile(w.as('auditor'), id)).rejects.toThrow(/role/); await expect(wageFile(w.as('ceo'), id)).rejects.toThrow(/role/); expect((await w.db.q('select files from pay_runs where id = $1', [id]))[0].files).toBe(0);
  });
});
