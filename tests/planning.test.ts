import { beforeAll, describe, expect, it } from 'vitest';
import { invariants, world } from './world';
import { budgetLines, budgetYear, byAccount, decideBudget, prepareBudget, requestTransfer, setBudget, submitBudget } from '@/server/domain/budgets';
import { accounts, saveAccount, submitJournal, decideJournal, trialBalance } from '@/server/domain/ledger';
import { addAsset } from '@/server/domain/assets';
import { ctEstimate } from '@/server/domain/tax';
import { dayOf } from '@/lib/dates';
import { sum } from '@/lib/money';

type W = Awaited<ReturnType<typeof world>>;
const post = async (w: W, date: string, lines: { accountId: string; debit?: number; credit?: number; departmentId?: string }[], description = 'Test entry') => {
  const j = await submitJournal(w.as('accountant'), { date, description, lines });
  await decideJournal(w.as('manager'), j.id, true);
};

describe('preparing and approving a budget', () => {
  let w: W;
  beforeAll(async () => { w = await world({ today: '2026-12-10' }); });

  it('drafts next year from this year\'s budget, with a change to costs', async () => {
    const c = w.as('accountant'), now = await budgetLines(c, 2027), n = await prepareBudget(c, 2028, 'budget', { income: 0, costs: 300 }), next = await budgetLines(c, 2028);
    expect(n).toBe(now.length);
    // IT equipment is £2,000 a month this year, so £2,060 a month with 3% added.
    expect(next.find((l) => l.code === '7100')!.months).toEqual(Array(12).fill(206_000));
    expect((await budgetYear(c, 2028)).status).toBe('draft');
    // This year is untouched.
    expect(await budgetLines(c, 2027)).toEqual(now);
  });
  it('can start from what was really spent in the months that have finished', async () => {
    const c = w.as('accountant');
    await post(w, '2026-10-05', [{ accountId: w.acc('7100'), debit: 123_456, departmentId: w.dept('IT') }, { accountId: w.acc('1200'), credit: 123_456 }]);
    await prepareBudget(c, 2028, 'actual', { income: 0, costs: 0 });
    const kit = (await budgetLines(c, 2028)).find((l) => l.code === '7100')!;
    // April to November have finished: nothing was spent except in October. December to March stay at budget. Amounts are whole pounds.
    expect(kit.months).toEqual([0, 0, 0, 0, 0, 0, 123_500, 0, 200_000, 200_000, 200_000, 200_000]);
  });
  it('is approved by someone else, and then only changes through transfers', async () => {
    const c = w.as('accountant');
    await setBudget(c, 2028, w.acc('7110'), w.dept('IT'), Array(12).fill(160_000));
    await expect(submitBudget(w.as('assistant'), 2028)).rejects.toThrow(/role/);
    await submitBudget(c, 2028);
    await expect(setBudget(c, 2028, w.acc('7110'), w.dept('IT'), Array(12).fill(1))).rejects.toThrow(/waiting for approval/);
    await expect(prepareBudget(c, 2028, 'budget', { income: 0, costs: 0 })).rejects.toThrow(/waiting for approval/);
    await expect(decideBudget(w.as('director'), 2028, false, ' ')).rejects.toThrow(/Say what needs to change/);
    await decideBudget(w.as('director'), 2028, false, 'Software looks low');
    // The reason stays in view while it is put right, and for whoever decides the next time.
    const back = { by: 'director', on: dayOf(new Date().toISOString()), why: 'Software looks low' }; expect(await budgetYear(c, 2028)).toMatchObject({ status: 'draft', back });
    expect(await w.db.q("select title, assignee_id from tasks where kind = 'budget_returned' and status = 'open'")).toEqual([{ title: 'Change the 2027/28 budget', assignee_id: c.userId }]);
    await setBudget(c, 2028, w.acc('7110'), w.dept('IT'), Array(12).fill(170_000));
    await submitBudget(c, 2028);
    expect(await w.db.q("select 1 from tasks where kind = 'budget_returned' and status = 'open'")).toHaveLength(0); expect((await budgetYear(c, 2028)).back).toEqual(back);
    await decideBudget(w.as('director'), 2028, true); expect((await budgetYear(c, 2028)).back).toBeNull();
    const y = await budgetYear(c, 2028);
    expect([y.status, y.submitted_by, y.approved]).toEqual(['approved', c.userId, w.as('director').userName]);
    await expect(setBudget(c, 2028, w.acc('7110'), w.dept('IT'), Array(12).fill(1))).rejects.toThrow(/Ask for a transfer/);
    expect(await w.db.q("select 1 from tasks where kind = 'approve_budget' and status = 'open'")).toHaveLength(0);
  });
  it('can\'t be approved by whoever sent it', async () => {
    await submitBudget(w.as('manager'), 2027);
    await expect(decideBudget(w.as('manager'), 2027, true)).rejects.toThrow(/someone else/);
    await decideBudget(w.as('director'), 2027, true);
    // Money still moves within an approved year.
    await requestTransfer(w.as('holder'), { amount: 10_000, reason: 'More licences', fromAccount: w.acc('7100'), fromDepartment: w.dept('IT'), toAccount: w.acc('7110'), toDepartment: w.dept('IT') });
    expect((await byAccount(w.as('manager'), '2026-12-10', w.dept('IT'))).find((r) => r.code === '7100')!.budget).toBe(2_400_000);
  });
  it('refuses years that are far away, and years with nothing to copy', async () => {
    await expect(prepareBudget(w.as('accountant'), 2030, 'budget', { income: 0, costs: 0 })).rejects.toThrow(/this year or next/);
    const bare = await world({ today: '2026-12-10' });
    await bare.db.q('delete from budgets where org_id = $1', [bare.org.id]);
    await expect(prepareBudget(bare.as('accountant'), 2028, 'budget', { income: 0, costs: 0 })).rejects.toThrow(/nothing in the year before/);
  });
});

