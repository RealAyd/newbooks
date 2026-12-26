import type { Ctx, Org, Permission, Role } from './context';
import { LookAgain, ROLES, UserError, allowed, asSystem, byOnePerson, can } from './context';
import { type Day, dayOf, showDate } from '@/lib/dates';

/** Exactly one row, or a clear message. Always scoped by the caller's SQL to ctx.org.id. */
export async function one<T = any>(ctx: Ctx, sql: string, params: unknown[], missing = 'That record was not found.'): Promise<T> {
  const r = await ctx.db.q<T>(sql, params);
  if (!r.length) throw new UserError(missing);
  return r[0];
}
export const maybe = async <T = any>(ctx: Ctx, sql: string, params: unknown[]): Promise<T | null> => (await ctx.db.q<T>(sql, params))[0] ?? null;

const PREFIX = { journal: 'JNL', requisition: 'REQ', po: 'PO', grn: 'GRN', ap: 'PIN', run: 'RUN', payment: 'PAY', ar: 'INV', arcn: 'CRN', receipt: 'REC', refund: 'RFD', transfer: 'VIR', contract: 'CON', asset: 'FA', audit: 'AUD', bursary: 'BUR', payroll: 'PYR', person: 'EMP', count: 'CNT' } as const;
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

/** Writes many rows at once. `cols` gives each column its type in the database. */
export async function insertAll(ctx: Ctx, table: string, cols: Record<string, string>, rows: Record<string, unknown>[]): Promise<void> {
  const names = Object.keys(cols).join(', ');
  if (rows.length) await ctx.db.q(`insert into ${table} (org_id, ${names}) select $1, ${names} from jsonb_to_recordset($2::jsonb) as x(${Object.entries(cols).map(([k, t]) => `${k} ${t}`).join(', ')})`, [ctx.org.id, JSON.stringify(rows)]);
}

/**
 * How long each automated step would take a person, in seconds. These are assumptions, shown to the
 * user wherever the total is shown, and an organisation can replace any of them in its settings.
 */
export const EFFORT: Record<string, { label: string; seconds: number }> = {
  budget_check: { label: 'Budget checked and coding suggested on a requisition', seconds: 240 },
  quote_request: { label: 'Supplier asked for a quote', seconds: 240 },
  quote_read: { label: 'Quote filed and its price entered', seconds: 180 },
  po_raised: { label: 'Purchase order raised from an approved requisition', seconds: 300 },
  receipt_request: { label: 'Receiver asked to confirm a delivery', seconds: 180 },
  accrual: { label: 'Goods-received accrual posted', seconds: 300 },
  invoice_read: { label: 'Invoice read and coded', seconds: 240 },
  invoice_match: { label: 'Invoice matched line by line', seconds: 300 },
  invoice_post: { label: 'Matched invoice posted', seconds: 120 },
  enquiry_reply: { label: 'Reply to a supplier prepared', seconds: 420 },
  about_bill: { label: 'Message to a supplier about a problem with an invoice drafted', seconds: 240 },
  reminder: { label: 'Colleague reminded about outstanding work', seconds: 180 },
  payment_select: { label: 'Invoice selected for a payment run', seconds: 60 },
  remittance: { label: 'Remittance advice prepared', seconds: 150 },
  bank_fetch: { label: 'Bank lines brought in from the bank', seconds: 300 },
  bank_match: { label: 'Bank line matched', seconds: 75 },
  chase: { label: 'Customer chased for payment', seconds: 300 },
  depreciation: { label: 'Monthly depreciation calculated for an asset', seconds: 60 },
  advance: { label: 'Cost or income in advance shared out for a month', seconds: 120 },
  notice_alert: { label: 'Contract notice date raised', seconds: 300 },
  payslip: { label: 'Pay worked out for one person', seconds: 360 },
  pay_posted: { label: 'Payroll posted to the ledger', seconds: 1200 },
  enrolled: { label: 'Somebody assessed and enrolled in the pension', seconds: 900 },
  pay_paper: { label: 'Payslip, P45, P60 or pension letter sent to somebody', seconds: 90 },
  person_in: { label: 'Person brought into payroll from a file', seconds: 480 },
  vat_filed: { label: 'VAT return sent to HMRC', seconds: 900 },
  pay_reported: { label: 'Report about pay made and sent to HMRC', seconds: 900 },
  yearly_accounts: { label: 'Yearly accounts made from the ledger', seconds: 14400 },
  tax_return: { label: 'Corporation tax worked out and the return filled in', seconds: 10800 },
  evidence: { label: 'Audit evidence gathered for a transaction', seconds: 1200 },
  pack: { label: 'Management pack prepared', seconds: 14400 },
};
export async function automated(ctx: Ctx, kind: keyof typeof EFFORT, entity: string, id: string | null): Promise<void> {
  const own = Number(ctx.org.settings?.effort?.[kind]);
  const seconds = Number.isFinite(own) && own >= 0 ? Math.round(own) : EFFORT[kind].seconds;
  await ctx.db.q('insert into automation_log (org_id, on_date, kind, entity_type, entity_id, seconds_saved) values ($1,$2,$3,$4,$5,$6)', [ctx.org.id, ctx.today, kind, entity, id, seconds]);
}

