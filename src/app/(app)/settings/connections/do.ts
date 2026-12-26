'use server';
import { act, type Said } from '@/server/act';
import { webHeaders } from '@/server/connect/hmrc';
import { disconnect, linkOf } from '@/server/connect/links';
import { stopBank, stopCards } from '@/server/domain/feeds';
import { endXero } from '@/server/domain/sources';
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
  return act(f, async (c, v) => {
    const id = v.id(), was = await linkOf(c, id);
    // A bank's permission is ended at the provider as well, so that nothing there can go on reading the account.
    if (was?.service === 'bank_feed') { const r = await stopBank(c, id); return `${r.name} no longer shares anything with NewBooks. The lines that came stay.`; }
    if (was?.service === 'stripe') { await stopCards(c); return 'Stopped, and NewBooks has forgotten the key. Delete the key at Stripe as well. What came stays.'; }
    // Xero is told to forget the agreement too, so that the keys it gave are worth nothing anywhere.
    if (was?.service === 'xero') { await endXero(c, was); return 'Disconnected from Xero. What was read stays with the move.'; }
    const l = await disconnect(c, id); return `Disconnected from ${l.name}. NewBooks has forgotten the keys, and what it already fetched stays.`;
  });
}
