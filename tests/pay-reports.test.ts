import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { World, world } from './world';
import { unzip } from './unzip';
import { addStaff, payMonth, soundBooks, startPayroll } from './payroll-world';
import { addItem, addOrder, recordAbsence, savePension, saveTax, setLeaving, setPay } from '@/server/domain/employees';
import { cancelPay, compared } from '@/server/domain/payroll';
import { payOwed } from '@/server/domain/pay-owed';
import { decideJournal, profitAndLoss, activity, submitJournal } from '@/server/domain/ledger';
import { setBudget } from '@/server/domain/budgets';
import { PAY } from '@/server/reports/pay';
import { asCsv, available, readable, run } from '@/server/reports';
import { runSet, sets } from '@/server/reports/sets';
import { chartFor } from '@/server/reports/charts';
import { understand } from '@/server/assistant/understand';
import { sum } from '@/lib/money';

describe('payroll reports', () => {
  let w: World, monthly: string, april: string, may: string;
  const id: Record<string, string> = {}, APRIL = { from: '2026-04-01', to: '2026-04-30', at: '2026-04-30' }, MAY = { from: '2026-05-01', to: '2026-05-31', at: '2026-05-31' };
  const see = async (r: string, q: Record<string, string> = MAY, who = 'accountant') => (await run(w.as(who), r, q)).result;
  const rows = async (r: string, keys: string[], q: Record<string, string> = MAY) => (await see(r, q)).rows.map((x) => keys.map((k) => x.cells[k]));
  beforeAll(async () => {
    w = await world({ today: '2026-04-20' });
    monthly = await startPayroll(w, '2026-04-28');
    await savePension(w.as('accountant'), { name: 'Nest', reference: 'EMP001234567', relief: 'relief', on: 'band', employer: 3, employee: 5, occupational: false, wait: 0, reenrolOn: null });
    id.anna = await addStaff(w, monthly, 'Anna', { details: { nino: 'AB123456C' } });
    id.ben = await addStaff(w, monthly, 'Ben', { pay: { departmentId: w.dept('OPS'), amount: 2_400_000 } });
    id.cara = await addStaff(w, monthly, 'Cara', { details: { born: '2006-12-01' }, pay: { amount: 2_400_000 } });
    id.dev = await addStaff(w, monthly, 'Dev', { details: { job: 'Analyst' }, pay: { departmentId: w.dept('OPS') } });
    await addOrder(w.as('accountant'), id.anna, { kind: 'child', payee: 'Child Maintenance Service', reference: 'CMS-1', received: '2026-04-02', amount: 25_000, fee: true });
    for (const code of ['6000', '6010', '6020']) await setBudget(w.as('accountant'), 2027, w.acc(code), w.dept('IT'), Array(12).fill(code === '6000' ? 500_000 : 40_000));
    april = await payMonth(w, monthly, '2026-04-20');
    // In May: a rise for Ben, a bonus for Anna, a new code for Cara, Dev leaves, and Eve starts.
    await setPay(w.as('accountant'), id.ben, { from: '2026-05-01', basis: 'salary', amount: 2_640_000, hours: 37.5, departmentId: w.dept('OPS') });
    await addItem(w.as('accountant'), id.anna, { kind: 'bonus', name: 'Sales bonus', amount: 50_000, from: '2026-05-01', to: '2026-05-31' });
    await saveTax(w.as('accountant'), id.cara, { from: 'code', code: '1100L' });
    await setLeaving(w.as('accountant'), id.dev, '2026-04-30');
    id.eve = await addStaff(w, monthly, 'Eve', { details: { startedOn: '2026-05-11' }, tax: { from: 'checklist', statement: 'B' } });
    may = await payMonth(w, monthly, '2026-05-18');
  });
  afterAll(() => w.db.close());

  it('are for the people who run, approve and check payroll, and never for the assistant', async () => {
    const ids = PAY.map((r) => r.id), can = (who: string) => available(w.as(who)).filter((r) => r.area === 'Payroll').map((r) => r.id);
    for (const who of ['accountant', 'manager', 'director', 'ceo', 'practice', 'auditor']) expect(can(who), who).toEqual(ids);
    for (const who of ['assistant', 'staff', 'holder']) { expect(can(who), who).toEqual([]); await expect(run(w.as(who), 'pay-by-person')).rejects.toThrow('role'); }
    expect(readable(w.as('director')).some((r) => r.area === 'Payroll')).toBe(false);
    await expect(understand(w.as('director'), 'What was on Anna\'s payslip?')).rejects.toThrow('The assistant doesn\'t read anybody\'s pay. Look under Payroll');
    await expect(understand(w.as('staff'), 'Where is my P60?')).rejects.toThrow('Your own payslips are under Payslips.');
    const without = { ...w.as('director'), org: { ...w.org, modules: w.org.modules.filter((m) => m !== 'payroll') } };
    expect(available(without).some((r) => r.area === 'Payroll')).toBe(false);
  });
  it('say what each run cost, the same as the profit and loss account does', async () => {
    for (const [q, runId] of [[APRIL, april], [MAY, may]] as const) {
      const r = await see('pay-runs', q), [x] = r.rows, pl = profitAndLoss(await activity(w.as('accountant'), q.from, q.to));
      expect(x.href).toBe(`/payroll/runs/${runId}`);
      expect(x.cells.cost).toBe(-sum(pl.rows.flatMap((l) => l.accounts).filter((a) => /^60[012]0$/.test(a.code)), (a) => a.amount));
      expect(Number(x.cells.gross) - Number(x.cells.tax) - Number(x.cells.ni) - Number(x.cells.pension) - Number(x.cells.other)).toBe(x.cells.net);
    }
    // April is four people: £3,000 twice and £2,000 twice. The allowance covers all of the employer's National Insurance, and £1 is kept for Anna's order.
    expect(await rows('pay-runs', ['what', 'people', 'gross', 'er_ni', 'er_pension', 'cost'], APRIL)).toEqual([['April 2026', 4, 1_000_000, 0, 7440 * 2 + 4440, 1_000_000 + 7440 * 2 + 4440 - 100]]);
  });
  it('show each person, and add up to the runs', async () => {
    const r = await see('pay-by-person'), runs = await see('pay-runs');
    expect(r.rows.map((x) => [x.cells.name, x.cells.department, x.cells.gross])).toEqual([['Anna Tester', 'IT', 350_000], ['Ben Tester', 'Operations', 220_000], ['Cara Tester', 'IT', 200_000], ['Eve Tester', 'IT', 214_286]]);
    for (const k of ['gross', 'tax', 'ni', 'pension', 'net']) expect(r.total![k], k).toBe(runs.total![k]);
    expect(r.headline).toMatch(/^4 people were paid £/);
    expect((await see('pay-by-person', { ...MAY, department: w.dept('OPS') })).rows.map((x) => x.cells.name)).toEqual(['Ben Tester']);
    expect((await see('pay-by-person', { from: '2026-04-06', to: '2027-04-05' })).rows.find((x) => x.cells.name === 'Anna Tester')!.cells.gross).toBe(650_000);
  });
  it('say whose pay changed and why', async () => {
    expect(await rows('pay-changes', ['name', 'was', 'now', 'more', 'said'])).toEqual([
      ['Anna Tester', 300_000, 350_000, 50_000, 'Sales bonus £500.00'], ['Ben Tester', 200_000, 220_000, 20_000, 'Salary £200.00 more'], ['Cara Tester', 200_000, 200_000, 0, 'Tax code 1100L, was 1257L'], ['Dev Tester', 300_000, null, -300_000, 'Left on 30 Apr 2026'], ['Eve Tester', null, 214_286, 214_286, 'Started on 11 May 2026'],
    ]);
    expect((await see('pay-changes')).headline).toBe('Pay changed for 5 people, £157.14 less in all');
    // There is nothing to compare the first one with.
    expect(await compared(w.as('accountant'), april)).toEqual([]);
    expect((await see('pay-changes', APRIL)).headline).toBe('Everybody was paid the same as last time');
    expect((await see('pay-changes', { from: '2026-01-01', to: '2026-01-31' })).headline).toBe('Nobody was paid in these dates');
  });
  it('set the cost against each department\'s budget', async () => {
    const r = await see('pay-cost', APRIL);
    expect(r.rows.map((x) => [x.cells.name, x.cells.salaries, x.cells.employer_ni, x.cells.employer_pension, x.cells.budget])).toEqual([['IT', 499_900, 38_745, 7440, 580_000], ['Operations', 500_000, 38_745 + 23_745, 7440 + 4440, 0], ['The organisation as a whole', 0, -(38_745 * 2 + 23_745), 0, 0]]);
    expect(r.total!.actual).toBe((await see('pay-runs', APRIL)).total!.cost);
    expect(chartFor('pay-cost', r)!.series[1].values).toEqual(r.rows.map((x) => x.cells.actual));
  });
  it('show what HMRC is owed, and what has been paid', async () => {
    w.at('2026-06-10');
    const r = await see('hmrc-by-month', {}), [x] = r.rows;
    expect(r.rows.map((y) => y.cells.label)).toEqual(['6 Apr 2026 to 5 May 2026', '6 May 2026 to 5 Jun 2026']);
    expect(x.cells).toMatchObject({ er: 38_745 * 2 + 23_745, rest: -(38_745 * 2 + 23_745), paid: 0, due: '2026-05-22' });
    expect(Number(x.cells.tax) + Number(x.cells.ee)).toBe(x.cells.total);
    expect(r.headline).toMatch(/is owed to HMRC, and £[\d,.]+ of it is late$/);
    await payOwed(w.as('accountant'), { kind: 'paye', amount: Number(x.cells.total), date: '2026-06-10' });
    expect((await see('hmrc-by-month', {})).rows.map((y) => y.cells.left)).toEqual([0, r.rows[1].cells.total]);
    // At the end of May it hadn't been paid.
    expect((await see('hmrc-by-month')).rows[0].cells.left).toBe(x.cells.total);
  });
  it('list pension contributions with what a provider asks for', async () => {
    // £36,000 a year is £3,000 a month, less the £520 that nothing is due on. Cara is too young and Eve has just started.
    expect(await rows('pension-contributions', ['name', 'nino', 'what', 'pension_on', 'pension_employee', 'pension_employer', 'both'], APRIL)).toEqual([['Anna Tester', 'AB123456C', 'April 2026', 248_000, 9920, 7440, 17_360], ['Ben Tester', null, 'April 2026', 148_000, 5920, 4440, 10_360], ['Dev Tester', null, 'April 2026', 248_000, 9920, 7440, 17_360]]);
  });
  it('say whose pay a deduction came from and where it has to go', async () => {
    expect(await rows('pay-deductions', ['to', 'reference', 'person', 'label', 'total', 'left', 'due'])).toEqual([['Child Maintenance Service', 'CMS-1', 'Anna Tester', 'April 2026', 25_000, 25_000, '2026-05-19'], ['Child Maintenance Service', 'CMS-1', 'Anna Tester', 'May 2026', 25_000, 25_000, '2026-06-19']]);
    expect((await see('pay-deductions')).headline).toBe('£500.00 is still to be sent on, and £250.00 of it is late');
  });
  it('list who came and went, and who was away', async () => {
    expect(await rows('starters-leavers', ['name', 'job', 'department', 'started_on', 'left_on'], { from: '2026-04-01', to: '2026-05-31' })).toEqual([['Dev Tester', 'Analyst', 'Operations', '2020-01-06', '2026-04-30'], ['Eve Tester', null, 'IT', '2026-05-11', null]]);
    expect((await see('starters-leavers', { from: '2026-04-01', to: '2026-05-31' })).headline).toBe('1 person started and 1 left');
    // Monday 25 May to Friday 5 June, when somebody works Monday to Friday, is five days in each month.
    await recordAbsence(w.as('accountant'), id.anna, { kind: 'unpaid', from: '2026-05-25', to: '2026-06-05' });
    expect(await rows('time-away', ['name', 'department', 'what', 'days', 'paid'])).toEqual([['Anna Tester', 'IT', 'Unpaid leave', 5, 0]]);
    expect((await see('time-away', { from: '2026-05-01', to: '2026-06-30' })).headline).toBe('1 person was away for 10 working days');
    expect((await see('time-away', { ...MAY, department: w.dept('OPS') })).rows).toEqual([]);
  });
  it('prove the ledger against the payslips, whatever else has happened to the accounts', async () => {
    const off = async (q: Record<string, string>) => (await see('pay-ledger', q)).rows.map((r) => [r.cells.code, r.cells.slips, r.cells.paid, r.cells.hand, r.cells.ledger, r.cells.off]);
    expect((await off(MAY)).every((r) => r[5] === 0)).toBe(true);
    const j = await submitJournal(w.as('accountant'), { date: '2026-06-10', description: 'By hand', lines: [{ accountId: w.acc('6000'), debit: 700, departmentId: w.dept('IT') }, { accountId: w.acc('2210'), credit: 700 }] }); await decideJournal(w.as('manager'), j.id, true);
    await cancelPay(w.as('manager'), may, 'The wrong hours');
    const all = { from: '2026-04-01', to: '2026-06-30' }, x = await see('pay-ledger', all), by = Object.fromEntries((await off(all)).map((r) => [r[0], r]));
    expect(x.headline).toBe('Every account agrees with the payslips');
    expect(by['6000'].slice(3)).toEqual([700, 999_900 + 700, 0]);
    expect(by['2210'].slice(1)).toEqual([by['2210'][2], by['2210'][2], 700, 700, 0]);
    await soundBooks(w);
  });
  it('go into one workbook for the month', async () => {
    const s = sets(w.as('manager')).find((x) => x.id === 'payroll')!;
    expect(s.reports).toHaveLength(8);
    expect(sets(w.as('assistant')).some((x) => x.id === 'payroll')).toBe(false);
    const book = unzip((await runSet(w.as('manager'), 'payroll', { start: '2026-04-01', end: '2026-04-30' })).data);
    expect([...book.keys()].filter((k) => k.startsWith('xl/worksheets/sheet'))).toHaveLength(8);
    expect(asCsv(await see('pension-contributions', APRIL)).split(/\r?\n/)[1]).toMatch(/^EMP-\d+,Anna Tester,AB123456C,April 2026,2026-04-28,2480.00,99.20,74.40,173.60$/);
  });
});
