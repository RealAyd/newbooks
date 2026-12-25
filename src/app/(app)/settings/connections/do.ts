'use server';
import { act, type Said } from '@/server/act';
import { webHeaders } from '@/server/connect/hmrc';
import { disconnect } from '@/server/connect/links';
import { UserError } from '@/server/context';
import { checkHeaders } from '@/server/domain/vat-filing';
import { visitor } from '@/server/visitor';

export async function check(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    const r = await checkHeaders(c, webHeaders(c, await visitor(c, v.text('device'))));
    if (!r.fine) throw new UserError(`HMRC found something wrong. ${r.said.join('. ')}`);
    return 'HMRC says all of it looks right.';
  });
}
export async function end(f: FormData): Promise<Said> {
  return act(f, async (c, v) => { const l = await disconnect(c, v.id()); return `Disconnected from ${l.name}. NewBooks has forgotten the keys, and what it already fetched stays.`; });
}
