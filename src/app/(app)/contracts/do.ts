'use server';
import { act, type Said } from '@/server/act';
import { HOME } from '@/lib/currency';
import { type Contract, decideContract, noticeGiven, recordUse, saveContract } from '@/server/domain/contracts';

export async function save(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    const old = v.idOrNone('id');
    const id = await saveContract(c, { title: v.text('title'), supplierId: v.id('supplier', 'a supplier'), ownerId: v.idOrNone('owner'), departmentId: v.idOrNone('department'), start: v.day('start', 'The start'), end: v.day('end', 'The end'), noticeDays: v.number('notice', 'Notice'), autoRenews: v.yes('renews'), currency: v.text('currency') || HOME, annualValue: v.money('value', 'The cost per year', v.text('currency') || HOME), bought: v.numberOr('bought', 'Licences paid for'), used: v.numberOr('used', 'Licences used'), notes: v.text('notes') }, old ?? undefined);
    return old ? 'Contract saved.' : { go: `/contracts/${id}`, said: 'Contract added. NewBooks will raise it 60 days before the last day for notice.' };
  });
}
export async function settle(f: FormData): Promise<Said> { return act(f, async (c, v) => { await decideContract(c, v.id(), v.text('decision') as Contract['decision'], v.text('note')); return 'Decision recorded.'; }); }
export async function counted(f: FormData): Promise<Said> { return act(f, async (c, v) => { await recordUse(c, v.id(), v.number('used', 'Licences in use')); return 'Licence count recorded.'; }); }
export async function served(f: FormData): Promise<Said> { return act(f, async (c, v) => { await noticeGiven(c, v.id(), v.text('how')); return 'Recorded. Nobody will be reminded again.'; }); }
