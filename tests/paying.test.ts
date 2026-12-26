import { createPublicKey, generateKeyPairSync, verify } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { settings, standIns } from './stand-in';
import { type World, invariants, world } from './world';
import { addStaff, payMonth, startPayroll } from './payroll-world';
import { signature } from '@/server/connect/bank-pay';
import type { PracticePay } from '@/server/connect/practice/bank-pay';
import { sweep } from '@/server/domain/automation';
import { autoMatch, bankAccounts, importStatement, reconcile } from '@/server/domain/banking';
import { approveRun, cancelRun, captureInvoice, decideInvoice, finishRun, proposeRun, releaseRun, saveSupplier, undoPayment, verifyBank } from '@/server/domain/payables';
import { backFromBank, bankPayments, filePlan, followPayments, payAtBank, paysClosed, runFile, stopAtBank, wageFile, wagePlan } from '@/server/domain/paying';
import { trail } from '@/server/domain/trail';
import { saveBank } from '@/server/org';

const DAY = '2026-10-14', keys = generateKeyPairSync('ec', { namedCurve: 'secp521r1' }), PEM = keys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
let near: Awaited<ReturnType<typeof standIns>>, back: () => void;
beforeAll(async () => { near = await standIns({ bank_pay: { payments: [] } satisfies PracticePay }, DAY); back = settings({ NEWBOOKS_STAND_IN: near.url, NEWBOOKS_URL: 'https://books.example', TRUELAYER_CLIENT_ID: 'our-id', TRUELAYER_CLIENT_SECRET: 'our-secret', TRUELAYER_SIGNING_KEY: PEM.replace(/\n/g, '\\n'), TRUELAYER_SIGNING_KID: 'our-kid' }); });
afterAll(async () => { back(); await near.close(); });
const bank = (): PracticePay => near.state.bank_pay, ok = async (w: World) => expect(await invariants(w)).toEqual({ ok: true, why: [] });
const PAID = { screens: 120_000, clean: 60_000, small: 25_000 } as const;
let ref = 0;
const bill = async (w: World, supplier: string, gross: number) => {
  const net = supplier === w.supplier.small ? gross : gross / 1.2, i = await captureInvoice(w.as('assistant'), { kind: 'invoice', supplierId: supplier, supplierRef: `B-${++ref}`, invoiceDate: '2026-09-10', dueDate: '2026-10-10', lines: [{ description: 'Work done', qty: 1, unitPrice: net, taxCode: supplier === w.supplier.small ? 'O' : 'S', accountId: w.acc('7040'), departmentId: w.dept('OPS') }], source: 'manual' });
  if (i.status !== 'posted') await decideInvoice({ ...w.as('director'), approvalLimit: 1e12 }, i.id, true, '');
};
/** Three suppliers owed, in a run that has been approved. */
async function run(w: World, o: { approve?: boolean } = {}): Promise<{ id: string; number: string }> {
  for (const [k, n] of Object.entries(PAID)) await bill(w, w.supplier[k], n);
  const r = await proposeRun(w.as('assistant'), DAY, w.bank);
  if (o.approve !== false) await approveRun(w.as('manager'), r.id);
  return (await w.db.q('select id, number from payment_runs where id = $1', [r.id]))[0];
}
const status = async (w: World, id: string) => (await w.db.q('select status from payment_runs where id = $1', [id]))[0].status, tasks = (w: World) => w.db.q<{ title: string; detail: string }>("select title, detail from tasks where org_id = $1 and kind = 'pay_run' and status = 'open'", [w.org.id]);
const payments = (w: World, id: string) => w.db.q<{ id: string; number: string; amount: number; journal_id: string; supplier_id: string; date: string; cancelled_on: string | null; to_account: string }>('select p.* from payments p where p.run_id = $1 order by p.amount desc', [id]);
const say = async (w: World, id: string) => (await w.db.q("select summary from audit_log where org_id = $1 and entity_id = $2 order by at, id", [w.org.id, id])).map((x) => x.summary);

