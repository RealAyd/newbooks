import { Ctx, UserError, asSystem, inTx, need } from '../context';
import { audit, canEmail, finishTasks, keepsMail, mailReady, mayRead, maybe, noEmail, one, raiseTask, sendMessage } from '../core';
import { InvoiceIn, answerEnquiry, captureInvoice, recorded } from './payables';
import { Reading, Transcript, check, isBill, transcribe } from './extract';
import { Opened, openFile, remember, shaOf, store } from './documents';
import { attachmentFor } from './papers';
import { answering, fileAnswer } from './quotes';
import { addDays, moment } from '@/lib/dates';
import { money } from '@/lib/money';
import { ownWords, quoting } from '@/lib/words';
import { HOME, cash, inOwn, own } from '@/lib/currency';

const PUBLIC = new Set(['gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'hotmail.co.uk', 'live.co.uk', 'live.com', 'yahoo.com', 'yahoo.co.uk', 'icloud.com', 'me.com', 'aol.com', 'btinternet.com', 'proton.me', 'protonmail.com']);
export const addressOf = (s: string): string => (/<([^<>\s]+@[^<>\s]+)>/.exec(s)?.[1] ?? /[^\s<>"',;]+@[^\s<>"',;]+/.exec(s)?.[0] ?? '').toLowerCase();

/** Known by exact address first, then by company domain. Free mailbox providers never identify anyone. */
async function sender(ctx: Ctx, table: 'suppliers' | 'customers', address: string): Promise<{ id: string; name: string } | null> {
  const exact = await maybe(ctx, `select id, name from ${table} where org_id = $1 and lower(email) = $2`, [ctx.org.id, address]);
  if (exact) return exact;
  const domain = address.split('@')[1];
  if (!domain || PUBLIC.has(domain)) return null;
  const by = await ctx.db.q(`select id, name from ${table} where org_id = $1 and lower(split_part(email,'@',2)) = $2`, [ctx.org.id, domain]);
  return by.length === 1 ? by[0] : null;
}

export interface Incoming { from: string; to?: string; subject: string; body: string; attachments: { name: string; bytes: Uint8Array }[]; /** The mail service's own reference, so a message it delivers twice is only taken in once. */ ref?: string | null; /** Known because they signed in, so nothing has to be worked out from the address. */ supplierId?: string }
export interface Outcome { messageId: string; outcome: string; invoices: string[]; replyId: string | null; files: { name: string; invoiceId: string | null; /** A copy of one that was already here. */ had: boolean; problem: string | null; /** The request it was filed with, when it is a quote. */ quoteFor?: string }[] }

type Ready = { name: string; file: Opened; read: Transcript } | { name: string; problem: string };
/** Opens and reads files before any transaction starts, a few at a time, so a slow document never holds up other work. */
async function readAhead(ctx: Ctx, files: { name: string; bytes: Uint8Array }[]): Promise<Ready[]> {
  const out: Ready[] = [];
  for (let i = 0; i < files.length; i += 4) out.push(...(await Promise.all(files.slice(i, i + 4).map(async (f): Promise<Ready> => {
    try {
      const file = await openFile(f), before = await maybe<{ reading: Transcript }>(ctx, 'select reading from documents where org_id = $1 and sha256 = $2 and reading is not null limit 1', [ctx.org.id, shaOf(file.bytes)]);
      return { name: file.name, file, read: before?.reading ?? (await transcribe(ctx, file)) };
    } catch (e) { if (e instanceof UserError) return { name: f.name, problem: e.message }; throw e; }
  }))));
  return out;
}
/** Stores one file, checks what was read against the records, and enters it if everything agrees. */
async function enterFile(ctx: Ctx, r: Ready, source: 'email' | 'upload', links: { type: string; id: string }[], supplierId: string | null): Promise<{ documentId: string } & Entered> {
  if ('problem' in r) throw new UserError(r.problem);
  const doc = await store(ctx, r.file, links);
  await remember(ctx, doc.id, r.read);
  return { documentId: doc.id, ...(await enterReading(ctx, await check(ctx, r.read.raw, doc.text, r.read.readBy, supplierId), doc.id, source)) };
}

/** Files that someone in finance adds by hand. Each one stands alone, so one that can't be read never loses the others. */
export async function upload(ctx: Ctx, files: { name: string; bytes: Uint8Array }[]): Promise<({ name: string; documentId: string | null } & Entered)[]> {
  need(ctx, 'ap.process');
  if (!files.length) throw new UserError('Choose at least one file.');
  if (files.length > 20) throw new UserError('Add up to 20 files at a time.');
  const out: ({ name: string; documentId: string | null } & Entered)[] = [];
  for (const r of await readAhead(ctx, files)) try { out.push({ name: r.name, ...(await inTx(ctx, (c) => enterFile(c, r, 'upload', [], null))) }); } catch (e) { if (!(e instanceof UserError)) throw e; out.push({ name: r.name, documentId: null, invoiceId: null, had: false, said: e.message }); }
  return out;
}
/** What was read from a stored document, checked again now. A supplier added since then will be recognised. */
export async function reading(ctx: Ctx, documentId: string): Promise<Reading> {
  need(ctx, 'ap.view');
  const d = await one<{ content: Buffer; mime: string; text: string; reading: Transcript | null }>(ctx, 'select content, mime, text_content as text, reading from documents where org_id = $1 and id = $2', [ctx.org.id, documentId], 'That document no longer exists.');
  let t = d.reading;
  if (!t) { t = await transcribe(ctx, { bytes: d.content, mime: d.mime, text: d.text }); await ctx.db.q('update documents set reading = $2 where id = $1', [documentId, JSON.stringify(t)]); }
  const r = await check(ctx, t.raw, d.text, t.readBy, null), had = r.supplierId && r.ref ? await recorded(ctx, r.supplierId, r.kind, r.ref) : null, why = had ? already(r, had) : r.problems.length ? null : await attempt(ctx, r, documentId);
  return why ? { ...r, problems: [why, ...r.problems] } : r;
}
type Had = NonNullable<Awaited<ReturnType<typeof recorded>>>;
const same = (r: Reading, had: Had): boolean => r.gross === null || (r.currency === had.currency && r.gross === inOwn(had, 'gross'));
const already = (r: Reading, had: Had): string => `${r.ref} is already recorded as ${had.number} for ${own(had, 'gross')}${same(r, had) ? '' : `, and this copy says ${cash(r.gross!, r.currency)}`}.`;
const UNDO = Symbol('undo');
/** What would stop a clean reading from being entered, found by entering it and taking it straight back. */
async function attempt(ctx: Ctx, r: Reading, documentId: string): Promise<string | null> {
  try { await inTx(ctx, async (c) => { await captureInvoice(c, entry(r, 'upload', documentId)); throw UNDO; }); } catch (e) { if (e instanceof UserError) return e.message; if (e !== UNDO) throw e; }
  return null;
}
const entry = (r: Reading, source: 'email' | 'upload', documentId: string): InvoiceIn => ({ kind: r.kind, supplierId: r.supplierId!, supplierRef: r.ref!, invoiceDate: r.date!, dueDate: r.due, poNumber: r.poNumber, creditsRef: r.creditsRef, lines: r.lines, currency: r.currency, vatInPounds: r.vatInPounds, vat: r.vat, gross: r.gross, source, documentId, extraction: { readBy: r.readBy } });
/** Enters an invoice that a person has checked against the document, and closes the task that asked for it. */
export async function enterChecked(ctx: Ctx, documentId: string, i: Omit<InvoiceIn, 'documentId' | 'source'>): Promise<{ id: string; number: string; status: string }> {
  return inTx(ctx, async (c) => {
    const r = await captureInvoice(c, { ...i, source: 'upload', documentId });
    await finishTasks(c, 'review_document', documentId);
    return r;
  });
}
/** For a file that turned out not to be an invoice. It stays on record, with the reason. */
export async function setAside(ctx: Ctx, documentId: string, why: string): Promise<void> {
  need(ctx, 'ap.process');
  if (why.trim().length < 3) throw new UserError('Say why this document doesn\'t need entering.');
  await inTx(ctx, async (c) => {
    const d = await one<{ filename: string }>(c, 'select filename from documents where org_id = $1 and id = $2', [c.org.id, documentId], 'That document no longer exists.');
    await finishTasks(c, 'review_document', documentId, 'cancelled');
    await audit(c, 'document', documentId, 'set aside', `${d.filename} set aside without entering it: ${why.trim()}`);
  });
}

/** A database can't hold a null character, and one sent by mistake shouldn't lose the message. */
const whole = (s: string): string => s.replace(/\u0000/g, '').trim();
const namesInvoice = async (ctx: Ctx, supplierId: string, text: string): Promise<boolean> => quoting(await ctx.db.q<{ ref: string }>("select supplier_ref as ref from ap_invoices where org_id = $1 and supplier_id = $2", [ctx.org.id, supplierId]), (i) => i.ref)(text).length > 0;
const ASKS = /\?(\s|$)|\bwhen\s+(will|can|are|is|do|should|might)\b|\b(still|remains?|is|are)\s+(outstanding|unpaid|overdue|waiting)\b|\bnot\s+(yet\s+)?(been\s+)?(paid|received)\b|\bplease\s+(advise|confirm|update|let\s+(me|us)\s+know)\b|\bchas(e|ing)\b/i;
/** Everything that arrives by email comes through here: invoices are read and entered, questions get a prepared reply. */
export async function receive(ctx: Ctx, given: Incoming): Promise<Outcome> {
  const sys = asSystem(ctx), m = { ...given, subject: whole(given.subject), body: whole(given.body) };
  const from = addressOf(m.from);
  if (!from) throw new UserError('The message has no sender address.');
  if (m.attachments.length > 20) throw new UserError('That message has too many attachments.');
  const before = m.ref ? await maybe<{ id: string }>(ctx, 'select id from messages where org_id = $1 and external_id = $2', [ctx.org.id, m.ref]) : null;
  if (before) return { messageId: before.id, outcome: 'This message had already arrived.', invoices: [], replyId: null, files: [] };
  const files = await readAhead(sys, m.attachments);
  return inTx(sys, async (c) => {
    const s = m.supplierId ? await one<{ id: string; name: string }>(c, 'select id, name from suppliers where org_id = $1 and id = $2', [c.org.id, m.supplierId]) : await sender(c, 'suppliers', from), k = s ? null : await sender(c, 'customers', from);
    const [row] = await c.db.q("insert into messages (org_id, direction, kind, from_addr, to_addr, subject, body, status, supplier_id, customer_id, prepared_by, on_date, external_id) values ($1,'in',$2,$3,$4,$5,$6,'received',$7,$8,'sender',$9,$10) returning id",
      [c.org.id, m.attachments.length ? 'documents' : s ? 'enquiry' : k ? 'customer' : 'other', from, m.to ? addressOf(m.to) : null, m.subject.slice(0, 300) || 'No subject', m.body.slice(0, 50_000), s?.id ?? null, k?.id ?? null, c.today, m.ref ?? null]);
    await audit(c, 'message', row.id, 'received', `Message from ${s?.name ?? k?.name ?? from}: ${m.subject}`);
    const said: string[] = [], invoices: string[] = [], done: Outcome['files'] = [];
    // A price we asked for goes to the request, and to whoever is waiting for it. Any invoice that came with it is still entered.
    const opened = files.filter((f) => 'read' in f), about = s && (await answering(c, s.id, m, opened)), prices = about ? opened.filter((f) => !isBill(f.read.raw)) : [];
    if (s && about) { said.push(await fileAnswer(c, about, s, row.id, m.body, prices)); for (const f of prices) done.push({ name: f.name, invoiceId: null, had: false, problem: null, quoteFor: about.number }); }
    for (const a of files.filter((f) => !prices.some((p) => p === f))) {
      try {
        // Each attachment stands alone, so one that can't be read never loses the others.
        await c.db.tx(async (d) => {
          const res = await enterFile({ ...c, db: d }, a, 'email', [{ type: 'message', id: row.id }], s?.id ?? null);
          if (res.invoiceId && !res.had) invoices.push(res.invoiceId);
          said.push(`${a.name}: ${res.said}`); done.push({ name: a.name, invoiceId: res.invoiceId, had: res.had, problem: null });
        });
      } catch (e) {
        if (!(e instanceof UserError)) throw e;
        said.push(`${a.name}: ${e.message}`); done.push({ name: a.name, invoiceId: null, had: false, problem: e.message });
        await raiseTask(c, { kind: 'read_message', title: `Look at ${a.name} from ${s?.name ?? from}`, detail: e.message, entity: 'message', entityId: row.id, role: 'finance_assistant', due: addDays(c.today, 1) });
      }
    }
    let replyId: string | null = null;
    // Suppliers often attach a copy when they chase, or ask about one invoice while sending another.
    if (s && (about ? ASKS.test(m.body) && (await namesInvoice(c, s.id, ownWords(m.body))) : !m.attachments.length || ASKS.test(m.body))) {
      if (m.attachments.length && !about) await c.db.q("update messages set kind = 'enquiry' where id = $1", [row.id]);
      replyId = await answerEnquiry(c, row.id); said.push('A reply has been prepared for you to check.');
    }
    if (!m.attachments.length && !s) {
      await raiseTask(c, { kind: 'read_message', title: `Reply to ${k?.name ?? from}`, detail: m.subject, entity: 'message', entityId: row.id, role: 'finance_assistant', due: addDays(c.today, 2) });
      said.push(k ? 'Passed to accounts receivable.' : 'The sender is not a known supplier or customer, so it needs a person to look at it.');
    }
    return { messageId: row.id, outcome: said.join(' '), invoices, replyId, files: done };
  });
}

interface Entered { invoiceId: string | null; had: boolean; said: string }
/** Enters a reading that passed every check. Anything doubtful goes to a person with the reasons, and the file is always kept. */
export async function enterReading(ctx: Ctx, r: Reading, documentId: string, source: 'email' | 'upload'): Promise<Entered> {
  const problems = [...r.problems], had = r.supplierId && r.ref ? await recorded(ctx, r.supplierId, r.kind, r.ref) : null;
  if (had && same(r, had)) {
    await audit(ctx, 'ap_invoice', had.id, 'copy received', `Another copy of ${r.ref} arrived, and was not entered again`, { documentId });
    await finishTasks(ctx, 'review_document', documentId);
    return { invoiceId: had.id, had: true, said: `already recorded as ${had.number}, so it has not been entered again.` };
  }
  if (had) problems.unshift(already(r, had));
  if (!problems.length && r.supplierId && r.ref && r.date && r.lines.length) {
    try {
      const res = await ctx.db.tx((d) => captureInvoice({ ...ctx, db: d }, entry(r, source, documentId)));
      await finishTasks(ctx, 'review_document', documentId);
      return { invoiceId: res.id, had: false, said: `read and entered as ${res.number}, ${res.status === 'posted' ? 'matched and posted' : res.status === 'on_hold' ? 'on hold' : 'waiting for approval'}.` };
    } catch (e) { if (!(e instanceof UserError)) throw e; problems.push(e.message); }
  }
  await raiseTask(ctx, { kind: 'review_document', title: `Check ${r.called ?? (r.kind === 'credit_note' ? 'a credit note' : 'an invoice')}${r.supplierName ? ` from ${r.supplierName}` : ''}`, detail: problems.join(' '), entity: 'document', entityId: documentId, role: 'finance_assistant', due: addDays(ctx.today, 1) });
  return { invoiceId: null, had: false, said: `needs checking. ${problems.join(' ')}` };
}

/** Papers in another currency that are waiting to be checked, entered now if the only thing missing was a rate or the currency itself. */
export async function tryAgain(ctx: Ctx): Promise<number> {
  const waiting = await ctx.db.q<{ id: string; text: string; reading: Transcript; mailed: boolean }>(`select d.id, d.text_content as text, d.reading, exists (select 1 from document_links l where l.org_id = d.org_id and l.document_id = d.id and l.entity_type = 'message') as mailed
    from documents d join tasks t on t.org_id = d.org_id and t.kind = 'review_document' and t.entity_id = d.id and t.status = 'open' where d.org_id = $1 and d.reading->'raw'->>'currency' <> $2 order by d.on_date, d.id`, [ctx.org.id, HOME]), sys = asSystem(ctx);
  let n = 0;
  for (const d of waiting) if ((await enterReading(sys, await check(sys, d.reading.raw, d.text, d.reading.readBy, null), d.id, d.mailed ? 'email' : 'upload')).invoiceId) n++;
  return n;
}

// Outgoing ---------------------------------------------------------------------------------------

export { canEmail, keepsMail, mailReady };
/** What goes out with a record. It is still true however late it goes, so several can be sent, or marked as sent, together. A reminder or a reply has to be read first. */
export const PAPERS = ['purchase_order', 'sales_invoice', 'credit_note', 'remittance'];
/** Not on its way to anybody at this moment. */
const STILL = "direction = 'out' and (status in ('draft','failed') or (status = 'queued' and (claimed_at is null or claimed_at < now() - interval '10 minutes')))";
export interface Unsent { ids: string[]; /** Why it can't go by email, or null when it can now. */ why: string | null; /** What the mail server said. */ error: string | null }
/** The messages of one kind about these records that won't go until a person does something, or null when they have gone or will. Whoever set them off would otherwise think it was done. */
export async function unsent(ctx: Ctx, kind: string, about: string[]): Promise<Unsent | null> {
  const rows = await ctx.db.q<{ id: string; who: string; to_addr: string | null; error: string | null }>("select m.id, coalesce(s.name, k.name) as who, m.to_addr, m.error from messages m left join suppliers s on s.id = m.supplier_id left join customers k on k.id = m.customer_id where m.org_id = $1 and m.direction = 'out' and m.kind = $2 and m.entity_id = any($3::uuid[]) and m.status in ('draft','failed') order by who, m.id", [ctx.org.id, kind, about]);
  if (!rows.length) return null;
  const none = [...new Set(rows.filter((r) => !r.to_addr).map((r) => r.who))];
  return { ids: rows.map((r) => r.id), error: rows.find((r) => r.error)?.error ?? null, why: !canEmail(ctx.org) || none.length === 1 ? noEmail(ctx, none[0] ?? '', null) : none.length ? `${none.length === 2 ? none.join(' and ') : `${none.length} of them`} have no email address` : null };
}
/** Lets papers go that were waiting for a person. They leave as they were written. */
export async function sendPapers(ctx: Ctx, ids: string[]): Promise<number> {
  need(ctx, 'messages.manage');
  if (!canEmail(ctx.org)) throw new UserError('Email isn\'t connected, so nothing can be sent from here.');
  return inTx(ctx, async (c) => {
    const done = await c.db.q("update messages set status = 'queued', queued_at = nb_now(), error = null where org_id = $1 and id = any($2::uuid[]) and direction = 'out' and kind = any($3) and status in ('draft','failed') and to_addr is not null returning id, subject, to_addr", [c.org.id, ids, PAPERS]);
    for (const m of done) await audit(c, 'message', m.id, 'approved', `"${m.subject}" approved to send to ${m.to_addr}`);
    return done.length;
  });
}
/** For whatever somebody sent another way, such as by post or from their own email. */
export async function sentByHand(ctx: Ctx, ids: string[]): Promise<number> {
  need(ctx, 'messages.manage');
  return inTx(ctx, async (c) => {
    const done = await c.db.q(`update messages m set status = 'sent', sent_at = nb_now(), claimed_at = null, error = null where org_id = $1 and id = any($2::uuid[]) and ${mayRead(c)} and ${STILL} returning id, subject, entity_type, entity_id`, [c.org.id, ids]);
    for (const m of done) await audit(c, m.entity_type ?? 'message', m.entity_id ?? m.id, 'sent', `"${m.subject}" sent outside NewBooks`);
    return done.length;
  });
}
export async function sendDraft(ctx: Ctx, id: string, body: string): Promise<boolean> {
  need(ctx, 'messages.manage');
  if (!body.trim()) throw new UserError('The message is empty.');
  await inTx(ctx, async (c) => {
    const m = await one(c, `select * from messages m where org_id = $1 and id = $2 and direction = 'out' and ${mayRead(c)} for update`, [c.org.id, id]);
    if (!['draft', 'failed'].includes(m.status)) throw new UserError('This message has already been approved to send.');
    const not = noEmail(c, 'This person', m.to_addr);
    if (not) throw new UserError(`${not}, so this can't be sent from here.`);
    await c.db.q("update messages set status = 'queued', queued_at = nb_now(), body = $2, error = null where id = $1", [id, body]);
    await audit(c, 'message', id, 'approved', `"${m.subject}" approved to send to ${m.to_addr}${body !== m.body ? ', after editing' : ''}`);
  });
  return (await deliver(ctx, [id])) > 0;
}
/** A reply that someone writes themselves, to a message NewBooks had no answer for. */
export async function reply(ctx: Ctx, messageId: string, body: string): Promise<boolean> {
  need(ctx, 'messages.manage');
  if (body.trim().length < 2) throw new UserError('Write the reply first.');
  const id = await inTx(ctx, async (c) => {
    const m = await one(c, "select * from messages where org_id = $1 and id = $2 and direction = 'in' for update", [c.org.id, messageId], 'That message was not found.');
    const out = await sendMessage(c, { kind: 'enquiry_reply', to: m.from_addr, status: 'queued', supplierId: m.supplier_id, customerId: m.customer_id, replyTo: messageId, subject: /^re:/i.test(m.subject) ? m.subject : `Re: ${m.subject}`, body: body.trim() });
    await audit(c, 'message', messageId, 'answered', `Reply written to ${m.from_addr}`, { replyId: out });
    await finishTasks(c, 'read_message', messageId);
    return out;
  });
  return (await deliver(ctx, [id])) > 0;
}
/** For a message that needs no reply. */
export async function dealtWith(ctx: Ctx, messageId: string): Promise<void> {
  need(ctx, 'messages.manage');
  await inTx(ctx, async (c) => {
    const m = await one(c, "select subject from messages where org_id = $1 and id = $2 and direction = 'in'", [c.org.id, messageId], 'That message was not found.');
    await finishTasks(c, 'read_message', messageId);
    await audit(c, 'message', messageId, 'dealt with', `"${m.subject}" marked as dealt with`);
  });
}
export async function discardDraft(ctx: Ctx, id: string): Promise<void> {
  need(ctx, 'messages.manage');
  await inTx(ctx, async (c) => {
    const m = await one(c, `select * from messages m where org_id = $1 and id = $2 and direction = 'out' and ${mayRead(c)} for update`, [c.org.id, id]);
    if (m.status === 'sent') throw new UserError('This message has already been sent.');
    await c.db.q("update messages set status = 'discarded' where id = $1", [id]);
    await audit(c, 'message', id, 'discarded', `"${m.subject}" discarded`);
  });
}

/** Where bills and questions for one organisation can be sent, on a server that receives email. The first part is its own and hard to guess. */
export const inboxOf = (org: Ctx['org']): string | null => (process.env.INBOUND_SECRET && process.env.INBOUND_DOMAIN ? `${boxOf(org.id)}@${process.env.INBOUND_DOMAIN}` : null);
export const boxOf = (orgId: string): string => orgId.replaceAll('-', '').slice(0, 12);

interface Outgoing { from: string | { name: string; address: string }; to: string; replyTo?: string; subject: string; text: string; attachments?: { filename: string; content: Buffer }[] }
type Transport = { sendMail(m: Outgoing): Promise<unknown> };
/** A mail server that doesn't answer is given up on, so a person isn't left waiting. */
async function server(): Promise<Transport> {
  const url = new URL(process.env.SMTP_URL!);
  for (const [k, v] of [['connectionTimeout', '15000'], ['greetingTimeout', '15000'], ['socketTimeout', '30000']]) if (!url.searchParams.has(k)) url.searchParams.set(k, v);
  return (await import('nodemailer')).default.createTransport(url.toString()) as unknown as Transport;
}
/** One message from NewBooks itself, such as a link to choose a new password. */
export async function sendDirect(m: { to: string; subject: string; text: string }): Promise<void> { await (await server()).sendMail({ from: process.env.MAIL_FROM!, ...m }); }

/** Faults in reaching the mail server or signing in to it, from the list in nodemailer. */
const AWAY = new Set(['ECONNECTION', 'ETIMEDOUT', 'ESOCKET', 'EDNS', 'ETLS', 'EREQUIRETLS', 'EPROTOCOL', 'EAUTH', 'ENOAUTH', 'EOAUTH2', 'EPROXY', 'ECONFIG']);
/** Sends whatever is queued. What the mail server couldn't take for a week comes back to a person, because it may no longer be true. */
export async function deliver(ctx: Ctx, only?: string[], transport?: Transport): Promise<number> {
  // Messages from the demonstration, or from a trial copy that holds real customers' addresses, are only ever marked as sent, even with a mail server connected.
  const pretend: Transport | null = keepsMail(ctx.org) ? { sendMail: async () => undefined } : null;
  if (!transport && !pretend && !mailReady()) return 0;
  const t = pretend ?? transport ?? (await server()), from = { name: ctx.org.name, address: addressOf(process.env.MAIL_FROM ?? '') || 'accounts@localhost' }, replyTo = ctx.org.email ?? inboxOf(ctx.org) ?? undefined;
  if (!only && !pretend) await ctx.db.q("update messages set status = 'failed' where org_id = $1 and direction = 'out' and status = 'queued' and coalesce(queued_at, created_at) < nb_now() - interval '7 days' and (claimed_at is null or claimed_at < now() - interval '10 minutes')", [ctx.org.id]);
  for (let sent = 0; ;) {
    // Claimed first and sent afterwards, so a slow mail server never holds up anyone else, and two runs at once can't send the same message twice.
    const [m] = await ctx.db.q("update messages set claimed_at = now() where id = (select id from messages where org_id = $1 and direction = 'out' and status = 'queued' and to_addr is not null and (claimed_at is null or claimed_at < now() - interval '10 minutes') and ($2::uuid[] is null or id = any($2::uuid[])) order by created_at, subject, id limit 1 for update skip locked) returning *", [ctx.org.id, only ?? null]);
    if (!m) return sent;
    let error: string | null = null;
    try {
      const f = await attachmentFor(ctx, m);
      await t.sendMail({ from, to: m.to_addr, replyTo, subject: m.subject, text: m.body, ...(f ? { attachments: [{ filename: f.name, content: f.data }] } : {}) });
      sent++;
    } catch (e) {
      const x = e as { code?: string; responseCode?: number; message?: string };
      error = String(x.message ?? '').slice(0, 500) || 'The mail server refused it.';
      // The mail server is at fault, not the message, and nothing else would get through either. Everything waits for the next try.
      if (AWAY.has(x.code ?? '') || x.responseCode === 421) { console.error('The mail server could not be used', x.code, error); await ctx.db.q('update messages set claimed_at = null, error = $2 where id = $1', [m.id, error]); return sent; }
      // "Try again later" is how many servers answer a sender they don't know yet. The claim holds this one back for ten minutes.
      if (x.responseCode && x.responseCode >= 400 && x.responseCode < 500 && moment().getTime() - new Date(m.queued_at ?? m.created_at).getTime() < 3 * 86_400_000) { await ctx.db.q('update messages set error = $2 where id = $1', [m.id, error]); continue; }
    }
    await ctx.db.q("update messages set status = case when $2::text is null then 'sent' else 'failed' end, error = $2::text, sent_at = case when $2::text is null then nb_now() end, claimed_at = null where id = $1 and status = 'queued'", [m.id, error]);
  }
}
