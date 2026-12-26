import { beforeAll, describe, expect, it } from 'vitest';
import { World, codes, world } from './world';
import { Different, addStaff, openTasks, passPay, soundBooks, startPayroll } from './payroll-world';
import { NewPerson, addItem, addOrder, addPerson, choosePension, dropAbsence, people, person, recordAbsence, saveBefore, saveDetails, saveEmployer, savePayee, savePension, saveSchedule, saveTax, setLeaving, setPay, useSchedule } from '@/server/domain/employees';
import { schedules } from '@/server/domain/pay-records';
import { sweep } from '@/server/domain/automation';
import { ahead, approvePay, bringHours, cancelPay, clearLine, compared, hourly, prepareExtra, prepareRun, recordPaid, sendBack, submitPay, totals, typeHours, typeLine, undoPaid, wageList } from '@/server/domain/payroll';
import type { Flag } from '@/server/payroll/build';
import type { Day } from '@/lib/dates';

let w: World, monthly: string;
const P = 100;
const add = (first: string, o?: Different): Promise<string> => addStaff(w, monthly, first, o);
const setUp = async (startsOn: Day, o?: Parameters<typeof startPayroll>[2]): Promise<void> => { monthly = await startPayroll(w, startsOn, o); };
const slip = async (run: string, id: string): Promise<any> => (await w.db.q('select * from payslips where run_id = $1 and employee_id = $2', [run, id]))[0];
const lines = async (run: string, id: string): Promise<Record<string, number>> => Object.fromEntries((await w.db.q("select l.name, l.amount from payslip_lines l join payslips s on s.id = l.payslip_id where s.run_id = $1 and s.employee_id = $2 order by l.line_no", [run, id])).map((l) => [l.name, l.amount]));
const said = async (run: string, id: string): Promise<string> => ((await slip(run, id)).flags as Flag[]).map((f) => `${f.level}: ${f.text}`).join('\n');
const run = async (id: string): Promise<any> => (await w.db.q('select * from pay_runs where id = $1', [id]))[0];
const pass = (id: string): Promise<void> => passPay(w, id);
const month = async (d: Day): Promise<string> => { w.at(d); return (await prepareRun(w.as('accountant'), monthly)).id; };
const tasks = (kind: string) => openTasks(w, kind);
const sound = (): Promise<void> => soundBooks(w);

describe('a month of pay', () => {
  let anna: string, ben: string, cara: string, april: string;
  beforeAll(async () => {
    w = await world({ today: '2026-04-20' });
    await setUp('2026-04-28');
    anna = await add('Anna');
    ben = await add('Ben', { pay: { basis: 'hourly', amount: 1_350, hours: null, departmentId: w.dept('OPS') } });
    cara = await add('Cara', { details: { born: '2006-12-01', startedOn: '2025-06-02' }, pay: { amount: 24_000 * P } });
    april = await month('2026-04-20');
  });
  it('is worked out for everybody at once', async () => {
    expect(await slip(april, anna)).toMatchObject({ gross: 300_000, taxable: 300_000, tax: 39_020, ni_employee: 15_616, ni_employer: 38_745, net: 245_364, ni_letter: 'A' });
    expect(await slip(april, cara)).toMatchObject({ gross: 200_000, tax: 19_020, ni_employee: 7_616, ni_employer: 0, net: 173_364, ni_letter: 'M' });
    expect((await tasks('check_pay')).map((t) => t.title)).toEqual(['Check pay for April 2026']);
  });
  it('stops until hours that vary are entered', async () => {
    expect(await said(april, ben)).toContain('stop: Enter the hours they worked.');
    await expect(submitPay(w.as('accountant'), april)).rejects.toThrow('Ben Tester: Enter the hours they worked.');
    expect(await typeHours(w.as('accountant'), april, [{ employeeId: ben, hours: 120 }])).toBe(1);
    expect(await slip(april, ben)).toMatchObject({ gross: 162_000, tax: 11_420, ni_employee: 4_576, ni_employer: 18_045, net: 146_004, hours: 120 });
    await expect(typeHours(w.as('accountant'), april, [{ employeeId: anna, hours: 10 }])).rejects.toThrow('is paid a salary');
  });
  it('pays overtime at so many times the usual rate, and takes it off again', async () => {
    const extra = async () => w.db.q("select l.name, l.quantity, l.rate, l.amount from payslip_lines l join payslips s on s.id = l.payslip_id where s.run_id = $1 and s.employee_id = $2 and l.kind = 'overtime'", [april, ben]);
    const slips = () => w.db.q("select employee_id, id from payslips where run_id = $1 order by employee_id", [april]), was = await slips();
    await typeHours(w.as('accountant'), april, [{ employeeId: ben, hours: 120, overtime: 4 }]);
    // Whoever has a payslip open is still looking at the same one after it has been worked out again.
    expect(await slips()).toEqual(was);
    expect(await extra()).toEqual([{ name: 'Overtime', quantity: 4, rate: 2_025, amount: 8_100 }]);
    expect(await slip(april, ben)).toMatchObject({ gross: 170_100, hours: 124 });
    await typeHours(w.as('accountant'), april, [{ employeeId: ben, hours: 120, overtime: 2.5 }], 2);
    expect(await extra()).toEqual([{ name: 'Overtime', quantity: 2.5, rate: 2_700, amount: 6_750 }]);
    // Hours sent without overtime leave it alone.
    await typeHours(w.as('accountant'), april, [{ employeeId: ben, hours: 120 }]);
    expect((await extra()).length).toBe(1);
    await typeHours(w.as('accountant'), april, [{ employeeId: ben, hours: 120, overtime: 0 }]);
    expect(await extra()).toEqual([]);
    expect(await slip(april, ben)).toMatchObject({ gross: 162_000, hours: 120 });
    await expect(typeHours(w.as('accountant'), april, [{ employeeId: ben, hours: 120, overtime: 1 }], 0.5)).rejects.toThrow('between one and five times');
  });
  it('is kept from people who have no business with it', async () => {
    for (const who of ['assistant', 'staff', 'holder']) await expect(people(w.as(who))).rejects.toThrow();
    for (const who of ['ceo', 'auditor']) { expect((await people(w.as(who))).length).toBe(3); await expect(setPay(w.as(who), anna, { from: '2026-05-01', basis: 'salary', amount: 1, hours: null })).rejects.toThrow(); }
  });
  it('needs a second person, and changes nothing once it has been sent', async () => {
    await submitPay(w.as('manager'), april);
    await expect(approvePay(w.as('manager'), april)).rejects.toThrow('You checked this pay run, so someone else needs to approve it.');
    await expect(approvePay(w.as('accountant'), april)).rejects.toThrow();
    await expect(typeLine(w.as('accountant'), { runId: april, employeeId: anna, kind: 'bonus', amount: 1_000 })).rejects.toThrow('has gone for approval');
    await expect(w.db.q('update payslips set net = net + 1, gross = gross + 1 where run_id = $1', [april])).rejects.toThrow('cannot be changed');
    await sendBack(w.as('director'), april, 'Ben worked 121 hours');
    expect((await run(april)).status).toBe('draft');
    expect((await slip(april, ben)).hours).toBe(120);
    expect((await tasks('turned_down')).map((t) => t.title)).toEqual(['Pay for April 2026 was sent back: £5,647.32 to 3 people']);
    await typeHours(w.as('accountant'), april, [{ employeeId: ben, hours: 120 }]);
  });
  it('notices when somebody\'s record changed after it was checked', async () => {
    await submitPay(w.as('accountant'), april);
    await setPay(w.as('accountant'), anna, { from: '2026-04-01', basis: 'salary', amount: 48_000 * P, hours: 37.5, departmentId: w.dept('IT') });
    await expect(approvePay(w.as('manager'), april)).rejects.toThrow('The record of Anna Tester has changed since this was checked.');
    await sendBack(w.as('manager'), april, 'Anna\'s pay was changed by mistake');
    expect((await slip(april, anna)).gross).toBe(400_000);
    await setPay(w.as('accountant'), anna, { from: '2026-04-01', basis: 'salary', amount: 36_000 * P, hours: 37.5, departmentId: w.dept('IT') });
    await submitPay(w.as('accountant'), april);
    expect(await approvePay(w.as('manager'), april)).toEqual({ net: 564_732, people: 3 });
  });
  it('is posted by department, with the allowance taken off what is owed', async () => {
    const r = await run(april);
    expect(await codes(w, r.journal_id)).toEqual({ '2210': -97_268, '2230': -564_732, '6000': 662_000, '6010': 0 });
    expect(r).toMatchObject({ allowance: 56_790, recovered: 0, compensation: 0, levy: 0, status: 'approved' });
    expect(await w.db.q("select d.code, sum(l.amount) as amount from ledger_lines l join departments d on d.id = l.department_id where l.journal_id = $1 and l.account_code = '6000' group by d.code order by d.code", [r.journal_id])).toEqual([{ code: 'IT', amount: 500_000 }, { code: 'OPS', amount: 162_000 }]);
    expect((await w.db.q('select date, description from journals where id = $1', [r.journal_id]))[0]).toEqual({ date: '2026-04-28', description: 'Payroll for April 2026' });
    await sound();
  });
  it('can never be altered, only cancelled', async () => {
    for (const sql of ['update payslips set hours = 1 where run_id = $1', 'delete from payslips where run_id = $1', "update pay_runs set status = 'draft' where id = $1", 'update pay_runs set allowance = 0 where id = $1', 'delete from pay_runs where id = $1']) await expect(w.db.q(sql, [april])).rejects.toThrow('NB:');
  });
  it('lists who to pay, and records that they were paid', async () => {
    const list = await wageList(w.as('accountant'), april);
    expect(list.lines.map((l) => [l.name, l.sortCode, l.account, l.amount])).toEqual([['Anna Tester', '200000', '11112222', 245_364], ['Ben Tester', '200000', '11112222', 146_004], ['Cara Tester', '200000', '11112222', 173_364]]);
    w.at('2026-04-28');
    const { journals } = await recordPaid(w.as('accountant'), april, { date: '2026-04-28' });
    expect(journals.map((j) => [j.employeeId, j.amount])).toEqual([[null, 564_732]]);
    expect(await codes(w, journals[0].id)).toEqual({ '1200': -564_732, '2230': 564_732 });
    await expect(recordPaid(w.as('accountant'), april, { date: '2026-04-28' })).rejects.toThrow('already recorded as paid');
    await expect(cancelPay(w.as('manager'), april, 'Wrong')).rejects.toThrow('has been paid');
    expect(await tasks('pay_people')).toEqual([]);
    await undoPaid(w.as('manager'), april, 'The bank rejected the file');
    expect((await run(april)).status).toBe('approved');
    expect((await tasks('pay_people')).length).toBe(1);
    await recordPaid(w.as('accountant'), april, { date: '2026-04-28' });
    await sound();
  });
});

