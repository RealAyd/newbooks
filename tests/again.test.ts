import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { World, codes, invariants, world } from './world';
import { again, background, everyMonth, oftenEntered } from '@/server/domain/again';
import { sweep } from '@/server/domain/automation';
import { closeChecks, closePeriod } from '@/server/domain/close';
import { attach, docsFor } from '@/server/domain/documents';
import { accounts, balanceOf, decideJournal, periodFor, reverseManual, submitJournal, withdrawJournal } from '@/server/domain/ledger';
import { eventsFor } from '@/server/domain/trail';
import { departments } from '@/server/org';
import { run } from '@/server/reports';
import { type Day, moveMonths, sameDayIn } from '@/lib/dates';

describe('what an entry is called in another month', () => {
  it.each([
    ['Payroll for November 2026', '2026-11-24', '2026-12-24', 'Payroll for December 2026'],
    ['HMRC PAYE for October paid in November', '2026-11-19', '2026-12-19', 'HMRC PAYE for November paid in December'],
    ['Payroll for December 2026', '2026-12-24', '2027-01-24', 'Payroll for January 2027'],
    ['Rent for January 2027 paid in December', '2026-12-28', '2027-01-28', 'Rent for February 2027 paid in January'],
    ['Rent, January 2027', '2027-01-01', '2026-12-01', 'Rent, December 2026'],
    // The last day of a month stays the last day.
    ['Loan interest to 30 November', '2026-11-30', '2026-12-31', 'Loan interest to 31 December'],
    ['Loan interest to 30th November 2026', '2026-11-30', '2027-02-28', 'Loan interest to 28th February 2027'],
    ['Interest to 28th of February', '2027-02-28', '2027-03-31', 'Interest to 31st of March'],
    ['Interest to 31 May', '2026-05-31', '2026-06-30', 'Interest to 30 June'],
    ['Interest from 1st May', '2026-05-31', '2026-06-30', 'Interest from 1st June'],
    ['31 October to 30 November', '2026-11-24', '2026-12-24', '30 November to 31 December'],
    ['Payroll 24 November to 5 December', '2026-11-24', '2026-12-24', 'Payroll 24 December to 5 January'],
    ['22nd Nov, 23rd Nov and 11th Nov', '2026-11-24', '2026-12-24', '22nd Dec, 23rd Dec and 11th Dec'],
    // It is written the way it was before.
    ['PAYROLL NOV 26', '2026-11-24', '2026-12-24', 'PAYROLL DEC 26'], ['PAYROLL NOV 2026', '2026-11-24', '2027-01-24', 'PAYROLL JAN 2027'],
    ['Payroll Sept 2026', '2026-09-24', '2026-10-24', 'Payroll Oct 2026'], ['Payroll Oct-26', '2026-10-24', '2026-11-24', 'Payroll Nov-26'], ["Payroll Oct '26", '2026-10-24', '2026-11-24', "Payroll Nov '26"],
    ['payroll for november', '2026-11-24', '2026-12-24', 'payroll for december'], ['Payroll for November 24 staff', '2026-11-24', '2026-12-24', 'Payroll for December 24 staff'],
    ['Payroll for May', '2026-05-24', '2026-06-24', 'Payroll for June'], ['Payroll for June', '2026-06-24', '2026-07-24', 'Payroll for July'], ['Payroll for July', '2026-07-24', '2026-08-24', 'Payroll for August'],
    // Words that only look like months, and months that have nothing to do with when it was entered.
    ['Costs that may recur in march past', '2026-04-24', '2026-05-24', 'Costs that may recur in march past'], ['Marching band hire', '2026-03-24', '2026-04-24', 'Marching band hire'], ['Decorating the showroom, Augusta Road', '2026-11-24', '2026-12-24', 'Decorating the showroom, Augusta Road'],
    ['Recharge for the year to March 2026', '2026-11-24', '2026-12-24', 'Recharge for the year to March 2026'], ['Audit accrual for March, booked in November', '2026-11-24', '2026-12-24', 'Audit accrual for March, booked in November'],
    ['Nothing about dates', '2026-07-24', '2026-08-24', 'Nothing about dates'], ['Same month November', '2026-11-24', '2026-11-30', 'Same month November'],
  ])('%s, from %s to %s', (was, from, to, now) => { expect(moveMonths(was, from, to)).toBe(now); });
  it('keeps the day, and the last day last', () => {
    expect([['2026-11-24', '2026-12-31'], ['2026-11-30', '2026-12-01'], ['2027-01-31', '2027-02-10'], ['2027-01-30', '2027-02-10'], ['2026-12-24', '2027-01-02']].map(([d, m]) => sameDayIn(d, m)))
      .toEqual(['2026-12-24', '2026-12-31', '2027-02-28', '2027-02-28', '2027-01-24']);
  });
});