describe('recording a run', () => {
  it('asks somebody to pay it once it is approved, and stops asking once it has been paid', async () => {
    const w = await world(), r = await run(w, { approve: false });
    expect(await tasks(w)).toEqual([]);
    await approveRun(w.as('manager'), r.id);
    expect(await tasks(w)).toEqual([{ title: `Pay ${r.number}`, detail: '£2,050.00 to 3 suppliers from Current account, to pay on 14 Oct 2026.' }]);
    await releaseRun(w.as('assistant'), r.id);
    expect(await tasks(w)).toEqual([]);
    expect(new Set((await payments(w, r.id)).map((p) => p.journal_id)).size).toBe(3); await ok(w);
  });
  it('records some suppliers and leaves the rest to pay', async () => {
    const w = await world(), r = await run(w), one = await releaseRun(w.as('assistant'), r.id, {}, { suppliers: [w.supplier.clean], date: '2026-10-13' });
    expect(one).toMatchObject({ total: 60_000, left: 2, entries: [{ suppliers: [w.supplier.clean], amount: 60_000 }] });
    expect(await status(w, r.id)).toBe('approved'); expect((await tasks(w))[0].detail).toMatch(/^£1,450.00 to 2 suppliers/); await ok(w);
    expect((await payments(w, r.id)).map((p) => [p.amount, p.date])).toEqual([[60_000, '2026-10-13']]);
    await expect(cancelRun(w.as('assistant'), r.id)).rejects.toThrow(/Some of RUN-\d+ has been paid/);
    await expect(releaseRun(w.as('assistant'), r.id, {}, { suppliers: [w.supplier.clean] })).rejects.toThrow(/Choose who was paid/);
    // The file that comes next only has the two who are left.
    expect((await runFile(w.as('assistant'), r.id)).text).not.toMatch(/Brightway/);
    // That file may be at the bank, so whoever leaves them out has to have been told about it.
    await expect(finishRun(w.as('assistant'), r.id)).rejects.toThrow(/A file has been made for RUN-\d+.*will still be paid/);
    expect(await finishRun(w.as('assistant'), r.id, 1)).toBe(2);
    expect(await status(w, r.id)).toBe('released'); expect(await tasks(w)).toEqual([]);
    // What was left out is owed, and goes into the next run.
    const next = await proposeRun(w.as('assistant'), DAY, w.bank); await approveRun(w.as('manager'), next.id);
    expect((await releaseRun(w.as('assistant'), next.id)).total).toBe(145_000); await ok(w);
  });
  it('doesn\'t finish a run that nobody has been paid from', async () => {
    const w = await world(), r = await run(w);
    await expect(finishRun(w.as('assistant'), r.id)).rejects.toThrow(/Cancel it instead/); await cancelRun(w.as('assistant'), r.id); expect(await tasks(w)).toEqual([]);
  });
  it('makes one entry for a run that left the bank as one amount, and matches it to that line', async () => {
    const w = await world(), r = await run(w), p = await releaseRun(w.as('assistant'), r.id, {}, { asOne: true });
    expect(p.entries).toHaveLength(1); expect(p.entries[0].amount).toBe(205_000); expect(new Set((await payments(w, r.id)).map((x) => x.journal_id))).toEqual(new Set([p.entries[0].id])); await ok(w);
    expect((await importStatement(w.as('assistant'), w.bank, [{ date: DAY, description: `BULK ${r.number}`, amount: -205_000 }])).matched).toBe(1);
    expect((await reconcile(w.as('manager'), w.bank, DAY)).difference).toBe(0);
    const t = await trail(w.as('manager'), 'journal', p.entries[0].id);
    expect(t.slips.filter((s) => s.stage === 'payment')[0].amount).toBe(120_000); expect(t.slips.find((s) => s.stage === 'bank')?.state).toBe('done');
  });
  it('takes one payment out of a shared entry when the bank sends it back', async () => {
    const w = await world(), r = await run(w); await releaseRun(w.as('assistant'), r.id, {}, { asOne: true });
    await importStatement(w.as('assistant'), w.bank, [{ date: DAY, description: r.number, amount: -205_000 }]);
    const p = (await payments(w, r.id)).find((x) => x.supplier_id === w.supplier.clean)!;
    await expect(undoPayment(w.as('manager'), p.id, { reason: 'x', date: DAY, returned: false })).rejects.toThrow(/on the bank statement/);
    await undoPayment(w.as('manager'), p.id, { reason: 'Account closed', date: DAY, returned: true }); await ok(w);
    expect((await importStatement(w.as('assistant'), w.bank, [{ date: DAY, description: 'RETURNED BRIGHTWAY CLEANING', amount: 60_000 }])).matched).toBe(1);
    expect((await reconcile(w.as('manager'), w.bank, DAY)).difference).toBe(0);
  });
  it('makes a shared entry again when one payment in it was never made', async () => {
    const w = await world(), r = await run(w); await releaseRun(w.as('assistant'), r.id, {}, { asOne: true });
    const was = await payments(w, r.id), p = was.find((x) => x.supplier_id === w.supplier.small)!;
    await undoPayment(w.as('manager'), p.id, { reason: 'Left off the file', date: DAY, returned: false }); await ok(w);
    const now = (await payments(w, r.id)).filter((x) => !x.cancelled_on);
    expect(new Set(now.map((x) => x.journal_id)).size).toBe(1); expect(now[0].journal_id).not.toBe(was[0].journal_id);
    expect((await importStatement(w.as('assistant'), w.bank, [{ date: DAY, description: 'BULK PAYMENT', amount: -180_000 }])).matched).toBe(1); await ok(w);
  });
  it('doesn\'t pay somebody again under an approval that has been used', async () => {
    const w = await world(), r = await run(w); await releaseRun(w.as('assistant'), r.id, {}, { suppliers: [w.supplier.clean] });
    await undoPayment(w.as('manager'), (await payments(w, r.id))[0].id, { reason: 'Never made', date: DAY, returned: false });
    expect((await releaseRun(w.as('assistant'), r.id)).total).toBe(145_000); await ok(w);
  });
});

