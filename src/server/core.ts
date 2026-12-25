import type { Ctx, Role } from './context';
import { UserError } from './context';
import { type Day, showDate } from '@/lib/dates';

/** Exactly one row, or a clear message. Always scoped by the caller's SQL to ctx.org.id. */
export async function one<T = any>(ctx: Ctx, sql: string, params: unknown[], missing = 'That record was not found.'): Promise<T> {
  const r = await ctx.db.q<T>(sql, params);
  if (!r.length) throw new UserError(missing);
  return r[0];
}
export const maybe = async <T = any>(ctx: Ctx, sql: string, params: unknown[]): Promise<T | null> => (await ctx.db.q<T>(sql, params))[0] ?? null;

const PREFIX = { journal: 'JNL', requisition: 'REQ', po: 'PO', grn: 'GRN', ap: 'PIN', run: 'RUN', payment: 'PAY', ar: 'INV', arcn: 'CRN', receipt: 'REC', transfer: 'VIR', contract: 'CON', asset: 'FA', audit: 'AUD', bursary: 'BUR' } as const;
/** Gap-free numbering: the counter row is locked until the transaction that used the number commits. */
export async function nextNumber(ctx: Ctx, key: keyof typeof PREFIX): Promise<string> {
  const [r] = await ctx.db.q<{ value: number }>(
    'insert into counters (org_id, key, value) values ($1,$2,1) on conflict (org_id, key) do update set value = counters.value + 1 returning value', [ctx.org.id, key]);
  return `${PREFIX[key]}-${String(r.value).padStart(5, '0')}`;
}

export async function audit(ctx: Ctx, entity: string, id: string | null, action: string, summary: string, detail: object = {}): Promise<void> {
  await ctx.db.q('insert into audit_log (org_id, user_id, actor, actor_name, entity_type, entity_id, action, summary, detail) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)',
    [ctx.org.id, ctx.userId, ctx.system ? 'system' : 'user', ctx.system ? 'NewBooks' : ctx.userName, entity, id, action, summary, JSON.stringify(detail)]);
}

/**
 * How long each automated step would take a person, in seconds. These are assumptions, shown to the
 * user wherever the total is shown, and an organisation can replace any of them in its settings.
 */
export const EFFORT: Record<string, { label: string; seconds: number }> = {
  budget_check: { label: 'Budget checked and coding suggested on a requisition', seconds: 240 },
  po_raised: { label: 'Purchase order raised from an approved requisition', seconds: 300 },
  receipt_request: { label: 'Receiver asked to confirm a delivery', seconds: 180 },
  accrual: { label: 'Goods-received accrual posted', seconds: 300 },
  invoice_read: { label: 'Invoice read and coded', seconds: 240 },
  invoice_match: { label: 'Invoice matched line by line', seconds: 300 },
  invoice_post: { label: 'Matched invoice posted', seconds: 120 },
  enquiry_reply: { label: 'Reply to a supplier prepared', seconds: 420 },
  reminder: { label: 'Colleague reminded about outstanding work', seconds: 180 },
  payment_select: { label: 'Invoice selected for a payment run', seconds: 60 },
  remittance: { label: 'Remittance advice prepared', seconds: 150 },
  bank_match: { label: 'Bank line matched', seconds: 75 },
  chase: { label: 'Customer chased for payment', seconds: 300 },
  depreciation: { label: 'Monthly depreciation calculated for an asset', seconds: 60 },
  notice_alert: { label: 'Contract notice date raised', seconds: 300 },
  evidence: { label: 'Audit evidence gathered for a transaction', seconds: 1200 },
  pack: { label: 'Management pack prepared', seconds: 14400 },
};
export async function automated(ctx: Ctx, kind: keyof typeof EFFORT, entity: string, id: string | null): Promise<void> {
  const own = Number(ctx.org.settings?.effort?.[kind]);
  const seconds = Number.isFinite(own) && own >= 0 ? Math.round(own) : EFFORT[kind].seconds;
  await ctx.db.q('insert into automation_log (org_id, on_date, kind, entity_type, entity_id, seconds_saved) values ($1,$2,$3,$4,$5,$6)', [ctx.org.id, ctx.today, kind, entity, id, seconds]);
}

