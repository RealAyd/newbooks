import { type Ctx, type Permission, UserError, asSystem, inTx, need } from '../context';
import { audit, finishTasks, maybe, nextNumber, one, raiseTask } from '../core';
import { type Line, control, post, postingDate, reverse } from './ledger';
import { exchangeLine, rateOn } from './currencies';
import { HOME, cash, partOf, rateFrom, toPounds } from '@/lib/currency';
import { type Day, addDays, isDay, showDate } from '@/lib/dates';
import { money, sum } from '@/lib/money';
import { full, listed } from '@/lib/words';

// Money that goes back the way it came. It is recorded once it has moved, like a receipt, and it can only settle something that is
// owed back: what a customer paid and nothing used, a credit note to a customer, or a credit note from a supplier. It is never a
// sale or a cost, and has no VAT of its own, because the credit note it settles had both.

/** `receipt` is something a customer paid, `sale` a credit note to a customer, and `bill` a credit note from a supplier. */
export type BackKind = 'receipt' | 'sale' | 'bill';
export type Side = 'customer' | 'supplier';
export const sideOf = (k: BackKind): Side => (k === 'bill' ? 'supplier' : 'customer');
const MAY: Record<Side, Permission> = { customer: 'ar.process', supplier: 'ap.process' };
export interface OwedBack {
  kind: BackKind; id: string; /** Their own number for a supplier's credit note. */ number: string; party_id: string; party: string; date: Day; currency: string;
  /** In its own currency. */ left: number; /** The same in pounds, as it is in the books. */ pounds: number; /** The payment run that takes a supplier's credit note off what they are paid. */ run: string | null;
}
const RUN = "(select r.number from payment_run_items x join payment_runs r on r.id = x.run_id where x.org_id = i.org_id and x.invoice_id = i.id and x.included and r.status in ('proposed','approved') order by r.number limit 1)";
/** Everything a customer is owed back, or that a supplier owes, oldest first. */
export const owedBack = (ctx: Ctx, side: Side, party: string | null = null): Promise<OwedBack[]> => ctx.db.q<OwedBack>(side === 'customer'
  ? `select 'receipt' as kind, r.id, r.number, r.customer_id as party_id, u.name as party, r.date, r.currency, coalesce(r.fx_amount - r.fx_allocated, r.amount - r.allocated) as left, r.amount - r.allocated as pounds, null as run
       from receipts r join customers u on u.id = r.customer_id where r.org_id = $1 and r.cancelled_on is null and r.allocated < r.amount and ($2::uuid is null or r.customer_id = $2)
     union all select 'sale', i.id, i.number, i.customer_id, u.name, i.invoice_date, i.currency, coalesce(i.fx_gross - i.fx_paid, i.gross - i.paid), i.gross - i.paid, null
       from ar_invoices i join customers u on u.id = i.customer_id where i.org_id = $1 and i.kind = 'credit_note' and i.status = 'issued' and i.paid < i.gross and ($2::uuid is null or i.customer_id = $2) order by date, number`
  : `select 'bill' as kind, i.id, i.supplier_ref as number, i.supplier_id as party_id, s.name as party, i.invoice_date as date, i.currency, coalesce(i.fx_gross - i.fx_paid, i.gross - i.paid) as left, i.gross - i.paid as pounds, ${RUN} as run
       from ap_invoices i join suppliers s on s.id = i.supplier_id where i.org_id = $1 and i.kind = 'credit_note' and i.status = 'posted' and i.paid < i.gross and ($2::uuid is null or i.supplier_id = $2) order by i.invoice_date, i.number`, [ctx.org.id, party]);

/** Whoever is owed something back, or owes it, for a person to choose from. What is in a payment run comes off that instead. */
export async function owedList(ctx: Ctx, side: Side): Promise<{ id: string; name: string; label: string }[]> {
  const all = (await owedBack(ctx, side)).filter((o) => !o.run);
  return [...Map.groupBy(all, (o) => `${o.party_id} ${o.currency}`)].map(([id, xs]) => ({ id, name: xs[0].party, label: `${xs[0].party}, ${side === 'customer' ? 'owed' : 'owes you'} ${cash(sum(xs, (x) => x.left), xs[0].currency)}` })).sort((a, b) => a.label.localeCompare(b.label));
}

