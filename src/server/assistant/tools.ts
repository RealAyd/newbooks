import { Ctx, UserError, allowed, hasModule, need } from '../context';
import { Hit, auditRequests, findRecord } from '../domain/auditing';
import { tokens } from '../domain/coding';
import { search } from '../domain/documents';
import { accounts, yearOf } from '../domain/ledger';
import { explain } from '../domain/payables';
import { openSales } from '../domain/receivables';
import { trail } from '../domain/trail';
import { covers, run } from '../reports';
import { pack, packPeriods } from '../reports/pack';
import { Result, Row, col } from '../reports/types';
import { Link } from '../reports/variance';
import { Kind, Named, reportFor, resolve } from './find';
import { tell } from './tell';
import type { Found } from './types';
import { HOME, both, cash } from '@/lib/currency';
import { Day, daysBetween, isDay, showDate } from '@/lib/dates';
import { money, owes, sum } from '@/lib/money';

const PICKS = ['account', 'supplier', 'customer', 'department', 'bank'] as const satisfies Kind[];
const NEEDED = ['account', 'supplier', 'customer', 'bank'];
export type ReportAsk = { report: string; from?: string; to?: string; at?: string } & Partial<Record<Kind, string>>;

const checkDates = (a: { from?: string; to?: string; at?: string }) => { for (const d of [a.from, a.to, a.at]) if (d && !isDay(d)) throw new UserError(`"${d}" isn't a date. Write dates like 2026-11-30.`); };

/** Runs any report in the catalogue, with names in place of ids. */
export async function report(ctx: Ctx, a: ReportAsk): Promise<Found> {
  checkDates(a);
  const r = reportFor(ctx, a.report), q: Record<string, string> = {}, chosen: Named[] = [];
  for (const k of ['from', 'to', 'at'] as const) if (a[k]) q[k] = a[k]!;
  // One set of dates should work for every report, whether it covers a period or a single day.
  if (r.needs.includes('date') && !q.at && a.to) q.at = a.to;
  if (r.needs.includes('range') && !q.to && a.at) q.to = a.at;
  for (const k of PICKS) if (a[k] && r.needs.includes(k)) { const x = await resolve(ctx, k, a[k]!); q[k] = x.id; chosen.push(x); }
  if (r.needs.includes('bank') && !q.bank) { const all = await ctx.db.q<Named>('select id, name, account_number as code from bank_accounts where org_id = $1 order by name', [ctx.org.id]); if (all.length === 1) q.bank = all[0].id; }
  const missing = r.needs.find((k) => NEEDED.includes(k) && !q[k] && !(k === 'account' && r.id === 'journals'));
  if (missing) throw new UserError(`"${r.title}" needs ${missing === 'account' ? 'an account' : `a ${missing}`}. Say which one.`);
  const x = await run(ctx, r.id, q), shown = new URLSearchParams();
  for (const [k, v] of Object.entries(x.params)) if (v && (r.needs.includes(k as never) || (r.needs.includes('range') && (k === 'from' || k === 'to')) || (r.needs.includes('date') && k === 'at'))) shown.set(k, String(v));
  return { title: `${r.title}${chosen.length ? `: ${chosen.map((c) => c.name).join(', ')}` : ''}`, covers: covers(r, x.params, ctx.today), said: tell(r, x.result), result: x.result, more: { label: 'Open the report', href: `/reports/${r.id}${shown.size ? `?${shown}` : ''}` }, basis: x.result.notes ?? [] };
}

const GENERIC = new Set(['invoice', 'bill', 'every', 'all', 'any', 'relating', 'related', 'about', 'find', 'show', 'list', 'purchase', 'supplier', 'cost', 'spending', 'work']);
interface Bill { id: string | null; date: Day; supplier: string; ref: string; what: string; net: number; state: string }
/**
 * Every purchase invoice about something, in NewBooks and in the history brought over from an old system. An
 * account's name counts, so asking for building maintenance finds a boiler repair, whichever system it was in.
 */
