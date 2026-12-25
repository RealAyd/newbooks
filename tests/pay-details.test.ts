import { beforeAll, describe, expect, it } from 'vitest';
import { World, world } from './world';
import { addStaff, openTasks, passPay, payMonth, soundBooks, startPayroll } from './payroll-world';
import { recordAbsence, people, person, saveDetails, saveEmployer, saveTax, setLeaving, type DetailsIn } from '@/server/domain/employees';
import { importPeople } from '@/server/domain/pay-import';
import { p45Facts, paperwork } from '@/server/domain/pay-papers';
import { theEmployer } from '@/server/domain/pay-records';
import { approvePay, cancelPay, payOnce, prepareExtra, prepareRun, submitPay } from '@/server/domain/payroll';
import { inTx } from '@/server/context';

// What HMRC's reports need to know about people, apart from their pay.
const slip = async (w: World, run: string, id: string) => (await w.db.q<any>('select * from payslips where run_id = $1 and employee_id = $2', [run, id]))[0];
const as = async (w: World, id: string): Promise<DetailsIn> => { const { row: e } = await person(w.as('accountant'), id); return { firstNames: e.first_names, lastName: e.last_name, nino: e.nino, born: e.born, gender: e.gender, address: e.address, postcode: e.postcode, scheduleId: e.schedule_id, startedOn: e.started_on, oldNumber: e.old_number, once: e.once, lastDay: e.once ? e.left_on : null }; };

describe('somebody taken on for one payment', () => {
  let w: World, monthly: string, regular: string, helper: string, run: string;
  beforeAll(async () => {
    w = await world({ today: '2026-09-20' });
    monthly = await startPayroll(w, '2026-09-28');
    regular = await addStaff(w, monthly, 'Regular');
    await payMonth(w, monthly, '2026-09-20');
    w.at('2026-10-14');
    helper = await addStaff(w, monthly, 'Helper', { details: { startedOn: '2026-10-05', once: true, lastDay: '2026-10-09' }, tax: { from: 'p45', code: '1257L', earlierPay: 900_000, earlierTax: 60_000 } });
  });
  it('has their last day and code 0T from the start, whatever their last job\'s P45 says', async () => {
    const { row, left, once } = await person(w.as('accountant'), helper);
    expect({ left, once, code: row.tax_code, week1: row.tax_week1, p45: row.p45, earlier: row.earlier_pay, statement: row.statement, paid: row.paid_from }).toEqual({ left: '2026-10-09', once: true, code: '0T', week1: true, p45: false, earlier: 0, statement: null, paid: '2026-10-05' });
  });
  it('stays on the list of people until they have been paid, and is left out of the usual pay days', async () => {
    expect((await people(w.as('accountant'))).map((p) => p.name)).toEqual(['Helper Tester', 'Regular Tester']);
    const next = await prepareRun(w.as('accountant'), monthly);
    expect((await w.db.q<{ id: string }>('select employee_id as id from payslips where run_id = $1', [next.id])).map((x) => x.id)).toEqual([regular]);
    await cancelPay(w.as('accountant'), next.id);
  });
  it('is paid once, taxed by itself, with National Insurance on the length of the job', async () => {
    run = (await payOnce(w.as('accountant'), { employeeId: helper, payDay: '2026-10-16', amount: 60_000, name: 'Stocktake' })).id;
    const s = await slip(w, run, helper);
    // £600 in one week: £600 at 20%, and 8% of what is over the weekly threshold of £242.
    expect({ code: s.tax_code, week1: s.tax_week1, gross: s.gross, tax: s.tax, ni: s.ni_employee, after: s.after_leaving, final: s.final }).toEqual({ code: '0T', week1: true, gross: 60_000, tax: 12_000, ni: 2_864, after: false, final: false });
    expect(s.flags.map((f: { text: string }) => f.text).join(' ')).toContain('Paid once, for work from 5 Oct 2026 to 9 Oct 2026.');
  });
  it('can\'t be paid twice', async () => {
    await expect(payOnce(w.as('accountant'), { employeeId: helper, payDay: '2026-10-16', amount: 100 })).rejects.toThrow(/was taken on for one payment, and PYR-0000\d has it/);
    await passPay(w, run);
    await expect(prepareExtra(w.as('accountant'), { scheduleId: monthly, payDay: '2026-10-20', employeeIds: [regular, helper] })).rejects.toThrow('If there is more work for them, add them again.');
  });
  it('has no P45, and moves to the people who have left', async () => {
    w.at('2026-10-20');
    await inTx(w.as('system'), (c) => paperwork(c));
    expect(await w.db.q("select 1 from pay_forms where employee_id = $1", [helper])).toHaveLength(0);
    expect(await p45Facts(w.as('accountant'), helper)).toEqual({ why: 'Helper Tester was paid once, for a single piece of work, so there is no P45. Their payslip is the record of it.' });
    expect(await openTasks(w, 'give_p45')).toHaveLength(0);
    expect((await people(w.as('accountant'))).map((p) => p.name)).toEqual(['Regular Tester']);
    expect((await people(w.as('accountant'), true)).map((p) => p.name)).toEqual(['Helper Tester']);
  });
  it('can\'t be changed into something else once they have been paid', async () => {
    const d = await as(w, helper), r = await as(w, regular);
    await expect(saveDetails(w.as('accountant'), helper, { ...d, once: false })).rejects.toThrow('HMRC is told that no more will follow');
    await expect(saveDetails(w.as('accountant'), helper, { ...d, lastDay: '2026-10-12' })).rejects.toThrow('up to 9 Oct 2026. That can\'t change now.');
    await expect(saveDetails(w.as('accountant'), regular, { ...r, once: true, lastDay: '2026-10-30' })).rejects.toThrow('so they can\'t be somebody who is paid only once');
    await expect(setLeaving(w.as('accountant'), helper, '2026-10-12')).rejects.toThrow('the last day of the work is part of their details');
    await soundBooks(w);
  });
  it('can be put right before they are paid', async () => {
    const id = await addStaff(w, monthly, 'Changed', { details: { startedOn: '2026-10-12', once: true, lastDay: '2026-10-13' } });
    await expect(saveDetails(w.as('accountant'), id, { ...(await as(w, id)), lastDay: '2026-10-11' })).rejects.toThrow('can\'t be before the first');
    expect(await saveDetails(w.as('accountant'), id, { ...(await as(w, id)), once: false })).toContain('Their tax code stays 0T until');
    expect((await person(w.as('accountant'), id)).row).toMatchObject({ once: false, left_on: null, tax_code: '0T', paid_from: '2026-10-12' });
    await saveTax(w.as('accountant'), id, { from: 'checklist', statement: 'A' });
    expect(await saveDetails(w.as('accountant'), id, { ...(await as(w, id)), once: true, lastDay: '2026-10-14' })).toContain('code 0T on this payment by itself');
    // Any tax code they bring is still not used.
    await saveTax(w.as('accountant'), id, { from: 'code', code: 'S1257L', on: '2026-10-12' });
    expect((await person(w.as('accountant'), id)).row).toMatchObject({ once: true, left_on: '2026-10-14', tax_code: 'S0T', tax_week1: true, statement: null });
  });
});