describe('the bank statement recording a run', () => {
  it('records the whole run from one line', async () => {
    const w = await world(), r = await run(w);
    expect((await importStatement(w.as('assistant'), w.bank, [{ date: DAY, description: 'BULK PAYMENT 0012', amount: -205_000 }])).matched).toBe(1);
    expect(await status(w, r.id)).toBe('released'); expect(await tasks(w)).toEqual([]); await ok(w);
    expect((await w.db.q('select match_note from bank_transactions where org_id = $1', [w.org.id]))[0].match_note).toBe(`paid as ${r.number}`);
  });
  it('records each supplier from their own line, and leaves whoever isn\'t there', async () => {
    const w = await world(), r = await run(w);
    expect((await importStatement(w.as('assistant'), w.bank, [{ date: DAY, description: 'FASTER PAYMENT NORTHLIGHT DISPLAYS', amount: -120_000 }, { date: DAY, description: `FP ${r.number}`, amount: -60_000 }])).matched).toBe(2);
    expect(await status(w, r.id)).toBe('approved'); expect((await tasks(w))[0].detail).toMatch(/^£250.00 to 1 supplier/); await ok(w);
  });
  it('doesn\'t guess', async () => {
    const w = await world(), r = await run(w), line = async (date: string, description: string, amount: number) => (await importStatement(w.as('assistant'), w.bank, [{ date, description, amount }])).matched;
    // The right amount, with nobody named, somebody else named, or before anybody approved it.
    expect(await line(DAY, 'CARD PAYMENT', -60_000)).toBe(0); expect(await line(DAY, 'NORTHLIGHT DISPLAYS', -60_000)).toBe(0); expect(await line('2026-10-01', 'BULK PAYMENT', -205_000)).toBe(0); expect(await line(DAY, 'NORTHLIGHT DISPLAYS', -205_000)).toBe(0);
    expect(await status(w, r.id)).toBe('approved');
  });
  it('leaves a run alone when a supplier\'s bank details have changed since', async () => {
    const w = await world(), r = await run(w); await w.db.q('update suppliers set bank_verified = false where id = $1', [w.supplier.clean]);
    expect((await importStatement(w.as('assistant'), w.bank, [{ date: DAY, description: 'BULK', amount: -205_000 }])).matched).toBe(0); expect(await status(w, r.id)).toBe('approved'); await ok(w);
  });
});