/** What a customer paid that nothing has used yet is somebody's work until it is matched, or paid back. */
export async function toAllocate(c: Ctx, receiptId: string): Promise<void> {
  const r = await one<{ number: string; reference: string | null; customer: string; currency: string; left: number; gone: boolean }>(c, 'select r.number, r.reference, u.name as customer, r.currency, coalesce(r.fx_amount - r.fx_allocated, r.amount - r.allocated) as left, r.cancelled_on is not null as gone from receipts r join customers u on u.id = r.customer_id where r.org_id = $1 and r.id = $2', [c.org.id, receiptId]);
  if (r.gone || !r.left) { await finishTasks(c, 'allocate_receipt', receiptId, r.gone ? 'cancelled' : 'done'); return; }
  await raiseTask(asSystem(c), { kind: 'allocate_receipt', title: `Allocate ${cash(r.left, r.currency)} from ${r.customer}`, detail: `Receipt ${r.number}${r.reference ? `, reference "${r.reference}"` : ''}. No invoice clearly matches it.`, entity: 'receipt', entityId: receiptId, role: 'finance_assistant', due: addDays(c.today, 3) });
}

/** One of the things a refund settles, locked, with what is left of it. */
interface Doc { kind: BackKind; id: string; number: string; currency: string; party_id: string; total: number; paid: number; fxTotal: number | null; fxPaid: number | null; posted: Day }
const left = (d: Doc): number => (d.fxTotal === null ? d.total - d.paid : d.fxTotal - d.fxPaid!);
const TABLE: Record<BackKind, string> = {
  receipt: 'select d.number, d.currency, d.customer_id as party_id, d.amount as total, d.allocated as paid, d.fx_amount as "fxTotal", d.fx_allocated as "fxPaid", j.date as posted, \'receipt\' as is, \'issued\' as status, d.cancelled_on is not null as gone, null as run from receipts d join journals j on j.id = d.journal_id',
  sale: 'select d.number, d.currency, d.customer_id as party_id, d.gross as total, d.paid, d.fx_gross as "fxTotal", d.fx_paid as "fxPaid", j.date as posted, d.kind as is, d.status, false as gone, null as run from ar_invoices d left join journals j on j.id = d.journal_id',
  bill: `select d.supplier_ref as number, d.currency, d.supplier_id as party_id, d.gross as total, d.paid, d.fx_gross as "fxTotal", d.fx_paid as "fxPaid", j.date as posted, d.kind as is, d.status, false as gone, ${RUN.replaceAll('i.', 'd.')} as run from ap_invoices d left join journals j on j.id = d.journal_id`,
};
async function docOf(c: Ctx, kind: BackKind, id: string): Promise<Doc> {
  const d = await one<Doc & { is: string; status: string; gone: boolean; run: string | null }>(c, `${TABLE[kind]} where d.org_id = $1 and d.id = $2 for update of d`, [c.org.id, id], `That ${kind === 'receipt' ? 'receipt' : 'credit note'} was not found.`);
  if (d.is === 'invoice') throw new UserError(`${d.number} is an invoice, so nothing on it is owed back.`);
  if (d.gone) throw new UserError(`${d.number} was undone, so none of it can be given back.`);
  if (kind === 'sale' && d.status === 'draft') throw new UserError(`${d.number} hasn't been issued, so nothing is owed back on it yet.`);
  if (kind === 'bill' && !['posted', 'paid'].includes(d.status)) throw new UserError(`${d.number} isn't in the ledger yet, so it can't be settled.`);
  if (d.run) throw new UserError(`${d.number} is in ${d.run}, which takes it off what they are paid. Take it out of there first.`);
  return { ...d, kind, id };
}
/** Uses some of what is owed back, or puts it back when that was undone. */
async function use(c: Ctx, kind: BackKind, id: string, amount: number, fx: number | null, by: 1 | -1): Promise<void> {
  if (kind === 'receipt') await c.db.q('update receipts set allocated = allocated + $2, fx_allocated = fx_allocated + $3 where id = $1', [id, by * amount, fx && by * fx]);
  else await c.db.q(`update ${kind === 'sale' ? 'ar_invoices' : 'ap_invoices'} set paid = paid + $2, fx_paid = fx_paid + $3, status = case when paid + $2 = gross then 'paid' else $4 end where id = $1`, [id, by * amount, fx && by * fx, kind === 'sale' ? 'issued' : 'posted']);
}

