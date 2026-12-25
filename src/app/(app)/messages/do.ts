'use server';
import { act, type Said } from '@/server/act';
import { dealtWith, discardDraft, reply, sendDraft } from '@/server/domain/mail';

const went = (sent: boolean) => (sent ? 'Sent.' : 'Approved. It will go as soon as email is connected.');
export async function send(f: FormData): Promise<Said> {
  return act(f, async (c, v) => { if (v.text('do') === 'discard') { await discardDraft(c, v.id()); return { go: '/messages', said: 'Discarded. Nothing was sent.' }; } return went(await sendDraft(c, v.id(), v.text('body'))); });
}
export async function answer(f: FormData): Promise<Said> { return act(f, async (c, v) => went(await reply(c, v.id(), v.text('body')))); }
export async function finish(f: FormData): Promise<Said> { return act(f, async (c, v) => { await dealtWith(c, v.id()); return { go: '/messages', said: 'Marked as dealt with.' }; }); }
