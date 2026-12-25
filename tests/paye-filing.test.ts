import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { World, world } from './world';
import { addStaff, openTasks, passPay, payMonth, soundBooks, startPayroll } from './payroll-world';
import { settings, standIns } from './stand-in';
import { at, every, inner, readXml, words, wordsAt } from '@/server/connect/xml';
import { dropAbsence, person, recordAbsence, saveDetails, saveEmployer, setLeaving } from '@/server/domain/employees';
import { chase, isLost, online, sayHad } from '@/server/domain/online';
import { asSent, findOut, monthAsSent, payeFilings, placesOf, runTold, sendNotice, sendReports, toTell, toldElsewhere } from '@/server/domain/paye-filing';
import { cancelPay, payOnce, prepareExtra, prepareRun, typeHours, typeLine } from '@/server/domain/payroll';
import { type Day, dayOf, showDate } from '@/lib/dates';

const SIGN = { user: '1234 5678 9012', password: 'a & b <c>', wait: 5 };
let near: Awaited<ReturnType<typeof standIns>>, back: () => void;
beforeAll(async () => { near = await standIns({ hmrc_online: { taken: [] } }, '2026-12-01'); back = settings({ NEWBOOKS_STAND_IN: near.url }); });
afterAll(async () => {
  back(); await near.close();
  // `npm run check:hmrc` puts what was really sent through HMRC's own rules, as they were on the day it went.
  if (process.env.KEEP_MESSAGES) kept.forEach((m, i) => writeFileSync(join(process.env.KEEP_MESSAGES!, `sent-${m.day}-${String(i + 1).padStart(3, '0')}.xml`), m.xml));
});

const kept: { day: Day; xml: string }[] = [];
async function keeping<T>(w: World, going: () => Promise<T>): Promise<T> {
  const from = near.seen.length, day = w.as('accountant').today;
  try { return await going(); } finally { for (const s of near.seen.slice(from)) if (s.body.includes('<Qualifier>request</Qualifier><Function>submit</Function>')) kept.push({ day, xml: s.body }); }
}
const send = (w: World, late = {}) => keeping(w, () => sendReports(w.as('accountant'), { ...SIGN, late })), notice = (w: World, o: { months: number } | { ceased: Day }) => keeping(w, () => sendNotice(w.as('accountant'), { ...SIGN, ...o }));
const people = (body: string) => every(readXml(body), 'Employee').map((e) => ({ xml: e, name: `${every(at(e, 'EmployeeDetails/Name'), 'Fore').map(words).join(' ')} ${wordsAt(e, 'EmployeeDetails/Name/Sur')}`, get: (p: string) => wordsAt(at(e, 'Employment'), p), ni: inner(at(e, 'Employment'), 'NIlettersAndValues').map((n) => Object.fromEntries(inner(n, '*').map((k) => [k.name, words(k)]))) }));
const last = async (w: World, kind: 'fps' | 'eps' = 'fps') => (await payeFilings(w.as('accountant'))).filter((f) => f.kind === kind)[0];
/** What a pay run's page says about HMRC. Reports go and are answered on the day the tests run. */
const told = async (w: World, id: string) => { const r = await runTold(w.as('accountant'), (await w.db.q('select id, status, pay_day from pay_runs where id = $1', [id]))[0]); return r && [r.ok, r.says.replace(showDate(dayOf(new Date().toISOString())), 'the day it was sent'), r.sent.map((f) => f.status)]; };
const titles = async (w: World) => { const t = (await toTell(w.as('accountant')))!; return [...t.reports.map((r) => r.title), ...t.months.map((m) => m.title)]; };

