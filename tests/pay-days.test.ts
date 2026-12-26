import { beforeEach, describe, expect, it } from 'vitest';
import { World, world } from './world';
import { addStaff, passPay, payMonth, soundBooks } from './payroll-world';
import { person, recordAbsence, saveDetails, saveEmployer, saveSchedule, setLeaving, setPay } from '@/server/domain/employees';
import { ahead, approvePay, cancelPay, expected, prepareExtra, preparePay, prepareRun, sendBack, submitPay, typeHours } from '@/server/domain/payroll';
import { schedules, theEmployer } from '@/server/domain/pay-records';
import { type Employer, type Past, type Person, build } from '@/server/payroll/build';
import { type Schedule, nextPeriod, periodOn } from '@/server/payroll/calendar';
import { workDays } from '@/server/payroll/leave';
import { YEARS } from '@/server/payroll/years';
import { type Day, addDays, daysBetween } from '@/lib/dates';

// Somebody can move to other pay days, whose weeks begin and end on other days. Every day they work is still paid once.
let w: World, old: string, other: string;
const c = () => w.as('accountant');
const weekly = (name: string, anchor: Day, payDay = 5): Promise<string> => saveSchedule(c(), { name, frequency: 'week', anchor, payDay, inArrears: false });
const employ = (startsOn: Day) => saveEmployer(c(), { payeOffice: '123', payeReference: 'AB456', accountsReference: '123PA00012345', startsOn, small: false, allowance: true, levy: false, quarterly: false, bankAccountId: w.bank, eachPerson: false });
/** £26,000 a year is £500 a week, and £100 for each of five days. */
const add = (first: string, schedule: string, works?: number[], amount = 2_600_000) => addStaff(w, schedule, first, { details: { startedOn: '2026-04-06' }, pay: { from: '2026-04-06', amount, works } });
const move = async (id: string, to: string): Promise<string> => {
  const { row: r } = await person(c(), id);
  return saveDetails(c(), id, { firstNames: r.first_names, lastName: r.last_name, nino: r.nino, born: r.born, gender: r.gender, address: r.address, postcode: r.postcode, scheduleId: to, startedOn: r.started_on });
};
const linesOf = (run: string, id: string): Promise<{ key: string; name: string; amount: number }[]> => w.db.q('select l.key, l.name, l.amount from payslip_lines l join payslips s on s.id = l.payslip_id where s.run_id = $1 and s.employee_id = $2 order by l.line_no', [run, id]);
const pays = async (run: string, id: string): Promise<[string, number][]> => (await linesOf(run, id)).map((l) => [l.name, l.amount]);
const periodOf = async (run: string): Promise<[Day, Day]> => { const [r] = await w.db.q('select starts_on, ends_on from pay_runs where id = $1', [run]); return [r.starts_on, r.ends_on]; };
const flags = async (run: string): Promise<string[]> => { const [r] = await w.db.q('select flags from pay_runs where id = $1', [run]); return [...r.flags, ...(await w.db.q('select flags from payslips where run_id = $1', [run])).flatMap((s) => s.flags)].map((f: { text: string }) => f.text); };