export async function invoices(ctx: Ctx, a: { about: string; from?: string; to?: string }): Promise<Found> {
  need(ctx, 'ap.view'); need(ctx, 'documents.view'); checkDates(a);
  const words = [...tokens(a.about)].filter((w) => !GENERIC.has(w)), y = yearOf(ctx, ctx.today), from = a.from ?? '1990-01-01', to = a.to ?? ctx.today;
  if (!words.length) throw new UserError('Say what the invoices are about, for example a supplier, an account or an item.');
  const like = words.map((w) => `%${w.replace(/[\\%_]/g, (m) => `\\${m}`)}%`), named = (await accounts(ctx)).filter((x) => words.every((w) => tokens(x.name).has(w)));
  const live = await ctx.db.q<{ id: string; date: Day; supplier: string; ref: string; what: string; net: number; status: string }>(
    `select i.id, i.invoice_date as date, s.name as supplier, i.supplier_ref as ref, i.status, string_agg(l.description, '; ' order by l.line_no) as what, sum(case when i.kind = 'credit_note' then -l.net else l.net end) as net
     from ap_invoices i join ap_invoice_lines l on l.invoice_id = i.id join suppliers s on s.id = i.supplier_id left join accounts x on x.id = l.account_id
     where i.org_id = $1 and i.status <> 'rejected' and i.invoice_date between $2 and $3 and (l.account_id = any($4::uuid[]) or (coalesce(x.name,'') || ' ' || l.description || ' ' || s.name || ' ' || i.supplier_ref) ilike all($5::text[]))
     group by i.id, s.name order by i.invoice_date, i.supplier_ref, i.number`, [ctx.org.id, from, to, named.map((x) => x.id), like]);
  const old = await ctx.db.q<{ date: Day; supplier: string | null; ref: string; what: string; net: number; account: string }>(
    `select l.date, l.party as supplier, l.reference as ref, l.description as what, l.amount as net, l.account from archive_lines l join migrations_in m on m.id = l.migration_id
     where l.org_id = $1 and l.date between $2 and $3 and l.party is not null and (exists (select 1 from jsonb_each_text(m.mapping) e where e.key = split_part(l.account, ' ', 1) and e.value = any($4::text[])) or (l.account || ' ' || l.party || ' ' || l.description || ' ' || l.reference) ilike all($5::text[]))
     order by l.date, l.reference, l.id`, [ctx.org.id, from, to, named.map((x) => x.code), like]);
  // An invoice that was still unpaid at the move is in both places. The live one wins.
  const key = (r: string, s: string | null) => `${r}|${s ?? ''}`.toLowerCase(), have = new Set(live.map((i) => key(i.ref, i.supplier))), past = old.filter((o) => !have.has(key(o.ref, o.supplier)));
  const STATUS: Record<string, string> = { captured: 'Being read', on_hold: 'On hold', approval: 'Waiting for approval', posted: 'Approved to pay', paid: 'Paid' };
  const all: Bill[] = [...past.map((o) => ({ id: null, date: o.date, supplier: o.supplier ?? '', ref: o.ref, what: o.what, net: o.net, state: 'In your old system' })), ...live.map((i) => ({ ...i, state: STATUS[i.status] ?? i.status }))].sort((p, q) => p.date.localeCompare(q.date));
  const total = sum(all, (i) => i.net), when = a.from ? `between ${showDate(from)} and ${showDate(to)}` : a.to ? `up to ${showDate(to)}` : 'in the records', topic = named.length === 1 ? named[0].name.toLowerCase().replace(/^it\b/, 'IT') : a.about.trim();
  const q = new URLSearchParams({ q: a.about.trim(), ...(a.from ? { from } : {}), ...(a.to ? { to } : {}) });
  const said = !all.length ? `No purchase invoices about ${topic} were found ${when}.`
    : `${all.length} purchase invoice${all.length === 1 ? '' : 's'} about ${topic} ${when} ${all.length === 1 ? 'comes' : 'come'} to ${money(total)} before VAT.${past.length === all.length ? ' All of them are in the history brought over from your old system.' : past.length ? ` ${past.length} of them are in the history brought over from your old system.` : ''}`;
  return {
    title: `Purchase invoices about ${topic}`, covers: a.from ? `${showDate(from)} to ${showDate(to)}` : `Up to ${showDate(to)}`, said,
    result: { cols: [col('date', 'Date', 'date'), col('supplier', 'Supplier'), col('ref', 'Invoice'), col('what', 'What for'), col('net', 'Before VAT', 'money'), col('state', 'Where it is now')], rows: all.map((i): Row => ({ cells: { date: i.date, supplier: i.supplier, ref: i.ref, what: i.what, net: i.net, state: i.state }, href: i.id ? `/payables/${i.id}` : `/documents?q=${encodeURIComponent(i.ref)}` })), total: all.length ? { date: null, supplier: 'Total', net: total } : undefined },
    more: { label: 'Search the records yourself', href: `/documents?${q}` },
    basis: [named.length ? `Counts anything coded to ${named.map((x) => x.name).join(' or ')}, or that mentions "${a.about.trim()}".` : `Counts anything that mentions "${a.about.trim()}" in the supplier, the account, the description or the reference.`, 'Amounts are before VAT. Credit notes are taken off.', ...(a.from ? [] : [`No dates were given, so this looks at everything. The current year started on ${showDate(y.start)}.`])],
  };
}

