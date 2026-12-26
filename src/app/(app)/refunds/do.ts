'use server';
import { act, type Said } from '@/server/act';
import { UserError } from '@/server/context';
import { onStatement } from '@/server/domain/banking';
import { type BackKind, refund, undoRefund } from '@/server/domain/refunds';
import { isId } from '@/server/session';
import { HOME } from '@/lib/currency';

const isKind = (k: string): k is BackKind => ['receipt', 'sale', 'bill'].includes(k);
/** Money that has already gone back, or come back, recorded against what it settled. */
export async function giveBack(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    const [kind, id] = v.text('of').split(' '), currency = v.text('currency') || HOME, bankAccountId = v.id('bank', 'the bank account');
    if (!isKind(kind) || !isId(id)) throw new UserError('That record was not found.');
    const r = await refund(c, { of: [{ kind, id, amount: v.money('amount', 'The amount', currency) }], date: v.day('date', 'The date'), bankAccountId, banked: v.text('banked') ? v.money('banked', 'What the bank shows') : null, reference: v.text('reference') });
    return `${r.number} recorded.${(await onStatement(c, bankAccountId, r.journalId)) ? ' The line on the bank statement is matched to it.' : ''}`;
  });
}
export async function undoGiven(f: FormData): Promise<Said> { return act(f, async (c, v) => { await undoRefund(c, v.id(), { reason: v.text('reason'), returned: v.text('kind') === 'returned', date: v.dayOr('date') }); return 'Undone. What it settled is owed back again.'; }); }