describe('moving to other pay days', () => {
  // Weeks from Monday to Sunday, paid on the Friday after. The other weeks run from Saturday to Friday.
  beforeEach(async () => { w = await world({ today: '2026-04-06' }); await employ('2026-04-06'); old = await weekly('Shop', '2026-04-06'); });
  const fourWeeks = async (): Promise<string> => { let run = ''; for (const on of ['2026-04-14', '2026-04-21', '2026-04-28', '2026-05-05']) run = await payMonth(w, old, on); expect(await periodOf(run)).toEqual(['2026-04-27', '2026-05-03']); return run; };

  it('pays for each day once, however the weeks overlap', async () => {
    const ann = await add('Ann', old), sat = await add('Sat', old, [2, 3, 4, 5, 6]);
    await fourWeeks(); other = await weekly('Warehouse', '2026-04-04'); await move(ann, other); await move(sat, other);
    const { id: run } = await prepareRun(c(), other);
    // The first week with a day nobody has paid for is the one that begins on Saturday 2 May, and that Saturday was in the last of the old weeks.
    expect(await periodOf(run)).toEqual(['2026-05-02', '2026-05-08']);
    expect(await pays(run, ann)).toEqual([['Salary', 50_000]]); expect(await pays(run, sat)).toEqual([['Salary, 4 of 5 working days', 40_000]]);
    expect(await flags(run)).toEqual(expect.arrayContaining([expect.stringMatching(/already been paid for 1 day of this/)]));
    await passPay(w, run); const next = await payMonth(w, other, '2026-05-19');
    expect(await periodOf(next)).toEqual(['2026-05-09', '2026-05-15']); expect(await pays(next, ann)).toEqual([['Salary', 50_000]]); expect(await pays(next, sat)).toEqual([['Salary', 50_000]]);
    await soundBooks(w);
  });
  it('pays the difference once when a rise goes back over the move', async () => {
    const ann = await add('Ann', old); await fourWeeks(); other = await weekly('Warehouse', '2026-04-04'); await move(ann, other);
    await setPay(c(), ann, { from: '2026-04-20', basis: 'salary', amount: 3_120_000, hours: 37.5, departmentId: w.dept('IT') });
    const { id: run } = await prepareRun(c(), other);
    // Two of the old weeks were paid at £500, and are £600 now.
    expect((await pays(run, ann)).map(([name, n]) => [name.split(',')[0], n])).toEqual([['Salary', 60_000], ['Back pay', 10_000], ['Back pay', 10_000]]);
    await passPay(w, run); expect(await pays(await payMonth(w, other, '2026-05-19'), ann)).toEqual([['Salary', 60_000]]);
  });
  it('takes time away off once when it runs over the move', async () => {
    const ann = await add('Ann', old); w.at('2026-04-30'); await recordAbsence(c(), ann, { kind: 'unpaid', from: '2026-04-30', to: '2026-05-05' });
    const last = await fourWeeks(); expect((await linesOf(last, ann)).map((l) => l.amount)).toEqual([50_000, -20_000]);
    other = await weekly('Warehouse', '2026-04-04'); await move(ann, other); const { id: run } = await prepareRun(c(), other);
    expect((await linesOf(run, ann)).map((l) => l.amount)).toEqual([50_000, -20_000]);
  });
  it('pays sick pay for each day once when the sickness runs over the move', async () => {
    const both = async (moves: boolean) => {
      w = await world({ today: '2026-04-06' }); await employ('2026-04-06'); old = await weekly('Shop', '2026-04-06'); const sat = await add('Sat', old, [2, 3, 4, 5, 6]);
      w.at('2026-04-29'); await recordAbsence(c(), sat, { kind: 'sick', from: '2026-04-29', to: '2026-05-16' }); await fourWeeks();
      if (moves) { other = await weekly('Warehouse', '2026-04-04'); await move(sat, other); }
      for (const on of moves ? ['2026-05-12', '2026-05-19', '2026-05-26'] : ['2026-05-12', '2026-05-19']) await payMonth(w, moves ? other : old, on);
      return (await w.db.q("select sum(l.amount) as n, sum(l.quantity) as days from payslip_lines l where l.org_id = $1 and l.kind = 'ssp'", [w.org.id])).map((r) => [Number(r.n), Number(r.days)])[0];
    };
    const [stay, went] = [await both(false), await both(true)];
    // Wednesday 29 April to Saturday 16 May is fourteen of their days.
    expect(stay[1]).toBe(14); expect(went).toEqual(stay);
  });
  it('pays for a week again when its run is cancelled after the move', async () => {
    const ann = await add('Ann', old), last = await fourWeeks(); other = await weekly('Warehouse', '2026-04-04'); await move(ann, other); await cancelPay(w.as('manager'), last, 'Paid on the other days');
    const { id: one } = await prepareRun(c(), other); expect(await periodOf(one)).toEqual(['2026-04-25', '2026-05-01']); expect(await pays(one, ann)).toEqual([['Salary', 50_000]]); await passPay(w, one);
    const { id: two } = await prepareRun(c(), other); expect(await periodOf(two)).toEqual(['2026-05-02', '2026-05-08']); expect(await pays(two, ann)).toEqual([['Salary', 50_000]]);
  });
  it('doesn\'t pay again for weeks that were caught up before the move', async () => {
    await add('Bea', old); await payMonth(w, old, '2026-04-14'); await payMonth(w, old, '2026-04-21');
    // Ann was added late, so her first two weeks were paid with her third.
    const ann = await add('Ann', old), third = await payMonth(w, old, '2026-04-28'); expect((await linesOf(third, ann)).map((l) => l.amount)).toEqual([50_000, 50_000, 50_000]);
    other = await weekly('Warehouse', '2026-04-04'); await move(ann, other);
    const { id: run } = await prepareRun(c(), other); expect(await periodOf(run)).toEqual(['2026-04-25', '2026-05-01']); expect(await pays(run, ann)).toEqual([['Salary', 50_000]]);
  });
  it('pays once when both runs were with whoever approves them', async () => {
    const ann = await add('Ann', old); await add('Bea', old); await fourWeeks(); other = await weekly('Warehouse', '2026-04-04'); await add('Cat', other);
    // Her next week is waiting for approval when she moves, and so is the first one on her new pay days.
    const { id: was } = await prepareRun(c(), old); await submitPay(c(), was); await move(ann, other);
    for (const at of ['2026-04-04', '2026-04-11', '2026-04-18', '2026-04-25']) { const { id } = await prepareRun(c(), other); expect(await periodOf(id)).toEqual([at, addDays(at, 6)]); await passPay(w, id); }
    const { id: now } = await prepareRun(c(), other); await submitPay(c(), now);
    await expect(approvePay(w.as('manager'), was)).rejects.toThrow('The record of Ann Tester has changed since this was checked.');
    await approvePay(w.as('manager'), now); await sendBack(w.as('manager'), was, 'Ann has moved'); await passPay(w, was);
    expect(await linesOf(was, ann)).toEqual([]); expect(await pays(now, ann)).toEqual([['Salary', 50_000]]); await soundBooks(w);
  });
  it('asks only for the hours that nobody has been paid for', async () => {
    const hal = await addStaff(w, old, 'Hal', { details: { startedOn: '2026-04-06' }, pay: { from: '2026-04-06', basis: 'hourly', amount: 1_500, hours: null, works: [2, 3, 4, 5, 6] } });
    for (const on of ['2026-04-14', '2026-04-21', '2026-04-28', '2026-05-05']) { w.at(on); const { id } = await prepareRun(c(), old); await typeHours(c(), id, [{ employeeId: hal, hours: 40 }]); await passPay(w, id); }
    other = await weekly('Warehouse', '2026-04-04'); await move(hal, other); const { id: run } = await prepareRun(c(), other);
    expect(await flags(run)).toEqual(expect.arrayContaining(['They have already been paid for part of this week, because their pay days changed. Enter only the hours they worked from 4 May 2026 to 8 May 2026.']));
    await typeHours(c(), run, [{ employeeId: hal, hours: 32 }]); await passPay(w, run); expect(await pays(run, hal)).toEqual([['Hours worked from 4 May 2026', 48_000]]);
    const { id: next } = await prepareRun(c(), other); await typeHours(c(), next, [{ employeeId: hal, hours: 40 }]); expect(await pays(next, hal)).toEqual([['Hours worked', 60_000]]); expect((await flags(next)).filter((f) => /already been paid/.test(f))).toEqual([]);
  });
  it('says up to which day they have been paid, on moving', async () => {
    const ann = await add('Ann', old); other = await weekly('Warehouse', '2026-04-04');
    // Nothing has been paid yet, so there is nothing to say.
    expect(await move(ann, other)).toBe(''); expect(await move(ann, old)).toBe(''); await fourWeeks();
    expect(await move(ann, other)).toBe('They have been paid up to 3 May 2026, so Warehouse pays them for the days after that.');
  });
  it('has nothing more for somebody who left before the first new day', async () => {
    const ann = await add('Ann', old); await fourWeeks(); await add('Bea', other = await weekly('Warehouse', '2026-04-04')); await move(ann, other); await setLeaving(c(), ann, '2026-05-02');
    await payMonth(w, other, '2026-05-12'); expect(await w.db.q('select 1 from payslips s join pay_runs r on r.id = s.run_id where r.schedule_id = $1 and s.employee_id = $2', [other, ann])).toEqual([]);
  });
});