/** Any record or document that mentions something. */
const newest = (hits: { title: string; date: string | null }[]): string => { const h = hits.find((x) => x.date); return h ? ` The newest is ${h.title}, dated ${showDate(h.date!)}.` : ''; };
export async function look(ctx: Ctx, a: { text: string }): Promise<Found> {
  const words = [...tokens(a.text)].join(' '), hits = await search(ctx, words || a.text, 40);
  return {
    title: `Records that mention "${a.text.trim()}"`, covers: `As it stands on ${showDate(ctx.today)}`, said: hits.length ? `${hits.length}${hits.length === 40 ? ' or more' : ''} record${hits.length === 1 ? ' mentions' : 's mention'} "${a.text.trim()}".${newest(hits)}` : `Nothing in the records mentions "${a.text.trim()}".`,
    result: { cols: [col('type', 'Type'), col('title', 'Record'), col('detail', 'Detail'), col('date', 'Date', 'date'), col('amount', 'Amount', 'money')], rows: hits.map((h) => ({ cells: { type: h.type, title: h.title, detail: h.detail, date: h.date, amount: h.amount }, href: h.href })) },
    more: { label: 'Open the search', href: `/documents?q=${encodeURIComponent(a.text.trim())}` }, basis: ['Searches suppliers, customers, invoices, orders, payments, contracts, journals and the words inside stored documents.'],
  };
}

const STATE = { done: 'Done', waiting: 'Waiting', held: 'Held', missing: 'Not there yet' } as const;
/** The whole history of one transaction, from any reference in it. */
export async function trace(ctx: Ctx, a: { reference: string }): Promise<Found> {
  need(ctx, 'purchasing.view'); need(ctx, 'documents.view');
  const hit = await findRecord(ctx, a.reference);
  if (!hit) throw new UserError(`Nothing has the reference "${a.reference.trim()}". Try the supplier's invoice number, or one of ours such as PO-00045.`);
  return follow(ctx, hit);
}
export async function follow(ctx: Ctx, hit: Hit): Promise<Found> {
  need(ctx, 'purchasing.view'); need(ctx, 'documents.view');
  if (hit.type === 'journal') { const j = await ctx.db.q<{ source: string }>('select source from journals where org_id = $1 and id = $2', [ctx.org.id, hit.id]); if (['payroll', 'pay_payment'].includes(j[0].source)) return { title: hit.label, covers: '', said: `${hit.label} came from payroll. The assistant doesn't read anybody's pay, so open the journal to follow it.`, links: [{ label: 'Open the journal', href: `/ledger/journals/${hit.id}` }], basis: [] }; if (['manual', 'accrual', 'prepayment', 'bank', 'depreciation', 'vat_return', 'opening', 'reversal'].includes(j[0].source)) return { title: hit.label, covers: '', said: `${hit.label} is a journal that stands on its own. It didn't come from a purchase or a sale.`, links: [{ label: 'Open the journal', href: `/ledger/journals/${hit.id}` }], basis: [] }; }
  const t = await trail(ctx, hit.type, hit.id), now = hit.type === 'ap_invoice' ? await explain(ctx, hit.id) : null, gaps = t.evidence.filter((e) => !e.ok), docs = new Set(t.slips.flatMap((s) => s.docs.map((d) => d.id))).size;
  const links: Link[] = [{ label: 'See the whole trail', href: `/trail/${hit.type}/${hit.id}` }, ...(allowed(ctx, 'audit.view') ? [{ label: 'Download the evidence pack', href: `/api/evidence/${hit.type}/${hit.id}` }] : [])];
  return {
    title: `${t.title}, ${t.party}`, covers: `As it stands on ${showDate(ctx.today)}`,
    said: `${now ? `${now.stage}. ${now.internal}\n\n` : ''}${t.slips.filter((s) => s.entity).map((s) => `- ${s.title}${s.number ? ` ${s.number}` : ''}, ${showDate(s.date)}${s.amount !== null ? `, ${money(s.amount)}` : ''}${s.who ? `, ${s.who}` : ''}`).join('\n')}\n\n${gaps.length ? `Checks that don't pass yet:\n${gaps.map((g) => `- ${g.what}: ${lower(g.detail)}.`).join('\n')}` : 'Every document and approval is there.'}${docs ? `\n\n${docs} document${docs === 1 ? ' is' : 's are'} attached.` : ''}`,
    result: { cols: [col('stage', 'Stage'), col('number', 'Number'), col('date', 'Date', 'date'), col('amount', 'Amount', 'money'), col('who', 'Who'), col('state', 'State')], rows: t.slips.map((s) => ({ cells: { stage: s.title, number: s.number, date: s.date, amount: s.amount, who: s.who, state: STATE[s.state] }, href: s.href })) },
    links, basis: ['Built from the records themselves and the audit log, which nobody can change.'],
  };
}
const lower = (s: string) => s.replace(/^([A-Z])(?![A-Z])/, (l) => l.toLowerCase()).replace(/\.$/, '');