describe('one pay day', () => {
  let w: World, monthly: string, run: string, amira: string, ahead: Record<string, string>;
  beforeAll(async () => {
    w = await world({ today: '2026-11-20' }); monthly = await startPayroll(w, '2026-11-01');
    amira = await addStaff(w, monthly, 'Amira', { details: { startedOn: '2026-11-02', nino: 'AB123456C' }, tax: { from: 'p45', code: '1257L', earlier: { year: 2027, pay: 1_000_000, tax: 100_000 } } as any });
    await addStaff(w, monthly, 'Ben', { details: { gender: 'M' }, tax: { from: 'code', code: 'S1257L', plan: '2' } as any });
  });
  it('puts telling HMRC on somebody\'s list as soon as pay is approved', async () => {
    expect(await titles(w)).toEqual([]);
    run = await payMonth(w, monthly, '2026-11-20');
    expect(await openTasks(w, 'tell_hmrc')).toMatchObject([{ title: 'Tell HMRC about pay on 28 Nov 2026', entity_id: run, due_on: '2026-11-28' }]);
    expect((await toTell(w.as('accountant')))!.reports).toMatchObject([{ title: 'report of pay on 28 Nov 2026', lacks: [], cannot: null, notes: [], final: null }]);
    expect(await told(w, run)).toEqual([false, 'HMRC has to be told about it by 28 Nov 2026.', []]);
  });
  it('shows a report before it goes exactly as it then goes', async () => {
    const t = (await toTell(w.as('accountant')))!, before = [...t.reports.map((r) => asSent(w.as('accountant'), t.employer, r)!), ...t.months.map((m) => monthAsSent(w.as('accountant'), t.employer, m)!)];
    ahead = Object.fromEntries(before.map((x) => [x.includes('FullPaymentSubmission') ? 'fps' : 'eps', x]));
    expect(Object.keys(ahead)).toEqual(['fps', 'eps']);
  });
  it('sends what the payslips say', async () => {
    const r = await send(w), [f] = r.filings.filter((x) => x.kind === 'fps');
    expect(r.stopped).toBeNull();
    expect(f).toMatchObject({ status: 'accepted', practice: false, test: true, elsewhere: false, problem: null });
    const [a, b] = people(f.body), slips = await w.db.q('select e.first_names, s.* from payslips s join employees e on e.id = s.employee_id where s.run_id = $1 order by e.first_names', [run]), pounds = (p: number) => `${Math.floor(p / 100)}.${String(p % 100).padStart(2, '0')}`;
    expect([a.name, b.name]).toEqual(['Amira Tester', 'Ben Tester']);
    for (const [x, s] of [[a, slips[0]], [b, slips[1]]] as const) {
      expect(x.get('Payment/TaxablePay')).toBe(pounds(s.taxable)); expect(x.get('FiguresToDate/TaxablePay')).toBe(pounds(s.taxable)); expect(x.get('Payment/TaxDeductedOrRefunded')).toBe(pounds(s.tax)); expect(x.get('FiguresToDate/TotalTax')).toBe(pounds(s.tax));
      expect(x.ni).toMatchObject([{ NIletter: 'A', EmpeeContribnsInPd: pounds(s.ni_employee), EmpeeContribnsYTD: pounds(s.ni_employee), TotalEmpNICInPd: pounds(s.ni_employer), GrossEarningsForNICsInPd: pounds(s.niable), AtLELYTD: pounds(s.at_lel) }]);
      expect(x.get('Payment/PayAfterStatDedns')).toBe(pounds(s.taxable - s.tax - s.student - s.ni_employee)); expect(x.get('Payment/PmtDate')).toBe('2026-11-28'); expect(x.get('Payment/MonthNo')).toBe('8'); expect(x.get('Payment/LateReason')).toBeNull();
    }
    // Somebody new has a first day and a statement. Somebody who was here before payroll moved doesn't.
    expect(a.get('Starter/StartDate')).toBe('2026-11-02'); expect(a.get('Starter/StartDec')).toBe('B'); expect(b.get('Starter/StartDate')).toBeNull();
    expect(at(b.xml, 'Employment/Payment/TaxCode')!.attrs).toEqual({ TaxRegime: 'S' }); expect(at(b.xml, 'Employment/Payment/StudentLoanRecovered')!.attrs).toEqual({ PlanType: '02' });
    expect(await openTasks(w, 'tell_hmrc')).toEqual([]);
    for (const x of r.filings) expect(x.body).toBe(ahead[x.kind]);
    expect(await told(w, run)).toEqual([true, 'HMRC has been told. The report was accepted on the day it was sent.', ['accepted']]);
    expect(await placesOf(w.as('accountant'), f.id)).toEqual(slips.map((s, i) => ({ place: i + 1, employee_id: s.employee_id, slip_id: s.id })));
  });
  it('keeps the sign-in nowhere', async () => {
    const all = JSON.stringify([await w.db.q('select * from filings'), await w.db.q('select * from outside_calls'), await w.db.q('select * from audit_log')]);
    expect(near.seen.some((s) => s.body.includes('a &amp; b &lt;c&gt;'))).toBe(true);
    for (const x of ['a & b', 'a &amp; b', '123456789012']) expect(all).not.toContain(x);
  });
  it('claims Employment Allowance once, with the month', async () => {
    const e = await last(w, 'eps');
    expect(e).toMatchObject({ title: 'summary for 6 Nov 2026 to 5 Dec 2026', status: 'accepted', said: { allowance: true, nobody: false, recovered: null, levy: null, final: null } });
    expect(await titles(w)).toEqual([]);
    expect((await send(w)).filings).toEqual([]);
  });
  it('clears its answers away at HMRC', async () => { expect(near.state.hmrc_online.taken).toEqual([]); expect(await w.db.q("select 1 from filings where follow->>'clear' = 'true'")).toEqual([]); });
  it('says what somebody has to enter first, and holds only that report', async () => {
    await w.db.q('update employees set gender = null, address = null, nino = null where id = $1', [amira]);
    const december = await payMonth(w, monthly, '2026-12-18');
    expect((await toTell(w.as('accountant')))!.reports).toMatchObject([{ lacks: [{ who: amira, where: 'details', text: 'Enter Amira Tester\'s sex as HMRC has it.' }, { who: amira, text: expect.stringContaining('two lines') }] }]);
    expect((await send(w)).filings).toEqual([]);
    expect(await openTasks(w, 'tell_hmrc')).toMatchObject([{ entity_id: december }]);
    await w.db.q("update employees set gender = 'F', address = '1 High Street\nLeeds', nino = 'AB123456C' where id = $1", [amira]);
    const [f] = (await send(w)).filings, [a] = people(f.body);
    expect(f.status).toBe('accepted');
    // The year so far carries on, and what is only said once isn't said again.
    expect(+a.get('FiguresToDate/TaxablePay')!).toBeGreaterThan(+a.get('Payment/TaxablePay')!); expect(a.get('Starter/StartDate')).toBeNull();
  });
});