/** Who does a role's work when nobody who has that role can, nearest first. */
const STAND_IN: Partial<Record<Role, Role[]>> = {
  finance_assistant: ['management_accountant', 'finance_manager', 'finance_director'], management_accountant: ['finance_manager', 'finance_director'],
  finance_manager: ['finance_director', 'ceo'], finance_director: ['ceo', 'finance_manager'],
};
/** What someone has to be allowed to do before it is any use giving them this kind of work. */
const NEEDS: Record<string, Permission> = {
  approve_requisition: 'req.approve', approve_invoice: 'ap.override', price_query: 'ap.override', approve_run: 'pay.approve', pay_run: 'pay.prepare', verify_bank: 'suppliers.bank',
  credit_due: 'ap.process', approve_journal: 'journal.approve', approve_budget: 'budget.approve', approve_transfer: 'budget.approve', approve_bursary: 'education.approve',
  check_pay: 'payroll.run', approve_pay: 'payroll.approve', pay_people: 'payroll.run', pay_owed: 'payroll.run', pay_rates: 'payroll.run', pension_duty: 'payroll.run', give_p45: 'payroll.run', give_p60: 'payroll.run', order_left: 'payroll.run', give_ssp1: 'payroll.run', tell_hmrc: 'payroll.run', tell_hmrc_month: 'payroll.run',
  finish_vat: 'tax.edit', file_vat: 'tax.file', start_yearly: 'tax.edit', finish_yearly: 'tax.file', send_return: 'tax.file', send_accounts: 'tax.file', agree_again: 'settings.manage', place_feed: 'settings.manage', feed_failing: 'settings.manage', feed_differs: 'bank.process', feed_gap: 'bank.process', need_rates: 'journal.draft', reorder: 'stock.edit', post_count: 'stock.adjust',
};
type Out = (string | null | undefined)[];
const rolesHeld = async (ctx: Ctx, not: Out = []): Promise<Set<Role>> => new Set((await ctx.db.q<{ role: Role }>('select distinct role from memberships where org_id = $1 and active and not user_id = any($2::uuid[])', [ctx.org.id, not.filter(Boolean)])).map((m) => m.role));
/** The role that takes on some work: the one it is meant for, or the nearest that somebody else has. Null when nobody can. */
export async function roleFor(ctx: Ctx, role: Role, not: Out = [], needs?: Permission): Promise<Role | null> {
  const held = await rolesHeld(ctx, not);
  return [role, ...(STAND_IN[role] ?? [])].find((r) => held.has(r) && (!needs || can(r, needs))) ?? null;
}
/** The same, as part of a sentence: "the finance manager", or "the finance director" where there isn't one. */
export const whose = async (ctx: Ctx, role: Role, needs?: Permission): Promise<string> => `the ${ROLES[(await roleFor(ctx, role, [], needs)) ?? role].toLowerCase()}`;
/** The roles whose work comes to this person: their own, and any that nobody has. In a small organisation one person may have all of it. */
export async function rolesOf(ctx: Ctx): Promise<Role[]> {
  const held = await rolesHeld(ctx);
  return [ctx.role, ...(Object.keys(STAND_IN) as Role[]).filter((r) => !held.has(r) && STAND_IN[r]!.find((x) => held.has(x)) === ctx.role)];
}