const L = (w: World, code: string, debit: number, credit = 0, o: object = {}) => ({ accountId: w.acc(code), debit, credit, ...o });
/** Entered by the accountant and, unless told otherwise, approved by the finance manager. */
async function enter(w: World, date: Day, description: string, amount = 100_000, o: { lines?: any[]; approve?: boolean; startedFrom?: string; replaces?: string; autoReverseOn?: Day; who?: string } = {}) {
  const { lines, approve = true, who = 'accountant', ...more } = o;
  const j = await submitJournal(w.as(who), { date, description, lines: lines ?? [L(w, '6000', amount), L(w, '1200', 0, amount)], ...more });
  return { ...j, end: approve ? await decideJournal(w.as('manager'), j.id, true) : null };
}
const can = async (w: World) => ({ accounts: (await accounts(w.as('accountant'), 'and active')).filter((a) => !['ap', 'ar', 'grni'].includes(a.control ?? '')), departments: await departments(w.as('accountant')), funds: [] as { id: string }[] });
const start = async (w: World, id: string, how: Parameters<typeof again>[3] = {}, who = 'accountant') => again(w.as(who), id, await can(w), how);
const tasks = (w: World, id: string) => w.db.q('select kind, status, title, detail, assignee_id from tasks where entity_id = $1 order by kind', [id]);
const status = async (w: World, id: string) => (await w.db.q('select status from journals where id = $1', [id]))[0].status;