describe('hours that vary', () => {
  let anna: string, ben: string, dee: string, eli: string, fay: string, july: string;
  const now = async (id: string) => (await hourly(w.as('accountant'), july)).find((h) => h.id === id)!, file = (csv: string, times?: number) => bringHours(w.as('accountant'), july, csv, times);
  beforeAll(async () => {
    w = await world({ today: '2026-07-20' });
    await setUp('2026-07-28');
    const byHour = (amount: number, hours: number | null) => ({ pay: { basis: 'hourly' as const, amount, hours, departmentId: w.dept('OPS') } });
    anna = await add('Anna');
    ben = await add('Ben', { ...byHour(1_350, null) });
    dee = await add('Dee', { ...byHour(1_400, null) });
    eli = await add('Eli', { ...byHour(1_500, 20) });
    fay = await add('Fay', { ...byHour(1_300, null) });
    await setPay(w.as('accountant'), fay, { from: '2026-07-13', basis: 'hourly', amount: 1_450, hours: null, departmentId: w.dept('OPS') });
    july = await month('2026-07-20');
  });
  it('are unknown until somebody says, unless the contract does', async () => {
    expect((await hourly(w.as('accountant'), july)).map((h) => [h.name, h.rate, h.hours, h.rates])).toEqual([['Ben Tester', 1_350, null, 1], ['Dee Tester', 1_400, null, 1], ['Eli Tester', 1_500, (await now(eli)).hours, 1], ['Fay Tester', 1_300, null, 2]]);
    expect((await now(eli)).hours).toBeGreaterThan(80);
    await expect(hourly(w.as('assistant'), july)).rejects.toThrow('doesn\'t allow this');
  });
  it('come from a file, by payroll number, with several rows for one person added up', async () => {
    const number = async (id: string) => (await now(id)).number;
    expect(await file(`Payroll no,Employee,Total hours,OT hours\n${await number(ben)},Ben,37.5,2\n${await number(ben)},Ben,37:30,\n`)).toEqual({ people: 1, salaried: [], split: [], missing: ['Dee Tester', 'Fay Tester'] });
    expect(await now(ben)).toMatchObject({ hours: 75, overtime: 2, overtimeRate: 2_025 });
    expect(await slip(july, ben)).toMatchObject({ gross: 75 * 1_350 + 2 * 2_025, hours: 77 });
  });
  it('come by name when there is no number, whichever way round it is written', async () => {
    expect(await file('Name,Hours\n"Tester, Dee",10\nBEN TESTER,80\nAnna Tester,40\nFay Tester,12\n', 2)).toEqual({ people: 2, salaried: ['Anna Tester'], split: ['Fay Tester'], missing: [] });
    // There was no overtime column, so what was there before stays.
    expect(await now(ben)).toMatchObject({ hours: 80, overtime: 2 });
    expect(await now(dee)).toMatchObject({ hours: 10, overtime: null });
    expect((await now(fay)).hours).toBeNull();
    await file('Name,Hours,Overtime\nBen Tester,80,0\nDee Tester,10,1\n', 2);
    expect(await now(ben)).toMatchObject({ hours: 80, overtime: null });
    expect(await now(dee)).toMatchObject({ overtime: 1, overtimeRate: 2_800 });
  });
  it('change nothing when any row can\'t be read', async () => {
    const before = await hourly(w.as('accountant'), july);
    await expect(file('Name,Hours\nBen Tester,5\nBen Nobody,6\nDee Tester,lots\n,4\n')).rejects.toThrow("Line 3: Ben Nobody isn't in this pay run. Line 4: Dee Tester needs a number of hours, such as 37.5 or 37:30. Line 5 doesn't say who it is for. Nothing has been changed.");
    await expect(file('Name,Weekly total\nBen Tester,5\n')).rejects.toThrow('The file needs a column headed "Payroll number" or "Name", and one headed "Hours".');
    await expect(file('Name,Hours\n')).rejects.toThrow('no rows');
    await expect(file('Name,Hours\nAnna Tester,5\n')).rejects.toThrow('Nobody in that file is paid by the hour');
    await expect(file('Name,Hours\nFay Tester,5\n')).rejects.toThrow('Fay Tester had more than one rate in this time.');
    expect(await hourly(w.as('accountant'), july)).toEqual(before);
  });
  it('say which pay comes next, and when it will be worked out', async () => {
    const [next] = await ahead(w.as('accountant'));
    expect(next).toMatchObject({ name: 'August 2026', works: '2026-08-18', people: 5, known: true, draft: (await run(july)).number });
    await setLeaving(w.as('accountant'), eli, '2026-07-31');
    expect((await ahead(w.as('accountant')))[0]).toMatchObject({ name: 'August 2026', people: 4 });
    // A draft that has been cancelled leaves its own month to be done.
    await cancelPay(w.as('accountant'), july, '');
    expect((await ahead(w.as('accountant')))[0]).toMatchObject({ name: 'July 2026', works: '2026-07-18', people: 5, draft: null });
  });
});

