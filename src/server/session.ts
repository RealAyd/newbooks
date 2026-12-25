import { cache } from 'react';
import { cookies, headers } from 'next/headers';
import { notFound, redirect } from 'next/navigation';
import { SESSION_HOURS, readSession } from './auth';
import { Ctx, Module, Permission, UserError, can, hasModule } from './context';
import { db } from './db/client';
import { ctxFor } from './org';

export const COOKIE = 'newbooks', SAID = 'newbooks_said';
export async function keepToken(token: string): Promise<void> {
  // Secure wherever the visitor used HTTPS. Plain HTTP is only expected on a developer's own computer.
  (await cookies()).set(COOKIE, token, { httpOnly: true, sameSite: 'lax', path: '/', maxAge: SESSION_HOURS * 3600, secure: (await headers()).get('x-forwarded-proto')?.split(',')[0] === 'https' });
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
export async function query(q: Query): Promise<Record<string, string>> { return Object.fromEntries(Object.entries(await q).map(([k, v]) => [k, (Array.isArray(v) ? v[0] : v) ?? '']).filter(([, v]) => v)); }
