import { Ctx, UserError } from '../context';
import { maybe, one } from '../core';
import { docsFor, Doc } from './documents';
import { payTrail } from './pay-trail';
import { Explanation, explain } from './payables';
import { Quotes, quotesFor } from './quotes';
import { toBill } from './tax-codes';
import { Day, dayOf, showDate } from '@/lib/dates';
import { lineTotal, money, qtyText, sum } from '@/lib/money';
import { cash, foreign, inOwn, own, totals } from '@/lib/currency';
import { full, listed } from '@/lib/words';

export type Stage = 'requisition' | 'order' | 'receipt' | 'invoice' | 'credit' | 'payment' | 'bank' | 'sale' | 'journal';
export interface Slip {
  stage: Stage; state: 'done' | 'waiting' | 'held' | 'missing'; title: string; number: string | null; date: Day | null; amount: number | null; /** The same in the record's own currency, when that isn't pounds. */ own?: string;
  who: string | null; lines: string[]; href: string | null; entity: { type: string; id: string } | null; docs: Doc[]; journal: { id: string; number: string } | null;
}
export interface Evidence { what: string; ok: boolean; detail: string }
export interface Event { id: number; at: string; actor: string; user_id: string | null; actor_name: string; action: string; summary: string; entity_type: string; entity_id: string }
/** Everything recorded about these records, oldest first. */
export const eventsFor = (ctx: Ctx, ids: string[]): Promise<Event[]> => ctx.db.q<Event>('select id, at, actor, user_id, actor_name, action, summary, entity_type, entity_id from audit_log where org_id = $1 and entity_id = any($2::uuid[]) order by id', [ctx.org.id, ids]);
export interface Trail { title: string; party: string; slips: Slip[]; evidence: Evidence[]; events: Event[]; messages: { id: string; direction: string; kind: string; subject: string; status: string; on_date: Day }[]; related: { type: string; id: string }[] }

export const journalOf = async (ctx: Ctx, id: string | null) => (id ? maybe<{ id: string; number: string }>(ctx, 'select id, number from journals where org_id = $1 and id = $2', [ctx.org.id, id]) : null);
/** What a record comes to in its own currency, for the ones that have another. Lines have a price for each, and everything else an amount. */
const said = (d: any, k: string): { own?: string } => (foreign(d) && d[`fx_${k}`] != null ? { own: own(d, k) } : {});
const priced = (currency: string | undefined, ls: any[], qty: (l: any) => number): { own?: string } => (foreign({ currency }) ? { own: cash(sum(ls, (l) => lineTotal(qty(l), inOwn(l, 'unit_price'))), currency) } : {});
const person = async (ctx: Ctx, id: string | null) => (id ? (await maybe<{ name: string }>(ctx, 'select name from users where id = $1', [id]))?.name ?? null : null);

