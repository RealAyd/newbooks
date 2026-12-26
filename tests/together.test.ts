import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { World, invariants, world } from './world';
import { addStaff, startPayroll } from './payroll-world';
import { Ctx, UserError, inTx, still } from '@/server/context';
import { sweep } from '@/server/domain/automation';
import { importStatement, reconcile } from '@/server/domain/banking';
import { submitJournal } from '@/server/domain/ledger';
import { captureInvoice, proposeRun } from '@/server/domain/payables';
import { saveSchedule } from '@/server/domain/employees';
import { approvePay, prepareRun, submitPay } from '@/server/domain/payroll';
import { createRequisition, decideRequisition, recordReceipt } from '@/server/domain/purchasing';
import { createSale, recordReceipt as moneyIn } from '@/server/domain/receivables';
import { YEARS } from '@/server/payroll/years';

// The embedded database takes one change at a time whatever happens, so these only prove something on a real server: set TEST_POSTGRES to run them there.
describe('people working at the same moment', () => {
  let w: World, n = 0;
  beforeAll(async () => { w = await world(); });
  afterAll(() => w.db.close());
  const order = async () => {
    const r = await createRequisition(w.as('staff'), { title: 'Ten monitors', departmentId: w.dept('IT'), supplierId: w.supplier.screens, neededBy: '2026-10-20', lines: [{ description: '27 inch monitor', qty: 10, unitPrice: 5_000, accountId: w.acc('7100'), taxCode: 'S' }] });
    const po = (await decideRequisition(w.as('holder'), r.id, true)).poId!, [l] = await w.db.q('select l.id, o.number from po_lines l join purchase_orders o on o.id = l.po_id where l.po_id = $1', [po]);
    return { po, line: l.id as string, number: l.number as string };
  };
  const bill = (po: string, ref = `NL-${++n}`) => captureInvoice(w.as('assistant'), { supplierId: w.supplier.screens, supplierRef: ref, invoiceDate: '2026-10-10', dueDate: '2026-10-14', poNumber: po, lines: [{ description: '27 inch monitor', qty: 10, unitPrice: 5_000, taxCode: 'S' }] });
  const failures = (all: PromiseSettledResult<unknown>[]) => all.flatMap((r) => (r.status === 'rejected' ? [String(r.reason?.message ?? r.reason)] : []));

  it('never leaves an invoice on hold because the last of the goods arrived as it was entered', async () => {
    const orders = []; for (let i = 0; i < 8; i++) orders.push(await order());
    for (const o of orders) await recordReceipt(w.as('staff'), o.po, [{ poLineId: o.line, qty: 8 }]);
    expect(failures(await Promise.allSettled(orders.flatMap((o) => [bill(o.number), recordReceipt(w.as('staff'), o.po, [{ poLineId: o.line, qty: 2 }])])))).toEqual([]);
    expect(await w.db.q("select supplier_ref, hold_reason from ap_invoices where org_id = $1 and status <> 'posted'", [w.org.id])).toEqual([]);
  });
  it('enters an invoice once when three people add it together, and tells the others', async () => {
    const o = await order(), all = await Promise.allSettled([1, 2, 3].map(() => bill(o.number, 'NL-SAME')));
    expect(all.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    for (const r of all) if (r.status === 'rejected') { expect(r.reason).toBeInstanceOf(UserError); expect(r.reason.message).toContain('is already recorded as'); }
  });
  it('puts an invoice in one payment run, however many are proposed', async () => {
    await Promise.allSettled(['assistant', 'accountant', 'manager', 'director'].map((p) => proposeRun(w.as(p), '2026-10-14', w.bank)));
    expect(await w.db.q('select invoice_id from payment_run_items where org_id = $1 group by invoice_id having count(*) > 1', [w.org.id])).toEqual([]);
    expect((await w.db.q('select 1 from payment_run_items where org_id = $1', [w.org.id])).length).toBe(8);
  });
  it('answers questions asked at once inside one change in turn, and undoes all of it when one fails', async () => {
    const c = w.as('manager'), name = async () => (await w.db.q('select name from organisations where id = $1', [w.org.id]))[0].name, was = await name();
    expect(await inTx(c, async (d) => (await Promise.all([3, 1, 2].map((n) => d.db.q<{ n: number }>('select $1::int as n, pg_sleep($2::float8)', [n, n / 100])))).map(([r]) => r.n))).toEqual([3, 1, 2]);
    await expect(inTx(c, async (d) => { await Promise.all([d.db.q("update organisations set name = 'Half done' where id = $1", [w.org.id]), d.db.q('select 1/0'), d.db.q('select 1')]); })).rejects.toThrow('division by zero');
    expect(await name()).toBe(was); expect(await inTx(c, (d) => d.db.q('select 1 as n'))).toEqual([{ n: 1 }]);
  });
  it('reads a report from one moment, however much is posted meanwhile, and changes nothing', async () => {
    const entries = async (c: Ctx) => (await c.db.q<{ n: number }>('select count(*) as n from journals where org_id = $1', [c.org.id]))[0].n;
    let other!: Promise<unknown>;
    const [before, after] = await still(w.as('manager'), async (c) => {
      const first = await entries(c);
      other = submitJournal(w.as('accountant'), { date: '2026-10-14', description: 'While you were reading', lines: [{ accountId: w.acc('7100'), debit: 100, departmentId: w.dept('IT') }, { accountId: w.acc('7110'), credit: 100, departmentId: w.dept('IT') }] });
      // The embedded database makes the other person wait instead.
      if (process.env.TEST_POSTGRES) await other;
      return [first, await entries(c)];
    });
    await other; expect(after).toBe(before); expect(await entries(w.as('manager'))).toBe(before + 1);
    await expect(still(w.as('manager'), (c) => c.db.q("update organisations set name = 'Changed' where id = $1", [c.org.id]))).rejects.toThrow('read-only');
  });
  it('claims the Employment Allowance once when two pay runs are approved together', async () => {
    const p = await world({ today: '2026-04-20' }), one = await startPayroll(p, '2026-04-06'), most = YEARS[2027].allowance;
    const two = await saveSchedule(p.as('accountant'), { name: 'Second pay day', frequency: 'month', anchor: null, payDay: 28, inArrears: false }), runs: string[] = [];
    // Each run has more employer's National Insurance than the allowance for the whole year.
    for (const s of [one, two]) { for (const name of ['Ann', 'Bea', 'Cat', 'Dee']) await addStaff(p, s, name, { pay: { amount: 30_000_000 } }); const { id } = await prepareRun(p.as('accountant'), s); await submitPay(p.as('accountant'), id); runs.push(id); }
    expect(failures(await Promise.allSettled(runs.map((id) => approvePay(p.as('director'), id))))).toEqual([]);
    const got = await p.db.q<{ allowance: number; ni: number }>('select r.allowance, (select sum(s.ni_employer) from payslips s where s.run_id = r.id)::int as ni from pay_runs r where r.org_id = $1 order by r.allowance', [p.org.id]);
    expect(got.map((r) => r.allowance)).toEqual([0, most]); for (const r of got) expect(r.ni).toBeGreaterThan(most);
    expect(await invariants(p)).toEqual({ ok: true, why: [] }); await p.db.close();
  });
  it('gets through a busy morning with nothing lost and the books straight', async () => {
    const orders = []; for (let i = 0; i < 6; i++) orders.push(await order());
    const sales = await Promise.all(orders.map((_, i) => createSale(w.as('assistant'), { customerId: i % 2 ? w.customer.harbour : w.customer.council, date: '2026-10-01', lines: [{ description: 'Design work', qty: 1, unitPrice: 100_000 + i, taxCode: 'S', accountId: w.acc('4000') }] })));
    const work = orders.flatMap((o, i) => [
      order(), bill(o.number), recordReceipt(w.as('staff'), o.po, [{ poLineId: o.line, qty: 10 }]),
      moneyIn(w.as('assistant'), { customerId: i % 2 ? w.customer.harbour : w.customer.council, date: '2026-10-14', amount: 120_000, bankAccountId: w.bank, reference: sales[i].number }),
      submitJournal(w.as('accountant'), { date: '2026-10-14', description: `Correction ${i}`, lines: [{ accountId: w.acc('7100'), debit: 100, departmentId: w.dept('IT') }, { accountId: w.acc('7110'), credit: 100, departmentId: w.dept('IT') }] }),
      importStatement(w.as('assistant'), w.bank, [{ date: '2026-10-14', description: `CARD TAKINGS ${i}`, amount: 1_000 + i }]),
      sweep(w.as('system')),
    ]);
    expect(failures(await Promise.allSettled(work))).toEqual([]);
    expect(await invariants(w)).toEqual({ ok: true, why: [] });
    // Every number was given out once, with none missing.
    for (const [table, count] of [['journals', null], ['ap_invoices', 15], ['receipts', 6], ['purchase_orders', 21]] as const) {
      const got = (await w.db.q<{ number: string }>(`select number from ${table} where org_id = $1 order by number`, [w.org.id])).map((r) => Number(r.number.split('-')[1]));
      expect(got, table).toEqual(got.map((_, i) => i + 1)); if (count) expect(got, table).toHaveLength(count);
    }
    expect(await importStatement(w.as('assistant'), w.bank, sales.map((s) => ({ date: '2026-10-14', description: `BACS ${s.number}`, amount: 120_000 })))).toEqual({ added: 6, skipped: 0, matched: 6, fed: 0, since: null });
    const k = await reconcile(w.as('assistant'), w.bank, '2026-10-14'); expect([k.notInLedger.length, k.notAtBank.length, k.difference]).toEqual([6, 0, 0]);
  });
});
