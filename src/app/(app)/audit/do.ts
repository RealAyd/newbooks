'use server';
import { act, type Said } from '@/server/act';
import { answerRequest, closeRequest, createRequest } from '@/server/domain/auditing';

export async function ask(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    const id = await createRequest(c, { title: v.need('title', 'What you need').slice(0, 160), detail: v.maybe('detail') ?? undefined, reference: v.maybe('reference') ?? undefined });
    return { go: `/audit/${id}`, said: v.text('reference') ? 'Request sent. The evidence has already been gathered, and finance will check it and answer.' : 'Request sent to finance.' };
  });
}
export async function answer(f: FormData): Promise<Said> {
  return act(f, async (c, v) => { await answerRequest(c, v.id('id', 'Request'), v.text('response')); return 'Answer sent to the auditor.'; });
}
export async function close(f: FormData): Promise<Said> {
  return act(f, async (c, v) => { const done = v.text('do') !== 'more'; await closeRequest(c, v.id('id', 'Request'), done, v.text('why')); return done ? 'Request closed.' : 'Sent back to finance, with what is still missing.'; });
}
