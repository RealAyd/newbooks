import { Ctx, UserError, allowed, asSystem, hasModule, inTx, need } from '../context';
import { audit, automated, finishTasks, nextNumber, one, raiseTask } from '../core';
import { docsFor } from './documents';
import { yearOf } from './ledger';
import { payFiles } from './pay-trail';
import { eventsFor, trail, Trail } from './trail';
import { addDays, Day, isDay, showDate } from '@/lib/dates';
import { money } from '@/lib/money';
import { zip } from '@/lib/zip';
import { toCsv } from '@/lib/csv';
import { listed } from '@/lib/words';

export interface AuditRequest { id: string; number: string; title: string; detail: string | null; entity_type: string | null; entity_id: string | null; date: Day; status: 'open' | 'answered' | 'closed'; response: string | null; requested_by: string; requester: string; answerer: string | null }
export const auditRequests = (ctx: Ctx): Promise<AuditRequest[]> => ctx.db.q<AuditRequest>("select r.*, u.name as requester, a.name as answerer from audit_requests r left join users u on u.id = r.requested_by left join users a on a.id = r.answered_by where r.org_id = $1 order by (r.status = 'open') desc, r.number desc", [ctx.org.id]);

export interface Hit { type: string; id: string; label: string; party: string | null; number: string }
/**
 * Every record that fits a reference anyone would use: PIN-00012, a supplier's invoice number, PO-00004, PAY-00001 or INV-00007.
 * Two suppliers can use the same number, and one of them can use one of ours. A name in front says whose it is, as in "Ashdown 1001".
 * Pay runs, and payslips such as PYR-00001 104, are found only where `pay` asks for them. The assistant never does.
 */
