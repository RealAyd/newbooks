import { Ctx, Forbidden, UserError, need } from '../context';
import { maybe, one } from '../core';
import { systemCtx } from '../org';
import { addressOf, inboxOf, receive } from './mail';
import { explain, hearing } from './payables';
import type { Day } from '@/lib/dates';
import { cash, totals } from '@/lib/currency';
import { showDate } from '@/lib/dates';
import { sum } from '@/lib/money';

/** Everything here is limited to the supplier the person signed in for. The words are the ones written for suppliers, never the ones colleagues see. */
const own = (ctx: Ctx): string => { need(ctx, 'portal.view'); if (!ctx.supplierId) throw new Forbidden('This login isn\'t linked to a supplier.'); return ctx.supplierId; };

/** Amounts here are in the currency of the paper itself, because that is what the supplier asked for and will be paid. */
export interface Theirs { id: string; ref: string; date: Day; due: Day; gross: number; currency: string; stage: string; words: string; payment: { id: string; number: string; date: Day } | null }
export interface Portal {
  supplier: { name: string; account: string | null; checked: boolean }; open: Theirs[]; more: number; closed: Theirs[]; /** In pounds. */ owed: number; /** In whatever it was billed in. */ due: string;
  credits: { id: string; ref: string; date: Day; gross: number; currency: string; words: string }[]; checking: { id: string; name: string; date: Day }[]; talk: { id: string; date: Day; asked: string; about: string; answer: string | null }[]; writeTo: string | null;
}
const OPEN = "status not in ('paid','rejected')";
export async function portal(ctx: Ctx, limit = 40): Promise<Portal> {
  const id = own(ctx), sys = systemCtx(ctx.db, ctx.org, ctx.today), p = [ctx.org.id, id];
  const s = await one(ctx, 'select name, coalesce(bank_iban, bank_account) as bank_account, bank_verified from suppliers where org_id = $1 and id = $2', p);
  type Row = Pick<Theirs, 'id' | 'ref' | 'date' | 'due' | 'gross' | 'currency'>;
  const list = async (where: string, order: string, n: number): Promise<Theirs[]> => {
    const rows = await ctx.db.q<Row>(`select id, supplier_ref as ref, invoice_date as date, due_date as due, coalesce(fx_gross, gross) as gross, currency from ap_invoices where org_id = $1 and supplier_id = $2 and kind = 'invoice' and ${where} order by ${order}, number limit ${n}`, p), out: Theirs[] = [];
    for (const r of rows) {
      const e = await explain(sys, r.id), pay = e.stage === 'Paid' ? await maybe<NonNullable<Theirs['payment']>>(ctx, 'select p.id, p.number, p.date from payment_allocations a join payments p on p.id = a.payment_id where a.org_id = $1 and a.invoice_id = $2 and p.cancelled_on is null order by p.date desc, p.number desc limit 1', [ctx.org.id, r.id]) : null;
      out.push({ ...r, stage: e.stage, words: e.external, payment: pay });
    }
    return out;
  };
  const left = await ctx.db.q<{ currency: string; n: number; owed: number; own: number }>(`select currency, count(*) as n, sum(gross - paid) as owed, sum(coalesce(fx_gross - fx_paid, gross - paid)) as own from ap_invoices where org_id = $1 and supplier_id = $2 and kind = 'invoice' and ${OPEN} group by currency`, p), n = sum(left, (x) => x.n);
  const credits = await ctx.db.q<{ id: string; ref: string; date: Day; gross: number; currency: string; status: string; paid: number; against: string | null; back: number; last: Day | null }>("select k.id, k.supplier_ref as ref, k.invoice_date as date, coalesce(k.fx_gross, k.gross) as gross, k.currency, k.status, coalesce(k.fx_paid, k.paid) as paid, i.supplier_ref as against, coalesce(b.back, 0) as back, b.last from ap_invoices k left join ap_invoices i on i.id = k.credits_invoice_id left join lateral (select sum(coalesce(l.fx_amount, l.amount))::bigint as back, max(f.date) as last from refund_lines l join refunds f on f.id = l.refund_id where l.bill_id = k.id and f.cancelled_on is null) b on true where k.org_id = $1 and k.supplier_id = $2 and k.kind = 'credit_note' order by k.invoice_date desc, k.number desc limit 20", p);
  const checking = await ctx.db.q<Portal['checking'][number]>("select distinct d.id, d.filename as name, m.on_date as date from messages m join document_links l on l.org_id = m.org_id and l.entity_type = 'message' and l.entity_id = m.id join documents d on d.id = l.document_id join tasks t on t.org_id = m.org_id and t.entity_id = d.id and t.kind = 'review_document' and t.status = 'open' where m.org_id = $1 and m.supplier_id = $2 and m.direction = 'in' order by m.on_date desc, name, d.id limit 20", p);
  // An answer appears only once somebody has approved it to be sent.
  const talk = await ctx.db.q<{ id: string; date: Day; subject: string; body: string; answer: string | null }>("select m.id, m.on_date as date, m.subject, m.body, (select r.body from messages r where r.org_id = m.org_id and r.in_reply_to = m.id and r.direction = 'out' and r.status in ('queued','sent','failed') order by r.created_at desc, r.id limit 1) as answer from messages m where m.org_id = $1 and m.supplier_id = $2 and m.direction = 'in' and m.kind = 'enquiry' order by m.created_at desc, m.id limit 8", p);
  const told = new Map<string, string>();
  for (const k of credits) if (k.status === 'rejected') told.set(k.id, await hearing(ctx, k.id, 'why'));
  return {
    supplier: { name: s.name, account: s.bank_account ? s.bank_account.slice(-4) : null, checked: s.bank_verified },
    open: await list(OPEN, 'due_date, invoice_date', limit), more: Math.max(0, n - limit), closed: await list("status in ('paid','rejected')", 'invoice_date desc', 30), owed: sum(left, (x) => x.owed), due: totals(left, (x) => x.own),
    credits: credits.map((k) => ({ id: k.id, ref: k.ref, date: k.date, gross: k.gross, currency: k.currency, words: k.status === 'rejected' ? `Not accepted. ${told.get(k.id)}` : k.back >= k.gross ? `You paid it back to us on ${showDate(k.last!)}.` : k.paid >= k.gross ? (k.back ? `You paid ${cash(k.back, k.currency)} of it back to us, and the rest was taken off what you were paid.` : 'Taken off what you were paid.') : k.status === 'posted' ? `${k.paid ? `The ${cash(k.gross - k.paid, k.currency)} that is left will` : 'Will'} be taken off your next payment.` : `Being checked${k.against ? ` with invoice ${k.against}` : ''}.` })),
    checking, talk: talk.map((t) => ({ id: t.id, date: t.date, about: t.subject, asked: t.body, answer: t.answer })), writeTo: ctx.org.email ?? inboxOf(ctx.org),
  };
}