describe('moving to another day of the month', () => {
  beforeEach(async () => { w = await world({ today: '2026-04-06' }); await employ('2026-04-06'); old = await saveSchedule(c(), { name: 'Paid on the 25th', frequency: 'month', anchor: null, payDay: 25, inArrears: false }); other = await saveSchedule(c(), { name: 'Paid on the 28th', frequency: 'month', anchor: null, payDay: 28, inArrears: false }); });
  it('doesn\'t pay a month twice', async () => {
    const ann = await add('Ann', old), bea = await add('Bea', other);
    await payMonth(w, old, '2026-04-20'); await payMonth(w, other, '2026-04-20'); await payMonth(w, old, '2026-05-15'); await move(ann, other);
    // May's pay on the 28th is for Bea. Ann had hers on the 25th.
    w.at('2026-05-18'); const { id: may } = await prepareRun(c(), other); expect(await periodOf(may)).toEqual(['2026-05-01', '2026-05-31']);
    expect(await linesOf(may, ann)).toEqual([]); expect((await linesOf(may, bea)).length).toBe(1); expect(await flags(may)).toEqual(expect.arrayContaining([expect.stringMatching(/Already paid for May 2026/)]));
    await passPay(w, may); const june = await payMonth(w, other, '2026-06-15'); expect((await linesOf(june, ann)).map((l) => l.name)).toEqual(['Salary']); expect((await linesOf(june, ann))[0].amount).toBe(216_667);
    await soundBooks(w);
  });
});

