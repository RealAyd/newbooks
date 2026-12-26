import { Ctx, Org, asSystem, hasModule, inTx } from '../context';
import type { Db } from '../db/client';
import { systemCtx } from '../org';
import { maybe, noEmail, raiseTask, remind, roleFor } from '../core';
import { askAround } from './around';
import { chaseOverdue } from './receivables';
import { raiseNotices } from './contracts';
import { bankAccounts, autoMatch } from './banking';
import { overdueReversals } from './ledger';
import { watchTurnover } from './tax';
import { preparePay } from './payroll';
import { remindOwed } from './pay-owed';
import { paperwork } from './pay-papers';
import { remindHmrc } from './paye-filing';
import { remindYearly } from './yearly';
import { tendAllAccounts } from './accounts-filing';
import { remind as remindFeeds } from './feeds';
import { remind as remindStock } from './stock';
import { chaseAll } from './online';
import { deliver, mailReady, readAgain } from './mail';
import { daysBetween, showDate, today, weekday } from '@/lib/dates';

export interface Sweep { reminders: number; escalations: number; chased: number; notices: number; matched: number; pay: number; sent: number }
const REPEAT = 3, ESCALATE_AFTER = 3;

/** The daily round nobody has to do any more. Safe to run as often as you like: each step acts once a day at most. */
export async function sweep(ctx: Ctx): Promise<Sweep> {
  const sys = asSystem(ctx);
  const out = await inTx(sys, async (c) => {
    const r = { reminders: 0, escalations: 0, chased: 0, notices: 0, matched: 0, pay: 0 };
    const late = await c.db.q(
      `select t.*, u.name, u.email from tasks t join users u on u.id = t.assignee_id
       where t.org_id = $1 and t.status = 'open' and t.kind in ('confirm_receipt','approve_requisition','approve_invoice') and (t.due_on < $2 or (t.priority = 'high' and t.created_on < $2)) order by t.due_on, t.created_on, t.title, t.id for update of t`, [c.org.id, c.today]);
    for (const t of late) {
      // Someone who can't be emailed can't be reminded either, so after the same time it goes to somebody who can ask them.
      const not = noEmail(c, t.name, t.email);
      if (not ? daysBetween(t.created_on, c.today) < REPEAT * ESCALATE_AFTER : t.last_reminded && daysBetween(t.last_reminded, c.today) < REPEAT) continue;
      const sent = await remind(c, t.id);
      if (sent) r.reminders++;
      if (t.escalated || (sent && sent.reminders < ESCALATE_AFTER)) continue;
      const boss = await maybe(c, 'select d.manager_user_id as id, d.name from memberships m join departments d on d.id = m.department_id where m.org_id = $1 and m.user_id = $2 and d.manager_user_id is distinct from $2', [c.org.id, t.assignee_id]);
      // Nobody else to tell, so the reminder on their own list is all there is.
      if (!boss?.id && !(await roleFor(c, 'finance_manager', [t.assignee_id]))) continue;
      await raiseTask(c, { kind: `escalated_${t.kind}`, title: sent ? `Overdue after ${sent.reminders} reminders: ${t.title}` : `Still not done: ${t.title}`, detail: `${sent ? `${t.name} has not responded.` : `It has been on ${t.name}'s list since ${showDate(t.created_on)}. ${not}, so NewBooks hasn't reminded them.`} ${t.detail ?? ''}`, entity: t.entity_type, entityId: t.entity_id, assignee: boss?.id, role: 'finance_manager', high: true, not: [t.assignee_id] });
      await c.db.q('update tasks set escalated = true where id = $1', [t.id]);
      r.escalations++;
    }
    // An escalation ends when the work it was about is done.
    await c.db.q("update tasks e set status = 'done', done_at = nb_now() where e.org_id = $1 and e.status = 'open' and e.kind like 'escalated\\_%' and not exists (select 1 from tasks t where t.org_id = e.org_id and t.entity_id = e.entity_id and t.status = 'open' and 'escalated_' || t.kind = e.kind)", [c.org.id]);
    r.chased = await chaseOverdue(c);
    r.notices = await raiseNotices(c);
    await watchTurnover(c);
    await overdueReversals(c);
    r.pay = await preparePay(c);
    for (const b of await bankAccounts(c)) r.matched += await autoMatch(c, b.id);
    await remindOwed(c);
    await paperwork(c);
    await remindHmrc(c);
    await remindYearly(c);
    await remindFeeds(c);
    if (hasModule(c.org, 'stock')) await remindStock(c);
    return r;
  });
  await readAgain(sys);
  const sent = await deliver(sys);
  await askAround(sys);
  await ctx.db.q('update organisations set swept_at = now() where id = $1', [ctx.org.id]);
  return { ...out, sent };
}

const london = (at: Date, o: Intl.DateTimeFormatOptions): string => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London', ...o }).format(at);
/** The daily round for every organisation. One that fails is logged and tried again later, and never stops the others. */
export async function rounds(d: Db, only: 'all' | 'due' = 'all'): Promise<{ done: number; failed: number; totals: Sweep }> {
  const totals: Sweep = { reminders: 0, escalations: 0, chased: 0, notices: 0, matched: 0, pay: 0, sent: 0 }, now = today();
  let done = 0, failed = 0;
  for (const o of await d.q<Org & { swept_at: string | null }>('select * from organisations order by created_at, id')) {
    // Whoever changes the time first does the work, so two copies of NewBooks can't both do it.
    if (only === 'due' && !(await d.q("update organisations set swept_at = now() where id = $1 and (swept_at is null or (swept_at at time zone 'Europe/London')::date < $2::date) returning id", [o.id, now])).length) continue;
    try { const s = await sweep(systemCtx(d, o, now)); done++; for (const k of Object.keys(totals) as (keyof Sweep)[]) totals[k] += s[k]; } catch (e) {
      failed++; console.error(`The daily round failed for organisation ${o.id}`, e);
      if (only === 'due') await d.q('update organisations set swept_at = $2::timestamptz where id = $1', [o.id, o.swept_at]);
    }
  }
  return { done, failed, totals };
}
/** Another try for anything the mail server couldn't take the first time. */
export async function resend(d: Db): Promise<number> {
  let sent = 0;
  if (mailReady()) for (const o of await d.q<Org>("select * from organisations o where exists (select 1 from messages m where m.org_id = o.id and m.direction = 'out' and m.status = 'queued' and m.to_addr is not null)")) sent += await deliver(systemCtx(d, o));
  return sent;
}
/** Runs the round by itself on working days, once the morning has started. A server that sleeps between visits needs a timer calling /api/cron instead. */
export function startRounds(open: () => Promise<Db>): void {
  let busy = false;
  const tick = async () => {
    const at = new Date(), day = weekday(today()), working = day !== 0 && day !== 6 && Number(london(at, { hour: '2-digit', hourCycle: 'h23' })) >= 7;
    if (busy) return;
    busy = true;
    try {
      const d = await open(), r = working ? await rounds(d, 'due') : { done: 0, failed: 0 };
      if (r.done || r.failed) console.log(`Daily round: ${r.done} done, ${r.failed} failed.`);
      await resend(d);
      await chaseAll(d);
      await tendAllAccounts(d);
    } catch (e) { console.error('The daily round could not start', e); } finally { busy = false; }
  };
  setTimeout(() => { void tick(); setInterval(() => void tick(), 600_000).unref(); }, 60_000).unref();
}
