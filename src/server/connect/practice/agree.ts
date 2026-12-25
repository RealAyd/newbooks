import { createHash, randomBytes, randomUUID } from 'node:crypto';

/** What a stand-in remembers. Every one that people agree on keeps its codes and keys here, and the rest is its own. */
export interface State { grants?: { codes: Record<string, { challenge: string; redirect: string; until: number }>; access: Record<string, number>; renew: string[] }; [k: string]: any }
const grants = (s: State) => (s.grants ??= { codes: {}, access: {}, renew: [] });
export const json = (status: number, body: unknown, headers: Record<string, string> = {}): Response => new Response(body === null ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'x-correlationid': randomUUID(), ...headers } });
const words = () => randomBytes(24).toString('base64url');

/** The part of OAuth that a service does: the page where somebody agrees, and swapping what comes back for keys. Codes and renewal keys work once, as HMRC's do. */
export async function agreeing(req: Request, path: string, s: State, at: Date, o: { seconds: number; reusable?: boolean }): Promise<Response | null> {
  const u = new URL(req.url), g = grants(s), now = at.getTime();
  if (path === '/agree') {
    const q = u.searchParams, redirect = q.get('redirect_uri') ?? '';
    if (q.get('response_type') !== 'code' || !q.get('client_id') || !redirect || !q.get('state') || !q.get('code_challenge') || q.get('code_challenge_method') !== 'S256') return json(400, { error: 'invalid_request', error_description: 'Something is missing from the address' });
    const back = new URLSearchParams({ state: q.get('state')! });
    if (q.get('answer') === 'yes') { const code = words(); g.codes[code] = { challenge: q.get('code_challenge')!, redirect, until: now + 600_000 }; back.set('code', code); }
    else { back.set('error', 'access_denied'); back.set('error_description', 'user denied the authorization'); back.set('error_code', 'USER_DENIED_AUTHORIZATION'); }
    return new Response(null, { status: 302, headers: { location: `${redirect}?${back}` } });
  }
  if (path !== '/token') return null;
  const f = new URLSearchParams(await req.text()), no = (error: string, why: string) => json(400, { error, error_description: why });
  if (req.method !== 'POST') return json(405, { error: 'invalid_request' });
  if (!(req.headers.get('authorization') ?? '').startsWith('Basic ') && (!f.get('client_id') || !f.get('client_secret'))) return json(401, { error: 'invalid_client', error_description: 'invalid client id or secret' });
  const give = () => { const access = words(), renew = words(); g.access[access] = now + o.seconds * 1000; g.renew.push(renew); return json(200, { access_token: access, refresh_token: renew, expires_in: o.seconds, token_type: 'bearer' }); };
  if (f.get('grant_type') === 'authorization_code') {
    const c = g.codes[f.get('code') ?? '']; delete g.codes[f.get('code') ?? ''];
    if (!c || c.until < now) return no('invalid_grant', 'code is invalid');
    if (c.redirect !== f.get('redirect_uri')) return no('invalid_grant', 'redirect_uri does not match');
    if (createHash('sha256').update(f.get('code_verifier') ?? '').digest('base64url') !== c.challenge) return no('invalid_grant', 'code_verifier does not match');
    return give();
  }
  if (f.get('grant_type') === 'client_credentials') { const access = words(); g.access[access] = now + o.seconds * 1000; return json(200, { access_token: access, expires_in: o.seconds, token_type: 'bearer' }); }
  if (f.get('grant_type') === 'refresh_token') {
    const i = g.renew.indexOf(f.get('refresh_token') ?? '');
    if (i < 0) return no('invalid_grant', 'refresh_token is invalid');
    if (!o.reusable) g.renew.splice(i, 1);
    return give();
  }
  return no('unsupported_grant_type', 'grant_type is not supported');
}
/** Whether a call carries a key that was given out here and still works. */
export function allowed(req: Request, s: State, at: Date): boolean {
  const key = /^Bearer (.+)$/i.exec(req.headers.get('authorization') ?? '')?.[1];
  return !!key && (grants(s).access[key] ?? 0) > at.getTime();
}
