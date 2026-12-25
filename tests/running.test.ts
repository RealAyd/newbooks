import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { World, freshDb, invariants, mail, world } from './world';
import { changePassword, checkSignIn, demoOn, demoPeople, demoSession, endOthers, linkWorks, passwordLink, readSession, startSession, useLink } from '@/server/auth';
import { sendMessage } from '@/server/core';
import { addMember, ctxFor, saveBank, saveDepartment, setPassword, signUp, updateMember } from '@/server/org';
import { rounds } from '@/server/domain/automation';
import { bankAccounts, importStatement } from '@/server/domain/banking';
import { closeChecksFor } from '@/server/domain/close';
import { noticeGiven, decideContract, saveContract } from '@/server/domain/contracts';
import { boxOf, deliver, enterChecked, reading, receive, sendDraft } from '@/server/domain/mail';
import { captureInvoice, decideInvoice, explain } from '@/server/domain/payables';
import { askAbout, portal, sendInvoices, theirOrders } from '@/server/domain/portal';
import { createRequisition, decideRequisition, recordReceipt } from '@/server/domain/purchasing';
import { bodyUpTo, orgFor, readMail, strong, trusted, words } from '@/server/inbound';
import type { Db } from '@/server/db/client';
import type { Ctx } from '@/server/context';
import { paper } from '@/lib/pdf';
import { money } from '@/lib/money';

/** Ten ordered, eight received, ten invoiced: the position in which a supplier starts asking. */
async function shortDelivery(w: World, ref = 'NL-4471'): Promise<{ po: string; line: string; inv: string }> {
  const r = await createRequisition(w.as('staff'), { title: 'Ten monitors', departmentId: w.dept('IT'), supplierId: w.supplier.screens, neededBy: '2026-10-20', lines: [{ description: '27 inch monitor', qty: 10, unitPrice: 18_500, taxCode: 'S', accountId: w.acc('7100') }] });
  const po = (await decideRequisition(w.as('holder'), r.id, true)).poId!, [l] = await w.db.q('select id from po_lines where po_id = $1', [po]), [o] = await w.db.q('select number from purchase_orders where id = $1', [po]);
  await recordReceipt(w.as('staff'), po, [{ poLineId: l.id, qty: 8 }]);
  const i = await captureInvoice(w.as('assistant'), { supplierId: w.supplier.screens, supplierRef: ref, invoiceDate: '2026-10-14', poNumber: o.number, lines: [{ description: '27 inch monitor', qty: 10, unitPrice: 18_500, taxCode: 'S' }], vat: 37_000, gross: 222_000 });
  return { po, line: l.id, inv: i.id };
}
type Post = { to: string; subject: string; text: string; from: unknown; replyTo?: string };
const mailbox = (fail: (to: string) => unknown = () => null) => { const sent: Post[] = []; return { sent, sendMail: async (m: Post) => { const e = fail(m.to); if (e) throw e; sent.push(m); } }; };
const queue = (c: Ctx, to: string) => sendMessage(c, { kind: 'chase', to, status: 'queued', subject: `For ${to}`, body: 'Hello' });
const states = async (w: World, ids: string[]) => Promise.all(ids.map(async (id) => (await w.db.q('select status, error, claimed_at is not null as claimed from messages where id = $1', [id]))[0]));

