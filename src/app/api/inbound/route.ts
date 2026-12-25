import { UserError } from '@/server/context';
import { db } from '@/server/db/client';
import { deliver, receive } from '@/server/domain/mail';
import { bodyUpTo, orgFor, readMail, strong, trusted } from '@/server/inbound';
import { systemCtx } from '@/server/org';
import { today } from '@/lib/dates';

const say = (status: number, said: string) => Response.json(status === 200 ? { said } : { error: said }, { status, headers: { 'cache-control': 'no-store' } });
/** Email arrives here from a mail service. Invoices in it are read and entered, and a supplier's question gets a prepared reply. */
export async function POST(q: Request): Promise<Response> {
  const secret = process.env.INBOUND_SECRET;
  if (!strong(secret)) return say(503, 'Receiving email isn\'t switched on. Set INBOUND_SECRET to at least 16 characters.');
  if (!trusted(q, secret)) return say(403, 'The secret is missing or wrong.');
  // Attachments travel as base64, which makes them a third longer.
  const raw = await bodyUpTo(q, 60 * 1024 * 1024);
  if (raw === null) return say(413, 'This message is larger than 60 MB.');
  let json: unknown;
  try { json = JSON.parse(raw); } catch { return say(400, 'This isn\'t JSON.'); }
  const m = readMail(json);
  if (!m) return say(400, 'This needs at least a "from" address. See the README for the two shapes that are understood.');
  if (m.automatic) return say(200, 'An automatic reply, so nothing was recorded.');
  const d = await db(), org = await orgFor(d, m);
  if (!org) return say(404, 'No organisation here uses that address. Settings shows the address for each one.');
  const c = systemCtx(d, org, today());
  try {
    const r = await receive(c, { from: m.from, to: m.to[0], subject: m.subject, body: m.body, attachments: m.attachments, ref: m.ref });
    await deliver(c).catch((e) => console.error('Messages could not be sent', e));
    return say(200, r.outcome);
  } catch (e) {
    if (e instanceof UserError) return say(422, e.message);
    console.error('An incoming message could not be handled', e);
    return say(500, 'Something went wrong here. Send it again later.');
  }
}