describe('what goes wrong on the way', () => {
  let w: World, monthly: string, run: string;
  const state = () => near.state.hmrc_online;
  beforeAll(async () => { w = await world({ today: '2026-11-20' }); monthly = await startPayroll(w, '2026-11-01', { allowance: false }); await addStaff(w, monthly, 'Amira'); await addStaff(w, monthly, 'Ben'); run = await payMonth(w, monthly, '2026-11-20'); });
  it('stops when HMRC doesn\'t know the sign-in, and can go again', async () => {
    const r = await sendReports(w.as('accountant'), { ...SIGN, password: 'wrong' });
    expect(r.stopped).toContain('didn\'t accept that user ID and password'); expect(r.filings).toMatchObject([{ status: 'refused' }]);
    expect((await openTasks(w, 'tell_hmrc'))[0].detail).toContain('The last try didn\'t work.');
    expect((await toTell(w.as('accountant')))!.failed.get(run)).toMatchObject({ status: 'refused', problem: expect.stringContaining('didn\'t accept that user ID') });
    await expect(sendReports(w.as('accountant'), { user: '', password: '' })).rejects.toThrow('Enter the user ID and password');
  });
  it('says who HMRC refused it for', async () => {
    state().next = 'refused';
    const { filings: [f], stopped } = await send(w);
    expect(stopped).toBeNull();
    expect(f).toMatchObject({ status: 'refused', problem: 'HMRC refused it. Amira Tester: The National Insurance number does not match the name and date of birth.' });
    expect(f.answer.faults).toMatchObject([{ number: 7848, who: 'Amira Tester' }]);
    expect(await openTasks(w, 'tell_hmrc')).toMatchObject([{ entity_id: run, detail: expect.stringContaining('Amira Tester') }]);
    expect(await told(w, run)).toEqual([false, 'HMRC refused the last report. HMRC has to be told about it by 28 Nov 2026.', ['refused']]);
  });
  it('never sends twice when the answer is lost', async () => {
    state().next = 'lost';
    const r = await send(w), [f] = r.filings;
    expect(f).toMatchObject({ status: 'unknown', receipt: null }); expect(r.stopped).toBe(f.problem);
    expect(await titles(w)).toEqual([]); expect((await toTell(w.as('accountant')))!.lost).toHaveLength(1);
    expect(await openTasks(w, 'tell_hmrc')).toMatchObject([{ title: 'Find out whether HMRC has the report of pay on 28 Nov 2026' }]);
    expect(await told(w, run)).toEqual([false, 'A report was sent on the day it was sent, and HMRC never answered.', ['refused', 'unknown']]);
    // Signing in again finds it in HMRC's list, with its answer.
    const before = near.seen.length, again = await send(w);
    expect(again.filings).toEqual([]);
    expect(near.seen.slice(before).filter((s) => s.body.includes('<Qualifier>request</Qualifier><Function>submit</Function>'))).toEqual([]);
    expect(await online(w.as('accountant'), f.id)).toMatchObject({ status: 'accepted' }); expect(await openTasks(w, 'tell_hmrc')).toEqual([]); expect(state().taken).toEqual([]);
  });
  it('sends again what never arrived', async () => {
    const december = await payMonth(w, monthly, '2026-12-18');
    state().next = 'never';
    expect((await send(w)).filings).toMatchObject([{ status: 'unknown' }]);
    const r = await send(w);
    expect(r.filings).toMatchObject([{ status: 'accepted', entity_id: december }]);
    // The try that got nowhere stays on file, but isn't in the list of what HMRC has had.
    const all = await payeFilings(w.as('accountant')), tries = await w.db.q('select id, status, problem from filings where entity_id = $1 order by sent_at, id', [december]);
    expect(all.filter((f) => f.entity_id === december).map((f) => f.status)).toEqual(['accepted']); expect(tries.map((f) => [f.status, f.problem])).toEqual([['refused', 'It never reached HMRC, so it can be sent again.'], ['accepted', null]]);
    expect(await payeFilings(w.as('accountant'), [tries[0].id])).toMatchObject([{ status: 'refused' }]); expect(await told(w, december)).toEqual([true, 'HMRC has been told. The report was accepted on the day it was sent.', ['accepted']]);
  });
  it('goes on asking when HMRC is slow, without anybody signed in', async () => {
    const january = await payMonth(w, monthly, '2027-01-20');
    state().next = 'slow';
    const [f] = (await sendReports(w.as('accountant'), { ...SIGN, wait: 0 })).filings;
    expect(f).toMatchObject({ status: 'waiting', entity_id: january }); expect(isLost(f)).toBe(false);
    expect(await titles(w)).toEqual([]); expect((await toTell(w.as('accountant')))!.waiting).toHaveLength(1);
    expect(await told(w, january)).toEqual([false, 'A report was sent on the day it was sent. HMRC hasn\'t answered yet.', ['waiting']]);
    state().taken[0].wait = 0;
    await chase(w.as('system'));
    expect(await online(w.as('accountant'), f.id)).toMatchObject({ status: 'accepted' });
  });
  it('doesn\'t send the same thing for two people at once', async () => {
    const february = await payMonth(w, monthly, '2027-02-18');
    const [a, b] = await Promise.all([send(w), sendReports(w.as('manager'), SIGN)]);
    expect([...a.filings, ...b.filings]).toMatchObject([{ status: 'accepted', entity_id: february }]);
  });
  it('lets somebody say what HMRC told them, when NewBooks can\'t find out', async () => {
    const march = await payMonth(w, monthly, '2027-03-18');
    // Asking HMRC what it has needs the sign-in, but sends nothing.
    state().next = 'never'; await send(w);
    const before = near.seen.length;
    expect(await findOut(w.as('accountant'), SIGN)).toMatchObject([{ status: 'refused', entity_id: march, problem: 'It never reached HMRC, so it can be sent again.' }]);
    expect(near.seen.slice(before).map((s) => /<Function>(\w+)<\/Function>/.exec(s.body)?.[1])).toEqual(['list']);
    state().next = 'odd';
    const [f] = (await send(w)).filings;
    expect(f.status).toBe('unknown');
    await sayHad(w.as('accountant'), f.id, false);
    expect(await online(w.as('accountant'), f.id)).toMatchObject({ status: 'refused', answer: { byHand: true } });
    expect(await openTasks(w, 'tell_hmrc')).toMatchObject([{ entity_id: march }]);
    // March is the last pay of the tax year, and its report says so.
    const [g] = (await send(w)).filings;
    expect(g).toMatchObject({ status: 'accepted', said: { final: { year: true } } }); expect(g.body).toContain('<FinalSubmission><ForYear>yes</ForYear></FinalSubmission>');
    await expect(sayHad(w.as('accountant'), g.id, true)).rejects.toThrow('HMRC has answered');
  });
  it('is only for whoever runs payroll', async () => {
    await expect(sendReports(w.as('assistant'), SIGN)).rejects.toThrow(); await expect(toTell(w.as('assistant'))).rejects.toThrow(); expect(await toTell(w.as('auditor'))).not.toBeNull(); await expect(sendReports(w.as('auditor'), SIGN)).rejects.toThrow();
  });
});

const dropAbsenceOf = async (w: World, id: string) => { for (const a of await w.db.q('select id from absences where employee_id = $1', [id])) await dropAbsence(w.as('accountant'), a.id); };
const details = async (w: World, id: string, over: object) => { const { row: p } = await person(w.as('accountant'), id); await saveDetails(w.as('accountant'), id, { firstNames: p.first_names, lastName: p.last_name, title: p.title, nino: p.nino, born: p.born, gender: p.gender, address: p.address, postcode: p.postcode, scheduleId: p.schedule_id, startedOn: p.started_on, ...over } as any); };

