import type { NextRequest } from 'next/server';
import { ask } from '@/server/assistant';
import { Forbidden, UserError, allowed } from '@/server/context';
import { bodyUpTo } from '@/server/inbound';
import { signedIn } from '@/server/session';

/** Sends a line for each thing being looked up, then the answer. Each line is one piece of JSON. */
export async function POST(req: NextRequest) {
  const c = await signedIn();
  if (!c) return Response.json({ error: 'You have been signed out. Sign in again to ask this.' }, { status: 401 });
  if (c.temporary) return Response.json({ error: 'Choose your own password first. Open your account page to do that.' }, { status: 403 });
  if (!allowed(c, 'assistant.use')) return Response.json({ error: 'Your role doesn\'t include the assistant.' }, { status: 403 });
  const body = await bodyUpTo(req, 64 * 1024).then((s): unknown => JSON.parse(s ?? '')).catch(() => null), question = body && typeof body === 'object' && 'question' in body ? String(body.question) : '', text = new TextEncoder();
  const lines = new ReadableStream<Uint8Array>({
    async start(out) {
      // Someone may close the page part way through. The answer is still kept for them.
      const send = (o: object) => { try { out.enqueue(text.encode(`${JSON.stringify(o)}\n`)); } catch { /* nobody is listening */ } };
      send({ step: 'Looking through your records' });
      try { send({ turn: await ask(c, question, (step) => send({ step })) }); }
      catch (e) { const known = e instanceof UserError || e instanceof Forbidden; if (!known) console.error('Question failed', e); send({ error: known ? e.message : 'That question couldn\'t be answered. Try again.' }); }
      try { out.close(); } catch { /* already closed */ }
    },
  });
  return new Response(lines, { headers: { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store', 'x-accel-buffering': 'no' } });
}
