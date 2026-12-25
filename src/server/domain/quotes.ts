import { Ctx, UserError, allowed, asSystem, inTx, need } from '../context';
import { audit, automated, canEmail, finishTasks, maybe, one, raiseTask, sendMessage } from '../core';
import { Opened, keep, openFile, remember } from './documents';
import { Transcript, priceOf, readByRules, transcribe } from './extract';
import { askNext, mayOpen, withdrawn } from './purchasing';
import { reclaims, vatOn } from './tax-codes';
import { Day, addDays, showDate } from '@/lib/dates';
import { lineTotal, money, qtyText, sum } from '@/lib/money';
import { bare, full, gist, ownWords, quoting } from '@/lib/words';

export interface QuoteRule { count: number; above: number }
/** How many quotes this organisation wants, and above what amount. Off until somebody sets it. */
export const quoteRule = (org: Ctx['org']): QuoteRule | null => { const r = org.settings?.quotes; return r?.count > 1 ? { count: r.count, above: r.above ?? 0 } : null; };
export const quotesNeeded = (org: Ctx['org'], total: number): number => { const r = quoteRule(org); return r && total > r.above ? r.count : 0; };

export interface Quote {
  id: string | null; company: string; supplierId: string | null; /** The supplier that was asked for, at the price on the request. */ chosen: boolean;
  /** What is compared: the price before VAT, or with it where the organisation can't reclaim it. Null until they give one. */ price: number | null;
  /** Against the price on the request. Less than nothing is cheaper. */ more: number | null; /** What the chosen supplier's own quote says, if the request doesn't match it. */ says: number | null;
  /** Asked and not heard from, never reached by the email, answered without a clear price, or said no. */ state: 'priced' | 'waiting' | 'unsent' | 'unread' | 'declined';
  note: string | null; documentId: string | null; filename: string | null; askedOn: Day | null; receivedOn: Day | null;
}
export interface Quotes { id: string; rows: Quote[]; withVat: boolean; needed: number; /** Prices to compare, counting the one on the request. */ has: number; short: number; /** Why it went ahead with fewer. */ reason: string | null; by: string | null; /** The lowest price, when it isn't the one asked for. */ cheaper: Quote | null; saving: number }