describe('email that leaves', () => {
  let w: World, po: string;
  beforeAll(async () => { w = await world(); ({ po } = await shortDelivery(w)); });
  afterAll(() => w.db.close());
  const reminders = () => w.db.q("select * from messages where kind = 'reminder' order by created_at");

  it('reminds the receiver by email as soon as the supplier asks, and only once a day', async () => {
    const ask = () => receive(w.as('system'), { from: 'Jo <accounts@screens.example>', subject: 'Invoice NL-4471', body: 'When will this be paid?', attachments: [] });
    const r = await ask(), [to] = await w.db.q('select email from users where id = $1', [w.as('staff').userId]);
    expect(r.replyId).toBeTruthy();
    const [m] = await reminders();
    expect(m).toMatchObject({ direction: 'out', status: 'queued', to_addr: to.email }); expect(m.body).toContain('Northlight Displays Ltd has asked when invoice NL-4471 will be paid.');
    await ask(); expect(await reminders()).toHaveLength(1);
    expect((await w.db.q("select reminders, last_reminded from tasks where kind = 'confirm_receipt' and entity_id = $1", [po]))[0]).toEqual({ reminders: 1, last_reminded: '2026-10-14' });
  });
  it('says so when the invoice asked about never arrived, without bothering a colleague about another one', async () => {
    w.at('2026-10-15');
    const r = await receive(w.as('system'), { from: 'accounts@screens.example', subject: 'Payment', body: 'Please pay invoice NL-9999 for the stands.', attachments: [] });
    const [m] = await w.db.q('select body, status from messages where id = $1', [r.replyId]);
    expect(m.status).toBe('draft'); expect(m.body).toContain('We have no record of invoice NL-9999.'); expect(m.body).not.toContain('invoice for');
    expect(await reminders()).toHaveLength(1);
  });
  it('sends each message once, even when two runs start together', async () => {
    const box = mailbox(), due = (await w.db.q("select count(*) as n from messages where direction = 'out' and status = 'queued'"))[0].n;
    const [a, b] = await Promise.all([deliver(w.as('system'), undefined, box), deliver(w.as('system'), undefined, box)]);
    expect(due).toBeGreaterThan(1); expect(a + b).toBe(due); expect(box.sent).toHaveLength(due); expect(new Set(box.sent.map((m) => m.subject + m.to)).size).toBe(due);
    expect(box.sent[0].from).toMatchObject({ name: 'Test Ltd' });
    expect(await w.db.q("select 1 from messages where direction = 'out' and status = 'queued'")).toEqual([]);
    // A reply that nobody has checked is still waiting for them.
    expect(await w.db.q("select 1 from messages where status = 'draft'")).toHaveLength(3);
  });
  it('holds nothing up while the mail server answers', async () => {
    await queue(w.as('system'), 'slow@one.example');
    // The embedded database has one connection, so this would never finish if messages were sent inside a transaction.
    expect(await deliver(w.as('system'), undefined, { sendMail: () => w.db.tx((d) => d.q('select 1')) })).toBe(1);
  });
  it('keeps everything and tries again when the mail server can\'t be reached', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {}), ids = [await queue(w.as('system'), 'a@one.example'), await queue(w.as('system'), 'b@one.example')];
    let tries = 0; const away = mailbox(() => { tries++; return Object.assign(new Error('connect ECONNREFUSED 10.0.0.1:587'), { code: 'ESOCKET' }); });
    expect(await deliver(w.as('system'), undefined, away)).toBe(0); expect(tries).toBe(1);
    expect(await states(w, ids)).toEqual([{ status: 'queued', error: 'connect ECONNREFUSED 10.0.0.1:587', claimed: false }, { status: 'queued', error: null, claimed: false }]);
    expect(await deliver(w.as('system'), undefined, mailbox())).toBe(2);
    expect(await states(w, ids)).toEqual([{ status: 'sent', error: null, claimed: false }, { status: 'sent', error: null, claimed: false }]);
    quiet.mockRestore();
  });
  it('waits when a server asks it to, and gives up on an address that doesn\'t exist', async () => {
    const ids = [await queue(w.as('system'), 'later@one.example'), await queue(w.as('system'), 'nobody@one.example'), await queue(w.as('system'), 'fine@one.example')];
    const picky = mailbox((to) => (to.startsWith('later') ? Object.assign(new Error('451 Try again later'), { code: 'EENVELOPE', responseCode: 451 }) : to.startsWith('nobody') ? Object.assign(new Error('550 No such user'), { code: 'EENVELOPE', responseCode: 550 }) : null));
    expect(await deliver(w.as('system'), undefined, picky)).toBe(1);
    expect(await states(w, ids)).toEqual([{ status: 'queued', error: '451 Try again later', claimed: true }, { status: 'failed', error: '550 No such user', claimed: false }, { status: 'sent', error: null, claimed: false }]);
    expect(await deliver(w.as('system'), undefined, mailbox())).toBe(0);
    await w.db.q("update messages set claimed_at = now() - interval '11 minutes' where id = $1", [ids[0]]);
    expect(await deliver(w.as('system'), undefined, mailbox())).toBe(1);
    // Somebody can correct the message and send it again. If the mail server is away by then, it waits and goes with the next round.
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await mail('away', () => sendDraft(w.as('assistant'), ids[1]!, 'Hello again'))).toBe(false); expect((await states(w, [ids[1]!]))[0]).toMatchObject({ status: 'queued', claimed: false }); quiet.mockRestore();
  });
  it.each(['demo', 'trial'])('never sends anything from a %s organisation', async (kind) => {
    const c = w.as('system'), id = await queue(c, 'real.customer@one.example'), box = mailbox();
    expect(await deliver({ ...c, org: { ...c.org, settings: { ...c.org.settings, [kind]: true } } }, undefined, box)).toBeGreaterThan(0);
    expect(box.sent).toEqual([]); expect((await states(w, [id]))[0].status).toBe('sent');
  });
  it('knows an invoice by its number with or without the letters, and never by part of another', async () => {
    const ask = async (body: string) => { const r = await receive(w.as('system'), { from: 'accounts@screens.example', subject: 'Payment', body, attachments: [] }); return (await w.db.q('select body from messages where id = $1', [r.replyId]))[0].body as string; };
    expect(await ask('When will invoice 4471 be paid?')).not.toContain('no record');
    expect(await ask('When will invoice NL-44715 be paid?')).toContain('We have no record of invoice NL-44715.');
    expect(await ask('Please call 020 4471 5522 about invoice NL-4471')).not.toContain('no record');
  });
});

