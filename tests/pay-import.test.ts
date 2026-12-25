import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { World, world } from './world';
import { addStaff, openTasks, passPay, soundBooks, startPayroll } from './payroll-world';
import { COLUMNS, Imported, basisFor, importPeople, workingDays } from '@/server/domain/pay-import';
import { people, person, savePension } from '@/server/domain/employees';
import { prepareRun } from '@/server/domain/payroll';
import { payYears } from '@/server/domain/pay-year';
import { toCsv } from '@/lib/csv';

const HEAD = ['Payroll number', 'First name', 'Surname', 'NI number', 'DOB', 'Gender', 'Address 1', 'Town', 'Postcode', 'Email address', 'Job title', 'Dept', 'Start date', 'Salary', 'Tax code', 'NI letter', 'Pension', 'Pension joined', 'Sort code', 'Account number'];
type Line = Record<string, string>;
const ANNA: Line = { 'Payroll number': '0014', 'First name': 'Anna', Surname: 'Bell', 'NI number': 'AB 12 34 56 C', DOB: '05/11/1988', Gender: 'Female', 'Address 1': '1 High Street', Town: 'Leeds', Postcode: 'ls11aa', 'Email address': 'anna.bell@example.com', 'Job title': 'Buyer', Dept: 'Operations', 'Start date': '06/01/2020', Salary: '£36,000.00', 'Tax code': '1257L', 'NI letter': 'A', Pension: 'Enrolled', 'Pension joined': '01/04/2020', 'Sort code': '20-00-00', 'Account number': '11112222' };
const file = (rows: Line[], more: string[] = []): string => { const head = [...HEAD, ...more]; return toCsv([head, ...rows.map((r) => head.map((h) => r[h] ?? ''))]); };
const about = (r: Imported, name: string) => r.rows.find((x) => x.name === name);
const nobody = async (w: World) => expect(await people(w.as('accountant'))).toEqual([]);

