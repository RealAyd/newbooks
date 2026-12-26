import Link from 'next/link';
import { LetGo } from './declined';
import { ROLES, type Ctx, type Role } from '@/server/context';
import { rolesOf } from '@/server/core';
import { recordLink } from '@/server/reports/control';
import { Day, daysBetween, showDay } from '@/lib/dates';

export interface Task { id: string; kind: string; title: string; detail: string | null; entity_type: string; entity_id: string; assignee_id: string | null; assignee_role: string | null; assignee: string | null; priority: string; created_on: Day; due_on: Day | null; reminders: number; escalated: boolean }
export const mine = async (c: Ctx, limit = 200): Promise<Task[]> => c.db.q<Task>("select t.*, u.name as assignee from tasks t left join users u on u.id = t.assignee_id where t.org_id = $1 and t.status = 'open' and (t.assignee_id = $2 or (t.assignee_id is null and t.assignee_role = any($3::text[]))) order by (t.priority = 'high') desc, t.due_on nulls last, t.created_on, t.title, t.id limit $4", [c.org.id, c.userId, await rolesOf(c), limit]);
/** Which part of a person's payroll record a task is about. */
const PAGE: Record<string, string> = { order_left: 'pay', give_ssp1: 'away', give_p45: 'forms', pension_duty: 'forms' };
/** Some tasks are finished somewhere other than the record they are about. */
export const taskLink = (t: Pick<Task, 'kind' | 'entity_type' | 'entity_id'> & { due_on?: Day | null }): string => (t.kind === 'allocate_receipt' ? `/receivables/receipts/${t.entity_id}` : t.kind === 'register_asset' ? `/assets/new?invoice=${t.entity_id}` : t.kind === 'register_vat' ? '/tax/vat' : t.kind === 'need_rates' ? '/rates' : t.kind === 'pay_owed' ? '/payroll/owed' : t.kind === 'tell_hmrc' || t.kind === 'tell_hmrc_month' ? '/payroll/hmrc' : t.kind === 'finish_vat' ? '/tax/vat' : t.kind === 'start_yearly' ? '/yearly' : t.kind === 'file_vat' ? `/tax/vat?return=${t.entity_id}` : t.kind === 'give_p60' && t.due_on ? `/payroll/years/${t.due_on.slice(0, 4)}` : t.entity_type === 'employee' && PAGE[t.kind] ? `/payroll/people/${t.entity_id}?view=${PAGE[t.kind]}` : recordLink(t.entity_type, t.entity_id) ?? '/work');
/** When the work was wanted. It never says "44 days late", because beside an unpaid invoice that would be read as how late the invoice is. */
export const dueWords = (d: Day | null, now: Day): { text: string; late: boolean } => { if (!d) return { text: '', late: false }; const n = daysBetween(now, d); return { text: n < 0 ? `Late, needed by ${showDay(d)}` : n === 0 ? 'Needed today' : n === 1 ? 'Needed tomorrow' : `Needed by ${showDay(d)}`, late: n < 0 }; };

export function WorkList({ tasks, now, who }: { tasks: Task[]; now: Day; who?: boolean }) {
  return <ul className="work">{tasks.map((t) => { const d = dueWords(t.due_on, now); return <li key={t.id}><Link href={taskLink(t)}>{t.title}</Link>{!who && t.kind === 'turned_down' && t.assignee_id ? <div className="due"><LetGo id={t.entity_id} quiet /></div> : <span className={d.late ? 'due late' : 'due'}>{d.text}</span>}{(t.detail || who) && <p>{[who && (t.assignee ?? `Any ${(ROLES[t.assignee_role as Role] ?? 'colleague').toLowerCase()}`), t.detail].filter(Boolean).join(': ')}</p>}</li>; })}</ul>;
}