/** What went back, in the currency of whatever it settled. `banked` is what left the account, or reached it, when the bank turned it into another. */
export interface NewRefund { of: { kind: BackKind; id: string; amount: number }[]; date: Day; bankAccountId: string; banked?: number | null; rate?: number | null; reference?: string }
export async function refund(ctx: Ctx, r: NewRefund): Promise<{ id: string; number: string; journalId: string }> {
  const side = r.of.length ? sideOf(r.of[0].kind) : 'customer', out = side === 'customer';
  need(ctx, MAY[side]);
  if (!r.of.length || r.of.some((x) => !Number.isSafeInteger(x.amount) || x.amount <= 0)) throw new UserError('Enter how much went back.');
  if (!isDay(r.date) || r.date > ctx.today) throw new UserError(`Enter the day the money ${out ? 'left' : 'arrived'}, today or earlier.`);
  return inTx(ctx, async (c) => {
    const bank = await one<{ name: string; account_id: string; currency: string }>(c, 'select name, account_id, currency from bank_accounts where org_id = $1 and id = $2', [c.org.id, r.bankAccountId], `Choose the bank account it ${out ? 'left' : 'was paid into'}.`);
    const parts: { doc: Doc; amount: number }[] = [];
    for (const [key, xs] of Map.groupBy(r.of, (x) => `${x.kind} ${x.id}`)) {
      const [kind, id] = key.split(' ') as [BackKind, string], doc = await docOf(c, kind, id), amount = sum(xs, (x) => x.amount), rest = left(doc);
      if (amount > rest) throw new UserError(rest ? `Only ${cash(rest, doc.currency)} of ${doc.number} is left to give back.` : `Nothing of ${doc.number} is left to give back.`);
      parts.push({ doc, amount });
    }
    const [{ doc: first }] = parts, cur = first.currency;
    if (parts.some((p) => sideOf(p.doc.kind) !== side || p.doc.party_id !== first.party_id)) throw new UserError('Record what each of them was paid back on its own.');
    const odd = parts.find((p) => p.doc.currency !== cur);
    if (odd) throw new UserError(`${first.number} is in ${cur} and ${odd.doc.number} is in ${odd.doc.currency}, so record them on their own.`);
    const { name } = await one<{ name: string }>(c, `select name from ${side}s where org_id = $1 and id = $2`, [c.org.id, first.party_id]), who = out ? { customerId: first.party_id } : { supplierId: first.party_id };
    const total = sum(parts, (p) => p.amount), banked = cur === bank.currency ? total : r.banked ?? 0;
    if (!(banked > 0)) throw new UserError(`Enter what ${out ? 'left' : 'reached'} ${bank.name} as well, because it was paid in ${cur}.`);
    // One side is in pounds, or the bank's own currency says what it was worth. What it settles is taken off at what that is in the books at.
    const worth = cur === HOME ? total : bank.currency === HOME ? banked : toPounds(banked, (await rateOn(c, bank.currency, r.date, r.rate))!);
    if (cur !== bank.currency && cur !== HOME) await rateOn(c, cur, r.date, rateFrom(total, worth));
    const lines = parts.map(({ doc, amount }) => ({ doc, amount: doc.fxTotal === null ? amount : partOf({ total: doc.total, inOwn: doc.fxTotal, paid: doc.paid, paidInOwn: doc.fxPaid! }, amount), fx: doc.fxTotal === null ? null : amount })), settled = sum(lines, (l) => l.amount);
    const number = await nextNumber(c, 'refund'), on = await postingDate(c, r.date), owed = await control(c, out ? 'ar' : 'ap'), refs = listed(parts.map((p) => p.doc.number)), said = `${number}, paid back ${out ? 'to' : 'by'} ${name} for ${refs}`;
    const [row] = await c.db.q<{ id: string }>(`insert into refunds (org_id, number, ${side}_id, bank_account_id, date, amount, currency, fx_amount, reference) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id`, [c.org.id, number, first.party_id, r.bankAccountId, r.date, worth, cur, cur === HOME ? null : total, r.reference?.trim() || null]);
    const atBank: Line = { accountId: bank.account_id, ...(out ? { credit: worth } : { debit: worth }), fxAmount: bank.currency === HOME ? null : out ? -banked : banked, ...who }, atParty: Line = { accountId: owed.id, ...(out ? { debit: settled } : { credit: settled }), ...who };
    // Giving back more pounds than it was in the books at is a loss, and so is getting fewer.
    const j = await post(c, { date: on, description: said, source: 'refund', sourceId: row.id, lines: [...(out ? [atParty, atBank] : [atBank, atParty]), ...(await exchangeLine(c, out ? worth - settled : settled - worth, `Change in exchange rate on ${number}`, who))] });
    await c.db.q('update refunds set journal_id = $2 where id = $1', [row.id, j.id]);
    for (const { doc, amount, fx } of lines) {
      // Dated no earlier than what it settles reached the ledger, so balances agree at every month end.
      await c.db.q(`insert into refund_lines (org_id, refund_id, ${doc.kind}_id, amount, fx_amount, date) values ($1,$2,$3,$4,$5,$6)`, [c.org.id, row.id, doc.id, amount, fx, doc.posted > on ? doc.posted : on]);
      await use(c, doc.kind, doc.id, amount, fx, 1);
      await audit(c, ENTITY[doc.kind], doc.id, 'paid_back', `${cash(fx ?? amount, cur)} of ${doc.number} paid back ${out ? 'to' : 'by'} ${name} by ${number}`);
      if (doc.kind === 'receipt') await toAllocate(c, doc.id);
    }
    await audit(c, 'refund', row.id, 'recorded', `${number}: ${cash(total, cur)} paid back ${out ? 'to' : 'by'} ${name} for ${refs}${cur === HOME ? '' : `, worth ${money(worth)}`}`);
    return { id: row.id, number, journalId: j.id };
  });
}
/** What each kind goes by in the audit trail. */
export const ENTITY: Record<BackKind, string> = { receipt: 'receipt', sale: 'ar_invoice', bill: 'ap_invoice' };