describe('what happens to people', () => {
  let anna: string, cara: string, dev: string, may: string, june: string, sick: string;
  beforeAll(async () => {
    w = await world({ today: '2026-04-20' });
    await setUp('2026-04-28', { allowance: false });
    anna = await add('Anna'); cara = await add('Cara', { pay: { amount: 24_000 * P } });
    await pass(await month('2026-04-20'));
  });
  it('pays what was missed when a rise is agreed late', async () => {
    w.at('2026-05-18');
    await setPay(w.as('accountant'), anna, { from: '2026-04-15', basis: 'salary', amount: 39_000 * P, hours: 37.5, departmentId: w.dept('IT') });
    dev = await add('Dev', { details: { startedOn: '2026-05-11', born: '1999-02-02' }, pay: { amount: 31_200 * P } });
    may = await month('2026-05-18');
    expect(await lines(may, anna)).toEqual({ Salary: 325_000, 'Back pay, April 2026': 13_637 });
    expect(await said(may, anna)).toContain('Pay changed on 15 Apr 2026 from £36,000.00 a year to £39,000.00 a year, entered by accountant.');
  });
  it('pays part of a month to somebody who starts in it', async () => {
    expect(await lines(may, dev)).toEqual({ 'Salary, 15 of 21 working days': 185_714 });
    expect((await slip(may, dev)).tax).toBe(0); // Two months of allowance against part of a month.
  });
  it('asks for average earnings when it can\'t know them, and then works out sick pay', async () => {
    sick = await recordAbsence(w.as('accountant'), cara, { kind: 'sick', from: '2026-05-05', to: '2026-05-07' });
    expect(await said(may, cara)).toContain('stop: Enter their average weekly earnings for the sick absence that began on 5 May 2026.');
    await recordAbsence(w.as('accountant'), cara, { kind: 'sick', from: '2026-05-05', to: '2026-05-07', average: 46_154 }, sick);
    expect(await lines(may, cara)).toEqual({ Salary: 200_000, 'Sick, 3 days': -28_571, 'Statutory sick pay': 7_395 });
    await pass(may);
    await sound();
  });
  it('averages what a new starter has been paid', async () => {
    w.at('2026-06-17');
    const id = await recordAbsence(w.as('accountant'), dev, { kind: 'sick', from: '2026-06-01', to: '2026-06-02' });
    const a = (await person(w.as('accountant'), dev)).absenceRows.find((x) => x.id === id)!;
    expect(a).toMatchObject({ entitled: true, awe: 619_046_666, awe_how: '£1,857.14 paid from 11 May 2026 to 28 May 2026, over 21 days, times 7' });
    june = await month('2026-06-17');
    expect(await lines(june, dev)).toEqual({ Salary: 260_000, 'Sick, 2 days': -23_636, 'Statutory sick pay': 4_930 });
  });
  it('puts right on the next payslip what was only found out later', async () => {
    // Cara was really off for two more days in May, and Dev only for one in June.
    await recordAbsence(w.as('accountant'), cara, { kind: 'sick', from: '2026-05-05', to: '2026-05-11', average: 46_154 }, sick);
    expect(await lines(june, cara)).toEqual({ Salary: 200_000, 'Sick, 2 days': -19_048, 'Statutory sick pay': 4_930 });
    await pass(june);
    w.at('2026-07-20');
    await recordAbsence(w.as('accountant'), dev, { kind: 'sick', from: '2026-06-01', to: '2026-06-01' }, (await person(w.as('accountant'), dev)).absenceRows[0].id);
    const july = await month('2026-07-20');
    expect(await lines(july, dev)).toEqual({ Salary: 260_000, 'Sick, 1 day put back': 11_818, 'Statutory sick pay': -2_465 });
    // An absence that never happened is taken out in full.
    await dropAbsence(w.as('accountant'), sick);
    expect(await lines(july, cara)).toEqual({ Salary: 200_000, 'Sick, 5 days put back': 47_619, 'Statutory sick pay': -12_325 });
    await pass(july);
    await sound();
  });
  it('gives a leaver their last pay, and taxes anything later by itself', async () => {
    w.at('2026-08-14');
    await setLeaving(w.as('accountant'), anna, '2026-08-14');
    const august = await month('2026-08-14');
    await typeLine(w.as('accountant'), { runId: august, employeeId: anna, kind: 'holiday', quantity: 4, rate: 15_000, name: 'Holiday not taken, 4 days' });
    expect(await lines(august, anna)).toEqual({ 'Salary, 10 of 21 working days': 154_762, 'Holiday not taken, 4 days': 60_000 });
    expect(await slip(august, anna)).toMatchObject({ final: true, tax_code: '1257L' });
    await pass(august);
    await expect(setLeaving(w.as('accountant'), anna, null)).rejects.toThrow('HMRC was told that they left');
    w.at('2026-09-21');
    const september = await month('2026-09-21');
    expect(await slip(september, anna)).toBeUndefined();
    await pass(september);
    w.at('2026-10-05');
    const { id: extra } = await prepareExtra(w.as('accountant'), { scheduleId: monthly, payDay: '2026-10-05', employeeIds: [anna] });
    await typeLine(w.as('accountant'), { runId: extra, employeeId: anna, kind: 'bonus', amount: 100_000, name: 'Bonus for last year' });
    // Code 0T on its own: 20% of £1,000. National Insurance as if for one week: 8% from £242 to £967, and 2% of the £33 above.
    expect(await slip(extra, anna)).toMatchObject({ after_leaving: true, tax_code: '0T', tax_week1: true, tax: 20_000, ni_employee: 5_800 + 66, net: 74_134 });
    await pass(extra);
    await sound();
  });
});

