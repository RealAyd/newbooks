import { beforeAll, describe, expect, it } from 'vitest';
import { World, codes, world } from './world';
import { addStaff, openTasks, payMonth, soundBooks, startPayroll } from './payroll-world';
import { addOrder, savePension, setLeaving, toldOrders } from '@/server/domain/employees';
import { approvePay, cancelPay, returnPay, submitPay, undoPaid, wageList } from '@/server/domain/payroll';
import { Owes, owedOf, payOwed, payeReference, undoOwed } from '@/server/domain/pay-owed';
import { cashForecast, importStatement, unmatch } from '@/server/domain/banking';
import { closeChecks } from '@/server/domain/close';
import { decideJournal, periods, submitJournal } from '@/server/domain/ledger';
import { sweep } from '@/server/domain/automation';
import { sum } from '@/lib/money';
import type { Day } from '@/lib/dates';

let w: World, monthly: string;
const NEST = { name: 'Nest', reference: 'EMP001234567', relief: 'relief' as const, on: 'band' as const, employer: 3, employee: 5, occupational: false, wait: 0, reenrolOn: null };
const owed = async (k: Owes, at?: Day) => (await owedOf(w.as('accountant'), k, at)).rows.map((x) => [x.label, x.total, x.left, x.due]);
const status = async (id: string): Promise<string> => (await w.db.q('select status from pay_runs where id = $1', [id]))[0].status;
const line = async (date: Day, description: string, amount: number) => { await importStatement(w.as('assistant'), w.bank, [{ date, description, amount }]); return (await w.db.q('select id, journal_id, match_note, suggestion from bank_transactions where org_id = $1 and description = $2 and date = $3', [w.org.id, description, date]))[0]; };

