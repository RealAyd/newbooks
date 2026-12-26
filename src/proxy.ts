import { NextRequest, NextResponse } from 'next/server';
import { SIGNED_OUT } from '@/lib/words';

/** The pages for somebody who hasn't signed in yet. */
const OPEN = new Set(['/login', '/signup', '/join', '/forgotten']);
/**
 * What a page may load and do. A script runs only if it carries the word made for this one visit, or was loaded by one that does, so
 * nothing that somebody manages to write into a page can run. Styles may be written into a page, because charts set their sizes that way.
 */
function policy(word: string): string {
  const building = process.env.NODE_ENV === 'development';
  return [
    "default-src 'self'", `script-src 'self' 'nonce-${word}' 'strict-dynamic'${building ? " 'unsafe-eval'" : ''}`, "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob:",
    `connect-src 'self'${building ? ' ws: wss:' : ''}`, "frame-src 'self'", "object-src 'none'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'",
  ].join('; ');
}

/** Sends visitors without a session to sign in, and remembers where they were going. The session itself is checked by each screen. */
export function proxy(q: NextRequest): NextResponse {
  if (!OPEN.has(q.nextUrl.pathname) && !q.cookies.has('newbooks')) {
    // A form that is still open is told so, and keeps what has been typed into it.
    if (q.headers.has('next-action')) return new NextResponse(SIGNED_OUT, { status: 401, headers: { 'content-type': 'text/plain', 'cache-control': 'no-store' } });
    const to = q.nextUrl.clone(), reading = q.method === 'GET' || q.method === 'HEAD', from = q.nextUrl.pathname + (reading ? q.nextUrl.search : '');
    to.pathname = '/login'; to.search = from === '/' ? '' : `?next=${encodeURIComponent(from)}`;
    return NextResponse.redirect(to, reading ? 307 : 303);
  }
  // Next.js reads the word from the request, and puts it on its own scripts.
  const says = policy(Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('base64')), headers = new Headers(q.headers);
  headers.set('content-security-policy', says);
  const r = NextResponse.next({ request: { headers } });
  r.headers.set('content-security-policy', says);
  return r;
}
export const config = { matcher: ['/((?!_next/|api/|icon|favicon|robots).*)'] };
