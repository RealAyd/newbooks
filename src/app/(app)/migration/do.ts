'use server';
import type { Taken } from '@/components/drop';
import { act, Fields, inWords, type Said } from '@/server/act';
import { switchOrg } from '@/server/auth';
import { after } from 'next/server';
import { FILES, type FileKind, addFile, attachEvidence, createProject, recognise, rehearse, saveMapping, trialCopy } from '@/server/domain/migration';
import { chooseSource, connectSource, endSource, finishMove, runFetch, startFetch } from '@/server/domain/sources';
import { me, token } from '@/server/session';
import { textOf } from '@/lib/csv';
import { oneOf } from '@/lib/pick';

export async function start(f: FormData): Promise<Said> {
  return act(f, async (c, v) => ({ go: `/migration/${await createProject(c, { name: v.text('name'), source: v.text('source'), cutover: v.day('cutover', 'The date of the closing balances') })}` }));
}
export async function add(f: FormData): Promise<{ error?: string; read?: Taken[] }> {
  const c = await me(), v = new Fields(f), read: Taken[] = [];
  try {
    const id = v.id('id', 'a move'), said = v.text('kind');
    for (const file of await v.files()) {
      try {
        const csv = textOf(file.bytes), kind = oneOf(FILES, said) ?? recognise(file.name, csv);
        if (!kind) { read.push({ name: file.name, tone: 'hold', said: /\.(xlsx?|ods|pdf)$/i.test(file.name) ? 'this isn\'t a CSV file. Open it, save it as CSV, and add that.' : 'NewBooks couldn\'t tell what this holds. Choose it from the list above, then add it again.' }); continue; }
        const rows = await addFile(c, id, kind, file.name, csv);
        read.push({ name: file.name, tone: 'good', said: `${FILES[kind].name}, ${rows.toLocaleString('en-GB')} row${rows === 1 ? '' : 's'}.` });
      } catch (e) { read.push({ name: file.name, tone: 'bad', said: inWords(e) }); }
    }
    return { read };
  } catch (e) { return { error: inWords(e) }; }
}
export async function map(f: FormData): Promise<Said> {
  return act(f, async (c, v) => { await saveMapping(c, v.id(), Object.fromEntries(v.rows('mapping').filter((r) => r.code).map((r) => [r.code, r.to ?? '']))); return 'Saved. The checks have been run again.'; });
}
export async function run(f: FormData): Promise<Said> {
  return act(f, async (c, v) => { const r = await rehearse(c, v.id()), n = r.checks.filter((k) => k.state === 'fail').length; return r.passed ? 'Every check passed. Nothing was kept, because this was a rehearsal.' : `${n === 1 ? 'One check' : `${n} checks`} didn't pass. Nothing was kept.`; });
}
export async function load(f: FormData): Promise<Said> {
  return act(f, async (c, v) => { const r = await finishMove(c, v.id()); return `Loaded. All ${r.compared.length} accounts match the old system to the penny.`; });
}
export async function trial(f: FormData): Promise<Said> {
  const said = await act(f, async (c, v) => { const org = await trialCopy(c, v.id()); await switchOrg(c.db, (await token())!, c.userId!, org); });
  return said.error ? said : { leave: '/' };
}
export async function evidence(f: FormData): Promise<{ error?: string; read?: Taken[] }> {
  const c = await me(), v = new Fields(f);
  try {
    const files = await v.files(), r = await attachEvidence(c, v.id(), files);
    return { read: files.map((x) => (r.loose.includes(x.name) ? { name: x.name, tone: 'hold', said: 'kept with the move, but no open item\'s reference was found in it.' } : { name: x.name, tone: 'good', said: 'linked to the item it belongs to.' })) };
  } catch (e) { return { error: inWords(e) }; }
}

/** Goes to Xero to agree that NewBooks may read from it, and comes back to the move. */
export async function fromXero(f: FormData): Promise<Said> { return act(f, async (c, v) => ({ leave: await connectSource(c, v.id()) })); }
export async function whichOrg(f: FormData): Promise<Said> { return act(f, async (c, v) => chooseSource(c, v.id(), v.need('org', 'The organisation to read'))); }
/** Starts reading, and answers at once. The reading goes on behind the page, which shows how far it has got. */
export async function readXero(f: FormData): Promise<Said> {
  return act(f, async (c, v) => { const id = await startFetch(c, v.id()); after(() => runFetch(c, id)); return 'NewBooks is reading from Xero. This page changes as it goes.'; });
}
export async function leaveXero(f: FormData): Promise<Said> {
  return act(f, async (c, v) => ((await endSource(c, v.id())) ? 'Disconnected, and Xero has been told to forget the agreement. What was read stays with the move.' : 'Disconnected. What was read stays with the move.'));
}