describe('putting right what HMRC has', () => {
  let w: World, monthly: string, first: string, ids: Record<string, string>;
  const find = async (body: string, name: string) => people(body).find((p) => p.name.startsWith(name));
  beforeAll(async () => {
    w = await world({ today: '2026-11-20' }); monthly = await startPayroll(w, '2026-11-01', { allowance: false });
    ids = { Amira: await addStaff(w, monthly, 'Amira'), Ben: await addStaff(w, monthly, 'Ben', { details: { gender: 'M' } }), Cara: await addStaff(w, monthly, 'Cara') };
    first = await payMonth(w, monthly, '2026-11-18'); await send(w);
  });
  it('tells HMRC nothing when a cancelled run is done again with the same pay', async () => {
    await cancelPay(w.as('manager'), first, 'A test');
    expect((await toTell(w.as('accountant')))!.reports).toMatchObject([{ title: 'report taking back pay on 28 Nov 2026' }]);
    expect(await told(w, first)).toEqual([false, 'HMRC was told about it before it was cancelled, and still has to be told that it was.', ['accepted']]);
    const { id } = await prepareRun(w.as('accountant'), monthly);
    // The new run is for the same day, so its report puts both right.
    expect(await toTell(w.as('accountant'))).toMatchObject({ reports: [], waits: [{ text: expect.stringContaining('its report will put both right') }] });
    await passPay(w, id);
    const t = (await toTell(w.as('accountant')))!;
    expect(t.reports).toEqual([]); expect([...t.same].map(([k, r]) => [k, r.id])).toEqual([[id, first]]);
    expect(await told(w, id)).toEqual([true, 'HMRC had the same figures from PYR-00001, which was cancelled.', []]); expect(await told(w, first)).toEqual([true, 'The run that replaced it has the same figures, so HMRC has nothing to change.', ['accepted']]);
    await cancelPay(w.as('manager'), id, 'A test');
  });
  it('sends only the difference, for only the people it touches', async () => {
    const { id } = await prepareRun(w.as('accountant'), monthly);
    await typeLine(w.as('accountant'), { runId: id, employeeId: ids.Ben, kind: 'bonus', name: 'Bonus', amount: 50_000 });
    await passPay(w, id);
    expect(await openTasks(w, 'tell_hmrc')).toMatchObject([{ title: 'Correct what HMRC has for pay on 28 Nov 2026', entity_id: id }]);
    const [f] = (await send(w)).filings, all = people(f.body), [b] = all, [s] = await w.db.q('select * from payslips where run_id = $1 and employee_id = $2', [id, ids.Ben]);
    expect(f).toMatchObject({ status: 'accepted', title: 'corrected report of pay on 28 Nov 2026' }); expect(all).toHaveLength(1);
    expect(b.get('Payment/TaxablePay')).toBe('500.00'); expect(b.get('FiguresToDate/TaxablePay')).toBe('3500.00'); expect(b.get('Payment/LateReason')).toBe('H'); expect(b.get('Payment/PmtDate')).toBe('2026-11-28');
    expect(b.ni).toMatchObject([{ GrossEarningsForNICsInPd: '500.00', GrossEarningsForNICsYTD: '3500.00', EmpeeContribnsYTD: (s.ni_employee / 100).toFixed(2) }]);
    first = id;
  });
  it('takes back a run that is cancelled for good, with everybody as HMRC had them', async () => {
    await cancelPay(w.as('manager'), first, 'Nobody is being paid after all');
    const [f] = (await send(w)).filings, all = people(f.body);
    expect(await told(w, first)).toEqual([true, 'HMRC knows that it was cancelled. The report was accepted on the day it was sent.', ['accepted', 'accepted']]);
    expect(f).toMatchObject({ status: 'accepted', title: 'report taking back pay on 28 Nov 2026' }); expect(all.map((p) => [p.name, p.get('Payment/TaxablePay'), p.get('FiguresToDate/TaxablePay')])).toEqual([['Amira Tester', '-3000.00', '0.00'], ['Ben Tester', '-3500.00', '0.00'], ['Cara Tester', '-3000.00', '0.00']]);
    expect(all[0].ni).toMatchObject([{ NIletter: 'A', GrossEarningsForNICsInPd: '-3000.00', GrossEarningsForNICsYTD: '0.00', AtLELYTD: '0.00' }]);
    expect(await titles(w)).toEqual([]);
  });
  it('starts again from nothing afterwards, and says when an accountant sends it for them', async () => {
    first = await payMonth(w, monthly, '2026-11-20');
    const [f] = (await keeping(w, () => sendReports(w.as('practice'), SIGN))).filings, sender = (x: string) => words(every(readXml(x), 'Sender')[0]);
    expect([sender(f.body), sender((await payeFilings(w.as('accountant'))).at(-1)!.body)]).toEqual(['Agent', 'Employer']);
    expect(f.title).toBe('report of pay on 28 Nov 2026'); expect(people(f.body).map((p) => [p.get('Payment/TaxablePay'), p.get('Payment/LateReason')])).toEqual([['3000.00', null], ['3000.00', null], ['3000.00', null]]);
  });
  it('changes one of somebody\'s details at a time', async () => {
    await details(w, ids.Cara, { lastName: 'Married', born: '1985-06-05' });
    await payMonth(w, monthly, '2026-12-18');
    const t = (await toTell(w.as('accountant')))!;
    expect(t.reports[0].notes).toEqual(['Cara Married\'s date of birth has changed too. HMRC takes one change at a time, so that goes with the next report.']);
    const c = (await find((await send(w)).filings[0].body, 'Cara'))!;
    expect(c.name).toBe('Cara Married'); expect(wordsAt(c.xml, 'EmployeeDetails/BirthDate')).toBe('1985-05-05');
    await payMonth(w, monthly, '2027-01-18');
    const d = (await find((await send(w)).filings[0].body, 'Cara'))!;
    expect(wordsAt(d.xml, 'EmployeeDetails/BirthDate')).toBe('1985-06-05');
  });
  it('gives the reason somebody chose when a report is late', async () => {
    const run = await payMonth(w, monthly, '2027-02-18');
    w.at('2027-03-02');
    const [f] = (await send(w, { [`1.${run}.2027`]: 'G' })).filings;
    expect(people(f.body).map((p) => p.get('Payment/LateReason'))).toEqual(['G', 'G', 'G']); expect(f.said.late).toBe('G');
  });
  it('only puts the totals right once the tax year has ended', async () => {
    const run = await payMonth(w, monthly, '2027-03-18'), [f] = (await send(w)).filings;
    expect(f.said.final).toEqual({ year: true });
    w.at('2027-04-08'); await cancelPay(w.as('manager'), run, 'A test');
    const { id } = await prepareRun(w.as('accountant'), monthly);
    await typeLine(w.as('accountant'), { runId: id, employeeId: ids.Ben, kind: 'bonus', name: 'Bonus', amount: 10_000 }); await passPay(w, id);
    const [g] = (await send(w)).filings.filter((x) => x.kind === 'fps'), [b] = people(g.body);
    expect(b.get('Payment/TaxablePay')).toBe('0.00'); expect(b.get('FiguresToDate/TaxablePay')).toBe('15100.00'); expect(b.get('Payment/LateReason')).toBe('H'); expect(g.body).not.toContain('FinalSubmission');
  });
});