/** A company that has become a supplier since it gave its price. */
const same = (s: string) => `regexp_replace(lower(${s}), '\\m(ltd|limited|plc|llp)\\M|[^a-z0-9]', '', 'g')`;
const LINKED = `left join lateral (select s.id from suppliers s where q.supplier_id is null and s.org_id = q.org_id and s.active and ${same('s.name')} = ${same('q.company')} limit 1) k on true`;
/** Whether the last email that asked them is one that didn't go. */
const UNSENT = "coalesce((select m.status in ('draft','failed') from messages m where m.org_id = q.org_id and m.kind = 'quote_request' and m.entity_id = q.requisition_id and m.supplier_id = q.supplier_id order by m.created_at desc limit 1), false)";
/** The prices for each of these requests, set against the one that was asked for. */
export async function quotesOf(ctx: Ctx, ids: string[]): Promise<Map<string, Quotes>> {
  const rs = await ctx.db.q('select r.id, r.date, r.supplier_id, r.quotes_needed, r.quotes_reason, s.name as supplier, u.name as by from requisitions r join suppliers s on s.id = r.supplier_id left join users u on u.id = r.quotes_reason_by where r.org_id = $1 and r.id = any($2::uuid[])', [ctx.org.id, ids]);
  const lines = await ctx.db.q('select requisition_id as r, qty, unit_price, tax_code from requisition_lines where org_id = $1 and requisition_id = any($2::uuid[])', [ctx.org.id, ids]);
  const quotes = await ctx.db.q(`select q.*, coalesce(q.supplier_id, k.id) as supplier_id, d.filename, ${UNSENT} as unsent from quotes q ${LINKED} left join documents d on d.id = q.document_id where q.org_id = $1 and q.requisition_id = any($2::uuid[]) order by q.created_at, q.company`, [ctx.org.id, ids]);
  return new Map(rs.map((r) => {
    const withVat = !reclaims(ctx.org, r.date), mine = lines.filter((l) => l.r === r.id).map((l) => ({ net: lineTotal(l.qty, l.unit_price), code: l.tax_code })), asked = sum(mine, (l) => l.net + (withVat ? vatOn(l.net, l.code) : 0));
    const row = (q: any): Quote => { const price = q.net === null ? null : q.net + (withVat ? q.vat ?? 0 : 0); return { id: q.id, company: q.company, supplierId: q.supplier_id, chosen: false, price, more: price === null ? null : price - asked, says: null, state: price !== null ? 'priced' : q.declined ? 'declined' : q.received_on ? 'unread' : q.unsent ? 'unsent' : 'waiting', note: q.note, documentId: q.document_id, filename: q.filename, askedOn: q.asked_on, receivedOn: q.received_on }; };
    const all = quotes.filter((q) => q.requisition_id === r.id).map(row), own = all.find((q) => q.supplierId === r.supplier_id), others = all.filter((q) => q !== own).sort((a, b) => (a.price ?? Infinity) - (b.price ?? Infinity));
    const chosen: Quote = { ...(own ?? row({ id: null, company: r.supplier, supplier_id: r.supplier_id, net: null, note: null, document_id: null, filename: null, asked_on: null, received_on: null })), chosen: true, price: asked, more: null, says: own?.price != null && own.price !== asked ? own.price : null, state: own?.state ?? 'priced' };
    const has = 1 + others.filter((q) => q.price !== null).length, short = Math.max(0, r.quotes_needed - has), first = others[0], cheaper = first?.price != null && first.price < asked ? first : null;
    return [r.id, { id: r.id, rows: [chosen, ...others], withVat, needed: r.quotes_needed, has, short, reason: short ? r.quotes_reason : null, by: r.by, cheaper, saving: cheaper ? asked - cheaper.price! : 0 }] as const;
  }));
}
export const quotesFor = async (ctx: Ctx, id: string): Promise<Quotes> => (await quotesOf(ctx, [id])).get(id)!;
/** The same test in SQL, for a list of requests "r": it is waiting for quotes, not for a decision. */
export const SHORT = "(r.status = 'submitted' and r.quotes_reason is null and r.quotes_needed > 1 + (select count(*) from quotes q where q.requisition_id = r.id and q.net is not null and q.supplier_id is distinct from r.supplier_id))";

/** Whoever asked, whoever approves and finance can gather prices until it has been decided. */
export const mayQuote = (ctx: Ctx, r: { requester_id: string; status: string }): boolean => r.status === 'submitted' && (r.requester_id === ctx.userId || allowed(ctx, 'documents.add') || allowed(ctx, 'req.approve'));
async function open(ctx: Ctx, id: string): Promise<any> {
  if (!(await mayOpen(ctx, 'requisition', id))) throw new UserError('That request was not found.');
  const r = await one(ctx, 'select * from requisitions where org_id = $1 and id = $2 for update', [ctx.org.id, id], 'That request was not found.');
  if (r.status !== 'submitted') throw new UserError(`${r.number} has already been ${{ rejected: 'declined', cancelled: 'withdrawn' }[r.status as string] ?? r.status}, so its quotes can't change.`);
  if (!mayQuote(ctx, r)) need(ctx, 'documents.add');
  return r;
}

