import { beforeAll, describe, expect, it } from 'vitest';
import { type World, invariants, world } from './world';
import { amounts, answers, book, buy, closeTo, joinery, states, taxAnswers, todo } from './company';
import { company, companyNumber, dropOfficer, officers, saveCompany, saveOfficer } from '@/server/domain/company';
import { reopenPeriod } from '@/server/domain/close';
import { disposeAsset, runDepreciation } from '@/server/domain/assets';
import { balanceOf, periodFor } from '@/server/domain/ledger';
import { accountsDue, approveAccounts, type Before, CURRENCY, beginAccounts, checks, document, dropAccounts, made, postDeferred, postTax, remindYearly, saveBefore, saveKind, saveQuestions, undoApproval, years } from '@/server/domain/yearly';
import { computation, finalReturn, formFor, lentFrom, returnToSend, saveAdjustments, saveGear, saveOutside, saveTaxQuestions, taxReturn, undoFinal } from '@/server/domain/ct-return';
import { at, inner, markOf, readXml, words, wordsAt } from '@/server/connect/xml';
import { totals } from '@/server/filing/figures';
import { sweep } from '@/server/domain/automation';

const ok = async (w: World) => expect(await invariants(w)).toEqual({ ok: true, why: [] });
const tasks = async (w: World, kind: string) => (await w.db.q("select title, detail, due_on from tasks where org_id = $1 and kind = $2 and status = 'open' order by title", [w.org.id, kind]));