describe('changes by hand', () => {
  let anna: string, r: string;
  beforeAll(async () => { w = await world({ today: '2026-04-20' }); await setUp('2026-04-28'); anna = await add('Anna'); r = await month('2026-04-20'); });
  it('are kept, with what they replaced and why, when everything is worked out again', async () => {
    await expect(typeLine(w.as('accountant'), { runId: r, employeeId: anna, key: 'pay:2020-01-06', amount: 290_000 })).rejects.toThrow('Say why');
    await typeLine(w.as('accountant'), { runId: r, employeeId: anna, key: 'pay:2020-01-06', amount: 290_000, note: 'One day unpaid, agreed with Anna' });
    await typeLine(w.as('accountant'), { runId: r, employeeId: anna, kind: 'bonus', amount: 50_000 });
    await addItem(w.as('accountant'), anna, { kind: 'deduct', name: 'Season ticket loan', amount: 20_000, from: '2026-04-01', stopAt: 50_000 });
    expect(await lines(r, anna)).toEqual({ Salary: 290_000, Bonus: 50_000, 'Season ticket loan': -20_000 });
    expect(await said(r, anna)).toContain('look: Salary was changed by accountant from £3,000.00 to £2,900.00: One day unpaid, agreed with Anna.');
    await clearLine(w.as('accountant'), { runId: r, employeeId: anna, key: 'pay:2020-01-06' });
    expect((await lines(r, anna)).Salary).toBe(300_000);
  });
  it('takes a loan back until it is paid off', async () => {
    await pass(r);
    expect(await codes(w, (await run(r)).journal_id)).toMatchObject({ '2231': -20_000 });
    const may = await month('2026-05-18'); expect(await lines(may, anna)).toMatchObject({ 'Season ticket loan': -20_000 }); await pass(may);
    const june = await month('2026-06-18'); expect(await lines(june, anna)).toMatchObject({ 'Season ticket loan': -10_000 }); await pass(june);
    const july = await month('2026-07-18'); expect(await lines(july, anna)).toEqual({ Salary: 300_000 });
    await cancelPay(w.as('accountant'), july);
  });
  it('adds a second payment in the same month to the first for National Insurance', async () => {
    const july = await month('2026-07-18'); await pass(july);
    const { id } = await prepareExtra(w.as('accountant'), { scheduleId: monthly, payDay: '2026-07-31', employeeIds: [anna] });
    await typeLine(w.as('accountant'), { runId: id, employeeId: anna, kind: 'commission', amount: 200_000 });
    // £3,000 used up the threshold and all but £1,189 of what is charged at 8%, so £811 is at 2%.
    expect(await slip(id, anna)).toMatchObject({ ni_employee: 118_900 * 0.08 + 81_100 * 0.02, ni_employer: 30_000 });
    // Nobody can be paid for a day before a payslip they already have.
    await pass(id);
    await expect(prepareExtra(w.as('accountant'), { scheduleId: monthly, payDay: '2026-07-30', employeeIds: [anna] })).rejects.toThrow('has been approved for 31 Jul 2026');
    await expect(prepareExtra(w.as('accountant'), { scheduleId: monthly, payDay: '2026-08-29', employeeIds: [anna] })).rejects.toThrow('Work out the pay for August 2026 first.');
  });
  it('comes out of the ledger when it is cancelled, and can be worked out again', async () => {
    const august = await month('2026-08-17'); await pass(august);
    const before = await run(august);
    await expect(cancelPay(w.as('accountant'), august, 'Wrong')).rejects.toThrow();
    await cancelPay(w.as('manager'), august, 'The bonus was left out');
    expect((await w.db.q('select reversed_by is not null as back from journals where id = $1', [before.journal_id]))[0].back).toBe(true);
    const again = await month('2026-08-17');
    expect((await run(again)).number).not.toBe(before.number);
    await pass(again);
    expect(await slip(again, anna)).toMatchObject({ gross: 300_000 });
    await sound();
  });
});