describe('files for the bank', () => {
  const pays = async (w: World, file: string, o: { asOne?: boolean; su?: string } = {}) => saveBank(w.as('manager'), w.bank, { name: 'Current account', sortCode: '30-00-01', accountNumber: '87654321', pays: { file, asOne: !!o.asOne, serviceUser: o.su ?? '' } });
  it('gives the plain list until somebody says which file the bank takes', async () => {
    const w = await world(), r = await run(w), f = await runFile(w.as('assistant'), r.id);
    expect(f.name).toBe(`${r.number} payments.csv`); expect(f.text).toMatch(/Brightway Cleaning Ltd,20-00-00,12345678,600.00/);
    expect(await filePlan(w.as('assistant'), r.id)).toMatchObject({ layout: 'list', files: 1, filedBy: 'assistant' });
  });
  it('checks how a bank account pays', async () => {
    const w = await world();
    await expect(pays(w, 'barclays')).rejects.toThrow(/Choose which file/); await expect(pays(w, 'bacs')).rejects.toThrow(/service user number/); await expect(pays(w, 'natwest', { su: '12' })).rejects.toThrow(/six digits/);
    await expect(saveBank(w.as('manager'), w.bank, { name: 'x', sortCode: '', accountNumber: '', pays: { file: 'natwest', asOne: false, serviceUser: '' } })).rejects.toThrow(/sort code/);
    await pays(w, 'bacs', { su: '123456' }); expect((await bankAccounts(w.as('manager')))[0]).toMatchObject({ pay_file: 'bacs', pay_as_one: true, service_user: '123456' });
    // Saving the name alone leaves it as it was.
    await saveBank(w.as('manager'), w.bank, { name: 'Main', sortCode: '30-00-01', accountNumber: '87654321' }); expect((await bankAccounts(w.as('manager')))[0].pay_file).toBe('bacs');
  });
  it('makes the bank\'s own file, says when one was made before, and expects what it says on the statement', async () => {
    const w = await world(), r = await run(w); await pays(w, 'natwest', { asOne: true });
    const a = await runFile(w.as('assistant'), r.id), b = await runFile(w.as('assistant'), r.id);
    expect(a.name).not.toBe(b.name); expect(a.asOne).toBe(true);
    expect(await filePlan(w.as('assistant'), r.id)).toMatchObject({ layout: 'natwest', files: 2, asOne: true, why: null });
    expect((await say(w, r.id)).filter((s) => /downloaded/.test(s))).toEqual([expect.stringMatching(/downloaded: 3 payments, £2,050.00/), expect.stringMatching(/downloaded, which has been done before/)]);
    // Recorded without anybody saying how, it is one amount.
    expect((await releaseRun(w.as('assistant'), r.id)).entries).toHaveLength(1);
    // Afterwards it is only a record.
    expect((await runFile(w.as('assistant'), r.id)).name).toMatch(/payments\.csv$/); expect((await w.db.q('select files from payment_runs where id = $1', [r.id]))[0].files).toBe(2);
  });
  it('falls back to the list, and says why, when the file can\'t carry a payment', async () => {
    const w = await world(); await pays(w, 'natwest');
    const id = await saveSupplier(w.as('assistant'), { name: 'Big Works Ltd', email: 'a@big.example', vatNumber: '', termsDays: 30, sortCode: '20-00-00', accountNumber: '12345678' }); await verifyBank(w.as('manager'), id, 'Called');
    w.supplier.small = id; await bill(w, id, 100_000_100);
    const r = await proposeRun(w.as('assistant'), DAY, w.bank); await approveRun({ ...w.as('ceo'), approvalLimit: 1e12 }, r.id);
    expect((await filePlan(w.as('assistant'), r.id))).toMatchObject({ layout: 'list', why: expect.stringMatching(/Big Works Ltd is to be paid more than £1,000,000/) });
  });
  it('is only for people who pay or approve', async () => { const w = await world(), r = await run(w); await expect(runFile(w.as('holder'), r.id)).rejects.toThrow(/role/); });
  it('makes a file of pay, and the statement records the people who were in it', async () => {
    const w = await world({ today: '2026-10-20' }), s = await startPayroll(w, '2026-10-01', { eachPerson: true });
    await addStaff(w, s, 'Ann'); await addStaff(w, s, 'Bea', { bank: null }); const id = await payMonth(w, s, '2026-10-20');
    await pays(w, 'santander', { asOne: true });
    expect(await wagePlan(w.as('accountant'), id)).toMatchObject({ layout: 'santander', files: 0 });
    const f = await wageFile(w.as('accountant'), id);
    expect(f.text).toMatch(/Ann/i); expect(f.text).not.toMatch(/Bea/i);
    await expect(wageFile(w.as('assistant'), id)).rejects.toThrow(/role/);
    expect(await wagePlan(w.as('accountant'), id)).toMatchObject({ files: 1, filedBy: 'accountant' });
    const ann = (await w.db.q("select s.net from payslips s join employees e on e.id = s.employee_id where s.run_id = $1 and e.first_names = 'Ann'", [id]))[0].net;
    w.at('2026-10-28'); expect((await importStatement(w.as('assistant'), w.bank, [{ date: '2026-10-28', description: 'SALARIES', amount: -ann }])).matched).toBe(1);
    expect((await w.db.q('select e.first_names, p.amount from pay_payments p join employees e on e.id = p.employee_id where p.run_id = $1', [id]))).toEqual([{ first_names: 'Ann', amount: ann }]); await ok(w);
  });
});

