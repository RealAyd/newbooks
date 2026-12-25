'use server';
import { act, type Said } from '@/server/act';
import { practise } from '@/server/connect/practice';
import { PRACTICE, isService, practises } from '@/server/connect/services';
import { UserError } from '@/server/context';

export async function answer(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    const k = v.text('service');
    if (!practises(c.org) || !isService(k)) throw new UserError('Only the demonstration and trial copies use this page.');
    const r = await practise(c, k, new Request(`${PRACTICE}/${k}/agree?${v.text('query')}&answer=${v.text('answer') === 'yes' ? 'yes' : 'no'}`)), to = r.headers.get('location');
    if (!to?.startsWith('/')) throw new UserError('That didn\'t work. Start again.');
    return { leave: to };
  });
}