export interface RefundRow { id: string; number: string; side: Side; party_id: string; party: string; bank: string; bank_currency: string; date: Day; amount: number; currency: string; fx_amount: number | null; reference: string | null; journal_id: string; journal: string; posted: Day; cancelled_on: Day | null; cancel_journal_id: string | null; cancel_journal: string | null; cancel_reason: string | null }
const ROW = `select r.id, r.number, case when r.customer_id is null then 'supplier' else 'customer' end as side, coalesce(r.customer_id, r.supplier_id) as party_id, coalesce(u.name, s.name) as party, b.name as bank, b.currency as bank_currency, r.date, r.amount, r.currency, r.fx_amount, r.reference,
  r.journal_id, j.number as journal, j.date as posted, r.cancelled_on, r.cancel_journal_id, k.number as cancel_journal, r.cancel_reason
  from refunds r left join customers u on u.id = r.customer_id left join suppliers s on s.id = r.supplier_id join bank_accounts b on b.id = r.bank_account_id join journals j on j.id = r.journal_id left join journals k on k.id = r.cancel_journal_id`;
export const getRefund = (ctx: Ctx, id: string): Promise<RefundRow> => one<RefundRow>(ctx, `${ROW} where r.org_id = $1 and r.id = $2`, [ctx.org.id, id], 'That refund was not found.');
export interface RefundLine { kind: BackKind; id: string; number: string; amount: number; fx_amount: number | null; date: Day }
export const refundLines = (ctx: Ctx, id: string): Promise<RefundLine[]> => ctx.db.q<RefundLine>(`select case when l.receipt_id is not null then 'receipt' when l.sale_id is not null then 'sale' else 'bill' end as kind, coalesce(l.receipt_id, l.sale_id, l.bill_id) as id, coalesce(r.number, i.number, b.supplier_ref) as number, l.amount, l.fx_amount, l.date
  from refund_lines l left join receipts r on r.id = l.receipt_id left join ar_invoices i on i.id = l.sale_id left join ap_invoices b on b.id = l.bill_id where l.org_id = $1 and l.refund_id = $2 order by l.date, number`, [ctx.org.id, id]);