describe('starting a journal from an earlier one', () => {
  let w: World, sept: string;
  beforeAll(async () => {
    w = await world();
    sept = (await enter(w, '2026-09-24', 'Payroll for September 2026', 0, { lines: [L(w, '6000', 900_000, 0, { departmentId: w.dept('IT'), description: 'Salaries for September' }), L(w, '6000', 1_234_56, 0, { departmentId: w.dept('OPS'), description: 'Payroll for September 2026' }), L(w, '1200', 0, 1_023_456)] })).id;
  });
  afterAll(() => w.db.close());

  it('fills in the month after, with the same accounts, departments and amounts', async () => {
    const a = (await start(w, sept))!;
    expect(a).toMatchObject({ date: '2026-10-24', description: 'Payroll for October 2026', reverse: false, correction: false, waiting: false, why: null, gone: [], later: null, from: { id: sept, description: 'Payroll for September 2026' } });
    // A line that only repeats the journal's own words leaves its details empty, so it takes whatever those become.
    expect(a.lines.map((l) => [l.accountId, l.departmentId, l.description, l.debit, l.credit])).toEqual([[w.acc('6000'), w.dept('IT'), 'Salaries for October', '9,000.00', ''], [w.acc('6000'), w.dept('OPS'), '', '1,234.56', ''], [w.acc('1200'), '', '', '', '10,234.56']]);
    expect((await start(w, sept, { into: '2026-12-01' }))).toMatchObject({ date: '2026-12-24', description: 'Payroll for December 2026' });
  });
  it('starts one that names no month today, not in a month that has not begun', async () => {
    expect(await start(w, (await enter(w, '2026-10-10', 'Move stationery to operations')).id)).toMatchObject({ date: '2026-10-14', description: 'Move stationery to operations' });
    expect(await start(w, (await enter(w, '2026-10-01', 'Rent for October 2026')).id)).toMatchObject({ date: '2026-11-01', description: 'Rent for November 2026' });
  });
  it('brings an old one up to this month, and points to a later one of its kind', async () => {
    const june = await enter(w, '2026-06-24', 'Payroll for June 2026');
    expect(await start(w, june.id)).toMatchObject({ date: '2026-10-24', description: 'Payroll for October 2026', later: { id: sept, description: 'Payroll for September 2026' } });
  });
  it('leaves out what can no longer be chosen, and says so', async () => {
    const all = await can(w), a = (await again(w.as('accountant'), sept, { ...all, accounts: all.accounts.filter((x) => x.id !== w.acc('6000')), departments: all.departments.filter((x) => x.id !== w.dept('OPS')) }))!;
    expect(a.gone.sort()).toEqual([expect.stringMatching(/^6000 /), 'Operations']); expect(a.lines.map((l) => [l.accountId, l.departmentId])).toEqual([['', w.dept('IT')], ['', ''], [w.acc('1200'), '']]);
    expect(a.lines.map((l) => l.debit || l.credit)).toEqual(['9,000.00', '1,234.56', '10,234.56']);
  });
  it('only starts from one that stands, and only for people who prepare journals', async () => {
    const no = await enter(w, '2026-10-05', 'Guessed recharge', 5_000, { approve: false }); await decideJournal(w.as('manager'), no.id, false, 'Not this way');
    const back = await enter(w, '2026-10-05', 'Thought better of', 5_000, { approve: false }); await withdrawJournal(w.as('accountant'), back.id);
    const out = await enter(w, '2026-10-05', 'Posted by mistake', 5_000); await reverseManual(w.as('manager'), out.id, '2026-10-06', 'Wrong company');
    for (const j of [no, back, out]) expect(await start(w, j.id)).toBeNull();
    // One still waiting can be used as well, and that leaves it waiting.
    const wait = await enter(w, '2026-10-06', 'Petty cash top-up', 5_000, { approve: false });
    expect(await start(w, wait.id, {}, 'manager')).toMatchObject({ correction: false, waiting: false });
    await enter(w, '2026-10-07', 'Petty cash top-up again', 5_000, { startedFrom: wait.id, approve: false }); expect(await status(w, wait.id)).toBe('pending');
    await expect(start(w, sept, {}, 'staff')).rejects.toThrow(/role/); await expect(start(w, sept, {}, 'auditor')).rejects.toThrow(/role/);
  });
  it('knows what is entered again and again', async () => {
    await enter(w, '2026-08-24', 'Payroll for August 2026'); await enter(w, '2026-07-24', 'Payroll for July 2026');
    const wrong = await enter(w, '2026-10-02', 'Payroll for October 2026'); await reverseManual(w.as('manager'), wrong.id, '2026-10-02', 'Entered early');
    // Only a date or a number says nothing about what kind of thing it is.
    for (const s of ['2026/10/01', '14 October 2026']) await enter(w, '2026-10-01', s);
    const often = await oftenEntered(w.as('accountant'));
    expect(often).toEqual([expect.objectContaining({ what: 'Payroll', last: expect.objectContaining({ id: sept }) })]);
    expect(await oftenEntered(w.as('accountant'), 0)).toEqual([]);
    const p = await periodFor(w.as('accountant'), '2026-10-14');
    expect(await everyMonth(w.as('accountant'), p)).toEqual([expect.objectContaining({ what: 'Payroll', here: false, last: expect.objectContaining({ id: sept }) })]);
    // June, July and August came before September, which has its own.
    expect((await everyMonth(w.as('accountant'), await periodFor(w.as('accountant'), '2026-09-01'))).map((r) => [r.what, r.here, r.last.description])).toEqual([['Payroll', true, 'Payroll for August 2026']]);
  });
  it('looks at month end for the regular ones that are missing', async () => {
    const p = await periodFor(w.as('accountant'), '2026-10-31'), usual = async (who: string) => (await closeChecks(w.as(who), p)).filter((c) => c.key.startsWith('usual'));
    const [n] = await w.db.q('select number from journals where id = $1', [sept]);
    expect(await usual('manager')).toEqual([{ key: `usual:${sept}`, title: 'Payroll: no journal yet', state: 'note', detail: `One was entered in each of the last three months, most recently ${n.number}.`, href: `/ledger/journals/new?from=${sept}&month=2026-10-01`, go: 'Enter it' }]);
    expect((await usual('auditor'))[0]).not.toHaveProperty('go');
    await enter(w, '2026-10-24', 'Payroll for October 2026');
    expect(await usual('manager')).toEqual([{ key: 'usual', title: 'Regular journals entered', state: 'done', detail: 'This comes every month and is in: Payroll.', href: '/ledger/journals' }]);
  });
  it('tells whoever approves it what it came from, and what else looks the same', async () => {
    const m = w.as('manager'), base = await enter(w, '2026-07-03', 'Van hire, week 27', 45_000);
    const same = await enter(w, '2026-10-08', 'Van hire, week 41', 45_000, { startedFrom: base.id, approve: false }), more = await enter(w, '2026-10-09', 'Van hire, week 42', 46_000, { startedFrom: base.id, approve: false });
    expect((await background(m, same.id)).from).toMatchObject({ id: base.id, total: 45_000, same: true }); expect((await background(m, more.id)).from).toMatchObject({ same: false });
    // Whoever wrote these gave them different weeks, so they are different.
    expect((await background(m, same.id)).like).toEqual([]);
    const week = await enter(w, '2026-10-10', 'Van hire, week 43', 45_000, { approve: false }); expect((await background(m, week.id)).like).toEqual([]);
    const twice = await enter(w, '2026-10-10', ' van  HIRE, week 41', 47_000, { approve: false }); expect((await background(m, twice.id)).like.map((x) => x.id)).toEqual([same.id]);
    // The same accounts and amounts under another name, whatever order the lines are in.
    const other = await enter(w, '2026-10-11', 'Transport recharge', 0, { approve: false, lines: [L(w, '1200', 0, 46_000), L(w, '6000', 46_000)] });
    expect((await background(m, other.id)).like.map((x) => x.id)).toEqual([more.id]);
    expect(await background(m, base.id)).toEqual({ from: null, before: [], unchanged: false, like: [] });
  });
});