describe('adding and changing accounts', () => {
  let w: W;
  beforeAll(async () => { w = await world({ today: '2026-12-10' }); });

  it('adds an account in the right part of the statements', async () => {
    const c = w.as('manager'), id = await saveAccount(c, { code: '7035', name: 'Grounds maintenance', line: 'premises' });
    expect((await accounts(c)).find((a) => a.id === id)).toMatchObject({ code: '7035', type: 'expense', fs_line: 'premises', ct_treatment: 'allowable', control: null, active: true });
    await expect(saveAccount(c, { code: '7035', name: 'Again', line: 'premises' })).rejects.toThrow(/already in use/);
    await expect(saveAccount(c, { code: '70', name: 'Short', line: 'premises' })).rejects.toThrow(/four digits/);
    await expect(saveAccount(c, { code: '7036', name: 'Odd', line: 'nowhere' })).rejects.toThrow(/Choose where/);
    await expect(saveAccount(w.as('accountant'), { code: '7036', name: 'No', line: 'premises' })).rejects.toThrow(/role/);
  });
  it('gives something kept for years a cost account and a depreciation account', async () => {
    const c = w.as('manager'), land = await saveAccount(c, { code: '0050', name: 'Freehold land', line: 'fixed_assets' }), van = await saveAccount(c, { code: '0060', name: 'Vans', line: 'fixed_assets', allowance: true });
    expect((await accounts(c)).filter((a) => a.code.startsWith('005') || a.code.startsWith('006')).map((a) => `${a.code} ${a.name} ${a.ct_treatment}`)).toEqual(['0050 Freehold land: cost capital', '0051 Freehold land: depreciation allowable', '0060 Vans: cost capital', '0061 Vans: depreciation allowable']);
    await expect(saveAccount(c, { code: '0059', name: 'Clash', line: 'fixed_assets' })).rejects.toThrow(/0060 is already in use/);
    // An asset can be registered against it straight away.
    await addAsset(c, { name: 'Delivery van', costAccountId: van, acquired: '2026-11-02', cost: 1_800_000, lifeMonths: 48 });
    // Only the van counts for the annual investment allowance. The land is left out and said to be.
    await post(w, '2026-11-02', [{ accountId: van, debit: 1_800_000 }, { accountId: land, debit: 9_000_000 }, { accountId: w.acc('1200'), credit: 10_800_000 }]);
    const e = await ctEstimate(w.as('director'), 2027);
    expect(e.steps.find((s) => s.label === 'Annual investment allowance')!.amount).toBe(-1_800_000);
    expect(e.assumptions.some((a) => a.startsWith('£90,000.00 spent on freehold land is left out of capital allowances'))).toBe(true);
  });
  it('adds a cost that isn\'t allowed for tax', async () => {
    const c = w.as('manager'), id = await saveAccount(c, { code: '7650', name: 'Parking fines', line: 'admin', taxed: true }), before = (await ctEstimate(c, 2027)).steps.find((s) => s.label === 'Taxable profit')!.amount;
    await post(w, '2026-11-03', [{ accountId: id, debit: 7_000, departmentId: w.dept('OPS') }, { accountId: w.acc('1200'), credit: 7_000 }]);
    expect((await ctEstimate(c, 2027)).steps.find((s) => s.label === 'Taxable profit')!.amount).toBe(before);
  });
  it('renames an account, and stops one being used only when it is empty and NewBooks doesn\'t need it', async () => {
    const c = w.as('manager'), id = (await accounts(c)).find((a) => a.code === '7035')!.id;
    await saveAccount(c, { code: '', name: 'Grounds and gardens', line: '' }, id);
    await expect(saveAccount(c, { code: '', name: 'Trade creditors', line: '', active: false }, w.acc('2100'))).rejects.toThrow(/has to stay in use/);
    await expect(saveAccount(c, { code: '', name: 'Parking fines', line: '', active: false }, (await accounts(c)).find((a) => a.code === '7650')!.id)).rejects.toThrow(/still has a balance/);
    await saveAccount(c, { code: '', name: 'Grounds and gardens', line: '', active: false }, id);
    expect((await accounts(c)).find((a) => a.id === id)).toMatchObject({ name: 'Grounds and gardens', active: false });
    expect(sum(await trialBalance(c, '2026-12-10'), (a) => a.balance)).toBe(0);
    await invariants(w);
  });
});
