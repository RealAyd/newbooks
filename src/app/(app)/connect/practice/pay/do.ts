'use server';
import { act, type Said } from '@/server/act';
import { meanwhile } from '@/server/connect/practice';
import { type PracticeBank, happen } from '@/server/connect/practice/bank-feed';
import { type PracticePay, type PracticePayment, decide } from '@/server/connect/practice/bank-pay';
import { practises } from '@/server/connect/services';
import { UserError, need } from '@/server/context';
import { bankAccounts } from '@/server/domain/banking';

/** Answers the practice bank. A payment that is agreed also shows on the practice bank's statement, which is read like a real one. */
export async function pay(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    need(c, 'pay.prepare');
    if (!practises(c.org)) throw new UserError('Only the demonstration and trial copies have a practice bank.');
    const id = v.id('payment'), answer = ['yes', 'funds'].includes(v.text('answer')) ? v.text('answer') : 'no', b = (await bankAccounts(c)).find((x) => x.id === v.idOrNone('from'));
    let to = '', paid = null as PracticePayment | null;
    await meanwhile<PracticePay>(c, 'bank_pay', (s) => { const r = decide(s, id, answer, b?.sort_code && b.account_number ? { sort: b.sort_code, account: b.account_number } : undefined, new Date(`${c.today}${new Date().toISOString().slice(10)}`)); to = r.to; paid = r.paid; });
    const p = paid as PracticePayment | null;
    if (p && b) await meanwhile<PracticeBank>(c, 'bank_feed', (s) => { const a = s.accounts.find((x) => x.number === b.account_number); if (a) happen(s, a.id, [{ date: c.today, text: `FASTER PAYMENT ${p.name.toUpperCase()} ${p.reference}`, amount: -p.amount }]); });
    return { leave: to };
  });
}
