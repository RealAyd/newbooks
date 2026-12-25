import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { World, codes, invariants, world } from './world';
import { captureInvoice, decideInvoice, recodeInvoice } from '@/server/domain/payables';
import { createRequisition, decideRequisition, recordReceipt } from '@/server/domain/purchasing';
import { codeLine, importStatement } from '@/server/domain/banking';
import { fundPositions, saveFund } from '@/server/domain/education';
import { setBudget } from '@/server/domain/budgets';

const bill = (w: World, who: string, supplier: string, ref: string, net: number, line: object = {}, extra: object = {}) =>
  captureInvoice(w.as(who), { kind: 'invoice', supplierId: w.supplier[supplier], supplierRef: ref, invoiceDate: '2026-10-05', lines: [{ description: 'Quarterly service visit', qty: 1, unitPrice: net, taxCode: 'S', ...line }], source: 'manual', ...extra } as any);

describe('coding an invoice before it is posted', () => {
  let w: World;
  beforeAll(async () => { w = await world(); });
  afterAll(() => w.db.close());
  const inv = async (id: string) => (await w.db.q('select i.*, l.id as line, l.account_id, l.department_id as line_department from ap_invoices i join ap_invoice_lines l on l.invoice_id = i.id where i.id = $1', [id]))[0];
  const waiting = async (id: string) => (await w.db.q("select t.assignee_id, t.assignee_role from tasks t where t.entity_id = $1 and t.kind = 'approve_invoice' and t.status = 'open'", [id]));

  it('moves the cost and sends the approval to the new budget holder', async () => {
    const { id } = await bill(w, 'assistant', 'small', 'FS-1', 40_000, { taxCode: 'O', accountId: w.acc('7600') });
    expect((await inv(id)).status).toBe('approval');
    await recodeInvoice(w.as('accountant'), id, [{ id: (await inv(id)).line, accountId: w.acc('7110'), departmentId: w.dept('IT') }]);
    expect(await waiting(id)).toEqual([{ assignee_id: w.as('holder').userId, assignee_role: null }]);
    await decideInvoice(w.as('holder'), id, true);
    expect(await codes(w, (await inv(id)).journal_id)).toEqual({ 2100: -40_000, 7110: 40_000 });
    expect((await w.db.q('select department_id from journal_lines l join accounts a on a.id = l.account_id where l.journal_id = $1 and a.code = $2', [(await inv(id)).journal_id, '7110']))[0].department_id).toBe(w.dept('IT'));
  });
  it('sends the next bill from that supplier straight to the same department', async () => {
    const { id } = await bill(w, 'assistant', 'small', 'FS-2', 41_000, { taxCode: 'O', accountId: w.acc('7110') });
    expect((await inv(id)).department_id).toBe(w.dept('IT'));
    expect((await waiting(id))[0].assignee_id).toBe(w.as('holder').userId);
  });
  it('refuses control accounts, strangers, ordered goods and anything already in the ledger', async () => {
    const { id } = await bill(w, 'assistant', 'small', 'FS-3', 42_000, { taxCode: 'O', accountId: w.acc('7110') }), line = (await inv(id)).line;
    await expect(recodeInvoice(w.as('accountant'), id, [{ id: line, accountId: w.acc('2100') }])).rejects.toThrow(/kept up to date by NewBooks/);
    await expect(recodeInvoice(w.as('staff'), id, [{ id: line, accountId: w.acc('7600') }])).rejects.toThrow();
    await recodeInvoice(w.as('holder'), id, [{ id: line, accountId: w.acc('7600'), departmentId: w.dept('IT') }]);
    await decideInvoice(w.as('holder'), id, true);
    await expect(recodeInvoice(w.as('accountant'), id, [{ id: line, accountId: w.acc('7110') }])).rejects.toThrow(/already in the ledger/);
    expect(await invariants(w)).toEqual({ ok: true, why: [] });
  });
});

