'use server';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { act, Fields, inWords, type Said } from '@/server/act';
import { after } from 'next/server';
import { changePassword, checkSignIn, demoSession, endOthers, endSession, passwordLink, startSession, switchOrg, useLink as openLink } from '@/server/auth';
import { audit } from '@/server/core';
import { mailReady, sendDirect } from '@/server/domain/mail';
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
/** Says the same whether or not the address is known, so the form can't be used to find out who has an account. */
export async function forgotten(f: FormData): Promise<Said> {
  const v = new Fields(f), base = process.env.NEWBOOKS_URL;
  if (!mailReady() || !base) return { error: 'This copy of NewBooks can\'t send email. Ask whoever manages settings in your organisation for a new password.' };
  try {
    const email = v.need('email', 'Your email'), d = await db();
    // Looked up after the answer has gone, so how long the answer takes doesn't give it away either.
    after(async () => {
      const l = await passwordLink(d, email);
      if (l) await sendDirect({ to: l.to, subject: 'Choose a new NewBooks password', text: `${l.name},\n\nOpen this link to choose a new password. It works once, for an hour.\n\n${new URL(`/forgotten?key=${l.key}`, base)}\n\nIf you didn't ask for this, ignore it. Your password hasn't changed.` });
    });
  } catch (e) { return { error: inWords(e) }; }
  redirect('/forgotten?sent=1');
}
export async function choosePassword(f: FormData): Promise<Said> {
  try { const d = await db(); await keepToken(await startSession(d, await openLink(d, String(f.get('key') ?? ''), String(f.get('password') ?? '')))); } catch (e) { return { error: inWords(e) }; }
  return { leave: '/' };
}
export async function ownPassword(f: FormData): Promise<Said> {
  const c = await me({ first: true });
  try {
    await changePassword(c.db, c.userId!, String(f.get('now') ?? ''), String(f.get('password') ?? ''), (await token())!);
    await audit(c, 'user', c.userId!, 'password', `${c.userName} chose a new password`);
  } catch (e) { return { error: inWords(e) }; }
  return c.temporary ? { leave: '/' } : { done: 'Password changed. You have been signed out everywhere else.' };
}
export async function signOutOthers(): Promise<Said> {
  const c = await me({ first: true }), n = await endOthers(c.db, c.userId!, (await token())!);
  return { done: n ? 'Signed out everywhere else.' : 'You weren\'t signed in anywhere else.' };
}
export async function setUp(f: FormData): Promise<Said> {
  const v = new Fields(f), here = await signedIn();
  try {
    const d = await db(), sector = v.text('sector'), org = { name: v.text('org'), sector: (['business', 'academy', 'charity'].includes(sector) ? sector : 'business') as 'business', yearStartMonth: Number(v.text('start')), vatNumber: v.maybe('vat'), settings: { alone: v.text('approver') === 'me' } };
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
    const did = [many(s.reminders, 'reminder', 'reminders'), many(s.escalations, 'escalation', 'escalations'), many(s.chased, 'customer reminded', 'customers reminded'), many(s.notices, 'contract notice', 'contract notices'), many(s.pay, 'pay run worked out', 'pay runs worked out'), many(s.matched, 'bank line matched', 'bank lines matched'), many(s.sent, 'message sent', 'messages sent')].filter(Boolean);
    return did.length ? `Done: ${did.join(', ')}.` : 'Everything was already up to date.';
  });
}
