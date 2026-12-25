import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { World, world } from './world';
import { REPORTS, asCsv, asExcel, available, run } from '@/server/reports';
import { explainAccount, explainMovement } from '@/server/reports/variance';
import { sentence } from '@/server/reports/say';
import { MOST, col, cutOff, make } from '@/server/reports/types';
import { codeLine, cashForecast, importStatement } from '@/server/domain/banking';
import { createRequisition, decideRequisition, recordReceipt } from '@/server/domain/purchasing';
import { captureInvoice, saveSupplier, verifyBank } from '@/server/domain/payables';
import { createSale } from '@/server/domain/receivables';
import { decideJournal, submitJournal } from '@/server/domain/ledger';
import { setBudget } from '@/server/domain/budgets';
import { outlook, saveScenario, scenarios } from '@/server/domain/scenarios';
import { saveContract } from '@/server/domain/contracts';
import { deliver } from '@/server/domain/mail';
import { saveModules } from '@/server/org';
import { sum } from '@/lib/money';

describe('the sentence above a report', () => {
  const says = (id: string, rows: Record<string, unknown>[], total: string[] = []) => sentence({ today: '2026-06-01' } as never, { id } as never, {} as never, make(rows, Object.keys(rows[0] ?? { name: 1 }).map((k) => col(k, k)), { total }));
  const decided = (...status: string[]) => status.map((s) => ({ status: s }));
  it('reads properly when there is one of something', () => {
    expect(says('audit-trail', [{ at: 1 }])).toBe('1 action was recorded'); expect(says('approvals', [{ at: 1 }, { at: 2 }])).toBe('2 approvals were recorded'); expect(says('vat-transactions', [{ at: 1 }])).toBe('1 entry makes up the return');
    expect(says('spend-by-supplier', [{ name: 'Ashdown', net: 24_000, share: 100 }], ['net'])).toBe('Everything came from Ashdown, for £240.00'); expect(says('sales-by-customer', [{ name: 'Harbour', net: 30_000, share: 100 }], ['net'])).toBe('Everything was invoiced to Harbour, for £300.00');
    expect(says('spend-by-supplier', [{ name: 'Ashdown', net: 18_000, share: 75 }, { name: 'Finlay', net: 6_000, share: 25 }], ['net'])).toBe('2 suppliers billed £240.00. The largest was Ashdown, with 75%');
    expect(says('department-costs', [{ name: 'Projects', diff: -1 }, { name: 'Operations', diff: 5 }])).toBe('Projects spent more than budgeted'); expect(says('customer-payment-days', [{ name: 'Harbour', over: 1 }, { name: 'Council', over: -4 }])).toBe('Harbour usually pays late, by 1 day');
    expect(says('budget-position', [{ name: 'Travel', department: 'Projects', available: -4_000 }, { name: 'Rent', department: 'Projects', available: 10_000 }], ['available'])).toBe('£60.00 is left to spend this year. 1 budget is overspent: Travel in Projects, by £40.00');
  });
  it('counts only what is really waiting, whatever was said when something was declined', () => {
    expect(says('budget-transfers', decided('Approved', 'Declined: we are waiting until the licences end', 'Withdrawn'))).toBe('3 transfers, none waiting for a decision'); expect(says('budget-transfers', decided('Waiting', 'Approved'))).toBe('2 transfers, of which 1 is waiting for a decision');
    expect(says('manual-journals', decided('Declined: Waiting for approval from the board'))).toBe('1 journal entered by hand, not waiting for approval'); expect(says('manual-journals', decided('Waiting for approval'))).toBe('1 journal entered by hand, waiting for approval');
    expect(says('bursaries', decided('Waiting for approval', 'Waiting for approval'))).toBe('Nothing has been awarded. 2 assessments, all waiting for approval'); expect(says('bursaries', [{ status: 'Waiting for approval', given: null }, { status: 'Approved', given: 48_500 }, { status: 'Withdrawn', given: null }], ['given'])).toBe('£485.00 has been awarded. 3 assessments, of which 1 is waiting for approval');
  });
  it('says so when a list was too long to show in full', () => {
    const rows = Array.from({ length: MOST }, (_, at) => ({ at }));
    expect(says('approvals', rows)).toBe('At least 2,000 approvals were recorded'); expect(says('journals', rows.slice(1))).toBe('1,999 entries were posted'); expect(cutOff(rows)).toEqual(['Only the latest 2,000 are shown. Choose a shorter period to see the rest.']); expect(cutOff(rows.slice(1))).toEqual([]);
  });
});

