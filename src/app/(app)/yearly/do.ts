'use server';
import { act, type Said } from '@/server/act';
import { dropOfficer, saveCompany, saveOfficer } from '@/server/domain/company';
import { beginAccounts } from '@/server/domain/yearly';
import { showDate } from '@/lib/dates';

export async function begin(f: FormData): Promise<Said> {
  return act(f, async (c, v) => { const to = v.day('to', 'The day the year ended'), id = await beginAccounts(c, to); return { go: `/yearly/${id}`, said: `The accounts to ${showDate(to)} are started.` }; });
}
export async function details(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    await saveCompany(c, { limited_by: v.text('limited_by') === 'guarantee' ? 'guarantee' : 'shares', activity: v.text('activity'), formed_on: v.day('formed_on', 'The day the company was formed'), office: v.text('office'), utr: v.text('utr') });
    return 'The company\'s details are saved.';
  });
}
export async function officer(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    const name = v.need('name', 'Their name');
    await saveOfficer(c, { name, role: v.text('role') === 'secretary' ? 'secretary' : 'director', starts_on: v.day('starts_on', 'The day they started'), ends_on: v.dayOr('ends_on') }, v.idOrNone('id') ?? undefined);
    return `${name} is saved.`;
  });
}
export async function removeOfficer(f: FormData): Promise<Said> {
  return act(f, async (c, v) => { await dropOfficer(c, v.id()); return 'They are removed.'; });
}