describe('what HMRC asks for once', () => {
  let w: World, monthly: string;
  beforeAll(async () => { w = await world({ today: '2026-09-20' }); monthly = await startPayroll(w, '2026-09-28'); });
  it('keeps the payroll number somebody had before', async () => {
    const id = await addStaff(w, monthly, 'Moved', { details: { oldNumber: ' 0042 ' } });
    expect((await person(w.as('accountant'), id)).row.old_number).toBe('0042');
    await saveDetails(w.as('accountant'), id, { ...(await as(w, id)), oldNumber: null });
    expect((await person(w.as('accountant'), id)).row.old_number).toBeNull();
  });
  it('reads it from a file of people', async () => {
    const csv = 'Payroll ID,Previous payroll ID,First name,Surname,Date of birth,Sex,Address,Postcode,Start date,Salary,Tax code,Taxable pay so far,Tax so far\nN1,OLD-7,Ann,Filed,05/05/1985,F,"1 High Street, Leeds",LS1 1AA,06/01/2020,30000,1257L,0,0\n';
    expect((await importPeople(w.as('accountant'), csv, true)).rows.flatMap((r) => r.problems)).toEqual([]);
    expect(await w.db.q('select old_number from employees where number = $1', ['N1'])).toEqual([{ old_number: 'OLD-7' }]);
    const same = await importPeople(w.as('accountant'), csv.replace('N1,OLD-7,Ann,Filed', 'N2,n2,Bob,Filed'), false);
    expect(same.rows.flatMap((r) => r.problems)).toEqual(['Their old payroll number is the same as the new one. Leave it empty.']);
  });
  it('keeps their starter statement beside a code that came from HMRC', async () => {
    const id = await addStaff(w, monthly, 'Coded', { details: { startedOn: '2026-09-07' }, tax: { from: 'code', code: '1100L', statement: 'B' } });
    expect((await person(w.as('accountant'), id)).row).toMatchObject({ tax_code: '1100L', statement: 'B', p45: false });
    await saveTax(w.as('accountant'), id, { from: 'code', code: 'BR' });
    expect((await person(w.as('accountant'), id)).row).toMatchObject({ tax_code: 'BR', statement: 'B' });
    await saveTax(w.as('accountant'), id, { from: 'code', code: 'BR', statement: 'C' });
    expect((await person(w.as('accountant'), id)).row).toMatchObject({ tax_code: 'BR', statement: 'C' });
  });
  it('keeps the other parent for shared parental leave, and checks what is entered', async () => {
    const id = await addStaff(w, monthly, 'Shares'), leave = { kind: 'shared', from: '2026-09-21', to: '2026-10-18', about: '2026-07-01', weeks: 10 } as const, me = w.as('accountant');
    await expect(recordAbsence(me, id, { ...leave, partner: { firstNames: 'Al3x', lastName: 'Tester' } })).rejects.toThrow('"Al3x" has something in it that HMRC won\'t accept');
    await expect(recordAbsence(me, id, { ...leave, partner: { firstNames: 'Alex', lastName: 'Tester', nino: 'QQ' } })).rejects.toThrow('The other parent\'s National Insurance number');
    const a = await recordAbsence(me, id, { ...leave, partner: { firstNames: ' Alex  Jo ', lastName: 'Tester', nino: 'pz 00 00 01 a' } });
    expect((await person(me, id)).absenceRows[0]).toMatchObject({ partner_first: 'Alex Jo', partner_last: 'Tester', partner_nino: 'PZ000001A', ni_postcode: null, miscarriage: null });
    // Something else has no other parent to keep.
    await recordAbsence(me, id, { kind: 'unpaid', from: '2026-09-21', to: '2026-10-18', partner: { firstNames: 'Alex', lastName: 'Tester' } }, a);
    expect((await person(me, id)).absenceRows[0]).toMatchObject({ kind: 'unpaid', partner_first: null, partner_last: null, partner_nino: null });
  });
  it('keeps where somebody in Northern Ireland works, for bereavement pay', async () => {
    const id = await addStaff(w, monthly, 'North'), leave = { kind: 'bereavement', from: '2026-09-21', to: '2026-10-04', about: '2026-09-18' } as const, me = w.as('accountant');
    await expect(recordAbsence(me, id, { ...leave, niPostcode: 'LS1 1AA' })).rejects.toThrow('LS1 1AA isn\'t a postcode in Northern Ireland');
    await expect(recordAbsence(me, id, { ...leave, miscarriage: true })).rejects.toThrow('only for people who work in Northern Ireland');
    const a = await recordAbsence(me, id, { ...leave, niPostcode: 'bt15gs', miscarriage: true });
    expect((await person(me, id)).absenceRows[0]).toMatchObject({ ni_postcode: 'BT1 5GS', miscarriage: true });
    await recordAbsence(me, id, leave, a);
    expect((await person(me, id)).absenceRows[0]).toMatchObject({ ni_postcode: null, miscarriage: null });
  });
  it('keeps a share of the levy allowance only while the levy is paid', async () => {
    const me = w.as('accountant'), e = { payeOffice: '123', payeReference: 'AB456', accountsReference: '123PA00012345', startsOn: '2026-09-28', small: false, allowance: true, quarterly: false, bankAccountId: w.bank, eachPerson: false };
    await expect(saveEmployer(me, { ...e, levy: true, levyShare: 1_500_001 })).rejects.toThrow('between nothing and the whole £15,000');
    await saveEmployer(me, { ...e, levy: true, levyShare: 600_000 });
    expect((await theEmployer(me)).levy_share).toBe(600_000);
    await saveEmployer(me, { ...e, levy: true, levyShare: 0 });
    expect((await theEmployer(me)).levy_share).toBe(0);
    await saveEmployer(me, { ...e, levy: false, levyShare: 600_000 });
    expect((await theEmployer(me)).levy_share).toBeNull();
  });
  it('takes a share of the allowance off the levy, rather than all of it', async () => {
    const v = await world({ today: '2026-04-20' }), s = await startPayroll(v, '2026-04-28', { levy: true, levyShare: 600_000 });
    // £250,000 a month: 0.5% is £1,250, less a twelfth of £6,000.
    await addStaff(v, s, 'Levied', { pay: { amount: 300_000_000 } });
    const { id } = await prepareRun(v.as('accountant'), s);
    await submitPay(v.as('accountant'), id);
    await approvePay(v.as('director'), id);
    expect(await v.db.q('select levy from pay_runs where id = $1', [id])).toEqual([{ levy: 75_000 }]);
    await soundBooks(v);
  });
});
