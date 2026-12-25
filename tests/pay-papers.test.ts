import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { World, world } from './world';
import { addStaff, openTasks, passPay, payMonth, startPayroll } from './payroll-world';
import { addItem, addOrder, choosePension, dropAbsence, recordAbsence, saveBefore, saveDetails, savePension, setLeaving, saveEmployer } from '@/server/domain/employees';
import { cancelPay, prepareExtra, prepareRun, typeLine } from '@/server/domain/payroll';
import { formPaper, formsOf, gaveForms, dropP45, makeP45, makeP60s, mine, onPaper, ownForm, ownSlip, p45Facts, p60List, p60Wait, p60sPaper, payslipPaper, payslipsPaper, pensionPaper, sendPension, ssp1For, gaveSsp1, toldPension, paperwork } from '@/server/domain/pay-papers';
import { payYears } from '@/server/domain/pay-year';
import { attachmentFor } from '@/server/domain/papers';
import { mayDo, mayRead } from '@/server/core';
import { deliver, discardDraft, sendDraft, sentByHand } from '@/server/domain/mail';
import { sweep } from '@/server/domain/automation';
import { pdfText } from '@/server/domain/documents';
import { pensionLetter } from '@/server/payroll/letters';
import { P45, p45 } from '@/server/payroll/p45';
import { p60 } from '@/server/payroll/papers';
import { YEARS } from '@/server/payroll/years';
import { pdf, width } from '@/lib/pdf';
import { plain } from '@/lib/words';

const NEST = { name: 'Nest', reference: 'EMP001', contact: 'Sign in at nestpensions.org.uk, or phone 0300 020 0090.', relief: 'relief', on: 'band', employer: 3, employee: 5, occupational: false, wait: 0, reenrolOn: null } as const;
/** The words in a PDF, with every run of spaces and line breaks made one space. */
const read = async (f: Promise<{ data: Buffer }> | { data: Buffer }): Promise<string> => (await pdfText(new Uint8Array((await f).data))).replace(/\s+/g, ' ');
const person = async (w: World, id: string) => (await w.db.q('select * from employees where id = $1', [id]))[0];
const slipOf = async (w: World, run: string, id: string): Promise<string> => (await w.db.q<{ id: string }>('select id from payslips where run_id = $1 and employee_id = $2', [run, id]))[0].id;
/** Where the organisation is, for everybody signed in to it. */
const at = (w: World, address: string) => { for (const who of ['accountant', 'manager', 'system', 'staff', 'holder']) w.as(who).org.address = address; };
const sent = (w: World, kind: string) => w.db.q("select to_addr, subject, body, status, entity_id from messages where org_id = $1 and kind = $2 order by created_at, to_addr", [w.org.id, kind]);

