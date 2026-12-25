import { type Server, createServer } from 'node:http';
import { STAND_INS } from '../src/server/connect/practice';
import type { State } from '../src/server/connect/practice/agree';
import type { ServiceKey } from '../src/server/connect/services';

export interface Seen { method: string; path: string; headers: Record<string, string>; body: string }
/**
 * The stand-ins behind a real web server, so that the calls, headers, timeouts and lost connections are real ones. `day` is the date
 * they think it is. Everything they were sent is in `seen`.
 */
export async function standIns(start: Partial<Record<ServiceKey, State>>, day: string): Promise<{ url: string; state: Record<string, any>; seen: Seen[]; close(): Promise<void> }> {
  const state: Record<string, any> = start, seen: Seen[] = [], hour = () => new Date(`${day}${new Date().toISOString().slice(10)}`);
  const server: Server = createServer((q, a) => {
    const parts: Buffer[] = [];
    q.on('data', (b: Buffer) => parts.push(b)).on('end', async () => {
      const [, k, ...rest] = (q.url ?? '').split('?')[0].split('/') as [string, ServiceKey, ...string[]], body = Buffer.concat(parts).toString('utf8'), headers = Object.fromEntries(Object.entries(q.headers).map(([n, v]) => [n, String(v)]));
      seen.push({ method: q.method ?? '', path: q.url ?? '', headers, body });
      try {
        const r = await STAND_INS[k].answer(new Request(`http://${headers.host}${q.url}`, { method: q.method, headers, ...(body ? { body } : {}) }), `/${rest.join('/')}`, state[k], hour());
        a.writeHead(r.status, Object.fromEntries(r.headers)); a.end(Buffer.from(await r.arrayBuffer()));
      } catch (e) { if ((e as Error).message !== 'lost') console.error(e); q.socket.destroy(); }
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as { port: number };
  return { url: `http://127.0.0.1:${port}`, state, seen, close: () => new Promise((done) => { server.closeAllConnections(); server.close(() => done()); }) };
}
/** Sets the server's settings for one test file, and puts back what was there. */
export function settings(on: Record<string, string>): () => void {
  const was = Object.fromEntries(Object.keys(on).map((k) => [k, process.env[k]]));
  Object.assign(process.env, on);
  return () => { for (const [k, v] of Object.entries(was)) if (v === undefined) delete process.env[k]; else process.env[k] = v; };
}
/** Goes to the page where a service asks for agreement, as a person would, and gives back what it sends them home with. */
export async function agree(url: string, answer: 'yes' | 'no' = 'yes'): Promise<Record<string, string>> {
  const r = await fetch(`${url}&answer=${answer}`, { redirect: 'manual' });
  return Object.fromEntries(new URL(r.headers.get('location')!).searchParams);
}
