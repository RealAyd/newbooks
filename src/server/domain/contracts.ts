import { Ctx, UserError, allowed, asSystem, inTx, need } from '../context';
import { audit, automated, finishTasks, maybe, nextNumber, one, raiseTask } from '../core';
import { rateOn } from './currencies';
import { HOME, cash, foreign, toPounds } from '@/lib/currency';
import { addDays, addMonths, Day, daysBetween, isDay, showDate } from '@/lib/dates';
import { money, mulDiv, sum } from '@/lib/money';

export interface Contract { id: string; number: string; title: string; supplier_id: string; supplier?: string; owner_id: string | null; owner?: string; department_id: string | null; start_date: Day; end_date: Day; notice_days: number; auto_renews: boolean; /** In pounds. One agreed in another currency has that in fx_annual_value. */ annual_value: number; currency: string; fx_annual_value: number | null; licences_bought: number | null; licences_used: number | null; usage_checked_on: Day | null; decision: 'undecided' | 'renew' | 'renegotiate' | 'end'; decision_note: string | null; notes: string | null }
export const noticeBy = (c: Pick<Contract, 'end_date' | 'notice_days'>): Day => addDays(c.end_date, -c.notice_days);
/** What is being paid each year for licences nobody uses, at the average price per licence. */
export const unusedCost = (c: Pick<Contract, 'licences_bought' | 'licences_used' | 'annual_value'>): number =>
  c.licences_bought && c.licences_used !== null && c.licences_used < c.licences_bought ? mulDiv(c.annual_value, c.licences_bought - c.licences_used, c.licences_bought) : 0;

/** Whoever looks after a contract can open it, decide on it and say what was done, whatever their role. */
export const looksAfter = (ctx: Ctx, k: Pick<Contract, 'owner_id'>): boolean => !!ctx.userId && k.owner_id === ctx.userId;
const theirs = (ctx: Ctx, k: Pick<Contract, 'owner_id'>): void => { if (!looksAfter(ctx, k)) need(ctx, 'contracts.edit'); };
export const mayOpenContract = async (ctx: Ctx, id: string): Promise<boolean> => allowed(ctx, 'contracts.view') || !!(await maybe(ctx, 'select 1 from contracts where org_id = $1 and id = $2 and owner_id = $3', [ctx.org.id, id, ctx.userId]));

export const contracts = (ctx: Ctx): Promise<Contract[]> => ctx.db.q<Contract>('select c.*, s.name as supplier, u.name as owner from contracts c join suppliers s on s.id = c.supplier_id left join users u on u.id = c.owner_id where c.org_id = $1 order by c.end_date - c.notice_days, c.number', [ctx.org.id]);

/** How a year's cost can be billed. */
const OFTEN: [number, string][] = [[12, 'monthly'], [4, 'quarterly'], [2, 'half-yearly'], [1, 'annual']];
export interface Charge { /** Bills in a year. */ times: number; every: string; /** What a year of such bills comes to above the agreed amount. */ over: number }
/** Sets a bill against what was agreed. The closest fit says how often it comes. */
export function chargeOf(net: number, k: Pick<Contract, 'annual_value'>): Charge | null {
  if (!(net > 0 && k.annual_value > 0)) return null;
  const off = (n: number) => Math.abs(net * n - k.annual_value), [times, every] = OFTEN.reduce((a, b) => (off(b[0]) < off(a[0]) ? b : a));
  return { times, every, over: net * times - k.annual_value };
}
/** Close enough to the agreed amount to say when the next bill is due, even if the amount varies with use. */
export const regular = (net: number, k: Pick<Contract, 'annual_value'>): boolean => Math.round((12 * net) / k.annual_value) === 12 / (chargeOf(net, k)?.times ?? NaN);

export interface Bill { supplier_id: string; department_id: string | null; date: Day; net: number; gross: number; currency?: string; fx_net?: number | null }
type Sent = Omit<Bill, 'gross'>;
/** A bill and what was agreed, in the same money. A price agreed in dollars and billed in dollars hasn't changed because the rate has. */
export const alike = (b: Pick<Bill, 'net' | 'currency' | 'fx_net'>, k: Pick<Contract, 'annual_value' | 'currency' | 'fx_annual_value'>): { net: number; annual_value: number; currency: string } =>
  (foreign(k) && b.currency === k.currency ? { net: b.fx_net!, annual_value: k.fx_annual_value!, currency: k.currency } : { net: b.net, annual_value: k.annual_value, currency: HOME });
export const chargedAs = (b: Pick<Bill, 'net' | 'currency' | 'fx_net'>, k: Contract): Charge | null => { const t = alike(b, k); return chargeOf(t.net, t); };
/**
 * The contracts a bill without an order could belong to. A supplier with several sends bills for each, so these are the ones
 * whose agreed amount comes closest, of those running that day. When it is as close to more than one, the bill's own department
 * says which. If that doesn't settle it, the likeliest comes first: the one that bills most often, then the newest.
 */
