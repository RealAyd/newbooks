import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { World, invariants, world } from './world';
import type { Ctx } from '@/server/context';
import { addMember, ctxFor } from '@/server/org';
import { attach, docsFor } from '@/server/domain/documents';
import { dealtWith, receive, reply } from '@/server/domain/mail';
import { approveRun, canApprove, captureInvoice, decideInvoice, explain, mayOpenInvoice, payList, proposeRun, releaseRun, saveSupplier, verifyBank } from '@/server/domain/payables';
import { createRequisition, decideRequisition, mayOpen, recordReceipt, withdraw } from '@/server/domain/purchasing';

const text = (name: string, body = name) => ({ name, bytes: new TextEncoder().encode(body) });
describe('who can see and change what', () => {
  let w: World, other: Ctx, boss: Ctx;
  const person = async (name: string, role: 'staff' | 'budget_holder', dept: string): Promise<Ctx> => {
    const [u] = await w.db.q("insert into users (email, name, password_hash) values ($1,$2,'none') returning id", [`${name}@else.example`, name]);
    await addMember(w.as('director'), { name, email: `${name}@else.example`, role, departmentId: w.dept(dept), approvalLimit: role === 'budget_holder' ? 100_000 : 0 });
    return (await ctxFor(w.db, w.org.id, u.id, w.as('staff').today))!;
  };
  const request = (title = 'Desk lamp') => createRequisition(w.as('staff'), { title, departmentId: w.dept('IT'), supplierId: w.supplier.screens, lines: [{ description: title, qty: 2, unitPrice: 3_000, taxCode: 'S', accountId: w.acc('7100') }] });
  beforeAll(async () => { w = await world(); other = await person('Oti', 'staff', 'OPS'); boss = await person('Bo', 'budget_holder', 'OPS'); });
  afterAll(() => w.db.close());

  it('shows a request and its order to the people involved and to finance, and to nobody else', async () => {
    const r = await request(), d = await decideRequisition(w.as('holder'), r.id, true);
    for (const who of ['staff', 'holder', 'assistant', 'auditor']) { expect(await mayOpen(w.as(who), 'requisition', r.id)).toBe(true); expect(await mayOpen(w.as(who), 'po', d.poId!)).toBe(true); }
    for (const c of [other, boss]) { expect(await mayOpen(c, 'requisition', r.id)).toBe(false); expect(await mayOpen(c, 'po', d.poId!)).toBe(false); }
  });
  it('lets the person who asked withdraw a request, and gives the budget back', async () => {
    const r = await request('Standing desk');
    await expect(withdraw(w.as('holder'), r.id)).rejects.toThrow(/Only the person who asked/);
    await withdraw(w.as('staff'), r.id);
    expect((await w.db.q("select status from requisitions where id = $1", [r.id]))[0].status).toBe('cancelled');
    expect(await w.db.q("select 1 from tasks where entity_id = $1 and status = 'open'", [r.id])).toHaveLength(0);
    expect(await w.db.q("select 1 from approvals where entity_id = $1 and status = 'waiting'", [r.id])).toHaveLength(0);
    await expect(withdraw(w.as('staff'), r.id)).rejects.toThrow(/already been cancelled/);
    await expect(decideRequisition(w.as('holder'), r.id, true)).rejects.toThrow();
  });
  it('lets people add papers to their own request, but not to anyone else\'s or to finance records', async () => {
    const r = await request('Monitor arm');
    expect(await attach(w.as('staff'), 'requisition', r.id, [text('quote.txt'), text('photo.txt', 'another')])).toBe(2);
    expect((await docsFor(w.as('assistant'), 'requisition', r.id)).map((d) => d.filename).sort()).toEqual(['photo.txt', 'quote.txt']);
    await expect(attach(other, 'requisition', r.id, [text('x.txt')])).rejects.toThrow();
    await expect(attach(w.as('staff'), 'supplier', w.supplier.screens, [text('x.txt')])).rejects.toThrow();
    await expect(attach(w.as('assistant'), 'users', r.id, [text('x.txt')])).rejects.toThrow(/kind of record/);
    await expect(attach(w.as('assistant'), 'requisition', w.supplier.screens, [text('x.txt')])).rejects.toThrow(/not found/);
    await expect(attach(w.as('assistant'), 'requisition', r.id, [])).rejects.toThrow(/Choose a file/);
  });
  it('shows an invoice to the budget holder who has to approve it, and tells the person who typed it in that someone else must', async () => {
    const i = await captureInvoice(w.as('assistant'), { supplierId: w.supplier.clean, supplierRef: 'BC-1', invoiceDate: '2026-10-12', departmentId: w.dept('IT'), lines: [{ description: 'Deep clean', qty: 1, unitPrice: 20_000, taxCode: 'S', accountId: w.acc('7100') }] });
    expect(i.status).toBe('approval');
    expect(await mayOpenInvoice(w.as('holder'), i.id)).toBe(true);
    expect(await mayOpenInvoice(boss, i.id)).toBe(false);
    expect(await mayOpenInvoice(w.as('staff'), i.id)).toBe(false);
    expect(await canApprove(w.as('holder'), i.id)).toEqual({ ok: true, both: false, why: '' });
    expect(await canApprove(w.as('assistant'), i.id)).toEqual({ ok: false });
    const own = await captureInvoice(w.as('manager'), { supplierId: w.supplier.clean, supplierRef: 'BC-2', invoiceDate: '2026-10-12', departmentId: w.dept('IT'), lines: [{ description: 'Window clean', qty: 1, unitPrice: 9_000, taxCode: 'S', accountId: w.acc('7100') }] });
    expect(await canApprove(w.as('manager'), own.id)).toMatchObject({ ok: false, why: expect.stringContaining('someone else') });
    await decideInvoice(w.as('holder'), i.id, true); await decideInvoice(w.as('holder'), own.id, true);
    expect(await canApprove(w.as('holder'), i.id)).toEqual({ ok: false });
  });
  it('gives out the payment list only after approval, and explains an invoice whose bank details are unchecked', async () => {
    const run = await proposeRun(w.as('assistant'), '2026-10-14', w.bank, '2026-12-31');
    await expect(payList(w.as('assistant'), run.id)).rejects.toThrow(/approved before/);
    await expect(payList(w.as('auditor'), run.id)).rejects.toThrow(/role/);
    await approveRun(w.as('manager'), run.id);
    const list = await payList(w.as('assistant'), run.id);
    expect(list.lines).toEqual([{ supplier_id: w.supplier.clean, name: 'Brightway Cleaning Ltd', sort_code: '200000', account: '12345678', iban: '', bic: '', amount: 34_800, reference: list.number }]);
    // Bank details changed at the last minute stop the list as well as the payment.
    const s = { name: 'Brightway Cleaning Ltd', email: 'accounts@clean.example', vatNumber: 'GB111222333', termsDays: 30, sortCode: '20-00-00', accountNumber: '87654321' };
    await saveSupplier(w.as('assistant'), s, w.supplier.clean);
    await expect(payList(w.as('assistant'), run.id)).rejects.toThrow(/bank details changed/);
    await expect(releaseRun(w.as('assistant'), run.id)).rejects.toThrow(/bank details changed/);
    // Checking the new ones doesn't put them in place of the account that was approved. A payment made to that one before the change is recorded when somebody says so.
    await verifyBank(w.as('manager'), w.supplier.clean, 'Rang the number on their first invoice');
    await expect(payList(w.as('assistant'), run.id)).rejects.toThrow(/bank details changed/);
    expect(await releaseRun(w.as('assistant'), run.id, {}, { went: true })).toMatchObject({ payments: [expect.any(String)], total: 34_800, currency: 'GBP' });
    // Afterwards the list still shows where the money went, whatever happens to the supplier's record.
    await saveSupplier(w.as('assistant'), { ...s, accountNumber: '99990000' }, w.supplier.clean);
    expect((await payList(w.as('assistant'), run.id)).lines.map((l) => l.account)).toEqual(['12345678']);

    const o = await request('Paper'), d = await decideRequisition(w.as('holder'), o.id, true), [l] = await w.db.q('select id from po_lines where po_id = $1', [d.poId]);
    await recordReceipt(w.as('staff'), d.poId!, [{ poLineId: l.id, qty: 2 }]);
    const i = await captureInvoice(w.as('assistant'), { supplierId: w.supplier.screens, supplierRef: 'ND-900', invoiceDate: '2026-10-12', poNumber: d.poNumber, lines: [{ description: 'Paper', qty: 2, unitPrice: 3_000, taxCode: 'S' }] });
    expect((await explain(w.as('assistant'), i.id)).stage).toBe('Ready to pay');
    await saveSupplier(w.as('assistant'), { name: 'Northlight Displays Ltd', email: 'accounts@screens.example', vatNumber: 'GB987654321', termsDays: 30, sortCode: '20-00-00', accountNumber: '11112222' }, w.supplier.screens);
    expect(await explain(w.as('assistant'), i.id)).toMatchObject({ stage: 'Approved', internal: expect.stringContaining('checked by a second person'), external: expect.stringContaining('confirm your bank details by phone') });
    expect(await invariants(w)).toEqual({ ok: true, why: [] });
  });
  it('closes a message that needed a person once it is answered or needs no answer', async () => {
    const m = (subject: string) => receive(w.as('system'), { from: 'someone@new.example', to: 'accounts@test.example', subject, body: 'Hello', attachments: [] });
    const tasks = async (id: string) => (await w.db.q("select status from tasks where entity_id = $1 and kind = 'read_message'", [id])).map((t) => t.status);
    const a = await m('Can we meet?'), b = await m('A brochure');
    expect(await tasks(a.messageId)).toEqual(['open']);
    await expect(reply(w.as('staff'), a.messageId, 'Yes')).rejects.toThrow(/role/);
    await expect(reply(w.as('assistant'), a.messageId, ' ')).rejects.toThrow(/Write the reply/);
    await reply(w.as('assistant'), a.messageId, 'Tuesday at ten would suit us.');
    expect(await tasks(a.messageId)).toEqual(['done']);
    const [out] = await w.db.q("select to_addr, subject, body, in_reply_to from messages where direction = 'out' and in_reply_to = $1", [a.messageId]);
    expect(out).toEqual({ to_addr: 'someone@new.example', subject: 'Re: Can we meet?', body: 'Tuesday at ten would suit us.', in_reply_to: a.messageId });
    await dealtWith(w.as('assistant'), b.messageId);
    expect(await tasks(b.messageId)).toEqual(['done']);
  });
});
