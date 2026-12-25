'use server';
import { act, type Said } from '@/server/act';
import { type Ctx } from '@/server/context';
import { canEmail, dealtWith, discardDraft, reply, sendDraft, sendPapers, sentByHand } from '@/server/domain/mail';
import { isId } from '@/server/session';

const went = (c: Ctx, sent: boolean) => (sent ? 'Sent.' : canEmail(c.org) ? 'It hasn\'t gone yet. The mail server didn\'t take it.' : 'Saved, but not sent. Email isn\'t connected.');
export async function send(f: FormData): Promise<Said> {
  return act(f, async (c, v) => { if (v.text('do') === 'discard') { await discardDraft(c, v.id()); return { go: '/messages', said: 'Discarded. Nothing was sent.' }; } return went(c, await sendDraft(c, v.id(), v.text('body'))); });
}
export async function answer(f: FormData): Promise<Said> { return act(f, async (c, v) => went(c, await reply(c, v.id(), v.text('body')))); }
/** For orders, invoices and remittances that nobody has been sent, one or many. */
export async function papers(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    const ids = v.text('ids').split(',').filter(isId), some = (n: number, one: string, many: string) => (n === 1 ? one : many);
    if (v.text('do') === 'send') { const n = await sendPapers(c, ids); return n ? some(n, 'It is on its way.', `${n} messages are on their way.`) : 'There was nothing left to send.'; }
    const n = await sentByHand(c, ids);
    return n ? some(n, 'Marked as sent by you.', `${n} messages marked as sent by you.`) : 'There was nothing left to mark.';
  });
}
export async function finish(f: FormData): Promise<Said> { return act(f, async (c, v) => { await dealtWith(c, v.id()); return { go: '/messages', said: 'Marked as dealt with.' }; }); }