describe('a pay day added after payroll began', () => {
  beforeEach(async () => { w = await world({ today: '2026-04-20' }); await employ('2026-04-06'); old = await saveSchedule(c(), { name: 'Monthly staff', frequency: 'month', anchor: null, payDay: 28, inArrears: false }); });
  it('starts with the first person who is paid on it', async () => {
    await add('Ann', old); await payMonth(w, old, '2026-04-20'); w.at('2026-10-05'); other = await weekly('Weekly', '2026-10-05');
    // Nobody is paid on it yet, so there is nothing to work out.
    const next = async () => (await ahead(c())).find((a) => a.schedule.id === other);
    expect(await next()).toBeUndefined(); await expect(prepareRun(c(), other)).rejects.toThrow('Nobody on Weekly has any pay due.');
    const bob = await addStaff(w, other, 'Bob', { details: { startedOn: '2026-10-05' }, pay: { from: '2026-10-05', amount: 2_600_000 } });
    expect(await next()).toMatchObject({ people: 1, period: { start: '2026-10-05', end: '2026-10-11', pays: '2026-10-16' } });
    const [s, e] = [(await schedules(c())).find((x) => x.id === other)!, await theEmployer(c())];
    expect([await expected(c(), s, e, '2026-10-15'), await expected(c(), s, e, '2026-10-31')]).toEqual([null, '2026-10-16']);
    const { id: run } = await prepareRun(c(), other); expect(await periodOf(run)).toEqual(['2026-10-05', '2026-10-11']); expect(await pays(run, bob)).toEqual([['Salary', 50_000]]);
  });
  it('is worked out by itself in time', async () => {
    w.at('2026-10-05'); other = await weekly('Weekly', '2026-10-05'); await addStaff(w, other, 'Bob', { details: { startedOn: '2026-10-05' }, pay: { from: '2026-10-05', amount: 2_600_000 } });
    w.at('2026-10-12'); expect(await preparePay(w.as('system'))).toBe(1); expect(await w.db.q('select starts_on from pay_runs where schedule_id = $1', [other])).toEqual([{ starts_on: '2026-10-05' }]);
  });
  it('goes on after a time with nobody on it', async () => {
    const ann = await add('Ann', old); await payMonth(w, old, '2026-04-20'); await setLeaving(c(), ann, '2026-04-30');
    // Something owed to somebody who has left isn't held up by months in which nobody was paid.
    w.at('2026-07-10'); const extra = await prepareExtra(c(), { scheduleId: old, payDay: '2026-07-15', employeeIds: [ann] }); await cancelPay(c(), extra.id);
    w.at('2026-09-01'); await addStaff(w, old, 'Bob', { details: { startedOn: '2026-09-01' }, pay: { from: '2026-09-01' } });
    w.at('2026-09-15'); const { id: run } = await prepareRun(c(), old); expect(await periodOf(run)).toEqual(['2026-09-01', '2026-09-30']);
  });
});