describe('pensions', () => {
  let anna: string, zoe: string, r: string;
  beforeAll(async () => {
    w = await world({ today: '2026-04-20' }); await setUp('2026-04-28');
    await savePension(w.as('accountant'), { name: 'Harbour Workplace Pension', relief: 'relief', on: 'band', employer: 3, employee: 5, occupational: false, wait: 0, reenrolOn: '2026-09-01' });
    anna = await add('Anna'); zoe = await add('Zoe', { details: { born: '2005-02-02', startedOn: '2025-01-06' }, pay: { amount: 24_000 * P } });
    r = await month('2026-04-20');
  });
  it('are only for schemes that meet the legal minimum', async () => {
    await expect(savePension(w.as('accountant'), { name: 'Thin', relief: 'net', on: 'band', employer: 2, employee: 5, occupational: false, wait: 0, reenrolOn: null })).rejects.toThrow('at least 3%');
  });
  it('enrols whoever has to be, when their pay is approved', async () => {
    // £3,000 less £520 is £2,480. They give 5% less the 20% the scheme claims back, and the employer 3%.
    expect(await slip(r, anna)).toMatchObject({ enrolled_on: '2026-04-01', pension_on: 248_000, pension_employee: 9_920, pension_employer: 7_440 });
    expect(await slip(r, zoe)).toMatchObject({ enrolled_on: null, pension_employee: 0 });
    expect((await person(w.as('accountant'), anna)).pension).toBe('assess');
    await pass(r);
    expect(await person(w.as('accountant'), anna)).toMatchObject({ pension: 'in', pensionFrom: '2026-04-01' });
    expect(await tasks('pension_duty')).toMatchObject([{ title: 'Tell Anna Tester about their pension', entity_id: anna, due_on: '2026-05-13' }]);
    expect(await codes(w, (await run(r)).journal_id)).toMatchObject({ '2220': -17_360, '6020': 7_440 });
  });
  it('gives everything back to somebody who opts out in time', async () => {
    w.at('2026-04-30');
    expect(await choosePension(w.as('accountant'), anna, { choice: 'leave', on: '2026-04-30' })).toContain('gives back what was taken');
    const may = await month('2026-05-18');
    // Tax for the year so far is £780.60, so May's is £390.40.
    expect(await slip(may, anna)).toMatchObject({ pension_employee: -9_920, pension_employer: -7_440, tax: 39_040, net: 300_000 - 39_040 - 15_616 + 9_920 });
    await pass(may);
    const june = await month('2026-06-18');
    expect(await slip(june, anna)).toMatchObject({ pension_employee: 0, pension_employer: 0, net: 300_000 - 39_040 - 15_616 });
    await pass(june); await pass(await month('2026-07-17')); await pass(await month('2026-08-17'));
  });
  it('puts people back in every three years, unless they left within the last one', async () => {
    const leo = await add('Leo', { paidFrom: '2026-08-01' });
    await w.db.q("update employees set pension = 'out', pension_from = '2024-01-01', pension_left = '2024-06-01' where id = $1", [leo]);
    const september = await month('2026-09-17');
    expect((await slip(september, leo)).enrolled_on).toBe('2026-09-01');
    expect((await slip(september, anna)).enrolled_on).toBeNull();
    await pass(september);
    // Cancelling the run puts back what it did, so doing it again does the same.
    await cancelPay(w.as('manager'), september, 'A bonus was missed');
    expect((await person(w.as('accountant'), leo))).toMatchObject({ pension: 'out', pensionFrom: '2024-01-01', pensionLeft: '2024-06-01' });
    expect((await w.db.q('select reenrol_on from payroll_employer where org_id = $1', [w.org.id]))[0].reenrol_on).toBe('2026-09-01');
    expect((await tasks('pension_duty')).map((t) => t.title)).toEqual([]);
    const second = await month('2026-09-17');
    expect((await slip(second, leo)).enrolled_on).toBe('2026-09-01');
    await pass(second);
    expect((await person(w.as('accountant'), leo))).toMatchObject({ pension: 'in', pensionFrom: '2026-09-01' });
    expect((await tasks('pension_duty')).map((t) => t.title)).toEqual(['Tell Leo Tester about their pension', 'Tell The Pensions Regulator that you have re-enrolled your staff']);
    expect((await w.db.q('select reenrol_on from payroll_employer where org_id = $1', [w.org.id]))[0].reenrol_on).toBe('2029-09-01');
    await sound();
  });
});

describe('moving payroll here part way through a year', () => {
  it('carries on from the figures so far', async () => {
    w = await world({ today: '2026-10-14' }); await setUp('2026-10-28');
    const anna = await add('Anna');
    // Six months at £3,000: tax of £390.20 a month, which comes to £2,341.80 when it is worked out on the year so far.
    await saveBefore(w.as('accountant'), anna, { year: 2027, taxable: 1_800_000, tax: 234_180, student: 0, postgrad: 0, pensionNet: 0, pensionOther: 0, ni: [{ letter: 'A', earned: 1_800_000, atLel: 335_400, toPt: 293_400, toUel: 1_171_200, employee: 93_696, employer: 232_470 }] });
    const r = await month('2026-10-19'), s = await slip(r, anna);
    expect(s).toMatchObject({ gross: 300_000, ni_employee: 15_616 });
    // Tax to the end of month seven on £21,000: £21,000 less seven months of allowance, rounded down to the pound, at 20%.
    expect(s.tax + 234_180).toBe(Math.floor((2_100_000 - s.workings.tax.free) / 100) * 20);
    expect(await lines(r, anna)).toEqual({ Salary: 300_000 });
    // The allowance already used against their employer's National Insurance counts too.
    await pass(r);
    expect((await run(r)).allowance).toBe(38_745 + 232_470);
    await expect(saveBefore(w.as('accountant'), anna, { year: 2027, taxable: 1, tax: 0, student: 0, postgrad: 0, pensionNet: 0, pensionOther: 0, ni: [] })).rejects.toThrow('was worked out from these figures');
  });
  it('asks for them, because tax without them would be wrong', async () => {
    w = await world({ today: '2026-10-14', keep: true }); await setUp('2026-10-28');
    const late = await add('Lara', { unknown: true }), fresh = await add('Nell', { details: { startedOn: '2026-10-01' } });
    const missing = async () => (await people(w.as('accountant'))).map((p) => [p.name, p.missing.includes('pay so far this year')]);
    expect(await missing()).toEqual([['Lara Tester', true], ['Nell Tester', false]]);
    const r = await month('2026-10-19'), stops = async () => (await run(r)).flags.filter((f: Flag & { name?: string }) => f.level === 'stop').map((f: Flag & { name?: string }) => [f.name, f.text]);
    expect(await stops()).toEqual([['Lara Tester', 'Enter what they were paid from 6 Apr 2026 until 30 Sept 2026, because tax is worked out on the year so far. Enter zeros if it was nothing.']]);
    await expect(submitPay(w.as('accountant'), r)).rejects.toThrow('Enter what they were paid from 6 Apr 2026');
    await saveBefore(w.as('accountant'), late, { year: 2027, taxable: 0, tax: 0, student: 0, postgrad: 0, pensionNet: 0, pensionOther: 0, ni: [] });
    expect([await stops(), (await missing())[0], (await slip(r, fresh)).gross]).toEqual([[], ['Lara Tester', false], 300_000]);
    await pass(r);
  });
  it('won\'t pay anybody after the last rates it has', async () => {
    w.at('2027-04-10');
    for (let i = 0; i < 5; i++) await pass(await month('2027-03-10'));
    await expect(month('2027-04-10')).rejects.toThrow('HMRC\'s rates up to 5 April 2027');
  });
});

describe('pay days', () => {
  it('can be put away once nobody is paid on them, and brought back', async () => {
    w = await world({ today: '2026-04-20' }); await setUp('2026-04-28');
    const old = monthly, weekly = await saveSchedule(w.as('accountant'), { name: 'Weekly shop staff', frequency: 'week', anchor: '2026-04-06', payDay: 5, inArrears: false }), anna = await add('Anna');
    await expect(useSchedule(w.as('staff'), old, false)).rejects.toThrow('doesn\'t allow this');
    await expect(useSchedule(w.as('accountant'), old, false)).rejects.toThrow('Anna Tester is still paid on it.');
    await useSchedule(w.as('accountant'), weekly, false);
    await expect(prepareRun(w.as('accountant'), weekly)).rejects.toThrow('isn\'t used any more');
    await expect(add('Bea', { details: { scheduleId: weekly } })).rejects.toThrow('Choose when they are paid.');
    const april = await month('2026-04-20'); await pass(april);
    await setLeaving(w.as('accountant'), anna, '2026-04-20');
    w.at('2026-05-01');
    await expect(useSchedule(w.as('accountant'), old, false)).rejects.toThrow('PYR-00001 isn\'t finished yet.');
    await recordPaid(w.as('accountant'), april, { date: '2026-04-28' });
    await useSchedule(w.as('accountant'), old, false);
    expect((await schedules(w.as('accountant'))).map((s) => [s.name, s.active])).toEqual([['Monthly staff', false], ['Weekly shop staff', false]]);
    // The daily round leaves them alone, and nothing about what was paid on them changes.
    await sweep(w.as('system'));
    expect((await w.db.q('select count(*)::int as n from pay_runs where org_id = $1', [w.org.id]))[0].n).toBe(1);
    await useSchedule(w.as('accountant'), weekly, true);
    await add('Bea', { details: { scheduleId: weekly, startedOn: '2026-05-04' } });
    await sound();
  });
});

