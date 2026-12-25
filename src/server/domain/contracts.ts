import { Ctx, UserError, allowed, asSystem, inTx, need } from '../context';
import { audit, automated, finishTasks, maybe, nextNumber, one, raiseTask } from '../core';
import { addDays, Day, daysBetween, isDay, showDate } from '@/lib/dates';
import { money, mulDiv } from '@/lib/money';

export interface Contract { id: string; number: string; title: string; supplier_id: string; supplier?: string; owner_id: string | null; owner?: string; department_id: string | null; start_date: Day; end_date: Day; notice_days: number; auto_renews: boolean; annual_value: number; licences_bought: number | null; licences_used: number | null; usage_checked_on: Day | null; decision: 'undecided' | 'renew' | 'renegotiate' | 'end'; decision_note: string | null; notes: string | null }
export const noticeBy = (c: Pick<Contract, 'end_date' | 'notice_days'>): Day => addDays(c.end_date, -c.notice_days);
/** What is being paid each year for licences nobody uses, at the average price per licence. */
export const unusedCost = (c: Pick<Contract, 'licences_bought' | 'licences_used' | 'annual_value'>): number =>
  c.licences_bought && c.licences_used !== null && c.licences_used < c.licences_bought ? mulDiv(c.annual_value, c.licences_bought - c.licences_used, c.licences_bought) : 0;

/** Whoever looks after a contract can open it, decide on it and say what was done, whatever their role. */
export const looksAfter = (ctx: Ctx, k: Pick<Contract, 'owner_id'>): boolean => !!ctx.userId && k.owner_id === ctx.userId;
const theirs = (ctx: Ctx, k: Pick<Contract, 'owner_id'>): void => { if (!looksAfter(ctx, k)) need(ctx, 'contracts.edit'); };
export const mayOpenContract = async (ctx: Ctx, id: string): Promise<boolean> => allowed(ctx, 'contracts.view') || !!(await maybe(ctx, 'select 1 from contracts where org_id = $1 and id = $2 and owner_id = $3', [ctx.org.id, id, ctx.userId]));

export const contracts = (ctx: Ctx): Promise<Contract[]> => ctx.db.q<Contract>('select c.*, s.name as supplier, u.name as owner from contracts c join suppliers s on s.id = c.supplier_id left join users u on u.id = c.owner_id where c.org_id = $1 order by c.end_date - c.notice_days', [ctx.org.id]);

export interface ContractIn { title: string; supplierId: string; ownerId?: string | null; departmentId?: string | null; start: Day; end: Day; noticeDays: number; autoRenews: boolean; annualValue: number; bought?: number | null; used?: number | null; notes?: string }
export async function saveContract(ctx: Ctx, k: ContractIn, id?: string): Promise<string> {
  need(ctx, 'contracts.edit');
  if (!k.title.trim()) throw new UserError('Give the contract a title.');
  if (!isDay(k.start) || !isDay(k.end) || k.end <= k.start) throw new UserError('The end date must be after the start date.');
  if (!Number.isInteger(k.noticeDays) || k.noticeDays < 0 || k.noticeDays > 730) throw new UserError('Notice must be between 0 and 730 days.');
  if (!(k.annualValue >= 0)) throw new UserError('Enter the cost per year.');
  if (k.used != null && k.bought == null) throw new UserError('Enter how many licences you pay for as well as how many are used.');
  return inTx(ctx, async (c) => {
    await one(c, 'select id from suppliers where org_id = $1 and id = $2', [c.org.id, k.supplierId], 'Choose a supplier.');
    const v = [k.title.trim(), k.supplierId, k.ownerId || null, k.departmentId || null, k.start, k.end, k.noticeDays, k.autoRenews, k.annualValue, k.bought ?? null, k.used ?? null, k.used != null ? c.today : null, k.notes || null];
    if (id) {
      const old = await one<Contract>(c, 'select * from contracts where org_id = $1 and id = $2 for update', [c.org.id, id]);
      // New dates mean a new term, so an old renewal decision no longer applies.
      const renewed = old.end_date !== k.end;
      await c.db.q(`update contracts set title=$2, supplier_id=$3, owner_id=$4, department_id=$5, start_date=$6, end_date=$7, notice_days=$8, auto_renews=$9, annual_value=$10, licences_bought=$11, licences_used=$12, usage_checked_on=$13, notes=$14${renewed ? ", decision='undecided', decision_note=null, decided_by=null" : ''} where id = $1`, [id, ...v]);
      await audit(c, 'contract', id, 'updated', `${old.number} updated${renewed ? `, now ending ${showDate(k.end)}` : ''}`);
      if (renewed) await finishTasks(c, 'contract_decision', id, 'cancelled');
      return id;
    }
    const number = await nextNumber(c, 'contract');
    const [r] = await c.db.q('insert into contracts (org_id, number, title, supplier_id, owner_id, department_id, start_date, end_date, notice_days, auto_renews, annual_value, licences_bought, licences_used, usage_checked_on, notes) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) returning id', [c.org.id, number, ...v]);
    await audit(c, 'contract', r.id, 'created', `${number} added: ${k.title}`);
    return r.id as string;
  });
}

