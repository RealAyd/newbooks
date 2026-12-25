import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { World, freshDb, invariants, world } from './world';
import { addMember, ctxFor, saveSettings, signUp } from '@/server/org';
import { Ctx, byOnePerson } from '@/server/context';
import { raiseTask, roleFor, rolesOf } from '@/server/core';
import { approveRun, captureInvoice, canApprove, decideInvoice, proposeRun, releaseRun, saveSupplier, verifyBank } from '@/server/domain/payables';
import { askedOf, canDecide, createRequisition, decideRequisition, recordReceipt } from '@/server/domain/purchasing';
import { decideBudget, setBudget, submitBudget } from '@/server/domain/budgets';
import { decideJournal, submitJournal } from '@/server/domain/ledger';
import { trail } from '@/server/domain/trail';
import { run as report } from '@/server/reports';

const L = (description: string, qty: number, unitPrice: number) => ({ description, qty, unitPrice, taxCode: 'S' });

describe('finding someone to do it', () => {
  let w: World;
  beforeAll(async () => { w = await world(); });
  afterAll(() => w.db.close());
  /** Only these people still work here. */
  const only = async (...who: string[]) => { await w.db.q('update memberships set active = (user_id = any($2::uuid[])) where org_id = $1', [w.org.id, who.map((x) => w.as(x).userId)]); };
  const all = ['assistant', 'accountant', 'manager', 'director', 'ceo', 'holder', 'staff', 'auditor', 'practice'];
  const ask = (who: string, qty: number, price = 10_000) => createRequisition(w.as(who), { title: 'Docks', departmentId: w.dept('OPS'), supplierId: w.supplier.screens, lines: [{ description: 'Dock', qty, unitPrice: price, taxCode: 'S', accountId: w.acc('7040') }] });
  const steps = (id: string) => w.db.q<{ status: string; approver_role: string | null; comment: string | null; decided_by: string | null }>('select status, approver_role, comment, decided_by from approvals where entity_id = $1 order by step', [id]);
  const task = async (id: string) => (await w.db.q("select assignee_role, assignee_id from tasks where entity_id = $1 and status = 'open'", [id]))[0];

  it('gives work to whoever has the job, and to the nearest person when nobody has', async () => {
    const c = w.as('system');
    await only(...all); expect(await roleFor(c, 'management_accountant')).toBe('management_accountant');
    await only('assistant', 'manager', 'director'); expect(await roleFor(c, 'management_accountant')).toBe('finance_manager');
    await only('assistant', 'director'); expect(await roleFor(c, 'management_accountant')).toBe('finance_director'); expect(await roleFor(c, 'finance_manager')).toBe('finance_director');
    await only('director'); expect(await roleFor(c, 'finance_assistant')).toBe('finance_director');
    await only('manager', 'staff'); expect(await roleFor(c, 'finance_director')).toBe('finance_manager'); expect(await roleFor(c, 'budget_holder')).toBeNull();
  });
  it('shows people the work of any job that nobody has', async () => {
    await only(...all); expect(await rolesOf(w.as('director'))).toEqual(['finance_director']); expect(await rolesOf(w.as('staff'))).toEqual(['staff']);
    await only('assistant', 'director', 'ceo'); expect(await rolesOf(w.as('director'))).toEqual(['finance_director', 'management_accountant', 'finance_manager']);
    expect(await rolesOf(w.as('assistant'))).toEqual(['finance_assistant']); expect(await rolesOf(w.as('ceo'))).toEqual(['ceo']);
    await only('director'); expect((await rolesOf(w.as('director'))).sort()).toEqual(['finance_assistant', 'finance_director', 'finance_manager', 'management_accountant']);
  });
  it('only passes an approval to someone who is allowed to give it', async () => {
    await only('assistant', 'manager', 'ceo');
    const j = await submitJournal(w.as('manager'), { date: w.as('manager').today, description: 'Move a cost', lines: [{ accountId: w.acc('7040'), debit: 500 }, { accountId: w.acc('7100'), credit: 500 }] });
    // A chief executive can't approve journals, so it isn't put on their list.
    expect((await task(j.id)).assignee_role).toBe('finance_manager');
    await expect(decideJournal(w.as('manager'), j.id, true)).rejects.toThrow('You prepared this journal, so someone else needs to approve it. Nobody else here can. Add someone in Settings, or say there that you run everything by yourself.');
    await only('assistant', 'manager', 'director');
    await expect(decideJournal(w.as('manager'), j.id, true)).rejects.toThrow(/someone else needs to approve it\.$/);
    await decideJournal(w.as('director'), j.id, true);
  });
  it('never asks the person who prepared something to approve it', async () => {
    await only(...all);
    const k = await submitJournal(w.as('manager'), { date: w.as('manager').today, description: 'Move a cost', lines: [{ accountId: w.acc('7040'), debit: 500 }, { accountId: w.acc('7100'), credit: 500 }] });
    expect((await task(k.id)).assignee_role).toBe('finance_director'); await decideJournal(w.as('director'), k.id, true);
    await raiseTask(w.as('system'), { kind: 'approve_invoice', title: 'x', entity: 'journal', entityId: k.id, assignee: w.as('manager').userId, not: [w.as('manager').userId] });
    expect(await task(k.id)).toEqual({ assignee_role: 'finance_director', assignee_id: null });
  });
  it('lets a director who approves for finance settle their own step as well', async () => {
    await only('staff', 'director', 'ceo');
    const r = await ask('staff', 30, 100_000);
    expect((await steps(r.id)).map((s) => s.approver_role)).toEqual(['finance_manager', 'finance_director']); expect((await task(r.id)).assignee_role).toBe('finance_director');
    const out = await decideRequisition(w.as('director'), r.id, true); expect(out.poNumber).toMatch(/^PO-/);
    expect((await steps(r.id)).map((s) => [s.status, s.comment])).toEqual([['approved', null], ['skipped', 'director had already approved it']]);
    const t = await trail(w.as('auditor'), 'requisition', r.id); expect(t.evidence.find((e) => /other than the requester/.test(e.what))!.ok).toBe(true);
    expect(t.slips[0].lines).toEqual(['30 x Dock', 'Approved by director', 'Not needed: Above £25,000']);
  });
  it('still asks two people when there are two to ask', async () => {
    await only('staff', 'manager', 'director', 'ceo');
    const r = await ask('staff', 30, 100_000);
    expect(await decideRequisition(w.as('manager'), r.id, true)).toEqual({}); expect((await task(r.id)).assignee_role).toBe('finance_director');
    await expect(decideRequisition(w.as('manager'), r.id, true)).rejects.toThrow(/not waiting for you/);
    expect((await decideRequisition(w.as('director'), r.id, true)).poNumber).toMatch(/^PO-/);
  });
  it('moves a step to the next person when the one it was meant for asked for it', async () => {
    await only('staff', 'manager', 'ceo');
    const r = await ask('manager', 1), [s] = await steps(r.id);
    expect(s).toMatchObject({ status: 'waiting', approver_role: 'finance_manager' }); expect((await task(r.id)).assignee_role).toBe('ceo');
    const all_ = await w.db.q('select * from approvals where entity_id = $1', [r.id]); expect(await askedOf(w.as('ceo'), all_[0], all_, w.as('manager').userId!)).toBe('ceo');
    expect((await canDecide(w.as('manager'), r.id)).ok).toBe(false); expect((await decideRequisition(w.as('ceo'), r.id, true)).poNumber).toMatch(/^PO-/);
  });
  it('finishes when the only other approver has already approved', async () => {
    // The budget holder approves first. Finance would be next, but the one person in finance is the one who asked.
    await only('manager', 'holder');
    await w.db.q('update departments set manager_user_id = $2 where id = $1', [w.dept('OPS'), w.as('holder').userId]);
    const r = await ask('manager', 9_000);
    expect((await steps(r.id)).map((s) => [s.approver_role, s.status, s.comment])).toEqual([[null, 'waiting', null], ['finance_manager', 'skipped', 'Nobody but the person asking could decide this step'], ['finance_director', 'skipped', 'Nobody but the person asking could decide this step']]);
    expect((await decideRequisition(w.as('holder'), r.id, true)).poNumber).toMatch(/^PO-/);
    await w.db.q('update departments set manager_user_id = null where id = $1', [w.dept('OPS')]);
  });
  it('says straight away when nobody else could approve a request', async () => {
    await only('manager');
    await expect(ask('manager', 1)).rejects.toThrow('Someone else needs to approve a request. Nobody else here can. Add someone in Settings, or say there that you run everything by yourself.');
    await only(...all);
  });
});