/** What one document still has to be paid: in its own currency with the pounds beside it, when that isn't pounds. */
const leftSaid = (own: number, currency: string, pounds: number): string => (currency === HOME ? money(pounds) : `${cash(own, currency)} (${money(pounds)})`);
const RATED = 'Amounts in another currency are in the books in pounds, at the rate for the day of each invoice.';
const abroad = (rows: { currency: string }[]): boolean => rows.some((r) => r.currency !== HOME);

/** Where every open invoice from one supplier has got to, which is what people ask when a supplier rings. */
export async function supplierPosition(ctx: Ctx, a: { supplier: string }): Promise<Found> {
  need(ctx, 'ap.view');
  const s = await resolve(ctx, 'supplier', a.supplier);
  const open = await ctx.db.q<{ id: string; ref: string; date: Day; due: Day; gross: number; paid: number; kind: string; currency: string; own: number }>("select id, supplier_ref as ref, invoice_date as date, due_date as due, gross, paid, kind, currency, coalesce(fx_gross - fx_paid, gross - paid) as own from ap_invoices where org_id = $1 and supplier_id = $2 and status not in ('paid','rejected') order by due_date, number", [ctx.org.id, s.id]);
  const [last] = await ctx.db.q<{ number: string; date: Day; amount: number; id: string; currency: string; fx_amount: number | null }>('select id, number, date, amount, currency, fx_amount from payments where org_id = $1 and supplier_id = $2 and cancelled_on is null order by date desc, number desc limit 1', [ctx.org.id, s.id]);
  const rows: { id: string; ref: string; date: Day; due: Day; left: number; own: number; currency: string; stage: string; why: string }[] = [];
  for (const i of open) { const e = await explain(ctx, i.id), sign = i.kind === 'credit_note' ? -1 : 1; rows.push({ id: i.id, ref: i.ref, date: i.date, due: i.due, left: sign * (i.gross - i.paid), own: sign * i.own, currency: i.currency, stage: e.stage, why: e.internal }); }
  const bills = rows.filter((r) => r.left >= 0), credit = -sum(rows.filter((r) => r.left < 0), (r) => r.left), paid = last ? ` The last payment was ${both(last, 'amount')} on ${showDate(last.date)}, reference ${last.number}.` : ' Nothing has been paid to them yet.';
  return {
    title: `Where things stand with ${s.name}`, covers: `As it stands on ${showDate(ctx.today)}`,
    said: `${bills.length ? `${bills.length} invoice${bills.length === 1 ? '' : 's'} from ${s.name} ${bills.length === 1 ? 'is' : 'are'} not paid yet, ${money(sum(bills, (r) => r.left))} in all.` : `Everything ${s.name} has invoiced is paid.`}${credit ? ` ${money(credit)} of credit from them isn't used yet.` : ''}${paid}${rows.length ? `\n\n${rows.map((r) => `- ${r.ref}, ${leftSaid(r.own, r.currency, r.left)}, due ${showDate(r.due)}. ${r.stage}: ${r.why}`).join('\n')}` : ''}`,
    result: { cols: [col('ref', 'Invoice'), col('date', 'Dated', 'date'), col('due', 'Due', 'date'), ...(abroad(rows) ? [col('own', 'In its own currency')] : []), col('left', 'Left to pay', 'money'), col('stage', 'Stage'), col('why', 'Why')], rows: rows.map((r) => ({ cells: { ref: r.ref, date: r.date, due: r.due, own: cash(r.own, r.currency), left: r.left, stage: r.stage, why: r.why }, href: `/payables/${r.id}` })) },
    links: [{ label: `Open ${s.name}`, href: `/payables/suppliers/${s.id}` }], basis: ['Amounts include VAT.', ...(abroad(rows) ? [RATED] : [])],
  };
}