describe('bringing people in from a file', () => {
  let w: World;
  beforeAll(async () => {
    w = await world({ today: '2026-10-14' });
    await startPayroll(w, '2026-10-20');
    await savePension(w.as('accountant'), { name: 'Nest', contact: 'nestpensions.org.uk', relief: 'relief', on: 'band', employer: 3, employee: 5, occupational: false, wait: 0, reenrolOn: null });
  });
  afterAll(() => w.db.close());

  const SO_FAR = { 'Taxable pay YTD': '18000.00', 'Tax YTD': '2,342.40', 'NIable pay YTD': '18000.00', 'Earnings at LEL YTD': '3354.00', 'LEL to PT YTD': '2934.00', 'PT to UEL YTD': '11712.00', 'Employee NI YTD': '936.96', 'Employer NI YTD': '2324.70', 'Employee pension YTD': '595.20' };
  it('shows what it would do, and keeps nothing until it is told to', async () => {
    const csv = file([{ ...ANNA, ...SO_FAR }], [...Object.keys(SO_FAR), 'Favourite colour']), r = await importPeople(w.as('accountant'), csv, false);
    expect(r).toMatchObject({ people: 1, gone: 0, rows: [], ignored: ['favourite colour'], year: '2026 to 2027', kept: false, soFar: { taxable: 1_800_000, tax: 234_240, employeeNi: 93_696, employerNi: 232_470 } });
    await nobody(w);
  });
  it('takes nobody when anything is wrong, and says all of it at once', async () => {
    const r = await importPeople(w.as('accountant'), file([
      ANNA,
      { ...ANNA, 'Payroll number': '15', 'First name': 'Ben', 'NI number': 'QQ 12 34 56 C', DOB: '31/02/1980' },
      { ...ANNA, 'Payroll number': '16', 'First name': 'Cara', 'NI number': '', Dept: 'Marketing', Salary: '', 'Tax code': 'ABC' },
      { ...ANNA, 'Payroll number': '0014', 'First name': 'Dan', 'NI number': '' },
      { ...ANNA, 'Payroll number': '17', 'First name': 'Eve', 'NI number': 'BB123456C', Pension: 'perhaps', 'Tax code': 'ABC' },
    ]), true);
    expect(r.kept).toBe(false);
    expect(about(r, 'Ben Bell')!.problems).toEqual(['The date of birth "31/02/1980" isn\'t a date NewBooks can read. Write it as 05/11/1988.']);
    expect(about(r, 'Cara Bell')!.problems).toEqual(['"Marketing" isn\'t a department here. Add it under Settings, or change the file.', 'There is no salary or hourly rate.']);
    expect(about(r, 'Dan Bell')!.problems).toEqual(['0014 is already somebody\'s payroll number.']);
    expect(about(r, 'Eve Bell')!.problems).toEqual(['"perhaps" doesn\'t say whether they are in the pension. Write in, out or not yet.']);
    expect(about(r, 'Anna Bell')).toMatchObject({ problems: [] });
    await nobody(w);
  });
  it('says which columns a file lacks', async () => {
    await expect(importPeople(w.as('accountant'), 'Name,Salary\nAnna Bell,36000\n', false)).rejects.toThrow('That file has no column for first names, last name, date of birth, sex, start date and tax code. Every column NewBooks reads is listed on this page.');
    await expect(importPeople(w.as('accountant'), '', false)).rejects.toThrow('There is nobody in that file.');
    await expect(importPeople(w.as('assistant'), file([ANNA]), false)).rejects.toThrow('doesn\'t allow this');
  });
  it('reads what other systems and spreadsheets do to a file', async () => {
    const staff = (await w.db.q<{ email: string }>('select email from users where id = $1', [w.as('staff').userId]))[0].email;
    const more = ['Leaving date', 'Student loan plan', 'Hourly rate', 'Hours per week', 'Working pattern', 'Director start date', 'Country', 'P45 pay', 'P45 tax'], r = await importPeople(w.as('accountant'), file([
      { ...ANNA, 'First name': 'Leah', 'Email address': staff.toUpperCase(), 'Sort code': '40004', 'Account number': '1112222', 'Student loan plan': 'Plan 2 + PGL', Country: 'England' },
      { ...ANNA, 'Payroll number': '20', 'First name': 'Omar', 'NI number': 'BB123456C', DOB: '05/11/05', Gender: 'm', Salary: '', 'Hourly rate': '12.71', 'Hours per week': '22:30', 'Working pattern': 'Mon to Wed', 'NI letter': 'A', Pension: 'Not eligible', 'Pension joined': '', 'Tax code': '1257L M1', 'Email address': 'shared@example.com' },
      { ...ANNA, 'Payroll number': '21', 'First name': 'Pia', 'NI number': 'CC123456C', DOB: '05/11/72', 'Start date': '1/9/98', 'Director start date': '01/04/2015', Pension: 'Nest', 'Pension joined': '', 'Student loan plan': 'Plan 3', 'Email address': 'shared@example.com', 'P45 pay': '100', 'P45 tax': '20' },
      { ...ANNA, 'Payroll number': '22', 'First name': 'Quin', 'NI number': 'not known', 'Leaving date': '31/07/2026', Salary: '' },
      { ...ANNA, 'Payroll number': '23', 'First name': 'Rosa', 'NI number': 'EE123456C', 'Start date': '01/07/2026', 'Leaving date': '20/11/2026', 'P45 pay': '5,000.00', 'P45 tax': '390.00', Pension: 'Opted out', 'Pension joined': '01/08/2026', 'Email address': '', 'Sort code': '', 'Account number': '' },
    ], more), true);
    expect(r.rows.flatMap((x) => x.problems)).toEqual([]);
    expect(r).toMatchObject({ people: 4, gone: 1, kept: true, soFar: null, ignored: [] });
    const nothing = 'There is nothing here for what they were paid earlier in 2026 to 2027. If they were paid, their tax will come out wrong.';
    expect(about(r, 'Leah Bell')!.notes).toEqual(['Their sort code was 40004 in the file. NewBooks put back the 0 at the front, which spreadsheets drop.', 'Their account number was 1112222 in the file. NewBooks put back the 0 at the front, which spreadsheets drop.', 'They sign in here with that email address, so they see their own payslips when they do.', nothing]);
    expect(about(r, 'Pia Bell')!.notes).toEqual(['Pay from an earlier job only counts in the tax year they started, so it was left out.', 'The file doesn\'t say when they joined the pension. NewBooks has used 30 Sept 2026.', nothing]);
    expect(about(r, 'Quin Bell')).toMatchObject({ problems: [], notes: ['Left on 31 Jul 2026, before payroll moved here, so they aren\'t brought in.'] });
    expect(about(r, 'Rosa Bell')!.notes).toEqual([nothing, 'No bank details.']);
    const all = await people(w.as('accountant')), one = async (n: string) => person(w.as('accountant'), all.find((x) => x.name === n)!.id);
    expect(all.map((x) => [x.number, x.name, x.tax_code, x.letter, x.pension, x.basis, x.amount, x.hours])).toEqual([
      ['0014', 'Leah Bell', '1257L', 'A', 'in', 'salary', 3_600_000, null], ['20', 'Omar Bell', '1257L (week 1 or month 1)', 'M', 'assess', 'hourly', 1271, 22.5],
      ['21', 'Pia Bell', '1257L', 'A', 'in', 'salary', 3_600_000, null], ['23', 'Rosa Bell', '1257L', 'A', 'out', 'salary', 3_600_000, null],
    ]);
    const leah = await one('Leah Bell'), omar = await one('Omar Bell'), pia = await one('Pia Bell'), rosa = await one('Rosa Bell');
    expect(leah.row).toMatchObject({ user_id: w.as('staff').userId, sort_code: '040004', account_number: '01112222', loan_plan: '2', postgrad: true, country: null, postcode: 'LS1 1AA', address: '1 High Street\nLeeds', pension_from: '2020-04-01', pension_told: '2020-04-01' });
    expect(omar.row).toMatchObject({ born: '2005-11-05', user_id: null, gender: 'M' }); expect(omar.pay[0].works).toEqual([1, 2, 3]);
    expect(pia.row).toMatchObject({ born: '1972-11-05', started_on: '1998-09-01', director_from: '2015-04-01', loan_plan: null, postgrad: true, earlier_pay: 0, pension_from: '2026-09-30' });
    expect(rosa.row).toMatchObject({ left_on: '2026-11-20', earlier_pay: 500_000, earlier_tax: 39_000, earlier_year: 2027, pension_left: '2026-08-01', pension_from: null });
    // Each of them counts as work that nobody had to do.
    expect((await w.db.q('select count(*)::int as n from automation_log where org_id = $1 and kind = $2', [w.org.id, 'person_in']))[0].n).toBe(4);
    // The old system wrote to whoever joined under it.
    expect((await openTasks(w, 'pension_duty')).map((t) => t.title)).toEqual([]);
  });
  it('won\'t add somebody twice', async () => {
    const r = await importPeople(w.as('accountant'), file([{ ...ANNA, 'First name': 'Leah', 'NI number': '' }, { ...ANNA, 'Payroll number': '30', 'First name': 'Leah' }]), true);
    expect(r.kept).toBe(false);
    expect(r.rows.map((x) => x.problems)).toEqual([['0014 is already somebody\'s payroll number.'], ['Leah Bell already has that National Insurance number.']]);
  });
});

