import { cache } from 'react';
import { cookies, headers } from 'next/headers';
import { notFound, redirect } from 'next/navigation';
import { From, KNOWN_DAYS, SESSION_HOURS, knowBrowser, readSession, startSession } from './auth';
import { Ctx, Module, Permission, UserError, can, hasModule } from './context';
import { Db, db } from './db/client';
import { ctxFor } from './org';

export const COOKIE = 'newbooks', SAID = 'newbooks_said';
const KNOWN = 'newbooks_known';
/**
 * Whether the visitor came over HTTPS, so that what their browser keeps never goes out without it. Plain HTTP is only expected on a
 * developer's own computer. The browser says so itself with every form it sends. The server in front of NewBooks doesn't always pass it on.
 */
export async function overHttps(): Promise<boolean> {
  const h = await headers(), origin = h.get('origin'), via = h.get('x-forwarded-proto')?.split(',')[0]?.trim();
  return origin && origin !== 'null' ? origin.startsWith('https:') : via === 'https' || (!via && !!process.env.NEWBOOKS_URL?.startsWith('https:'));
}
/** Where a visitor is. Each server that a request passes through adds the address it came from at the end, and only the ones that whoever runs NewBooks put there can be trusted. */
export async function whereFrom(): Promise<{ ip: string | null }> {
  const hops = Math.max(1, Math.trunc(Number(process.env.NEWBOOKS_HOPS)) || 1), via = ((await headers()).get('x-forwarded-for') ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  return { ip: via.at(-hops) ?? null };
}
/** The same, with what this browser was given the last time somebody signed in on it. */
export const from = async (): Promise<From> => ({ ...(await whereFrom()), browser: (await cookies()).get(KNOWN)?.value });
export async function keepToken(token: string): Promise<void> {
  (await cookies()).set(COOKIE, token, { httpOnly: true, sameSite: 'lax', path: '/', maxAge: SESSION_HOURS * 3600, secure: await overHttps() });
}
/** Remembers this browser as one they use, so that strangers who guess at their password can't keep them out of it. */
export async function remember(d: Db, userId: string): Promise<void> {
  const jar = await cookies();
  jar.set(KNOWN, await knowBrowser(d, userId, jar.get(KNOWN)?.value ?? null), { httpOnly: true, sameSite: 'lax', path: '/', maxAge: KNOWN_DAYS * 86_400, secure: await overHttps() });
}
/** Signs somebody in on this browser, once they have shown who they are. */
export async function signInHere(d: Db, userId: string, orgId?: string): Promise<void> {
  await keepToken(await startSession(d, userId, orgId));
  await remember(d, userId);
}
export const token = async (): Promise<string | null> => (await cookies()).get(COOKIE)?.value ?? null;

/** Who is signed in, looked up once for each request. */
export const signedIn = cache(async (): Promise<Ctx | null> => {
  const t = await token();
  if (!t) return null;
  const d = await db(), s = await readSession(d, t);
  return s ? ctxFor(d, s.orgId, s.userId) : null;
});
/** Somebody whose password was set for them goes to choose their own before anything else. Only the pages that let them do it pass `first`. */
export async function me(o: { first?: boolean } = {}): Promise<Ctx> {
  const c = (await signedIn()) ?? redirect('/login');
  if (c.temporary && !o.first) redirect('/account');
  return c;
}

/** Opens a screen: the person must be signed in and allowed to see it, and the organisation must use that part of NewBooks. */
export async function screen(p?: Permission | Permission[], m?: Module): Promise<Ctx> {
  const c = await me();
  if (c.role === 'supplier' && p !== 'portal.view') redirect('/portal');
  if ((m && !hasModule(c.org, m)) || (p && ![p].flat().some((x) => can(c.role, x)))) redirect('/not-allowed');
  return c;
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isId = (s: unknown): s is string => typeof s === 'string' && UUID.test(s);
export const idOf = async (params: Promise<{ id: string }>): Promise<string> => { const { id } = await params; return isId(id) ? id : notFound(); };
/** A record that isn't there, or belongs to another organisation, is simply not found. */
export async function found<T>(p: Promise<T>): Promise<T> { try { return await p; } catch (e) { if (e instanceof UserError) notFound(); throw e; } }

export type Query = Promise<Record<string, string | string[] | undefined>>;
/** What an address asks for. The database can't hold the character that marks the end of a string, and nobody means to type it. */
export async function query(q: Query): Promise<Record<string, string>> { return Object.fromEntries(Object.entries(await q).map(([k, v]) => [k, ((Array.isArray(v) ? v[0] : v) ?? '').replaceAll('\0', '')]).filter(([, v]) => v)); }
