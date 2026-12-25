import { NextRequest, NextResponse } from 'next/server';

/** Sends visitors without a session to sign in, and remembers where they were going. The session itself is checked by each screen. */
export function proxy(q: NextRequest): NextResponse {
  if (q.cookies.has('newbooks')) return NextResponse.next();
  const to = q.nextUrl.clone(), from = q.nextUrl.pathname + q.nextUrl.search;
  to.pathname = '/login'; to.search = from === '/' ? '' : `?next=${encodeURIComponent(from)}`;
  return NextResponse.redirect(to);
}
export const config = { matcher: ['/((?!_next/|api/|login|signup|forgotten|icon|favicon|robots).*)'] };