/** The same for a customer: what is owed, what is late, and what is being done about it. */
export async function customerPosition(ctx: Ctx, a: { customer: string }): Promise<Found> {
  need(ctx, 'ar.view');
  const s = await resolve(ctx, 'customer', a.customer), open = (await openSales(ctx, ctx.today)).filter((i) => i.party_id === s.id).sort((x, y) => x.due.localeCompare(y.due));
  const more = await ctx.db.q<{ id: string; stage: number; last: Day | null; reason: string | null }>('select id, chase_stage as stage, last_chased as last, dispute_reason as reason from ar_invoices where org_id = $1 and id = any($2::uuid[])', [ctx.org.id, open.map((i) => i.id)]), extra = new Map(more.map((m) => [m.id, m]));
  const [last] = await ctx.db.q<{ number: string; date: Day; amount: number; currency: string; fx_amount: number | null }>('select number, date, amount, currency, fx_amount from receipts where org_id = $1 and customer_id = $2 and cancelled_on is null order by date desc, number desc limit 1', [ctx.org.id, s.id]);
  const rows = open.map((i) => { const x = extra.get(i.id), late = daysBetween(i.due, ctx.today); return { ...i, late, why: i.kind !== 'invoice' ? (i.kind === 'credit_note' ? 'Credit not used yet' : i.kind === 'refund' ? 'Given back before what it was for' : 'Received but not allocated yet') : i.disputed ? `In dispute: ${x?.reason ?? 'no reason recorded'}` : late > 0 ? `${late} day${late === 1 ? '' : 's'} late${x?.last ? `, last chased ${showDate(x.last)}` : ', not chased yet'}` : 'Not due yet' }; });
  const owed = sum(rows, (r) => r.outstanding), late = sum(rows.filter((r) => r.kind === 'invoice' && r.late > 0), (r) => r.outstanding), paid = last ? ` The last money received was ${both(last, 'amount')} on ${showDate(last.date)}, reference ${last.number}.` : ' Nothing has been received from them yet.';
  return {
    title: `Where things stand with ${s.name}`, covers: `As it stands on ${showDate(ctx.today)}`,
    said: rows.length ? `${owes(s.name, owed)}${late ? `, and ${money(late)}${owed > 0 ? ' of it' : ' of what they have to pay'} is late` : owed > 0 ? ', and none of it is late' : ''}.${paid}\n\n${rows.slice(0, 10).map((r) => `- ${r.number}, ${leftSaid(r.left, r.currency, r.outstanding)}, due ${showDate(r.due)}. ${r.why}.`).join('\n')}${rows.length > 10 ? `\n- ${rows.length - 10} more below` : ''}` : `${s.name} owes nothing.${paid}`,
    result: { cols: [col('number', 'Invoice'), col('date', 'Dated', 'date'), col('due', 'Due', 'date'), ...(abroad(rows) ? [col('own', 'In its own currency')] : []), col('outstanding', 'Left to receive', 'money'), col('why', 'Where it is')], rows: rows.map((r) => ({ cells: { number: r.number, date: r.date, due: r.due, own: cash(r.left, r.currency), outstanding: r.outstanding, why: r.why }, href: `${r.kind === 'receipt' ? '/receivables/receipts/' : r.kind === 'refund' ? '/refunds/' : '/receivables/'}${r.id}` })), total: rows.length ? { number: 'Total', outstanding: owed } : undefined },
    links: [{ label: `Open ${s.name}`, href: `/receivables/customers/${s.id}` }], basis: ['Amounts include VAT.', ...(abroad(rows) ? [RATED] : [])],
  };
}