/** Sends a request for approval as soon as it has enough quotes, or a reason for having fewer. Until then it stays with whoever asked. */
export async function sendOn(ctx: Ctx, id: string): Promise<Quotes> {
  const q = await quotesFor(ctx, id), r = await one(ctx, 'select number, title, requester_id from requisitions where org_id = $1 and id = $2', [ctx.org.id, id]), sys = asSystem(ctx);
  if (q.short && !q.reason) {
    await finishTasks(sys, 'approve_requisition', id, 'cancelled');
    await raiseTask(sys, { kind: 'get_quotes', title: `Get ${q.short === 1 ? 'one more quote' : `${q.short} more quotes`} for ${r.number}: ${r.title}`, detail: `It needs ${q.needed} and has ${q.has}. Ask other suppliers for a price, or say why there can't be more. It goes for approval after that.`, entity: 'requisition', entityId: id, assignee: r.requester_id, due: addDays(ctx.today, 3) });
  } else { await finishTasks(sys, 'get_quotes', id); await askNext(sys, id); }
  return q;
}
/** Somebody has to read what came without one clear price. */
async function unread(ctx: Ctx, r: { id: string; number: string; requester_id: string }): Promise<void> {
  const left = await ctx.db.q<{ company: string }>('select company from quotes where org_id = $1 and requisition_id = $2 and net is null and received_on is not null and not declined order by company', [ctx.org.id, r.id]);
  if (!left.length) { await finishTasks(ctx, 'enter_quote', r.id); return; }
  await raiseTask(asSystem(ctx), { kind: 'enter_quote', title: left.length === 1 ? `Read what ${left[0].company} sent about ${r.number}` : `Read ${left.length} answers about ${r.number}`, detail: 'NewBooks couldn\'t find one clear price. Enter it, ask them again, or say that they won\'t be giving one.', entity: 'requisition', entityId: r.id, assignee: r.requester_id, due: addDays(ctx.today, 1) });
}

interface Row { company: string; supplierId: string | null; net: number | null; vat: number | null; note: string | null; documentId: string | null }
/** One row for each company. Whatever they send later replaces what they sent before, and nothing is lost by a message that adds no price. */
async function put(ctx: Ctx, requisitionId: string, q: Row): Promise<void> {
  await ctx.db.q(`insert into quotes (org_id, requisition_id, company, supplier_id, net, vat, note, document_id, received_on, created_by) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
    on conflict (requisition_id, lower(company)) do update set supplier_id = coalesce(excluded.supplier_id, quotes.supplier_id), net = coalesce(excluded.net, quotes.net), vat = case when excluded.net is null then quotes.vat else excluded.vat end,
      note = coalesce(excluded.note, quotes.note), document_id = coalesce(excluded.document_id, quotes.document_id), received_on = excluded.received_on, declined = false`,
    [ctx.org.id, requisitionId, q.company, q.supplierId, q.net, q.vat, q.note, q.documentId, ctx.today, ctx.userId]);
}
const core = (name: string): string => bare(name.replace(/\b(ltd|limited|plc|llp)\b/gi, ''));
const vatWords = (withVat: boolean): string => (withVat ? 'with VAT' : 'before VAT');
const brief = (s: string, n: number): string | null => { const t = s.replace(/\s+/g, ' ').trim(); return !t ? null : t.length > n ? `${t.slice(0, n).replace(/\s+\S*$/, '')}…` : t; };

