'use server';
import { act, type Said } from '@/server/act';
import { attach } from '@/server/domain/documents';

export async function attachFiles(f: FormData): Promise<Said> {
  return act(f, async (c, v) => { const n = await attach(c, v.text('type'), v.id(), await v.files()); return n === 1 ? 'File added.' : `${n} files added.`; });
}
