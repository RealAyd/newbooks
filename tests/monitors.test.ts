import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { World, codes, invariants, world } from './world';
import { createRequisition, decideRequisition, recordReceipt } from '@/server/domain/purchasing';
import { approveRun, captureInvoice, explain, proposeRun, releaseRun } from '@/server/domain/payables';
import { receive } from '@/server/domain/mail';
import { importStatement, reconcile } from '@/server/domain/banking';
import { position } from '@/server/domain/budgets';

/** The scenario the product was designed around: ten ordered, eight arrive, ten invoiced, the supplier chases. */
describe('ten monitors', () => {
  let w: World, req: string, po: string, line: string, inv: string;
  beforeAll(async () => { w = await world(); });
  afterAll(() => w.db.close());
  const balanced = async () => expect(await invariants(w)).toEqual({ ok: true, why: [] });
  const left = async () => position(w.as('manager'), w.acc('7100'), w.dept('IT'), w.as('manager').today);

  it('checks the budget and asks the budget holder', async () => {
    const r = await createRequisition(w.as('staff'), { title: 'Ten monitors', departmentId: w.dept('IT'), supplierId: w.supplier.screens, neededBy: '2026-10-20', lines: [{ description: '27 inch monitor', qty: 10, unitPrice: 18_500, taxCode: 'S', accountId: w.acc('7100') }] });
    req = r.id;
    expect(await left()).toMatchObject({ budget: 2_400_000, reserved: 185_000, committed: 0, available: 2_215_000 });
    const [t] = await w.db.q("select * from tasks where entity_id = $1 and status = 'open'", [req]);
    expect(t.kind).toBe('approve_requisition'); expect(t.assignee_id).toBe(w.as('holder').userId);
  });
  it('will not let the requester approve it', async () => {
    await expect(decideRequisition(w.as('staff'), req, true)).rejects.toThrow(/role/);
  });
  it('raises the order and commits the budget when approved', async () => {
    const r = await decideRequisition(w.as('holder'), req, true);
    po = r.poId!;
    expect(r.poNumber).toBe('PO-00001');
    expect(await left()).toMatchObject({ reserved: 0, committed: 185_000, actual: 0, available: 2_215_000 });
    const [m] = await w.db.q("select * from messages where kind = 'purchase_order'");
    expect(m.body).toContain('10 x 27 inch monitor');
    const [t] = await w.db.q("select * from tasks where entity_id = $1 and status = 'open'", [po]);
    expect(t).toMatchObject({ kind: 'confirm_receipt', assignee_id: w.as('staff').userId });
    line = (await w.db.q('select id from po_lines where po_id = $1', [po]))[0].id;
  });
  it('accrues the eight that arrive and moves them out of commitments', async () => {
    w.at('2026-10-16');
    const g = await recordReceipt(w.as('staff'), po, [{ poLineId: line, qty: 8 }]);
    const [j] = await w.db.q("select id from journals where source = 'grn' and source_id = $1", [g.id]);
    expect(await codes(w, j.id)).toEqual({ 2110: -148_000, 7100: 148_000 });
    expect(await left()).toMatchObject({ committed: 37_000, actual: 148_000, available: 2_215_000 });
    await balanced();
  });
  it('holds the invoice for ten and gives the receiver the job', async () => {
    const r = await captureInvoice(w.as('assistant'), { supplierId: w.supplier.screens, supplierRef: 'NL-4471', invoiceDate: '2026-10-16', poNumber: 'PO-00001', lines: [{ description: '27in monitor', qty: 10, unitPrice: 18_500, taxCode: 'S' }], vat: 37_000, gross: 222_000 });
    inv = r.id;
    expect(r.status).toBe('on_hold');
    expect((await explain(w.as('assistant'), inv)).internal).toBe('Invoiced for 10 x 27 inch monitor, 8 received.');
    const [t] = await w.db.q("select * from tasks where entity_id = $1 and status = 'open'", [po]);
    expect(t.priority).toBe('high'); expect(t.detail).toContain('NL-4471');
    await balanced();
  });
  it('refuses to pay it', async () => {
    await expect(proposeRun(w.as('assistant'), '2026-12-01', w.bank)).rejects.toThrow(/Nothing can be paid/);
  });
  it('prepares the reply when the supplier chases, and reminds the receiver', async () => {
    w.at('2026-10-20');
    const r = await receive(w.as('assistant'), { from: 'Accounts <accounts@screens.example>', subject: 'Overdue invoice NL-4471', body: 'When will NL-4471 be paid?', attachments: [] });
    const [m] = await w.db.q('select * from messages where id = $1', [r.replyId]);
    expect(m.status).toBe('draft'); expect(m.to_addr).toBe('accounts@screens.example');
    expect(m.body).toContain('8 received out of the 10 you have invoiced (27 inch monitor)');
    expect(m.body).not.toMatch(/staff|holder|budget/i);
    const [t] = await w.db.q("select reminders from tasks where entity_id = $1 and status = 'open'", [po]);
    expect(t.reminders).toBe(1);
  });
  it('matches by itself when the last two arrive', async () => {
    w.at('2026-10-22');
    const g = await recordReceipt(w.as('staff'), po, [{ poLineId: line, qty: 2 }]);
    expect(g.released).toEqual(['NL-4471']);
    const [i] = await w.db.q('select * from ap_invoices where id = $1', [inv]);
    expect(i.status).toBe('posted');
    expect(await codes(w, i.journal_id)).toEqual({ 2100: -222_000, 2110: 185_000, 2201: 37_000 });
    expect((await w.db.q("select count(*) as n from tasks where status = 'open'"))[0].n).toBe(0);
    expect(await left()).toMatchObject({ committed: 0, actual: 185_000, available: 2_215_000 });
    await balanced();
  });
  it('pays it with two people involved and prepares the remittance', async () => {
    w.at('2026-11-16');
    const r = await proposeRun(w.as('assistant'), '2026-11-16', w.bank);
    expect(r).toMatchObject({ count: 1, total: 222_000 });
    await expect(approveRun(w.as('assistant'), r.id)).rejects.toThrow(/role/);
    await approveRun(w.as('manager'), r.id);
    await releaseRun(w.as('assistant'), r.id);
    const [m] = await w.db.q("select * from messages where kind = 'remittance'");
    expect(m.body).toContain('Invoice NL-4471'); expect(m.body).toContain('£2,220.00');
    await balanced();
  });
  it('matches the bank line and reconciles', async () => {
    w.at('2026-11-17');
    const r = await importStatement(w.as('assistant'), w.bank, [{ date: '2026-11-17', description: 'BACS NORTHLIGHT PAY-00001', amount: -222_000 }]);
    expect(r).toEqual({ added: 1, skipped: 0, matched: 1, fed: 0, since: null });
    const rec = await reconcile(w.as('assistant'), w.bank, '2026-11-17');
    expect(rec).toMatchObject({ statement: -222_000, ledger: -222_000, difference: 0 });
    expect([...rec.notAtBank, ...rec.notInLedger]).toEqual([]);
  });
  it('importing the same statement again changes nothing', async () => {
    expect(await importStatement(w.as('assistant'), w.bank, [{ date: '2026-11-17', description: 'BACS NORTHLIGHT PAY-00001', amount: -222_000 }])).toEqual({ added: 0, skipped: 1, matched: 0, fed: 0, since: null });
  });
  it('measured the work it removed', async () => {
    const kinds = (await w.db.q('select distinct kind from automation_log')).map((r) => r.kind).sort();
    expect(kinds).toEqual(['accrual', 'bank_match', 'budget_check', 'enquiry_reply', 'invoice_match', 'invoice_post', 'payment_select', 'po_raised', 'receipt_request', 'reminder', 'remittance']);
  });
});