/** The whole story of a purchase, a sale or a pay run, found from any document in it. */
export async function trail(ctx: Ctx, type: string, id: string): Promise<Trail> {
  const get = (sql: string) => maybe<{ v: string | null }>(ctx, sql, [ctx.org.id, id]);
  if (type === 'ar_invoice') return saleTrail(ctx, id);
  if (type === 'receipt') {
    const r = await get('select invoice_id::text as v from ar_allocations where org_id = $1 and receipt_id = $2 order by amount desc, invoice_id limit 1');
    if (r?.v) return saleTrail(ctx, r.v);
    if (await maybe(ctx, 'select 1 from refund_lines where org_id = $1 and receipt_id = $2', [ctx.org.id, id])) return receiptTrail(ctx, id);
    throw new UserError('This receipt is not allocated to an invoice yet, so there is no trail to follow.');
  }
  // Money given back belongs with whatever it settled, and the largest part of it says which.
  if (type === 'refund') { const l = await one<{ kind: string; id: string }>(ctx, "select case when bill_id is not null then 'ap_invoice' when sale_id is not null then 'ar_invoice' else 'receipt' end as kind, coalesce(bill_id, sale_id, receipt_id) as id from refund_lines where org_id = $1 and refund_id = $2 order by amount desc, id limit 1", [ctx.org.id, id]); return trail(ctx, l.kind, l.id); }
  if (type === 'pay_run') return payTrail(ctx, id);
  if (type === 'payslip') return payTrail(ctx, (await one<{ run_id: string }>(ctx, 'select run_id from payslips where org_id = $1 and id = $2', [ctx.org.id, id], 'That payslip was not found.')).run_id, id);
  let po: string | null = null, inv: string | null = null, req: string | null = null;
  if (type === 'requisition') { req = id; po = (await get('select id::text as v from purchase_orders where org_id = $1 and requisition_id = $2'))?.v ?? null; }
  else if (type === 'po') po = id;
  else if (type === 'grn') po = (await get('select po_id::text as v from grns where org_id = $1 and id = $2'))?.v ?? null;
  else if (type === 'ap_invoice') inv = id;
  else if (type === 'payment') inv = (await get('select invoice_id::text as v from payment_allocations where org_id = $1 and payment_id = $2 order by amount desc, invoice_id limit 1'))?.v ?? null;
  else if (type === 'journal' || type === 'bank_transaction') {
    const j = await maybe(ctx, type === 'journal' ? 'select source, source_id, id from journals where org_id = $1 and id = $2' : 'select j.source, j.source_id, j.id from bank_transactions t join journals j on j.id = t.journal_id where t.org_id = $1 and t.id = $2', [ctx.org.id, id]);
    const to = j && ({ grn: 'grn', order_closed: 'po', ap_invoice: 'ap_invoice', ap_credit: 'ap_invoice', stock_price: 'ap_invoice', payment: 'payment', ar_invoice: 'ar_invoice', ar_credit: 'ar_invoice', stock_issue: 'ar_invoice', write_off: 'ar_invoice', exchange: 'ar_invoice', receipt: 'receipt', refund: 'refund' } as Record<string, string>)[j.source];
    if (to && j.source_id) return trail(ctx, to, j.source_id);
    // A run paid in one amount has a single entry for all its payments, so the trail is of the largest.
    if (j?.source === 'payment_run') { const p = await maybe<{ id: string }>(ctx, 'select id from payments where org_id = $1 and journal_id = $2 order by amount desc, number limit 1', [ctx.org.id, j.id]); if (p) return trail(ctx, 'payment', p.id); }
    // Money sent on to HMRC, a pension or a court covers a month of pay, and not one run.
    const run = j && ['payroll', 'pay_payment'].includes(j.source) && j.source_id ? await maybe<{ id: string }>(ctx, 'select id from pay_runs where org_id = $1 and id = $2', [ctx.org.id, j.source_id]) : null;
    if (run) return payTrail(ctx, run.id);
    throw new UserError('This entry stands alone. It didn\'t come from a purchase or a sale.');
  }
  const asked = inv;
  // A credit note belongs with the bill it is for.
  if (inv) { const i = await one<{ credits: string | null }>(ctx, 'select credits_invoice_id as credits from ap_invoices where org_id = $1 and id = $2', [ctx.org.id, inv], 'That record was not found.'); inv = i.credits ?? inv; po = (await one(ctx, 'select coalesce(b.po_id, i.po_id) as po from ap_invoices i left join ap_invoices b on b.id = $2 where i.org_id = $1 and i.id = $3', [ctx.org.id, inv, asked])).po; }
  if (!po && !inv && !req) throw new UserError('That record was not found.');
  return purchaseTrail(ctx, req, po, inv, asked);
}

/** The prices that were set side by side, and what was said when they were too few or the cheapest wasn't taken. */
function compared(q: Quotes, approvals: { status: string; name: string | null; comment: string | null }[]): Evidence {
  const said = approvals.filter((a) => a.status === 'approved' && a.comment).map((a) => `${a.name}: ${full(a.comment!)}`);
  return { what: q.needed ? `At least ${q.needed} quotes compared` : 'Quotes compared', ok: !q.short, detail: [
    `${q.rows.filter((x) => x.price !== null).map((x) => `${x.company} ${money(x.price!)}`).join(', ')}, ${q.withVat ? 'with VAT' : 'before VAT'}.`,
    q.reason ? `${q.by}: ${full(q.reason)}` : '', q.cheaper ? [`${q.cheaper.company} was ${money(q.saving)} cheaper.`, ...said].join(' ') : '',
  ].filter(Boolean).join(' ') };
}