describe('carrying on from the figures in a file', () => {
  it('takes the tax and National Insurance that are due when six months are already paid', async () => {
    // One person paid here since April, and the same person brought in after six months elsewhere.
    const whole = await world({ today: '2026-04-20' }), moved = await world({ today: '2026-10-14' });
    const s1 = await startPayroll(whole, '2026-04-20'), anna = await addStaff(whole, s1, 'Anna');
    for (const m of ['04', '05', '06', '07', '08', '09']) { whole.at(`2026-${m}-24`); await passPay(whole, (await prepareRun(whole.as('accountant'), s1)).id); }
    const y = (await payYears(whole.as('accountant'), 2027, [anna])).get(anna)!, p = (n: number) => (n / 100).toFixed(2);
    const s2 = await startPayroll(moved, '2026-10-20'), so = { 'Taxable pay YTD': p(y.taxable), 'Tax YTD': p(y.tax), 'NIable pay YTD': p(y.ni[0].earned), 'Earnings at LEL YTD': p(y.ni[0].atLel), 'LEL to PT YTD': p(y.ni[0].toPt), 'PT to UEL YTD': p(y.ni[0].toUel), 'Employee NI YTD': p(y.ni[0].employee), 'Employer NI YTD': p(y.ni[0].employer) };
    const r = await importPeople(moved.as('accountant'), file([{ ...ANNA, Dept: 'IT', Pension: '', 'Pension joined': '' }].map((x) => ({ ...x, ...so })), Object.keys(so)), true);
    expect(r).toMatchObject({ kept: true, rows: [], soFar: { taxable: y.taxable, tax: y.tax } });
    const get = async (w: World, s: string) => { w.at('2026-10-24'); const { id } = await prepareRun(w.as('accountant'), s); await passPay(w, id); await soundBooks(w); return (await w.db.q('select gross, tax, ni_employee, ni_employer, net from payslips where run_id = $1', [id]))[0]; };
    const a = await get(whole, s1), b = await get(moved, s2);
    expect(b).toEqual(a); expect(a.gross).toBe(300_000);
    const id = (await people(moved.as('accountant')))[0].id, after = (await payYears(moved.as('accountant'), 2027, [id])).get(id)!, same = (await payYears(whole.as('accountant'), 2027, [anna])).get(anna)!;
    expect(after).toEqual(same);
    await whole.db.close(); await moved.db.close();
  });
  it('leaves out figures it doesn\'t need when payroll starts with the tax year', async () => {
    const w = await world({ today: '2026-04-20' });
    await startPayroll(w, '2026-04-20');
    const r = await importPeople(w.as('accountant'), file([{ ...ANNA, Pension: '', 'Tax YTD': '100.00' }], ['Tax YTD']), true);
    expect(r).toMatchObject({ kept: true, soFar: null, rows: [{ line: 0, name: 'Everybody', notes: ['Payroll starts here with the first pay of 2026 to 2027, so figures from earlier weren\'t needed and have been left out.'] }] });
    expect(await w.db.q('select 1 from employee_before where org_id = $1', [w.org.id])).toEqual([]);
    await w.db.close();
  });
});