describe('people who leave', () => {
  let w: World, monthly: string, ids: Record<string, string>;
  const about = async (name: string) => people((await last(w)).body).find((p) => p.name.startsWith(name)) ?? null;
  beforeAll(async () => {
    w = await world({ today: '2026-11-20' }); monthly = await startPayroll(w, '2026-11-01', { allowance: false }); ids = {};
    for (const n of ['Amira', 'Ben', 'Cara', 'Dan']) ids[n] = await addStaff(w, monthly, n);
    await payMonth(w, monthly, '2026-11-18'); await send(w);
  });
  it('gives the last day with the last pay', async () => {
    await setLeaving(w.as('accountant'), ids.Amira, '2026-12-11');
    await payMonth(w, monthly, '2026-12-18'); await send(w);
    expect((await about('Amira'))!.get('LeavingDate')).toBe('2026-12-11'); expect((await about('Ben'))!.get('LeavingDate')).toBeNull();
  });
  it('tells HMRC with the next pay day when somebody\'s leaving came to light late', async () => {
    w.at('2027-01-05'); await setLeaving(w.as('accountant'), ids.Ben, '2026-12-31');
    expect((await toTell(w.as('accountant')))!.waits).toMatchObject([{ text: 'Ben Tester left on 31 Dec 2026. The report of pay on 28 Jan 2027 will tell HMRC.' }]);
    await payMonth(w, monthly, '2027-01-18'); await send(w);
    const b = (await about('Ben'))!;
    expect([b.get('LeavingDate'), b.get('Payment/TaxablePay'), b.get('FiguresToDate/TaxablePay'), b.get('Payment/PmtDate'), b.get('Payment/LateReason'), b.get('Payment/PmtAfterLeaving')]).toEqual(['2026-12-31', '0.00', '6000.00', '2027-01-28', null, null]);
    expect(b.ni).toMatchObject([{ GrossEarningsForNICsInPd: '0.00', GrossEarningsForNICsYTD: '6000.00' }]); expect(await about('Amira')).toBeNull();
  });
  it('never sends a different last day afterwards', async () => {
    await setLeaving(w.as('accountant'), ids.Ben, '2026-12-30');
    expect(await titles(w)).toEqual([]);
  });
  it('marks pay after leaving, and only changes the totals for the second and later ones', async () => {
    const extra = async (day: Day, amount: number) => { w.at(day); const { id } = await prepareExtra(w.as('accountant'), { scheduleId: monthly, payDay: day, employeeIds: [ids.Amira] }); await typeLine(w.as('accountant'), { runId: id, employeeId: ids.Amira, kind: 'bonus', name: 'Bonus', amount }); await passPay(w, id); await send(w); return (await about('Amira'))!; };
    const a = await extra('2027-02-02', 20_000);
    expect([a.get('LeavingDate'), a.get('Payment/PmtAfterLeaving'), a.get('Payment/LateReason'), a.get('Payment/TaxablePay'), a.get('Payment/TaxCode'), at(a.xml, 'Employment/Payment/TaxCode')!.attrs.BasisNonCumulative]).toEqual(['2026-12-11', 'yes', null, '200.00', '0T', 'yes']);
    const b = await extra('2027-02-09', 30_000);
    expect([b.get('LeavingDate'), b.get('Payment/PmtAfterLeaving'), b.get('Payment/LateReason'), b.get('Payment/TaxablePay')]).toEqual(['2026-12-11', 'yes', 'H', '0.00']); expect(+b.get('FiguresToDate/TaxablePay')! - +a.get('FiguresToDate/TaxablePay')!).toBe(300);
  });
  it('makes a report of its own when no pay day is coming, once they have gone', async () => {
    await payMonth(w, monthly, '2027-02-18'); await send(w);
    for (const n of ['Cara', 'Dan']) await setLeaving(w.as('accountant'), ids[n], '2027-02-28');
    expect(await titles(w)).toEqual([]); expect((await toTell(w.as('accountant')))!.waits.map((x) => x.text)).toEqual(['Cara Tester leaves on 28 Feb 2027. HMRC can be told once that day has come.', 'Dan Tester leaves on 28 Feb 2027. HMRC can be told once that day has come.']);
    w.at('2027-03-01');
    expect(await titles(w)).toEqual(['report of people leaving']);
    await send(w);
    const c = (await about('Cara'))!;
    expect([c.get('LeavingDate'), c.get('Payment/PmtDate'), c.get('Payment/LateReason'), c.get('Payment/TaxablePay'), c.get('FiguresToDate/TaxablePay')]).toEqual(['2027-02-28', '2027-02-28', 'H', '0.00', '12000.00']); expect(await about('Dan')).not.toBeNull();
    expect(await titles(w)).toEqual([]);
  });
  it('tells HMRC that there are no more employees, once everybody\'s last day is known', async () => {
    const ed = await addStaff(w, monthly, 'Ed', { details: { startedOn: '2027-03-01' }, tax: { from: 'checklist', statement: 'B' } as any });
    await expect(notice(w, { ceased: '2027-03-01' })).rejects.toThrow('Ed Tester still works here. Enter their last day first.');
    await setLeaving(w.as('accountant'), ed, '2027-03-01');
    await expect(notice(w, { ceased: '2027-03-02' })).rejects.toThrow('can\'t be in the future');
    await payMonth(w, monthly, '2027-03-18');
    await expect(notice(w, { ceased: '2027-03-01' })).rejects.toThrow('Send the reports that are due first');
    // Nobody is left to be paid, so that report is the year's last.
    expect((await send(w)).filings.at(-1)).toMatchObject({ status: 'accepted', said: { final: { year: true } } });
    const f = await notice(w, { ceased: '2027-03-01' });
    expect(f).toMatchObject({ status: 'accepted', title: 'notice that you have stopped employing people', said: { final: { ceased: '2027-03-01' }, nobody: false } }); expect(f.body).toContain('<BecauseSchemeCeased>yes</BecauseSchemeCeased><DateSchemeCeased>2027-03-01</DateSchemeCeased>');
    w.at('2027-04-20'); expect(await titles(w)).toEqual([]);
  });
});