/** What an approved bill is waiting for, in the few words there is room for. */
const STOPS = ['In dispute', 'Approved'];
const untilPaid = (e: Explanation): string => e.stage === 'In dispute' ? 'Waiting until the dispute is settled' : e.stage === 'Approved' ? `Waiting for the supplier's bank details${e.waitingFor ? ' to be checked' : ''}` : e.stage === 'In a payment run' ? e.internal.replace(/\.$/, '') : 'Ready for the next payment run';
/** What let a bill into the accounts. Auditors rely on this, so it says which of the ways in it really was. */
async function wayIn(ctx: Ctx, i: Record<string, any>, waiting: string): Promise<{ slip: string; check: Evidence }> {
  const ref = i.supplier_ref, posted = !!i.journal_id;
  if (i.opening) return { slip: 'Brought forward from the previous system', check: { what: `${ref} brought forward`, ok: posted, detail: 'Part of the opening balances' } };
  if (!posted) return { slip: waiting, check: { what: `${ref} ${i.po_id ? 'matched' : 'approved'} and posted`, ok: false, detail: waiting } };
  const [n] = await ctx.db.q<{ agreed: string | null; near: boolean; linked: boolean }>("select max(match_note) filter (where match_note like 'Agreed %') as agreed, coalesce(bool_or(po_line_id is not null), false) as linked, coalesce(bool_or(match_note like '%small price difference%'), false) as near from ap_invoice_lines where org_id = $1 and invoice_id = $2", [ctx.org.id, i.id]);
  const matched = (slip: string, detail: string) => ({ slip, check: { what: `${ref} matched and posted`, ok: true, detail } });
  if (i.override_reason) return matched('Matched to the order, with a difference accepted', `${(await person(ctx, i.override_by)) ?? 'Finance'} accepted the difference: ${i.override_reason}`);
  if (i.po_id && (i.kind === 'invoice' || n.linked)) return matched('Matched to the order and delivery', n.near ? 'Every line agreed, apart from small price differences' : 'Every line agreed');
  if (i.kind === 'credit_note') return { slip: 'Takes off what is owed', check: { what: `${ref} posted`, ok: true, detail: 'It reduces what is owed, so nobody has to approve it' } };
  if (n.agreed) return matched(n.agreed, n.agreed);
  const said = await ctx.db.q<{ action: string; user_id: string; name: string; on: Day }>("select action, user_id, actor_name as name, nb_day(at) as on from audit_log where org_id = $1 and entity_type = 'ap_invoice' and entity_id = $2 and actor = 'user' and action in ('captured','approved') order by id", [ctx.org.id, i.id]);
  const by = said.filter((e) => e.action === 'approved'), typed = said.find((e) => e.action === 'captured'), both = by.find((e) => e.user_id === typed?.user_id);
  return { slip: by.length ? `Approved by ${listed([...new Set(by.map((e) => e.name))])}, without an order` : 'No order, and no approval on record', check: { what: `${ref} approved by someone other than whoever entered it`, ok: by.length > 0 && !both, detail: both ? `${both.name} did both` : by.map((e) => `${e.name}, ${showDate(e.on)}`).join('; ') || 'Nobody approved it' } };
}