/** A reason names both steps, "You entered these, so someone else needs to check them.", so the same words serve when one person does both. */
const STEPS = /^You (.+), so someone else needs to (.+)\.$/;
export interface Second { ok: boolean; /** They prepared it too, and that is recorded. */ both: boolean; why: string }
/** Whoever prepared something can't approve it, unless one person runs everything here, has said so in Settings, and nobody else could. */
export async function second(ctx: Ctx, p: Permission, by: string | null | undefined, why: string): Promise<Second> {
  if (!by || by !== ctx.userId) return { ok: true, both: false, why: '' };
  if ([...(await rolesHeld(ctx, [by]))].some((r) => can(r, p))) return { ok: false, both: false, why };
  if (byOnePerson(ctx.org)) return { ok: true, both: true, why: why.replace(STEPS, 'You $1. Nobody else here can $2, so it is recorded that you did both.') };
  return { ok: false, both: false, why: `${why} Nobody else here can. ${can(ctx.role, 'settings.manage') ? 'Add someone in Settings, or say there that you run everything by yourself.' : 'Ask whoever manages settings to add someone.'}` };
}
/** The same rule for the change itself. Gives the words the audit trail adds when one person did both. */
export async function signOff(ctx: Ctx, p: Permission, by: string | null | undefined, why: string): Promise<string> {
  const s = await second(ctx, p, by, why);
  if (!s.ok) throw new UserError(s.why);
  return s.both ? why.replace(STEPS, ' by the person who $1, because nobody else can $2') : '';
}

export interface NewTask { kind: string; title: string; detail?: string; entity: string; entityId: string; assignee?: string | null; role?: Role | null; due?: Day | null; high?: boolean; /** Whoever prepared it, when a second person has to look. */ not?: Out }
/** One open task per kind and record. Raising it again refreshes the wording instead of duplicating it. */
export async function raiseTask(ctx: Ctx, t: NewTask): Promise<void> {
  // Work given to somebody who has left would never be seen, so it goes to whoever has the role.
  const who = t.assignee && !t.not?.includes(t.assignee) && (await maybe(ctx, 'select 1 from memberships where org_id = $1 and user_id = $2 and active', [ctx.org.id, t.assignee])) ? t.assignee : null;
  const meant = t.role ?? 'finance_manager', needs = NEEDS[t.kind];
  const role = who ? null : (await roleFor(ctx, meant, t.not, needs)) ?? (await roleFor(ctx, meant, [], needs)) ?? meant;
  await ctx.db.q(
    `insert into tasks (org_id, kind, title, detail, entity_type, entity_id, assignee_id, assignee_role, due_on, priority, created_on)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
     on conflict (org_id, kind, entity_id) where status = 'open'
     do update set title = excluded.title, detail = excluded.detail, assignee_id = excluded.assignee_id, assignee_role = excluded.assignee_role, priority = excluded.priority`,
    [ctx.org.id, t.kind, t.title, t.detail ?? null, t.entity, t.entityId, who, role, t.due ?? null, t.high ? 'high' : 'normal', ctx.today]);
}
export async function finishTasks(ctx: Ctx, kind: string | string[], entityId: string, how: 'done' | 'cancelled' = 'done'): Promise<number> {
  const r = await ctx.db.q('update tasks set status = $4, done_at = nb_now(), done_by = $5 where org_id = $1 and kind = any($2::text[]) and entity_id = $3 and status = \'open\' returning id',
    [ctx.org.id, Array.isArray(kind) ? kind : [kind], entityId, how, ctx.system ? null : ctx.userId]);
  return r.length;
}