describe('payslips', () => {
  let w: World, monthly: string, anna: string, leo: string, may: string;
  beforeAll(async () => {
    w = await world({ today: '2026-04-20' });
    at(w, 'Unit 4, Canal Works\nLeeds LS1 4AB');
    monthly = await startPayroll(w, '2026-04-28');
    await savePension(w.as('accountant'), NEST);
    anna = await addStaff(w, monthly, 'Anna', { details: { nino: 'AB123456C', userId: w.as('staff').userId! }, tax: { plan: '2', postgrad: false } });
    leo = await addStaff(w, monthly, 'Łukasz', { pay: { amount: 2_400_000 } });
    await addOrder(w.as('accountant'), anna, { kind: 'child', payee: 'Child Maintenance Service', reference: 'CM-1', received: '2026-04-01', amount: 20_000, fee: true });
    await addItem(w.as('accountant'), anna, { kind: 'benefit', name: 'Private medical cover', amount: 5_000, from: '2026-04-01' });
    await payMonth(w, monthly, '2026-04-24');
    may = await payMonth(w, monthly, '2026-05-22');
  });
  afterAll(() => w.db.close());

  it('adds up, and shows everything the law asks for', async () => {
    const id = await slipOf(w, may, anna), t = await read(payslipPaper(w.as('accountant'), id)), [s] = await w.db.q('select * from payslips where id = $1', [id]);
    for (const x of ['Payslip', 'Test Ltd', 'Unit 4, Canal Works', 'Anna Tester', '1 High Street', 'LS1 1AA', 'Pay day 28 May 2026', 'For May 2026', 'Payroll number EMP-00001', 'National Insurance number AB 12 34 56 C', 'Tax code 1257L', 'National Insurance letter A', 'Tax month 2',
      'Salary 3,000.00', 'Income Tax', 'National Insurance', 'Student loan, plan 2', 'Pension, Nest', 'Child Maintenance Service 200.00', 'Reference CM-1', 'Our charge for taking it 1.00', 'into the account ending 2222',
      '£50.00 of benefits was taxed with this pay, but isn\'t part of what you are paid: Private medical cover £50.00.', '£400.00 has been taken for Child Maintenance Service (CM-1) so far.', 'Since 6 April 2026, in this job']) expect(t).toContain(x);
    const cash = (n: number) => (n / 100).toLocaleString('en-GB', { minimumFractionDigits: 2 });
    expect(t).toContain(`Net pay paid into the account ending 2222 £${cash(s.net)}`);
    expect(t).toContain(`Total deductions ${cash(s.gross - s.net)}`);
    for (const x of [s.tax, s.ni_employee, s.student, s.pension_employee, s.ni_employer, s.pension_employer]) expect(t).toContain(cash(x));
  });
  it('are emailed where only people who may see pay can read or stop them', async () => {
    const all = async (who: string) => (await w.db.q(`select m.kind from messages m where m.org_id = $1 and ${mayRead(w.as(who))} order by m.created_at, m.id`, [w.org.id])).map((m) => m.kind), [m] = await w.db.q("select id from messages where org_id = $1 and kind = 'payslip' order by created_at limit 1", [w.org.id]);
    expect(await all('accountant')).toContain('payslip');
    expect(await all('assistant')).toEqual([]);
    await expect(discardDraft(w.as('assistant'), m.id)).rejects.toThrow('not found');
    await expect(sendDraft(w.as('assistant'), m.id, 'Hello')).rejects.toThrow('not found');
    expect(await sentByHand(w.as('assistant'), [m.id])).toBe(0);
  });
  it('counts the year up to that payslip, and no further', async () => {
    const run = (await w.db.q('select id, pay_day, number from pay_runs where org_id = $1 order by pay_day', [w.org.id])) as { id: string; pay_day: string; number: string }[];
    const first = (await payYears(w.as('accountant'), 2027, [anna], run[0])).get(anna)!, both = (await payYears(w.as('accountant'), 2027, [anna], run[1])).get(anna)!, all = (await payYears(w.as('accountant'), 2027, [anna])).get(anna)!;
    expect(first.taxable).toBe(305_000); expect(both.taxable).toBe(610_000); expect(all).toEqual(both);
    const [d] = await w.db.q('select sum(tax)::bigint as tax, sum(ni_employee)::bigint as ni, sum(student)::bigint as student, sum(pension_employee)::bigint as pension, sum(ni_employer)::bigint as er from payslips where employee_id = $1', [anna]);
    expect([both.tax, both.ni[0].employee, both.student, both.pensionOther, both.ni[0].employer]).toEqual([d.tax, d.ni, d.student, d.pension, d.er]);
    expect(both).toMatchObject({ pensionNet: 0, benefits: 10_000, postgrad: 0, statutory: { smp: 0 } });
  });
  it('tells people who sign in, prints the rest, and never puts figures in a message', async () => {
    const told = await sent(w, 'payslip');
    expect(told.map((m) => [m.to_addr, m.subject, m.entity_id])).toEqual([[expect.stringMatching(/^staff\./), 'Your payslip for April 2026', expect.any(String)], [expect.stringMatching(/^staff\./), 'Your payslip for May 2026', await slipOf(w, may, anna)]]);
    for (const m of told) expect(m.body).not.toMatch(/£|\d,\d{3}/);
    expect(await onPaper(w.as('accountant'), may)).toEqual([await slipOf(w, may, leo)]);
    const all = await read(payslipsPaper(w.as('accountant'), may)), some = await read(payslipsPaper(w.as('accountant'), may, true));
    expect(all).toContain('Anna Tester'); expect(all).toContain('Lukasz Tester'); expect(some).not.toContain('Anna Tester'); expect(some).toContain('Lukasz Tester');
    expect((await openTasks(w, 'pay_people'))[0].detail).toContain('One person gets their payslip on paper');
    await expect(payslipsPaper(w.as('staff'), may)).rejects.toThrow('doesn\'t allow this');
  });
  it('emails payslips as files only once that is chosen', async () => {
    await saveDetails(w.as('accountant'), leo, { firstNames: 'Łukasz', lastName: 'Tester', nino: null, born: '1985-05-05', gender: 'F', address: '1 High Street\nLeeds', postcode: 'LS1 1AA', email: 'lukasz@example.com', scheduleId: monthly, startedOn: '2020-01-06' });
    expect(await onPaper(w.as('accountant'), may)).toHaveLength(1);
    await saveEmployer(w.as('accountant'), { payeOffice: '123', payeReference: 'AB456', accountsReference: '123PA00012345', startsOn: '2026-04-28', small: false, allowance: true, levy: false, quarterly: false, bankAccountId: w.bank, eachPerson: false, emailSlips: true });
    const june = await payMonth(w, monthly, '2026-06-22'), [m] = await sent(w, 'payslip_file');
    expect(m).toMatchObject({ to_addr: 'lukasz@example.com', subject: 'Your payslip for June 2026', entity_id: await slipOf(w, june, leo) });
    expect(m.body).toContain('is attached');
    const f = await attachmentFor(w.as('accountant'), { kind: 'payslip_file', entity_id: m.entity_id });
    expect(f!.name).toBe('Payslip 2026-06-28 Łukasz Tester.pdf');
    expect(await read(f!)).toContain('Lukasz Tester');
    expect(await onPaper(w.as('accountant'), june)).toEqual([]);
    await expect(payslipsPaper(w.as('accountant'), june, true)).rejects.toThrow('nothing to print');
  });
  it('shows somebody their own, once it has been approved, and nobody else\'s', async () => {
    const me = (await mine(w.as('staff')))!;
    expect(me).toMatchObject({ name: 'Anna Tester', number: 'EMP-00001' });
    expect(me.slips.map((s) => s.what)).toEqual(['June 2026', 'May 2026', 'April 2026']);
    expect(await mine(w.as('holder'))).toBeNull();
    expect([await ownSlip(w.as('staff'), me.slips[0].id), await ownSlip(w.as('staff'), await slipOf(w, may, leo)), await ownSlip(w.as('holder'), me.slips[0].id)]).toEqual([true, false, false]);
    w.at('2026-07-20');
    const { id } = await prepareRun(w.as('accountant'), monthly), draft = await slipOf(w, id, anna);
    expect(await ownSlip(w.as('staff'), draft)).toBe(false);
    expect((await mine(w.as('staff')))!.slips).toHaveLength(3);
    expect(await read(payslipPaper(w.as('accountant'), draft))).toContain('Draft payslip');
  });
  it('stays as it was when somebody moves', async () => {
    await saveDetails(w.as('accountant'), anna, { firstNames: 'Anna', lastName: 'Newname', nino: 'AB123456C', born: '1985-05-05', gender: 'F', address: '9 Other Road', postcode: 'YO1 7AA', scheduleId: monthly, startedOn: '2020-01-06', userId: w.as('staff').userId! });
    const old = await read(payslipPaper(w.as('accountant'), await slipOf(w, may, anna)));
    expect(old).toContain('Anna Tester'); expect(old).toContain('1 High Street'); expect(old).not.toContain('Newname');
  });
  it('says when it replaces one that was cancelled', async () => {
    const [{ id }] = await w.db.q<{ id: string }>("select id from pay_runs where org_id = $1 and status = 'draft'", [w.org.id]);
    await passPay(w, id);
    expect(await deliver(w.as('system'), undefined, { sendMail: async () => undefined })).toBeGreaterThan(0);
    await cancelPay(w.as('manager'), id, 'Overtime was missed');
    const next = await payMonth(w, monthly, '2026-07-21');
    expect(next).not.toBe(id);
    const last = (await sent(w, 'payslip')).filter((m) => m.subject === 'Your payslip for July 2026');
    expect(last.map((m) => [m.status, /It replaces the one you were sent on 20 Jul 2026/.test(m.body)])).toEqual([['sent', false], ['queued', true]]);
  });
});