describe('a tax month', () => {
  const eps = async (w: World) => { const f = await last(w, 'eps'), x = readXml(f.body), b = every(x, 'EmployerPaymentSummary')[0]; return { f, get: (p: string) => wordsAt(b, p), has: (p: string) => !!at(b, p) }; };
  it('says that nobody was paid, only once the month is over', async () => {
    const w = await world({ today: '2026-11-20' }), monthly = await startPayroll(w, '2026-10-20', { allowance: false });
    expect(await titles(w)).toEqual([]);
    w.at('2026-12-05'); expect(await titles(w)).toEqual([]);
    w.at('2026-12-06'); expect(await titles(w)).toEqual(['summary for 6 Nov 2026 to 5 Dec 2026']);
    await send(w);
    const { f, get } = await eps(w);
    expect(f).toMatchObject({ status: 'accepted', said: { nobody: true, allowance: null, recovered: null, levy: null, final: null } }); expect([get('NoPaymentForPeriod'), get('NoPaymentDates/From'), get('NoPaymentDates/To')]).toEqual(['yes', '2026-11-06', '2026-12-05']);
    expect(await titles(w)).toEqual([]);
    // Told beforehand, whole months go by without anything to send.
    const n = await notice(w, { months: 2 }), e = await eps(w);
    expect(n).toMatchObject({ status: 'accepted', title: 'notice that nobody will be paid until 5 Mar 2027' }); expect([e.get('PeriodOfInactivity/From'), e.get('PeriodOfInactivity/To'), e.get('NoPaymentDates/To')]).toEqual(['2027-01-06', '2027-03-05', '2027-01-05']);
    w.at('2027-03-05'); expect(await titles(w)).toEqual([]);
    await addStaff(w, monthly, 'Amira', { details: { startedOn: '2027-03-10' } });
    await expect(notice(w, { months: 2 })).rejects.toThrow('There are people to pay on 28 Mar 2027');
    await expect(notice(w, { months: 13 })).rejects.toThrow('between 1 and 12');
  });
  it('waits for a pay run that is still open, and says which', async () => {
    const w = await world({ today: '2026-11-20' }), monthly = await startPayroll(w, '2026-11-01', { allowance: false });
    await addStaff(w, monthly, 'Amira');
    w.at('2026-12-07'); expect(await toTell(w.as('accountant'))).toMatchObject({ months: [], wait: 'Nobody has been paid for 28 Nov 2026 yet, so the summary for 6 Nov 2026 to 5 Dec 2026 has to wait.' });
    const { id } = await prepareRun(w.as('accountant'), monthly);
    expect((await toTell(w.as('accountant')))!.wait).toMatch(/^PYR-\d+ is still open, so the summary/);
    await passPay(w, id); expect((await toTell(w.as('accountant')))!.wait).toBeNull();
  });
  it('stops at a tax year whose rates aren\'t here, and says so', async () => {
    const w = await world({ today: '2027-03-01' }); await startPayroll(w, '2027-03-01', { allowance: false });
    w.at('2027-06-10');
    expect(await titles(w)).toEqual(['summary for 6 Mar 2027 to 5 Apr 2027']); expect((await toTell(w.as('accountant')))!.wait).toBe('NewBooks doesn\'t have HMRC\'s rates for 2027 to 2028, so it can\'t say anything about that tax year. Install the version that has them.');
    expect(await openTasks(w, 'tell_hmrc_month')).toEqual([]);
    await send(w); expect((await eps(w)).f).toMatchObject({ status: 'accepted', said: { nobody: true, final: { year: true } } }); expect(await titles(w)).toEqual([]);
  });
  it('gives the levy every month from the first that it is owed', async () => {
    // 0.5% of £1,900,000 and eight months of £3,000 a month is less than the allowance, so there is nothing to say.
    const under = await world({ today: '2026-11-20' }), one = await startPayroll(under, '2026-11-01', { allowance: false, levy: true, before: { paybill: 190_000_000 } });
    await addStaff(under, one, 'Amira'); await payMonth(under, one, '2026-11-20');
    expect(await titles(under)).toEqual(['report of pay on 28 Nov 2026']);
    // By October £4,000,000 had been paid: £20,000, less seven months at £1,250, is £11,250.
    const w = await world({ today: '2026-11-20' }), settings = { allowance: false, levy: true, before: { paybill: 400_000_000, levy: 1_125_000 } }, monthly = await startPayroll(w, '2026-11-01', settings);
    await addStaff(w, monthly, 'Amira'); const run = await payMonth(w, monthly, '2026-11-20'); await send(w);
    // £4,003,000 makes £20,015, less eight months at £1,250.
    const { f, get } = await eps(w);
    expect([get('ApprenticeshipLevy/LevyDueYTD'), get('ApprenticeshipLevy/TaxMonth'), get('ApprenticeshipLevy/AnnualAllce')]).toEqual(['10015.00', '8', '15000.00']); expect(f.status).toBe('accepted');
    expect((await w.db.q('select levy from pay_runs where id = $1', [run]))[0].levy).toBe(1_001_500 - 1_125_000);
    // Somebody who finds that they don't owe it after all tells HMRC so, and gets it back.
    await saveEmployer(w.as('accountant'), { payeOffice: '123', payeReference: 'AB456', accountsReference: '123PA00012345', startsOn: '2026-11-01', small: false, quarterly: false, bankAccountId: w.bank, eachPerson: false, ...settings, levy: false });
    const next = await payMonth(w, monthly, '2026-12-18'); await send(w);
    expect((await w.db.q('select levy from pay_runs where id = $1', [next]))[0].levy).toBe(-1_001_500); await soundBooks(w);
    const two = await eps(w); expect([two.get('ApprenticeshipLevy/LevyDueYTD'), two.get('ApprenticeshipLevy/TaxMonth')]).toEqual(['0.00', '9']); expect(await titles(w)).toEqual([]);
  });
  it('gives what was reclaimed of statutory pay, kind by kind', async () => {
    const w = await world({ today: '2026-11-20' }), monthly = await startPayroll(w, '2026-11-01', { allowance: false }), amira = await addStaff(w, monthly, 'Amira'), ben = await addStaff(w, monthly, 'Ben', { details: { gender: 'M' } });
    await recordAbsence(w.as('accountant'), amira, { kind: 'maternity', from: '2026-11-02', to: null, about: '2026-11-20', average: 60_000 });
    await recordAbsence(w.as('accountant'), ben, { kind: 'paternity', from: '2026-11-09', to: '2026-11-15', about: '2026-11-08', average: 60_000, weeks: 1 });
    const run = await payMonth(w, monthly, '2026-11-20'), [r] = await w.db.q('select recovered, compensation from pay_runs where id = $1', [run]), paid = Object.fromEntries((await w.db.q('select l.kind, sum(l.amount) as n from payslip_lines l join payslips s on s.id = l.payslip_id where s.run_id = $1 and l.kind in (\'smp\', \'spp\') group by 1', [run])).map((x: any) => [x.kind, Number(x.n)]));
    await send(w);
    const { f, get, has } = await eps(w), pence = (v: string | null) => Math.round(Number(v) * 100);
    expect(paid.smp).toBeGreaterThan(0); expect(paid.spp).toBeGreaterThan(0); expect(f.status).toBe('accepted');
    expect(get('RecoverableAmountsYTD/TaxMonth')).toBe('8'); expect(pence(get('RecoverableAmountsYTD/SMPRecovered')) + pence(get('RecoverableAmountsYTD/SPPRecovered'))).toBe(Number(r.recovered)); expect(Math.abs(pence(get('RecoverableAmountsYTD/SPPRecovered')) - Math.round(paid.spp * 0.92))).toBeLessThanOrEqual(1); expect(has('RecoverableAmountsYTD/NICCompensationOnSMP')).toBe(false); expect(has('RecoverableAmountsYTD/SAPRecovered')).toBe(false);
    // The next month carries on from it, and a run that is taken back takes its part off again.
    const december = await payMonth(w, monthly, '2026-12-18'); await send(w);
    const two = await eps(w); expect(two.get('RecoverableAmountsYTD/TaxMonth')).toBe('9'); expect(pence(two.get('RecoverableAmountsYTD/SMPRecovered'))).toBeGreaterThan(pence(get('RecoverableAmountsYTD/SMPRecovered'))); expect(two.get('RecoverableAmountsYTD/SPPRecovered')).toBe(get('RecoverableAmountsYTD/SPPRecovered'));
    await cancelPay(w.as('manager'), december, 'A test');
    const { id } = await prepareRun(w.as('accountant'), monthly); await dropAbsenceOf(w, amira); await passPay(w, id);
    await send(w);
    const three = await eps(w); expect([three.f.tax_month, three.get('RecoverableAmountsYTD/SMPRecovered')]).toEqual([9, '0.00']); expect(three.get('RecoverableAmountsYTD/SPPRecovered')).toBe(get('RecoverableAmountsYTD/SPPRecovered'));
    expect(await titles(w)).toEqual([]);
  });
  it('gives a small employer\'s compensation as well', async () => {
    const w = await world({ today: '2026-11-20' }), monthly = await startPayroll(w, '2026-11-01', { allowance: false, small: true }), amira = await addStaff(w, monthly, 'Amira');
    await recordAbsence(w.as('accountant'), amira, { kind: 'bereavement', from: '2026-11-09', to: '2026-11-22', about: '2026-11-08', average: 60_000, weeks: 2, niPostcode: 'BT1 1AA' });
    const run = await payMonth(w, monthly, '2026-11-20'), [r] = await w.db.q('select recovered, compensation from pay_runs where id = $1', [run]); await send(w);
    const { get, has } = await eps(w);
    expect([get('RecoverableAmountsYTD/SPBPRecoveredInNorthernIreland'), get('RecoverableAmountsYTD/NICCompensationOnSPBPinNorthernIreland')]).toEqual([(r.recovered / 100).toFixed(2), (r.compensation / 100).toFixed(2)]); expect(r.compensation).toBeGreaterThan(0); expect(has('RecoverableAmountsYTD/SPBPRecovered')).toBe(false);
  });
  it('stops an Employment Allowance claim, and gives back what the year has had', async () => {
    const w = await world({ today: '2026-11-20' }), monthly = await startPayroll(w, '2026-11-01', { allowance: true }), e = { payeOffice: '123', payeReference: 'AB456', accountsReference: '123PA00012345', startsOn: '2026-11-01', small: false, levy: false, quarterly: false, bankAccountId: w.bank, eachPerson: false };
    await addStaff(w, monthly, 'Amira'); const first = await payMonth(w, monthly, '2026-11-20'); await send(w);
    const [a] = await w.db.q('select allowance from pay_runs where id = $1', [first]); expect(a.allowance).toBeGreaterThan(0);
    await saveEmployer(w.as('accountant'), { ...e, allowance: false });
    const second = await payMonth(w, monthly, '2026-12-18'), [b] = await w.db.q('select allowance from pay_runs where id = $1', [second]);
    expect(b.allowance).toBe(-a.allowance); await soundBooks(w);
    await send(w);
    const { f, get } = await eps(w); expect(f.said.allowance).toBe(false); expect(get('EmpAllceInd')).toBe('no'); expect(await titles(w)).toEqual([]);
  });
  it('says the year is finished when nobody was paid at the end of it', async () => {
    const w = await world({ today: '2027-01-20' }), monthly = await startPayroll(w, '2027-01-01', { allowance: false }), amira = await addStaff(w, monthly, 'Amira');
    await payMonth(w, monthly, '2027-01-20'); await send(w); await setLeaving(w.as('accountant'), amira, '2027-01-31');
    w.at('2027-02-01'); await send(w);
    w.at('2027-04-06');
    expect(await titles(w)).toEqual(['summary for 6 Feb 2027 to 5 Mar 2027', 'summary for 6 Mar 2027 to 5 Apr 2027']);
    await send(w);
    const { f, get } = await eps(w); expect(f.said).toMatchObject({ nobody: true, final: { year: true } }); expect(get('FinalSubmission/ForYear')).toBe('yes'); expect(await titles(w)).toEqual([]);
  });
});