describe('reports and planning', () => {
  let w: World, n = 0;
  beforeAll(async () => { w = await world({ today: '2026-06-01' }); });
  afterAll(() => w.db.close());

  /** Orders, receives and is billed for the same goods, on the day the test is set to. */
  const buy = async (qty: number, price: number) => {
    const day = w.as('staff').today;
    const r = await createRequisition(w.as('staff'), { title: 'Toner', departmentId: w.dept('IT'), supplierId: w.supplier.screens, lines: [{ description: 'Toner cartridge', qty, unitPrice: price, taxCode: 'S', accountId: w.acc('7100') }] });
    let po = (await decideRequisition(w.as('holder'), r.id, true)).poId;
    if (!po) po = (await decideRequisition(w.as('manager'), r.id, true)).poId;
    const [l] = await w.db.q('select id from po_lines where po_id = $1', [po]);
    await recordReceipt(w.as('staff'), po!, [{ poLineId: l.id, qty }]);
    const [o] = await w.db.q('select number from purchase_orders where id = $1', [po]);
    await captureInvoice(w.as('assistant'), { supplierId: w.supplier.screens, supplierRef: `T-${++n}`, invoiceDate: day, poNumber: o.number, lines: [{ description: 'Toner cartridge', qty, unitPrice: price, taxCode: 'S' }] });
  };

  it('splits an overspend into price and quantity, and the reasons add up exactly', async () => {
    for (const day of ['2026-06-10', '2026-07-10', '2026-08-10']) { w.at(day); await buy(10, 10_000); }
    w.at('2026-09-10'); await buy(20, 12_000);
    w.at('2026-10-14');
    const e = await explainAccount(w.as('accountant'), w.acc('7100'), '2026-09-01', '2026-09-30');
    expect([e.actual, e.budget, e.variance]).toEqual([240_000, 200_000, 40_000]);
    expect(e.reasons.find((r) => /cost £120\.00 each, up from an average of £100\.00/.test(r.text))?.amount).toBe(40_000);
    expect(e.reasons.find((r) => /^20 of Toner cartridge from Northlight Displays Ltd, against a usual \d+/.test(r.text))).toBeTruthy();
    expect(sum(e.reasons, (r) => r.amount)).toBe(e.variance);
    expect(e.reasons[0].links[0].href).toMatch(/^\/purchasing\/orders\//);
  });

  it('explains what moved a balance and always reaches the closing figure', async () => {
    const m = await explainMovement(w.as('accountant'), w.acc('2100'), '2026-09-01', '2026-09-30');
    expect([m.opening, m.closing]).toEqual([360_000, 648_000]);
    expect(m.rows).toEqual([expect.objectContaining({ what: 'Supplier invoices: Northlight Displays Ltd', amount: 288_000, count: 1 })]);
  });

  it('only offers a report to people whose role and modules include it', async () => {
    const ids = (who: string) => available(w.as(who)).map((r) => r.id);
    expect(ids('staff')).toEqual([]);
    await expect(run(w.as('staff'), 'profit-and-loss')).rejects.toThrow(/role/);
    expect(ids('manager')).toContain('corporation-tax');
    expect(ids('manager')).not.toContain('bursaries');
    expect(ids('auditor')).toContain('audit-trail');
    expect(ids('manager').length).toBeGreaterThan(45);
    const on = w.org.modules;
    await saveModules(w.as('manager'), on.filter((m) => m !== 'tax'));
    w.org.modules = on.filter((m) => m !== 'tax');
    const c = { ...w.as('manager'), org: w.org };
    expect(available(c).some((r) => r.module === 'tax')).toBe(false);
    await expect(run(c, 'vat-return')).rejects.toThrow();
    await saveModules(w.as('manager'), on); w.org.modules = on;
    expect(new Set(REPORTS.map((r) => r.id)).size).toBe(REPORTS.length);
  });

  it('explains where the cash went and ends at the bank balance', async () => {
    await importStatement(w.as('assistant'), w.bank, [{ date: '2026-09-15', description: 'BANK CHARGES SEP', amount: -4_000 }]);
    const [t] = await w.db.q("select id from bank_transactions where description = 'BANK CHARGES SEP'");
    await codeLine(w.as('assistant'), t.id, { accountId: w.acc('7500'), taxCode: 'E' });
    const { result } = await run(w.as('manager'), 'cash-movement', { from: '2026-09-01', to: '2026-09-30' });
    expect(result.total!.amount).toBe(-4_000);
    expect(sum(result.rows, (r) => r.cells.amount as number)).toBe(-4_000);
  });

  it('writes files with real numbers and dates in them', async () => {
    const { report, params, result } = await run(w.as('manager'), 'spend-by-supplier', { from: '2026-06-01', to: '2026-10-14' });
    const book = asExcel(w.as('manager'), report, params, result).toString('utf8');
    expect(book).toContain('<v>5400</v>');
    expect(asCsv(result).split(/\r?\n/)[1]).toBe('Northlight Displays Ltd,4,5400.00,100.0');
    const journals = await run(w.as('manager'), 'journals', { from: '2026-09-10', to: '2026-09-10' });
    // 10 September 2026 is day 46275 in Excel's calendar.
    expect(asExcel(w.as('manager'), journals.report, journals.params, journals.result).toString('utf8')).toContain('<v>46275</v>');
  });

  it('cannot be tricked into running a formula from a supplier name', async () => {
    const id = await saveSupplier(w.as('assistant'), { name: '=HYPERLINK("http://bad.example","Pay")', email: 'x@bad.example', termsDays: 30, sortCode: '20-00-00', accountNumber: '87654321' });
    await verifyBank(w.as('manager'), id, 'Called');
    await captureInvoice(w.as('assistant'), { supplierId: id, supplierRef: 'BAD-1', invoiceDate: '2026-10-10', departmentId: w.dept('IT'), lines: [{ description: 'Service', qty: 1, unitPrice: 5_000, taxCode: 'Z', accountId: w.acc('7110') }] });
    const { result } = await run(w.as('manager'), 'invoices-on-hold');
    const line = asCsv(result).split(/\r?\n/).find((l) => l.includes('BAD-1'))!;
    expect(line).not.toMatch(/(^|,)"?=/);
  });

  it('looks at the whole year with actuals first, and changes only the months still to come', async () => {
    const c = w.as('accountant'), base = await outlook(c);
    expect([base.done, base.months.filter((m) => m.actual).length]).toEqual([6, 6]);
    expect(base.budget.operating).toBe(-(200_000 + 150_000 + 80_000) * 12);
    // Six finished months as they were, then six at budget.
    expect(base.statement.operating).toBe(base.soFar.operating - 430_000 * 6);
    const id = await saveScenario(c, { name: 'Cheaper licences', base: 'budget', changes: [{ accountId: w.acc('7110'), kind: 'percent', value: -5_000, from: 1 }] });
    const [s] = await scenarios(c, base.fy), after = await outlook(c, s.base, s.changes);
    expect(s.id).toBe(id);
    expect(after.soFar.operating).toBe(base.soFar.operating);
    expect(after.statement.operating - base.statement.operating).toBe(75_000 * 6);
    await expect(saveScenario(c, { name: 'cheaper licences', base: 'budget', changes: s.changes }, undefined)).rejects.toThrow(/already/);
    await expect(saveScenario(w.as('staff'), { name: 'Mine', base: 'budget', changes: s.changes })).rejects.toThrow(/role/);
  });

  it('expects a grant and a direct debit that come every month to keep coming, and keeps budgets apart from facts', async () => {
    const lines = ['2026-08-05', '2026-09-05'].flatMap((date) => [{ date, description: `COUNCIL GRANT ${date}`, amount: 300_000 }, { date, description: `BUSINESS RATES ${date}`, amount: -50_000 }]);
    await importStatement(w.as('assistant'), w.bank, lines);
    for (const t of await w.db.q("select id, amount from bank_transactions where journal_id is null and (description like 'COUNCIL GRANT%' or description like 'BUSINESS RATES%')")) await codeLine(w.as('assistant'), t.id, { accountId: w.acc(t.amount > 0 ? '4900' : '7010'), taxCode: 'O' });
    await setBudget(w.as('accountant'), 2027, w.acc('7400'), w.dept('OPS'), Array(12).fill(100_000));
    const f = await cashForecast(w.as('manager'), '2026-10-14'), items = f.weeks.flatMap((x) => x.items);
    expect(items.filter((i) => i.kind === 'Regular receipts').map((i) => [i.date, i.amount])).toEqual([['2026-11-05', 300_000], ['2026-12-05', 300_000], ['2027-01-05', 300_000]]);
    expect(items.filter((i) => i.kind === 'Regular payments').map((i) => [i.date, i.amount])).toEqual([['2026-11-05', -50_000], ['2026-12-05', -50_000], ['2027-01-05', -50_000]]);
    expect(items.some((i) => i.kind === 'Budgeted')).toBe(false);
    const plan = f.weeks.flatMap((x) => x.budgeted).filter((i) => i.what.startsWith('Marketing'));
    // £1,000 and VAT a month, in four equal parts paid 30 days later: all of October and November, and the first part of December.
    expect(plan.map((i) => i.amount)).toEqual(Array(9).fill(-30_000));
    expect(plan.map((i) => i.date)).toEqual(['2026-11-17', '2026-11-22', '2026-11-26', '2026-11-30', '2026-12-08', '2026-12-16', '2026-12-23', '2026-12-30', '2027-01-08']);
    expect(f.weeks[12].close).toBe(f.opening + sum(items, (i) => i.amount));
    expect(f.weeks[12].planned).toBe(f.weeks[12].close + sum(f.weeks.flatMap((x) => x.budgeted), (i) => i.amount));
  });

  it('shows profit by month that agrees with the profit and loss account', async () => {
    await createSale(w.as('assistant'), { kind: 'invoice', customerId: w.customer.harbour, date: '2026-09-20', lines: [{ description: 'Survey', qty: 1, unitPrice: 900_000, taxCode: 'S', accountId: w.acc('4000'), departmentId: w.dept('OPS') }] });
    const j = await submitJournal(w.as('accountant'), { date: '2026-09-30', description: 'Rent for September', lines: [{ accountId: w.acc('7000'), departmentId: w.dept('OPS'), debit: 100_000 }, { accountId: w.acc('2120'), credit: 100_000 }] });
    await decideJournal(w.as('manager'), j.id, true, '');
    const pl = (await run(w.as('manager'), 'profit-and-loss', { from: '2026-09-01', to: '2026-09-30' })).result, months = (await run(w.as('manager'), 'profit-by-month', { at: '2026-09-30' })).result;
    const op = pl.rows.find((r) => /^Operating/.test(String(r.cells.name)))!, row = months.rows.find((r) => /^Operating/.test(String(Object.values(r.cells)[0])))!;
    const sept = months.cols.find((c) => /^Sep/.test(c.label))!;
    expect(row.cells[sept.key]).toBe(op.cells.actual);
  });

  it('never sends real email for a demonstration organisation', async () => {
    const out: string[] = [], transport = { sendMail: async (m: { to: string }) => { out.push(m.to); } };
    const send = (c: ReturnType<World['as']>) => deliver(c, undefined, transport as never);
    const [{ n: before }] = await w.db.q("select count(*) as n from messages where org_id = $1 and direction = 'out' and status = 'queued'", [w.org.id]);
    expect(before).toBeGreaterThan(0);
    const demo = { ...w.as('manager'), org: { ...w.org, settings: { ...w.org.settings, demo: true } } };
    expect(await send(demo)).toBe(before); expect(out).toEqual([]);
    await w.db.q("update messages set status = 'queued' where org_id = $1 and status = 'sent'", [w.org.id]);
    expect(await send(w.as('manager'))).toBe(before); expect(out).toHaveLength(before);
  });
  it('counts only the contracts still running as costing money', async () => {
    const c = w.as('accountant'), k = { supplierId: w.supplier.clean, noticeDays: 30, autoRenews: false }, asked = async () => (await run(c, 'contract-register')).result;
    await saveContract(c, { ...k, title: 'Cleaning before', start: '2025-01-01', end: '2025-12-31', annualValue: 500_000 }); expect(await asked()).toMatchObject({ rows: [], headline: 'No contracts are running', notes: ['One contract that has ended is left out.'] });
    await saveContract(c, { ...k, title: 'Cleaning', start: '2026-01-01', end: '2026-12-31', annualValue: 960_000 }); const r = await asked();
    expect(r.rows.map((x) => x.cells.title)).toEqual(['Cleaning']); expect(r.headline).toBe('1 contract costs £9,600.00 a year. The next notice date is 1 Dec 2026, for Cleaning'); expect(r.total).toMatchObject({ annual_value: 960_000 });
  });
});