export function couldBe<K extends Contract>(bill: Sent, all: K[]): K[] {
  const its = all.filter((k) => k.supplier_id === bill.supplier_id), running = its.filter((k) => k.start_date <= bill.date && bill.date <= k.end_date);
  const fits = (running.length ? running : its).map((k) => { const c = chargedAs(bill, k); return { k, times: c?.times ?? 0, off: c ? Math.abs(c.over) / alike(bill, k).annual_value : Infinity }; });
  const least = Math.min(...fits.map((x) => x.off)), near = fits.filter((x) => x.off === least), same = near.filter((x) => bill.department_id && x.k.department_id === bill.department_id);
  return (same.length ? same : near).sort((a, b) => b.times - a.times || b.k.start_date.localeCompare(a.k.start_date) || a.k.number.localeCompare(b.k.number)).map((x) => x.k);
}
export const contractFor = <K extends Contract>(bill: Sent, all: K[]): K | null => couldBe(bill, all)[0] ?? null;
/** Whether only a person can say which it is, because each would be charged to a different budget. */
export const unsettled = (ks: Contract[]): boolean => new Set(ks.map((k) => k.department_id)).size > 1;

/**
 * The contract a bill is an agreed charge under, while what was agreed still has room for it. When it could be under either
 * of two for the same department, it is the one whose next bill is due first.
 */
export async function agreedCharge(ctx: Ctx, bill: { supplier_id: string; department_id: string | null; invoice_date: Day; net: number; currency?: string; fx_net?: number | null }): Promise<(Charge & { contract: Contract }) | null> {
  const its = await ctx.db.q<Contract>('select * from contracts where org_id = $1 and supplier_id = $2 order by number', [ctx.org.id, bill.supplier_id]);
  const fits = couldBe({ ...bill, date: bill.invoice_date }, its.filter((k) => {
    const c = k.decision !== 'end' && k.start_date <= bill.invoice_date && bill.invoice_date <= k.end_date ? chargedAs(bill, k) : null;
    return !!c && Math.abs(c.over) <= Math.max(c.times * 100, alike(bill, k).annual_value * 0.005);
  }));
  if (!fits.length || unsettled(fits)) return null;
  const bills = await ctx.db.q<Sent & { credit: boolean; under: string | null }>(
    `select i.supplier_id, i.department_id, i.invoice_date as date, i.net, i.currency, i.fx_net, i.kind = 'credit_note' as credit, (select substring(max(l.match_note) from ' under (.+)$') from ap_invoice_lines l where l.invoice_id = i.id and l.match_note like 'Agreed % charge under %') as under
     from ap_invoices i where i.org_id = $1 and i.supplier_id = $2 and i.status in ('posted','paid') and i.po_id is null and i.invoice_date >= $3`, [ctx.org.id, bill.supplier_id, fits.map((k) => k.start_date).sort()[0]]);
  const theirs = bills.map((b) => ({ ...b, of: b.under ?? contractFor(b, its)?.number }));
  const room = (k: Contract) => {
    const years = Math.max(1, Math.round((Date.parse(k.end_date) - Date.parse(k.start_date)) / 31_557_600_000));
    return sum(theirs.filter((b) => b.of === k.number && b.date >= k.start_date && b.date <= k.end_date), (b) => (b.credit ? -1 : 1) * alike(b, k).net) + alike(bill, k).net <= alike(bill, k).annual_value * years * 1.005;
  };
  const due = (k: Contract) => { const last = theirs.filter((b) => b.under === k.number).map((b) => b.date).sort().at(-1); return last ? addMonths(last, 12 / chargedAs(bill, k)!.times) : ''; };
  const [k] = fits.filter(room).sort((a, b) => due(a).localeCompare(due(b)));
  return k ? { ...chargedAs(bill, k)!, contract: k } : null;
}