export interface NewQuote { company: string; /** The price before VAT. Leave it and the company out, and they are read from the file. */ net: number | null; taxCode?: string; note?: string; file?: { name: string; bytes: Uint8Array } }
export async function addQuote(ctx: Ctx, id: string, q: NewQuote): Promise<{ company: string; price: number; withVat: boolean; quotes: Quotes; /** This was the one it was waiting for. */ ready: boolean }> {
  // Reading can take several seconds, so it is done before the transaction.
  const file = q.file ? await openFile(q.file) : null, read = file && (q.net === null || !q.company.trim()) ? await transcribe(ctx, file) : null;
  return inTx(ctx, async (c) => {
    const r = await open(c, id), withVat = !reclaims(c.org, r.date), said = (q.company.trim() || read?.raw.supplierName?.trim() || '').slice(0, 160);
    if (!said) throw new UserError(file ? 'NewBooks couldn\'t read who this quote is from. Type in their name.' : 'Say who the quote is from.');
    if (q.net !== null && !(q.net > 0)) throw new UserError('The price has to be more than zero.');
    const price = q.net !== null ? { net: q.net, vat: withVat ? vatOn(q.net, q.taxCode ?? 'S') : null } : read ? priceOf(read.raw, file!.text, withVat) : null;
    if (!price) throw new UserError(file ? 'NewBooks couldn\'t read one clear price in this file. Type it in.' : 'Enter the price.');
    const s = (await c.db.q<{ id: string; name: string }>('select id, name from suppliers where org_id = $1 and active', [c.org.id])).find((x) => core(x.name) === core(said)), company = s?.name ?? said;
    const doc = file ? await keep(c, file, [{ type: 'requisition', id }]) : null, before = await quotesFor(c, id);
    if (doc && read) await remember(c, doc.id, read);
    await put(c, id, { company, supplierId: s?.id ?? null, ...price, note: brief(q.note ?? '', 600), documentId: doc?.id ?? null });
    const shown = price.net + (withVat ? price.vat ?? 0 : 0);
    await audit(c, 'requisition', id, 'quote added', `Quote from ${company}: ${money(shown)} ${vatWords(withVat)}${read ? ', read from the file' : ''}`);
    if (read) await automated(asSystem(c), 'quote_read', 'requisition', id);
    await unread(c, r);
    const quotes = await sendOn(c, id);
    return { company, price: shown, withVat, quotes, ready: !!before.short && !before.reason && !quotes.short };
  });
}
/** They answered, and won't be giving a price. It stays on the list, because it shows that they were asked. */
export async function noQuote(ctx: Ctx, quoteId: string): Promise<string> {
  return inTx(ctx, async (c) => {
    const q = await one(c, 'select * from quotes where org_id = $1 and id = $2', [c.org.id, quoteId], 'That quote was not found.'), r = await open(c, q.requisition_id);
    if (q.net !== null) throw new UserError(`${q.company} has given a price. Remove it if it no longer stands.`);
    await c.db.q('update quotes set declined = true, received_on = coalesce(received_on, $2) where id = $1', [quoteId, c.today]);
    await audit(c, 'requisition', r.id, 'no quote', `${q.company} won't be giving a price`);
    await unread(c, r);
    return q.company;
  });
}
export async function removeQuote(ctx: Ctx, quoteId: string): Promise<string> {
  return inTx(ctx, async (c) => {
    const q = await one(c, 'select * from quotes where org_id = $1 and id = $2', [c.org.id, quoteId], 'That quote was not found.'), r = await open(c, q.requisition_id);
    if (await maybe(c, "select 1 from approvals where org_id = $1 and entity_type = 'requisition' and entity_id = $2 and status = 'approved'", [c.org.id, r.id])) throw new UserError('Somebody has already approved this with that quote in front of them, so it has to stay.');
    await c.db.q('delete from quotes where id = $1', [quoteId]);
    if (q.supplier_id) await c.db.q("update messages set status = 'discarded' where org_id = $1 and kind = 'quote_request' and entity_id = $2 and supplier_id = $3 and status in ('draft','queued','failed')", [c.org.id, r.id, q.supplier_id]);
    await audit(c, 'requisition', r.id, 'quote removed', `Quote from ${q.company}${q.net === null ? '' : ` for ${money(q.net)} before VAT`} removed`);
    await unread(c, r); await sendOn(c, r.id);
    return q.company;
  });
}
/** Lets it go for approval with fewer quotes than the organisation wants. The approver and the auditor both see the reason. */
export async function goWithout(ctx: Ctx, id: string, reason: string): Promise<void> {
  if (reason.trim().length < 5) throw new UserError('Say why there can\'t be more quotes.');
  await inTx(ctx, async (c) => {
    const r = await open(c, id), q = await quotesFor(c, id);
    if (!q.short || q.reason) throw new UserError(`${r.number} has already gone for approval.`);
    await c.db.q('update requisitions set quotes_reason = $2, quotes_reason_by = $3 where id = $1', [id, reason.trim(), c.userId]);
    await audit(c, 'requisition', id, 'fewer quotes', `${r.number} sent for approval with ${q.has} of ${q.needed} quotes: ${full(reason)}`);
    await sendOn(c, id);
  });
}

