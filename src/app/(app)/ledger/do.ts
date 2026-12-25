'use server';
import { act, type Said } from '@/server/act';
import { type Line, decideJournal, reverseManual, saveAccount, submitJournal, withdrawJournal } from '@/server/domain/ledger';
import { UserError } from '@/server/context';
import { heard } from '@/server/core';
import { isId } from '@/server/session';
import { addMonths, showDate, startOfMonth } from '@/lib/dates';
import { parseMoney } from '@/lib/money';

export async function account(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    const old = v.idOrNone('id');
    const id = await saveAccount(c, { code: v.text('code'), name: v.text('name'), line: v.text('line'), active: old ? v.yes('active') : true, taxed: v.yes('taxed'), allowance: v.yes('allowance') }, old ?? undefined);
    return old ? 'Account saved.' : { go: `/ledger/accounts/${id}`, said: 'Account added.' };
  });
}
export async function journal(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    const lines: Line[] = [];
    for (const [i, r] of v.rows().entries()) {
      if (!r.accountId && !r.debit && !r.credit && !r.description) continue;
      const debit = r.debit ? parseMoney(r.debit) : 0, credit = r.credit ? parseMoney(r.credit) : 0;
      if (!isId(r.accountId)) throw new UserError(`Choose an account for line ${i + 1}.`);
      if (debit === null || credit === null || debit < 0 || credit < 0 || !(debit || credit)) throw new UserError(`Enter an amount for line ${i + 1}, as a debit or a credit.`);
      lines.push({ accountId: r.accountId, departmentId: isId(r.departmentId) ? r.departmentId : null, fundId: isId(r.fundId) ? r.fundId : null, description: r.description || undefined, debit, credit });
    }
    const date = v.day('date', 'The date');
    const j = await submitJournal(c, { date, description: v.text('description'), lines, autoReverseOn: v.yes('reverse') ? addMonths(startOfMonth(date), 1) : null, replaces: v.idOrNone('replaces'), startedFrom: v.idOrNone('startedFrom') });
    return { go: `/ledger/journals/${j.id}`, said: `${j.number} sent for approval. It counts once it has been approved.` };
  });
}
export async function decideOne(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    const yes = v.text('do') === 'approve', out = await decideJournal(c, v.id(), yes, v.text('comment'));
    return yes ? `Approved and posted.${out ? ` It comes out again on ${showDate(out.date)}, in ${out.number}.` : ''}` : `Declined. ${await heard(c, v.id())}`;
  });
}
export async function takeBack(f: FormData): Promise<Said> { return act(f, async (c, v) => { await withdrawJournal(c, v.id()); return 'Withdrawn. It never had any effect on the accounts.'; }); }
export async function undo(f: FormData): Promise<Said> { return act(f, async (c, v) => { const r = await reverseManual(c, v.id(), v.day('date', 'The date'), v.text('reason')); return { go: `/ledger/journals/${r.id}`, said: `Reversed by ${r.number}, shown here.` }; }); }