/** The yearly cost is in the contract's own currency. */
export interface ContractIn { currency?: string; title: string; supplierId: string; ownerId?: string | null; departmentId?: string | null; start: Day; end: Day; noticeDays: number; autoRenews: boolean; annualValue: number; bought?: number | null; used?: number | null; notes?: string }
export async function saveContract(ctx: Ctx, k: ContractIn, id?: string): Promise<string> {
  need(ctx, 'contracts.edit');
  if (!k.title.trim()) throw new UserError('Give the contract a title.');
  if (!isDay(k.start) || !isDay(k.end) || k.end <= k.start) throw new UserError('The end date must be after the start date.');
  if (!Number.isInteger(k.noticeDays) || k.noticeDays < 0 || k.noticeDays > 730) throw new UserError('Notice must be between 0 and 730 days.');
  if (!(k.annualValue >= 0)) throw new UserError('Enter the cost per year.');
  if (k.used != null && k.bought == null) throw new UserError('Enter how many licences you pay for as well as how many are used.');
  return inTx(ctx, async (c) => {
    await one(c, 'select id from suppliers where org_id = $1 and id = $2', [c.org.id, k.supplierId], 'Choose a supplier.');
    const old = id ? await one<Contract>(c, 'select * from contracts where org_id = $1 and id = $2 for update', [c.org.id, id]) : null, cur = k.currency || HOME;
    // In pounds it stays what it was worth when it was agreed, until the price itself changes.
    const pounds = cur === HOME ? k.annualValue : old && old.currency === cur && old.fx_annual_value === k.annualValue ? old.annual_value : toPounds(k.annualValue, (await rateOn(c, cur, c.today))!);
    const v = [k.title.trim(), k.supplierId, k.ownerId || null, k.departmentId || null, k.start, k.end, k.noticeDays, k.autoRenews, pounds, k.bought ?? null, k.used ?? null, k.used != null ? c.today : null, k.notes || null, cur, cur === HOME ? null : k.annualValue];
    if (id && old) {
      // New dates mean a new term, so an old renewal decision no longer applies.
      const renewed = old.end_date !== k.end;
      await c.db.q(`update contracts set title=$2, supplier_id=$3, owner_id=$4, department_id=$5, start_date=$6, end_date=$7, notice_days=$8, auto_renews=$9, annual_value=$10, licences_bought=$11, licences_used=$12, usage_checked_on=$13, notes=$14, currency=$15, fx_annual_value=$16${renewed ? ", decision='undecided', decision_note=null, decided_by=null" : ''} where id = $1`, [id, ...v]);
      await audit(c, 'contract', id, 'updated', `${old.number} updated${renewed ? `, now ending ${showDate(k.end)}` : ''}`);
      if (renewed) await finishTasks(c, 'contract_decision', id, 'cancelled');
      return id;
    }
    const number = await nextNumber(c, 'contract');
    const [r] = await c.db.q('insert into contracts (org_id, number, title, supplier_id, owner_id, department_id, start_date, end_date, notice_days, auto_renews, annual_value, licences_bought, licences_used, usage_checked_on, notes, currency, fx_annual_value) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) returning id', [c.org.id, number, ...v]);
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
    detail: `${cash(k.fx_annual_value ?? k.annual_value, k.currency, { round: true })} a year with ${k.supplier}.${late ? ` The last day to give notice was ${showDate(by)}.` : ''}${k.auto_renews ? ' It renews by itself.' : ''}${waste ? ` ${k.licences_bought! - k.licences_used!} of ${k.licences_bought} licences are unused, worth ${money(waste, { round: true })} a year.` : ''}`,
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
  const rows = await ctx.db.q<Contract>("select c.*, s.name as supplier from contracts c join suppliers s on s.id = c.supplier_id where c.org_id = $1 and c.decision = 'undecided' and c.end_date >= $2 and c.end_date - c.notice_days <= $3 and not exists (select 1 from tasks t where t.org_id = c.org_id and t.kind = 'contract_decision' and t.entity_id = c.id and t.status = 'open') order by c.end_date - c.notice_days, c.number", [ctx.org.id, ctx.today, addDays(ctx.today, ahead)]);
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
  const out: Reconsider[] = [], all = await contracts(ctx);
  const bills = await ctx.db.q<Bill>("select supplier_id, department_id, invoice_date as date, net, gross, currency, fx_net from ap_invoices where org_id = $1 and supplier_id = any($2::uuid[]) and kind = 'invoice' and po_id is null and not opening and status in ('posted','paid','approval') and invoice_date > $3 order by invoice_date desc, number desc", [ctx.org.id, all.map((k) => k.supplier_id), addDays(ctx.today, -120)]);
  for (const k of all) {
    if (k.end_date < ctx.today || k.decision === 'end' || k.decision === 'renew') continue;
    const notice = noticeBy(k), days = daysBetween(ctx.today, notice), reasons: string[] = [], unused = unusedCost(k);
    let saving = unused;
    if (unused) reasons.push(`${k.licences_bought! - k.licences_used!} of ${k.licences_bought} licences are not used, which costs ${money(unused)} a year`);
    const last = bills.find((b) => b.date >= k.start_date && contractFor(b, all)?.id === k.id), c = last && chargedAs(last, k), t = last && alike(last, k);
    if (t && c && c.over > t.annual_value * 0.02 && c.over < t.annual_value * 0.6) { reasons.push(`the latest bill of ${cash(t.net, t.currency)} is above the agreed ${cash(Math.round(t.annual_value / c.times), t.currency)}, which adds ${cash(c.over, t.currency)} a year`); saving += t.currency === HOME ? c.over : mulDiv(c.over, k.annual_value, t.annual_value); }
    if (days >= 0 && days <= ahead) reasons.push(k.auto_renews ? `it renews by itself unless notice is given by ${showDate(notice)}` : `it ends on ${showDate(k.end_date)}`);
    else if (days < 0 && k.auto_renews) reasons.push(`the notice date of ${showDate(notice)} has passed, so it will renew on ${showDate(k.end_date)}`);
    if (reasons.length) out.push({ contract: k, notice, days, saving, reasons });
  }
  return out.sort((a, b) => b.saving - a.saving || a.days - b.days || a.contract.number.localeCompare(b.contract.number));
}
