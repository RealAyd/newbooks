'use server';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { act, Fields, inWords, type Said } from '@/server/act';
import { checkSignIn, demoSession, endSession, startSession, switchOrg } from '@/server/auth';
import { db } from '@/server/db/client';
import { signUp } from '@/server/org';
import { COOKIE, keepToken, me, signedIn, token } from '@/server/session';

const inside = (to: string): string => (/^\/(?![/\\])/.test(to) && !to.startsWith('/login') ? to : '/');
export async function signIn(f: FormData): Promise<Said> {
  const v = new Fields(f);
  try { const d = await db(); await keepToken(await startSession(d, await checkSignIn(d, v.text('email'), String(f.get('password') ?? '')))); } catch (e) { return { error: inWords(e) }; }
  redirect(inside(v.text('next')));
}
export async function signInAs(f: FormData): Promise<Said> {
  const v = new Fields(f);
  try { await keepToken(await demoSession(await db(), v.id('person', 'someone'))); } catch (e) { return { error: inWords(e) }; }
  redirect(inside(v.text('next')));
}
export async function signOut(): Promise<Said> {
  const t = await token();
  if (t) await endSession(await db(), t);
  (await cookies()).delete(COOKIE);
  return { leave: '/login' };
}
export async function setUp(f: FormData): Promise<Said> {
  const v = new Fields(f), here = await signedIn();
  try {
    const d = await db(), sector = v.text('sector'), org = { name: v.text('org'), sector: (['business', 'academy', 'charity'].includes(sector) ? sector : 'business') as 'business', yearStartMonth: Number(v.text('start')), vatNumber: v.maybe('vat') };
    const r = await signUp(d, here ? { userId: here.userId! } : { name: v.text('name'), email: v.text('email'), password: String(f.get('password') ?? '') }, org);
    if (here) await switchOrg(d, (await token())!, r.userId, r.orgId); else await keepToken(await startSession(d, r.userId, r.orgId));
  } catch (e) { return { error: inWords(e) }; }
  return { leave: '/' };
}
export async function changeOrg(f: FormData): Promise<Said> {
  const v = new Fields(f), c = await me();
  try { await switchOrg(c.db, (await token())!, c.userId!, v.id('org', 'an organisation')); } catch (e) { return { error: inWords(e) }; }
  return { leave: inside(v.text('next') || '/') };
}
export async function runNow(f: FormData): Promise<Said> {
  return act(f, async (ctx) => {
    const { need } = await import('@/server/context'), { sweep } = await import('@/server/domain/automation');
    need(ctx, 'messages.manage');
    const s = await sweep(ctx), many = (n: number, one: string, more: string) => (n ? `${n} ${n === 1 ? one : more}` : '');
    const did = [many(s.reminders, 'reminder', 'reminders'), many(s.escalations, 'escalation', 'escalations'), many(s.chased, 'invoice chased', 'invoices chased'), many(s.notices, 'contract notice', 'contract notices'), many(s.matched, 'bank line matched', 'bank lines matched'), many(s.sent, 'message sent', 'messages sent')].filter(Boolean);
    return did.length ? `Done: ${did.join(', ')}.` : 'Everything was already up to date.';
  });
}