async function purchaseTrail(ctx: Ctx, reqId: string | null, poId: string | null, invId: string | null, asked: string | null): Promise<Trail> {
  const o = ctx.org.id;
  const slips: Slip[] = [], related: { type: string; id: string }[] = [], evidence: Evidence[] = [];
  const po = poId ? await one(ctx, 'select p.*, s.name as supplier, u.name as receiver from purchase_orders p join suppliers s on s.id = p.supplier_id left join users u on u.id = p.receiver_id where p.org_id = $1 and p.id = $2', [o, poId]) : null;
  reqId ??= po?.requisition_id ?? null;
  const pos = poId ? await ctx.db.q('select * from po_line_position where org_id = $1 and po_id = $2 order by line_no', [o, poId]) : [];
  const invoices = await ctx.db.q(`select i.*, s.name as supplier from ap_invoices i join suppliers s on s.id = i.supplier_id where i.org_id = $1 and (i.status <> 'rejected' or i.id = $3) and (${poId ? 'i.po_id = $2' : 'i.id = $2'} or i.credits_invoice_id in (select id from ap_invoices x where x.org_id = $1 and ${poId ? 'x.po_id = $2' : 'x.id = $2'})) order by i.invoice_date, i.number`, [o, poId ?? invId ?? reqId, asked]);
  // Once a request is turned down, or an order is closed with nothing left on it to bill, there is no bill to wait for.
  let party = po?.supplier ?? invoices[0]?.supplier ?? '', over = false;

  if (reqId) {
    const r = await one(ctx, 'select r.*, u.name as requester, s.name as supplier, d.name as department from requisitions r join users u on u.id = r.requester_id join suppliers s on s.id = r.supplier_id join departments d on d.id = r.department_id where r.org_id = $1 and r.id = $2', [o, reqId]);
    party ||= r.supplier; over = ['rejected', 'cancelled'].includes(r.status);
    const ls = await ctx.db.q('select * from requisition_lines where requisition_id = $1 order by line_no', [reqId]);
    const ap = await ctx.db.q("select a.*, u.name from approvals a left join users u on u.id = a.decided_by where a.org_id = $1 and a.entity_type = 'requisition' and a.entity_id = $2 order by step", [o, reqId]), q = await quotesFor(ctx, reqId), short = r.status === 'submitted' && q.short && !q.reason;
    related.push({ type: 'requisition', id: reqId });
    slips.push({ stage: 'requisition', state: r.status === 'rejected' || r.status === 'cancelled' ? 'held' : r.status === 'submitted' ? 'waiting' : 'done', title: 'Requisition', number: r.number, date: r.date, amount: sum(ls, (l: any) => lineTotal(l.qty, l.unit_price)), ...priced(r.currency, ls, (l) => l.qty), who: r.requester, href: `/purchasing/requisitions/${reqId}`, entity: { type: 'requisition', id: reqId }, docs: await docsFor(ctx, 'requisition', reqId), journal: null,
      lines: [...ls.map((l: any) => `${qtyText(l.qty)} x ${l.description}`), ...(short ? [`Waiting for ${q.short === 1 ? 'one more quote' : `${q.short} more quotes`}`] : q.has > 1 ? [`${q.has} quotes compared`] : []), ...(short ? [] : ap).map((a) => (a.status === 'approved' ? `Approved by ${a.name}` : a.status === 'rejected' ? `Turned down by ${a.name}` : `${a.status === 'skipped' ? 'Not needed' : 'Waiting'}: ${a.reason}`))] });
    if (q.needed || q.has > 1) evidence.push(compared(q, ap));
    const asked = ap.filter((a) => a.status !== 'skipped');
    evidence.push({ what: 'Request approved by someone other than the requester', ok: asked.length > 0 && asked.every((a) => a.status === 'approved' && a.decided_by !== r.requester_id), detail: ap.filter((a) => a.name).map((a) => `${a.name}${a.decided_at ? `, ${showDate(dayOf(a.decided_at))}` : ''}`).join('; ') || 'Not approved yet' });
  }
  if (po) {
    related.push({ type: 'po', id: poId! });
    slips.push({ stage: 'order', state: po.status === 'cancelled' ? 'held' : 'done', title: 'Purchase order', number: po.number, date: po.date, amount: sum(pos, (l: any) => lineTotal(l.qty, l.unit_price)), ...priced(po.currency, pos, (l) => l.qty), who: po.supplier, href: `/purchasing/orders/${poId}`, entity: { type: 'po', id: poId! }, docs: await docsFor(ctx, 'po', poId!), journal: null, lines: pos.map((l: any) => `${qtyText(l.qty)} x ${l.description} at ${own({ ...l, currency: po.currency }, 'unit_price')}`) });
    const grns = await ctx.db.q('select g.*, u.name, x.number as first from grns g left join users u on u.id = g.received_by left join grns x on x.id = g.corrects where g.org_id = $1 and g.po_id = $2 order by g.date, g.number', [o, poId]);
    for (const g of grns) {
      const ls = await ctx.db.q('select l.qty, p.description, p.unit_price, p.fx_unit_price from grn_lines l join po_lines p on p.id = l.po_line_id where l.grn_id = $1 order by p.line_no', [g.id]);
      const j = await maybe(ctx, "select id, number from journals where org_id = $1 and source = 'grn' and source_id = $2", [o, g.id]);
      related.push({ type: 'grn', id: g.id });
      slips.push({ stage: 'receipt', state: 'done', title: g.went_back ? 'Goods sent back' : g.corrects ? 'Delivery corrected' : 'Goods received', number: g.number, date: g.date, amount: sum(ls, (l: any) => lineTotal(l.qty, l.unit_price)), ...priced(po.currency, ls, (l) => l.qty), who: g.name, href: `/purchasing/orders/${poId}`, entity: { type: 'grn', id: g.id }, docs: await docsFor(ctx, 'grn', g.id), journal: j, lines: [...ls.map((l: any) => `${qtyText(Math.abs(l.qty))} x ${l.description}${g.went_back ? ` from ${g.first}` : g.corrects ? ` taken off ${g.first}` : ''}`), ...(g.note ? [g.note] : [])] });
    }
    const short = pos.filter((l: any) => l.received < l.qty);
    over = po.status === 'closed' && pos.every((l: any) => toBill(l) <= 0);
    if (short.length && po.status !== 'closed') slips.push({ stage: 'receipt', state: grns.length ? 'held' : 'waiting', title: 'Still to arrive', number: null, date: po.needed_by, amount: sum(short, (l: any) => lineTotal(l.qty, l.unit_price) - lineTotal(l.received, l.unit_price)), ...priced(po.currency, short, (l) => l.qty - l.received), who: po.receiver ? `${po.receiver} to confirm` : null, href: `/purchasing/orders/${poId}`, entity: null, docs: [], journal: null, lines: short.map((l: any) => `${qtyText(l.qty - l.received)} x ${l.description}`) });
    // What matters for the invoice is that everything charged for arrived, net of credits. The rest of the order can still be on its way.
    const billed = await ctx.db.q<{ id: string; qty: number }>("select l.po_line_id as id, sum(case when i.kind = 'credit_note' then -l.qty else l.qty end) as qty from ap_invoice_lines l join ap_invoices i on i.id = l.invoice_id where l.org_id = $1 and i.po_id = $2 and i.status <> 'rejected' and l.po_line_id is not null group by l.po_line_id", [o, poId]);
    const due = (l: any) => (billed.length ? billed.find((b) => b.id === l.po_line_id)?.qty ?? 0 : po.status === 'closed' ? 0 : l.qty);
    const gap = pos.filter((l: any) => l.received < due(l));
    evidence.push({ what: billed.length ? 'Everything invoiced was delivered' : 'Delivery confirmed', ok: !gap.length, detail: gap.length ? gap.map((l: any) => `${qtyText(l.received)} of ${qtyText(due(l))} x ${l.description}`).join(', ') : grns.filter((g) => !g.corrects).map((g) => `${g.number} by ${g.name ?? 'the previous system'}`).join('; ') || 'Nothing to deliver' });
  }
  // What was kept for a bill that nobody will send, or a credit that isn't coming, left the accounts in an entry of its own.
  if (po) for (const j of await ctx.db.q<{ id: string; number: string; date: Day }>("select j.id, j.number, j.date from journals j where j.org_id = $1 and j.source = 'order_closed' and j.source_id = $2 and j.status = 'posted' and exists (select 1 from journal_lines l join accounts a on a.id = l.account_id where l.journal_id = j.id and a.control = 'grni') order by j.date, j.number", [o, poId])) {
    const ls = await ctx.db.q<{ kept: boolean; description: string | null; amount: number }>("select a.control = 'grni' as kept, l.description, l.debit - l.credit as amount from journal_lines l join accounts a on a.id = l.account_id where l.journal_id = $1 order by l.line_no", [j.id]), mine = ls.filter((l) => l.kept !== true), amount = sum(mine, (l) => l.amount);
    slips.push({ stage: 'journal', state: 'done', title: amount > 0 ? 'Billed and never came' : 'Never billed', number: j.number, date: j.date, amount, who: null, href: `/ledger/journals/${j.id}`, entity: { type: 'journal', id: j.id }, docs: [], journal: { id: j.id, number: j.number }, lines: [...mine.map((l) => l.description ?? ''), ...new Set(ls.filter((l) => l.kept === true).map((l) => l.description ?? ''))].filter(Boolean) });
  }
  if (!invoices.length && !over) slips.push({ stage: 'invoice', state: 'waiting', title: 'Invoice', number: null, date: null, amount: null, who: party, href: null, entity: null, docs: [], journal: null, lines: ['Not received yet'] });
  const pays = new Set<string>(), unpaid: Explanation[] = [];
  for (const i of invoices) {
    const e = await explain(ctx, i.id), docs = await docsFor(ctx, 'ap_invoice', i.id);
    related.push({ type: 'ap_invoice', id: i.id });
    const held = ['on_hold', 'approval', 'captured', 'rejected'].includes(i.status) || i.disputed, way = await wayIn(ctx, i, e.internal);
    slips.push({ stage: i.kind === 'credit_note' ? 'credit' : 'invoice', state: held ? 'held' : 'done', title: i.kind === 'credit_note' ? 'Credit note' : 'Invoice', number: i.supplier_ref, date: i.invoice_date, amount: i.gross, ...said(i, 'gross'), who: i.supplier, href: `/payables/${i.id}`, entity: { type: 'ap_invoice', id: i.id }, docs, journal: await journalOf(ctx, i.journal_id), lines: [held ? e.internal : way.slip] });
    evidence.push({ what: `${i.kind === 'credit_note' ? 'Credit note' : 'Invoice'} ${i.supplier_ref} on file`, ok: docs.length > 0, detail: docs.length ? docs.map((d) => d.filename).join(', ') : 'No copy is attached' });
    evidence.push(way.check);
    if (i.status === 'posted' && i.kind === 'invoice') unpaid.push(e);
    for (const p of await ctx.db.q('select a.payment_id, p.cancelled_on from payment_allocations a join payments p on p.id = a.payment_id where a.org_id = $1 and a.invoice_id = $2', [o, i.id])) { if (p.cancelled_on) related.push({ type: 'payment', id: p.payment_id }); else pays.add(p.payment_id); }
  }
  for (const d of await ctx.db.q<{ id: string }>('select d.id from deferrals d join ap_invoice_lines l on l.id = d.bill_line_id where d.org_id = $1 and l.invoice_id = any($2::uuid[])', [o, invoices.map((i) => i.id)])) related.push({ type: 'deferral', id: d.id });
  for (const pid of pays) {
    const p = await one(ctx, 'select p.*, r.number as run, a.name as prepared, b.name as approved, r.prepared_by, r.approved_by from payments p left join payment_runs r on r.id = p.run_id left join users a on a.id = r.prepared_by left join users b on b.id = r.approved_by where p.org_id = $1 and p.id = $2', [o, pid]);
    const [{ part, abroad }] = await ctx.db.q<{ part: number; abroad: number | null }>('select coalesce(sum(amount), 0)::bigint as part, sum(fx_amount)::bigint as abroad from payment_allocations where org_id = $1 and payment_id = $2 and invoice_id = any($3::uuid[])', [o, pid, invoices.map((i) => i.id)]), [{ cleared }] = foreign(p) ? await ctx.db.q<{ cleared: number }>('select coalesce(sum(a.amount * case when i.kind = $3 then -1 else 1 end), 0)::bigint as cleared from payment_allocations a join ap_invoices i on i.id = a.invoice_id where a.org_id = $1 and a.payment_id = $2', [o, pid, 'credit_note']) : [{ cleared: p.amount }];
    related.push({ type: 'payment', id: pid });
    slips.push({ stage: 'payment', state: 'done', title: 'Payment', number: p.number, date: p.date, amount: p.amount, ...said(p, 'amount'), who: p.run ? `Run ${p.run}` : null, href: `/payables/runs/${p.run_id}`, entity: { type: 'payment', id: pid }, docs: [], journal: await journalOf(ctx, p.journal_id), lines: [...share(abroad ?? part, inOwn(p, 'amount'), invoices.length, p.currency), ...swing(cleared - p.amount), `Prepared by ${p.prepared ?? 'NewBooks'}, approved by ${p.approved ?? 'nobody'}`, ...(p.to_account ? [`Paid to the account ending ${p.to_account.slice(-4)}`] : p.to_iban ? [`Paid to the account ending ${p.to_iban.slice(-4)}`] : [])] });
    evidence.push({ what: `Payment ${p.number} prepared and approved by different people`, ok: !!p.approved_by && p.approved_by !== p.prepared_by, detail: p.approved_by && p.approved_by === p.prepared_by ? `${p.prepared} did both` : `${p.prepared} and ${p.approved}` });
    await bankSlip(ctx, p.journal_id, slips, evidence, p.number);
  }
  await givenBack(ctx, invoices.map((i) => i.id), 'this purchase', slips, evidence, related);
  // One part of an order can be paid while another waits, so what is still owed is shown either way.
  const owed = invoices.filter((i) => i.status === 'posted');
  if (unpaid.length) slips.push({ stage: 'payment', state: unpaid.some((e) => STOPS.includes(e.stage)) ? 'held' : 'waiting', title: pays.size ? 'Still to pay' : 'Payment', number: null, date: owed.filter((i) => i.kind === 'invoice').map((i) => i.due_date).sort()[0], amount: sum(owed, (i) => (i.kind === 'credit_note' ? -1 : 1) * (i.gross - i.paid)), ...(owed.some(foreign) ? { own: totals(owed as any[], (i) => (i.kind === 'credit_note' ? -1 : 1) * (inOwn(i, 'gross') - inOwn(i, 'paid'))) } : {}), who: null, href: null, entity: null, docs: [], journal: null, lines: [...new Set(unpaid.map(untilPaid))] });
  return finish(ctx, po?.title ?? (invoices[0] ? `Invoice ${invoices[0].supplier_ref}` : 'Purchase'), party, slips, evidence, related);
}

