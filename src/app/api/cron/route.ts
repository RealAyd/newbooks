import { db } from '@/server/db/client';
import { rounds } from '@/server/domain/automation';
import { strong, trusted } from '@/server/inbound';

export const maxDuration = 300;
/** Runs the daily round now, for a server that isn't awake to do it by itself. Running it twice in a day does no harm. */
export async function GET(q: Request): Promise<Response> {
  const secret = process.env.CRON_SECRET;
  if (!strong(secret)) return Response.json({ error: 'Set CRON_SECRET to at least 16 characters first.' }, { status: 503 });
  if (!trusted(q, secret)) return Response.json({ error: 'The secret is missing or wrong.' }, { status: 403 });
  const r = await rounds(await db());
  return Response.json(r, { status: r.failed ? 500 : 200, headers: { 'cache-control': 'no-store' } });
}
export const POST = GET;
