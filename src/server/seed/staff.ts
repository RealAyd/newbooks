import { choosePension, addItem, addOrder, addPerson, recordAbsence, saveEmployer, savePension, saveSchedule, setLeaving, setPay } from '../domain/employees';
import { importPeople } from '../domain/pay-import';
import { gaveForms, toldPension } from '../domain/pay-papers';
import { owedOf } from '../domain/pay-owed';
import { sendReports } from '../domain/paye-filing';
import { approvePay, prepareRun, recordPaid, submitPay, typeHours, typeLine } from '../domain/payroll';
import { taxYear, taxYearStart, workingDay } from '../payroll/calendar';
import type { Scheme } from '../payroll/deductions';
import { Letter, NO_NIC, Nic } from '../payroll/ni';
import { readCode, taxFor } from '../payroll/paye';
import { NiToDate, work } from '../payroll/slip';
import { Plan, YEARS } from '../payroll/years';
import { Story, csv, plus, pounds } from './story';
import { addDays, addMonths, Day, endOfMonth, showDate } from '@/lib/dates';
import { lineTotal, sum } from '@/lib/money';

/**
 * The people Calder & Finch pays. All of them are invented. Their National Insurance numbers begin with PZ, which HMRC's manual
 * (NIM39110) lists as an old administrative prefix, so none of them can be anybody's. No bank has their sort code.
 */
interface Hand {
  first: string; last: string; sex: 'F' | 'M'; born: string; job: string; dept: string; started: Day; /** Pounds a year, or an hour when it has pence in it. */ pay: number; hours: number | null; days?: string; code?: string;
  letter?: Letter; director?: Day; plan?: Plan; pension?: 'In' | 'Out' | 'Not yet'; /** People who sign in are known by their work address. */ mail?: string | null; home: string;
}
/** The company pays 3% of all pay and takes 5%, which is more than the law asks for. */
const SCHEME: Scheme = { relief: 'relief', on: 'all', employer: 300, employee: 500 }, PENSION = 'Quayline Pension', HOURS = [78, 84.5, 91, 80, 65, 84.5, 91, 97.5, 78];
/** The day each month's pay reaches people: the last one the banks are open. */
const payDay = (start: Day, i: number): Day => workingDay(endOfMonth(addMonths(start, i)));
/** Whether HMRC's rates are known for every pay day in the story. When they aren't, payroll is entered as a journal, as it is for anybody who runs it elsewhere. */
export const ratesKnown = (start: Day): boolean => Array.from({ length: 9 }, (_, i) => taxYear(endOfMonth(addMonths(start, i)))).every((y) => y in YEARS);