export async function findRecords(ctx: Ctx, ref: string, pay = false): Promise<Hit[]> {
  const words = ref.trim().split(/\s+/), plain = (c: string) => `upper(regexp_replace(${c}, '[^A-Za-z0-9]', '', 'g'))`;
  // Everything typed is tried as the reference first. After that, words come off the front and are taken as the name.
  const tries = words.map((_, i) => ({ r: words.slice(i).join('').toUpperCase().replace(/[^A-Z0-9]/g, ''), who: words.slice(0, i).map((w) => w.toLowerCase()).filter((w) => /[a-z0-9]/.test(w) && w !== 'and') })).filter((t, i) => t.r.length >= 3 && (!i || /\d/.test(t.r)));
  if (!tries.length) return [];
  const ours = (type: string, table: string) => `select '${type}', id, number, null, number, ${plain('number')} from ${table} where org_id = $1 and ${plain('number')} = any($2::text[])`;
  const hits = await ctx.db.q<Hit & { fits: string }>(
    `select 'ap_invoice' as type, i.id, s.name || ' ' || i.supplier_ref as label, s.name as party, i.number, k.fits from ap_invoices i join suppliers s on s.id = i.supplier_id cross join lateral (values (${plain('i.supplier_ref')}), (${plain('i.number')})) k(fits) where i.org_id = $1 and i.status <> 'rejected' and k.fits = any($2::text[])
     union select 'ar_invoice', i.id, i.number, c.name, i.number, ${plain('i.number')} from ar_invoices i join customers c on c.id = i.customer_id where i.org_id = $1 and ${plain('i.number')} = any($2::text[])
     union ${[['po', 'purchase_orders'], ['requisition', 'requisitions'], ['payment', 'payments'], ['grn', 'grns'], ['receipt', 'receipts'], ['refund', 'refunds'], ['journal', 'journals']].map(([type, table]) => ours(type, table)).join(' union ')}
     ${pay && seesPay(ctx) ? `union ${ours('pay_run', 'pay_runs')} union select 'payslip', s.id, r.number || ' ' || e.number, e.first_names || ' ' || e.last_name, r.number || ' ' || e.number, ${plain('r.number || e.number')} from payslips s join pay_runs r on r.id = s.run_id join employees e on e.id = s.employee_id where s.org_id = $1 and ${plain('r.number || e.number')} = any($2::text[])` : ''} order by 1, 5`, [ctx.org.id, tries.map((t) => t.r)]);
  for (const { r, who } of tries) {
    const its = hits.filter((h) => h.fits === r && who.every((w) => h.party?.toLowerCase().includes(w)));
    if (its.length) return its.map(({ fits: _, ...h }) => h);
  }
  return [];
}
const seesPay = (ctx: Ctx): boolean => allowed(ctx, 'payroll.view') && hasModule(ctx.org, 'payroll');
/** Enough to tell one record from another with the same reference. */
export const nameHit = (h: Hit): string => (h.type === 'ap_invoice' ? `${h.label} (${h.number})` : h.party ? `${h.party} ${h.label}` : h.label);
/** The one record a reference names. Picking one of several would hand an auditor the wrong papers. */
export async function findRecord(ctx: Ctx, ref: string, pay = false): Promise<Hit | null> {
  const hits = await findRecords(ctx, ref, pay);
  if (hits.length > 1) throw new UserError(`"${ref.trim()}" could be more than one record: ${listed(hits.map(nameHit))}. Put the name in front of the number to say which.`);
  return hits[0] ?? null;
}
export async function createRequest(ctx: Ctx, r: { title: string; detail?: string; reference?: string }): Promise<string> {
  need(ctx, 'audit.request');
  if (!r.title.trim()) throw new UserError('Say what you need.');
  const about = r.reference?.trim() ? await findRecord(ctx, r.reference, true) : null;
  if (r.reference?.trim() && !about) throw new UserError(`Nothing has the reference ${r.reference}. Leave it empty if the request isn't about one record.`);
  return inTx(ctx, async (c) => {
    const number = await nextNumber(c, 'audit');
    const [row] = await c.db.q('insert into audit_requests (org_id, number, title, detail, entity_type, entity_id, requested_by, date) values ($1,$2,$3,$4,$5,$6,$7,$8) returning id', [c.org.id, number, r.title.trim(), r.detail || null, about?.type ?? null, about?.id ?? null, c.userId, c.today]);
    await audit(c, 'audit_request', row.id, 'requested', `${number}: ${r.title}`);
    const sys = asSystem(c);
    if (about) {
      // The evidence is gathered straight away, so finance only has to check it.
      const t = await trail(c, about.type, about.id), gaps = t.evidence.filter((e) => !e.ok);
      await c.db.q('update audit_requests set response = $2 where id = $1', [row.id, summary(t)]);
      await automated(sys, 'evidence', 'audit_request', row.id);
      await audit(sys, 'audit_request', row.id, 'evidence_gathered', `Evidence for ${about.label} gathered: ${t.slips.filter((s) => s.entity).length} records, ${gaps.length ? `${gaps.length} gap${gaps.length === 1 ? '' : 's'}` : 'no gaps'}`);
    }
    await raiseTask(sys, { kind: 'audit_request', title: `Audit request ${number}: ${r.title}`, detail: about ? `Evidence for ${about.label} has been gathered. Check it and send.` : r.detail || 'Needs a written answer.', entity: 'audit_request', entityId: row.id, role: 'finance_manager', due: addDays(c.today, 5) });
    return row.id as string;
  });
}
export function summary(t: Trail): string {
  const rows = t.slips.filter((s) => s.entity).map((s) => `${s.title}${s.number ? ` ${s.number}` : ''}, ${showDate(s.date)}${s.amount !== null ? `, ${money(s.amount)}` : ''}${s.who ? `, ${s.who}` : ''}`);
  const gaps = t.evidence.filter((e) => !e.ok);
  return `${t.title}, ${t.party}\n\n${rows.join('\n')}\n\n${gaps.length ? `Checks that don't pass yet:\n${gaps.map((g) => `${g.what}: ${g.detail}`).join('\n')}` : 'Every document and approval is present.'}`;
}
export async function answerRequest(ctx: Ctx, id: string, response: string): Promise<void> {
  need(ctx, 'audit.answer');
  if (!response.trim()) throw new UserError('Write an answer.');
  await inTx(ctx, async (c) => {
    const r = await one(c, 'select * from audit_requests where org_id = $1 and id = $2 for update', [c.org.id, id]);
    if (r.status === 'closed') throw new UserError(`${r.number} is closed.`);
    await c.db.q("update audit_requests set status = 'answered', response = $2, answered_by = $3, answered_at = nb_now() where id = $1", [id, response.trim(), c.userId]);
    await finishTasks(c, 'audit_request', id);
    await audit(c, 'audit_request', id, 'answered', `${r.number} answered`);
  });
}
export async function closeRequest(ctx: Ctx, id: string, satisfied: boolean, why = ''): Promise<void> {
  need(ctx, 'audit.request');
  if (!satisfied && !why.trim()) throw new UserError('Say what is still missing.');
  await inTx(ctx, async (c) => {
    const r = await one(c, 'select * from audit_requests where org_id = $1 and id = $2 for update', [c.org.id, id]);
    if (r.status !== 'answered') throw new UserError(`${r.number} is not waiting for you.`);
    await c.db.q('update audit_requests set status = $2, detail = case when $3 = \'\' then detail else coalesce(detail,\'\') || E\'\\n\\n\' || $3 end where id = $1', [id, satisfied ? 'closed' : 'open', why.trim()]);
    await audit(c, 'audit_request', id, satisfied ? 'closed' : 'reopened', `${r.number} ${satisfied ? 'closed' : `needs more: ${why}`}`);
    if (!satisfied) await raiseTask(asSystem(c), { kind: 'audit_request', title: `Audit request ${r.number} needs more`, detail: why, entity: 'audit_request', entityId: id, role: 'finance_manager', due: addDays(c.today, 3) });
  });
}

