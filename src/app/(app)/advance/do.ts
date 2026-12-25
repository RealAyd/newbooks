'use server';
import { act, type Said } from '@/server/act';
import { UserError } from '@/server/context';
import { one } from '@/server/core';
import { addAdvance, changeAdvance, leaveAdvance, resumeAdvance, shareOut, stopAdvance } from '@/server/domain/advance';

const LATER = 'The part for later months is put aside at month end.';
export async function add(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    // The account says whether it is a cost or income.
    const account = await one<{ id: string; type: string }>(c, 'select id, type from accounts where org_id = $1 and id = $2', [c.org.id, v.id('account', 'the account it belongs to')], 'Choose the account it belongs to.'), income = account.type === 'income', party = v.idOrNone('party');
    const id = await addAdvance(c, { kind: income ? 'income' : 'cost', description: v.text('description'), accountId: account.id, departmentId: v.idOrNone('department'), fundId: v.idOrNone('fund'), supplierId: income ? null : party, customerId: income ? party : null, amount: v.money('amount', 'The amount'), from: v.day('from', 'The first day it covers'), to: v.day('to', 'The last day it covers'), postedOn: v.day('posted', 'The day it went into the ledger'), waiting: v.yes('waiting') });
    return { go: `/advance/${id}`, said: v.yes('waiting') ? 'Added. Each month\'s share is taken at month end.' : `Added. ${LATER}` };
  });
}
/** From a bill or a sale. */
export async function share(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    const id = await shareOut(c, v.need('key', 'The line to share out'), v.day('from', 'The first day it covers'), v.day('to', 'The last day it covers'));
    return { go: `/advance/${id}`, said: `Shared out. ${LATER}` };
  });
}
export async function change(f: FormData): Promise<Said> { return act(f, async (c, v) => { await changeAdvance(c, v.id(), { from: v.day('from', 'The first day it covers'), to: v.day('to', 'The last day it covers'), amount: v.money('amount', 'The amount'), why: v.text('why') }); return 'Changed. The next month end takes up any difference.'; }); }
export async function stop(f: FormData): Promise<Said> { return act(f, async (c, v) => { await stopAdvance(c, v.id(), v.day('on', 'The day it stops'), v.text('why')); return 'Stopped. Whatever is still waiting moves at the next month end.'; }); }
export async function put(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    if (v.text('do') === 'leave') { await leaveAdvance(c, v.id()); return 'Left as it is.'; }
    if (v.text('do') === 'resume') { await resumeAdvance(c, v.id()); return 'Started again.'; }
    throw new UserError('Choose what to do.');
  });
}