/** A payment often covers several invoices, so the slip says how much of it belongs to this one. */
const share = (part: number, whole: number, invoices: number, currency?: string): string[] => (part === whole ? [] : [`${cash(part, currency)} of it was for ${invoices > 1 ? 'these invoices' : 'this invoice'}`]);
/** What the rate did between the day something was billed and the day it was paid. */
const swing = (gain: number): string[] => (gain ? [`${money(Math.abs(gain))} ${gain > 0 ? 'gained' : 'lost'} because the exchange rate moved`] : []);
export async function bankSlip(ctx: Ctx, journalId: string | null, slips: Slip[], evidence: Evidence[], what: string): Promise<void> {
  const t = journalId ? await maybe(ctx, "select t.*, b.name as bank, b.currency, (select sum(l.debit - l.credit) from journal_lines l where l.journal_id = t.journal_id and l.account_id = b.account_id) as pounds from bank_transactions t join bank_accounts b on b.id = t.bank_account_id where t.org_id = $1 and t.journal_id = $2 order by t.date, t.amount, t.id", [ctx.org.id, journalId]) : null;
  slips.push(t ? { stage: 'bank', state: 'done', title: 'Bank', number: null, date: t.date, amount: Math.abs(foreign(t) ? t.pounds : t.amount), ...(foreign(t) ? { own: cash(Math.abs(t.amount), t.currency) } : {}), who: t.bank, href: `/banking?account=${t.bank_account_id}`, entity: { type: 'bank_transaction', id: t.id }, docs: [], journal: null, lines: [t.description] }
    : { stage: 'bank', state: 'waiting', title: 'Bank', number: null, date: null, amount: null, who: null, href: '/banking', entity: null, docs: [], journal: null, lines: ['Not on a bank statement yet'] });
  evidence.push({ what: `${what} seen on the bank statement`, ok: !!t, detail: t ? `${showDate(t.date)}, ${t.description}` : 'No matching bank line yet' });
}

