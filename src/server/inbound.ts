import { createHash, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import type { Org } from './context';
import type { Db } from './db/client';

const digest = (s: string) => createHash('sha256').update(s).digest();
/** Whether a request from another service carries the secret set for it, as a bearer token or as the password in the address it calls. */
export function trusted(q: Request, secret: string): boolean {
  const h = q.headers.get('authorization') ?? '', basic = /^Basic\s+(\S+)$/i.exec(h)?.[1];
  // Compared by digest, so the time it takes says nothing about how close a guess was.
  return timingSafeEqual(digest(basic ? Buffer.from(basic, 'base64').toString('utf8').replace(/^[^:]*:/, '') : /^Bearer\s+(\S+)$/i.exec(h)?.[1] ?? ''), digest(secret));
}
/** A short secret could be guessed, and an empty one would let anybody in. */
export const strong = (secret: string | undefined): secret is string => !!secret && secret.length >= 16;

export interface Mail { org: string | null; to: string[]; from: string; subject: string; body: string; ref: string | null; automatic: boolean; attachments: { name: string; bytes: Uint8Array }[] }
const text = z.string().nullish().transform((s) => s ?? '');
const Plain = z.object({ org: z.string().nullish(), to: z.union([z.string(), z.array(z.string())]).nullish(), from: z.string(), subject: text, text: text, html: text, id: z.string().max(300).nullish(), attachments: z.array(z.object({ name: z.string(), content: z.string() })).nullish() });
/** What Postmark sends when an email arrives: https://postmarkapp.com/developer/webhooks/inbound-webhook */
const Postmark = z.object({
  From: z.string(), To: text, Cc: text, OriginalRecipient: text, Subject: text, TextBody: text, HtmlBody: text, MessageID: z.string().max(300).nullish(),
  Headers: z.array(z.object({ Name: z.string(), Value: text })).nullish(), Attachments: z.array(z.object({ Name: z.string(), Content: z.string(), ContentType: text, ContentID: text })).nullish(),
});
const bytes = (s: string): Uint8Array => new Uint8Array(Buffer.from(s, 'base64'));
/** Enough of a message written only in HTML to read what it asks. */
export const words = (html: string): string => html.replace(/<(style|script|head)\b[\s\S]*?<\/\1>/gi, '').replace(/<br\s*\/?>|<\/(p|div|tr|li|h\d)>/gi, '\n').replace(/<[^>]*>/g, '')
  .replace(/&nbsp;/gi, ' ').replace(/&#(\d{1,6});/g, (_, n: string) => String.fromCodePoint(Math.min(0x10ffff, +n))).replace(/&(lt|gt|quot|apos|pound);/gi, (_, k: string) => ({ lt: '<', gt: '>', quot: '"', apos: '\'', pound: '£' })[k.toLowerCase()]!).replace(/&amp;/gi, '&').replace(/[ \t]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();

export function readMail(o: unknown): Mail | null {
  const p = Postmark.safeParse(o);
  if (p.success) {
    const m = p.data, head = (n: string) => m.Headers?.find((h) => h.Name.toLowerCase() === n)?.Value.trim().toLowerCase() ?? '';
    // A logo inside a signature is attached to every message, and is never an invoice.
    const files = (m.Attachments ?? []).filter((a) => !(a.ContentID && a.ContentType.startsWith('image/') && m.HtmlBody.includes(`cid:${a.ContentID.replace(/^<|>$/g, '')}`)));
    return { org: null, to: [m.OriginalRecipient, m.To, m.Cc].filter(Boolean), from: m.From, subject: m.Subject, body: m.TextBody.trim() || words(m.HtmlBody), ref: m.MessageID ?? null, automatic: (head('auto-submitted') || 'no') !== 'no' || !!head('x-autoreply') || head('precedence') === 'auto_reply', attachments: files.map((a) => ({ name: a.Name, bytes: bytes(a.Content) })) };
  }
  const s = Plain.safeParse(o);
  if (!s.success) return null;
  const m = s.data;
  return { org: m.org ?? null, to: [m.to ?? []].flat(), from: m.from, subject: m.subject, body: m.text.trim() || words(m.html), ref: m.id ?? null, automatic: false, attachments: (m.attachments ?? []).map((a) => ({ name: a.name, bytes: bytes(a.content) })) };
}

/** Each organisation has its own address, shown in Settings. A server with one real organisation takes everything for that one. */
export async function orgFor(d: Db, m: Pick<Mail, 'org' | 'to'>): Promise<Org | null> {
  if (m.org) return (await d.q<Org>('select * from organisations where id::text = $1', [m.org.toLowerCase()]))[0] ?? null;
  const keys = m.to.flatMap((a) => [...a.toLowerCase().matchAll(/(?:^|[+<\s,"])([0-9a-f]{12})@/g)].map((x) => x[1]!));
  if (keys.length) return (await d.q<Org>("select * from organisations where left(replace(id::text, '-', ''), 12) = any($1::text[]) limit 1", [keys]))[0] ?? null;
  const real = await d.q<Org>("select * from organisations where not coalesce((settings->>'demo')::boolean, false) and not coalesce((settings->>'trial')::boolean, false) limit 2");
  return real.length === 1 ? real[0]! : null;
}
/** Reads a request without ever holding more than it is allowed to send. Null when it is too long. */
export async function bodyUpTo(q: Request, max: number): Promise<string | null> {
  if (Number(q.headers.get('content-length')) > max) return null;
  const parts: Uint8Array[] = []; let size = 0;
  if (q.body) for await (const p of q.body as unknown as AsyncIterable<Uint8Array>) { size += p.length; if (size > max) return null; parts.push(p); }
  return Buffer.concat(parts).toString('utf8');
}