export function staff(s: Story, o: { acc: Record<string, string>; dept: Record<string, string>; bank: string; line: (date: Day, description: string, amount: number) => void }): void {
  const S0 = s.start, ago = (years: number, months = 0): Day => addMonths(S0, -(years * 12 + months)), work_ = (n: string) => `${n}@calderfinch.example`;
  const HANDS: Hand[] = [
    { first: 'Helen', last: 'Calder', sex: 'F', born: '1969-03-14', job: 'Managing director', dept: 'FIN', started: ago(17), pay: 12_600, hours: 37.5, director: ago(17), pension: 'Not yet', mail: work_('helen'), home: '2 Weir House, Eastmere EM1 4HC' },
    { first: 'Daniel', last: 'Reeve', sex: 'M', born: '1974-08-02', job: 'Finance director', dept: 'FIN', started: ago(6, 3), pay: 30_000, hours: 15, days: 'Mon, Tue', director: ago(4), mail: work_('daniel'), home: '18 Chapel Rise, Eastmere EM2 7DR' },
    { first: 'Grace', last: 'Okafor', sex: 'F', born: '1986-11-21', job: 'Finance manager', dept: 'FIN', started: ago(4, 7), pay: 34_800, hours: 30, days: 'Mon to Thu', mail: work_('grace'), home: '7 Lantern Court, Eastmere EM4 1GO' },
    { first: 'Tom', last: 'Ashworth', sex: 'M', born: '1991-02-09', job: 'Management accountant', dept: 'FIN', started: ago(2, 10), pay: 21_000, hours: 22.5, days: 'Mon, Tue, Thu', plan: '1', mail: work_('tom'), home: '33 Millrace Lane, Eastmere EM3 6TA' },
    { first: 'Priya', last: 'Nair', sex: 'F', born: '1998-06-30', job: 'Finance assistant', dept: 'FIN', started: ago(1, 8), pay: 20_400, hours: 30, days: 'Mon to Thu', plan: '2', mail: work_('priya'), home: '5b Assembly Street, Eastmere EM1 6PN' },
    { first: 'Marcus', last: 'Lee', sex: 'M', born: '1979-12-05', job: 'Head of design', dept: 'DES', started: ago(9, 2), pay: 51_600, hours: 37.5, mail: work_('marcus'), home: '41 Orchard Way, Eastmere EM5 2ML' },
    { first: 'Aisha', last: 'Rahman', sex: 'F', born: '1993-04-18', job: 'Designer', dept: 'DES', started: ago(3, 1), pay: 33_600, hours: 37.5, plan: '2', mail: work_('aisha'), home: '9 Signal Row, Eastmere EM2 3AR' },
    { first: 'Freya', last: 'Lindholm', sex: 'F', born: '1992-01-27', job: 'Designer', dept: 'DES', started: ago(5), pay: 34_800, hours: 37.5, mail: 'freya.lindholm@postbox.example', home: '26 Tide Street, Eastmere EM3 8FL' },
    { first: 'Theo', last: 'Castellan', sex: 'M', born: '2000-09-12', job: 'Junior designer', dept: 'DES', started: ago(1, 5), pay: 27_600, hours: 37.5, plan: '5', mail: 'theo.castellan@postbox.example', home: '12 Ropewalk, Eastmere EM3 1TC' },
    { first: 'Nadia', last: 'Petrov', sex: 'F', born: '1983-07-07', job: 'CAD technician', dept: 'DES', started: ago(6, 9), pay: 19_200, hours: 22.5, days: 'Mon to Wed', mail: 'nadia.petrov@postbox.example', home: '60 Fernhill Avenue, Eastmere EM6 5NP' },
    { first: 'Ben', last: 'Carter', sex: 'M', born: '1981-05-23', job: 'Operations manager', dept: 'OPS', started: ago(8, 4), pay: 38_400, hours: 37.5, mail: work_('ben'), home: '3 Quarry Cottages, Eastmere EM7 7BC' },
    { first: 'Maya', last: 'Fenwick', sex: 'F', born: ago(19, 3), job: 'Workshop assistant', dept: 'OPS', started: ago(0, 9), pay: 12.90, hours: null, letter: 'M', pension: 'Not yet', mail: 'maya.fenwick@postbox.example', home: '3 Quarry Cottages, Eastmere EM7 7BC' },
    { first: 'Imran', last: 'Sadiq', sex: 'M', born: '1977-10-16', job: 'Head of projects', dept: 'PRJ', started: ago(11), pay: 52_800, hours: 37.5, mail: work_('imran'), home: '14 Harbour View, Eastmere EM3 4IS' },
    { first: 'Leah', last: 'Marsh', sex: 'F', born: '1995-03-03', job: 'Project coordinator', dept: 'PRJ', started: ago(2, 2), pay: 28_800, hours: 37.5, mail: work_('leah'), home: '8 Penny Lane, Eastmere EM2 9LM' },
    { first: 'Owen', last: 'Pryce', sex: 'M', born: '1972-06-11', job: 'Site manager', dept: 'PRJ', started: ago(10, 6), pay: 43_200, hours: 40, mail: 'owen.pryce@postbox.example', home: '1 Kiln Terrace, Eastmere EM8 2OP' },
    { first: 'Łukasz', last: 'Nowak', sex: 'M', born: '1984-02-29', job: 'Bench joiner', dept: 'PRJ', started: ago(7, 1), pay: 33_600, hours: 40, mail: 'lukasz.nowak@postbox.example', home: '22 Sawpit Yard, Eastmere EM4 3LN' },
    { first: 'Callum', last: 'Reid', sex: 'M', born: '1989-08-25', job: 'Carpenter', dept: 'PRJ', started: ago(3, 11), pay: 32_400, hours: 40, mail: null, home: '77 Dyeworks Road, Eastmere EM5 5CR' },
    { first: 'Josie', last: 'Tennant', sex: 'F', born: '1990-12-19', job: 'Carpenter', dept: 'PRJ', started: ago(2, 6), pay: 31_200, hours: 40, mail: 'josie.tennant@postbox.example', home: '19 Foundry Row, Eastmere EM4 8JT' },
    { first: 'Samuel', last: 'Adeleke', sex: 'M', born: '1987-01-08', job: 'Shopfitter', dept: 'PRJ', started: ago(4, 4), pay: 32_400, hours: 40, pension: 'Out', mail: 'samuel.adeleke@postbox.example', home: '30 Station Parade, Eastmere EM1 9SA' },
    { first: 'Kit', last: 'Rowntree', sex: 'M', born: ago(17, 8), job: 'Apprentice carpenter', dept: 'PRJ', started: ago(0, 1), pay: 15_600, hours: 37.5, letter: 'H', pension: 'Not yet', mail: 'kit.rowntree@postbox.example', home: '6 Weir Street, Eastmere EM1 2KR' },
    { first: 'Harvey', last: 'Blunt', sex: 'M', born: '1964-04-22', job: 'Van driver and fitter\'s mate', dept: 'PRJ', started: ago(12, 8), pay: 25_200, hours: 37.5, mail: 'harvey.blunt@postbox.example', home: '54 Toll Bar Road, Eastmere EM9 1HB' },
  ];
  const hourly = (h: Hand) => h.hours === null, tom = () => s.as('tom'), who = new Map<string, string>(), id = (first: string): string => who.get(first)!;
  const month = (i: number, d: number): Day => s.month(i, d), setUp = plus(s.month(0, 1), 1), money = (h: Hand) => (hourly(h) ? Math.round(h.pay * 100) : h.pay * 100);
  /** Money leaves on the day it is due, or the last working day before. */
  const by = (d: Day): Day => plus(addDays(d, 1), -1);

  // What the old system had paid since 6 April. The same rules that pay people here worked it out, so the first month follows on.
  const first = payDay(S0, 0), start = endOfMonth(S0), y = YEARS[taxYear(start)], gone = Array.from({ length: 12 }, (_, i) => endOfMonth(addMonths(S0, i - 12))).filter((d) => d >= taxYearStart(y.year));
  const soFar = (h: Hand, k: number) => {
    const letter = h.letter ?? 'A', ni: NiToDate = { letter, earned: 0, ...NO_NIC }, t = { taxable: 0, tax: 0, student: 0, pension: 0 };
    for (const [n, pays] of gone.entries()) {
      const amount = hourly(h) ? lineTotal(HOURS[(n + k) % HOURS.length], money(h)) : Math.round(money(h) / 12);
      const w = work({ y, pays, frequency: 'month', covers: 1, code: h.code ?? '1257L', week1: false, letter, director: h.director ? { weeks: 52, way: 'yearly', last: false } : null, plan: h.plan ?? null, postgrad: false, scheme: (h.pension ?? 'In') === 'In' ? SCHEME : null, lines: [{ kind: 'salary', name: 'Pay', amount }], orders: [], before: { taxable: t.taxable, tax: t.tax, ni: [ni], leaving: 0 } });
      t.taxable += w.taxable; t.tax += w.tax.tax; t.student += w.student; t.pension += w.pension?.employee ?? 0; ni.earned += w.niable;
      for (const x of Object.keys(NO_NIC) as (keyof Nic)[]) ni[x] += w.ni[x];
    }
    return { ...t, ni };
  };
  const past = HANDS.map(soFar), some = gone.length > 0;
  const file = csv(['Payroll number', 'First names', 'Last name', 'NI number', 'Date of birth', 'Sex', 'Address', 'Postcode', 'Email', 'Job title', 'Department', 'Start date', 'Annual salary', 'Hourly rate', 'Hours a week', 'Working days', 'Tax code', 'NI letter', 'Director since', 'Student loan', 'Pension', 'Pension since', 'Sort code', 'Account number',
    ...(some ? ['Taxable pay so far', 'Tax so far', 'NI pay so far', 'Earnings at LEL so far', 'LEL to PT so far', 'PT to UEL so far', 'Employee NI so far', 'Employer NI so far', 'Student loan so far', 'Other pension so far'] : [])],
  HANDS.map((h, i) => {
    const [, street, code] = /^(.*) (\S+ \S+)$/.exec(h.home)!, x = past[i], since = addMonths(h.started, 3);
    return [String(101 + i), h.first, h.last, `PZ 00 00 ${String(i + 1).padStart(2, '0')} A`, showDate(h.born), h.sex, street, code, h.mail ?? '', h.job, h.dept, showDate(h.started), hourly(h) ? '' : h.pay, hourly(h) ? h.pay.toFixed(2) : '', h.hours ?? '', h.days ?? 'Mon to Fri', h.code ?? '1257L', h.letter ?? 'A', h.director ? showDate(h.director) : '', h.plan ?? '',
      h.pension ?? 'In', (h.pension ?? 'In') === 'Not yet' ? '' : showDate(since), '00-00-15', `0031${String(1040 + i * 73)}`, ...(some ? [x.taxable, x.tax, x.ni.earned, x.ni.atLel, x.ni.toPt, x.ni.toUel, x.ni.employee, x.ni.employer, x.student, x.pension].map(pounds) : [])];
  }));
  let schedule = '';
  s.on(setUp, '15:20', async () => {
    await saveEmployer(tom(), { payeOffice: '900', payeReference: 'CF4410', accountsReference: '900PC00441012', startsOn: first, small: false, allowance: true, levy: false, quarterly: false, bankAccountId: o.bank, eachPerson: false, emailSlips: true, before: { allowance: some ? Math.min(y.allowance, sum(past, (x) => x.ni.employer)) : 0 } });
    await savePension(tom(), { name: PENSION, reference: 'QP-20418', contact: 'quayline.example or 01632 960199', relief: SCHEME.relief, on: SCHEME.on, employer: SCHEME.employer / 100, employee: SCHEME.employee / 100, occupational: false, wait: 0, reenrolOn: addMonths(S0, 14) });
    schedule = await saveSchedule(tom(), { name: 'Monthly staff', frequency: 'month', anchor: null, payDay: 31, inArrears: false });
    await importPeople(tom(), file, false);
    const r = await importPeople(tom(), file, true);
    if (!r.kept) throw new Error(r.rows.flatMap((x) => x.problems.map((p) => `${x.name}: ${p}`)).join(' '));
    for (const e of await s.q('select id, first_names from employees where org_id = $1', [s.org.id])) who.set(e.first_names, e.id);
    await choosePension(tom(), id('Helen'), { choice: 'none', on: s.day, why: 'She is a director with no contract of employment' });
    await addOrder(tom(), id('Samuel'), { kind: 'child', payee: 'Child Maintenance Service', reference: '4471 0093 2215', received: addDays(S0, -40), amount: 164_00, fee: true });
  });

  // Everything that happens to people in between -------------------------------------------------------------
  s.on(month(2, 3), '11:10', () => addItem(tom(), id('Theo'), { kind: 'sacrifice', name: 'Bicycle', amount: 41_50, from: addMonths(S0, 2), stopAt: 498_00 }));
  s.on(month(2, 24), '14:05', async () => { await setLeaving(tom(), id('Harvey'), endOfMonth(addMonths(S0, 3))); });
  s.on(month(3, 23), '10:50', async () => {
    who.set('Zofia', (await addPerson(tom(), { number: '122',
      details: { firstNames: 'Zofia', lastName: 'Marek', nino: 'PZ000022A', born: '1997-05-15', gender: 'F', address: '11 Castle Mews\nEastmere', postcode: 'EM6 3ZM', job: 'Van driver and fitter\'s mate', scheduleId: schedule, startedOn: month(4, 1) },
      pay: { from: month(4, 1), basis: 'salary', amount: 25_200_00, hours: 37.5, departmentId: o.dept.PRJ }, tax: { from: 'checklist', statement: 'B' }, bank: { sortCode: '00-00-15', accountNumber: '00315518' },
    })).id);
  });
  s.on(month(3, 27), '15:30', async () => { const due = addDays(addMonths(S0, 7), 4); await recordAbsence(tom(), id('Freya'), { kind: 'maternity', from: addDays(due, -25), to: null, about: due, fullPay: true }); });
  s.on(month(4, 27), '11:40', async () => {
    // A P45 from the job before, for the part of the tax year that had gone by.
    const last = endOfMonth(addMonths(S0, 4)), n = Array.from({ length: 12 }, (_, i) => endOfMonth(addMonths(last, -i))).filter((d) => d >= taxYearStart(taxYear(last))).length, had = n * 2_700_00;
    who.set('Rosalind', (await addPerson(tom(), { number: '123',
      details: { firstNames: 'Rosalind', lastName: 'Achebe', nino: 'PZ000023A', born: '1988-10-04', gender: 'F', address: '4 Lighthouse Row\nEastmere', postcode: 'EM3 9RA', job: 'Senior designer', email: 'rosalind.achebe@postbox.example', scheduleId: schedule, startedOn: month(5, 1) },
      pay: { from: month(5, 1), basis: 'salary', amount: 34_800_00, hours: 37.5, departmentId: o.dept.DES }, bank: { sortCode: '00-00-15', accountNumber: '00315737' },
      tax: { from: 'p45', code: '1257L', plan: '2', earlierPay: had, earlierTax: taxFor(YEARS[taxYear(last)], { code: readCode('1257L')!, week1: false, pay: had, number: n, of: 12, extra: false, covers: 1, payBefore: 0, taxBefore: 0 }).due },
    })).id);
  });
  s.on(month(5, 24), '09:55', () => setPay(tom(), id('Leah'), { from: addMonths(S0, 6), basis: 'salary', amount: 30_000_00, hours: 37.5, departmentId: o.dept.PRJ }));
  s.on(month(6, 15), '09:30', async () => { await recordAbsence(tom(), id('Josie'), { kind: 'sick', from: month(6, 8), to: month(6, 13) }); });

  // Each month: NewBooks works the pay out, one person checks it, another approves it, HMRC is told, and it is paid ---------
  const tell = () => sendReports(tom(), { user: '', password: '', wait: 0 });
  for (let i = 0; i <= 8; i++) {
    const bank = payDay(S0, i);
    s.on(plus(bank, -4), '10:20', async () => {
      const [r] = await s.q("select id from pay_runs where org_id = $1 and status = 'draft' and kind = 'regular'", [s.org.id]), run: string = r?.id ?? (await prepareRun(tom(), schedule)).id;
      await typeHours(tom(), run, [{ employeeId: id('Maya'), hours: HOURS[i] }]);
      if (i === 7) for (const x of ['Owen', 'Łukasz', 'Callum']) await typeLine(tom(), { runId: run, employeeId: id(x), kind: 'bonus', name: 'Weekend working bonus', amount: 620_00, note: 'Three weekends to open Harbour Hotels on time, agreed with Imran' });
      await submitPay(tom(), run);
      s.on(plus(s.day, 1), '09:40', async () => { await approvePay(s.as('grace'), run); s.on(s.day, '09:55', tell); });
      s.on(bank, '09:15', async () => {
        const { net } = await recordPaid(tom(), run, { date: s.day });
        o.line(s.day, 'SALARIES BACS', -net);
        // Letters for people with no email address are printed and handed over.
        for (const t of await s.q("select entity_id, kind from tasks where org_id = $1 and kind in ('pension_duty','give_p45') and status = 'open' and entity_type = 'employee'", [s.org.id])) {
          if (t.kind === 'pension_duty') await toldPension(tom(), t.entity_id, s.day);
          else await gaveForms(tom(), { ids: (await s.q("select id from pay_forms where org_id = $1 and employee_id = $2 and kind = 'p45' and not void", [s.org.id, t.entity_id])).map((f) => f.id), on: s.day });
        }
      });
    });
    // What was taken goes on to HMRC, the pension and the Child Maintenance Service the month after.
    for (const [kind, d, says] of [['pensions', 19, 'WORKPLACE PENSION QUAYLINE'], ['pay_other', 19, 'CHILD MAINTENANCE SERVICE'], ['paye', 22, 'HMRC PAYE']] as const) {
      const on = by(addDays(addMonths(S0, i + 1), d - 1));
      s.on(on, '08:50', async () => { const owed = sum((await owedOf(tom(), kind)).rows.filter((x) => x.due <= addDays(s.day, 5)), (x) => x.left); if (owed > 0) o.line(s.day, says, -owed); });
    }
  }
}
