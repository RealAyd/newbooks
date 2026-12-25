'use server';
import type { Taken } from '@/components/drop';
import { Fields, act, inWords, type Said, send } from '@/server/act';
import { askAbout, sendInvoices } from '@/server/domain/portal';
import { me } from '@/server/session';

export async function give(f: FormData): Promise<{ error?: string; read?: Taken[] }> {
  const c = await me();
  try { const read = await sendInvoices(c, await new Fields(f).files()); await send(c); return { read }; } catch (e) { return { error: inWords(e) }; }
}
export async function ask(f: FormData): Promise<Said> {
  return act(f, async (c, v) => { await askAbout(c, v.idOrNone('about'), v.need('question', 'Your question')); return 'Sent. The answer will come by email, and show here.'; });
}