describe('one person running everything', () => {
  let db: Awaited<ReturnType<typeof freshDb>>, me: Ctx, acc: (code: string) => Promise<string>, dept: string, w: World;
  const T = '2026-10-14';
  const again = async () => { me = (await ctxFor(db, me.org.id, me.userId!, T))!; w = { ...w, org: me.org, as: () => me }; };
  beforeAll(async () => {
    db = await freshDb();
    const r = await signUp(db, { name: 'Sam', email: 'sam@one.example', password: 'plum ladder quartz' }, { name: 'One Ltd', sector: 'business', yearStartMonth: 4, vatNumber: 'GB123456789', settings: { alone: true } }, T);
    me = (await ctxFor(db, r.orgId, r.userId, T))!;
    acc = async (code) => (await db.q('select id from accounts where org_id = $1 and code = $2', [me.org.id, code]))[0].id;
    dept = (await db.q('select id from departments where org_id = $1', [me.org.id]))[0].id;
    w = { db, org: me.org, as: () => me, acc: () => '', dept: () => dept, supplier: {}, customer: {}, bank: (await db.q("select b.id from bank_accounts b join accounts a on a.id = b.account_id where b.org_id = $1 and a.code = '1200'", [me.org.id]))[0].id, at: () => w };
  });
  afterAll(() => db.close());
  const said = async (id: string) => (await db.q("select summary from audit_log where entity_id = $1 and actor = 'user' order by id desc limit 1", [id]))[0].summary;
  let sup: string, bill: string, run: string;

  it('lets them check their own supplier details, bills and payments, and says they did both', async () => {
    expect(byOnePerson(me.org)).toBe(true);
    sup = await saveSupplier(me, { name: 'Paper Mill Ltd', email: 'a@mill.example', vatNumber: '', termsDays: 0, sortCode: '20-00-00', accountNumber: '12345678' });
    await verifyBank(me, sup, 'Called the number on their website');
    expect(await said(sup)).toBe('Bank details for Paper Mill Ltd verified by the person who entered these bank details, because nobody else can check them: Called the number on their website');
    const i = await captureInvoice(me, { supplierId: sup, supplierRef: 'PM-1', invoiceDate: T, departmentId: dept, lines: [{ ...L('Paper', 2, 5_000), accountId: await acc('7040') }] }); bill = i.id;
    expect(i.status).toBe('approval'); expect(await rolesOf(me)).toContain('finance_manager');
    expect(await canApprove(me, bill)).toEqual({ ok: true, both: true, why: 'You entered this invoice. Nobody else here can approve it, so it is recorded that you did both.' });
    await decideInvoice(me, bill, true); expect(await said(bill)).toMatch(/approved for payment by the person who entered this invoice, because nobody else can approve it$/);
    const p = await proposeRun(me, T, w.bank); run = p.id;
    await approveRun(me, run); await releaseRun(me, run); expect((await db.q('select status, one_person from payment_runs where id = $1', [run]))[0]).toEqual({ status: 'released', one_person: true });
    expect(await invariants(w)).toEqual({ ok: true, why: [] });
  });
  it('lets them order something, enter a journal and approve a budget', async () => {
    const r = await createRequisition(me, { title: 'Desk', departmentId: dept, supplierId: sup, lines: [{ ...L('Desk', 1, 20_000), accountId: await acc('7100') }] });
    expect(await canDecide(me, r.id)).toMatchObject({ ok: true, why: 'You raised this request. Nobody else here can approve it, so it is recorded that you did both.' });
    const o = await decideRequisition(me, r.id, true); expect(o.poNumber).toBe('PO-00001');
    await recordReceipt(me, o.poId!, [{ poLineId: (await db.q('select id from po_lines where po_id = $1', [o.poId]))[0].id, qty: 1 }]);
    const j = await submitJournal(me, { date: T, description: 'Money put in', lines: [{ accountId: await acc('1200'), debit: 100_000 }, { accountId: await acc('3000'), credit: 100_000 }] });
    await decideJournal(me, j.id, true); expect((await db.q('select status from journals where id = $1', [j.id]))[0].status).toBe('posted');
    await setBudget(me, 2028, await acc('7040'), dept, Array(12).fill(10_000)); await submitBudget(me, 2028); await decideBudget(me, 2028, true);
    expect((await db.q('select status, one_person from budget_years where org_id = $1 and fy = 2028', [me.org.id]))[0]).toEqual({ status: 'approved', one_person: true });
    expect(await invariants(w)).toEqual({ ok: true, why: [] });
  });
  it('shows an auditor what one person both prepared and approved', async () => {
    const t = await trail(me, 'ap_invoice', bill); expect(t.evidence.find((e) => /different people/.test(e.what))!.ok).toBe(false); expect(t.evidence.find((e) => /other than whoever entered it/.test(e.what))).toMatchObject({ ok: false, detail: 'Sam did both' });
    const { result } = await report(me, 'approvals', { from: '2026-10-01', to: '2099-01-01' });
    expect(result.rows.map((r) => [r.cells.what, r.cells.approved]).sort()).toEqual([['Invoice', 'Sam, who prepared it'], ['Journal', 'Sam, who prepared it'], ['Payment run', 'Sam, who prepared it'], ['Request', 'Sam, who prepared it']]);
    expect(result.notes).toEqual(['4 of these were approved by the person who prepared them, because nobody else at One Ltd could.']);
  });
  it('is still refused by the database unless the record is marked', async () => {
    const [other] = await db.q("insert into users (email, name, password_hash) values ('other@one.example','Other','none') returning id");
    const add = (approver: string, one: boolean) => db.q("insert into payment_runs (org_id, number, bank_account_id, pay_date, prepared_by, approved_by, one_person) values ($1,'RUN-X',$2,$3,$4,$5,$6)", [me.org.id, w.bank, T, me.userId, approver, one]);
    await expect(add(me.userId!, false)).rejects.toThrow(/payment_runs_two_people/); await expect(add(other.id, true)).rejects.toThrow(/payment_runs_one_person/);
  });
  it('stops as soon as someone else can approve', async () => {
    await addMember(me, { name: 'Ash', email: 'ash@one.example', role: 'finance_assistant', password: 'plum ladder quartz' });
    const j = async () => (await submitJournal(me, { date: T, description: 'Correction', lines: [{ accountId: await acc('7040'), debit: 100 }, { accountId: await acc('7100'), credit: 100 }] })).id;
    await decideJournal(me, await j(), true); // A finance assistant can't approve a journal, so nothing has changed.
    await addMember(me, { name: 'Lee', email: 'lee@one.example', role: 'ceo', approvalLimit: 1_000_000, password: 'plum ladder quartz' });
    await decideJournal(me, await j(), true); // Nor can a chief executive. They can approve payments.
    await captureInvoice(me, { supplierId: sup, supplierRef: 'PM-2', invoiceDate: T, departmentId: dept, lines: [{ ...L('Paper', 1, 5_000), accountId: await acc('7040') }] }).then((i) => decideInvoice(me, i.id, true));
    const p = await proposeRun(me, T, w.bank); await expect(approveRun(me, p.id)).rejects.toThrow(/^You prepared this payment run, so someone else needs to approve it\.$/);
    await addMember(me, { name: 'Kit', email: 'kit@one.example', role: 'finance_manager', password: 'plum ladder quartz' });
    await expect(decideJournal(me, await j(), true)).rejects.toThrow(/^You prepared this journal, so someone else needs to approve it\.$/);
  });
  it('has to be asked for', async () => {
    const r = await signUp(db, { name: 'Pat', email: 'pat@two.example', password: 'plum ladder quartz' }, { name: 'Two Ltd', sector: 'business', yearStartMonth: 4 }, T);
    me = (await ctxFor(db, r.orgId, r.userId, T))!;
    const line = async (code: string, side: 'debit' | 'credit') => ({ accountId: await acc(code), [side]: 100 });
    const j = await submitJournal(me, { date: T, description: 'First', lines: [await line('7040', 'debit'), await line('7100', 'credit')] });
    await expect(decideJournal(me, j.id, true)).rejects.toThrow(/Add someone in Settings, or say there that you run everything by yourself/);
    await saveSettings(me, { alone: true }); await again(); await decideJournal(me, j.id, true);
    await saveSettings(me, { alone: false }); await again();
    const k = await submitJournal(me, { date: T, description: 'Second', lines: [await line('7040', 'debit'), await line('7100', 'credit')] });
    await expect(decideJournal(me, k.id, true)).rejects.toThrow(/someone else needs to approve it/);
  });
});