/** What the auditors asked for, with the evidence already found for each request. */
export async function auditEvidence(ctx: Ctx): Promise<Found> {
  need(ctx, 'audit.view');
  if (!hasModule(ctx.org, 'audit')) throw new UserError('The audit module is switched off for this organisation.');
  const all = await auditRequests(ctx), open = all.filter((r) => r.status === 'open'), rows: Row[] = [], said: string[] = [], links: Link[] = [];
  for (const r of open.length ? open : all.slice(0, 5)) {
    let state = 'It doesn\'t name a record, so someone has to look into it';
    if (r.entity_type === 'pay_run' || r.entity_type === 'payslip') { state = 'It is about somebody\'s pay, which the assistant doesn\'t read. The evidence is with the request'; links.push({ label: `Open ${r.number}`, href: `/audit/${r.id}` }); }
    else if (r.entity_type && r.entity_id) {
      const t = await trail(ctx, r.entity_type, r.entity_id), docs = new Set(t.slips.flatMap((s) => s.docs.map((d) => d.id))).size, gaps = t.evidence.filter((e) => !e.ok);
      state = `${docs} document${docs === 1 ? '' : 's'} found${gaps.length ? `. ${gaps.length === 1 ? 'One check doesn\'t' : `${gaps.length} checks don't`} pass yet: ${gaps.map((g) => `${lower(g.what)} (${lower(g.detail)})`).join('; ')}` : ', and every check passes'}`;
      links.push({ label: `Download the evidence for ${r.number}`, href: `/api/evidence/${r.entity_type}/${r.entity_id}` });
    }
    rows.push({ cells: { number: r.number, title: r.title, asked: r.requester ?? '', date: r.date, state, status: { open: 'Open', answered: 'Answered', closed: 'Closed' }[r.status] }, href: `/audit/${r.id}` });
    if (r.status === 'open') said.push(`- ${r.number}, "${r.title}", asked by ${r.requester} on ${showDate(r.date)}. ${state}.`);
  }
  return {
    title: 'What the auditors asked for', covers: `As it stands on ${showDate(ctx.today)}`, said: open.length ? `${open.length} request${open.length === 1 ? '' : 's'} from the auditors ${open.length === 1 ? 'is' : 'are'} waiting for an answer.\n\n${said.join('\n')}` : all.length ? 'Every request from the auditors has been answered.' : 'The auditors haven\'t asked for anything.',
    result: rows.length ? { cols: [col('number', 'Request'), col('title', 'What they asked for'), col('asked', 'Asked by'), col('date', 'On', 'date'), col('state', 'Evidence found'), col('status', 'Status')], rows } : undefined,
    more: { label: 'All audit requests', href: '/audit' }, links, basis: ['An answer is only sent when a person has read it.'],
  };
}

/** The monthly pack, drafted and ready to open or download. */
export async function managementPack(ctx: Ctx, a: { month?: string }): Promise<Found> {
  const months = await packPeriods(ctx), wanted = a.month ? months.find((m) => m.start_date.slice(0, 7) === a.month!.slice(0, 7)) : months[0];
  if (!wanted) throw new UserError(a.month ? `There is no finished month to report on for ${a.month}. The latest is ${months[0]?.name ?? 'not ready yet'}.` : 'There is no finished month to report on yet.');
  const p = await pack(ctx, wanted.id), t: Result | undefined = p.sections.find((s) => s.id === 'profit')?.table;
  return {
    title: `Management accounts for ${p.period.name}`, covers: p.period.name, said: `The management accounts for ${p.period.name} are ready to read, edit and present. ${p.sections[0].headline}.\n\n${p.sections[0].points.map((x) => `- ${x.text}`).join('\n')}${p.draft ? `\n\n${p.draft}` : ''}`,
    result: t, more: { label: 'Open the management accounts', href: `/pack/${wanted.id}` }, links: [{ label: 'Download the presentation (PowerPoint)', href: `/api/pack/${wanted.id}?as=pptx` }, { label: 'Download the schedules (Excel)', href: `/api/pack/${wanted.id}?as=xlsx` }], basis: p.sections[0].sources.map((s) => `Figures come from: ${s}.`),
  };
}