describe('email that arrives', () => {
  let db: Db, a: World, b: World;
  beforeAll(async () => { db = await freshDb(); a = await world({ db, name: 'One Ltd' }); });
  afterAll(() => db.close());
  const b64 = (s: string) => Buffer.from(s).toString('base64');

  it('understands Postmark, and leaves out the logo in a signature', () => {
    const m = readMail({ From: 'Jo Lindqvist <jo@screens.example>', To: 'x@in.example', OriginalRecipient: 'abcdef012345@in.example', Subject: 'Invoice', TextBody: '', HtmlBody: '<style>p{}</style><p>Please find <b>our</b> invoice</p><p>Tom &amp; Jo &#163;5</p><img src="cid:logo1">', MessageID: 'm-1', Headers: [{ Name: 'X-Spam-Status', Value: 'No' }],
      Attachments: [{ Name: 'logo.png', Content: b64('png'), ContentType: 'image/png', ContentID: '<logo1>' }, { Name: 'NL-1.pdf', Content: b64('%PDF'), ContentType: 'application/pdf', ContentID: '' }] })!;
    expect(m).toMatchObject({ from: 'Jo Lindqvist <jo@screens.example>', to: ['abcdef012345@in.example', 'x@in.example'], ref: 'm-1', automatic: false, body: 'Please find our invoice\nTom & Jo £5' });
    expect(m.attachments.map((x) => [x.name, Buffer.from(x.bytes).toString()])).toEqual([['NL-1.pdf', '%PDF']]);
    expect(readMail({ From: 'a@b.example', Headers: [{ Name: 'Auto-Submitted', Value: 'auto-replied' }] })!.automatic).toBe(true);
    expect(readMail({ From: 'a@b.example', Headers: [{ Name: 'Auto-Submitted', Value: 'no' }] })!.automatic).toBe(false);
  });
  it('understands a plain shape from anything else, and refuses what it can\'t read', () => {
    expect(readMail({ from: 'a@b.example', to: 'c@d.example', subject: null, text: 'Hello', id: '7', attachments: [{ name: 'x.pdf', content: b64('%PDF') }] })).toMatchObject({ to: ['c@d.example'], subject: '', body: 'Hello', ref: '7', automatic: false });
    for (const bad of [null, 'text', {}, { from: 5 }, { from: 'a', attachments: [{ name: 'x' }] }]) expect(readMail(bad)).toBeNull();
    expect(words('<p>One</p>\n<script>alert(1)</script><p>Two&nbsp;&lt;3</p>')).toBe('One\n\nTwo <3');
  });
  it('lets in only a request with the right secret', async () => {
    const q = (h?: string) => new Request('http://x/', { headers: h ? { authorization: h } : {} }), s = 'a-long-enough-secret';
    expect([q(`Bearer ${s}`), q(`Basic ${b64(`anyone:${s}`)}`)].map((r) => trusted(r, s))).toEqual([true, true]);
    expect([q(), q('Bearer'), q('Bearer wrong'), q(`Basic ${b64('wrong')}`), q(s)].map((r) => trusted(r, s))).toEqual([false, false, false, false, false]);
    expect([undefined, '', 'short', s].map((x) => strong(x))).toEqual([false, false, false, true]);
    expect(await bodyUpTo(new Request('http://x/', { method: 'POST', body: 'twelve bytes' }), 12)).toBe('twelve bytes'); expect(await bodyUpTo(new Request('http://x/', { method: 'POST', body: 'twelve bytes' }), 11)).toBeNull();
  });
  it('finds the organisation an address belongs to', async () => {
    const who = async (org: string | null, ...to: string[]) => (await orgFor(db, { org, to }))?.name ?? null;
    expect(await who(null, 'bills@anything.example')).toBe('One Ltd');
    b = await world({ db, name: 'Two Ltd' });
    // With more than one, an address that names nobody is refused, because guessing could show one organisation another's bills.
    expect(await who(null, 'bills@anything.example')).toBeNull(); expect(await who(null, `${boxOf(b.org.id)}@in.example`)).toBe('Two Ltd');
    expect(await who(null, `bills+${boxOf(a.org.id)}@in.example`)).toBe('One Ltd'); expect(await who(null, `"Accounts" <${boxOf(b.org.id).toUpperCase()}@in.example>`)).toBe('Two Ltd');
    expect(await who(null, '000000000000@in.example')).toBeNull(); expect(await who(b.org.id)).toBe('Two Ltd'); expect(await who('not an id')).toBeNull();
  });
  it('takes in a message once, however often it is delivered, and survives stray characters', async () => {
    const m = { from: 'someone@elsewhere.example', subject: 'Hello\u0000', body: 'One\u0000 two', attachments: [], ref: 'm-9' };
    const first = await receive(a.as('system'), m), again = await receive(a.as('system'), m);
    expect(again).toMatchObject({ messageId: first.messageId, outcome: 'This message had already arrived.' });
    expect(await db.q("select subject, body from messages where external_id = 'm-9'")).toEqual([{ subject: 'Hello', body: 'One two' }]);
    // The same reference at another organisation is a different message.
    expect((await receive(b.as('system'), m)).messageId).not.toBe(first.messageId);
  });
});

