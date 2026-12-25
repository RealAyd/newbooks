'use server';
import { act, type Fields, type Said } from '@/server/act';
import { UserError } from '@/server/context';
import { heard } from '@/server/core';
import { decideBudget, decideTransfer, prepareBudget, requestTransfer, setBudget, submitBudget, withdrawTransfer } from '@/server/domain/budgets';
import { type Change, deleteScenario, saveScenario } from '@/server/domain/scenarios';
import { isId } from '@/server/session';
import { parseMoney } from '@/lib/money';

const year = (v: Fields): number => v.number('year', 'The year');
const percent = (v: Fields, k: string, label: string): number => Math.round((v.numberOr(k, label) ?? 0) * 100);

export async function plan(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    const months = Array.from({ length: 12 }, (_, i) => v.moneyOr(`m${i + 1}`, `Month ${i + 1}`, 0));
    await setBudget(c, year(v), v.id('account', 'an account'), v.id('department', 'a department'), months);
    return 'Budget saved.';
  });
}
export async function prepare(f: FormData): Promise<Said> {
  return act(f, async (c, v) => { const n = await prepareBudget(c, year(v), v.text('from') === 'actual' ? 'actual' : 'budget', { income: percent(v, 'income', 'The change to income'), costs: percent(v, 'costs', 'The change to costs') }); return `Draft ready, with ${n} budgets to check.`; });
}
export async function decideYear(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    const what = v.text('do'), fy = year(v);
    if (what === 'submit') { await submitBudget(c, fy); return 'Sent for approval.'; }
    await decideBudget(c, fy, what === 'approve', v.text('comment'));
    return what === 'approve' ? 'Budget approved.' : 'Sent back to be changed.';
  });
}
const pair = (s: string, what: string): [string, string] => { const [a, d] = s.split(':'); if (!isId(a) || !isId(d)) throw new UserError(`Choose ${what}.`); return [a, d]; };
export async function move(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    const [fromAccount, fromDepartment] = pair(v.text('from'), 'the budget to take it from');
    await requestTransfer(c, { fromAccount, fromDepartment, toAccount: v.id('to', 'the account to move it to'), toDepartment: v.id('department', 'a department'), amount: v.money('amount', 'The amount'), reason: v.text('reason'), replaces: v.idOrNone('replaces') });
    return { go: '/budgets/transfers', said: 'Sent for approval. The budgets change once it is approved.' };
  });
}
export async function decideMove(f: FormData): Promise<Said> { return act(f, async (c, v) => { const yes = v.text('do') === 'approve'; await decideTransfer(c, v.id(), yes, v.text('comment')); return yes ? 'Approved. The money has moved.' : `Declined. Nothing has moved. ${await heard(c, v.id())}`; }); }
export async function withdrawMove(f: FormData): Promise<Said> { return act(f, async (c, v) => { await withdrawTransfer(c, v.id()); return 'Withdrawn. Nothing has moved.'; }); }

export async function scenario(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    const changes = v.rows('changes').map((r): Change => {
      const n = r.kind === 'percent' ? Math.round(Number(r.value.replace(/[%\s]/g, '')) * 100) : parseMoney(r.value);
      if (!isId(r.account)) throw new UserError('Choose an account for each change.');
      if (n === null || !Number.isFinite(n) || n <= 0) throw new UserError('Enter how much each change is, as a number above zero.');
      return { accountId: r.account, kind: r.kind === 'percent' ? 'percent' : 'amount', value: r.way === 'down' ? -n : n, from: Number(r.from) };
    });
    const id = await saveScenario(c, { name: v.text('name'), base: v.text('base') === 'trend' ? 'trend' : 'budget', changes }, v.idOrNone('id') ?? undefined);
    return { go: `/budgets/scenarios?s=${id}`, said: 'Saved. The result is shown beside the plan.' };
  });
}
export async function dropScenario(f: FormData): Promise<Said> { return act(f, async (c, v) => { await deleteScenario(c, v.id()); return { go: '/budgets/scenarios', said: 'Scenario deleted.' }; }); }
