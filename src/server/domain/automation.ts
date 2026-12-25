import { Ctx, asSystem, inTx } from '../context';
import { audit, automated, maybe, raiseTask, sendMessage } from '../core';
import { chaseOverdue } from './receivables';
import { raiseNotices } from './contracts';
import { bankAccounts, autoMatch } from './banking';
import { deliver } from './mail';
import { daysBetween, showDate } from '@/lib/dates';

export interface Sweep { reminders: number; escalations: number; chased: number; notices: number; matched: number; sent: number }
const REPEAT = 3, ESCALATE_AFTER = 3;

/** The daily round nobody has to do any more. Safe to run as often as you like: each step acts once a day at most. */
export async function sweep(ctx: Ctx): Promise<Sweep> {
  const sys = asSystem(ctx);
  const out = await inTx(sys, async (c) => {
    const r = { reminders: 0, escalations: 0, chased: 0, notices: 0, matched: 0 };
    const late = await c.db.q(
      `select t.*, u.name, u.email from tasks t join users u on u.id = t.assignee_id
       where t.org_id = $1 and t.status = 'open' and t.kind in ('confirm_receipt','approve_requisition','approve_invoice') and (t.due_on < $2 or (t.priority = 'high' and t.created_on < $2)) for update of t`, [c.org.id, c.today]);
    for (const t of late) {
      if (t.last_reminded && daysBetween(t.last_reminded, c.today) < REPEAT) continue;
      await c.db.q('update tasks set reminders = reminders + 1, last_reminded = $2 where id = $1', [t.id, c.today]);
      await sendMessage(c, { kind: 'reminder', to: t.email, status: 'queued', entity: t.entity_type, entityId: t.entity_id, subject: t.title, body: `${t.name},\n\n${t.detail ?? t.title}\n\n${t.due_on && t.due_on < c.today ? `This was due on ${showDate(t.due_on)}. ` : ''}Please open NewBooks to complete it.\n\n${c.org.name}` });
      await audit(c, t.entity_type, t.entity_id, 'reminded', `${t.name} reminded: ${t.title}`);
      await automated(c, 'reminder', t.entity_type, t.entity_id);
      r.reminders++;
      if (t.reminders + 1 >= ESCALATE_AFTER && !t.escalated) {
        const boss = await maybe(c, 'select d.manager_user_id as id, d.name from memberships m join departments d on d.id = m.department_id where m.org_id = $1 and m.user_id = $2 and d.manager_user_id is distinct from $2', [c.org.id, t.assignee_id]);
        await raiseTask(c, { kind: `escalated_${t.kind}`, title: `Overdue after ${t.reminders + 1} reminders: ${t.title}`, detail: `${t.name} has not responded. ${t.detail ?? ''}`, entity: t.entity_type, entityId: t.entity_id, assignee: boss?.id, role: 'finance_manager', high: true });
        await c.db.q('update tasks set escalated = true where id = $1', [t.id]);
        r.escalations++;
      }
    }
    // An escalation ends when the work it was about is done.
    await c.db.q("update tasks e set status = 'done', done_at = nb_now() where e.org_id = $1 and e.status = 'open' and e.kind like 'escalated\\_%' and not exists (select 1 from tasks t where t.org_id = e.org_id and t.entity_id = e.entity_id and t.status = 'open' and 'escalated_' || t.kind = e.kind)", [c.org.id]);
    r.chased = await chaseOverdue(c);
    r.notices = await raiseNotices(c);
    for (const b of await bankAccounts(c)) r.matched += await autoMatch(c, b.id);
    return r;
  });
  return { ...out, sent: await deliver(sys) };
}