describe('putting a journal right', () => {
  let w: World;
  beforeAll(async () => { w = await world(); });
  afterAll(() => w.db.close());

  it('tells the preparer why, and carries on from what they sent', async () => {
    const tom = w.as('accountant'), j = await enter(w, '2026-10-05', 'Recharge IT for October', 60_000, { approve: false });
    await attach(tom, 'journal', j.id, [{ name: 'workings.csv', bytes: new TextEncoder().encode('team,share\nIT,600') }]);
    await expect(decideJournal(w.as('manager'), j.id, false, '  ')).rejects.toThrow(/Say why/); await expect(decideJournal(tom, j.id, false, 'No')).rejects.toThrow(/role/);
    expect(await decideJournal(w.as('manager'), j.id, false, ' It should be half that ')).toBeNull();
    expect(await tasks(w, j.id)).toEqual([expect.objectContaining({ kind: 'approve_journal', status: 'done' }), { kind: 'turned_down', status: 'open', title: `${j.number} was turned down: Recharge IT for October`, detail: 'manager: It should be half that', assignee_id: tom.userId }]);
    await expect(decideJournal(w.as('director'), j.id, true)).rejects.toThrow(/not waiting/);
    const a = (await start(w, j.id, { instead: true }))!;
    expect(a).toMatchObject({ correction: true, waiting: false, why: 'It should be half that', date: '2026-10-05', description: 'Recharge IT for October' }); expect(a.lines[0].debit).toBe('600.00');
    const r = await enter(w, a.date, a.description, 30_000, { replaces: j.id, approve: false });
    expect((await tasks(w, j.id)).map((t) => [t.kind, t.status])).toEqual([['approve_journal', 'done'], ['turned_down', 'done']]);
    expect((await docsFor(tom, 'journal', r.id)).map((d) => d.filename)).toEqual(['workings.csv']); expect((await docsFor(tom, 'journal', j.id))).toHaveLength(1);
    expect(await background(w.as('manager'), r.id)).toMatchObject({ before: [{ id: j.id, number: j.number, amount: 60_000, declined: true, by: 'manager', why: 'It should be half that' }], unchanged: false });
    expect(await w.db.q("select summary from audit_log where entity_id = $1 and action = 'submitted'", [r.id])).toEqual([{ summary: `${r.number} submitted for approval in place of ${j.number}: Recharge IT for October` }]);
    // It has been put right once, so it can't be done a second time.
    expect(await start(w, j.id, { instead: true })).toBeNull(); await expect(enter(w, '2026-10-05', 'Again', 1, { replaces: j.id })).rejects.toThrow(`${j.number} has already been corrected by ${r.number}.`);
    await decideJournal(w.as('manager'), r.id, true); expect(await status(w, j.id)).toBe('rejected');
  });
  it('says when nothing was changed before it was sent again', async () => {
    const j = await enter(w, '2026-10-05', 'Postage to IT', 7_000, { approve: false }); await decideJournal(w.as('manager'), j.id, false, 'Why IT?');
    const r = await enter(w, '2026-10-05', 'Postage to IT, for the new starters', 7_000, { replaces: j.id, approve: false });
    expect((await background(w.as('manager'), r.id)).unchanged).toBe(true);
  });
  it('swaps one that is still waiting for a corrected one', async () => {
    const j = await enter(w, '2026-10-06', 'Heating share', 8_000, { approve: false });
    // Only the person waiting for the answer can change the question.
    expect(await start(w, j.id, { instead: true }, 'manager')).toBeNull(); await expect(enter(w, '2026-10-06', 'Heating share', 9_000, { replaces: j.id, who: 'director' })).rejects.toThrow(/still stands/);
    expect(await start(w, j.id, { instead: true })).toMatchObject({ correction: true, waiting: true, why: null });
    const r = await enter(w, '2026-10-06', 'Heating share', 9_000, { replaces: j.id, approve: false });
    expect(await status(w, j.id)).toBe('withdrawn'); expect((await tasks(w, j.id)).map((t) => [t.kind, t.status])).toEqual([['approve_journal', 'cancelled']]); expect(await status(w, r.id)).toBe('pending');
    await expect(decideJournal(w.as('manager'), j.id, true)).rejects.toThrow(/not waiting/);
  });
  it('can be withdrawn by the person who prepared it until it is decided', async () => {
    const j = await enter(w, '2026-10-06', 'Lighting share', 8_000, { approve: false });
    await expect(withdrawJournal(w.as('manager'), j.id)).rejects.toThrow(/Only the person who prepared it/); await expect(withdrawJournal(w.as('staff'), j.id)).rejects.toThrow(/role/);
    await withdrawJournal(w.as('accountant'), j.id); expect(await status(w, j.id)).toBe('withdrawn'); await expect(withdrawJournal(w.as('accountant'), j.id)).rejects.toThrow(/no longer waiting/);
    const done = await enter(w, '2026-10-06', 'Lighting share', 8_000, { replaces: j.id }); await expect(withdrawJournal(w.as('accountant'), done.id)).rejects.toThrow(/no longer waiting/);
  });
  it('corrects one that was posted once it has been reversed, in an open month', async () => {
    const j = await enter(w, '2026-07-31', 'Insurance share for July', 12_000);
    expect(await start(w, j.id, { instead: true })).toBeNull(); await expect(enter(w, '2026-07-31', 'x', 1, { replaces: j.id })).rejects.toThrow(`${j.number} still stands, so it can't be sent again.`);
    await reverseManual(w.as('manager'), j.id, '2026-07-31', 'Wrong share'); expect(await start(w, j.id, { instead: true })).toMatchObject({ correction: true, date: '2026-07-31', description: 'Insurance share for July' });
    for (const d of ['2026-04-01', '2026-05-01', '2026-06-01', '2026-07-01']) await w.db.q("update periods set status = 'closed' where org_id = $1 and start_date = $2", [w.org.id, d]);
    // July is closed now, so the correction belongs to today. What it is about hasn't changed.
    expect(await start(w, j.id, { instead: true })).toMatchObject({ date: '2026-10-14', description: 'Insurance share for July' });
    await enter(w, '2026-10-14', 'Insurance share for July', 10_000, { replaces: j.id }); expect((await invariants(w)).why).toEqual([]);
  });
  it('gives nobody else’s journal away', async () => {
    const other = await world({ db: w.db, name: 'Other Ltd' }), j = await enter(other, '2026-10-05', 'Theirs', 1_000, { approve: false }); await decideJournal(other.as('manager'), j.id, false, 'No');
    await expect(start(w, j.id, { instead: true })).rejects.toThrow(/not found/); await expect(enter(w, '2026-10-05', 'Mine', 1_000, { replaces: j.id })).rejects.toThrow(/not found/); await expect(enter(w, '2026-10-05', 'Mine', 1_000, { startedFrom: j.id })).rejects.toThrow();
  });
});