/** Something paid back, whether or not it still stands. */
export interface Refunded { id: string; number: string; date: Day; amount: number; fx_amount: number | null; currency: string; cancelled_on: Day | null }
/** The latest that went to a customer, or came from a supplier. */
export const refundsOf = (ctx: Ctx, side: Side, party: string): Promise<Refunded[]> => ctx.db.q<Refunded>(`select id, number, date, amount, fx_amount, currency, cancelled_on from refunds where org_id = $1 and ${side}_id = $2 order by date desc, number desc limit 12`, [ctx.org.id, party]);
/** What was paid back of one receipt or credit note. */
export const paidBack = (ctx: Ctx, kind: BackKind, id: string): Promise<Refunded[]> =>
  ctx.db.q<Refunded>(`select r.id, r.number, r.date, l.amount, l.fx_amount, r.currency, r.cancelled_on from refund_lines l join refunds r on r.id = l.refund_id where l.org_id = $1 and l.${kind}_id = $2 order by r.date, r.number`, [ctx.org.id, id]);

/**
 * Takes one back that was recorded by mistake, or that the bank returned. What it settled is owed back again. After a mistake the bank
 * line is freed so it can be matched properly. After a return it stays, because the money did move.
 */
export async function undoRefund(ctx: Ctx, id: string, o: { reason: string; date?: Day | null; returned?: boolean }): Promise<void> {
  const { side } = await getRefund(ctx, id), out = side === 'customer', why = o.reason.trim();
  need(ctx, MAY[side]);
  if (!why) throw new UserError('Say why it is being undone.');
  await inTx(ctx, async (c) => {
    await one(c, 'select 1 from refunds where org_id = $1 and id = $2 for update', [c.org.id, id]);
    const r = await getRefund(c, id);
    if (r.cancelled_on) throw new UserError(`${r.number} has already been undone.`);
    const want: Day = o.date ?? r.posted;
    if (!isDay(want) || want < r.posted || want > c.today) throw new UserError(`Enter a date between ${showDate(r.posted)}, when it was recorded, and today.`);
    const date = await postingDate(c, want), j = await reverse(c, r.journal_id, date, why);
    await c.db.q('update refunds set cancelled_on = $2, cancel_journal_id = $3, cancel_reason = $4 where id = $1', [id, date, j.id, why]);
    for (const l of await refundLines(c, id)) {
      await use(c, l.kind, l.id, l.amount, l.fx_amount, -1);
      await audit(c, ENTITY[l.kind], l.id, 'refund_undone', `${cash(l.fx_amount ?? l.amount, r.currency)} paid back by ${r.number} no longer counts, so ${l.number} is owed back again. ${full(why)}`);
      if (l.kind === 'receipt') await toAllocate(c, l.id);
    }
    if (!o.returned) await c.db.q('update bank_transactions set journal_id = null, match_note = null, matched_at = null, by_hand = true where org_id = $1 and journal_id = $2', [c.org.id, r.journal_id]);
    await audit(c, 'refund', id, 'undone', `${r.number}, ${cash(r.fx_amount ?? r.amount, r.currency)} ${out ? 'to' : 'from'} ${r.party}, ${o.returned ? 'returned by the bank' : 'undone'} by ${j.number}. ${full(why)}`);
  });
}
/** The refund that keeps a receipt from being undone, if there is one. */
export const refundOn = (ctx: Ctx, receiptId: string): Promise<{ number: string } | null> => maybe<{ number: string }>(ctx, 'select r.number from refund_lines l join refunds r on r.id = l.refund_id where l.org_id = $1 and l.receipt_id = $2 and r.cancelled_on is null order by r.number limit 1', [ctx.org.id, receiptId]);
