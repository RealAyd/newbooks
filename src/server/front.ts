import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import { SIGNED_OUT } from '@/lib/words';

/** More than any form without a file. */
const MOST = 1024 * 1024;
const MINE = /(?:^|;\s*)newbooks=([\w-]+)/;
/** Incoming email has a secret and a limit of its own, which its address checks before it reads anything. */
const EMAIL = /^\/api\/inbound\/?(?:\?|$)/;

function large(q: IncomingMessage): boolean {
  if (q.method === 'GET' || q.method === 'HEAD' || EMAIL.test(q.url ?? '')) return false;
  const length = q.headers['content-length'];
  return length === undefined ? q.headers['transfer-encoding'] !== undefined : !(Number(length) <= MOST);
}
/**
 * Next.js answers with a bare error when it can't read an address, such as one that was cut off in the middle of a letter. Here its
 * percent signs are taken to be only that, so it is an address that leads nowhere and gets the usual answer.
 */
function readable(url: string): string {
  const [path = '', ...rest] = url.split('?');
  try { decodeURIComponent(path); return url; } catch { return [path.replaceAll('%', '%25'), ...rest].join('?'); }
}
const say = (a: ServerResponse, status: number, text: string): void => { a.writeHead(status, { 'content-type': 'text/plain', 'cache-control': 'no-store' }).end(text); };

type Listening = { emit: http.Server['emit'] };
const KEPT = Symbol.for('newbooks.front');
/**
 * What happens to a request before Next.js sees it. An address that can't be read is made readable. A large upload from somebody who
 * isn't signed in is turned away as soon as it begins, because Next.js holds the whole of one in memory, up to the limit in
 * next.config.ts, before any page or src/proxy.ts can answer, and a few strangers could fill the server that way. Node throws away
 * whatever still arrives after the answer.
 */
export function standInFront(signedIn: (token: string) => Promise<boolean>): () => void {
  const at = http.Server.prototype as unknown as Listening & { [KEPT]?: Listening['emit'] }, emit = (at[KEPT] ??= at.emit) as (...a: unknown[]) => boolean;
  at.emit = function (this: http.Server, event: string | symbol, ...rest: unknown[]): boolean {
    const [q, a] = rest as [IncomingMessage, ServerResponse], pass = () => emit.call(this, event, ...rest);
    if (event !== 'request') return pass();
    q.url = readable(q.url ?? '/');
    if (!large(q)) return pass();
    const token = MINE.exec(q.headers.cookie ?? '')?.[1];
    if (!token) say(a, 401, SIGNED_OUT);
    else void signedIn(token).then((ok) => { if (q.destroyed) return; if (ok) pass(); else say(a, 401, SIGNED_OUT); }, (e) => { console.error('An upload was turned away, because nobody could say who sent it', e); say(a, 503, 'NewBooks can\'t take this at the moment. Try again in a few minutes.'); });
    return true;
  } as Listening['emit'];
  return () => { if (at[KEPT]) { at.emit = at[KEPT]; delete at[KEPT]; } };
}