describe('records', () => {
  beforeAll(async () => { w = await world({ today: '2026-04-20' }); await setUp('2026-04-28'); });
  it('refuse what HMRC would refuse', async () => {
    await expect(add('Anna', { details: { nino: 'QQ123456C' } })).rejects.toThrow('National Insurance number');
    await expect(add('Anna', { details: { nino: 'BG123456C' } })).rejects.toThrow('National Insurance number');
    await expect(add('Anna', { details: { postcode: 'nonsense' } })).rejects.toThrow('isn\'t a UK postcode');
    await expect(add('Anna', { details: { address: null } })).rejects.toThrow('at least two lines');
    await expect(add('Anna', { tax: { code: '12570' } })).rejects.toThrow('isn\'t a tax code');
    await expect(add('Anna', { tax: { niBasis: 'freeport' } })).rejects.toThrow('postcode of the freeport');
    await expect(add('Anna', { tax: { niBasis: 'zone', workplace: 'nowhere' } })).rejects.toThrow('isn\'t a UK postcode');
    await expect(add('Anna', { bank: { sortCode: '20-00', accountNumber: '1' } })).rejects.toThrow('six figures');
    await expect(add('Anna', { details: { born: '2020-01-01', startedOn: '2026-04-01' } })).rejects.toThrow('too young');
  });
  it('give a starter the right code for what they said', async () => {
    const code = async (first: string, tax: Different['tax']) => { const p = await person(w.as('accountant'), await add(first, { tax, details: { startedOn: '2026-04-13' } })); return [p.code, p.week1]; };
    expect(await code('First', { from: 'checklist', statement: 'A', code: null })).toEqual(['1257L', false]);
    expect(await code('Second', { from: 'checklist', statement: 'B', code: null })).toEqual(['1257L', true]);
    expect(await code('Third', { from: 'checklist', statement: 'C', code: null })).toEqual(['BR', false]);
    expect(await code('Fourth', { from: 'checklist', statement: null, code: null })).toEqual(['0T', true]);
    expect(await code('Fifth', { from: 'p45', code: 's1300l x' })).toEqual(['S1300L', true]);
  });
  it('point out new bank details to whoever approves the pay', async () => {
    const id = await add('Vera'), r = await month('2026-04-20');
    await pass(r);
    w.at('2026-05-11');
    await savePayee(w.as('accountant'), id, { sortCode: '40-11-22', accountNumber: '99998888' });
    const may = await month('2026-05-18');
    expect(await said(may, id)).toContain('look: Bank details were changed on 11 May 2026 by accountant. Check with them in person or on a number you already hold.');
    expect((await wageList(w.as('accountant'), r)).lines.find((l) => l.employeeId === id)).toMatchObject({ sortCode: '200000', moved: true });
  });
  it('take what a court says, and stop when it is paid', async () => {
    w = await world({ today: '2026-04-20', keep: true }); await setUp('2026-04-28', { allowance: false });
    const id = await add('Omar');
    await addOrder(w.as('accountant'), id, { kind: 'court', payee: 'Leeds Magistrates\' Court', reference: 'L1', received: '2026-04-10', amount: 40_000, protect: 100_000, owed: 70_000, fee: true });
    const april = await month('2026-04-20'); await pass(april);
    expect(await slip(april, id)).toMatchObject({ taken: 40_100, net: 245_364 - 40_100 });
    expect(await codes(w, (await run(april)).journal_id)).toMatchObject({ '2231': -40_000, '6000': 300_000 - 100 });
    const may = await month('2026-05-18'); await pass(may);
    expect((await slip(may, id)).taken).toBe(30_100);
    const june = await month('2026-06-18');
    expect((await slip(june, id)).taken).toBe(0);
    await sound();
  });
  it('can\'t be moved to pay on different weeks once they have been paid', async () => {
    const weekly = await saveSchedule(w.as('accountant'), { name: 'Weekly', frequency: 'week', anchor: '2026-04-06', payDay: 5, inArrears: false }), [p] = await people(w.as('accountant')), row = (await person(w.as('accountant'), p.id)).row;
    await expect(saveDetails(w.as('accountant'), p.id, { firstNames: row.first_names, lastName: row.last_name, born: row.born, gender: row.gender, address: row.address, postcode: row.postcode, startedOn: row.started_on, scheduleId: weekly })).rejects.toThrow('can\'t follow each other');
    expect((await totals(w.as('accountant'), (await w.db.q('select id from pay_runs where org_id = $1 order by number limit 1', [w.org.id]))[0].id)).people).toBe(1);
  });
});