describe('reports that went from other software', () => {
  it('leaves out that people started when the software before NewBooks will have said so', async () => {
    // With the first pay day of a tax year there is no earlier pay to show who had been paid before, so their first day settles it.
    const w = await world({ today: '2026-04-20' }), monthly = await startPayroll(w, '2026-04-28', { allowance: false });
    await addStaff(w, monthly, 'Amira', { details: { startedOn: '2026-03-02' } }); await addStaff(w, monthly, 'Ben', { details: { startedOn: '2025-07-01', gender: 'M' } });
    await addStaff(w, monthly, 'Cara', { details: { startedOn: '2026-04-03' }, tax: { from: 'checklist', statement: 'A' } }); await addStaff(w, monthly, 'Dan', { details: { startedOn: '2026-04-13', gender: 'M' }, tax: { from: 'checklist', statement: 'B' } });
    await payMonth(w, monthly, '2026-04-20');
    expect((await toTell(w.as('accountant')))!.reports.flatMap((r) => r.lacks)).toEqual([]);
    const [f] = (await send(w)).filings;
    expect(people(f.body).map((p) => [p.name, p.get('Starter/StartDate')])).toEqual([['Amira Tester', null], ['Ben Tester', null], ['Cara Tester', '2026-04-03'], ['Dan Tester', '2026-04-13']]);
  });
  it('records several at once, and carries on from them', async () => {
    const w = await world({ today: '2026-11-20' }), monthly = await startPayroll(w, '2026-11-01'); await addStaff(w, monthly, 'Amira', { details: { startedOn: '2026-11-02' } });
    await payMonth(w, monthly, '2026-11-20'); const december = await payMonth(w, monthly, '2026-12-18');
    const t = (await toTell(w.as('accountant')))!, [first] = t.reports, before = near.seen.length;
    expect(t.reports).toHaveLength(2);
    expect(await toldElsewhere(w.as('accountant'), [first.key, ...t.months.map((m) => m.job.id)])).toBe(1 + t.months.length);
    expect(near.seen.length).toBe(before); expect(await openTasks(w, 'tell_hmrc')).toMatchObject([{ entity_id: december }]);
    expect((await payeFilings(w.as('accountant'))).filter((f) => f.kind === 'fps')).toMatchObject([{ status: 'accepted', elsewhere: true, body: '', reference: null }]);
    const [f] = (await send(w)).filings, [a] = people(f.body);
    expect(a.get('Starter/StartDate')).toBeNull(); expect(a.get('FiguresToDate/TaxablePay')).toBe('6000.00');
    await expect(toldElsewhere(w.as('accountant'), ['nothing'])).rejects.toThrow('Choose which'); await expect(toldElsewhere(w.as('auditor'), [first.key])).rejects.toThrow();
  });
});