/** Money that went back for any of these: what a customer paid, a credit note to them, or one from a supplier. */
async function givenBack(ctx: Ctx, ids: string[], what: string, slips: Slip[], evidence: Evidence[], related: { type: string; id: string }[]): Promise<void> {
  const rows = await ctx.db.q(`select f.*, coalesce(u.name, s.name) as party, sum(l.amount)::bigint as settled, coalesce(sum(coalesce(l.fx_amount, l.amount)) filter (where coalesce(l.receipt_id, l.sale_id, l.bill_id) = any($2::uuid[])), 0)::bigint as part
    from refunds f join refund_lines l on l.refund_id = f.id left join customers u on u.id = f.customer_id left join suppliers s on s.id = f.supplier_id where f.org_id = $1 and f.id in (select refund_id from refund_lines where org_id = $1 and coalesce(receipt_id, sale_id, bill_id) = any($2::uuid[])) group by f.id, u.name, s.name order by f.date, f.number`, [ctx.org.id, ids]);
  for (const f of rows) {
    related.push({ type: 'refund', id: f.id });
    if (f.cancelled_on) continue;
    const whole = inOwn(f, 'amount');
    slips.push({ stage: 'payment', state: 'done', title: 'Money given back', number: f.number, date: f.date, amount: f.amount, ...said(f, 'amount'), who: f.party, href: `/refunds/${f.id}`, entity: { type: 'refund', id: f.id }, docs: [], journal: await journalOf(ctx, f.journal_id), lines: [...(f.part === whole ? [] : [`${cash(f.part, f.currency)} of it was for ${what}`]), ...swing(f.customer_id ? f.settled - f.amount : f.amount - f.settled), ...(f.reference ? [f.reference] : [])] });
    await bankSlip(ctx, f.journal_id, slips, evidence, f.number);
  }
}
const receivedSlip = async (ctx: Ctx, r: any, customer: string, lines: string[]): Promise<Slip> => ({ stage: 'payment', state: 'done', title: 'Money received', number: r.number, date: r.date, amount: r.amount, ...said(r, 'amount'), who: customer, href: `/receivables/receipts/${r.id}`, entity: { type: 'receipt', id: r.id }, docs: [], journal: await journalOf(ctx, r.journal_id), lines: [...lines, ...(r.reference ? [r.reference] : [])] });
/** Something a customer paid that was never for an invoice, and that went back to them. */
async function receiptTrail(ctx: Ctx, id: string): Promise<Trail> {
  const r = await one(ctx, 'select r.*, c.name as customer from receipts r join customers c on c.id = r.customer_id where r.org_id = $1 and r.id = $2', [ctx.org.id, id]), slips: Slip[] = [], evidence: Evidence[] = [], related = [{ type: 'receipt', id }];
  if (!r.cancelled_on) { slips.push(await receivedSlip(ctx, r, r.customer, [])); await bankSlip(ctx, r.journal_id, slips, evidence, r.number); }
  await givenBack(ctx, [id], 'this receipt', slips, evidence, related);
  return finish(ctx, `Receipt ${r.number}`, r.customer, slips, evidence, related);
}