export async function decideContract(ctx: Ctx, id: string, decision: Contract['decision'], note: string): Promise<void> {
  if (!['renew', 'renegotiate', 'end'].includes(decision)) throw new UserError('Choose what should happen to this contract.');
  if (!note.trim()) throw new UserError('Record the reason for the decision.');
  await inTx(ctx, async (c) => {
    const k = await one<Contract>(c, 'select * from contracts where org_id = $1 and id = $2 for update', [c.org.id, id]);
    theirs(c, k);
    await c.db.q('update contracts set decision = $2, decision_note = $3, decided_by = $4 where id = $1', [id, decision, note, c.userId]);
    await finishTasks(c, 'contract_decision', id);
    const words = { renew: 'renew', renegotiate: 'renegotiate', end: 'end' }[decision as 'renew'];
    await audit(c, 'contract', id, 'decided', `${k.number}: decided to ${words} it. ${note}`);
    if (decision !== 'renew' && noticeBy(k) >= c.today) await raiseTask(asSystem(c), { kind: 'serve_notice', title: `${decision === 'end' ? 'Give notice on' : 'Open negotiations on'} ${k.title}`, detail: `${k.auto_renews ? 'It renews by itself if nobody acts. ' : ''}The last day to give notice is ${showDate(noticeBy(k))}.`, entity: 'contract', entityId: id, assignee: k.owner_id, role: 'finance_manager', due: noticeBy(k), high: true });
  });
}

/** Records that the supplier has been told, so nobody is reminded again. */
export async function noticeGiven(ctx: Ctx, id: string, how: string): Promise<void> {
  if (!how.trim()) throw new UserError('Say how and when the supplier was told. You may need to prove it later.');
  await inTx(ctx, async (c) => {
    const k = await one<Contract>(c, 'select * from contracts where org_id = $1 and id = $2 for update', [c.org.id, id]);
    theirs(c, k);
    if (!(await finishTasks(c, 'serve_notice', id))) throw new UserError(`Nothing is waiting to be sent for ${k.number}.`);
    await audit(c, 'contract', id, 'notice_given', `${k.number}: ${k.decision === 'end' ? 'notice given' : 'negotiations opened'}. ${how.trim()}`);
  });
}

/** Asks whoever looks after it to decide. It gives dates and not days left, because the task may wait for weeks. */
async function askFor(ctx: Ctx, k: Contract): Promise<void> {
  const by = noticeBy(k), late = by < ctx.today, waste = unusedCost(k);
  await raiseTask(ctx, {
    kind: 'contract_decision', title: `Decide on ${k.title} before ${late ? `it ${k.auto_renews ? 'renews' : 'ends'} on ${showDate(k.end_date)}` : showDate(by)}`, entity: 'contract', entityId: k.id, assignee: k.owner_id, role: 'finance_manager', due: late ? ctx.today : by, high: daysBetween(ctx.today, by) <= 14,
    detail: `${money(k.annual_value, { round: true })} a year with ${k.supplier}.${late ? ` The last day to give notice was ${showDate(by)}.` : ''}${k.auto_renews ? ' It renews by itself.' : ''}${waste ? ` ${k.licences_bought! - k.licences_used!} of ${k.licences_bought} licences are unused, worth ${money(waste, { round: true })} a year.` : ''}`,
  });
}