describe('what is owed because of pay', () => {
  let april: string, may: string;
  beforeAll(async () => {
    w = await world({ today: '2026-04-20' });
    monthly = await startPayroll(w, '2026-04-28');
    await savePension(w.as('accountant'), NEST);
    await addStaff(w, monthly, 'Anna'); await addStaff(w, monthly, 'Cara', { details: { born: '2006-12-01' }, pay: { amount: 2_400_000 } });
    april = await payMonth(w, monthly, '2026-04-20');
  });
  it('is split into HMRC, the pension and everything else, and agrees with the ledger', async () => {
    // Anna: tax 390.20, NI 156.16 and 387.45. Cara is under 21: tax 190.20 and NI 76.16. The allowance covers the employer's part.
    const [p] = (await owedOf(w.as('accountant'), 'paye')).rows;
    expect(p).toMatchObject({ label: '6 Apr 2026 to 5 May 2026', to: 'HMRC', reference: '123PA00012345', due: '2026-05-22', total: 81_272, left: 81_272 });
    expect(p.parts).toEqual([{ name: 'Income tax', amount: 58_040 }, { name: 'National Insurance from employees', amount: 23_232 }, { name: 'National Insurance from the employer', amount: 38_745 }, { name: 'Employment Allowance', amount: -38_745 }]);
    // Anna earns more than the trigger and is the right age. Cara is too young to be put in without asking.
    expect((await owedOf(w.as('accountant'), 'pensions')).rows).toMatchObject([{ label: 'April 2026', to: 'Nest', reference: 'EMP001234567', due: '2026-05-22', total: 17_360, parts: [{ name: 'From employees', amount: 9920 }, { name: 'From the employer', amount: 7440 }] }]);
    expect(await owed('pay_other')).toEqual([]);
    await soundBooks(w);
  });
  it('is put on a list a week before it has to be there', async () => {
    w.at('2026-05-14'); await sweep(w.as('system'));
    expect(await openTasks(w, 'pay_owed')).toEqual([]);
    w.at('2026-05-15'); await sweep(w.as('system'));
    expect((await openTasks(w, 'pay_owed')).map((t) => [t.title, t.due_on])).toEqual([['Pay HMRC £812.72', '2026-05-22'], ['Pay £173.60 to Nest', '2026-05-22']]);
  });
  it('is settled by a payment, never by more than is owed', async () => {
    await expect(payOwed(w.as('accountant'), { kind: 'paye', amount: 81_273, date: '2026-05-15' })).rejects.toThrow('Only £812.72 is owed.');
    await expect(payOwed(w.as('accountant'), { kind: 'paye', amount: 81_272, date: '2026-05-16' })).rejects.toThrow('today or earlier');
    await expect(payOwed(w.as('assistant'), { kind: 'paye', amount: 81_272, date: '2026-05-15' })).rejects.toThrow();
    const part = await payOwed(w.as('accountant'), { kind: 'paye', amount: 30_000, date: '2026-05-15' });
    expect(await owed('paye')).toEqual([['6 Apr 2026 to 5 May 2026', 81_272, 51_272, '2026-05-22']]);
    expect((await openTasks(w, 'pay_owed')).map((t) => t.title)).toContain('Pay HMRC £512.72');
    const rest = await payOwed(w.as('accountant'), { kind: 'paye', amount: 51_272, date: '2026-05-15' });
    expect(await codes(w, rest.journalId)).toEqual({ '1200': -51_272, '2210': 51_272 });
    expect((await openTasks(w, 'pay_owed')).map((t) => t.title)).toEqual(['Pay £173.60 to Nest']);
    await expect(payOwed(w.as('accountant'), { kind: 'paye', amount: 1, date: '2026-05-15' })).rejects.toThrow('Nothing is owed there.');
    await undoOwed(w.as('accountant'), part.id, 'Entered twice');
    await expect(undoOwed(w.as('accountant'), part.id, 'Again')).rejects.toThrow('already been undone');
    expect(await owed('paye')).toEqual([['6 Apr 2026 to 5 May 2026', 81_272, 30_000, '2026-05-22']]);
    await soundBooks(w);
  });
  it('settles the oldest month first', async () => {
    may = await payMonth(w, monthly, '2026-05-18');
    // The second month's tax is 20p more for each of them, because two months of allowances don't divide evenly.
    expect(await owed('paye')).toEqual([['6 Apr 2026 to 5 May 2026', 81_272, 30_000, '2026-05-22'], ['6 May 2026 to 5 Jun 2026', 81_312, 81_312, '2026-06-22']]);
    w.at('2026-06-01');
    await payOwed(w.as('accountant'), { kind: 'paye', amount: 40_000, date: '2026-06-01' });
    expect((await owed('paye')).map((x) => x[2])).toEqual([0, 71_312]);
    // The same question about an earlier day has the answer it had then.
    expect(await owed('paye', '2026-05-31')).toEqual([['6 Apr 2026 to 5 May 2026', 81_272, 30_000, '2026-05-22'], ['6 May 2026 to 5 Jun 2026', 81_312, 81_312, '2026-06-22']]);
    expect(await owed('paye', '2026-04-30')).toEqual([['6 Apr 2026 to 5 May 2026', 81_272, 81_272, '2026-05-22']]);
    await soundBooks(w);
  });
  it('gives HMRC the month when it is paid early or late', () => {
    const on = (d: Day, quarterly = false) => payeReference('123PA00012345', '2026-05-05', d, quarterly);
    expect([on('2026-05-01'), on('2026-05-06'), on('2026-05-22'), on('2026-06-04'), on('2026-06-05')]).toEqual(['123PA000123452701', '123PA00012345', '123PA00012345', '123PA00012345', '123PA000123452701']);
    // Somebody who pays each quarter quotes its last month.
    expect([on('2026-07-01', true), on('2026-07-10', true), on('2026-08-05', true)]).toEqual(['123PA000123452703', '123PA00012345', '123PA000123452703']);
  });
  it('keeps what was on the account before, and anything entered by hand, apart from pay', async () => {
    const acc = (c: string) => w.acc(c), hand = async (date: Day, debit: string, credit: string, amount: number) => { const j = await submitJournal(w.as('accountant'), { date, description: 'By hand', lines: [{ accountId: acc(debit), debit: amount, ...(debit.startsWith('6') ? { departmentId: w.dept('IT') } : {}) }, { accountId: acc(credit), credit: amount }] }); await decideJournal(w.as('manager'), j.id, true); };
    await hand('2026-04-10', '6000', '2210', 5000);
    expect((await owed('paye'))[0]).toEqual(['From before payroll came here, or entered by hand', 5000, 0, '2026-04-22']);
    expect((await owed('paye')).map((x) => x[2])).toEqual([0, 0, 76_312]);
    await soundBooks(w);
    // Paid by a journal that nobody told payroll about.
    await hand('2026-06-01', '2210', '1200', 76_312);
    expect(sum((await owedOf(w.as('accountant'), 'paye')).rows, (x) => x.left)).toBe(0);
    await soundBooks(w);
  });
  it('goes back when a pay run is cancelled, without changing a month that has been closed', async () => {
    await cancelPay(w.as('manager'), may, 'The wrong hours');
    expect(sum((await owedOf(w.as('accountant'), 'pensions')).rows, (x) => x.left)).toBe(17_360);
    await soundBooks(w);
  });
});

