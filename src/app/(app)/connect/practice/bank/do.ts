'use server';
import { act, type Said } from '@/server/act';
import { meanwhile } from '@/server/connect/practice';
import { type PracticeBank, happen } from '@/server/connect/practice/bank-feed';
import { practises } from '@/server/connect/services';
import { UserError } from '@/server/context';
import { money } from '@/lib/money';
import { showDate } from '@/lib/dates';

/** Puts a line on the practice bank's statement, as if it had happened at a real bank. It reaches NewBooks the next time the bank is read. */
export async function line(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    if (!practises(c.org)) throw new UserError('Only the demonstration and trial copies have a practice bank.');
    const account = v.need('account', 'The account'), text = v.need('text', 'What the statement says').slice(0, 80), on = v.day('on', 'The day'), amount = v.money('amount', 'The amount'), out = v.text('way') === 'out';
    if (amount <= 0) throw new UserError('Enter an amount above nothing.');
    if (on > c.today) throw new UserError('A statement only has what has already happened.');
    await meanwhile<PracticeBank>(c, 'bank_feed', (s) => happen(s, account, [{ date: on, text, amount: out ? -amount : amount }]));
    return `The practice bank's statement now has ${money(amount)} ${out ? 'paid out' : 'paid in'} on ${showDate(on)}. It reaches NewBooks when the bank is next read.`;
  });
}