/** Tells whoever asked for something that the answer was no, and why. It stays on their list until they ask again or let it go. */
export async function turnedDown(ctx: Ctx, t: { entity: string; entityId: string; title: string; why: string; to: string | null | undefined }): Promise<void> {
  // Somebody who turned down their own knows already, and somebody who has left can't act on it.
  if (!t.to || t.to === ctx.userId || !(await maybe(ctx, 'select 1 from memberships where org_id = $1 and user_id = $2 and active', [ctx.org.id, t.to]))) return;
  await raiseTask(asSystem(ctx), { kind: 'turned_down', title: t.title, detail: `${ctx.userName}: ${t.why.trim()}`, entity: t.entity, entityId: t.entityId, assignee: t.to });
}
/** What to say to whoever turned it down: who can read their reason now, if anybody was there to tell. */
export async function heard(ctx: Ctx, entityId: string): Promise<string> {
  const t = await maybe<{ name: string }>(ctx, "select u.name from tasks t join users u on u.id = t.assignee_id where t.org_id = $1 and t.kind = 'turned_down' and t.entity_id = $2 and t.status = 'open'", [ctx.org.id, entityId]);
  return t ? `Your reason is on ${t.name}'s list of work.` : 'Your reason is kept with it.';
}
/** The papers somebody attached come too when they ask again. */
export const carryPapers = (ctx: Ctx, type: string, from: string, to: string): Promise<unknown> =>
  ctx.db.q('insert into document_links (org_id, document_id, entity_type, entity_id) select org_id, document_id, $4, $3 from document_links where org_id = $1 and entity_type = $4 and entity_id = $2 on conflict do nothing', [ctx.org.id, from, to, type]);
/** For something they won't be asking for again. */
export async function letGo(ctx: Ctx, entityId: string): Promise<void> {
  const r = await ctx.db.q("update tasks set status = 'cancelled', done_at = nb_now(), done_by = $3 where org_id = $1 and kind = 'turned_down' and entity_id = $2 and assignee_id = $3 and status = 'open' returning id", [ctx.org.id, entityId, ctx.userId]);
  if (!r.length) throw new UserError('That is no longer on your list.');
}

// Email. Something only counts as sent, chased or reminded when it had somewhere to go.

export const mailReady = (): boolean => !!process.env.SMTP_URL && !!process.env.MAIL_FROM;
/** The address that links in emails begin with, or null when NewBooks can't email one. That takes a mail server, and knowing its own address. */
export const linksFrom = (): string | null => (mailReady() && process.env.NEWBOOKS_URL) || null;
/** Organisations whose email never leaves NewBooks. What they send is only marked as sent. */
export const keepsMail = (org: Pick<Org, 'settings'>): boolean => !!(org.settings?.demo || org.settings?.trial);
export const canEmail = (org: Pick<Org, 'settings'>): boolean => keepsMail(org) || mailReady();
/** Why an email to somebody can't go, or null when it can. */
export const noEmail = (ctx: Ctx, name: string, to: string | null | undefined): string | null => (!canEmail(ctx.org) ? 'Email isn\'t connected' : to ? null : `${name} has no email address`);
/** An address that is added or corrected also reaches whatever hasn't gone yet. A reply still goes to whoever asked. */
export async function readdress(ctx: Ctx, whose: 'supplier_id' | 'customer_id', id: string, was: string | null, now: string | null): Promise<void> {
  if (was === now) return;
  await ctx.db.q(`update messages set to_addr = $3, status = case when $3::text is null then 'draft' else status end where org_id = $1 and ${whose} = $2 and direction = 'out' and kind <> 'enquiry_reply' and status in ('draft','queued','failed') and to_addr is not distinct from $4`, [ctx.org.id, id, now, was]);
}

/** Emails about somebody's pay. Only people who may see pay can read them, or deal with one that didn't go. */
export const PAY_MAIL = ['payslip', 'payslip_file', 'pay_form', 'pay_form_file'];
/** SQL: the work somebody may see on a list, where the table is called `t`. A task about pay can name a court order or somebody's illness. */
export const mayDo = (ctx: Ctx): string => (allowed(ctx, 'payroll.view') ? 'true' : `t.kind not in (${Object.keys(NEEDS).filter((k) => NEEDS[k].startsWith('payroll.')).map((k) => `'${k}'`).join(', ')})`);
/** The messages somebody may see, as a condition on the messages table under the name `m`. */
export const mayRead = (ctx: Ctx): string => (allowed(ctx, 'payroll.view') ? 'true' : `m.kind not in (${PAY_MAIL.map((k) => `'${k}'`).join(', ')})`);
/** An order or a payment that no longer stands. If the message about it hasn't gone, it never should. */
export async function unsend(ctx: Ctx, kind: string, entityId: string): Promise<void> {
  await ctx.db.q("update messages set status = 'discarded' where org_id = $1 and direction = 'out' and kind = $2 and entity_id = $3 and status in ('draft','queued','failed')", [ctx.org.id, kind, entityId]);
}