describe('orders sent on', () => {
  let anna: string;
  beforeAll(async () => {
    w = await world({ today: '2026-04-20' });
    monthly = await startPayroll(w, '2026-04-28', { allowance: false });
    anna = await addStaff(w, monthly, 'Anna');
    await addOrder(w.as('accountant'), anna, { kind: 'child', payee: 'Child Maintenance Service', reference: 'CMS-778899', received: '2026-04-02', amount: 25_000, fee: true });
    await addOrder(w.as('accountant'), anna, { kind: 'council', payee: 'Leeds City Council', reference: 'CT5512', received: '2026-04-05', owed: 50_000 });
    await payMonth(w, monthly, '2026-04-20');
  });
  it('are owed to each place separately, and the £1 is kept', async () => {
    // Anna takes home £2,453.64. Child maintenance is £250. Council tax is 17% of £2,020 and half of the £183.64 above it.
    expect((await owedOf(w.as('accountant'), 'pay_other')).rows.map((x) => [x.to, x.reference, x.left, x.due])).toEqual([['Child Maintenance Service', 'CMS-778899', 25_000, '2026-05-19'], ['Leeds City Council', 'CT5512', 43_522, '2026-05-19']]);
    await soundBooks(w);
  });
  it('are paid one at a time', async () => {
    w.at('2026-05-11');
    const [child] = (await owedOf(w.as('accountant'), 'pay_other')).rows;
    await expect(payOwed(w.as('accountant'), { kind: 'pay_other', amount: 100, date: '2026-05-11' })).rejects.toThrow('Choose which deduction');
    await expect(payOwed(w.as('accountant'), { kind: 'pay_other', whose: child.whose, amount: 43_522, date: '2026-05-11' })).rejects.toThrow('Only £250.00 is owed.');
    const { journalId } = await payOwed(w.as('accountant'), { kind: 'pay_other', whose: child.whose, amount: 25_000, date: '2026-05-11' });
    // More people read the ledger than payroll, so it doesn't say whose order it was, or what for.
    expect((await w.db.q('select description from journals where id = $1', [journalId]))[0].description).toBe('Deductions from pay sent on, April 2026');
    expect((await owedOf(w.as('accountant'), 'pay_other')).rows.map((x) => x.left)).toEqual([0, 43_522]);
  });
  it('are matched at the bank only when it says who was paid', async () => {
    const quiet = await line('2026-05-11', 'CARD PAYMENT 5512', -43_522);
    expect(quiet.journal_id).toBeNull();
    expect(quiet.suggestion).toMatchObject({ kind: 'pay', text: 'This is the amount owed for Leeds City Council, April 2026. If that is what it paid, record it under Payroll and it will be matched.' });
    const said = await line('2026-05-11', 'BP LEEDS CITY COUNCIL CT5512', -43_522);
    expect(said.match_note).toBe('paid as Leeds City Council, April 2026');
    expect(sum((await owedOf(w.as('accountant'), 'pay_other')).rows, (x) => x.left)).toBe(0);
    await soundBooks(w);
  });
  it('put a leaver on somebody\'s list, because whoever sent an order has to be told', async () => {
    await setLeaving(w.as('accountant'), anna, '2026-05-15');
    expect(await openTasks(w, 'order_left')).toEqual([{ title: 'Tell Child Maintenance Service and Leeds City Council that Anna Tester is leaving', entity_id: anna, due_on: '2026-05-25', detail: 'Their last day is 15 May 2026. Child Maintenance Service, reference CMS-778899, has to be told by 25 May 2026. Leeds City Council, reference CT5512, has to be told by 29 May 2026. Anything still paid to them after that has the order taken from it as usual.' }]);
    await toldOrders(w.as('accountant'), anna);
    expect(await openTasks(w, 'order_left')).toEqual([]);
    await expect(toldOrders(w.as('accountant'), anna)).rejects.toThrow('Nobody is waiting');
  });
});