describe('whatever the weeks', () => {
  const e: Employer = { scheme: null, occupational: false, wait: 0, reenrol: null };
  const someone = (works: number[]): Person => ({ id: 'p', number: '1', name: 'A B', born: '1990-01-01', started: '2026-04-06', paidFrom: '2026-04-06', left: null, nino: 'AB123456C', payee: '401234 12345678', bankOn: null, bankBy: null, code: '1257L', week1: false, taxFrom: '2026-04-06', niBasis: 'standard', niUntil: null, apprenticeFrom: null, directorFrom: null, directorTo: null, directorWay: 'yearly', plan: null, postgrad: false, earlier: null, pension: 'none', pensionFrom: null, pensionLeft: null, refund: false, pensionEmployee: null, pensionEmployer: null, items: [], orders: [], absences: [], before: null, past: [],
    // Each day they work is worth £100, so that shares come out whole.
    pay: [{ from: '2026-04-06', basis: 'salary', amount: works.length * 10_000 * 52, hours: 37.5, works, departmentId: null, fundId: null }] });
  it('adds up to the days they worked, for every pair of weeks and every number of days', () => {
    let seed = 7; const pick = (n: number): number => { seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648; return Math.floor((seed / 2_147_483_648) * n); };
    for (let turn = 0; turn < 120; turn++) {
      const f = (['week', 'fortnight', 'four_weeks'] as const)[pick(3)], len = { week: 7, fortnight: 14, four_weeks: 28 }[f], at = (): Schedule => ({ frequency: f, anchor: addDays('2026-04-06', pick(len)), pay_day: 5 }), works = [0, 1, 2, 3, 4, 5, 6].filter(() => pick(3) > 0);
      if (!works.length) continue;
      const p = someone(works), past: Past[] = []; let gross = 0, to: Day = '2026-04-05';
      // Three sets of pay days, one after the other, each for a few periods.
      for (const s of [at(), at(), at()]) {
        let k = periodOn(s, addDays(to, 1));
        for (let i = 0; i < 1 + pick(3); i++, k = nextPeriod(s, k)) {
          const b = build({ ...p, past: [...past] }, { kind: 'regular', schedule: s, period: k, y: YEARS[2027] }, e, []); gross += b.slip.gross; to = k.end > to ? k.end : to;
          past.push({ year: 2027, pays: k.pays, start: k.start, end: k.end, regular: true, code: b.code, letter: b.letter, payee: p.payee, gross: b.slip.gross, taxable: b.slip.taxable, niable: b.slip.niable, tax: b.slip.tax.tax, student: 0, postgrad: 0, nic: b.slip.ni, pension: { employee: 0, employer: 0, given: 0 }, lines: b.lines.map((l) => ({ key: l.key, kind: l.kind, amount: l.amount, quantity: l.quantity ?? null, itemId: null, absenceId: null, byHand: false })), attachable: b.slip.attachable, orders: [] });
        }
      }
      expect({ turn, f, works, gross }).toEqual({ turn, f, works, gross: workDays(works, '2026-04-06', to) * 10_000 }); expect(daysBetween('2026-04-06', to)).toBeGreaterThan(0);
    }
  });
});