async function saleTrail(ctx: Ctx, id: string): Promise<Trail> {
  const o = ctx.org.id;
  const i = await one(ctx, 'select i.*, c.name as customer from ar_invoices i join customers c on c.id = i.customer_id where i.org_id = $1 and i.id = $2', [o, id]);
  if (i.kind === 'credit_note' && i.credits_invoice_id) return saleTrail(ctx, i.credits_invoice_id);
  const slips: Slip[] = [], evidence: Evidence[] = [], related = [{ type: 'ar_invoice', id }];
  const ls = await ctx.db.q('select * from ar_invoice_lines where invoice_id = $1 order by line_no', [id]);
  for (const d of await ctx.db.q<{ id: string }>('select d.id from deferrals d join ar_invoice_lines l on l.id = d.sale_line_id where d.org_id = $1 and l.invoice_id = $2', [o, id])) related.push({ type: 'deferral', id: d.id });
  slips.push({ stage: 'sale', state: i.disputed ? 'held' : 'done', title: 'Sales invoice', number: i.number, date: i.invoice_date, amount: i.gross, ...said(i, 'gross'), who: i.customer, href: `/receivables/${id}`, entity: { type: 'ar_invoice', id }, docs: await docsFor(ctx, 'ar_invoice', id), journal: await journalOf(ctx, i.journal_id), lines: i.disputed ? [`Disputed: ${i.dispute_reason}`] : ls.map((l) => `${qtyText(l.qty)} x ${l.description}`) });
  evidence.push({ what: 'Invoice posted to the ledger', ok: !!i.journal_id, detail: i.opening ? 'Brought forward in the opening balances' : i.journal_id ? 'Posted when issued' : 'Still a draft' });
  for (const c of await ctx.db.q("select * from ar_invoices where org_id = $1 and credits_invoice_id = $2 and kind = 'credit_note' order by invoice_date, number", [o, id])) { related.push({ type: 'ar_invoice', id: c.id }); slips.push({ stage: 'credit', state: 'done', title: 'Credit note', number: c.number, date: c.invoice_date, amount: c.gross, ...said(c, 'gross'), who: i.customer, href: `/receivables/${c.id}`, entity: { type: 'ar_invoice', id: c.id }, docs: [], journal: await journalOf(ctx, c.journal_id), lines: [] }); }
  const rs = await ctx.db.q('select a.part, a.abroad, a.gain, r.* from (select receipt_id, sum(from_amount)::bigint as part, sum(fx_amount)::bigint as abroad, sum(from_amount - amount)::bigint as gain from ar_allocations where org_id = $1 and invoice_id = $2 and receipt_id is not null group by receipt_id) a join receipts r on r.id = a.receipt_id order by r.date, r.number', [o, id]);
  for (const r of rs) {
    related.push({ type: 'receipt', id: r.id });
    if (r.cancelled_on) continue;
    slips.push(await receivedSlip(ctx, r, i.customer, [...share(foreign(r) ? r.abroad : r.part, inOwn(r, 'amount'), 1, r.currency), ...swing(r.gain)]));
    await bankSlip(ctx, r.journal_id, slips, evidence, r.number);
  }
  // A credit note for something else they had paid for can have settled this one.
  for (const k of await ctx.db.q("select k.*, sum(coalesce(a.fx_amount, a.from_amount))::bigint as part from ar_allocations a join ar_invoices k on k.id = a.credit_id where a.org_id = $1 and a.invoice_id = $2 and k.credits_invoice_id is distinct from $2 group by k.id order by k.invoice_date, k.number", [o, id])) {
    related.push({ type: 'ar_invoice', id: k.id });
    slips.push({ stage: 'credit', state: 'done', title: 'Credit note used', number: k.number, date: k.invoice_date, amount: k.gross, ...said(k, 'gross'), who: i.customer, href: `/receivables/${k.id}`, entity: { type: 'ar_invoice', id: k.id }, docs: [], journal: await journalOf(ctx, k.journal_id), lines: share(k.part, inOwn(k, 'gross'), 1, k.currency) });
  }
  await givenBack(ctx, related.filter((r) => ['ar_invoice', 'receipt'].includes(r.type)).map((r) => r.id), 'this sale', slips, evidence, related);
  for (const w of await ctx.db.q('select a.amount, a.fx_amount, a.date, a.write_off_journal_id as journal, j.number, j.description, u.name from ar_allocations a join journals j on j.id = a.write_off_journal_id left join users u on u.id = j.posted_by where a.org_id = $1 and a.invoice_id = $2 order by a.date, j.number', [o, id])) {
    slips.push({ stage: 'journal', state: 'done', title: 'Written off', number: w.number, date: w.date, amount: w.amount, ...said({ ...w, currency: i.currency }, 'amount'), who: w.name, href: `/ledger/journals/${w.journal}`, entity: { type: 'journal', id: w.journal }, docs: [], journal: await journalOf(ctx, w.journal), lines: [w.description.replace(/^Written off: \S+\.\s*/, '')] });
  }
  const left = i.gross - i.paid;
  if (left && i.kind === 'invoice') slips.push({ stage: 'payment', state: i.due_date < ctx.today ? 'held' : 'waiting', title: 'Money received', number: null, date: i.due_date, amount: left, ...(foreign(i) ? { own: cash(i.fx_gross - i.fx_paid, i.currency) } : {}), who: i.customer, href: null, entity: null, docs: [], journal: null, lines: [i.disputed ? 'Waiting until the dispute is settled.' : i.due_date < ctx.today ? `Overdue. ${i.last_chased ? `Last chased on ${showDate(i.last_chased)}.` : 'Not chased yet.'}` : `Due ${showDate(i.due_date)}`] });
  return finish(ctx, `Invoice ${i.number}`, i.customer, slips, evidence, related);
}

export async function finish(ctx: Ctx, title: string, party: string, slips: Slip[], evidence: Evidence[], related: { type: string; id: string }[]): Promise<Trail> {
  const ids = related.map((r) => r.id);
  // What is posted each month for a cost paid in advance is on its own page, and would bury the rest.
  const events = (await eventsFor(ctx, ids)).filter((e) => e.entity_type !== 'deferral' || e.action !== 'posted');
  const messages = await ctx.db.q("select id, direction, kind, subject, status, on_date from messages where org_id = $1 and (entity_id = any($2::uuid[]) or id in (select in_reply_to from messages where org_id = $1 and entity_id = any($2::uuid[]))) and status <> 'discarded' order by created_at, subject, id", [ctx.org.id, ids]);
  return { title, party, slips, evidence, events, messages, related };
}