describe('leaving', () => {
  let mae: string, other: string;
  beforeAll(async () => {
    w = await world({ today: '2026-04-20' }); await setUp('2026-04-28', { allowance: false });
    [mae, other] = [await add('Mae'), await add('Noor')];
    // The baby is due on 20 July, so she can have maternity pay if she was working here in the week of 4 April.
    await recordAbsence(w.as('accountant'), mae, { kind: 'maternity', from: '2026-05-04', to: null, about: '2026-07-20', average: 70_000 });
    await addOrder(w.as('accountant'), mae, { kind: 'council', payee: 'Leeds City Council', reference: 'CT-7', received: '2026-04-20', owed: 90_000 });
    await pass(await month('2026-04-20'));
    w.at('2026-05-18');
  });
  it('says what is still to be paid afterwards, and who has to be told', async () => {
    expect(await setLeaving(w.as('accountant'), other, '2026-05-29')).toBe('');
    expect(await setLeaving(w.as('accountant'), other, null)).toBe('');
    expect(await setLeaving(w.as('accountant'), mae, '2026-05-22')).toBe('Their statutory maternity pay goes on until 31 Jan 2027, unless they start work for somebody else. After their final pay it is taxed with code 0T on its own. If they haven\'t asked for a P45, you can leave their last day out until the last payment, so that their usual code is used.');
    expect(await tasks('order_left')).toEqual([{ title: 'Tell Leeds City Council that Mae Tester is leaving', detail: 'Their last day is 22 May 2026. Leeds City Council, reference CT-7, has to be told by 5 Jun 2026. Anything still paid to them after that has the order taken from it as usual.', entity_id: mae, due_on: '2026-06-05' }]);
  });
  it('stops regular additions and deductions with their final pay', async () => {
    const [left, stays] = [await add('Lou'), await add('Sam')];
    for (const id of [left, stays]) { await addItem(w.as('accountant'), id, { kind: 'other', name: 'Car allowance', amount: 5_000, from: '2026-05-01' }); await addItem(w.as('accountant'), id, { kind: 'deduct', name: 'Bike loan', amount: 2_000, from: '2026-05-01' }); }
    await setLeaving(w.as('accountant'), left, '2026-04-30');
    const may = await month('2026-05-18');
    // April's pay had gone through before either was added, so Lou still has that to come. The rest ended when they left.
    expect(await lines(may, left)).toEqual({ 'Back pay, April 2026': 300_000 }); expect(await lines(may, stays)).toMatchObject({ 'Car allowance': 5_000, 'Bike loan': -2_000 });
    await cancelPay(w.as('accountant'), may, 'Tried it'); await setLeaving(w.as('accountant'), stays, '2026-04-30');
  });
  it('goes on paying them when nobody else is left', async () => {
    const may = await month('2026-05-18');
    expect(await slip(may, mae)).toMatchObject({ final: true });
    await pass(may);
    await setLeaving(w.as('accountant'), other, '2026-05-31');
    const june = await month('2026-06-18');
    expect((await w.db.q('select employee_id, after_leaving, tax_code from payslips where run_id = $1', [june]))).toEqual([{ employee_id: mae, after_leaving: true, tax_code: '0T' }]);
    await cancelPay(w.as('accountant'), june, 'Tried it');
  });
  it('is told apart from a death', async () => {
    w = await world({ today: '2026-04-20' }); await setUp('2026-04-28', { allowance: false });
    [mae, other] = [await add('Mae'), await add('Noor')];
    await recordAbsence(w.as('accountant'), mae, { kind: 'maternity', from: '2026-05-04', to: null, about: '2026-07-20', average: 70_000 });
    await addOrder(w.as('accountant'), mae, { kind: 'court', payee: 'Leeds County Court', reference: null, received: '2026-04-20', amount: 5_000, protect: 100_000, owed: 90_000 });
    await expect(setLeaving(w.as('accountant'), mae, '2019-01-01', true)).rejects.toThrow('Enter the day they died, after they started here.');
    expect(await setLeaving(w.as('accountant'), mae, '2026-05-06', true)).toBe('');
    expect((await tasks('order_left'))[0]).toMatchObject({ title: 'Tell Leeds County Court that Mae Tester has died', detail: expect.stringContaining('They died on 6 May 2026. Leeds County Court has to be told by 16 May 2026.') });
    await pass(await month('2026-04-20'));
    const may = await month('2026-05-18');
    expect(await lines(may, mae)).toEqual({ 'Salary, 4 of 21 working days': 57_143, 'Maternity, 3 days': -42_857, 'Statutory maternity pay': 63_000 });
    expect(await slip(may, mae)).toMatchObject({ ni_letter: 'X', ni_employee: 0, ni_employer: 0, final: true });
    await pass(may);
    // Nothing is due after the week they died in, so with nobody else there is no pay to run.
    await setLeaving(w.as('accountant'), other, '2026-05-31');
    await expect(month('2026-06-18')).rejects.toThrow('Nobody on Monthly staff has any pay due.');
    await sound();
  });
  it('asks for the earnings the law had in the week that decides it, not when the leave starts', async () => {
    w = await world({ today: '2026-04-20' }); await setUp('2026-04-28', { allowance: false });
    const on = async (name: string, kind: 'maternity' | 'paternity' | 'adoption' | 'bereavement' | 'neonatal', from: Day, about: Day, average: number) => { const id = await add(name); await recordAbsence(w.as('accountant'), id, { kind, from, to: null, about, average, weeks: kind === 'maternity' || kind === 'adoption' ? null : 2 }); return (await person(w.as('accountant'), id)).absenceRows[0].why_not; };
    // A baby due on 13 July is decided by the week to 4 April, when the least was £125. It went up to £129 two days later.
    expect(await on('Ana', 'maternity', '2026-06-29', '2026-07-13', 12_700)).toBeNull();
    expect(await on('Bea', 'maternity', '2026-06-29', '2026-07-13', 12_499)).toBe('They earned £124.99 a week on average, and it has to be at least £125.00.');
    expect(await on('Cat', 'maternity', '2026-07-06', '2026-07-20', 12_700)).toBe('They earned £127.00 a week on average, and it has to be at least £129.00.');
    expect(await on('Dee', 'maternity', '2026-07-06', '2026-07-20', 12_900)).toBeNull();
    expect(await on('Eli', 'paternity', '2026-07-20', '2026-07-13', 12_500)).toBeNull();
    // Matched with a child in the week to 4 April, and in the week after. A death or neonatal care is decided by the week before.
    expect([await on('Fay', 'adoption', '2026-04-20', '2026-04-02', 12_600), (await on('Gil', 'adoption', '2026-04-20', '2026-04-06', 12_600))?.slice(-8)]).toEqual([null, '£129.00.']);
    expect([await on('Hal', 'bereavement', '2026-04-20', '2026-04-10', 12_600), (await on('Ida', 'bereavement', '2026-04-20', '2026-04-13', 12_600))?.slice(-8)]).toEqual([null, '£129.00.']);
  });
  it('decides family pay by when they left', async () => {
    w = await world({ today: '2026-06-18' }); await setUp('2026-06-28', { allowance: false });
    const kit = await add('Kit'), why = async (): Promise<(string | null)[]> => (await person(w.as('accountant'), kit)).absenceRows.map((a) => a.why_not), on = (kind: 'shared' | 'bereavement' | 'neonatal', from: Day, about: Day) => recordAbsence(w.as('accountant'), kit, { kind, from, to: '2026-08-02', about, weeks: kind === 'bereavement' ? null : 2, average: 60_000 });
    await setLeaving(w.as('accountant'), kit, '2026-07-10');
    // Leave that starts within a week of leaving can still be paid.
    const soon = await on('shared', '2026-07-17', '2026-07-01');
    expect(await why()).toEqual([null]);
    await dropAbsence(w.as('accountant'), soon);
    const late = await on('shared', '2026-07-20', '2026-07-01');
    expect(await why()).toEqual(['They left on 10 Jul 2026, more than a week before this leave starts.']);
    await dropAbsence(w.as('accountant'), late);
    // These two are decided by the day it happened.
    const after = await on('bereavement', '2026-07-20', '2026-07-12');
    expect(await why()).toEqual(['They had left by 12 Jul 2026, which decides this.']);
    await dropAbsence(w.as('accountant'), after);
    await on('neonatal', '2026-07-20', '2026-07-09');
    expect(await why()).toEqual([null]);
  });
  it('gives adoption pay up for sick pay, and never the other way round', async () => {
    w = await world({ today: '2026-06-18', keep: true }); await setUp('2026-06-28', { allowance: false });
    const ida = await add('Ida'), rows = async () => (await person(w.as('accountant'), ida)).absenceRows, leave = { kind: 'adoption', about: '2026-06-10', average: 60_000 } as const;
    const first = await recordAbsence(w.as('accountant'), ida, { ...leave, from: '2026-07-06', to: null }), ill = { kind: 'sick', from: '2026-08-05', to: '2026-08-11', average: 60_000 } as const;
    await expect(recordAbsence(w.as('accountant'), ida, ill)).rejects.toThrow('Sick pay takes the place of adoption pay in any week they are sick.');
    await recordAbsence(w.as('accountant'), ida, { ...leave, from: '2026-07-06', to: '2026-08-04' }, first);
    await recordAbsence(w.as('accountant'), ida, ill);
    await recordAbsence(w.as('accountant'), ida, { ...leave, from: '2026-08-12', to: null });
    // Four whole weeks before. The two weeks they were ill in are lost to it, and the rest goes on from Monday 17 August.
    expect((await rows()).map((a) => [a.kind, a.entitled, a.had])).toEqual([['adoption', true, 0], ['sick', true, 0], ['adoption', true, 28]]);
    for (const d of ['2026-06-20', '2026-07-20', '2026-08-20', '2026-09-20'] as Day[]) await pass(await month(d));
    // August has a line for each spell.
    const paid = Object.fromEntries((await w.db.q("select l.name, sum(l.amount)::int as n from payslip_lines l join payslips s on s.id = l.payslip_id where s.employee_id = $1 and l.kind in ('sap','ssp') group by l.name", [ida])).map((x) => [x.name, x.n]));
    // 17 August to 30 September is six weeks and three days: two more weeks at 90%, then four and three sevenths at £194.32.
    expect(paid).toEqual({ 'Statutory adoption pay': 6 * 54_000 + 4 * 19_432 + 8_328, 'Statutory sick pay': 12_325 });
    await sound();
  });
  it('gives no sick pay in the 39 weeks that maternity pay runs for', async () => {
    const una = await add('Una');
    await recordAbsence(w.as('accountant'), una, { kind: 'maternity', from: '2026-10-05', to: '2026-12-04', about: '2026-10-20', average: 60_000 });
    await expect(recordAbsence(w.as('accountant'), una, { kind: 'sick', from: '2026-11-02', to: null })).rejects.toThrow('They are on maternity leave from 5 Oct 2026, and have maternity pay rather than sick pay while it lasts.');
    await recordAbsence(w.as('accountant'), una, { kind: 'sick', from: '2027-01-11', to: '2027-01-15' });
    expect((await person(w.as('accountant'), una)).absenceRows[1]).toMatchObject({ entitled: false, why_not: 'There is no sick pay in the 39 weeks that maternity pay runs for, which end on 4 Jul 2027. Record this as maternity leave with the same date for the baby, and their maternity pay goes on.' });
  });
});