describe('reading a cell', () => {
  it('understands working days however they are written', () => {
    for (const [s, want] of [['Mon to Fri', [1, 2, 3, 4, 5]], ['Monday - Friday', [1, 2, 3, 4, 5]], ['Mon, Tue and Thu', [1, 2, 4]], ['tue/wed', [2, 3]], ['Fri-Mon', [0, 1, 5, 6]], ['5', [1, 2, 3, 4, 5]], ['Tuesday to Thursday, Saturday', [2, 3, 4, 6]], ['most days', null], ['4', null]] as const) expect([s, workingDays(s)]).toEqual([s, want]);
  });
  it('knows why somebody has the National Insurance letter they have', () => {
    const adult = '1985-05-05', young = '2008-05-05';
    for (const [l, want] of [['A', 'standard'], ['B', 'reduced'], ['J', 'deferred'], ['V', 'veteran'], ['F', 'freeport'], ['N', 'zone'], ['X', 'none'], ['M', null], ['C', null], ['H', null]] as const) expect([l, basisFor(l, adult, '2026-10-14')]).toEqual([l, want]);
    expect(basisFor('M', young, '2026-10-14')).toBe('standard'); expect(basisFor('Z', young, '2026-10-14')).toBe('deferred'); expect(basisFor('H', young, '2026-10-14')).toBe('apprentice'); expect(basisFor('C', '1950-01-01', '2026-10-14')).toBe('standard');
  });
  it('has one meaning for every heading', () => {
    const seen = new Map<string, string>(), key = (h: string) => h.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_');
    for (const c of COLUMNS) for (const h of new Set([c.key, c.label, ...(c.also?.split(',') ?? [])].map(key))) { expect([h, seen.get(h) ?? c.key]).toEqual([h, c.key]); seen.set(h, c.key); }
  });
});