export interface TheirOrder { id: string; number: string; date: Day; title: string; needed: Day | null; status: string; line: string; qty: number; received: number; invoiced: number }
export async function theirOrders(ctx: Ctx, limit: number): Promise<TheirOrder[]> {
  // Everything they have sent counts as invoiced here, held or not. Colleagues see only what has been accepted.
  return ctx.db.q<TheirOrder>("select o.id, o.number, o.date, o.title, o.needed_by as needed, o.status, l.description as line, l.qty, l.received, coalesce((select sum(case when i.kind = 'credit_note' then -x.qty else x.qty end) from ap_invoice_lines x join ap_invoices i on i.id = x.invoice_id where x.po_line_id = l.po_line_id and i.status <> 'rejected'), 0) as invoiced from purchase_orders o join po_line_position l on l.po_id = o.id where o.org_id = $1 and o.supplier_id = $2 order by o.date desc, o.number desc, l.line_no limit $3", [ctx.org.id, own(ctx), limit]);
}

const DAILY = 40;
/** Somebody at a supplier who has signed in is treated like an email from them, so the same reading, matching and replies follow. */
async function send(ctx: Ctx, subject: string, body: string, attachments: { name: string; bytes: Uint8Array }[]) {
  const id = own(ctx), [u] = await ctx.db.q<{ email: string }>('select email from users where id = $1', [ctx.userId]);
  const [n] = await ctx.db.q<{ n: number }>("select count(*) as n from messages where org_id = $1 and supplier_id = $2 and direction = 'in' and created_at > nb_now() - interval '1 day'", [ctx.org.id, id]);
  if (n!.n >= DAILY) throw new UserError('You have sent a lot today. Send the rest tomorrow, or in one email.');
  return receive(systemCtx(ctx.db, ctx.org, ctx.today), { from: addressOf(u!.email), subject, body, attachments, supplierId: id });
}
export async function sendInvoices(ctx: Ctx, files: { name: string; bytes: Uint8Array }[]): Promise<{ name: string; said: string; tone: 'good' | 'hold' | 'bad' }[]> {
  own(ctx);
  if (!files.length) throw new UserError('Choose at least one file.');
  const r = await send(ctx, `${files.length === 1 ? 'An invoice' : `${files.length} files`} from ${ctx.userName}`, '', files);
  return r.files.map((f) => ({ name: f.name, said: f.problem ?? (f.had ? 'We already have this one, so nothing has changed.' : f.invoiceId ? 'Received and entered. It is in the list above.' : f.quoteFor ? `Received, and filed as your quote for ${f.quoteFor}.` : 'Received. Somebody will check it before it goes in the list.'), tone: f.problem ? 'bad' as const : f.invoiceId ? 'good' as const : 'hold' as const }));
}
export async function askAbout(ctx: Ctx, invoiceId: string | null, question: string): Promise<void> {
  const id = own(ctx);
  if (question.trim().length < 2) throw new UserError('Write your question first.');
  if (question.length > 5000) throw new UserError('Keep your question under 5,000 characters.');
  const i = invoiceId ? await one<{ supplier_ref: string; invoice_date: Day }>(ctx, 'select supplier_ref, invoice_date from ap_invoices where org_id = $1 and id = $2 and supplier_id = $3', [ctx.org.id, invoiceId, id], 'That invoice was not found.') : null;
  await send(ctx, i ? `Invoice ${i.supplier_ref} dated ${showDate(i.invoice_date)}` : `A question from ${ctx.userName}`, question, []);
}