export interface NewTask { kind: string; title: string; detail?: string; entity: string; entityId: string; assignee?: string | null; role?: Role | null; due?: Day | null; high?: boolean }
/** One open task per kind and record. Raising it again refreshes the wording instead of duplicating it. */
export async function raiseTask(ctx: Ctx, t: NewTask): Promise<void> {
  // Work given to somebody who has left would never be seen, so it goes to whoever has the role.
  const who = t.assignee && (await maybe(ctx, 'select 1 from memberships where org_id = $1 and user_id = $2 and active', [ctx.org.id, t.assignee])) ? t.assignee : null;
  await ctx.db.q(
    `insert into tasks (org_id, kind, title, detail, entity_type, entity_id, assignee_id, assignee_role, due_on, priority, created_on)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
     on conflict (org_id, kind, entity_id) where status = 'open'
     do update set title = excluded.title, detail = excluded.detail, assignee_id = excluded.assignee_id, assignee_role = excluded.assignee_role, priority = excluded.priority`,
    [ctx.org.id, t.kind, t.title, t.detail ?? null, t.entity, t.entityId, who, who ? null : t.role ?? 'finance_manager', t.due ?? null, t.high ? 'high' : 'normal', ctx.today]);
}
export async function finishTasks(ctx: Ctx, kind: string | string[], entityId: string, how: 'done' | 'cancelled' = 'done'): Promise<number> {
  const r = await ctx.db.q('update tasks set status = $4, done_at = nb_now(), done_by = $5 where org_id = $1 and kind = any($2::text[]) and entity_id = $3 and status = \'open\' returning id',
    [ctx.org.id, Array.isArray(kind) ? kind : [kind], entityId, how, ctx.system ? null : ctx.userId]);
  return r.length;
}

/** Reminds the person who has the work, by email as well as on their list, and records that it was done. */
export async function remind(ctx: Ctx, taskId: string, why?: string): Promise<{ reminders: number; name: string } | null> {
  const [t] = await ctx.db.q("select t.*, u.name, u.email from tasks t join users u on u.id = t.assignee_id where t.org_id = $1 and t.id = $2 and t.status = 'open'", [ctx.org.id, taskId]);
  if (!t) return null;
  await ctx.db.q('update tasks set reminders = reminders + 1, last_reminded = $2 where id = $1', [t.id, ctx.today]);
  await sendMessage(ctx, { kind: 'reminder', to: t.email, status: 'queued', entity: t.entity_type, entityId: t.entity_id, subject: t.title, body: `${t.name},\n\n${t.detail ?? t.title}\n\n${why ? `${why} ` : ''}${t.due_on && t.due_on < ctx.today ? `This was due on ${showDate(t.due_on)}. ` : ''}Please open NewBooks to complete it.\n\n${ctx.org.name}` });
  await audit(ctx, t.entity_type, t.entity_id, 'reminded', `${t.name} reminded: ${t.title}${why ? ` ${why}` : ''}`);
  await automated(ctx, 'reminder', t.entity_type, t.entity_id);
  return { reminders: t.reminders + 1, name: t.name };
}

export interface NewMessage { kind: string; to: string | null; subject: string; body: string; status: 'draft' | 'queued'; entity?: string; entityId?: string; supplierId?: string; customerId?: string; replyTo?: string }
export async function sendMessage(ctx: Ctx, m: NewMessage): Promise<string> {
  const [r] = await ctx.db.q<{ id: string }>(
    `insert into messages (org_id, direction, kind, to_addr, subject, body, status, entity_type, entity_id, supplier_id, customer_id, in_reply_to, prepared_by, on_date)
     values ($1,'out',$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) returning id`,
    [ctx.org.id, m.kind, m.to, m.subject, m.body, m.to ? m.status : 'draft', m.entity ?? null, m.entityId ?? null, m.supplierId ?? null, m.customerId ?? null, m.replyTo ?? null, ctx.system ? 'system' : 'user', ctx.today]);
  return r.id;
}