describe('a P45', () => {
  let w: World, monthly: string;
  beforeAll(async () => { w = await world({ today: '2026-06-15' }); at(w, 'Unit 4, Canal Works\nLeeds, LS1 4AB'); monthly = await startPayroll(w, '2026-06-28'); });
  afterAll(() => w.db.close());
  const before = (over = {}) => ({ year: 2027, taxable: 600_000, tax: 78_060, student: 0, postgrad: 0, pensionNet: 0, pensionOther: 0, ni: [{ letter: 'A' as const, earned: 600_000, atLel: 111_800, toPt: 97_800, toUel: 390_400, employee: 31_232, employer: 77_490 }], ...over });

  it('waits for the final pay, and then gives their totals up to the day they left', async () => {
    const id = await addStaff(w, monthly, 'Cora', { details: { title: 'Ms', gender: 'F', nino: 'AB123456C' }, paidFrom: '2026-06-01', tax: { plan: '1' } });
    await saveBefore(w.as('accountant'), id, before());
    expect(await p45Facts(w.as('accountant'), id)).toEqual({ why: 'Cora Tester hasn\'t left. Enter their last day first.' });
    await setLeaving(w.as('accountant'), id, '2026-06-30');
    expect(await p45Facts(w.as('accountant'), id)).toMatchObject({ why: expect.stringContaining('final pay hasn\'t been approved yet') });
    await expect(makeP45(w.as('accountant'), id)).rejects.toThrow('final pay hasn\'t been approved');
    const run = await payMonth(w, monthly, '2026-06-22'), [s] = await w.db.q('select taxable, tax from payslips where run_id = $1 and employee_id = $2', [run, id]), f = await p45Facts(w.as('accountant'), id);
    expect(f).toMatchObject({ year: 2027, facts: { office: '123', reference: 'AB456', nino: 'AB123456C', title: 'Ms', surname: 'Tester', forenames: 'Cora', left: '2026-06-30', loan: true, code: '1257L', week1: false,
      toDate: { frequency: 'month', number: 3, pay: 600_000 + s.taxable, tax: 78_060 + s.tax }, here: null, department: 'IT', gender: 'F', employer: ['Test Ltd', 'Unit 4, Canal Works', 'Leeds'], employerPostcode: 'LS1 4AB', address: ['1 High Street', 'Leeds'], postcode: 'LS1 1AA' } });
    // It isn't made before the day they are paid, and then it makes itself.
    expect(await formsOf(w.as('accountant'), id)).toEqual([]);
    w.at('2026-06-26'); await sweep(w.as('system'));
    expect(await formsOf(w.as('accountant'), id)).toEqual([]);
    w.at('2026-07-01'); await sweep(w.as('system'));
    const [form] = await formsOf(w.as('accountant'), id);
    expect(form).toMatchObject({ kind: 'p45', given_on: null, made_on: '2026-07-01' });
    expect(await openTasks(w, 'give_p45')).toMatchObject([{ title: 'Give Cora Tester their P45', entity_id: id }]);
    const t = await read(formPaper(w.as('accountant'), form.id));
    for (const x of ['P45 Part 1A', 'P45 Part 2', 'P45 Part 3', 'Copy for employee', 'For completion by new employer', 'TESTER', 'CORA']) expect(t.toUpperCase()).toContain(x.toUpperCase());
    await expect(makeP45(w.as('accountant'), id)).rejects.toThrow('doesn\'t allow a second one');
    await gaveForms(w.as('accountant'), { ids: [form.id], on: '2026-07-01' });
    expect(await openTasks(w, 'give_p45')).toEqual([]);
    await expect(dropP45(w.as('accountant'), form.id)).rejects.toThrow('already have this P45');
    await expect(w.db.q("update pay_forms set figures = '{}' where id = $1", [form.id])).rejects.toThrow('cannot be changed');
    await expect(w.db.q('delete from pay_forms where id = $1', [form.id])).rejects.toThrow('cannot be changed');
  });
  it('shows this job apart when there was an earlier one, or each payment was taxed by itself', async () => {
    const a = await addStaff(w, monthly, 'Dev', { details: { startedOn: '2026-07-01' }, tax: { from: 'p45', code: '1257L', on: '2026-06-20', earlierPay: 750_000, earlierTax: 81_500 } });
    const b = await addStaff(w, monthly, 'Eve', { details: { startedOn: '2026-07-01' }, tax: { from: 'checklist', statement: 'B', code: undefined } });
    for (const id of [a, b]) await setLeaving(w.as('accountant'), id, '2026-07-31');
    const run = await payMonth(w, monthly, '2026-07-22'), get = async (id: string) => (await w.db.q('select taxable, tax from payslips where run_id = $1 and employee_id = $2', [run, id]))[0], x = await get(a), y = await get(b);
    expect((await p45Facts(w.as('accountant'), a) as { facts: P45 }).facts).toMatchObject({ week1: false, toDate: { number: 4, pay: 750_000 + x.taxable, tax: 81_500 + x.tax }, here: { pay: x.taxable, tax: x.tax } });
    expect((await p45Facts(w.as('accountant'), b) as { facts: P45 }).facts).toMatchObject({ code: '1257L', week1: true, toDate: null, here: { pay: y.taxable, tax: y.tax } });
  });
  it('leaves out what is paid after they left', async () => {
    const [{ id }] = await w.db.q<{ id: string }>("select id from employees where org_id = $1 and first_names = 'Dev'", [w.org.id]), was = await p45Facts(w.as('accountant'), id);
    w.at('2026-08-10');
    const x = await prepareExtra(w.as('accountant'), { scheduleId: monthly, payDay: '2026-08-14', employeeIds: [id] });
    await typeLine(w.as('accountant'), { runId: x.id, employeeId: id, kind: 'holiday', name: 'Holiday they hadn\'t taken', amount: 40_000 });
    await passPay(w, x.id);
    const now = await p45Facts(w.as('accountant'), id);
    expect({ ...(now as any).facts, date: null }).toEqual({ ...(was as any).facts, date: null });
    const t = await read(payslipPaper(w.as('accountant'), await slipOf(w, x.id, id)));
    expect(t).toContain('You left on 31 Jul 2026, and this was paid to you after that. It comes to £400.00 before deductions, with £80.00 of Income Tax taken. It isn\'t on your P45');
    expect(t).toContain('Tax code 0T M1');
  });
  it('is taken back only while they don\'t have it, and isn\'t given when somebody dies', async () => {
    await paperwork(w.as('system'));
    const [{ id }] = await w.db.q<{ id: string }>("select id from employees where org_id = $1 and first_names = 'Eve'", [w.org.id]), [form] = await formsOf(w.as('accountant'), id);
    await dropP45(w.as('accountant'), form.id);
    expect(await formsOf(w.as('accountant'), id)).toEqual([]);
    const again = await makeP45(w.as('accountant'), id);
    expect(again.how).toBe('paper');
    const f = await addStaff(w, monthly, 'Finn');
    await setLeaving(w.as('accountant'), f, '2026-08-12', true);
    expect(await p45Facts(w.as('accountant'), f)).toMatchObject({ why: expect.stringContaining('when somebody dies') });
  });
  it('goes by itself to somebody who signs in', async () => {
    const id = await addStaff(w, monthly, 'Gita', { details: { userId: w.as('holder').userId! } });
    await setLeaving(w.as('accountant'), id, '2026-08-31');
    await payMonth(w, monthly, '2026-08-24');
    w.at('2026-09-01'); await sweep(w.as('system'));
    const [form] = await formsOf(w.as('accountant'), id), [m] = await sent(w, 'pay_form');
    expect(form).toMatchObject({ given_on: '2026-09-01', given_how: 'online' });
    expect(m).toMatchObject({ subject: 'Your P45', entity_id: form.id });
    expect([await ownForm(w.as('holder'), form.id), await ownForm(w.as('staff'), form.id)]).toEqual([true, false]);
    expect((await mine(w.as('holder')))!.forms.map((x) => x.kind)).toEqual(['p45']);
  });
  it('keeps everything inside HMRC\'s boxes, however long it is', () => {
    const long: P45 = { office: '999', reference: 'ZZ99999999', nino: 'AB123456C', title: 'PROFESSOR DAME', surname: 'FEATHERSTONEHAUGH-CHOLMONDELEY-MARJORIBANKS', forenames: 'ALEXANDRINA WILHELMINA CONSTANTINA', left: '2026-12-31', loan: true, code: 'SK1257', week1: true, toDate: null, here: { pay: 123_456_789, tax: 54_321_098 }, number: 'EMP-000001/LONG-REFERENCE-01',
      department: 'Finance, Procurement and Commercial Operations for the North of England and Scotland', gender: 'M', born: '1960-01-31', address: ['Flat 12B, The Old Corn Exchange and Granary Building', 'Upper Lower Middle High Street West', 'Little Snoring-on-the-Water', 'North Lincolnshire', 'England'], postcode: 'DN99 9ZZ', employer: ['The Very Long Named International Charitable Foundation for Education Limited', 'Suite 400, Fourth Floor', 'Commerce House', 'Industrial Estate Road', 'Trading Estate', 'Birmingham'], employerPostcode: 'B99 9ZZ', date: '2027-01-04' };
    for (const page of p45(long, null)) for (const m of page) if (m.text && !m.track) {
      const w = width(m.text, m.size ?? 9, m.bold), left = m.right ? m.x - w : m.mid ? m.x - w / 2 : m.x;
      expect(left).toBeGreaterThan(20); expect(left + w).toBeLessThan(575);
    }
    expect(p45(long, null).map((p) => p.length > 60)).toEqual([true, true, true]);
  });
});