describe('what is different from last time', () => {
  it('is said once for each person, in words, and only when something changed', async () => {
    w = await world({ today: '2026-04-20', keep: true });
    await setUp('2026-04-28', { allowance: false });
    const anna = await add('Anna'), ben = await add('Ben', { pay: { basis: 'hourly', amount: 1_350, hours: null } }), cara = await add('Cara'), dev = await add('Dev'), finn = await add('Finn'), gina = await add('Gina'), hugo = await add('Hugo'); await add('Idris');
    const april = await month('2026-04-20'), why = async (id: string) => Object.fromEntries((await compared(w.as('accountant'), id)).map((x) => [x.name.split(' ')[0], x.why]));
    expect(await compared(w.as('accountant'), april)).toEqual([]);
    await typeHours(w.as('accountant'), april, [{ employeeId: ben, hours: 120 }]); await typeLine(w.as('accountant'), { runId: april, employeeId: anna, kind: 'bonus', name: 'Spring bonus', amount: 100_000 });
    await setLeaving(w.as('accountant'), finn, '2026-04-30'); await pass(april);

    w.at('2026-05-18'); await add('Ella', { details: { startedOn: '2026-05-04' }, tax: { from: 'checklist', statement: 'A' } });
    await recordAbsence(w.as('accountant'), cara, { kind: 'sick', from: '2026-05-04', to: '2026-05-08', average: 69_231 }); await recordAbsence(w.as('accountant'), dev, { kind: 'sick', from: '2026-05-04', to: '2026-05-08', average: 69_231, fullPay: true });
    await setPay(w.as('accountant'), gina, { from: '2026-05-01', basis: 'salary', amount: 37_200 * P, hours: 37.5 }); await saveTax(w.as('accountant'), hugo, { from: 'code', code: '1100L', week1: true });
    const may = await month('2026-05-18'), lost = 300_000 - (await slip(may, cara)).gross;
    // Dev is on full pay, so what they get hasn't changed, and Idris has nothing to say either.
    expect(await why(may)).toEqual({
      Anna: ['No spring bonus'], Ben: ['Their hours haven\'t been entered yet'], Cara: [`Sick leave took off £${(lost / 100).toFixed(2)}`], Ella: ['Started on 4 May 2026'], Finn: ['Left on 30 Apr 2026'], Gina: ['Salary £100.00 more'], Hugo: ['Tax code 1100L without earlier months, was 1257L'],
    });
    await typeHours(w.as('accountant'), may, [{ employeeId: ben, hours: 100 }]); expect((await why(may)).Ben).toEqual(['Hours worked £270.00 less']);
    await pass(may);

    const june = await month('2026-06-18'), now = await why(june);
    expect(now.Cara).toEqual([`Last time sick leave took off £${(lost / 100).toFixed(2)}`]); expect(now.Dev).toBeUndefined();
    await expect(compared(w.as('assistant'), june)).rejects.toThrow(); await sound();
  });
  it('remembers that somebody brought a P45, whatever HMRC says later', async () => {
    const p45 = async (id: string) => (await person(w.as('accountant'), id)).row.p45, kim = await add('Kim', { details: { startedOn: '2026-06-15' }, tax: { from: 'p45', code: '1257L', earlierPay: 500_000, earlierTax: 60_000 } });
    expect(await p45(kim)).toBe(true); await saveTax(w.as('accountant'), kim, { from: 'code', code: '1100L' }); expect(await p45(kim)).toBe(true);
    expect((await person(w.as('accountant'), kim)).row).toMatchObject({ statement: 'B', earlier_pay: 500_000, earlier_tax: 60_000 });
    await saveTax(w.as('accountant'), kim, { from: 'checklist', statement: 'B' }); expect(await p45(kim)).toBe(false);
  });
});