// Sampling ---------------------------------------------------------------------------------------

export const POPULATIONS = { purchases: 'Purchase invoices', payments: 'Supplier payments', sales: 'Sales invoices', manual: 'Manual journals', pay: 'Payslips' } as const;
export type Population = keyof typeof POPULATIONS;
/** What this person can sample here. */
export const populations = (ctx: Ctx): [Population, string][] => (Object.entries(POPULATIONS) as [Population, string][]).filter(([k]) => k !== 'pay' || seesPay(ctx));
export interface SampleItem { id: string; type: string; number: string; party: string; date: Day; amount: number; complete: boolean | null; gaps: string[]; href: string }
export interface Sample { population: Population; from: Day; to: Day; method: 'largest' | 'random'; seed: number; size: number; count: number; value: number; covered: number; items: SampleItem[] }

/** mulberry32. The seed is shown with the sample, so the same selection can be drawn again by anyone. */
function random(seed: number) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
export interface SampleChoice { population: Population; from: Day; to: Day; method: 'largest' | 'random'; size: number; seed: number }
/** Reads a choice from a web address. Whatever is missing gets a sensible answer, so the first view already shows a sample. */
export function sampleChoice(ctx: Ctx, q: Record<string, string | undefined>): SampleChoice {
  const whole = (v: string | undefined, none: number) => (v?.trim() ? Number(v) : none);
  return {
    population: populations(ctx).find(([k]) => k === q.of)?.[0] ?? 'purchases', method: q.by === 'random' ? 'random' : 'largest',
    from: q.from?.trim() || yearOf(ctx, ctx.today).start, to: q.to?.trim() || ctx.today, size: whole(q.size, 10), seed: whole(q.seed, Number(ctx.today.replaceAll('-', ''))),
  };
}
export async function sample(ctx: Ctx, s: SampleChoice): Promise<Sample> {
  need(ctx, 'audit.view');
  if (!populations(ctx).some(([k]) => k === s.population)) throw new UserError('Choose what to sample.');
  if (!isDay(s.from) || !isDay(s.to) || s.to < s.from) throw new UserError('Choose a valid date range.');
  if (!Number.isInteger(s.size) || s.size < 1 || s.size > 100) throw new UserError('Choose between 1 and 100 items.');
  if (!Number.isInteger(s.seed) || s.seed < 0) throw new UserError('The starting number needs to be a whole number.');
  const sql = {
    purchases: "select i.id, 'ap_invoice' as type, i.supplier_ref as number, s.name as party, i.invoice_date as date, i.gross as amount, '/payables/' || i.id as href from ap_invoices i join suppliers s on s.id = i.supplier_id where i.org_id = $1 and i.status in ('posted','paid') and not i.opening and i.kind = 'invoice' and i.invoice_date between $2 and $3",
    payments: "select p.id, 'payment' as type, p.number, s.name as party, p.date, p.amount, '/trail/payment/' || p.id as href from payments p join suppliers s on s.id = p.supplier_id where p.org_id = $1 and p.date between $2 and $3",
    sales: "select i.id, 'ar_invoice' as type, i.number, c.name as party, i.invoice_date as date, i.gross as amount, '/receivables/' || i.id as href from ar_invoices i join customers c on c.id = i.customer_id where i.org_id = $1 and i.status <> 'draft' and not i.opening and i.kind = 'invoice' and i.invoice_date between $2 and $3",
    manual: "select j.id, 'journal' as type, j.number, j.description as party, j.date, (select sum(debit) from journal_lines where journal_id = j.id)::bigint as amount, '/ledger/journals/' || j.id as href from journals j where j.org_id = $1 and j.source = 'manual' and j.status = 'posted' and j.date between $2 and $3",
    pay: "select s.id, 'payslip' as type, r.number || ' ' || e.number as number, e.first_names || ' ' || e.last_name as party, r.pay_day as date, s.gross as amount, '/payroll/slips/' || s.id as href from payslips s join pay_runs r on r.id = s.run_id join employees e on e.id = s.employee_id where s.org_id = $1 and r.status in ('approved','paid') and s.gross <> 0 and r.pay_day between $2 and $3",
  }[s.population];
  // A fixed order first, so the seed alone decides what is chosen.
  const all = await ctx.db.q<SampleItem>(`select * from (${sql}) x order by number, id`, [ctx.org.id, s.from, s.to]);
  const rnd = random(s.seed);
  const pick = s.method === 'largest' ? [...all].sort((a, b) => b.amount - a.amount || (a.number < b.number ? -1 : 1)) : all.map((x) => ({ x, r: rnd() })).sort((a, b) => a.r - b.r).map((y) => y.x);
  const items = pick.slice(0, s.size);
  for (const i of items) {
    if (i.type === 'journal') {
      const j = await one(ctx, 'select created_by, posted_by from journals where id = $1', [i.id]);
      i.gaps = j.posted_by && j.posted_by !== j.created_by ? [] : ['Prepared and approved by the same person']; i.complete = !i.gaps.length; continue;
    }
    const t = await trail(ctx, i.type, i.id);
    i.gaps = t.evidence.filter((e) => !e.ok).map((e) => e.what); i.complete = !i.gaps.length;
  }
  const v = (xs: SampleItem[]) => xs.reduce((a, x) => a + x.amount, 0);
  return { ...s, count: all.length, value: v(all), covered: v(items), items };
}

