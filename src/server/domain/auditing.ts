import { Ctx, UserError, asSystem, inTx, need } from '../context';
import { audit, automated, finishTasks, nextNumber, one, raiseTask } from '../core';
import { trail, Trail } from './trail';
import { addDays, Day, isDay, showDate } from '@/lib/dates';
import { money } from '@/lib/money';
import { zip } from '@/lib/zip';
import { toCsv } from '@/lib/csv';

export interface AuditRequest { id: string; number: string; title: string; detail: string | null; entity_type: string | null; entity_id: string | null; date: Day; status: 'open' | 'answered' | 'closed'; response: string | null; requested_by: string; requester: string; answerer: string | null }
export const auditRequests = (ctx: Ctx): Promise<AuditRequest[]> => ctx.db.q<AuditRequest>("select r.*, u.name as requester, a.name as answerer from audit_requests r left join users u on u.id = r.requested_by left join users a on a.id = r.answered_by where r.org_id = $1 order by (r.status = 'open') desc, r.number desc", [ctx.org.id]);

/** Accepts a reference anyone would use: PIN-00012, a supplier's invoice number, PO-00004, PAY-00001 or INV-00007. */
export async function findRecord(ctx: Ctx, ref: string): Promise<{ type: string; id: string; label: string } | null> {
  const r = ref.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (r.length < 3) return null;
  const norm = (c: string) => `upper(regexp_replace(${c}, '[^A-Za-z0-9]', '', 'g')) = $2`;
  const [hit] = await ctx.db.q<{ type: string; id: string; label: string }>(
    `select * from (select 'ap_invoice' as type, i.id, s.name || ' ' || i.supplier_ref as label from ap_invoices i join suppliers s on s.id = i.supplier_id where i.org_id = $1 and i.status <> 'rejected' and (${norm('i.supplier_ref')} or ${norm('i.number')})
      union all select 'po', id, number from purchase_orders where org_id = $1 and ${norm('number')} union all select 'requisition', id, number from requisitions where org_id = $1 and ${norm('number')}
      union all select 'payment', id, number from payments where org_id = $1 and ${norm('number')} union all select 'ar_invoice', id, number from ar_invoices where org_id = $1 and ${norm('number')}
      union all select 'journal', id, number from journals where org_id = $1 and ${norm('number')}) x limit 1`, [ctx.org.id, r]);
  return hit ?? null;
}
export async function createRequest(ctx: Ctx, r: { title: string; detail?: string; reference?: string }): Promise<string> {
  need(ctx, 'audit.request');
  if (!r.title.trim()) throw new UserError('Say what you need.');
  const about = r.reference?.trim() ? await findRecord(ctx, r.reference) : null;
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
  return `${t.title}, ${t.party}\n\n${rows.join('\n')}\n\n${gaps.length ? `Not yet available: ${gaps.map((g) => `${g.what.charAt(0).toLowerCase()}${g.what.slice(1)} (${g.detail})`).join('; ')}.` : 'Every document and approval is present.'}`;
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

export const POPULATIONS = { purchases: 'Purchase invoices', payments: 'Supplier payments', sales: 'Sales invoices', manual: 'Manual journals' } as const;
export type Population = keyof typeof POPULATIONS;
export interface SampleItem { id: string; type: string; number: string; party: string; date: Day; amount: number; complete: boolean | null; gaps: string[]; href: string }
export interface Sample { population: Population; from: Day; to: Day; method: 'largest' | 'random'; seed: number; size: number; count: number; value: number; covered: number; items: SampleItem[] }

/** mulberry32. The seed is shown with the sample, so the same selection can be drawn again by anyone. */
function random(seed: number) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
export async function sample(ctx: Ctx, s: { population: Population; from: Day; to: Day; method: 'largest' | 'random'; size: number; seed: number }): Promise<Sample> {
  need(ctx, 'audit.view');
  if (!(s.population in POPULATIONS)) throw new UserError('Choose what to sample.');
  if (!isDay(s.from) || !isDay(s.to) || s.to < s.from) throw new UserError('Choose a valid date range.');
  if (!Number.isInteger(s.size) || s.size < 1 || s.size > 100) throw new UserError('Choose between 1 and 100 items.');
  const sql = {
    purchases: "select i.id, 'ap_invoice' as type, i.supplier_ref as number, s.name as party, i.invoice_date as date, i.gross as amount, '/payables/' || i.id as href from ap_invoices i join suppliers s on s.id = i.supplier_id where i.org_id = $1 and i.status in ('posted','paid') and not i.opening and i.kind = 'invoice' and i.invoice_date between $2 and $3",
    payments: "select p.id, 'payment' as type, p.number, s.name as party, p.date, p.amount, '/trail/payment/' || p.id as href from payments p join suppliers s on s.id = p.supplier_id where p.org_id = $1 and p.date between $2 and $3",
    sales: "select i.id, 'ar_invoice' as type, i.number, c.name as party, i.invoice_date as date, i.gross as amount, '/receivables/' || i.id as href from ar_invoices i join customers c on c.id = i.customer_id where i.org_id = $1 and i.status <> 'draft' and not i.opening and i.kind = 'invoice' and i.invoice_date between $2 and $3",
    manual: "select j.id, 'journal' as type, j.number, j.description as party, j.date, (select sum(debit) from journal_lines where journal_id = j.id)::bigint as amount, '/ledger/journals/' || j.id as href from journals j where j.org_id = $1 and j.source = 'manual' and j.status = 'posted' and j.date between $2 and $3",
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

/** One download with the trail, the approvals, the audit log and every attached document. */
export async function evidencePack(ctx: Ctx, type: string, id: string): Promise<{ name: string; data: Buffer }> {
  need(ctx, 'audit.view');
  const t = await trail(ctx, type, id);
  const files: { name: string; data: Uint8Array | string }[] = [
    { name: 'Summary.txt', data: `${ctx.org.name}\nEvidence pack prepared by NewBooks on ${showDate(ctx.today)}\n\n${summary(t)}\n\nChecks\n${t.evidence.map((e) => `${e.ok ? 'Yes' : 'No '}  ${e.what}: ${e.detail}`).join('\n')}\n` },
    { name: 'Records.csv', data: toCsv([['Stage', 'Number', 'Date', 'Amount', 'Who', 'Ledger entry', 'Detail'], ...t.slips.filter((s) => s.entity).map((s) => [s.title, s.number, s.date, s.amount === null ? null : s.amount / 100, s.who, s.journal?.number, s.lines.join('; ')])]) },
    { name: 'History.csv', data: toCsv([['When', 'Who', 'Action', 'What happened'], ...t.events.map((e) => [e.at, e.actor_name, e.action, e.summary])]) },
  ];
  const docs = [...new Map(t.slips.flatMap((s) => s.docs.map((d) => [d.id, { d, stage: s.title }] as const))).values()];
  for (const { d, stage } of docs) { const [r] = await ctx.db.q<{ content: Uint8Array }>('select content from documents where org_id = $1 and id = $2', [ctx.org.id, d.id]); files.push({ name: `Documents/${stage} ${d.filename}`, data: r.content }); }
  await audit(ctx, type, id, 'evidence_pack', `Evidence pack downloaded by ${ctx.userName}`);
  return { name: `Evidence ${t.title} ${t.party}`.replace(/[^\w .-]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) + '.zip', data: zip(files) };
}