/** Writes to suppliers for a price. They see what is wanted and by when, and nothing about the price, the budget or who else was asked. */
export async function askForQuotes(ctx: Ctx, id: string, supplierIds: string[], by: Day | null, extra = ''): Promise<string[]> {
  const ids = [...new Set(supplierIds)];
  if (!ids.length) throw new UserError('Choose who to ask.');
  if (ids.length > 10) throw new UserError('Ask up to ten at a time.');
  if (!canEmail(ctx.org)) throw new UserError('Email isn\'t connected, so ask them yourself and add what they send back.');
  if (by && by < ctx.today) throw new UserError('Give them until a day that hasn\'t passed.');
  return inTx(ctx, async (c) => {
    const r = await open(c, id), lines = await c.db.q('select description, qty from requisition_lines where org_id = $1 and requisition_id = $2 order by line_no', [c.org.id, id]), names: string[] = [];
    for (const sid of ids) {
      const s = await one(c, 'select id, name, email, active from suppliers where org_id = $1 and id = $2', [c.org.id, sid], 'Choose a supplier.');
      if (!s.active) throw new UserError(`${s.name} is no longer an active supplier.`);
      if (!s.email) throw new UserError(`${s.name} has no email address.`);
      await c.db.q('insert into quotes (org_id, requisition_id, company, supplier_id, asked_on, created_by) values ($1,$2,$3,$4,$5,$6) on conflict (requisition_id, lower(company)) do update set asked_on = excluded.asked_on, supplier_id = excluded.supplier_id, declined = false, received_on = case when quotes.net is null then null else quotes.received_on end', [c.org.id, id, s.name, s.id, c.today, c.userId]);
      await c.db.q("update messages set status = 'discarded' where org_id = $1 and kind = 'quote_request' and entity_id = $2 and supplier_id = $3 and status in ('draft','queued','failed')", [c.org.id, id, s.id]);
      await sendMessage(c, { kind: 'quote_request', to: s.email, status: 'queued', entity: 'requisition', entityId: id, supplierId: s.id, subject: `Request for a quote, ${r.number}`,
        body: ['Hello,', 'Please could you give us a price for this?', lines.map((l) => `${qtyText(l.qty)} x ${l.description}`).join('\n'), extra.trim(), `${r.needed_by ? `We need it by ${showDate(r.needed_by)}. ` : ''}Please reply${by ? ` by ${showDate(by)}` : ''} and keep ${r.number} in the subject. Show the price before VAT, and anything it leaves out.`, ['Thank you,', c.userName, c.org.name, c.org.address].filter(Boolean).join('\n')].filter(Boolean).join('\n\n') });
      await audit(c, 'requisition', id, 'quote asked', `${s.name} asked for a quote${by ? ` by ${showDate(by)}` : ''}`);
      await automated(asSystem(c), 'quote_request', 'requisition', id); names.push(s.name);
    }
    return names;
  });
}