describe('particular people', () => {
  let w: World, monthly: string;
  const about = async (name: string) => people((await last(w)).body).find((p) => p.name.startsWith(name))!;
  /** The month's pay, with ten hours for whoever is paid by the hour. */
  const pay = async (on: Day) => { w.at(on); const { id } = await prepareRun(w.as('accountant'), monthly), [c] = await w.db.q("select id from employees where org_id = $1 and first_names = 'Casual'", [w.org.id]); await typeHours(w.as('accountant'), id, [{ employeeId: c.id, hours: 10 }]); await passPay(w, id); };
  const add = (first: string, o: any) => addStaff(w, monthly, first, { ...o, details: { startedOn: '2026-11-02', ...o.details }, tax: { from: 'checklist', statement: 'A', ...o.tax } });
  beforeAll(async () => {
    w = await world({ today: '2026-11-20' }); monthly = await startPayroll(w, '2026-11-01', { allowance: false });
    await add('Jersey', { details: { address: '1 King Street\nSt Helier', postcode: 'JE2 4WE' } });
    await add('Paris', { details: { address: '1 Rue de Rivoli\nParis', postcode: null, country: 'France' } });
    await add('Casual', { details: { irregular: true, oldNumber: 'X17' }, pay: { from: '2026-11-02', basis: 'hourly', amount: 1500, hours: null } });
    await add('Director', { tax: { directorFrom: '2026-11-02', directorWay: 'yearly' } });
    await add('Older', { details: { born: '1955-05-05' } });
    await add('Parent', { details: { startedOn: '2020-01-06' } });
    await add('Young', { details: { born: '2011-05-05' }, pay: { from: '2026-11-02', basis: 'salary', amount: 600_000, hours: 8 } });
  });
  it('says about each of them what HMRC needs, and only once what it needs once', async () => {
    const { id } = await prepareRun(w.as('accountant'), monthly), slips = await w.db.q('select s.employee_id, e.first_names from payslips s join employees e on e.id = s.employee_id where s.run_id = $1', [id]);
    await typeHours(w.as('accountant'), id, [{ employeeId: slips.find((s: any) => s.first_names === 'Casual')!.employee_id, hours: 40 }]);
    await passPay(w, id); expect((await toTell(w.as('accountant')))!.reports[0].lacks).toEqual([]);
    expect((await send(w)).filings.at(-1)).toMatchObject({ status: 'accepted' });
    const [jersey, paris, casual, director, older, young] = await Promise.all(['Jersey', 'Paris', 'Casual', 'Director', 'Older', 'Young'].map(about)), place = (p: typeof jersey) => ['EmployeeDetails/Address/UKPostcode', 'EmployeeDetails/Address/ForeignCountry'].map((x) => wordsAt(p.xml, x));
    // Jersey isn't in the UK, and HMRC doesn't count it as foreign either.
    expect([place(jersey), place(paris), place(casual)]).toEqual([[null, null], [null, 'France'], ['LS1 1AA', null]]);
    expect([casual.get('IrrEmp'), casual.get('PayIdChgd/PayrollIdChangedIndicator'), casual.get('PayIdChgd/OldPayrollId'), casual.get('Payment/HoursWorked'), jersey.get('IrrEmp'), jersey.get('PayIdChgd/OldPayrollId')]).toEqual(['yes', 'yes', 'X17', 'E', null, null]);
    expect([director.get('DirectorsNIC'), director.get('TaxWkOfApptOfDirector'), jersey.get('DirectorsNIC')]).toEqual(['AN', '31', null]);
    // No National Insurance from somebody over State Pension age, and none at all to report for anybody under 16.
    expect(older.ni).toMatchObject([{ NIletter: 'C', EmpeeContribnsInPd: '0.00' }]); expect(young.ni).toEqual([]);
    await pay('2026-12-18'); await send(w);
    const [again, chief] = await Promise.all(['Casual', 'Director'].map(about));
    expect([again.get('IrrEmp'), again.get('PayIdChgd/OldPayrollId'), again.get('Starter/StartDate'), chief.get('DirectorsNIC'), chief.get('TaxWkOfApptOfDirector')]).toEqual(['yes', null, null, 'AN', null]);
  });
  it('reports one payment for one piece of work', async () => {
    w.at('2027-01-05');
    const id = await addStaff(w, monthly, 'Once', { details: { startedOn: '2027-01-04', once: true, lastDay: '2027-01-05' }, tax: { from: 'checklist', code: null } });
    await passPay(w, (await payOnce(w.as('accountant'), { employeeId: id, payDay: '2027-01-08', amount: 100_000 })).id);
    expect(await titles(w)).toContain('report of pay on 8 Jan 2027'); await send(w);
    const p = people((await payeFilings(w.as('accountant'))).find((f) => f.title === 'report of pay on 8 Jan 2027')!.body)[0];
    expect([p.get('Payment/PayFreq'), p.get('Payment/TaxCode'), at(p.xml, 'Employment/Payment/TaxCode')!.attrs.BasisNonCumulative, p.get('Payment/TaxablePay'), p.get('Starter/StartDate'), p.get('LeavingDate'), p.get('Payment/WeekNo')]).toEqual(['IO', '0T', 'yes', '1000.00', null, null, '40']);
  });
  it('names the other parent the first time shared parental pay is paid', async () => {
    const id = (await w.db.q("select id from employees where org_id = $1 and first_names = 'Parent'", [w.org.id]))[0].id;
    await recordAbsence(w.as('accountant'), id, { kind: 'shared', from: '2027-01-04', to: '2027-02-28', about: '2026-10-05', average: 60_000, weeks: 8 });
    await pay('2027-01-18');
    expect((await toTell(w.as('accountant')))!.reports[0].lacks).toMatchObject([{ who: id, where: 'away' }]);
    const [a] = await w.db.q('select id from absences where employee_id = $1', [id]);
    await recordAbsence(w.as('accountant'), id, { kind: 'shared', from: '2027-01-04', to: '2027-02-28', about: '2026-10-05', average: 60_000, weeks: 8, partner: { firstNames: 'Sam Jo', lastName: 'Partner', nino: 'AB 12 34 56 D' } }, a.id);
    await send(w);
    const p = await about('Parent'); expect(every(p.xml, 'PartnerDetails').map((x) => [every(x, 'Fore').map(words), wordsAt(x, 'Name/Sur'), wordsAt(x, 'NINO')])).toEqual([[['Sam', 'Jo'], 'Partner', 'AB123456D']]); expect(Number(p.get('Payment/ShPPYTD'))).toBeGreaterThan(0);
    await pay('2027-02-18'); await send(w);
    const q = await about('Parent'); expect(every(q.xml, 'PartnerDetails')).toEqual([]); expect(Number(q.get('Payment/ShPPYTD'))).toBeGreaterThan(Number(p.get('Payment/ShPPYTD')));
  });
});

describe('a trial copy', () => {
  it('only ever reaches the practice copy, without anybody\'s sign-in', async () => {
    const w = await world({ today: '2026-11-20' }), monthly = await startPayroll(w, '2026-11-01', { allowance: false }); await addStaff(w, monthly, 'Amira'); await payMonth(w, monthly, '2026-11-20');
    await w.db.q("update organisations set settings = settings || '{\"trial\": true}' where id = $1", [w.org.id]);
    const c = { ...w.as('accountant'), org: { ...w.org, settings: { ...w.org.settings, trial: true } } } as any, before = near.seen.length;
    const { filings: [f] } = await sendReports(c, { user: '', password: '', wait: 5 });
    expect(f).toMatchObject({ status: 'accepted', practice: true, test: false }); expect(near.seen.length).toBe(before);
    // What was tried out there doesn't count once the organisation is a real one.
    expect((await toTell(c))!.reports).toEqual([]); expect((await toTell(w.as('accountant')))!.reports).toHaveLength(1);
  });
});