describe('at the bank', () => {
  let april: string;
  beforeAll(async () => {
    w = await world({ today: '2026-04-20' });
    monthly = await startPayroll(w, '2026-04-28', { allowance: false });
    await savePension(w.as('accountant'), NEST);
    await addStaff(w, monthly, 'Anna'); await addStaff(w, monthly, 'Ben');
    april = await payMonth(w, monthly, '2026-04-20');
  });
  it('one line pays everybody, and says so on the pay run', async () => {
    w.at('2026-04-29');
    const { lines, run } = await wageList(w.as('accountant'), april), total = sum(lines, (l) => l.amount), tx = await line('2026-04-28', 'SALARIES BACS', -total);
    expect(tx.match_note).toBe(`paid as ${run.number}, pay for April 2026`);
    expect(await status(april)).toBe('paid');
    expect(await openTasks(w, 'pay_people')).toEqual([]);
    await soundBooks(w);
  });
  it('a match can be undone, and then it is all owed again', async () => {
    const [tx] = await w.db.q("select id from bank_transactions where org_id = $1 and description = 'SALARIES BACS'", [w.org.id]);
    await unmatch(w.as('assistant'), tx.id, 'That was the bonus');
    expect(await status(april)).toBe('approved');
    expect((await openTasks(w, 'pay_people')).length).toBe(1);
    await soundBooks(w);
  });
  it('HMRC and the pension are recognised, and nothing else is taken for them', async () => {
    w.at('2026-05-21');
    const [paye] = (await owedOf(w.as('accountant'), 'paye')).rows, [pension] = (await owedOf(w.as('accountant'), 'pensions')).rows;
    expect((await line('2026-05-20', 'TRANSFER 0921', -paye.left)).suggestion.text).toContain('PAYE and National Insurance for 6 Apr 2026 to 5 May 2026');
    expect((await line('2026-05-21', 'HMRC CUMBERNAULD', -paye.left)).match_note).toBe('paid as PAYE and National Insurance for 6 Apr 2026 to 5 May 2026');
    expect((await line('2026-05-21', 'DD WORKPLACE PENSION', -pension.left)).match_note).toBe('paid as Nest, April 2026');
    // The wrong amount to HMRC might be VAT or corporation tax, so it waits for a person.
    expect(await line('2026-05-21', 'HMRC E VAT DDS', -99_999)).toMatchObject({ journal_id: null, suggestion: null });
    await soundBooks(w);
  });
  it('a rule from before stops posting any amount at all to the payroll accounts', async () => {
    await w.db.q("insert into bank_rules (org_id, contains, account_id) values ($1, 'HMRC PAYE', $2)", [w.org.id, w.acc('2210')]);
    expect(await line('2026-05-21', 'HMRC PAYE 123PA', -12_345)).toMatchObject({ journal_id: null, suggestion: { kind: 'pay', text: 'This goes to 2210 PAYE and National Insurance, but nothing payroll is waiting to pay is for this amount.' } });
    // Before payroll started here it still does.
    expect((await line('2026-04-20', 'HMRC PAYE 123PA', -12_345)).match_note).toContain('by the rule "HMRC PAYE"');
  });
});

describe('at the bank, one line for each person', () => {
  it('waits until everybody is there, and can undo one of them', async () => {
    w = await world({ today: '2026-04-20' });
    monthly = await startPayroll(w, '2026-04-28', { allowance: false, eachPerson: true });
    const anna = await addStaff(w, monthly, 'Anna'), ben = await addStaff(w, monthly, 'Ben'), cara = await addStaff(w, monthly, 'Cara', { pay: { amount: 2_400_000 } });
    const april = await payMonth(w, monthly, '2026-04-20');
    w.at('2026-04-30');
    const { lines } = await wageList(w.as('accountant'), april), due = (id: string) => lines.find((l) => l.employeeId === id)!.amount;
    expect(due(anna)).toBe(due(ben));
    expect((await line('2026-04-28', 'FP ANNA TESTER', -due(anna))).journal_id).toBeNull();
    expect((await line('2026-04-28', 'FP BEN TESTER', -due(ben))).journal_id).toBeNull();
    expect(await status(april)).toBe('approved');
    const last = await line('2026-04-29', 'FP CARA TESTER', -due(cara));
    expect(last.match_note).toContain('paid as part of');
    expect(await status(april)).toBe('paid');
    expect((await w.db.q("select count(distinct journal_id) as n from bank_transactions where org_id = $1 and journal_id is not null", [w.org.id]))[0].n).toBe(3);
    await soundBooks(w);
    await unmatch(w.as('assistant'), last.id, 'Not Cara');
    expect(await status(april)).toBe('approved');
    expect((await wageList(w.as('accountant'), april)).lines.filter((l) => l.amount).map((l) => l.employeeId)).toEqual([cara]);
    // The bank sent Ben's pay back because the account had been closed.
    await returnPay(w.as('accountant'), april, { employeeId: ben, date: '2026-04-30', why: 'The account is closed' });
    expect(sum((await wageList(w.as('accountant'), april)).lines, (l) => l.amount)).toBe(due(ben) + due(cara));
    await soundBooks(w);
    await expect(undoPaid(w.as('manager'), april, 'Start again')).rejects.toThrow('The bank has sent some of this back');
  });
});