interface Request { id: string; number: string; status: string; requester_id: string; requester: string; date: Day; /** They were asked, and haven't given a price yet. */ waiting: boolean; replaces: string | null }
const isQuote = (t: Transcript): boolean => t.raw.kind === 'quote';
/** The request that a supplier's message answers, or null when it is about something else. A supplier who owes us a price may still be writing about an unpaid invoice. */
export async function answering(ctx: Ctx, supplierId: string, m: { subject: string; body: string }, files: { file: Opened; read: Transcript }[]): Promise<Request | null> {
  const text = [m.subject, m.body, ...files.filter((f) => isQuote(f.read)).map((f) => f.file.text)].join('\n');
  const all = await ctx.db.q<Request>("select r.id, r.number, r.status, r.requester_id, u.name as requester, r.date, r.replaces, coalesce(q.net is null and not q.declined, false) as waiting from requisitions r join users u on u.id = r.requester_id left join quotes q on q.requisition_id = r.id and q.supplier_id = $2 where r.org_id = $1 and (q.id is not null or r.status = 'submitted') order by r.number desc limit 500", [ctx.org.id, supplierId]);
  const named = quoting(all, (r) => r.number)(text), owed = all.filter((r) => r.waiting && r.status === 'submitted'); let r = named.length === 1 ? named[0] : !named.length && owed.length === 1 ? owed[0] : null;
  if (!r) return null;
  const words = ownWords(m.body), price = () => priceOf(readByRules(words), words, !reclaims(ctx.org, r!.date)) !== null;
  const is = files.some((f) => isQuote(f.read)) || (named.length ? r.waiting || (r.status === 'submitted' && price()) : !files.length && !/\b(?:invoices?|statement|overdue|remittance)\b/i.test(words) && price());
  if (!is) return null;
  // It may have been changed and asked for again while they were working out a price.
  for (let later; r.status !== 'submitted' && (later = all.find((a) => a.replaces === r!.id));) r = later;
  return r;
}
/** Files a supplier's answer with the request it is about, and takes the price out of it if there is only one it could be. */
export async function fileAnswer(ctx: Ctx, r: Request, s: { id: string; name: string }, messageId: string, body: string, files: { file: Opened; read: Transcript }[]): Promise<string> {
  const docs: { id: string; quote: boolean }[] = [], keepsVat = !reclaims(ctx.org, r.date), words = ownWords(body), offers = (t: Transcript) => ['quote', 'pro_forma'].includes(t.raw.kind);
  for (const f of files) { const d = await keep(ctx, f.file, [{ type: 'message', id: messageId }, { type: 'requisition', id: r.id }]); await remember(ctx, d.id, f.read); docs.push({ id: d.id, quote: offers(f.read) }); }
  await ctx.db.q("update messages set kind = 'quote', entity_type = 'requisition', entity_id = $2 where id = $1", [messageId, r.id]);
  const paperId = (docs.find((d) => d.quote) ?? docs[0])?.id ?? null, note = brief(gist(words, s.name), 600);
  if (r.status !== 'submitted') {
    // The comparison stays as it was when somebody decided, so a late price is kept and never added to it.
    await ctx.db.q('update quotes set received_on = $3, note = coalesce($4, note), document_id = coalesce($5, document_id) where requisition_id = $1 and supplier_id = $2 and net is null', [r.id, s.id, ctx.today, note, paperId]);
    await audit(ctx, 'requisition', r.id, 'late quote', `${s.name} answered after ${r.number} was decided. What they sent is kept with it`);
    return `Kept with ${r.number}, which had already been decided.`;
  }
  // Two quotes in one message are a choice, and that is for a person.
  const read = files.filter((f) => offers(f.read)).map((f) => priceOf(f.read.raw, f.file.text, keepsVat)), price = read.length > 1 ? null : read[0] ?? priceOf(readByRules(words), words, keepsVat);
  await put(ctx, r.id, { company: s.name, supplierId: s.id, net: price?.net ?? null, vat: price?.vat ?? null, note, documentId: paperId });
  const shown = price && `${money(price.net + (keepsVat ? price.vat ?? 0 : 0))} ${vatWords(keepsVat)}`;
  await audit(ctx, 'requisition', r.id, 'quote arrived', shown ? `Quote from ${s.name} arrived: ${shown}` : `${s.name} answered without one clear price`);
  if (price) await automated(ctx, 'quote_read', 'requisition', r.id);
  await unread(ctx, r); await sendOn(ctx, r.id);
  return shown ? `Filed as their quote for ${r.number}, ${shown}.` : `Filed with ${r.number}. It has no one clear price, so ${r.requester} has been asked to read it.`;
}