describe('agreeing a payment at the bank', () => {
  /** Answers on the bank's page, as the person would. Gives back what they are sent home with. */
  const answer = async (page: string, say = 'yes', from?: { sort: string; account: string }) => Object.fromEntries(new URL((await fetch(`${page}&answer=${say}${from ? `&sort=${from.sort}&account=${from.account}` : ''}`, { redirect: 'manual' })).headers.get('location')!).searchParams);
  const clear = () => { const b = bank(); b.payments = []; delete b.next; delete b.slow; delete b.quiet; near.seen.length = 0; };
  it('says what whoever runs the server still has to set', async () => {
    const w = await world(), put = settings({ NEWBOOKS_STAND_IN: '', NEWBOOKS_URL: '', TRUELAYER_CLIENT_ID: '', TRUELAYER_CLIENT_SECRET: '', TRUELAYER_SIGNING_KEY: '', TRUELAYER_SIGNING_KID: '' });
    try { expect(paysClosed(w.as('assistant'))).toMatch(/TRUELAYER_CLIENT_ID, TRUELAYER_CLIENT_SECRET, NEWBOOKS_URL, TRUELAYER_SIGNING_KEY and TRUELAYER_SIGNING_KID/); } finally { put(); }
  });
  it('sends exactly what was approved, signed, and records it once the bank has paid', async () => {
    clear(); const w = await world(), r = await run(w), page = await payAtBank(w.as('assistant'), r.id, w.supplier.clean);
    const sent = near.seen.find((s) => s.path === '/bank_pay/api/v3/payments')!, body = JSON.parse(sent.body);
    expect(body).toMatchObject({ amount_in_minor: 60_000, currency: 'GBP', payment_method: { beneficiary: { account_holder_name: 'Brightway Cleaning Ltd', account_identifier: { sort_code: '200000', account_number: '12345678' }, reference: r.number } }, user: { name: 'assistant' }, hosted_page: { return_uri: 'https://books.example/api/connect/back' } });
    // The signature is over the real path, the key and every letter of the body.
    const [head, , sig] = sent.headers['tl-signature'].split('.');
    expect(JSON.parse(Buffer.from(head, 'base64url').toString())).toEqual({ alg: 'ES512', kid: 'our-kid', tl_version: '2', tl_headers: 'Idempotency-Key' });
    expect(verify('sha512', Buffer.from(`${head}.${Buffer.from(`POST /v3/payments\nIdempotency-Key: ${sent.headers['idempotency-key']}\n${sent.body}`).toString('base64url')}`), { key: createPublicKey(PEM), dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url'))).toBe(true);
    // While it is with the bank it can't be paid any other way.
    await expect(releaseRun(w.as('assistant'), r.id)).rejects.toThrow(/still with the bank/); await expect(runFile(w.as('assistant'), r.id)).rejects.toThrow(/pay it twice/); await expect(payAtBank(w.as('assistant'), r.id, w.supplier.clean)).rejects.toThrow(/waiting to be agreed/); await expect(cancelRun(w.as('assistant'), r.id)).rejects.toThrow(/still with the bank/);
    const home = await answer(page), said = await backFromBank(w.as('assistant'), home.payment_id);
    expect(said).toEqual({ runId: r.id, said: 'The bank has paid Brightway Cleaning Ltd £600.00, and it has been recorded.' });
    expect((await payments(w, r.id)).map((p) => [p.amount, p.to_account])).toEqual([[60_000, '12345678']]); expect(await status(w, r.id)).toBe('approved'); await ok(w);
    await backFromBank(w.as('assistant'), home.payment_id); expect(await payments(w, r.id)).toHaveLength(1);
    // The line on the statement belongs to the payment that is already recorded.
    expect((await importStatement(w.as('assistant'), w.bank, [{ date: DAY, description: `FP BRIGHTWAY CLEANING ${r.number}`, amount: -60_000 }])).matched).toBe(1); expect(await payments(w, r.id)).toHaveLength(1);
  });
  it('asks again with the same words when an answer is lost, and never makes a second payment', async () => {
    clear(); const w = await world(), r = await run(w); bank().next = 'lost';
    const page = await payAtBank(w.as('assistant'), r.id, w.supplier.clean), asked = near.seen.filter((s) => s.path === '/bank_pay/api/v3/payments');
    expect(asked).toHaveLength(2); expect(asked[0].body).toBe(asked[1].body); expect(asked[0].headers['idempotency-key']).toBe(asked[1].headers['idempotency-key']); expect(bank().payments).toHaveLength(1); await answer(page);
    // The same after nothing came back at all, and somebody pressed the button again.
    const other = near.url; process.env.NEWBOOKS_STAND_IN = 'http://127.0.0.1:9';
    try { await expect(payAtBank(w.as('assistant'), r.id, w.supplier.small)).rejects.toThrow(/couldn't be reached/); } finally { process.env.NEWBOOKS_STAND_IN = other; }
    expect((await bankPayments(w.as('assistant'), r.id)).find((b) => b.supplier_id === w.supplier.small)?.status).toBe('asking');
    await payAtBank(w.as('assistant'), r.id, w.supplier.small); expect(await w.db.q('select 1 from bank_payments where run_id = $1', [r.id])).toHaveLength(2);
  });
  it('lets a refusal be tried again, and says what was wrong', async () => {
    clear(); const w = await world(), r = await run(w); bank().next = 'refused';
    await expect(payAtBank(w.as('assistant'), r.id, w.supplier.clean)).rejects.toThrow(/doesn't accept this server/); expect((await bankPayments(w.as('assistant'), r.id))[0].status).toBe('failed');
    await payAtBank(w.as('assistant'), r.id, w.supplier.clean); expect(bank().payments).toHaveLength(1);
  });
  it('tells somebody when the bank turns it down, and not when they called it off themselves', async () => {
    clear(); const w = await world(), r = await run(w);
    const a = await answer(await payAtBank(w.as('assistant'), r.id, w.supplier.clean), 'no'); expect((await backFromBank(w.as('assistant'), a.payment_id)).said).toBe('The payment to Brightway Cleaning Ltd wasn\'t made. It was called off.'); expect((await tasks(w))[0].detail).not.toMatch(/didn't go through/);
    const b = await answer(await payAtBank(w.as('assistant'), r.id, w.supplier.clean), 'funds'); await backFromBank(w.as('assistant'), b.payment_id); expect((await tasks(w))[0].detail).toMatch(/^The payment to Brightway Cleaning Ltd didn't go through. There wasn't enough in the account./); expect(await payments(w, r.id)).toEqual([]);
  });
  it('stops one that nobody has agreed, and not one the bank has', async () => {
    clear(); const w = await world(), r = await run(w); bank().slow = true;
    const page = await payAtBank(w.as('assistant'), r.id, w.supplier.clean), [b] = await bankPayments(w.as('assistant'), r.id);
    expect((await stopAtBank(w.as('assistant'), b.id)).said).toMatch(/has been stopped/); await answer(page); expect(bank().payments[0].status).toBe('failed');
    const next = await answer(await payAtBank(w.as('assistant'), r.id, w.supplier.clean)); expect((await backFromBank(w.as('assistant'), next.payment_id)).said).toMatch(/You agreed the payment/);
    await expect(stopAtBank(w.as('assistant'), (await bankPayments(w.as('assistant'), r.id))[0].id)).rejects.toThrow(/already has the payment/);
    // The daily round finds out that it was made.
    Object.assign(bank().payments[1], { status: 'executed', done: `${DAY}T12:00:00Z` }); await sweep(w.as('system')); expect(await payments(w, r.id)).toHaveLength(1); await ok(w);
  });
  it('records it from the account that really paid, and to the account it really went to', async () => {
    clear(); const w = await world(), r = await run(w), other = await saveBank(w.as('manager'), null, { name: 'Second account', sortCode: '30-00-02', accountNumber: '11110000' });
    const page = await payAtBank(w.as('assistant'), r.id, w.supplier.clean);
    // The supplier's details change while the person is at the bank. The money went to the ones that were approved.
    await saveSupplier(w.as('assistant'), { name: 'Brightway Cleaning Ltd', email: 'accounts@clean.example', vatNumber: 'GB111222333', termsDays: 30, sortCode: '20-00-09', accountNumber: '99999999' }, w.supplier.clean);
    await backFromBank(w.as('assistant'), (await answer(page, 'yes', { sort: '300002', account: '11110000' })).payment_id);
    const [p] = await payments(w, r.id); expect(p.to_account).toBe('12345678');
    expect((await w.db.q('select b.id from bank_accounts b join journal_lines l on l.account_id = b.account_id where l.journal_id = $1', [p.journal_id]))[0].id).toBe(other); await ok(w);
  });
  it('waits for the day, and only takes what this way can carry', async () => {
    clear(); const w = await world(), r = await run(w, { approve: false }); await expect(payAtBank(w.as('assistant'), r.id, w.supplier.clean)).rejects.toThrow(/has to be approved/); await approveRun(w.as('manager'), r.id);
    await w.db.q("update payment_runs set pay_date = '2026-10-20' where id = $1", [r.id]); await expect(payAtBank(w.as('assistant'), r.id, w.supplier.clean)).rejects.toThrow(/Come back then/);
    await expect(payAtBank(w.as('holder'), r.id, w.supplier.clean)).rejects.toThrow(/role/); expect(near.seen).toEqual([]);
  });
  it('keeps organisations apart', async () => {
    clear(); const w = await world(), r = await run(w), page = await payAtBank(w.as('assistant'), r.id, w.supplier.clean), other = await world({ db: w.db, name: 'Other Ltd' });
    await expect(backFromBank(other.as('assistant'), (await answer(page)).payment_id)).rejects.toThrow(/another organisation/); expect(await followPayments(other.as('assistant'))).toEqual([]);
  });
  it('signs the way TrueLayer reads it when there is no body', () => {
    const s = signature(PEM, 'k', 'POST', '/v3/payments/x/actions/cancel', 'key', '').split('.'); expect(s[1]).toBe('');
    expect(verify('sha512', Buffer.from(`${s[0]}.${Buffer.from('POST /v3/payments/x/actions/cancel\nIdempotency-Key: key\n').toString('base64url')}`), { key: createPublicKey(PEM), dsaEncoding: 'ieee-p1363' }, Buffer.from(s[2], 'base64url'))).toBe(true);
  });
});
