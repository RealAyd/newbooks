import { createHash, randomBytes, randomUUID } from 'node:crypto';

/** What a stand-in remembers. Every one that people agree on keeps its codes and keys here, and the rest is its own. */
export interface State { grants?: { codes: Record<string, { challenge: string; redirect: string; until: number }>; access: Record<string, number>; renew: string[] }; [k: string]: any }
const grants = (s: State) => (s.grants ??= { codes: {}, access: {}, renew: [] });
export const json = (status: number, body: unknown, headers: Record<string, string> = {}): Response => new Response(body === null ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'x-correlationid': randomUUID(), ...headers } });
const words = () => randomBytes(24).toString('base64url');

/** The part of OAuth that a service does: the page where somebody agrees, and swapping what comes back for keys. Codes and renewal keys work once, as HMRC's do. */
export async function agreeing(req: Request, path: string, s: State, at: Date, o: { seconds: number; reusable?: boolean; /** Why a key that renews can't be used any more, if it can't. */ over?: () => boolean;
  /** False for a service that takes no proof of who started and relies on the secret, which then has to come in a header. */ proof?: boolean; basic?: boolean }): Promise<Response | null> {
  const u = new URL(req.url), g = grants(s), now = at.getTime();
  if (path === '/agree') {
    const q = u.searchParams, redirect = q.get('redirect_uri') ?? '';
    if (q.get('response_type') !== 'code' || !q.get('client_id') || !redirect || !q.get('state') || (o.proof !== false && (!q.get('code_challenge') || q.get('code_challenge_method') !== 'S256'))) return json(400, { error: 'invalid_request', error_description: 'Something is missing from the address' });
    const back = new URLSearchParams({ state: q.get('state')! });
    if (q.get('answer') === 'yes') { const code = words(); g.codes[code] = { challenge: q.get('code_challenge') ?? '', redirect, until: now + 600_000 }; back.set('code', code); }
    else { back.set('error', 'access_denied'); back.set('error_description', 'user denied the authorization'); back.set('error_code', 'USER_DENIED_AUTHORIZATION'); }
    return new Response(null, { status: 302, headers: { location: `${redirect}?${back}` } });
  }
  if (path !== '/token') return null;
  const f = new URLSearchParams(await req.text()), no = (error: string, why: string) => json(400, { error, error_description: why });
  if (req.method !== 'POST') return json(405, { error: 'invalid_request' });
  if (!known(req, f, o.basic)) return json(401, { error: 'invalid_client', error_description: 'invalid client id or secret' });
  const give = (same?: string) => {
    const access = words(), renew = same ?? words();
    // Keys that have run out are thrown away, or a practice copy that is used for months would remember thousands.
    for (const [k, until] of Object.entries(g.access)) if (until < now) delete g.access[k];
    g.access[access] = now + o.seconds * 1000; if (!same) g.renew.push(renew);
    return json(200, { access_token: access, refresh_token: renew, expires_in: o.seconds, token_type: 'bearer' });
  };
  if (f.get('grant_type') === 'authorization_code') {
    const c = g.codes[f.get('code') ?? '']; delete g.codes[f.get('code') ?? ''];
    if (!c || c.until < now) return no('invalid_grant', 'code is invalid');
    if (c.redirect !== f.get('redirect_uri')) return no('invalid_grant', 'redirect_uri does not match');
    if (o.proof !== false && createHash('sha256').update(f.get('code_verifier') ?? '').digest('base64url') !== c.challenge) return no('invalid_grant', 'code_verifier does not match');
    return give();
  }
  if (f.get('grant_type') === 'client_credentials') { const access = words(); g.access[access] = now + o.seconds * 1000; return json(200, { access_token: access, expires_in: o.seconds, token_type: 'bearer' }); }
  if (f.get('grant_type') === 'refresh_token') {
    const i = g.renew.indexOf(f.get('refresh_token') ?? '');
    if (i < 0 || o.over?.()) return no('invalid_grant', 'refresh_token is invalid');
    if (!o.reusable) g.renew.splice(i, 1);
    return give(o.reusable ? g.renew[i] : undefined);
  }
  return no('unsupported_grant_type', 'grant_type is not supported');
}
/** Whether whoever asks has said who they are: an id and a secret in a header, or beside what is asked where the service takes that too. */
export function known(req: Request, f: URLSearchParams, basic?: boolean): boolean {
  const [id, secret] = Buffer.from(/^Basic (.+)$/.exec(req.headers.get('authorization') ?? '')?.[1] ?? '', 'base64').toString().split(':');
  return (!!id && !!secret) || (!basic && !!f.get('client_id') && !!f.get('client_secret'));
}
/** Gives a fresh key to somebody who already holds one that renews, as a service does when it carries an agreement on. */
export function another(s: State, at: Date, seconds: number): string { const access = words(); grants(s).access[access] = at.getTime() + seconds * 1000; return access; }
/** Whether a key that renews was given out here. */
export const renews = (s: State, key: string): boolean => grants(s).renew.includes(key);
/** Takes back every key, as when somebody ends the agreement at the service itself. */
export function revoke(s: State): void { const g = grants(s); g.access = {}; g.renew = []; g.codes = {}; }
/** Whether a call carries a key that was given out here and still works. */
export function allowed(req: Request, s: State, at: Date): boolean {
  const key = /^Bearer (.+)$/i.exec(req.headers.get('authorization') ?? '')?.[1];
  return !!key && (grants(s).access[key] ?? 0) > at.getTime();
}