describe('P60s', () => {
  let w: World, monthly: string, anna: string, bo: string, march: string;
  beforeAll(async () => {
    w = await world({ today: '2027-02-15' }); monthly = await startPayroll(w, '2027-02-28');
    anna = await addStaff(w, monthly, 'Anna', { details: { nino: 'AB123456C' }, paidFrom: '2027-02-01' });
    await saveBefore(w.as('accountant'), anna, { year: 2027, taxable: 3_000_000, tax: 390_200, student: 0, postgrad: 0, pensionNet: 150_000, pensionOther: 0, ni: [{ letter: 'A', earned: 3_000_000, atLel: 559_000, toPt: 489_000, toUel: 1_952_000, employee: 156_160, employer: 387_450 }], statutory: { smp: 120_000 } });
    bo = await addStaff(w, monthly, 'Bo', { details: { startedOn: '2027-02-01', userId: w.as('staff').userId! }, tax: { from: 'p45', code: '1257L', on: '2027-01-31', earlierPay: 2_000_000, earlierTax: 190_000 } });
    const gone = await addStaff(w, monthly, 'Cy', { details: { startedOn: '2027-02-01' } }); await setLeaving(w.as('accountant'), gone, '2027-02-28');
    await payMonth(w, monthly, '2027-02-22');
  });
  afterAll(() => w.db.close());

  it('wait until the year has ended and everybody has been paid', async () => {
    const c = () => w.as('accountant');
    expect(await p60Wait(c(), 2027)).toBe('The tax year ends on 5 Apr 2027.');
    w.at('2027-04-06');
    expect(await p60Wait(c(), 2027)).toBe('Pay for March 2027 hasn\'t been worked out yet.');
    await expect(makeP60s(c(), 2027)).rejects.toThrow('can\'t be made yet');
    const { id } = await prepareRun(c(), monthly);
    expect(await p60Wait(c(), 2027)).toMatch(/^PYR-\d+ hasn't been approved yet\.$/);
    await passPay(w, id); march = id;
    expect(await p60Wait(c(), 2027)).toBeNull();
  });
  it('say what was paid in the year, before and here, for everybody still working on 5 April', async () => {
    const list = await p60List(w.as('accountant'), 2027), y = await payYears(w.as('accountant'), 2027);
    expect(list.map((x) => [x.name, x.how, x.form])).toEqual([['Anna Tester', 'paper', null], ['Bo Tester', 'online', null]]);
    const a = list[0].facts, b = list[1].facts;
    expect(a.here).toEqual({ pay: 3_600_000, tax: y.get(anna)!.tax });
    expect(a).toMatchObject({ before: null, code: '1257L', week1: null, statutory: { smp: 120_000, spp: 0, shpp: 0, sap: 0, spbp: 0, sncp: 0 }, office: '123', reference: 'AB456', notes: ['Pay in this employment is after £1,500.00 of pension contributions that were taken before tax.'] });
    expect(a.ni).toEqual([{ letter: 'A', atLel: 670_800, toPt: 586_800, toUel: 2_342_400, employee: 187_392 }]);
    expect(b).toMatchObject({ before: { pay: 2_000_000, tax: 190_000 }, here: { pay: 600_000 } });
  });
  it('make themselves on 20 April, go to whoever signs in, and leave the rest to print', async () => {
    w.at('2027-04-19'); await sweep(w.as('system'));
    expect(await formsOf(w.as('accountant'), anna)).toEqual([]);
    w.at('2027-04-20'); await sweep(w.as('system'));
    const [a] = await formsOf(w.as('accountant'), anna), [b] = (await formsOf(w.as('accountant'), bo)).filter((f) => f.kind === 'p60');
    expect(a).toMatchObject({ kind: 'p60', year: 2027, given_on: null }); expect(b).toMatchObject({ given_on: '2027-04-20', given_how: 'online' });
    expect(await openTasks(w, 'give_p60')).toMatchObject([{ title: 'Give out a P60 for 2026 to 2027', due_on: '2027-05-31' }]);
    const t = p60(a.figures).map((m) => m.text).filter(Boolean).join(' '), printed = await read(p60sPaper(w.as('accountant'), 2027, true));
    for (const x of ['P60 End of Year Certificate', 'Tax year to 5 April 2027', 'This is a printed copy of an eP60', 'Please keep this certificate in a safe place as you will need it if you have to fill in a tax return.', 'By law you are required to tell HM Revenue and Customs about any income that is not fully taxed, even if you are not sent a tax return.',
      'Surname Tester', 'Forenames or initials Anna', 'National Insurance number', 'AB 12 34 56 C', 'In previous employments', 'if refund mark \'R\'', 'Total for year', 'Final tax code 1257L', 'NIC table letter', 'Earnings at the Lower Earnings Limit (LEL) (where earnings are equal to or exceed the LEL)', 'Statutory Neonatal Care Pay',
      'Student Loan deductions', 'Postgraduate Loan deductions', 'Employer PAYE reference 123/AB456', 'Certificate by Employer/Paying Office', 'P60(2026 to 2027)(Substitute)(NewBooks)', 'Do not destroy', '36,000.00', '1,873.92', '1,200.00']) expect(t).toContain(x);
    expect(t).not.toContain('Replacement'); expect(printed).toContain('Anna'); expect(printed).not.toMatch(/\bBo\b/);
    await gaveForms(w.as('accountant'), { ids: [a.id], on: '2027-04-20' });
    expect(await openTasks(w, 'give_p60')).toEqual([]);
    await expect(p60sPaper(w.as('accountant'), 2027, true)).rejects.toThrow('Everybody has had their P60');
    // Nothing has changed, so nothing is made again.
    await sweep(w.as('system'));
    expect((await w.db.q("select count(*) as n from pay_forms where kind = 'p60'"))[0].n).toBe(2);
  });
  it('are replaced, and say so, when the figures change', async () => {
    await cancelPay(w.as('manager'), march, 'A bonus was missed');
    const { id } = await prepareRun(w.as('accountant'), monthly);
    await typeLine(w.as('accountant'), { runId: id, employeeId: anna, kind: 'bonus', name: 'Bonus', amount: 100_000 });
    await passPay(w, id);
    // Approving the pay is what changes them, so that is when the new one is made.
    expect((await p60List(w.as('accountant'), 2027)).map((x) => x.changed)).toEqual([false, false]);
    const forms = (await formsOf(w.as('accountant'), anna)).filter((f) => f.kind === 'p60');
    expect(forms.map((f) => [f.figures.here.pay, f.figures.replacement, f.replaces])).toEqual([[3_700_000, true, forms[1].id], [3_600_000, false, null]]);
    expect(await read(formPaper(w.as('accountant'), forms[0].id))).toContain('Replacement');
    expect(await read(formPaper(w.as('accountant'), forms[1].id))).not.toContain('Replacement');
    expect((await w.db.q("select count(*) as n from pay_forms where kind = 'p60'"))[0].n).toBe(3);
    // Changed again before Anna has the new one: that one never counted, but the next still replaces the P60 they do have.
    await cancelPay(w.as('manager'), id, 'The bonus was too low');
    const more = await prepareRun(w.as('accountant'), monthly);
    await typeLine(w.as('accountant'), { runId: more.id, employeeId: anna, kind: 'bonus', name: 'Bonus', amount: 200_000 });
    await passPay(w, more.id);
    const now = (await formsOf(w.as('accountant'), anna)).filter((f) => f.kind === 'p60');
    expect(now.map((f) => [f.figures.here.pay, f.figures.replacement, f.replaces, f.void])).toEqual([[3_800_000, true, forms[1].id, false], [3_600_000, false, null, false]]);
  });
  it('fit on one sheet with every box full', () => {
    const page = p60({ year: 2027, surname: 'Featherstonehaugh-Cholmondeley', forenames: 'Alexandrina Wilhelmina', nino: 'AB123456C', number: 'EMP-00001', before: { pay: 123_456_789, tax: -12_345 }, here: { pay: 98_765_432, tax: 32_109_876 }, code: 'SK1257', week1: 'M1', ni: ['A', 'B', 'C', 'J', 'F'].map((letter) => ({ letter, atLel: 670_800, toPt: 586_200, toUel: 3_770_000, employee: 301_600 })), statutory: { smp: 1, spp: 2, shpp: 3, sap: 4, spbp: 5, sncp: 6 }, student: 123_400, postgrad: 56_700,
      employer: ['A Very Long Employer Name Limited', 'Suite 4', 'Street', 'Town', 'County', 'AA1 1AA'], office: '123', reference: 'AB456', replacement: true, notes: ['Pay in this employment is after £1,500.00 of pension contributions that were taken before tax.', 'It includes £600.00 of benefits that were taxed through your pay, so you won\'t be taxed on them again: Private medical cover £600.00.'] });
    for (const m of page) { const at = m.y + (m.h ?? m.box?.[1] ?? 0); expect(at).toBeLessThan(836); if (m.text) { const l = width(m.text, m.size ?? 8.5, m.bold); expect((m.right ? m.x : m.mid ? m.x + l / 2 : m.x + l)).toBeLessThan(562); } }
    expect(pdf([page], 'P60').length).toBeGreaterThan(2000);
  });
});

describe('letters about the pension', () => {
  const base: Omit<Parameters<typeof pensionLetter>[0], 'scheme' | 'why'> = { from: { name: 'Test Ltd', lines: [] }, to: { name: 'Anna Tester', lines: [] }, date: '2026-10-14', pension: YEARS[2027].pension, frequency: 'month' };
  const scheme = (relief: 'relief' | 'net' | 'sacrifice') => ({ name: 'Nest', contact: 'Phone 0300 020 0090.', relief, on: 'band', employer: 300, employee: 500 }) as const, text = (l: ReturnType<typeof pensionLetter>) => [l.subject, ...l.body].join('\n');
  const SIGNED = /has to be signed by you\. If you send it electronically, include the words "I confirm I personally submitted this notice to join a workplace pension scheme\."/;

  it('say everything Schedule 2 lists for somebody who is enrolled', () => {
    for (const kind of ['enrolled', 'again', 'asked'] as const) for (const relief of ['relief', 'net', 'sacrifice'] as const) {
      const t = text(pensionLetter({ ...base, scheme: scheme(relief), why: { kind, since: '2026-10-01' } }));
      for (const must of [/enrolled you in Nest/, /from 1 Oct 2026/, /5% of your earnings between £520 and £4,189 a month/, /pay (in another )?3%/, /(taken from|comes off) your pay each time you are paid/, /tax relief/, /You have the right to opt out/, /one month.*starts on the day you became a member or the day you are given this letter, whichever is later/, /get an opt-out notice from Nest/, /Phone 0300 020 0090/,
        /treated as if you had never joined on this occasion/, /we give you back whatever you paid in/, /ask us in writing to put you back in, and we have to do that once in any 12 months/, /After that month you can still stop paying in, under the rules of the scheme/, /normally enrolled again automatically/, SIGNED]) expect(t).toMatch(must);
      expect(/over £?|because you are aged 22 or over/.test(t) || kind === 'asked').toBe(true);
    }
    expect(text(pensionLetter({ ...base, scheme: scheme('relief'), why: { kind: 'enrolled', since: '2026-10-01' } }))).toContain('We take 4% from your pay, and the government adds the other 1%.');
  });
  it('say everything it lists for somebody who isn\'t, and for putting it off', () => {
    for (const s of [scheme('relief'), null]) {
      const open = text(pensionLetter({ ...base, scheme: s, why: { kind: 'open' } })), wait = text(pensionLetter({ ...base, scheme: s, why: { kind: 'waiting', until: '2026-12-01' } }));
      for (const t of [open, wait]) for (const must of [/ask us in writing/, /aged at least 16 and under 75/, /If you earn more than £120 a week \(£520 a month\), we also have to pay into it/, /If you earn £120 a week \(£520 a month\) or less, we don't have to pay into it/, SIGNED]) expect(t).toMatch(must);
      for (const must of [/put off enrolling you until 1 Dec 2026/, /On that date we will enrol you/, /aged 22 or over/, /under State Pension age/, /in Great Britain/, /more than £192 a week \(£833 a month\)/, /aren't already in a pension that we provide/]) expect(wait).toMatch(must);
    }
  });

  describe('reach people', () => {
    let w: World, monthly: string;
    beforeAll(async () => { w = await world({ today: '2026-10-05' }); monthly = await startPayroll(w, '2026-10-28'); });
    afterAll(() => w.db.close());
    it('by email when they have one, and by a task to print when they don\'t', async () => {
      await savePension(w.as('accountant'), { ...NEST, contact: null });
      const post = await addStaff(w, monthly, 'Paul', { details: { startedOn: '2026-10-01' } }), mailed = await addStaff(w, monthly, 'Mia', { details: { startedOn: '2026-10-01', email: 'mia@example.com' } }), low = await addStaff(w, monthly, 'Lou', { details: { startedOn: '2026-10-01', email: 'lou@example.com' }, pay: { amount: 600_000 } });
      const old = await addStaff(w, monthly, 'Olga', { details: { startedOn: '2015-01-05' }, paidFrom: '2026-10-01', pay: { from: '2015-01-05', amount: 600_000 } });
      await payMonth(w, monthly, '2026-10-22');
      // The law wants the letter to say how to opt out, so it waits until somebody has entered that.
      expect((await openTasks(w, 'pension_duty')).map((t) => [t.title, /reach the pension provider/.test(t.detail!), t.due_on])).toEqual([['Tell Mia Tester about their pension', true, '2026-11-12'], ['Tell Paul Tester about their pension', true, '2026-11-12']]);
      await expect(pensionPaper(w.as('accountant'), mailed)).rejects.toThrow('how people reach the pension provider');
      expect((await sent(w, 'pay_form_file')).map((m) => m.to_addr)).toEqual(['lou@example.com']);
      await savePension(w.as('accountant'), NEST);
      expect((await sent(w, 'pay_form_file')).map((m) => m.to_addr)).toEqual(['lou@example.com', 'mia@example.com']);
      expect(await openTasks(w, 'pension_duty')).toMatchObject([{ title: 'Tell Paul Tester about their pension', detail: expect.stringContaining('Paul Tester has no email address, so print the letter') }]);
      expect([(await person(w, mailed)).pension_told, (await person(w, low)).pension_notice, (await person(w, post)).pension_told, (await person(w, old)).pension_notice]).toEqual(['2026-10-22', '2026-10-22', null, null]);
      const f = await attachmentFor(w.as('accountant'), { kind: 'pay_form_file', entity_id: (await sent(w, 'pay_form_file'))[1].entity_id });
      expect(await read(f!)).toContain('You are in our pension scheme from 1 Oct 2026');
      expect(await read(pensionPaper(w.as('accountant'), post))).toContain('Dear Paul Tester');
      await toldPension(w.as('accountant'), post, '2026-10-22');
      expect(await openTasks(w, 'pension_duty')).toEqual([]);
      expect((await formsOf(w.as('accountant'), post)).map((x) => [x.kind, x.given_how])).toEqual([['pension', 'paper']]);
    });
    it('another way when an email comes back, once for each address', async () => {
      const id = await addStaff(w, monthly, 'Rae', { details: { startedOn: '2026-11-02', email: 'wrong@example.com' } });
      await payMonth(w, monthly, '2026-11-20');
      expect((await person(w, id)).pension_told).toBe('2026-11-20');
      await deliver(w.as('system'), undefined, { sendMail: async (m: { to: string }) => { if (m.to === 'wrong@example.com') throw Object.assign(new Error('550 No such person'), { responseCode: 550 }); } });
      w.at('2026-11-21'); await paperwork(w.as('system'));
      expect((await person(w, id))).toMatchObject({ pension_told: null, email: 'wrong@example.com' });
      expect((await openTasks(w, 'pension_duty')).map((t) => [t.title, t.detail!.includes('An email to wrong@example.com didn\'t reach them')])).toEqual([['Tell Rae Tester about their pension', true]]);
      await paperwork(w.as('system'));
      expect((await sent(w, 'pay_form_file')).filter((m) => m.to_addr === 'wrong@example.com')).toHaveLength(1);
      await saveDetails(w.as('accountant'), id, { firstNames: 'Rae', lastName: 'Tester', nino: null, born: '1985-05-05', gender: 'F', address: '1 High Street\nLeeds', postcode: 'LS1 1AA', email: 'rae@example.com', scheduleId: monthly, startedOn: '2026-11-02' });
      expect((await sent(w, 'pay_form_file')).at(-1)).toMatchObject({ to_addr: 'rae@example.com', status: 'queued' });
      expect(await openTasks(w, 'pension_duty')).toEqual([]);
    });
    it('straight away when enrolment is put off, and again when somebody joins or is put back', async () => {
      await savePension(w.as('accountant'), { ...NEST, wait: 3 });
      w.at('2026-12-01');
      const id = await addStaff(w, monthly, 'Sam', { details: { startedOn: '2026-12-01', email: 'sam@example.com' } });
      await paperwork(w.as('system'));
      const read1 = await read((await attachmentFor(w.as('accountant'), { kind: 'pay_form_file', entity_id: (await sent(w, 'pay_form_file')).at(-1)!.entity_id }))!);
      expect(read1).toContain('We have put off enrolling you until 1 Mar 2027');
      w.at('2026-12-10'); await choosePension(w.as('accountant'), id, { choice: 'join', on: '2026-12-08' });
      const forms = await formsOf(w.as('accountant'), id);
      expect(forms.map((f) => f.figures.subject)).toEqual(['You are in our pension scheme from 8 Dec 2026', 'Your workplace pension: we will look at this on 1 Mar 2027']);
      expect(forms[0].figures.body[0]).toBe('You asked to join, so we have enrolled you in Nest from 8 Dec 2026.');
      await expect(sendPension(w.as('accountant'), (await w.db.q<{ id: string }>("select id from employees where first_names = 'Paul'"))[0].id)).rejects.toThrow('has no email address');
    });
  });
});

describe('form SSP1', () => {
  let w: World, monthly: string;
  const c = () => w.as('accountant'), form = async (id: string) => (await ssp1For(c(), [id]))[0];
  beforeAll(async () => { w = await world({ today: '2026-06-18' }); monthly = await startPayroll(w, '2026-06-28'); });
  afterAll(() => w.db.close());
  it('is asked for within a week of being off sick with no sick pay', async () => {
    const ada = await addStaff(w, monthly, 'Ada'), off = await recordAbsence(c(), ada, { kind: 'sick', from: '2026-06-15', to: null, whyNot: 'They were in custody' });
    expect(await openTasks(w, 'give_ssp1')).toEqual([{ title: 'Give Ada Tester form SSP1', detail: 'They have had no sick pay from 15 Jun 2026, and use this form to claim a benefit instead. Their page has what to write on it.', entity_id: ada, due_on: '2026-06-22' }]);
    expect(await form(ada)).toMatchObject({ from: '2026-06-15', why: expect.stringMatching(/^You were sick while in legal custody/), paid: [], given: null });
    // A finance assistant doesn't see that somebody is ill, or any other work about pay.
    const seen = async (who: string) => (await w.db.q(`select 1 from tasks t where t.org_id = $1 and t.kind = 'give_ssp1' and ${mayDo(w.as(who))}`, [w.org.id])).length;
    expect([await seen('assistant'), await seen('manager')]).toEqual([0, 1]);
    await expect(gaveSsp1(c(), off, '2026-06-10')).rejects.toThrow('Enter the day they were given the form.');
    await gaveSsp1(c(), off, '2026-06-18');
    expect([await openTasks(w, 'give_ssp1'), (await form(ada)).given]).toEqual([[], '2026-06-18']);
  });
  it('is asked for before the twenty-third week when sick pay will run out', async () => {
    const bea = await addStaff(w, monthly, 'Bea');
    await recordAbsence(c(), bea, { kind: 'sick', from: '2026-06-01', to: null, average: 60_000 });
    expect(await openTasks(w, 'give_ssp1')).toEqual([]);
    // Twenty-eight weeks from Monday 1 June end on Friday 11 December, and the twenty-third week begins on 2 November.
    w.at('2026-10-16'); await paperwork(w.as('system'));
    expect(await openTasks(w, 'give_ssp1')).toEqual([]);
    w.at('2026-10-17'); await paperwork(w.as('system'));
    expect(await openTasks(w, 'give_ssp1')).toMatchObject([{ title: 'Give Bea Tester form SSP1', due_on: '2026-10-31', detail: expect.stringMatching(/^They will have no more sick pay from 12 Dec 2026/) }]);
    expect(await form(bea)).toMatchObject({ paid: [{ from: '2026-06-01', to: '2026-12-11' }], why: expect.stringMatching(/^You will soon have been getting SSP for 28 weeks in a row/) });
    // They are leaving first, which ends it sooner.
    await setLeaving(c(), bea, '2026-10-30');
    expect(await form(bea)).toMatchObject({ from: '2026-10-31', by: '2026-11-07', why: 'Your contract of employment has ended or will be coming to an end.', paid: [{ from: '2026-06-01', to: '2026-10-30' }] });
    await setLeaving(c(), bea, null);
    // They came back, so nobody has to do anything.
    await recordAbsence(c(), bea, { kind: 'sick', from: '2026-06-01', to: '2026-10-16', average: 60_000 }, (await form(bea)).id);
    expect([await openTasks(w, 'give_ssp1'), await form(bea)]).toEqual([[], undefined]);
  });
  it('counts sickness it carries on from, and isn\'t asked for when the record is taken out', async () => {
    const cy = await addStaff(w, monthly, 'Cy');
    w.at('2026-10-20');
    await recordAbsence(c(), cy, { kind: 'sick', from: '2026-07-06', to: '2026-10-02', average: 60_000 });
    const again = await recordAbsence(c(), cy, { kind: 'sick', from: '2026-10-12', to: null });
    // Thirteen weeks before, so nine more bring it to twenty-two, and fifteen to twenty-eight.
    expect(await form(cy)).toMatchObject({ by: '2026-12-12', from: '2027-01-23', paid: [{ from: '2026-07-06', to: '2026-10-02' }, { from: '2026-10-12', to: '2027-01-22' }] });
    w.at('2026-12-01'); await paperwork(w.as('system'));
    expect((await openTasks(w, 'give_ssp1')).map((t) => t.entity_id)).toEqual([cy]);
    await dropAbsence(c(), again);
    expect(await openTasks(w, 'give_ssp1')).toEqual([]);
  });
});

describe('names for HMRC and for paper', () => {
  it('lose their accents without losing letters', () => {
    expect(['Łukasz Ærø', 'Zoë O’Néill', 'Straße – Müller', 'Şule Đặng Þór', 'ÆRØ ÞÓR'].map(plain)).toEqual(['Lukasz Aero', 'Zoe O\'Neill', 'Strasse - Muller', 'Sule Dang Thor', 'AERO THOR']);
  });
});