/** Emails the person who has the work, and records that it was done. Without email there is nothing to record, and it stays on their list. */
export async function remind(ctx: Ctx, taskId: string, why?: string): Promise<{ reminders: number; name: string } | null> {
  const [t] = await ctx.db.q("select t.*, u.name, u.email from tasks t join users u on u.id = t.assignee_id where t.org_id = $1 and t.id = $2 and t.status = 'open'", [ctx.org.id, taskId]);
  if (!t || noEmail(ctx, t.name, t.email)) return null;
  await ctx.db.q('update tasks set reminders = reminders + 1, last_reminded = $2 where id = $1', [t.id, ctx.today]);
  await sendMessage(ctx, { kind: 'reminder', to: t.email, status: 'queued', entity: t.entity_type, entityId: t.entity_id, subject: t.title, body: `${t.name},\n\n${t.detail ?? t.title}\n\n${why ? `${why} ` : ''}${t.due_on && t.due_on < ctx.today ? `This was due on ${showDate(t.due_on)}. ` : ''}Please open NewBooks to complete it.\n\n${ctx.org.name}` });
  await audit(ctx, t.entity_type, t.entity_id, 'reminded', `${t.name} reminded: ${t.title}${why ? ` ${why}` : ''}`);
  await automated(ctx, 'reminder', t.entity_type, t.entity_id);
  return { reminders: t.reminders + 1, name: t.name };
}

export interface NewMessage { kind: string; to: string | null; subject: string; body: string; status: 'draft' | 'queued'; entity?: string; entityId?: string; supplierId?: string; customerId?: string; replyTo?: string }
/** What has nowhere to go when it is written waits for a person, so connecting email later never sends a pile of old messages. */
export async function sendMessage(ctx: Ctx, m: NewMessage): Promise<string> {
  const [r] = await ctx.db.q<{ id: string }>(
    `insert into messages (org_id, direction, kind, to_addr, subject, body, status, entity_type, entity_id, supplier_id, customer_id, in_reply_to, prepared_by, on_date, queued_at)
     values ($1,'out',$2,$3,$4,$5,$6::text,$7,$8,$9,$10,$11,$12,$13, case when $6::text = 'queued' then nb_now() end) returning id`,
    [ctx.org.id, m.kind, m.to, m.subject, m.body, noEmail(ctx, '', m.to) ? 'draft' : m.status, m.entity ?? null, m.entityId ?? null, m.supplierId ?? null, m.customerId ?? null, m.replyTo ?? null, ctx.system ? 'system' : 'user', ctx.today]);
  return r.id;
}

// Files for the bank ------------------------------------------------------------------------------

/**
 * A file that has been made may be at the bank already, and nothing here can see that. Whoever wants to go on has to have been told about
 * every one of them, so `seen` is how many the page they decided from had told them about.
 */
export async function knowsFiles(c: Ctx, run: { number: string; files: number; filed_at: string | null; filed_by: string | null }, seen: number, risk: string): Promise<void> {
  if (run.files <= seen) return;
  const who = (await maybe<{ name: string }>(c, 'select name from users where id = $1', [run.filed_by]))?.name ?? 'NewBooks', on = run.filed_at ? ` on ${showDate(dayOf(run.filed_at))}` : '';
  throw new LookAgain(`${run.files === 1 ? `A file has been made for ${run.number}, by ${who}${on}` : `${run.files} files have been made for ${run.number}, the last by ${who}${on}`}. If it has gone to the bank, ${risk}`);
}