/** A supplier's PDF as it would arrive. */
const bill = (o: { ref: string; item: string; qty: number; unit: number; po?: string }) => {
  const net = o.qty * o.unit, vat = net / 5;
  return paper({ title: 'Invoice', from: { name: 'Northlight Displays Ltd', lines: ['4 Canal Street, Leeds LS1 4AB', 'VAT number GB 987 6543 21'] }, to: { name: 'Test Ltd', lines: ['1 High Street, York'] }, meta: [['Invoice number', o.ref], ['Invoice date', '14 October 2026'], ...(o.po ? [['Your order', o.po] as [string, string]] : [])],
    columns: [{ label: 'Description', w: 245 }, { label: 'Quantity', w: 55, right: true }, { label: 'Unit price', w: 75, right: true }, { label: 'VAT', w: 50, right: true }, { label: 'Net', w: 74, right: true }], rows: [[o.item, String(o.qty), money(o.unit), '20%', money(net)]], totals: [['Net total', money(net)], ['VAT', money(vat)], ['Total due', money(net + vat)]] });
};
describe('invoices that arrive by email', () => {
  let w: World;
  beforeAll(async () => { w = await world(); await shortDelivery(w); });
  afterAll(() => w.db.close());
  const post = (body: string, ref: string, o: Partial<Parameters<typeof bill>[0]> = {}) => receive(w.as('system'), { from: 'accounts@screens.example', subject: `Invoice ${ref}`, body, attachments: [{ name: `${ref}.pdf`, bytes: bill({ ref, item: '27 inch monitor', qty: 10, unit: 18_500, ...o }) }] });
  const checks = () => w.db.q("select title, detail, entity_id from tasks where kind = 'review_document' and status = 'open' order by created_on, title");

  it('keeps one it can\'t place, and says what is missing', async () => {
    const r = await post('Attached.', 'NL-20', { item: 'Spare stands', qty: 2, unit: 4_000 });
    expect(r).toMatchObject({ invoices: [], replyId: null, files: [{ invoiceId: null, had: false, problem: null }] });
    const [t] = await checks(); expect(t).toMatchObject({ title: 'Check an invoice from Northlight Displays Ltd', detail: 'Choose an account for Spare stands.' });
    // The person who opens it is told the same thing, and looking changes nothing.
    expect((await reading(w.as('assistant'), t.entity_id)).problems).toEqual(['Choose an account for Spare stands.']); expect(await w.db.q("select 1 from ap_invoices where supplier_ref = 'NL-20'")).toEqual([]);
    await enterChecked(w.as('assistant'), t.entity_id, { supplierId: w.supplier.screens, supplierRef: 'NL-20', invoiceDate: '2026-10-14', departmentId: w.dept('IT'), lines: [{ description: 'Spare stands', qty: 2, unitPrice: 4_000, taxCode: 'S', accountId: w.acc('7100') }] });
    expect(await checks()).toEqual([]);
  });
  it('makes no work out of a second copy, unless the amount has changed', async () => {
    const same = await post('Attached.', 'NL-4471'); expect(same).toMatchObject({ invoices: [], replyId: null, files: [{ had: true }] }); expect(same.outcome).toContain('already recorded as PIN-'); expect(await checks()).toEqual([]);
    await post('Attached.', 'NL-4471', { unit: 19_000 }); expect((await checks())[0].detail).toMatch(/^NL-4471 is already recorded as PIN-\d+ for £2,220\.00, and this copy says £2,280\.00\.$/);
  });
  it('answers a chase that comes with a copy of the invoice', async () => {
    const r = await post('Please find a copy attached. When will this be paid?', 'NL-4471'), [m] = await w.db.q('select kind from messages where id = $1', [r.messageId]), [d] = await w.db.q('select body, status from messages where id = $1', [r.replyId]);
    expect(m.kind).toBe('enquiry'); expect(d).toMatchObject({ status: 'draft', body: expect.stringContaining('8 received out of the 10') });
    for (const quiet of ['Attached.', 'Please find our invoice attached. See https://pay.example/?id=1 to pay online.']) expect((await post(quiet, 'NL-4471')).replyId).toBeNull();
    for (const asks of ['Still outstanding, please advise', 'We have not yet been paid', 'I am chasing this one', 'Is this one is still waiting for approval?']) expect((await post(asks, 'NL-4471')).replyId).toBeTruthy();
  });
});

