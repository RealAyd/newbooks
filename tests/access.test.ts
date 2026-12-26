import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { World, freshDb, world } from './world';
import { checkSignIn, endSession, hashPassword, readSession, startSession, switchOrg, verifyPassword } from '@/server/auth';
import { addMember, ctxFor, saveModules, saveSettings, updateMember } from '@/server/org';
import { Permission, ROLES, Role, can } from '@/server/context';
import { trail } from '@/server/domain/trail';
import { search } from '@/server/domain/documents';
import { createSale } from '@/server/domain/receivables';
import { captureInvoice, saveSupplier } from '@/server/domain/payables';
import { assessBursary, decideBursary, fundPositions } from '@/server/domain/education';
import { decideContract, mayOpenContract, noticeGiven, raiseNotices, recordUse, saveContract } from '@/server/domain/contracts';
import { decideTransfer, position, requestTransfer } from '@/server/domain/budgets';
import { sweep } from '@/server/domain/automation';
import { createRequisition } from '@/server/domain/purchasing';
import { post } from '@/server/domain/ledger';
import { asSystem } from '@/server/context';

describe('signing in', () => {
  let db: Awaited<ReturnType<typeof freshDb>>, user: string;
  beforeAll(async () => { db = await freshDb(); [{ id: user }] = await db.q("insert into users (email, name, password_hash) values ('Kim@one.example','Kim',$1) returning id", [await hashPassword('correct horse battery')]); });
  afterAll(() => db.close());
  it('never stores a password that can be read', async () => {
    const h = await hashPassword('correct horse battery');
    expect(h).not.toContain('horse'); expect(await verifyPassword('correct horse battery', h)).toBe(true); expect(await verifyPassword('Correct horse battery', h)).toBe(false);
    await expect(hashPassword('short')).rejects.toThrow(/ten characters/);
  });
  it('gives the same answer for a wrong password and an unknown address, then pauses', async () => {
    const say = (e: string, p: string) => checkSignIn(db, e, p).then(() => 'in', (x) => x.message);
    expect(await say('kim@one.example', 'wrong password')).toBe(await say('nobody@one.example', 'wrong password'));
    expect(await say('kim@one.example', 'correct horse battery')).toBe('in');
    for (let i = 0; i < 5; i++) await say('kim@one.example', 'wrong password');
    expect(await say('kim@one.example', 'correct horse battery')).toMatch(/don't match/);
    await db.q("update users set locked_until = now() - interval '1 second'"); expect(await say('kim@one.example', 'correct horse battery')).toBe('in');
  });
  it('needs a membership, and ends when signed out', async () => {
    await expect(startSession(db, user)).rejects.toThrow(/access has been removed/);
    const a = await world({ db, name: 'One' }), b = await world({ db, name: 'Two' });
    await db.q("insert into memberships (org_id, user_id, role) values ($1,$2,'practice_accountant')", [a.org.id, user]);
    const t = await startSession(db, user);
    expect(await readSession(db, t)).toEqual({ userId: user, orgId: a.org.id }); expect(await db.q('select 1 from sessions where token_hash = $1', [t])).toEqual([]);
    await expect(switchOrg(db, t, user, b.org.id)).rejects.toThrow(/don't have access/);
    await endSession(db, t); expect(await readSession(db, t)).toBeNull();
  });
});

describe('keeping organisations and roles apart', () => {
  let a: World, b: World;
  beforeAll(async () => { const db = await freshDb(); a = await world({ db, name: 'A Ltd' }); b = await world({ db, name: 'B Ltd' }); });
  afterAll(() => a.db.close());
  it('never shows or links another organisation\'s records', async () => {
    const i = await captureInvoice(a.as('assistant'), { supplierId: a.supplier.small, supplierRef: 'SECRET-1', invoiceDate: '2026-10-01', lines: [{ description: 'Private work', qty: 1, unitPrice: 5_000, taxCode: 'O', accountId: a.acc('7300') }] });
    expect(await search(a.as('manager'), 'private work')).toHaveLength(1); expect(await search(b.as('manager'), 'private work')).toEqual([]);
    await expect(trail(b.as('manager'), 'ap_invoice', i.id)).rejects.toThrow(/not found/);
    await expect(captureInvoice(b.as('assistant'), { supplierId: a.supplier.small, supplierRef: 'X', invoiceDate: '2026-10-01', lines: [{ description: 'x', qty: 1, unitPrice: 1, taxCode: 'O', accountId: b.acc('7300') }] })).rejects.toThrow(/Choose a supplier/);
    const theirs = (accountId: string) => captureInvoice(b.as('assistant'), { supplierId: b.supplier.small, supplierRef: 'X', invoiceDate: '2026-10-01', lines: [{ description: 'x', qty: 1, unitPrice: 100, taxCode: 'O', accountId }] });
    await expect(theirs(a.acc('7300'))).rejects.toThrow('Choose an account for x.');
    // Even a query that forgot to check would be stopped by the foreign key.
    const own = await theirs(b.acc('7300')); await expect(b.db.q('update ap_invoice_lines set account_id = $2 where invoice_id = $1', [own.id, a.acc('7300')])).rejects.toThrow(/foreign key/);
    expect(await ctxFor(a.db, b.org.id, a.as('manager').userId!)).toBeNull();
  });
  it('gives each role only its own work', () => {
    const who = (p: Permission) => (Object.keys(ROLES) as Role[]).filter((r) => can(r, p));
    expect(who('pay.approve')).toEqual(['finance_manager', 'finance_director', 'ceo']);
    expect(who('period.close')).toEqual(['finance_manager', 'finance_director']); expect(who('settings.manage')).toEqual(['finance_manager', 'finance_director']);
    expect(who('portal.view')).toEqual(['supplier']); expect(who('audit.request')).toEqual(['auditor']);
    for (const p of ['ap.process', 'ar.process', 'journal.draft', 'bank.process'] as Permission[]) { expect(can('auditor', p)).toBe(false); expect(can('ceo', p)).toBe(false); expect(can('budget_holder', p)).toBe(false); }
    expect(can('supplier', 'ap.view' as Permission)).toBe(false); expect(can('staff', 'ledger.view' as Permission)).toBe(false);
  });
  it('stops people changing their own access', async () => {
    const m = a.as('manager');
    await expect(updateMember(m, m.userId!, { role: 'finance_director', approvalLimit: 1e12, active: true })).rejects.toThrow(/own access/);
    await updateMember(m, a.as('staff').userId!, { role: 'staff', approvalLimit: 0, active: false });
    expect(await ctxFor(a.db, a.org.id, a.as('staff').userId!)).toBeNull();
    await expect(addMember(a.as('assistant'), { name: 'x', email: 'x@y.example', role: 'staff' })).rejects.toThrow(/role/);
    await expect(saveSettings(m, { priceTolerancePercent: 60 })).rejects.toThrow(/25%/);
    await saveModules(m, ['purchasing', 'nonsense']); expect((await a.db.q('select modules from organisations where id = $1', [a.org.id]))[0].modules).toEqual(['purchasing']);
  });
  it('keeps the ledger and the audit log beyond the reach of the application', async () => {
    await createSale(b.as('assistant'), { customerId: b.customer.harbour, date: '2026-10-01', lines: [{ description: 'x', qty: 1, unitPrice: 100, taxCode: 'Z', accountId: b.acc('4000') }] });
    const [j] = await b.db.q('select id from journals where org_id = $1', [b.org.id]);
    for (const sql of ['update journal_lines set debit = debit + 1 where journal_id = $1 and debit > 0', 'delete from journal_lines where journal_id = $1', "update journals set description = 'x' where id = $1", 'delete from journals where id = $1']) await expect(b.db.q(sql, [j.id])).rejects.toThrow(/NB: /);
    await expect(b.db.q("update audit_log set summary = 'x'")).rejects.toThrow(/append-only/); await expect(b.db.q('delete from audit_log')).rejects.toThrow(/append-only/);
  });
});

describe('budgets, contracts, bursaries and the daily round', () => {
  let w: World;
  beforeAll(async () => { w = await world({ sector: 'academy', yearStart: 9 }); });
  afterAll(() => w.db.close());
  it('moves budget only when there is budget to move', async () => {
    const t = (amount: number, who = 'holder') => requestTransfer(w.as(who), { amount, reason: 'More licences', fromAccount: w.acc('7100'), fromDepartment: w.dept('IT'), toAccount: w.acc('7110'), toDepartment: w.dept('IT') });
    await expect(t(9_000_000)).rejects.toThrow(/Only £24,000.00 is left/);
    const id = await t(100_000);
    await decideTransfer(w.as('manager'), id, true);
    expect((await position(w.as('manager'), w.acc('7100'), w.dept('IT'), w.as('manager').today)).budget).toBe(2_300_000);
    await expect(decideTransfer(w.as('manager'), id, true)).rejects.toThrow(/already been decided/);
    await expect(requestTransfer(w.as('holder'), { amount: 100, reason: 'x', fromAccount: w.acc('7040'), fromDepartment: w.dept('OPS'), toAccount: w.acc('7110'), toDepartment: w.dept('IT') })).rejects.toThrow(/your own budget/);
  });
  it('raises a contract before its notice date and follows the decision through', async () => {
    const id = await saveContract(w.as('accountant'), { title: 'Design software', supplierId: w.supplier.screens, start: '2025-12-01', end: '2026-12-31', noticeDays: 30, autoRenews: true, annualValue: 1_200_000, bought: 40, used: 25 });
    expect(await raiseNotices(w.as('system'))).toBe(1); expect(await raiseNotices(w.as('system'))).toBe(0);
    expect((await w.db.q("select detail from tasks where kind = 'contract_decision'"))[0].detail).toContain('15 of 40 licences are unused, worth £4,500 a year');
    await decideContract(w.as('manager'), id, 'renegotiate', 'Cut to 25 licences');
    expect((await w.db.q("select kind, due_on from tasks where status = 'open'"))).toEqual([{ kind: 'serve_notice', due_on: '2026-12-01' }]);
  });
  it('lets whoever looks after a contract open it, count the licences and decide', async () => {
    const holder = w.as('holder'), staff = w.as('staff'), k = { title: 'Print room', supplierId: w.supplier.screens, start: '2026-01-01', end: '2026-12-20', noticeDays: 30, autoRenews: true, annualValue: 600_000, bought: 10 };
    const id = await saveContract(w.as('accountant'), { ...k, ownerId: holder.userId });
    await raiseNotices(w.as('system'));
    expect(await w.db.q("select assignee_id from tasks where entity_id = $1 and status = 'open'", [id])).toEqual([{ assignee_id: holder.userId }]);
    expect([await mayOpenContract(holder, id), await mayOpenContract(staff, id), await mayOpenContract(w.as('assistant'), id)]).toEqual([true, false, true]);
    for (const go of [() => recordUse(staff, id, 7), () => decideContract(staff, id, 'renew', 'Fine'), () => noticeGiven(staff, id, 'Emailed')]) await expect(go()).rejects.toThrow(/role/);
    await expect(recordUse(holder, id, 1.5)).rejects.toThrow(/whole number/);
    await recordUse(holder, id, 7);
    // The question they were asked keeps up with the count, and gives a date that stays true however long it waits.
    expect(await w.db.q("select title, detail from tasks where entity_id = $1 and status = 'open'", [id])).toEqual([{ title: 'Decide on Print room before 20 Nov 2026', detail: '£6,000 a year with Northlight Displays Ltd. It renews by itself. 3 of 10 licences are unused, worth £1,800 a year.' }]);
    expect((await w.db.q('select licences_used, usage_checked_on from contracts where id = $1', [id]))[0]).toEqual({ licences_used: 7, usage_checked_on: holder.today });
    await decideContract(holder, id, 'end', 'Three of ten are unused'); await noticeGiven(holder, id, 'Emailed their account manager');
    expect(await w.db.q("select kind from tasks where entity_id = $1 and status = 'open'", [id])).toEqual([]);
    // Everything else about it still belongs to finance.
    await expect(saveContract(holder, { ...k, ownerId: holder.userId, annualValue: 1 }, id)).rejects.toThrow(/role/);
  });
  it('awards bursaries on assessed need, within the fund and the yearly ceiling', async () => {
    const [f] = await w.db.q("insert into funds (org_id, code, name, restricted) values ($1,'BUR','16 to 19 bursary',true) returning id", [w.org.id]);
    const m = w.as('accountant'), a = (o: object) => assessBursary(m, { studentRef: 'S1024', category: 'vulnerable', year: '2026/27', assessment: 'Care leaver. Seen: letter from the local authority.', needs: [{ what: 'Travel', amount: 90_000 }], award: 90_000, fundId: f.id, ...o });
    await expect(a({})).rejects.toThrow(/£0.00 left/);
    await post(asSystem(m), { date: '2026-10-01', description: 'Bursary grant', source: 'manual', lines: [{ accountId: w.acc('1200'), debit: 500_000 }, { accountId: w.acc('4120'), credit: 500_000, fundId: f.id }] });
    await expect(a({ award: 95_000 })).rejects.toThrow(/more than the assessed need/); await expect(a({ needs: [] })).rejects.toThrow(/actual need/); await expect(a({ assessment: 'ok' })).rejects.toThrow(/evidence/);
    const id = await a({});
    await expect(a({ needs: [{ what: 'Meals', amount: 40_000 }], award: 40_000 })).rejects.toThrow(/limited to £1,200/);
    await expect(decideBursary(m, id, true)).rejects.toThrow(/role/); await decideBursary(w.as('manager'), id, true);
    expect((await fundPositions(w.as('manager'), '2026-09-01', '2027-08-31'))[0]).toMatchObject({ income: 500_000, spent: 90_000, balance: 410_000 });
  });
  it('reminds, waits, escalates and stops when the work is done', async () => {
    const r = await createRequisition(w.as('staff'), { title: 'Cables', departmentId: w.dept('IT'), supplierId: w.supplier.screens, lines: [{ description: 'Cable', qty: 1, unitPrice: 1_000, taxCode: 'S', accountId: w.acc('7100') }] });
    const on = async (d: string) => { w.at(d); const s = await sweep(w.as('manager')); return [s.reminders, s.escalations]; };
    expect(await on('2026-10-16')).toEqual([0, 0]); expect(await on('2026-10-17')).toEqual([1, 0]); expect(await on('2026-10-17')).toEqual([0, 0]); expect(await on('2026-10-19')).toEqual([0, 0]);
    expect(await on('2026-10-20')).toEqual([1, 0]); expect(await on('2026-10-23')).toEqual([1, 1]); expect(await on('2026-10-26')).toEqual([1, 0]);
    const { decideRequisition } = await import('@/server/domain/purchasing'); await decideRequisition(w.as('holder'), r.id, true); await sweep(w.as('manager'));
    expect(await w.db.q("select kind from tasks where status = 'open' and kind like 'escalated%'")).toEqual([]);
  });
  it('treats a changed bank account as a warning sign', async () => {
    await saveSupplier(w.as('assistant'), { name: 'Northlight Displays Ltd', termsDays: 30, sortCode: '400000', accountNumber: '87654321' }, w.supplier.screens);
    expect((await w.db.q('select bank_verified from suppliers where id = $1', [w.supplier.screens]))[0].bank_verified).toBe(false);
    expect((await w.db.q("select priority from tasks where kind = 'verify_bank' and status = 'open'"))[0].priority).toBe('high');
  });
});
