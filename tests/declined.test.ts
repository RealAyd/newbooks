import { mkdtemp, readdir, copyFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { World, invariants, world } from './world';
import { heard, letGo } from '@/server/core';
import { earlier } from '@/server/domain/again';
import { asSystem } from '@/server/context';
import { mine } from '@/components/work';
import { migrate, openPglite, openPostgres } from '@/server/db/client';
import { decideTransfer, position, requestTransfer, withdrawTransfer } from '@/server/domain/budgets';
import { assessBursary, costsOf, decideBursary, withdrawBursary } from '@/server/domain/education';
import { attach, docsFor } from '@/server/domain/documents';
import { decideJournal, post, submitJournal } from '@/server/domain/ledger';
import { deliver } from '@/server/domain/mail';
import { approveRun, captureInvoice, decideInvoice, declineRun, declinedBefore, eligibility, explain, proposeRun, refuseBank, rejectInvoice, saveSupplier, setDispute, verifyBank } from '@/server/domain/payables';
import { closeOrder, createRequisition, decideRequisition, withdraw } from '@/server/domain/purchasing';
import { trail } from '@/server/domain/trail';
import { saveSettings, updateMember } from '@/server/org';
import { run } from '@/server/reports';
import { dayOf } from '@/lib/dates';

const open = (w: World, id: string) => w.db.q('select kind, title, detail, assignee_id from tasks where entity_id = $1 and status = \'open\' order by kind', [id]);
const closed = (w: World, id: string) => w.db.q('select kind, status from tasks where entity_id = $1 and status <> \'open\' order by kind, done_at', [id]);

describe('budget transfers that are turned down', () => {
  let w: World;
  const ask = (amount: number, o: object = {}, who = 'holder') => requestTransfer(w.as(who), { amount, reason: 'More licences', fromAccount: w.acc('7100'), fromDepartment: w.dept('IT'), toAccount: w.acc('7110'), toDepartment: w.dept('IT'), ...o });
  const row = async (id: string) => (await w.db.q('select * from budget_transfers where id = $1', [id]))[0];
  beforeAll(async () => { w = await world(); });
  afterAll(() => w.db.close());

  it('says why to whoever asked, who can change it and ask again', async () => {
    const id = await ask(100_000), t = await row(id);
    await expect(decideTransfer(w.as('manager'), id, false, ' ')).rejects.toThrow(/Say why/); await expect(decideTransfer(w.as('holder'), id, false, 'No')).rejects.toThrow(/role/); expect((await row(id)).status).toBe('requested');
    await decideTransfer(w.as('manager'), id, false, 'Half would do');
    expect(await open(w, id)).toEqual([{ kind: 'turned_down', title: `${t.number} was turned down: moving £1,000.00 between budgets`, detail: 'manager: Half would do', assignee_id: w.as('holder').userId }]);
    // Nothing moved.
    expect((await position(w.as('manager'), w.acc('7100'), w.dept('IT'), '2026-10-14')).budget).toBe(2_400_000);
    await expect(ask(50_000, { replaces: id }, 'accountant')).rejects.toThrow(/Only the person who asked/);
    const again = await ask(50_000, { replaces: id }); expect(await open(w, id)).toEqual([]); expect(await closed(w, id)).toEqual([{ kind: 'approve_transfer', status: 'done' }, { kind: 'turned_down', status: 'done' }]);
    const next = (await row(again)).number; await expect(ask(50_000, { replaces: id })).rejects.toThrow(`${t.number} has already been asked for again, as ${next}.`);
    await decideTransfer(w.as('manager'), again, true); expect((await position(w.as('manager'), w.acc('7100'), w.dept('IT'), '2026-10-14')).budget).toBe(2_350_000);
    await expect(ask(1_000, { replaces: again })).rejects.toThrow(/was approved, so the money has already moved/); await expect(decideTransfer(w.as('manager'), id, true)).rejects.toThrow(/already been decided/);
  });
  it('can be taken back or changed until somebody decides', async () => {
    const a = await ask(10_000), b = await ask(20_000);
    await expect(withdrawTransfer(w.as('manager'), a)).rejects.toThrow(/Only the person who asked/); await expect(withdrawTransfer(w.as('staff'), a)).rejects.toThrow(/role/);
    await withdrawTransfer(w.as('holder'), a); expect((await row(a)).status).toBe('withdrawn'); expect(await closed(w, a)).toEqual([{ kind: 'approve_transfer', status: 'cancelled' }]);
    await expect(withdrawTransfer(w.as('holder'), a)).rejects.toThrow(/already been decided/); await expect(decideTransfer(w.as('manager'), a, true)).rejects.toThrow(/already been withdrawn/);
    const c = await ask(25_000, { replaces: b }); expect([(await row(b)).status, (await row(c)).status]).toEqual(['withdrawn', 'requested']);
    const { result } = await run(w.as('auditor'), 'budget-transfers'); expect(result.rows.map((r) => r.cells.status)).toEqual(expect.arrayContaining(['Withdrawn', 'Declined: Half would do', 'Approved', 'Waiting']));
  });
});

describe('bursaries that are turned down', () => {
  let w: World, fund: string;
  const needs = [{ what: 'Travel', amount: 90_000 }], assess = (o: object = {}, who = 'accountant') => assessBursary(w.as(who), { studentRef: 'S1024', category: 'vulnerable', year: '2026/27', assessment: 'Care leaver. Seen: letter from the local authority.', needs, award: 90_000, fundId: fund, ...o });
  const row = async (id: string) => (await w.db.q('select * from bursary_awards where id = $1', [id]))[0];
  beforeAll(async () => {
    w = await world({ sector: 'academy', yearStart: 9 });
    fund = (await w.db.q("insert into funds (org_id, code, name, restricted) values ($1,'BUR','16 to 19 bursary',true) returning id", [w.org.id]))[0].id;
    await post(asSystem(w.as('manager')), { date: '2026-10-01', description: 'Bursary grant', source: 'manual', lines: [{ accountId: w.acc('1200'), debit: 100_000 }, { accountId: w.acc('4120'), credit: 100_000, fundId: fund }] });
  });
  afterAll(() => w.db.close());

  it('goes back to whoever assessed it, with the evidence, and frees the money it held', async () => {
    const id = await assess(), b = await row(id);
    await attach(w.as('accountant'), 'bursary', id, [{ name: 'letter.txt', bytes: new TextEncoder().encode('Confirms care leaver status') }]);
    // It uses the fund and the yearly limit while it waits, and stops when it is turned down.
    await expect(assess({ studentRef: 'S2048' })).rejects.toThrow(/£100.00 left/);
    await expect(decideBursary(w.as('manager'), id, false)).rejects.toThrow(/Say why/); await decideBursary(w.as('manager'), id, false, 'Is the bus pass free now?');
    expect(await open(w, id)).toEqual([{ kind: 'turned_down', title: `${b.number} was turned down: £900.00 for student S1024`, detail: 'manager: Is the bus pass free now?', assignee_id: w.as('accountant').userId }]);
    expect(costsOf(b.assessment)).toEqual({ why: 'Care leaver. Seen: letter from the local authority.', costs: [{ what: 'Travel', amount: 90_000 }] });
    const again = await assess({ needs: [{ what: 'Travel', amount: 80_000 }], award: 80_000, replaces: id });
    expect(await open(w, id)).toEqual([]); expect((await docsFor(w.as('accountant'), 'bursary', again)).map((d) => d.filename)).toEqual(['letter.txt']);
    expect(await earlier(w.as('manager'), 'bursary', again)).toEqual([{ id, number: b.number, amount: 90_000, declined: true, by: 'manager', why: expect.any(String) }]);
    const next = (await row(again)).number; await expect(assess({ replaces: id, award: 1_000 })).rejects.toThrow(`${b.number} has already been assessed again, as ${next}.`);
    // Changing one that is waiting swaps it, so its own money isn't counted against it.
    await expect(assess({ replaces: again }, 'director')).rejects.toThrow(/Only the person who assessed it/);
    const more = await assess({ award: 90_000, replaces: again }); expect((await row(again)).status).toBe('withdrawn'); expect(await closed(w, again)).toEqual([{ kind: 'approve_bursary', status: 'cancelled' }]);
    await decideBursary(w.as('manager'), more, true); await expect(assess({ replaces: more, award: 1_000 })).rejects.toThrow(/was approved, so it can't be assessed again/);
    expect((await invariants(w)).why).toEqual([]);
  });
  it('can be withdrawn while it waits', async () => {
    const id = await assess({ studentRef: 'S3', category: 'discretionary', award: 5_000 });
    await expect(withdrawBursary(w.as('manager'), id)).rejects.toThrow(/Only the person who assessed it/); await withdrawBursary(w.as('accountant'), id); expect((await row(id)).status).toBe('withdrawn');
    await expect(withdrawBursary(w.as('accountant'), id)).rejects.toThrow(/already been decided/); await expect(decideBursary(w.as('manager'), id, true)).rejects.toThrow(/already been withdrawn/);
    const { result } = await run(w.as('manager'), 'bursaries'); expect(result.rows.map((r) => r.cells.status)).toEqual(expect.arrayContaining(['Withdrawn', 'Declined: Is the bus pass free now?', 'Approved']));
    // What was turned down or taken back was never given, so the total is what the fund paid.
    const [{ spent }] = await w.db.q("select sum(award)::int as spent from bursary_awards where status = 'approved'"); expect(spent).toBeGreaterThan(0); expect(result.total).toMatchObject({ given: spent }); expect(result.rows.filter((r) => r.cells.status !== 'Approved').map((r) => r.cells.given)).toEqual([null, null, null]);
  });
});

describe('payment runs, bank details and invoices that are turned down', () => {
  let w: World, n = 0;
  const bill = (supplier: string, o: object = {}, price = 60_000) => captureInvoice(w.as('assistant'), { supplierId: w.supplier[supplier], supplierRef: `R-${++n}`, invoiceDate: '2026-09-01', departmentId: w.dept('OPS'), lines: [{ description: 'Service', qty: 1, unitPrice: price, taxCode: 'S', accountId: w.acc('7040') }], ...o });
  const paid = async (supplier: string) => { const i = await bill(supplier); await decideInvoice(w.as('manager'), i.id, true); return i.id; };
  const details = (sort?: string, account?: string, who = 'assistant') => saveSupplier(w.as(who), { name: 'Brightway Cleaning Ltd', email: 'accounts@clean.example', vatNumber: 'GB111222333', termsDays: 30, sortCode: sort, accountNumber: account }, w.supplier.clean);
  const supplier = async () => (await w.db.q('select bank_sort_code as sort, bank_account as account, bank_verified as ok, prior_account as prior from suppliers where id = $1', [w.supplier.clean]))[0];
  const letters = (id: string) => w.db.q("select status, to_addr, subject, body from messages where entity_id = $1 and kind = 'about_bill' order by created_at, id", [id]);
  beforeAll(async () => { w = await world(); });
  afterAll(() => w.db.close());

  it('frees the invoices in a run that is turned down, and tells whoever prepared it', async () => {
    const i = await paid('clean'), a = await proposeRun(w.as('assistant'), '2026-10-15', w.bank);
    await expect(declineRun(w.as('assistant'), a.id, 'No')).rejects.toThrow(/role/); await expect(declineRun(w.as('director'), a.id, '')).rejects.toThrow(/Say why/);
    expect((await eligibility(w.as('assistant'), '2026-10-15')).find((e) => e.id === i)?.reason).toBeTruthy();
    await declineRun(w.as('director'), a.id, 'Wait for the VAT refund');
    expect(await open(w, a.id)).toEqual([{ kind: 'turned_down', title: `${a.number} was turned down: £720.00 to 1 supplier`, detail: 'director: Wait for the VAT refund', assignee_id: w.as('assistant').userId }]);
    expect((await w.db.q('select status, declined_by, declined_why from payment_runs where id = $1', [a.id]))[0]).toEqual({ status: 'cancelled', declined_by: w.as('director').userId, declined_why: 'Wait for the VAT refund' });
    await expect(approveRun(w.as('director'), a.id)).rejects.toThrow(/not waiting/); await expect(declineRun(w.as('director'), a.id, 'Again')).rejects.toThrow(/not waiting/);
    expect((await eligibility(w.as('assistant'), '2026-10-22')).find((e) => e.id === i)?.reason).toBeNull();
    const b = await proposeRun(w.as('assistant'), '2026-10-22', w.bank); expect(await open(w, a.id)).toEqual([]);
    // Whoever decides on the next one is told, even if it is somebody else.
    expect(await declinedBefore(w.as('ceo'), b.id)).toEqual([{ id: a.id, number: a.number, by: 'director', why: 'Wait for the VAT refund', n: 1 }]); expect(await declinedBefore(w.as('ceo'), a.id)).toEqual([]);
    await approveRun(w.as('director'), b.id);
  });
  it('puts the checked bank details back when nobody at the supplier asked for a change', async () => {
    await details('30-00-00', '99999999'); expect(await supplier()).toEqual({ sort: '300000', account: '99999999', ok: false, prior: '12345678' });
    // Changed again before anybody checked: the last ones that were checked are still the ones to go back to.
    await details('40-00-00', '88888888'); expect(await supplier()).toMatchObject({ account: '88888888', prior: '12345678' });
    await expect(refuseBank(w.as('assistant'), w.supplier.clean, 'Rang them', true)).rejects.toThrow(/role/); await expect(refuseBank(w.as('manager'), w.supplier.clean, 'x', true)).rejects.toThrow(/Record who/);
    await refuseBank(w.as('manager'), w.supplier.clean, 'Rang Jo on 0113 496 0000. They have not moved bank', true);
    expect(await supplier()).toEqual({ sort: '200000', account: '12345678', ok: true, prior: null });
    expect(await open(w, w.supplier.clean)).toEqual([{ kind: 'turned_down', title: 'Brightway Cleaning Ltd hasn\'t changed its bank details', detail: 'manager: Rang Jo on 0113 496 0000. They have not moved bank. Whoever asked for the change may not be the supplier, so don\'t reply to them.', assignee_id: w.as('assistant').userId }]);
    await expect(refuseBank(w.as('manager'), w.supplier.clean, 'Again please', true)).rejects.toThrow(/already verified/);
    await expect(letGo(w.as('manager'), w.supplier.clean)).rejects.toThrow(/no longer on your list/); await letGo(w.as('assistant'), w.supplier.clean); expect(await open(w, w.supplier.clean)).toEqual([]); await expect(letGo(w.as('assistant'), w.supplier.clean)).rejects.toThrow(/no longer/);
  });
  it('clears details that are wrong, and asks for the right ones', async () => {
    await details('30-00-00', '77777777'); await refuseBank(w.as('manager'), w.supplier.clean, 'They read out a different number', false);
    expect(await supplier()).toEqual({ sort: null, account: null, ok: false, prior: null });
    expect((await open(w, w.supplier.clean)).map((t) => t.title)).toEqual(['The bank details for Brightway Cleaning Ltd are wrong']); await expect(verifyBank(w.as('manager'), w.supplier.clean, 'Called them')).rejects.toThrow(/no bank details/);
    await details('30-00-00', '77777778'); expect((await open(w, w.supplier.clean)).map((t) => t.kind)).toEqual(['verify_bank']); await verifyBank(w.as('manager'), w.supplier.clean, 'Rang Jo again'); expect(await open(w, w.supplier.clean)).toEqual([]);
    await expect(refuseBank(w.as('manager'), w.supplier.small, 'They never had any', false)).rejects.toThrow(/already verified/);
  });
  it('needs no second check to go back to details that were checked, or to have none', async () => {
    await details('50-00-00', '55555555'); expect(await supplier()).toMatchObject({ ok: false }); await details('30 00 00', '7777 7778'); expect(await supplier()).toEqual({ sort: '300000', account: '77777778', ok: true, prior: null }); expect(await open(w, w.supplier.clean)).toEqual([]);
    await details('50-00-00', '55555555'); await details(); expect(await supplier()).toEqual({ sort: null, account: null, ok: false, prior: null }); expect(await open(w, w.supplier.clean)).toEqual([]);
    // Once they have been taken off, the old ones are as new as any others.
    await details('30-00-00', '77777778'); expect(await supplier()).toMatchObject({ ok: false });
    // However often one supplier's details have changed, it is still one supplier.
    const now = dayOf(new Date().toISOString()), changes = async () => (await run(w.as('auditor'), 'bank-detail-changes', { from: now, to: now })).result; expect((await changes()).headline).toBe('Payments to Brightway Cleaning Ltd are stopped until its bank details are verified');
    await verifyBank(w.as('manager'), w.supplier.clean, 'Rang Jo again');
    const result = await changes(), what = result.rows.filter((r) => r.cells.supplier === 'Brightway Cleaning Ltd').map((r) => r.cells.what);
    expect(new Set(what)).toEqual(new Set(['Changed', 'Verified', 'Refused', 'Put back', 'Removed'])); expect(result.rows.find((r) => r.cells.what === 'Put back')!.cells.summary).toBe('Bank details for Brightway Cleaning Ltd put back to the ones that were checked before, ending 7778'); expect(result.headline).toBe('All the bank details in use have been checked with the supplier');
  });
  it('drafts a message to a supplier whose invoice is turned down, for a person to send', async () => {
    const i = await bill('screens'), [{ ref }] = await w.db.q('select supplier_ref as ref from ap_invoices where id = $1', [i.id]), says = async () => (await explain(w.as('assistant'), i.id)).external;
    await expect(decideInvoice(w.as('manager'), i.id, false, ' ')).rejects.toThrow(/Say why/); await decideInvoice(w.as('manager'), i.id, false, 'we never ordered this');
    const [m, ...others] = await letters(i.id); expect(others).toEqual([]); expect(m).toMatchObject({ status: 'draft', to_addr: 'accounts@screens.example', subject: `Your invoice ${ref}` });
    expect(m.body).toBe(`We can't accept invoice ${ref}, dated 1 Sept 2026, for £720.00.\n\nWe never ordered this.\n\nIf there is a corrected invoice, please send it to this address. If you think this is a mistake, please reply to this message.\n\nAccounts payable\nTest Ltd`);
    // They are told only what has happened, or is about to.
    expect(await says()).toContain('A colleague will write to you to say why.');
    await w.db.q("update messages set status = 'queued' where entity_id = $1", [i.id]); const post: string[] = []; await deliver(w.as('system'), undefined, { sendMail: async (x: { to?: unknown }) => { post.push(String(x.to)); } } as never);
    expect(post).toEqual(['accounts@screens.example']); expect(await says()).toMatch(/We wrote to you on \d+ \w+ \d{4} to say why\./);
  });
  it('drafts one about a dispute when asked, and drops it once that is settled', async () => {
    const id = await paid('screens'), says = async () => (await explain(w.as('assistant'), id)).external;
    await setDispute(w.as('assistant'), id, true, 'Two of the screens were cracked'); expect(await letters(id)).toEqual([]); expect(await says()).toMatch(/Please ask us if you would like to know/); expect(await says()).not.toContain('cracked');
    await setDispute(w.as('assistant'), id, true, 'Two of the screens were cracked', true); const [m] = await letters(id); expect(m.status).toBe('draft'); expect(m.body).toContain('and can\'t pay it until it is settled.\n\nTwo of the screens were cracked.\n\nPlease reply to this message.');
    await setDispute(w.as('assistant'), id, false); expect((await letters(id)).map((x) => x.status)).toEqual(['discarded']);
  });
  it('leaves the supplier alone when asked to, and withdraws what no longer holds', async () => {
    const quiet = await bill('screens'); await rejectInvoice(w.as('assistant'), quiet.id, 'Sent twice', false); expect(await letters(quiet.id)).toEqual([]); expect((await explain(w.as('assistant'), quiet.id)).external).toMatch(/Please ask us/);
    const other = await bill('screens'); await setDispute(w.as('assistant'), other.id, true, 'Not what we agreed', true); await rejectInvoice(w.as('assistant'), other.id, 'They have withdrawn it', false); expect((await letters(other.id)).map((x) => x.status)).toEqual(['discarded']);
    const swap = await bill('screens'); await setDispute(w.as('assistant'), swap.id, true, 'Not what we agreed', true); await rejectInvoice(w.as('assistant'), swap.id, 'Wrong company'); expect((await letters(swap.id)).map((x) => x.status)).toEqual(['discarded', 'draft']);
    // A supplier without an address still gets a draft, which waits for somebody to add one.
    await saveSupplier(w.as('assistant'), { name: 'Fern Sole Trader', termsDays: 30, sortCode: '20-00-00', accountNumber: '12345678' }, w.supplier.small);
    const none = await bill('small', { lines: [{ description: 'Hedges', qty: 1, unitPrice: 9_000, taxCode: 'Z', accountId: w.acc('7040') }] }); await rejectInvoice(w.as('assistant'), none.id, 'No order for this'); expect(await letters(none.id)).toEqual([expect.objectContaining({ status: 'draft', to_addr: null })]);
    expect((await invariants(w)).why).toEqual([]);
  });
});

describe('who hears about it', () => {
  let w: World;
  const journal = async (who = 'accountant') => submitJournal(w.as(who), { date: '2026-10-05', description: 'Share of the phones', lines: [{ accountId: w.acc('7100'), debit: 1_000 }, { accountId: w.acc('1200'), credit: 1_000 }] });
  const ask = (who = 'staff') => createRequisition(w.as(who), { title: 'Cables', departmentId: w.dept('IT'), supplierId: w.supplier.screens, lines: [{ description: 'Cable', qty: 2, unitPrice: 1_000, taxCode: 'S', accountId: w.acc('7100') }] });
  const reads = (who: string) => mine(w.as(who));
  beforeAll(async () => { w = await world(); });
  afterAll(() => w.db.close());

  it('shows it to the person who asked and nobody else, until they are done with it', async () => {
    const r = await ask(); await decideRequisition(w.as('holder'), r.id, false, 'Use the ones in the store');
    const [t] = await reads('staff'); expect(t).toMatchObject({ kind: 'turned_down', title: expect.stringContaining('was turned down'), detail: 'holder: Use the ones in the store' }); for (const who of ['holder', 'manager', 'accountant']) expect((await reads(who)).filter((x) => x.kind === 'turned_down')).toEqual([]);
    expect(await heard(w.as('holder'), r.id)).toBe('Your reason is on staff\'s list of work.');
    await letGo(w.as('staff'), r.id); expect(await reads('staff')).toEqual([]);
    // Taking it off a list changes nothing about what was decided.
    expect((await w.db.q('select status from requisitions where id = $1', [r.id]))[0].status).toBe('rejected');
  });
  it('tells whoever decides next what was said before, even if it was taken back in between', async () => {
    const at = (type: Parameters<typeof earlier>[1], id: string, who = 'manager') => earlier(w.as(who), type, id), number = async (table: string, id: string) => (await w.db.q(`select number from ${table} where id = $1`, [id]))[0].number;
    const move = (amount: number, replaces?: string) => requestTransfer(w.as('holder'), { amount, reason: 'More licences', fromAccount: w.acc('7100'), fromDepartment: w.dept('IT'), toAccount: w.acc('7110'), toDepartment: w.dept('IT'), replaces });
    const a = await move(100_000); await decideTransfer(w.as('manager'), a, false, 'Half would do'); const b = await move(50_000, a), c = await move(40_000, b);
    expect(await at('budget_transfer', a)).toEqual([]);
    expect(await at('budget_transfer', c)).toEqual([{ id: b, number: await number('budget_transfers', b), amount: 50_000, declined: false, by: null, why: null }, { id: a, number: await number('budget_transfers', a), amount: 100_000, declined: true, by: 'manager', why: 'Half would do' }]);
    // The same for something to buy, which may have been asked of somebody else.
    const buy = (dept: string, qty: number, replaces?: string) => createRequisition(w.as('staff'), { title: 'Screens', departmentId: w.dept(dept), supplierId: w.supplier.screens, lines: [{ description: 'Screen', qty, unitPrice: 12_550, taxCode: 'S', accountId: w.acc('7100') }], replaces });
    const r = await buy('IT', 3); await decideRequisition(w.as('holder'), r.id, false, 'Use the spare ones'); const s = await buy('OPS', 2, r.id); await withdraw(w.as('staff'), s.id); const t = await buy('OPS', 2, s.id);
    expect((await at('requisition', t.id)).map((x) => [x.id, x.amount, x.declined, x.by, x.why])).toEqual([[s.id, 25_100, false, null, null], [r.id, 37_650, true, 'holder', 'Use the spare ones']]);
    expect(await w.db.q("select summary from audit_log where entity_id = $1 and action = 'replaces'", [t.id])).toEqual([{ summary: `${t.number} takes the place of ${s.number}` }]);
    const other = await world({ db: w.db, name: 'Somewhere Else Ltd' }); expect(await earlier(other.as('manager'), 'requisition', t.id)).toEqual([]);
  });
  it('waits for no invoice once nothing will come', async () => {
    const stages = async (type: string, id: string) => (await trail(w.as('manager'), type, id)).slips.map((s) => `${s.stage} ${s.state}`);
    const r = await ask(); expect(await stages('requisition', r.id)).toEqual(['requisition waiting', 'invoice waiting']);
    await decideRequisition(w.as('holder'), r.id, false, 'No'); expect(await stages('requisition', r.id)).toEqual(['requisition held']);
    const s = await ask(), d = await decideRequisition(w.as('holder'), s.id, true); expect(await stages('po', d.poId!)).toEqual(['requisition done', 'order done', 'receipt waiting', 'invoice waiting']);
    await closeOrder(w.as('assistant'), d.poId!, 'No longer needed'); expect(await stages('po', d.poId!)).toEqual(['requisition done', 'order done']);
  });
  it('drops it when they leave, except where a supplier still can’t be paid', async () => {
    const j = await journal(), sup = (sort: string, account: string, id: string, name: string) => saveSupplier(w.as('accountant'), { name, termsDays: 30, sortCode: sort, accountNumber: account }, id);
    await decideJournal(w.as('manager'), j.id, false, 'Which phones?');
    await sup('30-00-00', '11111111', w.supplier.clean, 'Brightway Cleaning Ltd'); await refuseBank(w.as('manager'), w.supplier.clean, 'Number not recognised', false); await sup('30-00-00', '22222222', w.supplier.screens, 'Northlight Displays Ltd'); await refuseBank(w.as('manager'), w.supplier.screens, 'They have not moved', true);
    const later = await journal(), a = w.as('accountant'); expect((await reads('accountant')).filter((t) => t.kind === 'turned_down')).toHaveLength(3);
    await updateMember(w.as('director'), a.userId!, { role: 'management_accountant', approvalLimit: 0, active: false });
    const left = async (id: string) => (await w.db.q("select status, assignee_role from tasks where entity_id = $1 and kind = 'turned_down'", [id]))[0];
    expect([await left(j.id), await left(w.supplier.screens), await left(w.supplier.clean)]).toEqual([{ status: 'cancelled', assignee_role: null }, { status: 'cancelled', assignee_role: null }, { status: 'open', assignee_role: 'finance_manager' }]);
    // Nobody is left to tell about the one still waiting.
    await decideJournal(w.as('manager'), later.id, false, 'Not without the workings'); expect(await open(w, later.id)).toEqual([]); expect(await heard(w.as('manager'), later.id)).toBe('Your reason is kept with it.');
  });
  it('doesn’t tell somebody what they decided themselves', async () => {
    const solo = await world({ name: 'Solo Ltd' }); await solo.db.q('update memberships set active = (user_id = $2) where org_id = $1', [solo.org.id, solo.as('director').userId]);
    await saveSettings(solo.as('director'), { alone: true } as never); const [org] = await solo.db.q('select * from organisations where id = $1', [solo.org.id]), me = { ...solo.as('director'), org };
    const j = await submitJournal(me, { date: '2026-10-05', description: 'Mine', lines: [{ accountId: solo.acc('7100'), debit: 1_000 }, { accountId: solo.acc('1200'), credit: 1_000 }] }); await decideJournal(me, j.id, false, 'Typed it wrong'); expect(await open(solo, j.id)).toEqual([]);
  });
});

describe('the day something happened', () => {
  it('is the day in the UK, whatever clock the database keeps', async () => {
    const w = await world(), day = async (at: string) => (await w.db.q('select nb_day($1::timestamptz) as d', [at]))[0].d;
    for (const zone of ['UTC', 'America/New_York', 'Asia/Tokyo']) await w.db.tx(async (t) => {
      await t.q(`set local time zone '${zone}'`);
      // Half past midnight in July is still the day before in universal time. In December the clocks agree.
      expect((await t.q("select nb_day('2026-07-01 23:30:00+00') as summer, nb_day('2026-12-01 23:30:00+00') as winter, nb_day('2026-12-02 00:10:00+00') as next"))[0]).toEqual({ summer: '2026-07-02', winter: '2026-12-01', next: '2026-12-02' });
    });
    for (const at of ['2026-07-01T23:30:00.000Z', '2026-12-01T23:30:00.000Z', '2026-10-25T00:30:00.000Z', '2026-10-25T23:59:59.000Z', '2026-03-29T00:59:00.000Z', '2026-03-29T23:30:00.000Z']) expect(dayOf(at)).toBe(await day(at));
    // The person reading the evidence on a request approved just after midnight sees the day it was.
    const r = await createRequisition(w.as('staff'), { title: 'Cables', departmentId: w.dept('IT'), supplierId: w.supplier.screens, lines: [{ description: 'Cable', qty: 2, unitPrice: 1_000, taxCode: 'S', accountId: w.acc('7100') }] }); await decideRequisition(w.as('holder'), r.id, true);
    await w.db.q("update approvals set decided_at = '2026-07-01 23:30:00+00' where entity_id = $1", [r.id]);
    expect((await trail(w.as('manager'), 'requisition', r.id)).evidence.find((e) => e.what.startsWith('Request approved'))!.detail).toBe('holder, 2 Jul 2026');
    await w.db.close();
  });
});

describe('a database from before', () => {
  it('keeps the reasons, and clears the lists that never could be', async () => {
    const all = path.join(process.cwd(), 'src/server/db/migrations'), old = await mkdtemp(path.join(tmpdir(), 'nb-old-')), files = (await readdir(all)).sort();
    for (const f of files.filter((x) => x < '0012')) await copyFile(path.join(all, f), path.join(old, f));
    const server = process.env.TEST_POSTGRES, name = `nb_test_old_${process.pid}_${Date.now()}`, admin = server ? await openPostgres(server) : null; if (admin) await admin.exec(`create database ${name}`);
    const url = server ? new URL(server) : null; if (url) url.pathname = `/${name}`; const db = url ? await openPostgres(url.toString()) : await openPglite();
    try {
      expect(await migrate(db, old)).toHaveLength(11);
      const id = async (sql: string, p: unknown[] = []): Promise<string> => (await db.q(`${sql} returning id`, p))[0].id;
      const org = await id("insert into organisations (name, sector, year_start_month) values ('Old Ltd','business',4)"), [tom, grace] = [await id("insert into users (email, name, password_hash) values ('t@old.example','Tom','none')"), await id("insert into users (email, name, password_hash) values ('g@old.example','Grace','none')")];
      const period = await id("insert into periods (org_id, fy, number, name, start_date, end_date) values ($1,2027,7,'October 2026','2026-10-01','2026-10-31')", [org]);
      const journal = (n: string, status: string) => id("insert into journals (org_id, number, date, period_id, description, source, status, created_by) values ($1,$2,'2026-10-05',$3,'Share','manual',$4,$5)", [org, n, period, status, tom]), log = (e: string, entity: string, summary: string) => db.q("insert into audit_log (org_id, user_id, actor, actor_name, entity_type, entity_id, action, summary) values ($1,$2,'user','Grace',$3,$4,'rejected',$5)", [org, grace, entity, e, summary]);
      const [no, waits] = [await journal('JNL-00012', 'rejected'), await journal('JNL-00013', 'pending')]; await log(no, 'journal', 'JNL-00012 rejected: It should be half: that much');
      const [supplier, dept] = [await id("insert into suppliers (org_id, code, name) values ($1,'S','Screens')", [org]), await id("insert into departments (org_id, code, name) values ($1,'IT','IT')", [org])];
      const ask = (n: string, status: string) => id("insert into requisitions (org_id, number, title, requester_id, department_id, supplier_id, status, date) values ($1,$2,'Cables',$3,$4,$5,$6,'2026-10-05')", [org, n, tom, dept, supplier, status]), [first, second, third, gone] = [await ask('REQ-1', 'rejected'), await ask('REQ-2', 'submitted'), await ask('REQ-3', 'rejected'), await ask('REQ-4', 'rejected')];
      await db.q('update requisitions set replaces = $2 where id = $1', [second, first]);
      for (const [r, who] of [[first, tom], [third, tom], [gone, null]]) await db.q("insert into tasks (org_id, kind, title, detail, entity_type, entity_id, assignee_id, assignee_role, created_on) values ($1,'requisition_declined','Turned down','Why','requisition',$2,$3,$4,'2026-10-05')", [org, r, who, who ? null : 'finance_manager']);
      expect(await migrate(db)).toEqual(files.filter((x) => x >= '0012')); expect(await migrate(db)).toEqual([]);
      expect(await db.q('select number, status, declined_by, declined_why from journals where org_id = $1 order by number', [org])).toEqual([{ number: 'JNL-00012', status: 'rejected', declined_by: grace, declined_why: 'It should be half: that much' }, { number: 'JNL-00013', status: 'pending', declined_by: null, declined_why: null }]);
      expect(await db.q("select r.number, t.kind, t.status from tasks t join requisitions r on r.id = t.entity_id order by r.number")).toEqual([{ number: 'REQ-1', kind: 'turned_down', status: 'done' }, { number: 'REQ-3', kind: 'turned_down', status: 'open' }, { number: 'REQ-4', kind: 'turned_down', status: 'cancelled' }]);
      await db.q("update journals set status = 'withdrawn' where id = $1", [waits]); await expect(db.q("update journals set status = 'nonsense' where id = $1", [waits])).rejects.toThrow(/check/);
    } finally { await db.close(); if (admin) { await admin.exec(`drop database ${name}`); await admin.close(); } await rm(old, { recursive: true }); }
  });
});