describe('people', () => {
  let w: World;
  beforeAll(async () => { w = await world(); });
  afterAll(() => w.db.close());
  const id = (who: string) => w.as(who).userId!;

  it('lets nobody give away more authority than they have', async () => {
    const add = (by: string, role: Parameters<typeof addMember>[1]['role'], limit = 0, n = 1) => addMember(w.as(by), { name: 'New', email: `${by}.${role}.${n}@new.example`, role, approvalLimit: limit, departmentId: w.dept('OPS'), password: 'only for the first time' });
    await expect(add('manager', 'finance_director')).rejects.toThrow('Only a finance director can add a finance director or chief executive.');
    await expect(add('manager', 'budget_holder', 5_000_001)).rejects.toThrow(/up to your own, £50,000/); await expect(add('manager', 'budget_holder', -1)).rejects.toThrow(/zero or more/);
    await expect(add('accountant', 'staff')).rejects.toThrow(/role/);
    await add('manager', 'budget_holder', 5_000_000); await add('director', 'ceo', 900_000_000);
    await expect(updateMember(w.as('manager'), id('ceo'), { role: 'ceo', approvalLimit: 0, active: true })).rejects.toThrow('Only a finance director can change the access of a finance director or chief executive.');
    await expect(updateMember(w.as('manager'), id('holder'), { role: 'finance_director', approvalLimit: 0, active: true })).rejects.toThrow(/Only a finance director/);
    await expect(updateMember(w.as('manager'), id('manager'), { role: 'finance_manager', approvalLimit: 1, active: true })).rejects.toThrow(/your own access/);
    // Keeping a limit that somebody else gave is fine. Raising it isn't.
    await updateMember(w.as('director'), id('holder'), { role: 'budget_holder', departmentId: w.dept('IT'), approvalLimit: 9_000_000, active: true });
    await updateMember(w.as('manager'), id('holder'), { role: 'budget_holder', departmentId: w.dept('IT'), approvalLimit: 9_000_000, active: true });
    await expect(updateMember(w.as('manager'), id('holder'), { role: 'budget_holder', departmentId: w.dept('IT'), approvalLimit: 9_000_001, active: true })).rejects.toThrow(/up to your own/);
  });
  it('gives a department only to somebody who can approve', async () => {
    await expect(saveDepartment(w.as('manager'), { code: 'NEW', name: 'New', managerId: id('staff') })).rejects.toThrow(/can't approve requests as staff/);
    await expect(saveDepartment(w.as('manager'), { code: 'it', name: 'New' })).rejects.toThrow('The code IT is already used.');
  });
  it('moves waiting work to somebody who can finish it when a person leaves', async () => {
    const { po } = await shortDelivery(w), today = w.as('manager').today;
    const req = await createRequisition(w.as('staff'), { title: 'Cables', departmentId: w.dept('IT'), supplierId: w.supplier.small, lines: [{ description: 'Cable', qty: 5, unitPrice: 1_000, taxCode: 'O', accountId: w.acc('7100') }] });
    const inv = await captureInvoice(w.as('assistant'), { supplierId: w.supplier.small, supplierRef: 'F-1', invoiceDate: today, departmentId: w.dept('IT'), lines: [{ description: 'Repair', qty: 1, unitPrice: 9_000, taxCode: 'O', accountId: w.acc('7110') }] });
    const k = await saveContract(w.as('accountant'), { title: 'Support', supplierId: w.supplier.small, ownerId: id('holder'), departmentId: w.dept('IT'), start: '2026-01-01', end: '2026-12-31', noticeDays: 30, autoRenews: true, annualValue: 120_000 });
    const token = await startSession(w.db, id('holder'));
    const open = async () => Object.fromEntries((await w.db.q("select kind, assignee_id, assignee_role from tasks where status = 'open' order by kind")).map((t) => [t.kind, t.assignee_id ?? t.assignee_role]));
    expect(await open()).toEqual({ approve_invoice: id('holder'), approve_requisition: id('holder'), confirm_receipt: id('staff') });
    expect(await updateMember(w.as('director'), id('holder'), { role: 'budget_holder', departmentId: w.dept('IT'), approvalLimit: 0, active: false })).toEqual({ handedOver: 2 });
    expect(await open()).toEqual({ approve_invoice: 'finance_manager', approve_requisition: 'finance_manager', confirm_receipt: id('staff') });
    expect(await readSession(w.db, token)).toBeNull(); expect((await w.db.q('select owner_id from contracts where id = $1', [k]))[0].owner_id).toBeNull();
    expect((await decideRequisition(w.as('manager'), req.id, true)).poId).toBeTruthy(); expect((await explain(w.as('manager'), inv.id)).stage).toBe('Waiting for approval');
    // The person who was to confirm the delivery leaves too, and the department now has nobody in charge of it.
    await updateMember(w.as('manager'), id('staff'), { role: 'staff', departmentId: w.dept('IT'), approvalLimit: 0, active: false });
    expect((await open()).confirm_receipt).toBe('finance_assistant'); expect((await w.db.q('select receiver_id from purchase_orders where id = $1', [po]))[0].receiver_id).toBeNull();
    const [l] = await w.db.q('select id from po_lines where po_id = $1', [po]); await recordReceipt(w.as('assistant'), po, [{ poLineId: l.id, qty: 2 }]);
    expect(await invariants(w)).toEqual({ ok: true, why: [] });
  });
});

describe('passwords', () => {
  let db: Db, w: World, kim: string;
  const mail = 'kim@pass.example';
  beforeAll(async () => { db = await freshDb(); w = await world({ db }); kim = await addMember(w.as('manager'), { name: 'Kim', email: mail, role: 'staff', departmentId: w.dept('IT'), password: 'given by the manager' }); });
  afterAll(() => db.close());
  const signIn = (p: string) => checkSignIn(db, mail, p).then(() => true, () => false);

  it('makes a password that somebody else chose last for one sign-in', async () => {
    expect(await signIn('given by the manager')).toBe(true); expect((await ctxFor(db, w.org.id, kim))!.temporary).toBe(true);
    const here = await startSession(db, kim), there = await startSession(db, kim);
    await expect(changePassword(db, kim, 'a wrong guess', 'my own long password', here)).rejects.toThrow(/isn't your current password/);
    await expect(changePassword(db, kim, 'given by the manager', 'given by the manager', here)).rejects.toThrow(/different/); await expect(changePassword(db, kim, 'given by the manager', 'short', here)).rejects.toThrow(/ten characters/);
    await changePassword(db, kim, 'given by the manager', 'my own long password', here);
    expect([await signIn('given by the manager'), await signIn('my own long password')]).toEqual([false, true]); expect((await ctxFor(db, w.org.id, kim))!.temporary).toBe(false);
    expect([await readSession(db, here), await readSession(db, there)].map(Boolean)).toEqual([true, false]);
    await startSession(db, kim); expect(await endOthers(db, kim, here)).toBe(1); expect(await readSession(db, here)).toBeTruthy();
  });
  it('sends a link that works once, for an hour, and never says who has an account', async () => {
    expect(await passwordLink(db, 'nobody@pass.example')).toBeNull(); expect(await passwordLink(db, w.as('staff').userId!)).toBeNull();
    const l = (await passwordLink(db, ' KIM@pass.example '))!, here = await startSession(db, kim);
    expect(l).toMatchObject({ to: mail, name: 'Kim' }); expect(await db.q('select 1 from password_links where token_hash = $1', [l.key])).toEqual([]);
    expect([await linkWorks(db, l.key), await linkWorks(db, 'guess')]).toEqual([true, false]);
    await expect(useLink(db, l.key, 'short')).rejects.toThrow(/ten characters/); expect(await linkWorks(db, l.key)).toBe(true);
    expect(await useLink(db, l.key, 'a brand new password')).toBe(kim); expect(await signIn('a brand new password')).toBe(true); expect(await readSession(db, here)).toBeNull();
    await expect(useLink(db, l.key, 'another new password')).rejects.toThrow(/has been used or has run out/);
    const late = (await passwordLink(db, mail))!; await db.q("update password_links set expires_at = now() - interval '1 second'"); await expect(useLink(db, late.key, 'another new password')).rejects.toThrow(/has run out/);
    const three = [await passwordLink(db, mail), await passwordLink(db, mail), await passwordLink(db, mail)]; expect(three.every(Boolean)).toBe(true); expect(await passwordLink(db, mail)).toBeNull();
  });
  it('sends no link to somebody whose access has gone, or who signs in to the demonstration', async () => {
    await db.q('delete from password_links'); const [s] = await db.q('select email from users where id = $1', [w.as('staff').userId]); expect(await passwordLink(db, s.email)).toBeNull();
    await updateMember(w.as('manager'), kim, { role: 'staff', departmentId: w.dept('IT'), approvalLimit: 0, active: false }); expect(await passwordLink(db, mail)).toBeNull();
    await updateMember(w.as('manager'), kim, { role: 'staff', departmentId: w.dept('IT'), approvalLimit: 0, active: true });
  });
  it('lets whoever manages settings give a new password, with limits', async () => {
    const here = await startSession(db, kim);
    await setPassword(w.as('manager'), kim, 'a second first password'); expect(await readSession(db, here)).toBeNull(); expect((await ctxFor(db, w.org.id, kim))!.temporary).toBe(true); expect(await signIn('a second first password')).toBe(true);
    await expect(setPassword(w.as('accountant'), kim, 'a second first password')).rejects.toThrow(/role/); await expect(setPassword(w.as('manager'), w.as('manager').userId!, 'a second first password')).rejects.toThrow(/your account page/);
    await expect(setPassword(w.as('manager'), w.as('director').userId!, 'a second first password')).rejects.toThrow(/Only a finance director/);
    const c = w.as('manager'); await expect(setPassword({ ...c, org: { ...c.org, settings: { demo: true } } }, kim, 'a second first password')).rejects.toThrow(/one click/);
    const other = await world({ db, name: 'Another Ltd' }); await addMember(other.as('manager'), { name: '', email: mail, role: 'practice_accountant' });
    // Otherwise a manager at one organisation could sign in as them at the other.
    await expect(setPassword(w.as('manager'), kim, 'a second first password')).rejects.toThrow(/also uses NewBooks for another organisation/);
  });
});

describe('signing up and the demonstration', () => {
  let db: Db;
  beforeAll(async () => { db = await freshDb(); });
  afterEach(() => { vi.unstubAllEnvs(); });
  afterAll(() => db.close());
  const org = { name: 'New Shop Ltd', sector: 'business' as const, yearStartMonth: 1 };

  it('sets up an organisation with its first person, who can add everyone else', async () => {
    const r = await signUp(db, { name: 'Sam', email: ' Sam@shop.example', password: 'a long enough password' }, org, '2026-10-14'), c = (await ctxFor(db, r.orgId, r.userId, '2026-10-14'))!;
    expect(c).toMatchObject({ role: 'finance_director', temporary: false }); expect(await checkSignIn(db, 'sam@shop.example', 'a long enough password')).toBe(r.userId);
    await addMember(c, { name: 'Lee', email: 'lee@shop.example', role: 'finance_assistant', password: 'for the first sign-in' });
    await expect(signUp(db, { name: 'Sam', email: 'sam@shop.example', password: 'a long enough password' }, org)).rejects.toThrow(/can't be used for a new account/);
    await expect(signUp(db, { name: 'Sam', email: 'sam', password: 'a long enough password' }, org)).rejects.toThrow(/valid email/);
    expect(await db.q('select 1 from organisations')).toHaveLength(1);
    // Turning new accounts off leaves people who have one free to add an organisation.
    vi.stubEnv('NEWBOOKS_SIGNUP', 'off');
    await expect(signUp(db, { name: 'Pat', email: 'pat@shop.example', password: 'a long enough password' }, org)).rejects.toThrow(/turned off/);
    expect((await signUp(db, { userId: r.userId }, { ...org, name: 'Second Shop Ltd' })).userId).toBe(r.userId);
  });
  it('signs in with one click only as people who exist nowhere but the demonstration', async () => {
    const d = await world({ db, name: 'Demo Ltd' }), real = (await db.q("select id from organisations where name = 'New Shop Ltd'"))[0].id;
    expect(await demoPeople(db)).toEqual([]); await expect(demoSession(db, d.as('manager').userId!)).rejects.toThrow(/isn't available/);
    await db.q(`update organisations set settings = '{"demo":true}' where id = $1`, [d.org.id]);
    expect((await demoPeople(db)).map((p) => p.name).sort()).toEqual(['accountant', 'assistant', 'auditor', 'ceo', 'director', 'holder', 'manager', 'practice', 'staff']);
    expect(await readSession(db, await demoSession(db, d.as('manager').userId!))).toEqual({ userId: d.as('manager').userId, orgId: d.org.id });
    await db.q("insert into memberships (org_id, user_id, role) values ($1,$2,'staff')", [real, d.as('manager').userId]); await expect(demoSession(db, d.as('manager').userId!)).rejects.toThrow(/isn't available/);
    vi.stubEnv('NEWBOOKS_DEMO', 'off'); expect(demoOn()).toBe(false); expect(await demoPeople(db)).toEqual([]); await expect(demoSession(db, d.as('ceo').userId!)).rejects.toThrow(/isn't available/);
    // Once real records are kept in a database server, the demonstration has to be asked for.
    vi.stubEnv('NEWBOOKS_DEMO', ''); vi.stubEnv('DATABASE_URL', 'postgres://example'); expect(demoOn()).toBe(false); vi.stubEnv('NEWBOOKS_DEMO', 'on'); expect(demoOn()).toBe(true);
  });
});

describe('the daily round', () => {
  it('is done once a day for each organisation, and one that fails doesn\'t stop the others', async () => {
    const db = await freshDb(), a = await world({ db, name: 'A Ltd' }), b = await world({ db, name: 'B Ltd' }), quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    const swept = async (w: World) => (await db.q('select swept_at is not null as v from organisations where id = $1', [w.org.id]))[0].v;
    const faulty: Db = { ...db, tx: (f) => db.tx((t) => f({ ...t, q: ((s: string, p?: unknown[]) => (p?.[0] === a.org.id && s.includes('from tasks t join users') ? Promise.reject(new Error('A fault in one organisation')) : t.q(s, p))) as Db['q'] })) };
    expect(await rounds(faulty, 'due')).toMatchObject({ done: 1, failed: 1 }); expect([await swept(a), await swept(b)]).toEqual([false, true]);
    expect(await rounds(db, 'due')).toMatchObject({ done: 1, failed: 0 }); expect(await rounds(db, 'due')).toMatchObject({ done: 0, failed: 0 });
    await db.q("update organisations set swept_at = now() - interval '1 day' where id = $1", [b.org.id]); expect(await rounds(db, 'due')).toMatchObject({ done: 1, failed: 0 });
    expect(await rounds(db)).toMatchObject({ done: 2, failed: 0 });
    quiet.mockRestore(); await db.close();
  });
});

describe('what a supplier sees', () => {
  let w: World, jo: Ctx, inv: string, line: string, po: string;
  beforeAll(async () => {
    w = await world(); ({ inv, po, line } = await shortDelivery(w));
    const user = await addMember(w.as('manager'), { name: 'Jo', email: 'jo@screens.example', role: 'supplier', supplierId: w.supplier.screens, password: 'only for the first time' });
    jo = (await ctxFor(w.db, w.org.id, user, w.as('manager').today))!;
  });
  afterAll(() => w.db.close());

  it('shows only their own invoices and orders, in words meant for them', async () => {
    const other = await captureInvoice(w.as('assistant'), { supplierId: w.supplier.small, supplierRef: 'PRIVATE-1', invoiceDate: '2026-10-01', lines: [{ description: 'x', qty: 1, unitPrice: 5_000, taxCode: 'O', accountId: w.acc('7300') }] });
    const p = await portal(jo); expect(p.open.map((i) => i.ref)).toEqual(['NL-4471']); expect(p.owed).toBe(222_000); expect(p.supplier).toEqual({ name: 'Northlight Displays Ltd', account: '5678', checked: true });
    expect(p.open[0].words).toContain('8 received out of the 10 you have invoiced'); expect(JSON.stringify(p)).not.toMatch(/staff|holder|finance manager|PRIVATE/i);
    expect(await theirOrders(jo, 10)).toEqual([expect.objectContaining({ id: po, qty: 10, received: 8, invoiced: 10 })]);
    await expect(askAbout(jo, other.id, 'What is this?')).rejects.toThrow(/not found/);
    for (const who of ['manager', 'staff', 'auditor']) await expect(portal(w.as(who))).rejects.toThrow(/role/);
    await expect(portal({ ...jo, supplierId: null })).rejects.toThrow(/isn't linked/);
  });
  it('gets a prepared answer to a question once somebody has checked it', async () => {
    await askAbout(jo, inv, 'When will you pay?');
    let [t] = (await portal(jo)).talk; expect(t).toMatchObject({ about: 'Invoice NL-4471 dated 14 Oct 2026', asked: 'When will you pay?', answer: null });
    const [d] = await w.db.q("select id, body from messages where kind = 'enquiry_reply' and status = 'draft'"); await sendDraft(w.as('assistant'), d.id, d.body);
    [t] = (await portal(jo)).talk; expect(t.answer).toContain('8 received out of the 10');
    await expect(askAbout(jo, null, '')).rejects.toThrow(/question/);
  });
  it('can hand in an invoice, which is matched like any other', async () => {
    await recordReceipt(w.as('staff'), po, [{ poLineId: line, qty: 2 }]);
    const r = await createRequisition(w.as('staff'), { title: 'Two more', departmentId: w.dept('IT'), supplierId: w.supplier.screens, lines: [{ description: '27 inch monitor', qty: 2, unitPrice: 18_500, taxCode: 'S', accountId: w.acc('7100') }] }), o = await decideRequisition(w.as('holder'), r.id, true);
    const [l] = await w.db.q('select id from po_lines where po_id = $1', [o.poId]); await recordReceipt(w.as('staff'), o.poId!, [{ poLineId: l.id, qty: 2 }]);
    const bytes = bill({ ref: 'NL-5000', item: '27 inch monitor', qty: 2, unit: 18_500, po: o.poNumber! });
    const said = await sendInvoices(jo, [{ name: 'NL-5000.pdf', bytes }, { name: 'photo.png', bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1]) }, { name: 'run.exe', bytes: new Uint8Array([0x4d, 0x5a, 0x90, 0]) }]);
    expect(said.map((s) => [s.name, s.tone])).toEqual([['NL-5000.pdf', 'good'], ['photo.png', 'hold'], ['run.exe', 'bad']]);
    expect(await sendInvoices(jo, [{ name: 'again.pdf', bytes }, { name: 'stands.pdf', bytes: bill({ ref: 'NL-5001', item: 'Spare stands', qty: 1, unit: 4_000 }) }])).toEqual([{ name: 'again.pdf', tone: 'good', said: 'We already have this one, so nothing has changed.' }, { name: 'stands.pdf', tone: 'hold', said: 'Received. Somebody will check it before it goes in the list.' }]);
    const p = await portal(jo); expect(p.open.find((i) => i.ref === 'NL-5000')).toMatchObject({ gross: 44_400, stage: 'Ready to pay' }); expect(p.checking.map((k) => k.name).sort()).toEqual(['photo.png', 'stands.pdf']);
    expect(await invariants(w)).toEqual({ ok: true, why: [] });
  });
  it('can\'t send without end', async () => {
    await w.db.q("insert into messages (org_id, direction, kind, from_addr, subject, body, status, supplier_id, prepared_by, on_date) select $1, 'in', 'other', 'x@y.example', 'x', 'x', 'received', $2, 'sender', $3 from generate_series(1, 40)", [w.org.id, w.supplier.screens, jo.today]);
    await expect(askAbout(jo, null, 'One more question?')).rejects.toThrow(/a lot today/);
  });
});

describe('settings and month end', () => {
  let w: World;
  beforeAll(async () => { w = await world(); });
  afterAll(() => w.db.close());

  it('adds a bank account with its own place in the ledger', async () => {
    await expect(saveBank(w.as('manager'), null, { name: 'Savings', sortCode: '12', accountNumber: '' })).rejects.toThrow(/six digits/); await expect(saveBank(w.as('assistant'), null, { name: 'Savings', sortCode: '', accountNumber: '' })).rejects.toThrow(/role/);
    await saveBank(w.as('manager'), null, { name: 'Savings', sortCode: '20-00-00', accountNumber: '1234 5678' });
    const b = (await bankAccounts(w.as('manager'))).find((x) => x.name === 'Savings')!; expect(b).toMatchObject({ sort_code: '200000', account_number: '12345678' }); expect((await w.db.q('select code, control from accounts where id = $1', [b.account_id]))[0]).toEqual({ code: '1220', control: 'bank' });
    expect(await importStatement(w.as('assistant'), b.id, [{ date: '2026-10-12', description: 'Interest', amount: 1_250 }] as Parameters<typeof importStatement>[2])).toMatchObject({ added: 1 });
    await saveBank(w.as('manager'), b.id, { name: 'Rainy day', sortCode: '200000', accountNumber: '12345678' }); expect((await w.db.q('select name from accounts where id = $1', [b.account_id]))[0].name).toBe('Rainy day');
    expect(await invariants(w)).toEqual({ ok: true, why: [] });
  });
  it('works on the earliest finished month that is still open', async () => {
    expect(await closeChecksFor(w.as('manager'))).toBeNull();
    for (const [ref, day] of [['S-1', '2026-09-08'], ['S-2', '2026-10-08']] as const) { const i = await captureInvoice(w.as('assistant'), { supplierId: w.supplier.small, supplierRef: ref, invoiceDate: day, departmentId: w.dept('IT'), lines: [{ description: 'Repair', qty: 1, unitPrice: 9_000, taxCode: 'O', accountId: w.acc('7110') }] }); await decideInvoice(w.as('holder'), i.id, true); }
    expect((await closeChecksFor(w.as('manager')))?.period).toMatchObject({ name: 'September 2026', status: 'open' });
  });
  it('stops asking about a contract once notice has been given', async () => {
    const id = await saveContract(w.as('accountant'), { title: 'Water coolers', supplierId: w.supplier.small, ownerId: null, departmentId: w.dept('OPS'), start: '2026-01-01', end: '2026-12-31', noticeDays: 30, autoRenews: true, annualValue: 60_000 });
    await decideContract(w.as('manager'), id, 'end', 'Nobody uses them'); await expect(noticeGiven(w.as('manager'), id, ' ')).rejects.toThrow(/how and when/);
    await noticeGiven(w.as('manager'), id, 'Emailed the account manager on 14 October'); await expect(noticeGiven(w.as('manager'), id, 'Again')).rejects.toThrow(/Nothing is waiting/);
    expect(await w.db.q("select 1 from tasks where kind = 'serve_notice' and status = 'open'")).toEqual([]);
  });
});