// Evidence ---------------------------------------------------------------------------------------

interface Gathered { title: string; files: { name: string; data: string | Uint8Array }[]; docs: { id: string; name: string; size: number }[] }
/** Everything held about one record. A journal that stands alone has no trail, so its own entries are the evidence. */
async function gather(ctx: Ctx, type: string, id: string): Promise<Gathered> {
  const t = await trail(ctx, type, id).catch((e) => { if (e instanceof UserError && type === 'journal') return null; throw e; });
  if (!t) return lone(ctx, id);
  const docs = [...new Map(t.slips.flatMap((s) => s.docs.map((d) => [d.id, { id: d.id, name: `${s.title} ${d.filename}` }] as const))).values()];
  return { title: `${t.title} ${t.party}`, docs: await sized(ctx, docs), files: [
    { name: 'Summary.txt', data: `${ctx.org.name}\nEvidence prepared by NewBooks on ${showDate(ctx.today)}\n\n${summary(t)}\n\nChecks\n${t.evidence.map((e) => `${e.ok ? 'Yes' : 'No '}  ${e.what}: ${e.detail}`).join('\n')}\n` },
    { name: 'Records.csv', data: toCsv([['Stage', 'Number', 'Date', 'Amount', 'Who', 'Ledger entry', 'Detail'], ...t.slips.filter((s) => s.entity).map((s) => [s.title, s.number, s.date, s.amount === null ? null : s.amount / 100, s.who, s.journal?.number, s.lines.join('; ')])]) },
    { name: 'History.csv', data: history(t.events) },
    ...await payFiles(ctx, type, id, t),
  ] };
}
const history = (events: Trail['events']): string => toCsv([['When', 'Who', 'Action', 'What happened'], ...events.map((e) => [e.at, e.actor_name, e.action, e.summary])]);
async function lone(ctx: Ctx, id: string): Promise<Gathered> {
  const j = await one(ctx, 'select j.*, u.name as prepared, w.name as approved from journals j left join users u on u.id = j.created_by left join users w on w.id = j.posted_by where j.org_id = $1 and j.id = $2', [ctx.org.id, id]);
  const [lines, events, docs] = await Promise.all([
    ctx.db.q('select l.*, a.code, a.name as account, d.name as department from journal_lines l join accounts a on a.id = l.account_id left join departments d on d.id = l.department_id where l.org_id = $1 and l.journal_id = $2 order by l.line_no', [ctx.org.id, id]),
    eventsFor(ctx, [id]), docsFor(ctx, 'journal', id),
  ]);
  return { title: `${j.number} ${j.description}`, docs: docs.map((d) => ({ id: d.id, name: d.filename, size: d.size })), files: [
    { name: 'Summary.txt', data: `${ctx.org.name}\nEvidence prepared by NewBooks on ${showDate(ctx.today)}\n\n${j.number}: ${j.description}\nDated ${showDate(j.date)}, ${j.status}\nPrepared by ${j.prepared ?? 'NewBooks'}\nApproved by ${j.approved ?? 'NewBooks'}\nFiles attached: ${docs.length}\n` },
    { name: 'Entries.csv', data: toCsv([['Account', 'Name', 'Department', 'Description', 'Debit', 'Credit'], ...lines.map((l) => [l.code, l.account, l.department, l.description, l.debit / 100, l.credit / 100])]) },
    { name: 'History.csv', data: history(events) },
  ] };
}
async function sized(ctx: Ctx, docs: { id: string; name: string }[]): Promise<Gathered['docs']> {
  if (!docs.length) return [];
  const sizes = new Map((await ctx.db.q<{ id: string; size: number }>('select id, size from documents where org_id = $1 and id = any($2::uuid[])', [ctx.org.id, docs.map((d) => d.id)])).map((d) => [d.id, d.size]));
  return docs.map((d) => ({ ...d, size: sizes.get(d.id) ?? 0 }));
}
/** The files themselves, read one at a time so a large pack never holds two copies. */
async function withFiles(ctx: Ctx, g: Gathered, folder = ''): Promise<{ name: string; data: Uint8Array | string }[]> {
  const out: { name: string; data: Uint8Array | string }[] = g.files.map((f) => ({ ...f, name: folder + f.name }));
  for (const d of g.docs) { const [r] = await ctx.db.q<{ content: Uint8Array }>('select content from documents where org_id = $1 and id = $2', [ctx.org.id, d.id]); if (r) out.push({ name: `${folder}Documents/${d.name}`, data: r.content }); }
  return out;
}
const named = (s: string): string => `${s.replace(/[^\w .-]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80)}.zip`;

