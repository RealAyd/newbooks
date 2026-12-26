import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { standInFront } from '@/server/front';
import { SIGNED_OUT } from '@/lib/words';

// Next.js takes in the whole of whatever reaches it, and so does this server.
let server: http.Server, port = 0, off: () => void, got: { url: string; bytes: number }[] = [], asked: string[] = [];
beforeAll(async () => {
  off = standInFront(async (t) => { asked.push(t); if (t === 'broken') throw new Error('The database is away'); return t === 'real'; });
  server = http.createServer((q, a) => { let n = 0; q.on('data', (b: Buffer) => { n += b.length; }); q.on('end', () => { got.push({ url: q.url!, bytes: n }); a.end('taken in'); }); });
  await new Promise<void>((r) => { server.listen(0, '127.0.0.1', r); }); port = (server.address() as AddressInfo).port;
});
afterAll(() => { off(); server.closeAllConnections(); server.close(); });
beforeEach(() => { got = []; asked = []; });

const MB = 1024 * 1024;
/** Sends the start of a request, and the given number of bytes of its body, and waits for whatever is said back. */
async function send(head: string[], bytes: number, then?: (s: net.Socket) => void): Promise<string> {
  const s = net.connect(port, '127.0.0.1');
  try {
    return await new Promise<string>((done, fail) => {
      let text = ''; const late = setTimeout(() => done(text || 'nothing yet'), 4000);
      s.on('error', fail); s.on('data', (b) => { text += b.toString(); if (then && !text.includes('taken in')) { const go = then; then = undefined; go(s); return; } clearTimeout(late); done(text); });
      s.write(`${[head[0], 'Host: books.example', ...head.slice(1)].join('\r\n')}\r\n\r\n`); if (bytes) s.write(Buffer.alloc(bytes, 'x'));
    });
  } finally { s.destroy(); }
}
const large = `Content-Length: ${44 * MB}`;

describe('a large upload', () => {
  it('is turned away from a stranger before it has arrived', async () => {
    const said = await send(['POST /documents HTTP/1.1', large], 1000);
    expect(said).toMatch(/^HTTP\/1\.1 401 /); expect(said).toMatch(/content-type: text\/plain\r\n/i); expect(said).toContain(SIGNED_OUT);
    expect(got).toEqual([]); expect(asked).toEqual([]);
  });
  it('isn\'t let in by a cookie that somebody made up', async () => {
    expect(await send(['POST /documents HTTP/1.1', large, 'Cookie: newbooks=made-up'], 1000)).toMatch(/^HTTP\/1\.1 401 /);
    expect(asked).toEqual(['made-up']); expect(got).toEqual([]);
    // A cookie with a similar name is a different one.
    expect(await send(['POST /documents HTTP/1.1', large, 'Cookie: notnewbooks=real'], 1000)).toMatch(/^HTTP\/1\.1 401 /); expect(asked).toEqual(['made-up']);
  });
  it('arrives whole from somebody who is signed in', async () => {
    expect(await send(['POST /documents HTTP/1.1', `Content-Length: ${3 * MB}`, 'Cookie: one=1; newbooks=real; two=2'], 3 * MB)).toMatch(/^HTTP\/1\.1 200 [\s\S]*taken in/);
    expect(got).toEqual([{ url: '/documents', bytes: 3 * MB }]);
  });
  it('is asked about when it doesn\'t say how long it is', async () => {
    expect(await send(['POST /signup HTTP/1.1', 'Transfer-Encoding: chunked'], 0)).toMatch(/^HTTP\/1\.1 401 /); expect(got).toEqual([]);
    expect(await send(['POST /signup HTTP/1.1', 'Transfer-Encoding: chunked', 'Cookie: newbooks=real', '', '3\r\nabc\r\n0'], 0)).toMatch(/taken in/); expect(got).toEqual([{ url: '/signup', bytes: 3 }]);
  });
  it('to the address for incoming email is checked there, by its secret', async () => {
    expect(await send(['POST /api/inbound HTTP/1.1', `Content-Length: ${2 * MB}`], 2 * MB)).toMatch(/taken in/); expect(await send(['POST /api/inbound?x=1 HTTP/1.1', `Content-Length: ${2 * MB}`], 2 * MB)).toMatch(/taken in/);
    for (const to of ['/api/inbound/../../login', '/api/inbound%2f..%2f..%2flogin', '/api/ask', '/login?x=/api/inbound', '//api/inbound']) expect(await send([`POST ${to} HTTP/1.1`, large], 1000), to).toMatch(/^HTTP\/1\.1 401 /);
    expect(got).toHaveLength(2);
  });
  it('waits for another time while nobody can say who sent it', async () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(await send(['PUT /documents HTTP/1.1', large, 'Cookie: newbooks=broken'], 1000)).toMatch(/^HTTP\/1\.1 503 /); expect(got).toEqual([]); expect(said).toHaveBeenCalledOnce(); said.mockRestore();
  });
  it('that was turned away doesn\'t get in the way of what follows on the same connection', async () => {
    const said = await send(['POST /documents HTTP/1.1', `Content-Length: ${2 * MB}`], 1000, (s) => { s.write(Buffer.alloc(2 * MB - 1000, 'x')); s.write('POST /login HTTP/1.1\r\nHost: books.example\r\nContent-Length: 2\r\n\r\nhi'); });
    expect(said).toMatch(/^HTTP\/1\.1 401 [\s\S]*HTTP\/1\.1 200 [\s\S]*taken in/); expect(got).toEqual([{ url: '/login', bytes: 2 }]);
  });
});
it('nobody is asked about an ordinary form, or about reading a page', async () => {
  expect(await send(['POST /login HTTP/1.1', 'Content-Length: 5', 'Cookie: newbooks=old'], 5)).toMatch(/taken in/); expect(await send(['GET /payables HTTP/1.1'], 0)).toMatch(/taken in/);
  expect(asked).toEqual([]); expect(got.map((g) => g.url)).toEqual(['/login', '/payables']);
});
it('an address that can\'t be read leads nowhere, instead of to an error', async () => {
  for (const path of ['/payables/%E0%A4?see=lines', '/api/reports/%', '/a%20b/%zz', '/payables/%25?q=%E0%A4', '/a%20b']) expect(await send([`GET ${path} HTTP/1.1`], 0), path).toMatch(/taken in/);
  // One that can be read stays as it is, and so does whatever follows it.
  expect(got.map((g) => g.url)).toEqual(['/payables/%25E0%25A4?see=lines', '/api/reports/%25', '/a%2520b/%25zz', '/payables/%25?q=%E0%A4', '/a%20b']);
});
it('is watched once, however often the server says so', async () => {
  const again = standInFront(async (t) => { asked.push(`second ${t}`); return true; });
  try { expect(await send(['POST /documents HTTP/1.1', `Content-Length: ${2 * MB}`, 'Cookie: newbooks=whoever'], 2 * MB)).toMatch(/taken in/); expect(asked).toEqual(['second whoever']); }
  finally { again(); off = standInFront(async (t) => t === 'real'); }
});