describe('the company', () => {
  it('writes the number as Companies House does, and knows where it was registered', () => {
    expect(companyNumber(' 9905 551 ')).toEqual({ number: '09905551', registered_in: 'EW' }); expect(companyNumber('sc12345')).toEqual({ number: 'SC012345', registered_in: 'SC' });
    expect(companyNumber('NI061234')).toEqual({ number: 'NI061234', registered_in: 'NI' }); expect(companyNumber('R0000123')).toEqual({ number: 'R0000123', registered_in: 'NI' });
    for (const other of ['', 'OC301234', '123456789', '00000000', 'CE001234', 'abc']) expect(companyNumber(other)).toBeNull();
  });
  it('takes the reference from HMRC\'s letters with or without the office in front', async () => {
    const w = await joinery('2026-04-20'), save = (utr: string) => saveCompany(w.as('accountant'), { limited_by: 'shares', activity: 'Joinery', formed_on: '2025-04-01', office: '', utr });
    await save('123 99012 34567'); expect((await company(w.as('auditor'))).utr).toBe('9901234567');
    await save('9901234567'); expect(await company(w.as('auditor'))).toMatchObject({ utr: '9901234567', office: ['3 Saddler Row', 'Tarnwick TW3 1AB'], number: '99055512' });
    await expect(save('990123')).rejects.toThrow(/ten digits/); await save(''); expect((await company(w.as('auditor'))).utr).toBeNull();
    await expect(saveCompany(w.as('assistant'), { limited_by: 'shares', activity: 'Joinery', formed_on: '2025-04-01', office: '', utr: '' })).rejects.toThrow(/role/);
  });
  it('keeps directors who have left, and those who signed', async () => {
    const w = await joinery('2026-04-20'), c = w.as('accountant');
    await saveOfficer(c, { name: 'Added by mistake', role: 'director', starts_on: '2026-01-01', ends_on: null });
    await dropOfficer(c, (await officers(c)).find((o) => o.name === 'Added by mistake')!.id); expect((await officers(c)).map((o) => o.name)).toEqual(['Ines Marlow']);
    await expect(saveOfficer(c, { name: 'X', role: 'director', starts_on: '2026-01-02', ends_on: '2026-01-01' })).rejects.toThrow(/can't be before/);
  });
});

describe('when things are due', () => {
  it('counts nine months to the same day, and a month end stays a month end', () => {
    expect(accountsDue('2025-04-01', '2026-03-31', null)).toBe('2026-12-31'); expect(accountsDue('2025-07-01', '2026-06-30', '2019-06-04')).toBe('2027-03-31');
    expect(accountsDue('2025-03-01', '2026-02-28', null)).toBe('2026-11-30'); expect(accountsDue('2025-06-06', '2026-06-05', null)).toBe('2027-03-05');
  });
  it('gives first accounts for more than a year until nine months after the first birthday, or three months after they end', () => {
    expect(accountsDue('2025-11-20', '2027-03-31', '2025-11-20')).toBe('2027-08-20'); // 21 months after it was formed.
    expect(accountsDue('2025-10-02', '2027-03-31', '2025-10-02')).toBe('2027-07-02'); expect(accountsDue('2025-10-01', '2027-03-31', '2025-10-01')).toBe('2027-07-01');
    expect(accountsDue('2025-09-30', '2027-03-31', '2025-09-30')).toBe('2027-06-30'); // Both come to the same day.
    expect(accountsDue('2025-04-01', '2026-03-31', '2025-04-01')).toBe('2026-12-31'); // A first year of exactly twelve months is like any other.
  });
});

describe('a first year, from the ledger to the signature', () => {
  let w: World, id: string;
  const mgr = () => w.as('manager'), acc = () => w.as('accountant'), look = async () => { const m = await made(acc(), id); return { m, list: await checks(acc(), m) }; };
  beforeAll(async () => {
    w = await joinery('2026-04-20', { details: false });
    await book(w, '2025-04-01', 'Shares issued', { 3000: -100 });
    await buy(w, '2025-05-10', 'Panel saw', '0040', 12_000, 60); await buy(w, '2025-05-10', 'Delivery van', '0040', 9_000, 48);
    await book(w, '2025-06-01', 'Loan from the bank', { 2300: -15_000 });
    await book(w, '2025-09-30', 'Sales', { 4000: -96_400.5 });
    await book(w, '2025-09-30', 'Costs', { 5000: 31_200.25, 6000: 24_000, 7000: 9_600, 7210: 240.4, 7310: 950, 7510: 610.1 });
    await book(w, '2026-02-15', 'Dividend', { 3050: 5_000 });
    await runDepreciation(acc(), (await periodFor(mgr(), '2026-03-31')).id);
  }, 60_000);

  it('asks for the company\'s details before anything else', async () => {
    await expect(beginAccounts(acc(), '2026-03-31')).rejects.toThrow('Fill in the company\'s details first. Still missing: the day it was formed and what it does.');
    await saveCompany(acc(), { limited_by: 'shares', activity: 'Making and fitting wooden windows', formed_on: '2025-04-01', office: '', utr: '' });
    await saveOfficer(acc(), { name: 'Ines Marlow', role: 'director', starts_on: '2025-04-01', ends_on: null });
    await expect(beginAccounts(w.as('assistant'), '2026-03-31')).rejects.toThrow(/role/); await expect(beginAccounts(acc(), '2026-06-30')).rejects.toThrow(/no year that ends/);
  });
  it('lists the years with what is due when, and puts the one that is over on somebody\'s list', async () => {
    expect((await years(acc())).map((y) => [y.from, y.to, y.over, y.elsewhere, y.due])).toEqual([
      ['2026-04-01', '2027-03-31', false, false, { accounts: '2027-12-31', tax: ['2028-01-01'], returns: '2028-03-31' }], ['2025-04-01', '2026-03-31', true, false, { accounts: '2026-12-31', tax: ['2027-01-01'], returns: '2027-03-31' }]]);
    await sweep(w.as('system'));
    expect(await tasks(w, 'start_yearly')).toEqual([{ title: 'Start the yearly accounts to 31 Mar 2026', detail: 'Companies House needs them by 31 Dec 2026. The corporation tax is due by 1 Jan 2027, and the tax return by 31 Mar 2027.', due_on: '2026-06-30' }]);
  });
  it('makes them up from the ledger, in whole pounds that add up', async () => {
    id = await beginAccounts(acc(), '2026-03-31');
    await expect(beginAccounts(acc(), '2026-03-31')).rejects.toThrow(/started already/); expect(await tasks(w, 'start_yearly')).toEqual([]);
    const { m } = await look(), a = amounts(m), t = totals(a);
    // 11 months of £200 for the saw and £187.50 for the van.
    expect(a).toMatchObject({ materials: 31_200, staff: 24_000, depreciation: 4_263, interest_out: 610, tangible: 16_737, loans_later: 15_000, share_capital: 100 });
    expect([t.before, t.net, t.equity]).toEqual([25_537, 20_637, 20_637]); expect([m.row.framework, m.first, m.figures.opening, m.figures.dividends]).toEqual(['micro', true, 0, 5_000]);
    expect(m.figures.assets).toEqual([{ code: '0040', name: 'Plant and machinery', kind: 'tangible', cost: { start: 0, added: 21_000, gone: 0, end: 21_000 }, used: { start: 0, added: 4_263, gone: 0, end: 4_263 } }]);
  });
  it('says what is missing, one thing at a time', async () => {
    const { list } = await look();
    expect(todo(list)).toEqual(['months', 'questions', 'tax']); expect(list.find((c) => c.key === 'months')!.detail).toMatch(/^April 2025, May 2025, June 2025 and 3 more are still open\.$/);
    expect(list.find((c) => c.key === 'tax')!.detail).toMatch(/Finish the tax return's figures first/);
    await expect(approveAccounts(mgr(), id, { on: '2026-04-18', by: 'x' })).rejects.toThrow(/can't be approved until these are done: every month closed; what the ledger can't know; the tax in the accounts\./);
    await closeTo(w, '2026-03-31');
  });
  it('works out the tax from the same figures, and puts it in a month that is closed', async () => {
    const { m } = await look(), [r] = m.tax.each;
    expect(todo(r.checks)).toEqual(['questions', 'accounts', 'utr', 'declared']); expect(m.tax.ready).toBe(false); await expect(postTax(mgr(), id)).rejects.toThrow(/Finish the tax return/);
    await saveTaxQuestions(acc(), r.row.id, taxAnswers());
    const { m: next, list } = await look(), [now] = next.tax.each;
    // £25,537 and depreciation of £4,263 and entertaining of £240, less £21,000 of equipment: £9,040 at 19%.
    expect([now.worked.plant.total, now.worked.profit, now.worked.payable]).toEqual([21_000, 9_040, 171_760]); expect(next.tax.ready).toBe(true);
    expect(list.find((c) => c.key === 'tax')).toMatchObject({ state: 'todo', detail: 'The tax return comes to £1,717.60, and the accounts have £0.00.' });
    await expect(postTax(acc(), id)).rejects.toThrow(/role/);
    const j = await postTax(mgr(), id), [saved] = await w.db.q('select date, status from journals where number = $1 and org_id = $2', [j.number, w.org.id]);
    expect([j.amount, saved]).toEqual([171_760, { date: '2026-03-31', status: 'posted' }]);
    expect((await w.db.q("select status from periods where org_id = $1 and end_date = '2026-03-31'", [w.org.id]))[0].status).toBe('closed');
    expect((await w.db.q("select summary from audit_log where org_id = $1 and entity_type = 'period' and action = 'reopened'", [w.org.id]))[0].summary).toMatch(/^March 2026 was opened to post J\S+, corporation tax for the year to 31 Mar 2026, and closed again$/);
    expect(await balanceOf(mgr(), w.acc('2240'), '2026-03-31')).toBe(-171_760); await expect(postTax(mgr(), id)).rejects.toThrow(/already have this amount/); await ok(w);
    // The tax doesn't move the profit it was worked out from.
    const after = await look(); expect([totals(amounts(after.m)).before, amounts(after.m).tax, after.m.tax.owed]).toEqual([25_537, 1_718, 171_760]); expect(todo(after.list)).toEqual(['questions']);
  });
  it('can be read as a draft at any time', async () => {
    for (const copy of ['members', 'public'] as const) { const { html } = await document(acc(), id, copy); expect(html).toContain('Draft'); expect(html).toContain('Marlow Joinery Ltd'); expect(html).not.toMatch(/undefined|NaN|\[object/); }
  });
  it('is signed by a director once everything is done, and stays as it was', async () => {
    await saveQuestions(acc(), id, await answers(w, id, { told: { people: 2, security: 'a charge over the panel saw' } }));
    const { m, list } = await look(), [ines] = m.officers; expect(todo(list)).toEqual([]);
    await expect(approveAccounts(acc(), id, { on: '2026-04-18', by: ines.id })).rejects.toThrow(/role/); await expect(approveAccounts(mgr(), id, { on: '2026-03-31', by: ines.id })).rejects.toThrow(/after 31 Mar 2026/);
    await expect(approveAccounts(mgr(), id, { on: '2026-04-21', by: ines.id })).rejects.toThrow(/no later than today/); await expect(approveAccounts(mgr(), id, { on: '2026-04-18', by: '00000000-0000-0000-0000-000000000000' })).rejects.toThrow(/director on 18 Apr 2026/);
    await approveAccounts(mgr(), id, { on: '2026-04-18', by: ines.id });
    const { row, html } = await document(w.as('auditor'), id, 'members'), open = (await document(w.as('auditor'), id, 'public')).html;
    expect(row).toMatchObject({ status: 'approved', approved_on: '2026-04-18', signer: 'Ines Marlow', approver: 'manager' });
    for (const page of [html, open]) { expect(page).not.toContain('Draft'); expect(page).toContain('Ines Marlow'); expect(page).toMatch(/18 April 2026/); }
    // The public copy leaves the profit out, because nobody asked for it to be there.
    expect(html).toContain('96,40'); expect(open).not.toContain('96,40'); expect(open.startsWith('<?xml version="1.0"?>')).toBe(true);
  });
  it('locks the months it was made from, and everything that was signed', async () => {
    const mar = await periodFor(mgr(), '2026-03-31');
    await expect(reopenPeriod(mgr(), mar.id, 'Late bill')).rejects.toThrow('March 2026 is part of the yearly accounts to 31 Mar 2026, which the directors have approved. Take the approval back first, or put the change in a later month.');
    await expect(w.db.q("update periods set status = 'open' where id = $1", [mar.id])).rejects.toThrow(/March 2026 is part of yearly accounts/);
    await expect(saveQuestions(acc(), id, await answers(w, id))).rejects.toThrow(/Take the approval back first/); await expect(saveKind(acc(), id, 'small')).rejects.toThrow(/approved/); await expect(dropAccounts(acc(), id)).rejects.toThrow(/approved/);
    await expect(w.db.q("update yearly_accounts set framework = 'small' where id = $1", [id])).rejects.toThrow(/can't be changed once they are approved/); await expect(w.db.q('delete from yearly_accounts where id = $1', [id])).rejects.toThrow(/can't be removed/);
    const [ines] = await officers(acc()); await expect(dropOfficer(acc(), ines.id)).rejects.toThrow(/has signed accounts/);
    await expect(saveCompany(acc(), { limited_by: 'shares', activity: 'Joinery', formed_on: '2025-05-01', office: '', utr: '' })).rejects.toThrow(/Remove them before you change the day/);
  });
  it('goes back to a draft with a reason, and only until it has been sent', async () => {
    await expect(undoApproval(mgr(), id, ' ')).rejects.toThrow(/Say why/); await expect(undoApproval(acc(), id, 'x')).rejects.toThrow(/role/);
    await undoApproval(mgr(), id, 'A bill was left out'); expect((await document(acc(), id, 'members')).html).toContain('Draft');
    const mar = await periodFor(mgr(), '2026-03-31'); await reopenPeriod(mgr(), mar.id, 'The bill that was left out'); await closeTo(w, '2026-03-31');
    await approveAccounts(mgr(), id, { on: '2026-04-20', by: (await officers(acc()))[0].id });
    await w.db.q("insert into filings (org_id, kind, entity_id, title, practice, test, status, body, follow, sent_by) values ($1,'accounts',$2,'Accounts',true,true,'waiting','{}','{}',$3)", [w.org.id, id, mgr().userId]);
    await expect(undoApproval(mgr(), id, 'Again')).rejects.toThrow(/have been sent, so they can't be changed/);
  });
});

/** A finished year, from the questions to the signature. Every month in it is closed first. */
async function finish(w: World, to: string, on: string, x: Parameters<typeof answers>[2] = {}, tax: Parameters<typeof taxAnswers>[0] = {}): Promise<string> {
  const c = w.as('accountant'), m = w.as('manager'), id = await beginAccounts(c, to);
  await closeTo(w, to); await saveQuestions(c, id, await answers(w, id, x));
  for (const r of (await made(c, id)).returns) await saveTaxQuestions(c, r.id, taxAnswers(tax));
  if (Math.abs((await made(c, id)).tax.owed) >= 100) await postTax(m, id);
  await approveAccounts(m, id, { on, by: (await officers(c))[0].id });
  return id;
}

describe('the year after, with a loan to the director and a van sold', () => {
  let w: World, first: string, id: string, van: string;
  const acc = () => w.as('accountant'), mgr = () => w.as('manager'), look = async () => { const m = await made(acc(), id); return { m, list: await checks(acc(), m) }; };
  beforeAll(async () => {
    w = await joinery('2026-04-20');
    await book(w, '2025-04-01', 'Shares issued', { 3000: -100 }); await buy(w, '2025-05-10', 'Panel saw', '0040', 12_000, 60); van = await buy(w, '2025-05-10', 'Delivery van', '0040', 9_000, 48);
    await book(w, '2025-09-30', 'The year', { 4000: -96_400.5, 5000: 31_200.25, 6000: 24_000, 7000: 9_600 });
    await runDepreciation(acc(), (await periodFor(mgr(), '2026-03-31')).id);
    first = await finish(w, '2026-03-31', '2026-04-18', { told: { people: 2, commitments: [{ what: 'Rent until 2028', amount: 19_200, before: 0, kind: 'other' }], people_before: null } });
    w.at('2027-04-15');
    await book(w, '2026-07-01', 'Lent to Ines Marlow', { 2250: 3_000 }); await book(w, '2027-02-01', 'Repaid by Ines Marlow', { 2250: -3_000 });
    await runDepreciation(acc(), (await periodFor(mgr(), '2026-07-31')).id); await disposeAsset(acc(), van, '2026-08-20', 6_000_00, w.bank, 'Sold to a neighbour');
    await buy(w, '2026-09-01', 'Volvo estate', '0040', 24_000, 48);
    await book(w, '2026-10-31', 'The year', { 4000: -120_300.2, 5000: 40_100, 6000: 26_000, 7000: 9_600 });
    await runDepreciation(acc(), (await periodFor(mgr(), '2027-03-31')).id); await closeTo(w, '2027-03-31');
    id = await beginAccounts(acc(), '2027-03-31');
  }, 60_000);

  it('takes last year\'s figures from what was signed, and most of the answers with them', async () => {
    const { m, list } = await look(), was = await made(acc(), first);
    expect(m.before).toEqual(was.figures); expect(m.off).toBeNull(); expect(m.figures.opening).toBe(was.figures.amounts.retained); expect([m.told.people_before, m.told.people, m.row.answers.done]).toEqual([2, 2, false]);
    expect(m.told.commitments).toEqual([{ what: 'Rent until 2028', amount: 19_200, before: 19_200, kind: 'other' }]);
    expect(states(list)).toMatchObject({ before: 'done', opening: 'done', months: 'done', questions: 'todo', loans: 'done', tax: 'todo' });
  });
  it('shows what the van cost leaving the books, from where last year ended', async () => {
    const { m } = await look(), [plant] = m.figures.assets, was = (await made(acc(), first)).figures.assets[0];
    expect(plant.cost).toEqual({ start: 21_000, added: 24_000, gone: 9_000, end: 36_000 });
    // By August the van had lost 15 months of £187.50. The saw has lost 23 months of £200 by the end, and the car 7 of £500.
    expect(plant.used).toEqual({ start: was.used.end, added: 6_651, gone: 2_813, end: 4_600 + 3_500 }); expect([was.used.end, 4 * 187.5 + 2_400 + 3_500]).toEqual([4_262, 6_650]);
  });
  it('wants a loan to a director shown even when it was paid back in the year', async () => {
    const { m, list } = await look();
    expect(m.overdrawn).toEqual([{ id: w.acc('2250'), code: '2250', name: 'Directors\' loan accounts', start: 0, lent: 300_000, repaid: 300_000, end: 0, most: 300_000 }]);
    // The row is there already, because there is only one director. The terms aren't something the ledger knows.
    expect(m.told.loans).toEqual([{ officer: m.officers[0].id, terms: '', start: 0, lent: 3_000, repaid: 3_000, dropped: 0 }]);
    await expect(saveQuestions(acc(), id, await answers(w, id))).rejects.toThrow(/terms of each loan/);
    await saveQuestions(acc(), id, await answers(w, id, { told: { loans: [] } })); expect((await look()).list.find((c) => c.key === 'loans')).toMatchObject({ state: 'todo', detail: 'Directors owed the company as much as £3,000.00 during the year. It has to be shown, although it was paid back.' });
    await saveQuestions(acc(), id, await answers(w, id, { told: { loans: m.told.loans.map((l) => ({ ...l, terms: 'No interest, repayable on demand' })) } })); expect(states((await look()).list).loans).toBe('done');
    expect(list.find((c) => c.key === 'loans')).toMatchObject({ state: 'done' }); expect(lentFrom((await look()).m)).toEqual({ lent: [], owing: 0 });
  });
  it('asks what the car is, and charges tax on what the van fetched', async () => {
    const r = (await look()).m.returns[0].id, { mine } = await taxReturn(acc(), r), car = mine.gear.find((g) => g.name === 'Volvo estate')!;
    expect(mine.carried).toBe('here'); expect(mine.input.pools).toEqual({ main: 0, special: 0 }); expect(mine.gear.map((g) => [g.name, g.plant])).toEqual([['Delivery van', 'main'], ['Volvo estate', null]]);
    expect(mine.checks.find((c) => c.key === 'gear')).toMatchObject({ state: 'todo', detail: 'Say what Volvo estate is, because different kinds have different allowances.' });
    await expect(saveGear(acc(), { [car.id]: 'spaceship' })).rejects.toThrow(/Choose what/); await saveGear(acc(), { [car.id]: 'high' }); await saveTaxQuestions(acc(), r, taxAnswers());
    const { mine: now } = await taxReturn(acc(), r); expect(now.ready).toBe(true);
    // Nothing was left in the main pool, so all £6,000 is taxed. The car goes in the special rate pool at 6%.
    expect(now.worked.plant).toMatchObject({ aia: 0, total: 1_440, charges: 6_000 }); expect(now.worked.left.pools).toEqual({ main: 0, special: 22_560 }); expect(now.spent).toEqual({ ledger: 2_400_000, register: 2_400_000 });
  });
  it('doesn\'t let last year be reopened under it, and can be dropped while nobody has approved it', async () => {
    await postTax(mgr(), id); const { m, list } = await look(); expect(todo(list)).toEqual([]);
    expect(m.tax.owed).toBe(m.tax.posted); await ok(w);
    await undoApproval(mgr(), first, 'To see what happens'); expect((await look()).list.find((c) => c.key === 'before')).toMatchObject({ state: 'todo', detail: 'The accounts to 31 Mar 2026 haven\'t been approved, so their figures can still change.' });
    await dropAccounts(acc(), id); expect((await years(acc())).map((y) => [y.to, y.accounts?.status, y.returns.length])).toEqual([['2028-03-31', undefined, 0], ['2027-03-31', undefined, 0], ['2026-03-31', 'draft', 1]]);
  });
});

describe('a tax return, from the figures to the declaration', () => {
  let w: World, id: string, rid: string, saw: string;
  const acc = () => w.as('accountant'), mgr = () => w.as('manager'), BANK = { bank: 'Tarnwick & District Bank', sort: '40-11-22', account: '0012 3456', name: 'Marlow Joinery Ltd' }, ines = { name: 'Ines Marlow', as: 'Director' };
  const byBox = async (who = acc(), r = rid) => { const f = await formFor(who, r), out: Record<string, string[]> = {}; for (const b of f.boxes) (out[b.box] ??= []).push(b.value); return { ...f, at: out }; };
  beforeAll(async () => {
    w = await joinery('2026-04-20');
    await book(w, '2025-04-01', 'Shares issued', { 3000: -100 }); saw = await buy(w, '2025-05-10', 'Panel saw', '0040', 12_000, 60);
    await book(w, '2025-09-30', 'The year', { 4000: -96_400, 5000: 31_200, 6000: 24_000, 7000: 9_600 });
    await runDepreciation(acc(), (await periodFor(mgr(), '2026-03-31')).id); await closeTo(w, '2026-03-31');
    id = await beginAccounts(acc(), '2026-03-31'); await saveQuestions(acc(), id, await answers(w, id, { told: { people: 2 } }));
    rid = (await made(acc(), id)).returns[0].id;
  }, 60_000);

  it('shows the form as it stands, before anybody has declared it', async () => {
    const f = await byBox();
    // £29,400 of profit and £2,200 of depreciation, less £12,000 for the saw: £19,600 at 19%.
    expect([f.final, f.lacks, f.at['1'], f.at['2'], f.at['3'], f.at['30'], f.at['35'], f.at['145'], f.at['315'], f.at['345'], f.at['525'], f.at['690']]).toEqual([false, [], ['Marlow Joinery Ltd'], ['99055512'], ['9901234567'], ['1 April 2025'], ['31 March 2026'], ['£96,400'], ['£19,600'], ['£3,724.00'], ['£3,724.00'], ['£12,000']]);
    expect(f.at['975'] ?? f.at['920']).toBeUndefined(); expect((await computation(acc(), rid)).html).toContain('Draft');
  });
  it('is only declared once everything else is done, by somebody who may', async () => {
    await expect(finalReturn(mgr(), rid, ines)).rejects.toThrow('What NewBooks can\'t know: Somebody has to answer some questions about tax.');
    await expect(saveTaxQuestions(acc(), rid, taxAnswers({ bank: { ...BANK, sort: '4011' } }))).rejects.toThrow(/six digits/); await expect(saveTaxQuestions(acc(), rid, taxAnswers({ bank: { ...BANK, bank: '£' } }))).rejects.toThrow(/name of the bank/);
    await saveTaxQuestions(acc(), rid, taxAnswers()); expect((await taxReturn(acc(), rid)).mine.checks.find((c) => c.key === 'bank')).toMatchObject({ state: 'note', detail: expect.stringMatching(/^HMRC asks for a bank account on every return/) });
    await saveTaxQuestions(acc(), rid, taxAnswers({ bank: BANK })); expect(states((await taxReturn(acc(), rid)).mine.checks)).toEqual({ questions: 'done', brought: 'done', gear: 'done', accounts: 'todo', utr: 'done', declared: 'todo' });
    await expect(finalReturn(mgr(), rid, ines)).rejects.toThrow('The accounts it goes with: The directors have to approve them first.');
    await postTax(mgr(), id); await approveAccounts(mgr(), id, { on: '2026-04-18', by: (await officers(acc()))[0].id });
    await expect(finalReturn(acc(), rid, ines)).rejects.toThrow(/role/); await expect(finalReturn(mgr(), rid, { name: ' ', as: 'Director' })).rejects.toThrow('The name of the person who declares the return is needed.');
    await expect(finalReturn(mgr(), rid, { name: 'Ines Marlow', as: '' })).rejects.toThrow(/What that person is in the company/);
    await finalReturn(mgr(), rid, ines); await expect(finalReturn(mgr(), rid, ines)).rejects.toThrow(/This return is final/);
  });
  it('keeps the figures, the computation and the form exactly as they were declared', async () => {
    const { mine } = await taxReturn(acc(), rid), f = await byBox(w.as('auditor')), page = (await computation(acc(), rid)).html;
    expect(mine.row).toMatchObject({ status: 'final', declared_by: 'Ines Marlow', declared_as: 'Director', finisher: 'manager' }); expect(mine.row.kept).toEqual(mine.worked);
    expect(mine.checks.find((c) => c.key === 'declared')).toMatchObject({ state: 'done', detail: expect.stringMatching(/^Ines Marlow, Director, declared it on \d+ \w+ \d{4}\.$/) }); expect(todo(mine.checks)).toEqual([]);
    expect([f.final, f.at['315'], f.at['525'], f.at['600'], f.at['920'], f.at['925'], f.at['930'], f.at['935'], f.at['975'], f.at['985']]).toEqual([true, ['£19,600'], ['£3,724.00'], ['£3,724.00'], ['Tarnwick & District Bank'], ['401122'], ['00123456'], ['Marlow Joinery Ltd'], ['Ines Marlow'], ['Director']]);
    expect(page).not.toContain('Draft'); expect(page).toContain('9901234567'); expect(page).not.toMatch(/undefined|NaN|\[object/);
    expect(await w.db.q("select kind, entity_type from automation_log where org_id = $1 and kind = 'tax_return'", [w.org.id])).toEqual([{ kind: 'tax_return', entity_type: 'tax_return' }]);
    expect((await w.db.q("select summary from audit_log where org_id = $1 and entity_type = 'tax_return' and action = 'declared'", [w.org.id]))[0].summary).toBe('Tax return to 31 Mar 2026 made final. Ines Marlow, Director, declared it. Tax to pay: £3,724.00.');
  });
  it('can\'t be changed afterwards, and nor can what it was made from', async () => {
    await expect(saveTaxQuestions(acc(), rid, taxAnswers())).rejects.toThrow(/This return is final/); await expect(saveAdjustments(acc(), rid, { kinds: {}, extras: [] })).rejects.toThrow(/final/); await expect(saveOutside(acc(), rid, 100)).rejects.toThrow(/final/);
    await expect(saveGear(acc(), { [saw]: 'special' })).rejects.toThrow('The return to 31 Mar 2026 is final, and Panel saw is on it.');
    await expect(undoApproval(mgr(), id, 'A bill was left out')).rejects.toThrow('The tax return for these accounts is final, so take that back first.');
    await expect(w.db.q("update tax_returns set form = 'x' where id = $1", [rid])).rejects.toThrow(/can't be changed once/); await expect(w.db.q('delete from tax_returns where id = $1', [rid])).rejects.toThrow(/can't be removed/);
  });
  it('goes to HMRC as the form that was declared, with the computation and the accounts that belong to it', async () => {
    await expect(returnToSend(mgr(), (await made(acc(), id)).returns[0].id, 'Company')).resolves.toBeTruthy();
    const s = await returnToSend(mgr(), rid, 'Company'), body = readXml(`<Body>${s.marked.xml}</Body>`), top = at(body, 'IRenvelope/CompanyTaxReturn'), [{ form }] = await w.db.q<{ form: string }>('select form from tax_returns where id = $1', [rid]);
    expect([s.utr, wordsAt(body, 'IRenvelope/IRheader/Keys/Key'), wordsAt(body, 'IRenvelope/IRheader/PeriodEnd'), wordsAt(body, 'IRenvelope/IRheader/Sender'), markOf(body)]).toEqual(['9901234567', '9901234567', '2026-03-31', 'Company', s.marked.mark]);
    expect(s.marked.xml).toContain(`<CompanyTaxReturn ReturnType="new">${form}<AttachedFiles>`);
    const [comp, accounts] = inner(at(top, 'AttachedFiles/XBRLsubmission'), '*').map((n) => ({ name: at(n, 'Instance/EncodedInlineXBRLDocument')!.attrs.Filename, page: Buffer.from(words(at(n, 'Instance/EncodedInlineXBRLDocument')), 'base64').toString('utf8') }));
    expect([comp.name, accounts.name]).toEqual(['computation-2026-03-31.html', 'accounts-2026-03-31.html']);
    // HMRC compares these three across the files: the company's number, its tax reference, and the day the period ended.
    expect(accounts.page).toMatch(/name="bus:UKCompaniesHouseRegisteredNumber"[^>]*>99055512</); expect(wordsAt(top, 'CompanyInformation/RegistrationNumber')).toBe('99055512');
    expect(comp.page).toMatch(/TaxReference"[^>]*>9901234567</); expect(comp.page).toContain('31/03/2026'); expect(accounts.page).not.toContain('Draft'); expect(accounts.page).toContain('Ines Marlow');
    for (const page of [comp.page, accounts.page]) expect(page.startsWith('<?xml')).toBe(false);
  });
  it('goes back to a draft with a reason, and the return after it waits for it', async () => {
    await expect(undoFinal(mgr(), rid, ' ')).rejects.toThrow(/Say why/); await expect(undoFinal(acc(), rid, 'x')).rejects.toThrow(/role/);
    await undoFinal(mgr(), rid, 'The bank account was wrong'); await expect(undoFinal(mgr(), rid, 'Again')).rejects.toThrow(/still a draft/);
    expect([(await taxReturn(acc(), rid)).mine.row.status, (await byBox()).final]).toEqual(['draft', false]); await expect(returnToSend(mgr(), rid, 'Company')).rejects.toThrow(/Only a return that somebody has declared/);
    w.at('2027-04-15');
    await book(w, '2026-10-31', 'The year', { 4000: -120_300, 5000: 40_100, 6000: 26_000, 7000: 9_600 }); await runDepreciation(acc(), (await periodFor(mgr(), '2027-03-31')).id);
    const next = await finish(w, '2027-03-31', '2027-04-12', { told: { people: 2 } }, { bank: BANK }), r2 = (await made(acc(), next)).returns[0].id;
    expect(todo((await taxReturn(acc(), r2)).mine.checks)).toEqual(['prev', 'declared']);
    await expect(finalReturn(mgr(), r2, ines)).rejects.toThrow('The return before this one: The return to 31 Mar 2026 isn\'t final, so what it carries forward can still change.');
    await finalReturn(mgr(), rid, ines); await finalReturn(mgr(), r2, ines);
    await expect(undoFinal(mgr(), rid, 'Again')).rejects.toThrow('The return to 31 Mar 2027 was worked out from what this one carries forward. Take that one back first.');
    // The profit before depreciation. Nothing is left to claim on the saw, because all of it was claimed in the first year.
    expect((await byBox(acc(), r2)).at['315']).toEqual(['£44,600']);
  });
  it('can\'t be taken back once it has been sent', async () => {
    const r2 = (await w.db.q<{ id: string }>("select id from tax_returns where org_id = $1 and ends_on = '2027-03-31'", [w.org.id]))[0].id;
    await w.db.q("insert into filings (org_id, kind, entity_id, title, practice, test, status, body, follow, sent_by) values ($1,'ct',$2,'Company tax return',true,true,'waiting','{}','{}',$3)", [w.org.id, r2, mgr().userId]);
    await expect(undoFinal(mgr(), r2, 'Again')).rejects.toThrow(/ha(s|ve) been sent, so (it|they) can't be changed/);
    await ok(w);
  });
});

describe('a small company', () => {
  let w: World, id: string;
  const acc = () => w.as('accountant'), mgr = () => w.as('manager'), look = async () => { const m = await made(acc(), id); return { m, list: await checks(acc(), m) }; };
  beforeAll(async () => {
    w = await joinery('2026-04-20');
    await book(w, '2025-04-01', 'Shares issued', { 3000: -1_000 }); await buy(w, '2025-04-10', 'Panel saw', '0040', 60_000, 120);
    await book(w, '2025-09-30', 'The year', { 4000: -1_640_000, 5000: 700_000, 6000: 520_000, 7000: 60_000, 7210: 1_000 });
    await runDepreciation(acc(), (await periodFor(mgr(), '2026-03-31')).id); await closeTo(w, '2026-03-31'); id = await beginAccounts(acc(), '2026-03-31');
  }, 60_000);
  it('is made up as one from the start when it is too big for the shorter kind', async () => {
    const { m, list } = await look(); expect(m.row.framework).toBe('small');
    expect(list.find((c) => c.key === 'shares')).toMatchObject({ state: 'todo', detail: 'The ledger has £1,000 of share capital, and the shares listed come to £0.' });
    await saveQuestions(acc(), id, await answers(w, id, { told: { people: 14 }, small: { shares: [{ kind: 'Ordinary shares of £1 each', number: 1_000, nominal: 1_000 }] } })); expect(states((await look()).list).shares).toBe('done');
    expect((await look()).m.row.answers.small.lives).toEqual({ '0040': '10 years' });
    await saveKind(acc(), id, 'micro'); expect((await look()).list.find((c) => c.key === 'size')).toMatchObject({ state: 'todo' }); await saveKind(acc(), id, 'small');
  });
  it('sets out how the tax comes about, and what it will be later', async () => {
    const r = (await look()).m.returns[0]; await saveTaxQuestions(acc(), r.id, taxAnswers()); await postTax(mgr(), id);
    let { m, list } = await look(); const [t] = m.tax.each, before = totals(amounts(m)).before;
    // £359,000 less £6,000 of depreciation, then £7,000 back and £60,000 of equipment off: £300,000 at the main rate.
    expect([before, t.worked.profit, t.worked.payable]).toEqual([353_000, 300_000, 7_500_000]);
    expect(list.find((c) => c.key === 'deferred')).toMatchObject({ state: 'note', detail: 'The tax allowances on equipment have run ahead of its depreciation. The tax on that is about £13,500, and the ledger has £0.' });
    await expect(postDeferred(acc(), id)).rejects.toThrow(/role/); expect((await postDeferred(mgr(), id)).amount).toBe(13_500_00); await expect(postDeferred(mgr(), id)).rejects.toThrow(/already have/);
    ({ m, list } = await look()); expect([amounts(m).deferred_tax, amounts(m).tax, amounts(m).tax_later]).toEqual([13_500, 75_000, 13_500]); expect(list.some((c) => c.key === 'deferred')).toBe(false); expect(states(list).tax).toBe('done');
    const note = m.told.small!.tax!; expect(note).toMatchObject({ rate: 25, current: 75_000, deferred: 13_500, earlier: 0 });
    expect(note.steps.map((s) => [s.what, s.amount])).toEqual([['Costs that can\'t be deducted for tax', 250], ['Depreciation, less the tax allowances on equipment', -13_500], ['Deferred tax', 13_500]]);
    expect(before * 0.25 + note.steps.reduce((a, s) => a + s.amount, 0)).toBe(totals(amounts(m)).tax); await ok(w);
  });
  it('is signed, and its figures and tax note go into next year\'s accounts', async () => {
    await approveAccounts(mgr(), id, { on: '2026-04-19', by: (await officers(acc()))[0].id });
    const { html } = await document(acc(), id, 'members'); expect(html).toContain('10 years'); expect(html).toContain('Ordinary shares of &#163;1 each'); expect(html).not.toMatch(/undefined|NaN/);
    w.at('2027-04-02'); await book(w, '2026-10-01', 'The year', { 4000: -900_000, 5000: 400_000, 6000: 300_000 }); await runDepreciation(acc(), (await periodFor(mgr(), '2027-03-31')).id); await closeTo(w, '2027-03-31');
    const next = await beginAccounts(acc(), '2027-03-31'), m = await made(acc(), next);
    // One year under the limits doesn't make it a micro-entity: it was too big the year before.
    expect([m.row.framework, m.told.small!.shares.length, m.told.small!.tax_before]).toEqual(['small', 1, m.last!.kept!.told.small!.tax]); expect(m.before!.amounts.deferred_tax).toBe(13_500);
  });
});

describe('a first period longer than a year', () => {
  it('has one set of accounts and two tax returns, with what fell in the first twelve months', async () => {
    const w = await joinery('2027-04-10', { formed: '2025-11-20' }), acc = w.as('accountant');
    await book(w, '2025-11-20', 'Shares issued', { 3000: -100 }); await buy(w, '2025-12-01', 'Panel saw', '0040', 12_000, 60);
    await book(w, '2026-05-31', 'Sales and costs', { 4000: -50_000, 5000: 20_000 }); await book(w, '2027-02-28', 'Sales and costs', { 4000: -40_000, 5000: 10_000 });
    await runDepreciation(acc, (await periodFor(w.as('manager'), '2027-03-31')).id); await closeTo(w, '2027-03-31');
    expect((await years(acc)).filter((y) => y.over).map((y) => [y.from, y.to, y.due])).toEqual([['2025-11-20', '2027-03-31', { accounts: '2027-08-20', tax: ['2027-08-20', '2028-01-01'], returns: '2028-03-31' }]]);
    const id = await beginAccounts(acc, '2027-03-31'), m = await made(acc, id); expect(m.returns.map((r) => [r.from, r.to])).toEqual([['2025-11-20', '2026-11-19'], ['2026-11-20', '2027-03-31']]);
    for (const r of m.returns) await saveTaxQuestions(acc, r.id, taxAnswers());
    const { tax } = await made(acc, id), [a, b] = tax.each; expect(a.accounts.find((x) => x.name === 'Sales')).toMatchObject({ amount: 90_000, first: 50_000 }); expect(b.carried).toBe('here');
    // The profit is shared by days: 365 of the 497 fall in the first return, which also has the saw.
    const share = a.worked.adjusted + 12_000; expect([a.worked.plant.total, b.worked.plant.total]).toEqual([12_000, 0]); expect([share, b.worked.adjusted]).toEqual([Math.round((60_000 * 365) / 497), Math.round((60_000 * 132) / 497)]);
    expect(a.worked.profit + b.worked.profit).toBe(48_000); expect(tax.owed).toBe(a.worked.payable + b.worked.payable);
    expect(states(b.checks).prev).toBe('todo'); await postTax(w.as('manager'), id); await ok(w);
    const list = await checks(acc, await made(acc, id)); expect(list.find((c) => c.key === 'length')).toMatchObject({ state: 'todo' });
  });
});

describe('books that moved here part-way through a year', () => {
  let w: World, id: string;
  const acc = () => w.as('accountant'), look = async () => { const m = await made(acc(), id); return { m, list: await checks(acc(), m) }; };
  // What the old software had on 30 September: half a year of sales and costs, and equipment that began the year at £18,000.
  const OLD: Record<string, number> = { '0040': 20_000, '0041': -9_000, 3000: -100, 3100: -14_900, 4000: -60_000, 5000: 25_000, 8000: 2_000, 7000: 5_000 };
  const signed = (x: Partial<Before> = {}): Before => ({ amounts: { turnover: 110_000, materials: 60_000, overheads: 30_000, depreciation: 4_000, tangible: 11_000, cash: 6_000, other_creditors: 2_000, retained: 15_000 }, dividends: 0, people: 3, checked: true, ...x });
  beforeAll(async () => {
    w = await joinery('2027-04-10', { formed: '2015-06-01' });
    const { post } = await import('@/server/domain/ledger'), lines = Object.entries(OLD).map(([c, v]) => ({ accountId: w.acc(c), ...(v > 0 ? { debit: v * 100 } : { credit: -v * 100 }) }));
    const left = Object.values(OLD).reduce((a, b) => a + b, 0); await w.db.tx(async (t) => post({ ...w.as('system'), db: t }, { date: '2026-09-30', description: 'Balances from the old software', source: 'opening', lines: [...lines, { accountId: w.acc('1200'), debit: -left * 100 }] }));
    await book(w, '2026-12-31', 'Sales and costs', { 4000: -70_000, 5000: 30_000, 7000: 5_000 }); await closeTo(w, '2027-03-31');
    id = await beginAccounts(acc(), '2027-03-31');
  }, 60_000);
  it('counts the whole year, including the part from before', async () => {
    const { m, list } = await look(); expect(amounts(m)).toMatchObject({ turnover: 130_000, materials: 55_000, overheads: 10_000, depreciation: 2_000 }); expect(m.first).toBe(false);
    expect(m.before).toBeNull(); expect(list.find((c) => c.key === 'before')).toMatchObject({ state: 'todo', detail: 'Copy them in from last year\'s accounts, or check the ones NewBooks has filled in.' });
  });
  it('takes last year\'s figures only when they balance, and finds one that the ledger doesn\'t carry on from', async () => {
    await expect(saveBefore(acc(), id, signed({ amounts: { ...signed().amounts, cash: 7_000 } }), null)).rejects.toThrow('Last year\'s balance sheet doesn\'t balance. What the company owned less what it owed comes to £16,000, and its capital and reserves to £15,000.');
    await saveBefore(acc(), id, signed({ amounts: { ...signed().amounts, cash: 7_000, retained: 16_000 } }), null);
    let { m, list } = await look(); expect(m.off).toEqual({ ledger: 14_900, signed: 15_900 }); expect(states(list)).toMatchObject({ before: 'done', opening: 'todo' });
    await saveBefore(acc(), id, signed(), null); ({ m, list } = await look()); expect(states(list)).toMatchObject({ before: 'done', opening: 'done' }); expect([m.off, m.figures.opening, m.told.people_before]).toEqual([null, 14_900, 3]);
    expect((await document(acc(), id, 'members')).html).toContain('110,000');
  });
  it('asks a small company what its equipment had cost when the year began', async () => {
    await saveKind(acc(), id, 'small'); let { list } = await look(); expect(states(list)).toMatchObject({ before: 'todo', assets: 'todo' });
    const small: Before = { amounts: { turnover: 110_000, materials: 60_000, overheads: 34_000, tangible: 11_000, cash: 6_000, trade_creditors: 2_000, share_capital: 100, retained: 14_900 }, dividends: 0, people: 3, checked: true };
    await saveBefore(acc(), id, small, { '0040': { cost: 19_000, used: 9_000, sold_cost: 1_000, sold_used: 1_000 } }); ({ list } = await look()); expect(list.find((c) => c.key === 'assets')).toMatchObject({ state: 'todo', detail: 'Last year\'s accounts had £1,000 more in fixed assets than this.' });
    await saveBefore(acc(), id, small, { '0040': { cost: 19_000, used: 8_000, sold_cost: 1_000, sold_used: 1_000 } }); const { m, list: now } = await look(); expect(states(now).assets).toBe('done');
    expect(m.figures.assets).toEqual([{ code: '0040', name: 'Plant and machinery', kind: 'tangible', cost: { start: 19_000, added: 2_000, gone: 1_000, end: 20_000 }, used: { start: 8_000, added: 2_000, gone: 1_000, end: 9_000 } }]);
  });
  it('needs what the last tax return carried forward, or the tax from whoever makes the return', async () => {
    const r = (await look()).m.returns[0].id; await saveTaxQuestions(acc(), r, taxAnswers()); let { mine } = await taxReturn(acc(), r); expect([mine.carried, states(mine.checks).brought]).toEqual(['unknown', 'todo']);
    await saveTaxQuestions(acc(), r, taxAnswers({ pools: { main: 7_000, special: 0 }, losses: { early: 0, later: 4_000 } })); ({ mine } = await taxReturn(acc(), r)); expect([mine.carried, mine.ready]).toEqual(['typed', true]);
    // 14% of the pool, and the loss set against the profit.
    expect(mine.worked).toMatchObject({ later_used: 4_000, profit: 63_000 + 2_000 - 980 - 4_000 });
    await saveOutside(acc(), r, 1_234_56); const { m } = await look(); expect([m.tax.owed, m.tax.ready, m.tax.note]).toEqual([1_234_56, true, null]); await saveOutside(acc(), r, null); expect((await look()).m.tax.owed).not.toBe(1_234_56);
  });
});

describe('a company that does nothing', () => {
  it('is dormant, and its accounts say so', async () => {
    const w = await joinery('2026-06-10'), acc = w.as('accountant'); await book(w, '2025-04-01', 'Shares issued', { 3000: -100 });
    const id = await beginAccounts(acc, '2026-03-31'); let m = await made(acc, id);
    // Issuing the shares it was formed with is the only thing in its books, and that doesn't stop it being dormant.
    expect([m.told.dormant, m.told.trading, m.returns.length]).toEqual([true, 'never', 1]);
    await closeTo(w, '2026-03-31'); await saveQuestions(acc, id, await answers(w, id)); await saveTaxQuestions(acc, m.returns[0].id, taxAnswers());
    m = await made(acc, id); expect(todo(await checks(acc, m))).toEqual([]); expect(m.tax.owed).toBe(0);
    await approveAccounts(w.as('manager'), id, { on: '2026-06-09', by: m.officers[0].id }); expect((await document(acc, id, 'public')).html).toContain('section 480');
  });
  it('says how the cost of stock was worked out where NewBooks keeps it, and leaves the company\'s own words alone', async () => {
    const w = await joinery('2026-06-10', { formed: '2015-06-01' }), acc = w.as('accountant'), id = await beginAccounts(acc, '2026-03-31'), m = await made(acc, id);
    expect(m.row.answers.small.policies.stock).toBe('Stocks are valued at cost, or at what they could be sold for less the cost of selling them if that is lower. What each item cost is the average of what was paid for it');
    await dropAccounts(acc, id); await w.db.q("update organisations set modules = array_remove(modules, 'stock') where id = $1", [w.org.id]);
    const by = { ...acc, org: { ...acc.org, modules: acc.org.modules.filter((x) => x !== 'stock') } }, plain = await made(by, await beginAccounts(by, '2026-03-31'));
    expect(plain.row.answers.small.policies.stock).toBe('Stocks are valued at cost, or at what they could be sold for less the cost of selling them if that is lower');
  });
  it('says how other currencies are treated only where it uses any', async () => {
    const w = await joinery('2026-06-10', { formed: '2015-06-01' }), acc = w.as('accountant'), id = await beginAccounts(acc, '2026-03-31'); expect((await made(acc, id)).row.answers.small.policies.currency).toBeUndefined();
    await dropAccounts(acc, id); const abroad = { ...acc, org: { ...acc.org, settings: { ...acc.org.settings, currencies: ['EUR'] } } }, again = await beginAccounts(abroad, '2026-03-31'); expect((await made(abroad, again)).row.answers.small.policies.currency).toBe(CURRENCY);
    await saveKind(acc, again, 'small'); const page = (await document(acc, again, 'members')).html; expect(page).toContain('Other currencies'); expect(page).toMatch(/ForeignCurrencyTranslationOperationsPolicy[^>]*>What is bought, sold and paid in another currency/);
  });
  it('isn\'t taken for dormant when its year came in from other software with sales and costs in it', async () => {
    const w = await joinery('2026-06-10', { formed: '2015-06-01' }), acc = w.as('accountant'), { post } = await import('@/server/domain/ledger'), old: Record<string, number> = { 3000: -100, 4000: -60_000, 5000: 25_000, 7000: 5_000 };
    const lines = Object.entries(old).map(([c, v]) => ({ accountId: w.acc(c), ...(v > 0 ? { debit: v * 100 } : { credit: -v * 100 }) })), left = Object.values(old).reduce((x, y) => x + y, 0);
    await w.db.tx(async (t) => post({ ...w.as('system'), db: t }, { date: '2026-03-31', description: 'Balances from the old software', source: 'opening', lines: [...lines, { accountId: w.acc('1200'), debit: -left * 100 }] }));
    const id = await beginAccounts(acc, '2026-03-31'), m = await made(acc, id), months = async () => (await checks(acc, await made(acc, id))).find((c) => c.key === 'months');
    expect([m.told.dormant, m.told.trading, m.busy, amounts(m).turnover]).toEqual([false, 'yes', true, 60_000]);
    // Only March has anything in it, so only March has to be closed by somebody. The rest are closed with the accounts.
    expect(await months()).toMatchObject({ state: 'todo', detail: 'March 2026 is still open.' });
    await w.db.q("update periods set status = 'closed', closed_at = nb_now() where org_id = $1 and end_date = '2026-03-31'", [w.org.id]);
    expect(await months()).toMatchObject({ state: 'done', detail: 'Every month with something in it is closed. NewBooks closes the 11 that nothing was posted to when the accounts are approved.' });
    // A micro-entity's accounts give its capital and reserves as one figure.
    await saveBefore(acc, id, { amounts: { cash: 100, retained: 100 }, dividends: 0, people: 0, checked: true }, null);
    await saveQuestions(acc, id, await answers(w, id)); await saveTaxQuestions(acc, m.returns[0].id, taxAnswers({ pools: { main: 0, special: 0 }, losses: { early: 0, later: 0 } }));
    await postTax(w.as('manager'), id); await approveAccounts(w.as('manager'), id, { on: '2026-06-09', by: (await officers(acc))[0].id });
    expect((await w.db.q("select count(*)::int as n from periods where org_id = $1 and status = 'open' and start_date >= '2025-04-01' and end_date <= '2026-03-31'", [w.org.id]))[0].n).toBe(0);
    expect((await w.db.q("select summary from audit_log where org_id = $1 and action = 'months closed'", [w.org.id]))[0].summary).toBe('11 months with nothing in them were closed with the accounts to 31 Mar 2026');
    expect((await months())?.detail).toBe('Nothing can change in the year any more.');
  });
});

describe('who does it', () => {
  it('reminds a finance manager to have started accounts approved, and leaves schools and charities alone', async () => {
    const w = await joinery('2026-04-20'); await book(w, '2025-04-01', 'Shares issued', { 3000: -100 }); await beginAccounts(w.as('accountant'), '2026-03-31'); await w.db.tx((t) => remindYearly({ ...w.as('system'), db: t }));
    expect(await tasks(w, 'finish_yearly')).toEqual([{ title: 'Finish the yearly accounts to 31 Mar 2026', detail: 'The directors have to approve them, and Companies House needs them by 31 Dec 2026.', due_on: '2026-12-31' }]);
    const school = await world({ sector: 'academy', today: '2026-04-20' }); await expect(beginAccounts(school.as('accountant'), '2026-03-31')).rejects.toThrow(/limited companies/);
    await school.db.tx((t) => remindYearly({ ...school.as('system'), db: t })); expect(await tasks(school, 'start_yearly')).toEqual([]);
  });
  it('explains income that isn\'t taxed, and shares what accounts are between the returns of one period', async () => {
    const w = await joinery('2026-04-20'), acc = w.as('accountant'); await book(w, '2025-04-01', 'Shares issued', { 3000: -100 }); await book(w, '2025-06-01', 'Grant', { 4900: -5_000 }); const id = await beginAccounts(acc, '2026-03-31'), r = (await made(acc, id)).returns[0].id, grant = w.acc('4900');
    await expect(saveAdjustments(acc, r, { kinds: { [grant]: { kind: 'untaxed', why: '' } }, extras: [] })).rejects.toThrow(/Say why/); await expect(saveAdjustments(acc, r, { kinds: {}, extras: [{ kind: 'reserves', label: 'Sundry', amount: 10 }] })).rejects.toThrow(/describe it/);
    await saveAdjustments(acc, r, { kinds: { [grant]: { kind: 'untaxed', why: 'A prize, not from trade' } }, extras: [] }); expect((await taxReturn(acc, r)).mine.worked.profit).toBe(0);
  });
});
