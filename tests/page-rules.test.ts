import { NextRequest } from 'next/server';
import { unstable_doesMiddlewareMatch as covers, unstable_getResponseFromNextConfig as configured } from 'next/experimental/testing/server';
import { describe, expect, it } from 'vitest';
import nextConfig from '../next.config';
import { config, proxy } from '@/proxy';
import { SIGNED_OUT } from '@/lib/words';

const at = 'https://books.example', ask = (path: string, o: { method?: string; headers?: Record<string, string> } = {}) => proxy(new NextRequest(at + path, o));
const signedIn = { cookie: 'newbooks=anything' }, says = (r: Response): string => r.headers.get('content-security-policy') ?? '', word = (r: Response): string | undefined => /'nonce-([^']+)'/.exec(says(r))?.[1];

describe('somebody who hasn\'t signed in', () => {
  it('is sent to sign in, and then to where they were going', () => {
    const to = (r: Response) => [r.status, r.headers.get('location')];
    expect(to(ask('/'))).toEqual([307, `${at}/login`]); expect(to(ask('/payables?view=held'))).toEqual([307, `${at}/login?next=%2Fpayables%3Fview%3Dheld`]);
    // A form sent without scripts isn't sent on to the sign-in page as well.
    expect(to(ask('/payables/add?x=1', { method: 'POST' }))).toEqual([303, `${at}/login?next=%2Fpayables%2Fadd`]);
  });
  it('can open the pages that let them in, and no others that look like them', () => {
    for (const p of ['/login', '/signup', '/join', '/forgotten']) expect(ask(`${p}?key=1`).headers.get('location'), p).toBeNull();
    for (const p of ['/login/x', '/loginx', '/join/payables', '/portal']) expect(ask(p).headers.get('location'), p).toContain('/login?next=');
  });
  it('is told so when they send a form that is still open, in words the form can show', async () => {
    const r = ask('/payables/add', { method: 'POST', headers: { 'next-action': '40ab' } });
    expect([r.status, r.headers.get('content-type'), await r.text()]).toEqual([401, 'text/plain', SIGNED_OUT]);
  });
});

describe('what a page may do', () => {
  it('is limited to scripts that carry a word made for that visit', () => {
    const [a, b] = [ask('/payables', { headers: signedIn }), ask('/login')];
    for (const r of [a, b]) {
      expect(word(r)).toMatch(/^[\w+/]{22}==$/); expect(says(r)).toContain(`script-src 'self' 'nonce-${word(r)}' 'strict-dynamic';`); expect(says(r)).not.toMatch(/unsafe-eval|script-src[^;]*unsafe-inline|\*|https?:/);
      for (const rule of ["default-src 'self'", "object-src 'none'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'"]) expect(says(r).split('; ')).toContain(rule);
    }
    expect(word(a)).not.toBe(word(b)); expect(word(ask('/login'))).not.toBe(word(b));
  });
  it('is told to Next.js in the request, whatever the visitor sent there', () => {
    const r = ask('/login', { headers: { 'content-security-policy': "script-src 'nonce-mine'" } });
    expect(r.headers.get('x-middleware-request-content-security-policy')).toBe(says(r)); expect(says(r)).not.toContain('mine');
  });
  it('covers every page, and leaves downloads and the parts of a page alone', () => {
    const on = (p: string) => covers({ config, nextConfig, url: p });
    for (const p of ['/', '/login', '/signup', '/join', '/forgotten', '/payables', '/nowhere', '/apiary']) expect(on(p), p).toBe(true);
    for (const p of ['/api/documents/1', '/_next/static/x.js', '/icon.svg', '/robots.txt']) expect(on(p), p).toBe(false);
  });
});

describe('every answer', () => {
  const told = async (path: string, headers = {}) => (await configured({ url: at + path, nextConfig, headers })).headers;
  it('keeps a browser to HTTPS once it has come that way', async () => {
    expect((await told('/login', { 'x-forwarded-proto': 'https' })).get('strict-transport-security')).toBe('max-age=31536000'); expect((await told('/login', { 'x-forwarded-proto': 'https,http' })).get('strict-transport-security')).toBe('max-age=31536000');
    expect((await told('/login', { 'x-forwarded-proto': 'http' })).get('strict-transport-security')).toBeNull(); expect((await told('/login')).get('strict-transport-security')).toBeNull();
  });
  it('that is a download can load nothing, and only a stored file can be shown inside a page', async () => {
    const csv = await told('/api/reports/trial-balance'), paper = await told('/api/documents/00000000-0000-0000-0000-000000000000'), accounts = await told('/api/yearly/1/members');
    expect([csv.get('x-frame-options'), csv.get('content-security-policy')]).toEqual(['DENY', "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"]);
    expect([paper.get('x-frame-options'), paper.get('content-security-policy')]).toEqual(['SAMEORIGIN', "frame-ancestors 'self'"]); expect(accounts.get('content-security-policy')).toContain("default-src 'none'; style-src 'unsafe-inline'");
    for (const h of [csv, paper, accounts]) expect(h.get('x-content-type-options')).toBe('nosniff');
  });
});