/** A licence count goes stale. The person who looks after the contract is the one who can check it. */
export async function recordUse(ctx: Ctx, id: string, used: number): Promise<void> {
  if (!Number.isInteger(used) || used < 0) throw new UserError('Enter how many licences are in use, as a whole number.');
  await inTx(ctx, async (c) => {
    const k = await one<Contract>(c, 'select k.*, s.name as supplier from contracts k join suppliers s on s.id = k.supplier_id where k.org_id = $1 and k.id = $2 for update of k', [c.org.id, id]);
    theirs(c, k);
    if (!k.licences_bought) throw new UserError(`${k.number} isn't priced by licence.`);
    await c.db.q('update contracts set licences_used = $2, usage_checked_on = $3 where id = $1', [id, used, c.today]);
    if (await maybe(c, "select 1 from tasks where org_id = $1 and kind = 'contract_decision' and entity_id = $2 and status = 'open'", [c.org.id, id])) await askFor(asSystem(c), { ...k, licences_used: used });
    await audit(c, 'contract', id, 'usage_checked', `${k.number}: ${used} of ${k.licences_bought} licences are in use`);
  });
}

/** Raised early enough to act: 60 days before the last day for notice. */
export async function raiseNotices(ctx: Ctx, ahead = 60): Promise<number> {
  const rows = await ctx.db.q<Contract>("select c.*, s.name as supplier from contracts c join suppliers s on s.id = c.supplier_id where c.org_id = $1 and c.decision = 'undecided' and c.end_date >= $2 and c.end_date - c.notice_days <= $3 and not exists (select 1 from tasks t where t.org_id = c.org_id and t.kind = 'contract_decision' and t.entity_id = c.id and t.status = 'open')", [ctx.org.id, ctx.today, addDays(ctx.today, ahead)]);
  for (const k of rows) {
    await askFor(ctx, k);
    await audit(ctx, 'contract', k.id, 'notice_raised', `${k.number}: decision needed before ${showDate(noticeBy(k))}`);
    await automated(ctx, 'notice_alert', 'contract', k.id);
  }
  return rows.length;
}

export interface Reconsider { contract: Contract; notice: Day; days: number; saving: number; reasons: string[] }
/** Contracts worth a second look before they renew: unused licences, bills above the agreed price, and notice dates coming up. */
export async function worthReviewing(ctx: Ctx, ahead = 120): Promise<Reconsider[]> {
  const out: Reconsider[] = [];
  for (const k of await contracts(ctx)) {
    if (k.end_date < ctx.today || k.decision === 'end' || k.decision === 'renew') continue;
    const notice = noticeBy(k), days = daysBetween(ctx.today, notice), reasons: string[] = [], unused = unusedCost(k);
    let saving = unused;
    if (unused) reasons.push(`${k.licences_bought! - k.licences_used!} of ${k.licences_bought} licences are not used, which costs ${money(unused)} a year`);
    const [last] = await ctx.db.q<{ net: number }>("select net from ap_invoices where org_id = $1 and supplier_id = $2 and kind = 'invoice' and po_id is null and not opening and status in ('posted','paid','approval') and invoice_date > $3::date - 120 order by invoice_date desc limit 1", [ctx.org.id, k.supplier_id, ctx.today]);
    // The bill could be monthly, quarterly, half-yearly or yearly. The closest fit to the agreed amount says which.
    if (last) {
      const n = [12, 4, 2, 1].reduce((a, b) => (Math.abs(last.net * b - k.annual_value) < Math.abs(last.net * a - k.annual_value) ? b : a)), over = last.net * n - k.annual_value;
      if (over > k.annual_value * 0.02 && over < k.annual_value * 0.6) { reasons.push(`the latest bill of ${money(last.net)} is above the agreed ${money(Math.round(k.annual_value / n))}, which adds ${money(over)} a year`); saving += over; }
    }
    if (days >= 0 && days <= ahead) reasons.push(k.auto_renews ? `it renews by itself unless notice is given by ${showDate(notice)}` : `it ends on ${showDate(k.end_date)}`);
    else if (days < 0 && k.auto_renews) reasons.push(`the notice date of ${showDate(notice)} has passed, so it will renew on ${showDate(k.end_date)}`);
    if (reasons.length) out.push({ contract: k, notice, days, saving, reasons });
  }
  return out.sort((a, b) => b.saving - a.saving || a.days - b.days);
}
