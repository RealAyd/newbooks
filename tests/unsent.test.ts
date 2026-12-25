import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { World, invariants, mail, world } from './world';
import { asSystem } from '@/server/context';
import { sweep } from '@/server/domain/automation';
import { deliver, discardDraft, receive, sendDraft, sendPapers, sentByHand, unsent } from '@/server/domain/mail';
import { approveRun, captureInvoice, decideInvoice, explain, proposeRun, releaseRun, saveSupplier, undoPayment, verifyBank } from '@/server/domain/payables';
import { closeOrder, createRequisition, decideRequisition } from '@/server/domain/purchasing';
import { chaseOverdue, chasedByHand, createSale, recordReceipt, saveCustomer } from '@/server/domain/receivables';

type Post = { to: string; subject: string; text: string; attachments?: { filename: string }[] };
const box = (fail?: Error) => { const got: Post[] = []; return { got, sendMail: async (m: Post) => { if (fail) throw fail; got.push(m); } }; };
const n = async (w: World, sql: string, p: unknown[] = []): Promise<number> => (await w.db.q(`select count(*) as n from ${sql}`, p))[0].n;

describe('what is said to be sent', () => {
  let w: World;
  beforeAll(async () => { w = await world(); });
  afterAll(async () => { expect(await invariants(w)).toEqual({ ok: true, why: [] }); await w.db.close(); });
  const clerk = () => w.as('assistant'), go = (to: ReturnType<typeof box>) => deliver(w.as('system'), undefined, to);
  const sell = (customer: string, date = '2026-10-14') => createSale(clerk(), { customerId: customer, date, lines: [{ description: 'Fit-out stage', qty: 1, unitPrice: 100_000, taxCode: 'S', accountId: w.acc('4000') }] });
  const order = async (supplier: string) => { const r = await createRequisition(w.as('staff'), { title: 'Two stools', departmentId: w.dept('IT'), supplierId: supplier, lines: [{ description: 'Stool', qty: 2, unitPrice: 4_000, taxCode: 'S', accountId: w.acc('7100') }] }); return (await decideRequisition(w.as('holder'), r.id, true)).poId!; };
  const message = async (id: string) => (await w.db.q('select status, to_addr, error from messages where id = $1', [id]))[0];

  it('waits for a person when there is no email, and never goes by itself once there is', async () => {
    const post = box(), s = await mail('off', () => sell(w.customer.harbour)), about = () => unsent(clerk(), 'sales_invoice', [s.id]);
    expect(await mail('off', about)).toMatchObject({ why: 'Email isn\'t connected', error: null });
    await mail('off', async () => { await expect(sendPapers(clerk(), (await about())!.ids)).rejects.toThrow(/isn't connected/); expect(await deliver(w.as('system'))).toBe(0); });
    // The day somebody connects email is not the day for every old invoice to go out.
    expect(await go(post)).toBe(0);
    const now = (await about())!; expect(now.why).toBeNull();
    expect(await sendPapers(clerk(), now.ids)).toBe(1); expect(await go(post)).toBe(1);
    expect(post.got[0]).toMatchObject({ to: 'pay@harbour.example', attachments: [{ filename: `${s.number}.pdf` }] }); expect(await about()).toBeNull();
  });
  it('keeps to what somebody says they sent another way', async () => {
    const s = await mail('off', () => sell(w.customer.harbour)), { ids } = (await unsent(clerk(), 'sales_invoice', [s.id]))!;
    await expect(sentByHand(w.as('holder'), ids)).rejects.toThrow(/role/);
    expect(await sentByHand(clerk(), ids)).toBe(1); expect(await sentByHand(clerk(), ids)).toBe(0);
    expect(await unsent(clerk(), 'sales_invoice', [s.id])).toBeNull(); expect(await go(box())).toBe(0);
    expect((await w.db.q("select summary, actor_name from audit_log where entity_id = $1 and action = 'sent'", [s.id]))[0]).toEqual({ summary: `"Invoice ${s.number} from Test Ltd" sent outside NewBooks`, actor_name: clerk().userName });
  });
  it('carries a new or corrected address to what hasn\'t gone', async () => {
    const details = { name: 'Corner Studio', termsDays: 30, chase: true }, id = await saveCustomer(clerk(), details), s = await sell(id), about = async () => (await unsent(clerk(), 'sales_invoice', [s.id]))!;
    expect((await about()).why).toBe('Corner Studio has no email address');
    const [m] = (await about()).ids;
    await expect(sendDraft(clerk(), m!, 'Hello')).rejects.toThrow(/no email address/);
    await saveCustomer(clerk(), { ...details, email: 'corner@stduio.example' }, id);
    // Somebody still has to say it can go: it may have been posted to them by now.
    expect(await message(m!)).toMatchObject({ status: 'draft', to_addr: 'corner@stduio.example' }); expect((await about()).why).toBeNull();
    await sendPapers(clerk(), [m!]); await go(box(Object.assign(new Error('550 No such user'), { responseCode: 550 })));
    expect(await about()).toMatchObject({ why: null, error: '550 No such user' });
    await saveCustomer(clerk(), { ...details, email: 'corner@studio.example' }, id);
    const post = box(); await sendPapers(clerk(), [m!]); expect(await go(post)).toBe(1); expect(post.got[0]!.to).toBe('corner@studio.example');
    // What has gone keeps the address it went to.
    await saveCustomer(clerk(), { ...details, email: 'other@studio.example' }, id); expect(await message(m!)).toMatchObject({ status: 'sent', to_addr: 'corner@studio.example' });
    // Taken away before it goes, there is nowhere to send it.
    const next = await sell(id); await saveCustomer(clerk(), details, id);
    expect(await go(box())).toBe(0); expect((await unsent(clerk(), 'sales_invoice', [next.id]))!.why).toBe('Corner Studio has no email address');
    await sentByHand(clerk(), (await unsent(clerk(), 'sales_invoice', [next.id]))!.ids);
  });
  it('answers whoever asked, even when the supplier\'s own address changes', async () => {
    const { replyId } = await receive(w.as('system'), { from: 'jo@screens.example', subject: 'Payment', body: 'Has anything been paid?', attachments: [] });
    const [s] = await w.db.q('select * from suppliers where id = $1', [w.supplier.screens]);
    const from = (await message(replyId!)).to_addr;
    await saveSupplier(clerk(), { name: s.name, email: from === s.email ? 'accounts@elsewhere.example' : s.email, termsDays: s.terms_days, sortCode: s.bank_sort_code, accountNumber: s.bank_account, defaultAccountId: s.default_account_id }, s.id);
    expect((await message(replyId!)).to_addr).toBe(from); await discardDraft(clerk(), replyId!);
    await saveSupplier(clerk(), { name: s.name, email: s.email, termsDays: s.terms_days, sortCode: s.bank_sort_code, accountNumber: s.bank_account, defaultAccountId: s.default_account_id }, s.id);
  });
  it('tells a supplier about remittance advice only when it went', async () => {
    const id = await saveSupplier(clerk(), { name: 'Bell & Rope', termsDays: 0, sortCode: '20-11-43', accountNumber: '31926819', defaultAccountId: w.acc('7100') });
    await verifyBank(w.as('manager'), id, 'Called the number on their van');
    const paid = async (ref: string) => {
      const i = await captureInvoice(clerk(), { supplierId: id, supplierRef: ref, invoiceDate: '2026-10-14', departmentId: w.dept('IT'), lines: [{ description: 'Rope', qty: 1, unitPrice: 5_000, taxCode: 'S', accountId: w.acc('7100') }] });
      await decideInvoice(w.as('holder'), i.id, true);
      const run = await proposeRun(clerk(), '2026-10-14', w.bank); await approveRun(w.as('manager'), run.id);
      return { invoice: i.id, payments: (await releaseRun(clerk(), run.id)).payments };
    };
    const a = await paid('BR-1'), said = async (inv: string) => (await explain(clerk(), inv)).external;
    expect(await said(a.invoice)).toBe('Invoice BR-1 for £60.00 was paid on 14 Oct 2026, reference PAY-00001.');
    expect(await unsent(clerk(), 'remittance', a.payments)).toMatchObject({ why: 'Bell & Rope has no email address' });
    await sentByHand(clerk(), (await unsent(clerk(), 'remittance', a.payments))!.ids);
    expect(await said(a.invoice)).toMatch(/reference PAY-00001\. Remittance advice has been sent\.$/);
    // The bank sent the second one back before anybody was told, so nobody should be.
    const b = await paid('BR-2'); await undoPayment(w.as('manager'), b.payments[0]!, { reason: 'Account closed', date: '2026-10-14', returned: true });
    expect(await unsent(clerk(), 'remittance', b.payments)).toBeNull(); expect(await n(w, "messages where entity_id = $1 and status = 'discarded'", [b.payments[0]])).toBe(1);
  });
  it('drops an order that was closed before the supplier heard of it', async () => {
    const po = await mail('off', () => order(w.supplier.small)); expect(await unsent(clerk(), 'purchase_order', [po])).not.toBeNull();
    await closeOrder(clerk(), po, 'Bought in a shop'); expect(await unsent(clerk(), 'purchase_order', [po])).toBeNull(); expect(await go(box())).toBe(0);
  });
  it('gives back to a person what the mail server couldn\'t take for a week', async () => {
    const s = await sell(w.customer.harbour), [m] = await w.db.q("select id from messages where entity_id = $1", [s.id]);
    await w.db.q("update messages set queued_at = now() - interval '8 days', error = 'connect ETIMEDOUT' where id = $1", [m.id]);
    expect(await go(box())).toBe(0); expect(await message(m.id)).toMatchObject({ status: 'failed', error: 'connect ETIMEDOUT' });
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    // Written long ago, but somebody has just looked at it. It has another week, and a server that asks for patience gets it.
    await w.db.q("update messages set created_at = now() - interval '40 days' where id = $1", [m.id]); await sendPapers(clerk(), [m.id]);
    expect(await go(box(Object.assign(new Error('451 Try later'), { responseCode: 451 })))).toBe(0); expect((await message(m.id)).status).toBe('queued');
    await w.db.q('update messages set claimed_at = null where id = $1', [m.id]); expect(await go(box())).toBe(1); quiet.mockRestore();
  });
});

describe('chasing and reminding without email', () => {
  let w: World, sale: string, id: string;
  beforeAll(async () => {
    w = await world();
    id = await saveCustomer(w.as('assistant'), { name: 'Corner Studio', termsDays: 30, chase: true });
    sale = (await createSale(w.as('assistant'), { customerId: id, date: '2026-09-01', lines: [{ description: 'Fit-out stage', qty: 1, unitPrice: 100_000, taxCode: 'S', accountId: w.acc('4000') }] })).id;
  });
  afterAll(() => w.db.close());
  const chase = () => chaseOverdue(asSystem(w.as('manager'))), state = async () => (await w.db.q('select chase_stage, last_chased from ar_invoices where id = $1', [sale]))[0];
  const tasks = (kind: string) => w.db.q("select title, detail, assignee_role from tasks where kind = $1 and status = 'open'", [kind]);

  it('asks somebody to chase a customer it can\'t write to, and claims nothing', async () => {
    expect(await chase()).toBe(0); expect(await chase()).toBe(0);
    expect(await state()).toEqual({ chase_stage: 0, last_chased: null }); expect(await n(w, "messages where kind = 'chase'")).toBe(0); expect(await n(w, "automation_log where kind = 'chase'")).toBe(0);
    expect(await tasks('chase_customer')).toEqual([{ title: 'Chase Corner Studio for £1,200.00', detail: 'Corner Studio has no email address, so NewBooks can\'t remind them. INV-00001 was due on 1 Oct 2026.', assignee_role: 'finance_assistant' }]);
  });
  it('counts what a person did as the reminder, and comes back to it a week later', async () => {
    await expect(chasedByHand(w.as('assistant'), id, ' ')).rejects.toThrow(/how you chased/); await expect(chasedByHand(w.as('holder'), id, 'Rang')).rejects.toThrow(/role/);
    await chasedByHand(w.as('assistant'), id, 'Rang them. They will pay on Friday');
    expect(await state()).toEqual({ chase_stage: 1, last_chased: '2026-10-14' }); expect(await tasks('chase_customer')).toEqual([]);
    expect((await w.db.q("select summary from audit_log where entity_id = $1 and action = 'chased'", [sale]))[0].summary).toBe('Corner Studio chased about INV-00001. Rang them. They will pay on Friday.');
    w.at('2026-10-20'); await chase(); expect(await tasks('chase_customer')).toEqual([]);
    w.at('2026-10-21'); await chase(); expect(await tasks('chase_customer')).toHaveLength(1);
  });
  it('takes over as soon as there is an address, and the task goes', async () => {
    await saveCustomer(w.as('assistant'), { name: 'Corner Studio', email: 'corner@studio.example', termsDays: 30, chase: true }, id);
    expect(await chase()).toBe(1); expect(await tasks('chase_customer')).toEqual([]); expect(await state()).toEqual({ chase_stage: 2, last_chased: '2026-10-21' });
    // Somebody has already spoken to them, so it doesn't say "we wrote".
    expect((await w.db.q("select body from messages where kind = 'chase'"))[0].body).toContain('We contacted you recently');
  });
  it('ends a call that has been made, and says nothing is late once it is paid', async () => {
    w.at('2026-11-05'); expect(await chase()).toBe(1); expect(await tasks('call_customer')).toHaveLength(1);
    await chasedByHand(w.as('manager'), id, 'Spoke to the owner'); expect(await tasks('call_customer')).toEqual([]);
    await mail('off', async () => { await saveCustomer(w.as('assistant'), { name: 'Corner Studio', termsDays: 30, chase: true }, id); });
    await recordReceipt(w.as('assistant'), { customerId: id, date: '2026-11-05', amount: 120_000, bankAccountId: w.bank, allocate: 'auto' });
    await expect(chasedByHand(w.as('assistant'), id, 'Rang again')).rejects.toThrow('Nothing they owe is late.');
  });
  it('doesn\'t say it reminded a colleague, and tells somebody who can ask them', async () => {
    w.at('2026-11-10');
    const r = await createRequisition(w.as('staff'), { title: 'Two stools', departmentId: w.dept('IT'), supplierId: w.supplier.small, neededBy: '2026-11-12', lines: [{ description: 'Stool', qty: 2, unitPrice: 4_000, taxCode: 'S', accountId: w.acc('7100') }] });
    const po = (await decideRequisition(w.as('holder'), r.id, true)).poId!, waiting = async () => (await w.db.q("select reminders, escalated from tasks where kind = 'confirm_receipt' and entity_id = $1", [po]))[0], round = () => mail('off', () => sweep(asSystem(w.as('manager'))));
    w.at('2026-11-17'); expect(await round()).toMatchObject({ reminders: 0, escalations: 0 }); expect(await waiting()).toEqual({ reminders: 0, escalated: false });
    w.at('2026-11-19'); expect(await round()).toMatchObject({ reminders: 0, escalations: 1 }); expect(await waiting()).toEqual({ reminders: 0, escalated: true });
    const [t] = await tasks('escalated_confirm_receipt'); expect(t!.title).toMatch(/^Still not done: /); expect(t!.detail).toContain('since 10 Nov 2026. Email isn\'t connected, so NewBooks hasn\'t reminded them.');
    expect(await n(w, "messages where kind = 'reminder'")).toBe(0); expect(await n(w, "automation_log where kind = 'reminder'")).toBe(0);
    // Once there is email, it reminds them itself.
    expect(await sweep(asSystem(w.as('manager')))).toMatchObject({ reminders: 1, escalations: 0 });
  });
});