describe('restricted funds', () => {
  let w: World, grant: string, own: string;
  beforeAll(async () => {
    w = await world({ sector: 'academy', yearStart: 9 });
    grant = await saveFund(w.as('accountant'), { code: 'gag', name: 'General annual grant', restricted: true, purpose: 'Running the school' });
    own = await saveFund(w.as('accountant'), { code: 'OWN', name: 'Unrestricted funds', restricted: false });
    await setBudget(w.as('accountant'), 2027, w.acc('5100'), w.dept('IT'), Array(12).fill(500_000));
  });
  afterAll(() => w.db.close());
  const at = async () => Object.fromEntries((await fundPositions(w.as('manager'), '2026-09-01', '2027-08-31')).map((f) => [f.code, { income: f.income, spent: f.spent, balance: f.balance }]));

  it('needs a purpose for a restricted fund and a code that is not taken', async () => {
    await expect(saveFund(w.as('accountant'), { code: 'PP', name: 'Pupil premium', restricted: true })).rejects.toThrow(/may be spent on/);
    await expect(saveFund(w.as('accountant'), { code: 'GAG', name: 'Another', restricted: false })).rejects.toThrow(/already a fund/);
    await expect(saveFund(w.as('assistant'), { code: 'PP', name: 'Pupil premium', restricted: false })).rejects.toThrow();
  });
  it('credits a grant from the bank to its fund, and remembers it', async () => {
    await importStatement(w.as('assistant'), w.bank, [{ date: '2026-10-01', description: 'DFE GRANT OCT', amount: 9_000_000 }]);
    const [t] = await w.db.q('select id from bank_transactions');
    await codeLine(w.as('assistant'), t.id, { accountId: w.acc('4100'), fundId: grant, remember: 'DFE GRANT' });
    await importStatement(w.as('assistant'), w.bank, [{ date: '2026-10-02', description: 'DFE GRANT TOP UP', amount: 1_000_000 }]);
    expect((await at()).GAG).toEqual({ income: 10_000_000, spent: 0, balance: 10_000_000 });
  });
  it('charges ordered goods to the fund named on the requisition', async () => {
    const r = await createRequisition(w.as('staff'), { title: 'Tablets', departmentId: w.dept('IT'), supplierId: w.supplier.screens, receiverId: w.as('staff').userId, lines: [{ description: 'Classroom tablet', qty: 10, unitPrice: 20_000, taxCode: 'S', accountId: w.acc('5100'), fundId: grant }] });
    const d = await decideRequisition(w.as('holder'), r.id, true);
    const [l] = await w.db.q('select id from po_lines where po_id = $1', [d.poId]);
    await recordReceipt(w.as('staff'), d.poId!, [{ poLineId: l.id, qty: 10 }]);
    expect((await at()).GAG.spent).toBe(200_000);
    await bill(w, 'assistant', 'screens', 'NL-1', 20_000, { description: 'Classroom tablet', qty: 10 }, { poNumber: d.poNumber, invoiceDate: '2026-10-14' });
    expect(await at()).toEqual({ GAG: { income: 10_000_000, spent: 200_000, balance: 9_800_000 }, OWN: { income: 0, spent: 0, balance: 0 } });
  });
  it('charges a supplier\'s next bill to the fund its earlier ones used', async () => {
    const a = await bill(w, 'assistant', 'clean', 'BW-1', 30_000, { accountId: w.acc('7040'), departmentId: w.dept('IT'), fundId: own }, { departmentId: w.dept('IT') });
    await decideInvoice(w.as('holder'), a.id, true);
    const b = await bill(w, 'assistant', 'clean', 'BW-2', 30_000, { accountId: w.acc('7040') });
    await decideInvoice(w.as('holder'), b.id, true);
    expect((await at()).OWN).toEqual({ income: 0, spent: 60_000, balance: -60_000 });
    expect(await invariants(w)).toEqual({ ok: true, why: [] });
  });
});
