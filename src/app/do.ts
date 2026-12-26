'use server';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { act, Fields, inWords, type Said } from '@/server/act';
import { after } from 'next/server';
import { changePassword, checkSignIn, demoSession, endOthers, endSession, passwordLink, passwordMail, switchOrg, useLink as openLink } from '@/server/auth';
import { UserError } from '@/server/context';
import { audit, linksFrom } from '@/server/core';
import { sendDirect } from '@/server/domain/mail';
import { db } from '@/server/db/client';
import { join } from '@/server/invites';
import { mark, placeOf, within } from '@/server/limits';
import { signUp } from '@/server/org';
import { askToSignUp, finishSignUp } from '@/server/signups';
import { COOKIE, from, keepToken, me, remember, signInHere, signedIn, token, whereFrom } from '@/server/session';
import { inside } from '@/lib/inside';

/** Passwords are taken exactly as they were typed. A space at either end is part of one. */
const typed = (f: FormData, k = 'password'): string => String(f.get(k) ?? '');
/** An email that is worked out and sent once the answer has gone, so how long the answer takes gives nothing away. */
const later = (what: () => Promise<{ to: string; subject: string; text: string } | null>): void => after(async () => {
  try { const m = await what(); if (m) await sendDirect(m); } catch (e) { console.error('An email with a link could not be sent', e); }
});
export async function signIn(f: FormData): Promise<Said> {
  const v = new Fields(f);
  try { const d = await db(); await signInHere(d, await checkSignIn(d, v.text('email'), typed(f), await from())); } catch (e) { return { error: inWords(e) }; }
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
  const v = new Fields(f), base = linksFrom();
  if (!base) return { error: 'This copy of NewBooks can\'t send email. Ask whoever manages settings in your organisation for a new password.' };
  try {
    const email = v.need('email', 'Your email'), d = await db(), place = placeOf((await whereFrom()).ip);
    if (place && !(await within(d, mark('place', place), 'forgotten', 20, 60))) throw new UserError('Too many links have been asked for from here. Try again in an hour.');
    later(async () => { const l = await passwordLink(d, email); return l && passwordMail(l, base); });
  } catch (e) { return { error: inWords(e) }; }
  redirect('/forgotten?sent=1');
}
export async function choosePassword(f: FormData): Promise<Said> {
  try {
    const d = await db(), id = await openLink(d, typed(f, 'key'), typed(f));
    // Somebody who has only been invited so far has nowhere to go until they accept.
    try { await signInHere(d, id); } catch (e) { if (e instanceof UserError) return { leave: '/login?chosen=1' }; throw e; }
  } catch (e) { return { error: inWords(e) }; }
  return { leave: '/' };
}
/** Takes up an invitation, as whoever is signed in here already or as the person it was sent to. */
export async function accept(f: FormData): Promise<Said> {
  const v = new Fields(f), here = await signedIn(), mine = v.yes('mine');
  try {
    if (mine && !here) throw new UserError('You have been signed out since this page was opened. Load it again.');
    const d = await db(), had = await token(), r = await join(d, typed(f, 'key'), mine ? { userId: here!.userId! } : { name: v.text('name'), password: typed(f), next: typed(f, 'next') }, await from());
    if (mine) await switchOrg(d, had!, r.userId, r.orgId);
    else { if (had) await endSession(d, had); await signInHere(d, r.userId, r.orgId); }
  } catch (e) { return { error: inWords(e) }; }
  return { leave: '/' };
}
export async function ownPassword(f: FormData): Promise<Said> {
  const c = await me({ first: true });
  try {
    await changePassword(c.db, c.userId!, typed(f, 'now'), typed(f), (await token())!);
    await remember(c.db, c.userId!);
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
    const { ip } = await whereFrom(), base = linksFrom(), who = { name: v.text('name'), email: v.text('email') };
    if (here) { const r = await signUp(d, { userId: here.userId! }, org); await switchOrg(d, (await token())!, r.userId, r.orgId); }
    else if (base) { later(await askToSignUp(d, who, org, { ip, base })); return { leave: '/signup?sent=1' }; }
    else { const r = await signUp(d, { ...who, password: typed(f), ip }, org); await signInHere(d, r.userId, r.orgId); }
  } catch (e) { return { error: inWords(e) }; }
  return { leave: '/' };
}
/** The second half of setting up an organisation, from the link that was sent to their address. */
export async function finishSetUp(f: FormData): Promise<Said> {
  try {
    const d = await db(), had = await token(), r = await finishSignUp(d, typed(f, 'key'), typed(f));
    if (had) await endSession(d, had);
    await signInHere(d, r.userId, r.orgId);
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