/** One download with the trail, the approvals, the audit log and every attached document. */
export async function evidencePack(ctx: Ctx, type: string, id: string): Promise<{ name: string; data: Buffer }> {
  need(ctx, 'audit.view');
  const g = await gather(ctx, type, id), files = await withFiles(ctx, g);
  await audit(ctx, type, id, 'evidence_pack', `Evidence downloaded by ${ctx.userName}`);
  return { name: named(`Evidence ${g.title}`), data: zip(files) };
}

/** A download stays small enough to open. Anything larger is better asked for in two halves. */
const MOST = 150e6;
/** The evidence for every item in a sample, a folder each, with the selection itself on top. */
export async function samplePack(ctx: Ctx, choice: SampleChoice): Promise<{ name: string; data: Buffer }> {
  const s = await sample(ctx, choice);
  if (!s.items.length) throw new UserError('Nothing was recorded between these dates, so there is no evidence to download.');
  const all: { g: Gathered; folder: string; item: SampleItem }[] = [];
  for (const [i, item] of s.items.entries()) all.push({ item, g: await gather(ctx, item.type, item.id), folder: `${String(i + 1).padStart(3, '0')} ${item.number.replace(/[/\\]+/g, '-')} ${item.party.replace(/[/\\]+/g, '-')}`.slice(0, 70).trim() + '/' });
  const size = all.reduce((a, x) => a + x.g.docs.reduce((b, d) => b + d.size, 0), 0);
  if (size > MOST) throw new UserError(`The files for these ${all.length} items come to ${Math.round(size / 1e6)} MB. Choose a smaller sample, or shorter dates.`);
  const files: { name: string; data: Uint8Array | string }[] = [
    { name: 'Sample.csv', data: toCsv([['Item', 'Reference', s.population === 'manual' ? 'Description' : 'Party', 'Date', 'Amount', 'Evidence', 'What is missing'], ...s.items.map((x, i) => [i + 1, x.number, x.party, x.date, x.amount / 100, x.complete ? 'Complete' : 'Not complete', x.gaps.join('; ')])]) },
    { name: 'How it was selected.txt', data: `${ctx.org.name}\nSelected by ${ctx.userName} on ${showDate(ctx.today)}\n\n${howSelected(s)}\n` },
  ];
  for (const x of all) files.push(...await withFiles(ctx, x.g, x.folder));
  await inTx(ctx, async (c) => { for (const x of all) await audit(c, x.item.type, x.item.id, 'evidence_pack', `Evidence downloaded by ${ctx.userName}, as part of a sample`); });
  return { name: named(`Sample of ${POPULATIONS[s.population].toLowerCase()} ${s.from} to ${s.to}`), data: zip(files) };
}
/** Enough for someone else to draw the same sample and check it. */
export const howSelected = (s: Sample): string => `${s.items.length} of ${s.count} ${POPULATIONS[s.population].toLowerCase()} dated ${showDate(s.from)} to ${showDate(s.to)}, worth ${money(s.covered)} of ${money(s.value)}. ${s.method === 'largest' ? 'They are the largest by value.' : `They were chosen at random from the number ${s.seed}. The same dates, number of items and starting number always choose the same items.`}`;
