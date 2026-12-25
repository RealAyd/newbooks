'use server';
import { act, type Said } from '@/server/act';
import { saveNote } from '@/server/reports/pack';

export async function note(f: FormData): Promise<Said> {
  return act(f, async (c, v) => { const body = v.maybe('body') ?? ''; await saveNote(c, v.id('period', 'Month'), v.need('section', 'Section'), body); return body.trim() ? 'Note saved. It is in the presentation and the workbook too.' : 'Note removed.'; });
}
