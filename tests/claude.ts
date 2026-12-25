import { createServer } from 'node:http';
import type { Ctx } from '@/server/context';

type Reply = { status?: number; body: unknown };
/** Stands in for the Claude API on this machine, so tests can see exactly what would be sent and choose the replies. */
export async function fakeClaude() {
  const f = {
    sent: [] as any[], heads: [] as any[], script: [] as ((body: any) => Reply)[],
    reset() { f.sent = []; f.heads = []; f.script = []; },
    async stop() { delete process.env.ANTHROPIC_BASE_URL; delete process.env.ANTHROPIC_API_KEY; await new Promise((ok) => server.close(ok)); },
  };
  const server = createServer((q, r) => { let b = ''; q.on('data', (d) => { b += d; }); q.on('end', () => { const body = JSON.parse(b); f.sent.push(body); f.heads.push({ url: q.url, ...q.headers }); const a = (f.script.shift() ?? (() => ({ status: 500, body: { type: 'error', error: { type: 'api_error', message: 'No reply was planned' } } })))(body); r.writeHead(a.status ?? 200, { 'content-type': 'application/json' }); r.end(JSON.stringify(a.body)); }); });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${(server.address() as { port: number }).port}`; process.env.ANTHROPIC_API_KEY = 'test-key';
  return f;
}
export const reply = (content: object[], stop_reason: string): Reply => ({ body: { id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-opus-5-6', content, stop_reason, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 5 } } });
export const say = (text: string) => () => reply([{ type: 'text', text }], 'end_turn');
export const call = (name: string, input: object) => () => reply([{ type: 'tool_use', id: 'toolu_1', name, input }], 'tool_use');
/** The same person, in an organisation that has turned AI on. */
export const withAi = (c: Ctx): Ctx => ({ ...c, org: { ...c.org, settings: { ...c.org.settings, ai: true } } });