describe('in the forecast and at month end', () => {
  let april: string;
  beforeAll(async () => {
    w = await world({ today: '2026-04-20' });
    monthly = await startPayroll(w, '2026-04-28', { allowance: false });
    await savePension(w.as('accountant'), NEST);
    await addStaff(w, monthly, 'Anna');
  });
  it('says pay is missing until it has been approved', async () => {
    const p = (await periods(w.as('manager'))).find((x) => x.start_date === '2026-04-01')!, see = async () => (await closeChecks(w.as('manager'), p)).filter((c) => c.key.startsWith('pay')).map((c) => [c.key, c.state, c.detail]);
    expect(await see()).toEqual([['pay', 'todo', 'Pay for April 2026 hasn\'t been approved, so its cost isn\'t in April 2026.'], ['pay_ledger', 'done', 'Net pay, PAYE, pensions and other deductions agree with the payslips.']]);
    april = await payMonth(w, monthly, '2026-04-20');
    expect((await see())[0]).toEqual(['pay', 'done', 'Pay for April 2026 is in the ledger.']);
    const j = await submitJournal(w.as('accountant'), { date: '2026-04-30', description: 'By hand', lines: [{ accountId: w.acc('6000'), debit: 100, departmentId: w.dept('IT') }, { accountId: w.acc('2210'), credit: 100 }] }); await decideJournal(w.as('manager'), j.id, true);
    expect((await see())[1]).toEqual(['pay_ledger', 'note', 'The payslips agree. Journals were also entered by hand to the accounts payroll uses: 1 on 2210.']);
  });
  it('shows what has been worked out, and repeats it for later months', async () => {
    const see = async (who: 'director' | 'assistant') => { const f = await cashForecast(w.as(who), '2026-04-20', 10); return f.weeks.flatMap((x) => x.items).filter((x) => x.kind === 'Payroll and PAYE'); }, items = await see('director');
    const net = sum((await wageList(w.as('accountant'), april)).lines, (l) => l.amount);
    const flat = (xs: [Day, string, number][]) => xs.map((x) => x.join(', ')).sort();
    // The £1.00 that was entered by hand isn't from any month's pay.
    expect(flat(items.map((x) => [x.date, x.what, x.amount]))).toEqual(flat([
      ['2026-04-22', 'PAYE and National Insurance already on the account', -100],
      ['2026-04-28', 'Net pay, April 2026', -net], ['2026-05-22', 'PAYE and National Insurance, 6 Apr 2026 to 5 May 2026', -93_381], ['2026-05-22', 'Pension contributions, April 2026', -17_360], ['2026-05-28', 'Net pay, May 2026', -net], ['2026-06-22', 'PAYE and National Insurance, 6 May 2026 to 5 Jun 2026', -93_381], ['2026-06-22', 'Pension contributions, May 2026', -17_360], ['2026-06-26', 'Net pay, June 2026', -net],
    ]));
    // Somebody who can't see payroll gets the totals and no way in.
    expect(items.every((x) => x.href?.startsWith('/payroll'))).toBe(true);
    expect((await see('assistant')).map((x) => [x.amount, x.href])).toEqual(items.map((x) => [x.amount, undefined]));
  });
  it('raises what comes next by itself', async () => {
    w.at('2026-05-18');
    const r = await sweep(w.as('system'));
    expect(r.pay).toBe(1);
    expect((await openTasks(w, 'check_pay')).map((t) => t.title)).toEqual(['Check pay for May 2026']);
    expect((await sweep(w.as('system'))).pay).toBe(0);
    const [run] = await w.db.q("select id from pay_runs where org_id = $1 and status = 'draft'", [w.org.id]);
    await submitPay(w.as('accountant'), run.id); await approvePay(w.as('manager'), run.id);
    await soundBooks(w);
  });
});