describe('journals that come out by themselves the month after', () => {
  let w: World;
  const cost = (at: Day) => balanceOf(w.as('manager'), w.acc('7020'), at), late = (date: Day, on: Day, amount = 50_000, o: object = {}) => enter(w, date, 'Late electricity bill', 0, { lines: [L(w, '7020', amount), L(w, '2120', 0, amount)], autoReverseOn: on, ...o });
  beforeAll(async () => { w = await world(); });
  afterAll(() => w.db.close());

  it('posts both halves when it is approved', async () => {
    const j = await late('2026-10-14', '2026-11-01');
    expect(j.end).toEqual({ number: expect.stringMatching(/^JNL-\d+$/), date: '2026-11-01' });
    expect([await cost('2026-10-13'), await cost('2026-10-14'), await cost('2026-10-31'), await cost('2026-11-01')]).toEqual([0, 50_000, 50_000, 0]);
    const [r] = await w.db.q('select id, status, source, description from journals where number = $1 and org_id = $2', [j.end!.number, w.org.id]);
    expect(r).toMatchObject({ status: 'posted', source: 'reversal', description: `Reversal of ${j.number}: it was set to come out on this day` }); expect(await codes(w, r.id)).toEqual({ 2120: 50_000, 7020: -50_000 });
    // NewBooks did this, not the person who approved the first half.
    expect((await eventsFor(w.as('manager'), [r.id])).map((e) => [e.action, e.actor])).toEqual([['posted', 'system']]);
    // It still counts for the month it was for, so it can be used again but not corrected.
    expect(await start(w, j.id)).toMatchObject({ reverse: true, correction: false }); expect(await start(w, j.id, { instead: true })).toBeNull();
    expect(await sweep(w.as('system'))).toBeTruthy(); expect((await w.db.q("select count(*)::int as n from journals where org_id = $1 and source = 'reversal'", [w.org.id]))[0].n).toBe(1);
  });
  it('is only for a later day, close enough to post to', async () => {
    await expect(late('2026-10-14', '2026-10-14')).rejects.toThrow(/later day/); await expect(late('2026-10-14', '2026-10-01')).rejects.toThrow(/later day/); await expect(late('2026-10-14', '2031-11-01')).rejects.toThrow(/too far/);
  });
  it('catches up those approved before NewBooks did this by itself', async () => {
    const before = [await cost('2026-09-30'), await cost('2026-10-31')], old = await late('2026-08-31', '2026-09-01', 7_000, { approve: false }), ahead = await late('2026-10-14', '2026-11-01', 3_000, { approve: false });
    // What approving did then.
    for (const j of [old, ahead]) await w.db.q("update journals set status = 'posted', posted_by = $2, posted_at = nb_now() where id = $1", [j.id, w.as('manager').userId]);
    expect(await cost('2026-09-30')).toBe(before[0] + 7_000);
    const n = async () => (await w.db.q("select count(*)::int as n from journals where org_id = $1 and source = 'reversal'", [w.org.id]))[0].n, was = await n();
    await sweep(w.as('system')); expect(await n()).toBe(was + 2); await sweep(w.as('system')); expect(await n()).toBe(was + 2);
    expect([await cost('2026-08-31'), await cost('2026-09-01'), await cost('2026-10-31'), await cost('2026-11-01')]).toEqual([before[0] + 7_000, before[0], before[1] + 3_000, 0]);
  });
  it('uses the first open day when that month has been closed', async () => {
    for (const d of ['2026-04-01', '2026-05-01', '2026-06-01', '2026-07-01', '2026-08-01']) await w.db.q("update periods set status = 'closed' where org_id = $1 and start_date = $2", [w.org.id, d]);
    const j = await late('2026-09-10', '2026-09-20', 1_000, { approve: false }); await w.db.q("update periods set status = 'closed' where org_id = $1 and start_date = '2026-09-01'", [w.org.id]);
    // The month it is for is closed, so neither half can be posted there.
    await expect(decideJournal(w.as('manager'), j.id, true)).rejects.toThrow(/closed/); expect(await status(w, j.id)).toBe('pending');
    await w.db.q("update periods set status = 'open' where org_id = $1 and start_date = '2026-09-01'", [w.org.id]); await withdrawJournal(w.as('accountant'), j.id);
    const k = await late('2026-09-10', '2026-10-01', 2_000, { approve: false }); await w.db.q("update journals set status = 'posted', posted_by = $2, posted_at = nb_now() where id = $1", [k.id, w.as('manager').userId]);
    for (const d of ['2026-09-01', '2026-10-01']) await w.db.q("update periods set status = 'closed' where org_id = $1 and start_date = $2", [w.org.id, d]);
    w.at('2026-11-05'); await sweep(w.as('system'));
    expect(await w.db.q('select r.date from journals j join journals r on r.id = j.reversed_by where j.id = $1', [k.id])).toEqual([{ date: '2026-11-01' }]);
    for (const d of ['2026-09-01', '2026-10-01']) await w.db.q("update periods set status = 'open' where org_id = $1 and start_date = $2", [w.org.id, d]); w.at('2026-10-14');
  });
  it('takes out both halves when it was a mistake', async () => {
    const before = [await cost('2026-10-31'), await cost('2026-11-01')], j = await late('2026-10-20', '2026-11-01', 9_000);
    expect(await cost('2026-10-31')).toBe(before[0] + 9_000);
    await expect(reverseManual(w.as('accountant'), j.id, '2026-10-21', 'Ours')).rejects.toThrow(/role/); await expect(reverseManual(w.as('manager'), j.id, '2026-10-21', ' ')).rejects.toThrow(/reason/);
    const r = await reverseManual(w.as('manager'), j.id, '2026-10-21', 'Not our meter');
    // Neither month shows that it was ever there.
    expect([await cost('2026-10-31'), await cost('2026-11-01')]).toEqual(before);
    await expect(reverseManual(w.as('manager'), j.id, '2026-10-21', 'Again')).rejects.toThrow(`${j.number} has already been reversed.`);
    expect(await start(w, j.id)).toBeNull(); expect(await start(w, j.id, { instead: true })).toMatchObject({ correction: true, reverse: true });
    // The person who did it is named, and so is what took it out.
    expect((await eventsFor(w.as('manager'), [r.id])).map((e) => [e.action, e.actor_name])).toEqual([['posted', 'manager']]);
    const rows = (await run(w.as('auditor'), 'manual-journals', { from: '2026-10-01', to: '2026-10-31' })).result.rows.map((x) => x.cells);
    expect(rows.find((x) => x.number === j.number)).toMatchObject({ status: `Reversed by ${r.number}` }); expect(rows.filter((x) => String(x.status).startsWith('Reversed'))).toHaveLength(1); expect(rows.some((x) => x.status === 'Posted')).toBe(true);
    expect((await invariants(w)).why).toEqual([]);
  });
  it('leaves one alone when its month is closed, because it has come out already', async () => {
    const j = await late('2026-10-21', '2026-11-01', 4_000); for (const s of ['closed', 'open']) {
      await w.db.q('update periods set status = $2 where org_id = $1 and start_date = \'2026-10-01\'', [w.org.id, s]);
      if (s === 'closed') await expect(reverseManual(w.as('manager'), j.id, '2026-11-02', 'Late news')).rejects.toThrow(/October 2026 is closed, and JNL-\d+ came out again in the month after/);
    }
  });
});