/** Keeps the prices already gathered when a request is changed and made again. What was asked for before becomes one of the prices to compare. */
export async function carry(ctx: Ctx, from: string, to: { id: string; number: string; supplierId: string }): Promise<void> {
  if (!(await mayOpen(ctx, 'requisition', from))) return;
  const old = await one(ctx, 'select r.*, s.name as supplier from requisitions r join suppliers s on s.id = r.supplier_id where r.org_id = $1 and r.id = $2 for update of r', [ctx.org.id, from]);
  if (old.requester_id !== ctx.userId || !['submitted', 'rejected', 'cancelled'].includes(old.status)) return;
  await ctx.db.q(`insert into quotes (org_id, requisition_id, company, supplier_id, net, vat, note, document_id, asked_on, received_on, declined, created_by) select q.org_id, $3, q.company, coalesce(q.supplier_id, k.id), q.net, q.vat, q.note, q.document_id, q.asked_on, q.received_on, q.declined, q.created_by from quotes q ${LINKED} where q.org_id = $1 and q.requisition_id = $2`, [ctx.org.id, from, to.id]);
  if (old.supplier_id !== to.supplierId) {
    const lines = await ctx.db.q('select qty, unit_price, tax_code from requisition_lines where org_id = $1 and requisition_id = $2', [ctx.org.id, from]), net = sum(lines, (l) => lineTotal(l.qty, l.unit_price)), vat = sum(lines, (l) => vatOn(lineTotal(l.qty, l.unit_price), l.tax_code));
    if (net > 0) await ctx.db.q('insert into quotes (org_id, requisition_id, company, supplier_id, net, vat, note, received_on, created_by) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) on conflict (requisition_id, lower(company)) do update set net = excluded.net, vat = excluded.vat, declined = false', [ctx.org.id, to.id, old.supplier, old.supplier_id, net, vat, `The price asked for in ${old.number}`, old.date, old.requester_id]);
  }
  await ctx.db.q("insert into document_links (org_id, document_id, entity_type, entity_id) select org_id, document_id, 'requisition', $3 from document_links where org_id = $1 and entity_type = 'requisition' and entity_id = $2 on conflict do nothing", [ctx.org.id, from, to.id]);
  await ctx.db.q('update requisitions set replaces = $2 where id = $1', [to.id, from]);
  if (old.status === 'submitted') await withdrawn(ctx, old, `${old.number} replaced by ${to.number}`);
}

export interface Suggested { id: string; name: string; before: boolean }
/** Who else could be asked. Anyone who has billed for the same kind of thing in the last two years comes first. */
export async function whoCouldQuote(ctx: Ctx, requisitionId: string): Promise<Suggested[]> {
  return ctx.db.q<Suggested>(`with used as (select distinct i.supplier_id from ap_invoice_lines l join ap_invoices i on i.id = l.invoice_id where l.org_id = $1 and l.account_id in (select account_id from requisition_lines where org_id = $1 and requisition_id = $2) and i.status in ('posted','paid') and i.invoice_date > $3)
    select s.id, s.name, s.id in (select supplier_id from used) as before from suppliers s where s.org_id = $1 and s.active and s.email <> '' and s.id <> (select supplier_id from requisitions where org_id = $1 and id = $2) and not exists (select 1 from quotes q where q.requisition_id = $2 and q.supplier_id = s.id and (q.net is not null or (q.asked_on is not null and q.received_on is null and not ${UNSENT}))) order by 3 desc, s.name`, [ctx.org.id, requisitionId, addDays(ctx.today, -730)]);
}
