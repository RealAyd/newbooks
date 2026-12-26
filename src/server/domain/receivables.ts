import { Ctx, UserError, asSystem, inTx, need } from '../context';
import { audit, automated, finishTasks, maybe, nextNumber, noEmail, one, raiseTask, readdress, sendMessage } from '../core';
import { chosen, control, post, postingDate, reverse, Line } from './ledger';
import { afterCredit } from './advance';
import { coverOf, schoolYear } from './cover';
import { sold } from './stock';
import { exchangeLine, linesInPounds, mayUse, rateOn } from './currencies';
import { refundOn, toAllocate } from './refunds';
import { TAX, buyOnly, isTaxCode, registered, vatOn } from './tax-codes';
import { HOME, cash, foreign, inOwn, own, partOf, rateFrom, rateText, toPounds, totals } from '@/lib/currency';
import { addDays, Day, daysBetween, isDay, showDate } from '@/lib/dates';
import { lineTotal, money, qtyText, sum } from '@/lib/money';
import { full, quoting } from '@/lib/words';

export interface SaleLine { description: string; qty: number; unitPrice: number; taxCode: string; accountId: string; departmentId?: string | null; fundId?: string | null; /** An item of stock, when the line sells one or takes one back. */ itemId?: string | null }
/** Prices are in the invoice's own currency. The rate is only given when it isn't the usual one for the day. */
export interface NewSale { kind?: 'invoice' | 'credit_note'; currency?: string; rate?: number | null; customerId: string; date: Day; dueDate?: Day | null; reference?: string; creditsInvoiceId?: string | null; lines: SaleLine[] }

export async function createSale(ctx: Ctx, s: NewSale, issue = true): Promise<{ id: string; number: string }> {
  need(ctx, 'ar.process');
  const kind = s.kind ?? 'invoice', cur = s.currency || HOME;
  if (!isDay(s.date)) throw new UserError('Enter the invoice date.');
  if (s.date > addDays(ctx.today, 31)) throw new UserError('The invoice date is more than a month away. Check it.');
  if (s.dueDate && (!isDay(s.dueDate) || s.dueDate < s.date)) throw new UserError('The due date must be on or after the invoice date.');
  if (!s.lines.length) throw new UserError('Add at least one line.');
  const lines = s.lines.map((l) => {
    if (!l.description.trim()) throw new UserError('Every line needs a description.');
    if (!(l.qty > 0)) throw new UserError(`Enter a quantity for ${l.description}.`);
    if (!Number.isSafeInteger(l.unitPrice) || l.unitPrice < 0) throw new UserError(`Enter a price for ${l.description}.`);
    if (!isTaxCode(l.taxCode)) throw new UserError(`Choose a VAT rate for ${l.description}.`);
    if (buyOnly(l.taxCode)) throw new UserError(`${TAX[l.taxCode].label} is for things you buy. Choose another VAT rate for ${l.description}.`);
    if (!l.accountId) throw new UserError(`Choose an income account for ${l.description}.`);
    const net = lineTotal(l.qty, l.unitPrice);
    return { ...l, net, vat: vatOn(net, l.taxCode) };
  });
  return inTx(ctx, async (c) => {
    const cust = await one(c, 'select * from customers where org_id = $1 and id = $2', [c.org.id, s.customerId], 'Choose a customer.');
    const net = sum(lines, (l) => l.net), vat = sum(lines, (l) => l.vat), gross = net + vat;
    if (gross <= 0) throw new UserError('The total must be more than zero.');
    for (const l of lines) await chosen(c, l.accountId, `Choose an income account for ${l.description}.`, 'an income account');
    if (vat && kind === 'invoice' && !registered(c.org, s.date)) throw new UserError(`${c.org.name} ${c.org.vat_number ? `wasn't registered for VAT on ${showDate(s.date)}` : 'has no VAT number'}, so it can't charge VAT. ${c.org.vat_number ? 'Choose Outside VAT.' : 'Choose No VAT, or add the number in Settings.'}`);
    let rate: number | null = null;
    if (kind === 'credit_note') {
      if (!s.creditsInvoiceId) throw new UserError('Choose the invoice this credit note is for.');
      const i = await one(c, "select * from ar_invoices where org_id = $1 and id = $2 and customer_id = $3 and kind = 'invoice'", [c.org.id, s.creditsInvoiceId, s.customerId], 'That invoice belongs to a different customer.');
      if (i.status === 'draft') throw new UserError(`${i.number} hasn't been issued, so there is nothing to credit. Discard it instead.`);
      const [{ credited }] = await c.db.q<{ credited: number }>("select coalesce(sum(coalesce(fx_gross, gross)),0) as credited from ar_invoices where org_id = $1 and credits_invoice_id = $2 and kind = 'credit_note'", [c.org.id, i.id]);
      if (vat && !i.vat) throw new UserError(`${i.number} had no VAT on it, so the credit note can't have any either.`);
      if (i.currency !== cur) throw new UserError(`${i.number} is in ${i.currency}, so its credit note has to be too.`);
      if (credited + gross > inOwn(i, 'gross')) throw new UserError(`Credit notes can't come to more than the invoice, which was ${own(i, 'gross')}${credited ? ` with ${cash(credited, cur)} already credited` : ''}.`);
      // It takes back what the invoice put in the books, so it uses the invoice's rate.
      rate = i.rate;
    } else rate = await rateOn(c, cur, s.date, s.rate);
    const worth = rate ? linesInPounds(lines, rate) : lines;
    const number = await nextNumber(c, kind === 'invoice' ? 'ar' : 'arcn');
    const due = kind === 'credit_note' ? s.date : s.dueDate ?? addDays(s.date, cust.terms_days);
    const [r] = await c.db.q('insert into ar_invoices (org_id, number, kind, customer_id, invoice_date, due_date, reference, net, vat, gross, credits_invoice_id, currency, rate, fx_net, fx_vat, fx_gross, fx_paid) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) returning id',
      [c.org.id, number, kind, s.customerId, s.date, due, s.reference || null, sum(worth, (l) => l.net), sum(worth, (l) => l.vat), sum(worth, (l) => l.net + l.vat), s.creditsInvoiceId ?? null, cur, rate, ...(rate ? [net, vat, gross, 0] : [null, null, null, null])]);
    let n = 0;
    for (const [k, l] of lines.entries()) {
      const covers = kind === 'invoice' ? coverOf(l.description, s.date, schoolYear(c)) : null;
      await c.db.q('insert into ar_invoice_lines (org_id, invoice_id, line_no, description, qty, unit_price, net, vat, tax_code, account_id, department_id, fund_id, covers_from, covers_to, item_id, fx_unit_price, fx_net, fx_vat) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)',
        [c.org.id, r.id, ++n, l.description.trim(), l.qty, rate ? toPounds(l.unitPrice, rate) : l.unitPrice, worth[k].net, worth[k].vat, l.taxCode, l.accountId, l.departmentId ?? null, l.fundId ?? null, covers?.from ?? null, covers?.to ?? null, l.itemId || null, ...(rate ? [l.unitPrice, l.net, l.vat] : [null, null, null])]);
    }
    await audit(c, 'ar_invoice', r.id, 'created', `${number} created for ${cust.name}, ${cash(gross, cur)}${rate ? `, worth ${money(sum(worth, (l) => l.net + l.vat))} at ${rateText(rate)} to the pound` : ''}`);
    if (issue) await issueSale(c, r.id);
    return { id: r.id, number };
  });
}

export async function issueSale(ctx: Ctx, id: string): Promise<void> {
  need(ctx, 'ar.process');
  await inTx(ctx, async (c) => {
    const i = await one(c, 'select i.*, u.name as customer, u.email from ar_invoices i join customers u on u.id = i.customer_id where i.org_id = $1 and i.id = $2 for update of i', [c.org.id, id]);
    if (i.status !== 'draft') throw new UserError(`${i.number} has already been issued.`);
    const lines = await c.db.q('select * from ar_invoice_lines where invoice_id = $1 order by line_no', [id]);
    const credit = i.kind === 'credit_note';
    const side = (amount: number): Partial<Line> => (credit ? { debit: amount } : { credit: amount });
    const ar = await control(c, 'ar'), vatOut = await control(c, 'vat_out');
    const out: Line[] = [{ accountId: ar.id, ...(credit ? { credit: i.gross } : { debit: i.gross }), customerId: i.customer_id, description: `${i.customer} ${i.number}` }];
    for (const l of lines) out.push({ accountId: l.account_id, ...side(l.net), departmentId: l.department_id, fundId: l.fund_id, customerId: i.customer_id, description: l.description });
    if (i.vat) out.push({ accountId: vatOut.id, ...side(i.vat), customerId: i.customer_id, description: `VAT on ${i.number}` });
    const on = await postingDate(c, i.invoice_date);
    const j = await post(c, { date: on, description: `${i.customer} ${credit ? 'credit note' : 'invoice'} ${i.number}`, source: credit ? 'ar_credit' : 'ar_invoice', sourceId: id, lines: out });
    await c.db.q("update ar_invoices set status = 'issued', journal_id = $2 where id = $1", [id, j.id]);
    await audit(c, 'ar_invoice', id, 'issued', `${i.number} issued and posted by ${j.number}`);
    // What was sold from stock leaves it now, and what a credit note takes back returns to it.
    await sold(c, { invoiceId: id, number: i.number, date: on, credit, creditsInvoiceId: i.credits_invoice_id, lines: lines.filter((l) => l.item_id).map((l) => ({ itemId: l.item_id, qty: l.qty, departmentId: l.department_id, fundId: l.fund_id })) });
    if (credit && i.credits_invoice_id) {
      const t = await one(c, 'select * from ar_invoices where org_id = $1 and id = $2 for update', [c.org.id, i.credits_invoice_id]);
      const use = Math.min(leftOf(t), inOwn(i, 'gross'));
      if (use > 0) await settle(c, t.id, use, i.invoice_date, { credit: id });
      await afterCredit(c, 'sale', t.id, on, i.number);
    }
    await sendMessage(asSystem(c), {
      kind: credit ? 'credit_note' : 'sales_invoice', to: i.email, status: 'queued', entity: 'ar_invoice', entityId: id, customerId: i.customer_id, subject: `${credit ? 'Credit note' : 'Invoice'} ${i.number} from ${c.org.name}`,
      body: `${lines.map((l) => `${qtyText(l.qty)} x ${l.description}: ${cash(inOwn(l, 'net'), i.currency)}`).join('\n')}\n\n${i.vat || registered(c.org, i.invoice_date) ? `Net ${own(i, 'net')}\nVAT ${own(i, 'vat')}${foreign(i) && i.vat ? ` (${money(i.vat)})` : ''}\n` : ''}Total ${own(i, 'gross')}${credit ? '' : `\n\nPlease pay by ${showDate(i.due_date)} and quote ${i.number}.`}\n\n${c.org.name}`,
    });
  });
}

/** A draft has not reached the customer or the ledger, so it can go. Its number is recorded as unused, because gaps in a sequence get asked about. */
export async function discardSale(ctx: Ctx, id: string): Promise<void> {
  need(ctx, 'ar.process');
  await inTx(ctx, async (c) => {
    const i = await one(c, 'select * from ar_invoices where org_id = $1 and id = $2 for update', [c.org.id, id], 'That invoice was not found.');
    if (i.status !== 'draft') throw new UserError(`${i.number} is already in the ledger. Raise a credit note instead.`);
    await c.db.q('delete from ar_invoice_lines where org_id = $1 and invoice_id = $2', [c.org.id, id]);
    await c.db.q('delete from ar_invoices where org_id = $1 and id = $2', [c.org.id, id]);
    await audit(c, 'ar_invoice', id, 'discarded', `${i.number} for ${own(i, 'gross')} was discarded before it was sent. The number will not be used again.`);
  });
}

/** What is still owed on an invoice, or left on a credit note, in its own currency. */
export const leftOf = (i: any): number => inOwn(i, 'gross') - inOwn(i, 'paid');
/** What some of a document's own currency is in the books at. In pounds it is the same amount. */
const carried = (d: { total: number; paid: number; fxTotal: number | null; fxPaid: number | null }, amount: number): number => (d.fxTotal === null ? amount : partOf({ total: d.total, inOwn: d.fxTotal, paid: d.paid, paidInOwn: d.fxPaid! }, amount));
/**
 * Applies an amount to an invoice from a receipt, credit note or write-off, and keeps every side in step. The amount is in the
 * invoice's own currency. When the rate has moved, the money is worth more or less than the invoice was, and that is a gain or a loss.
 */
async function settle(ctx: Ctx, invoiceId: string, amount: number, date: Day, from: { receipt?: string; credit?: string; writeOff?: string }): Promise<void> {
  const i = await one(ctx, 'select * from ar_invoices where org_id = $1 and id = $2 for update', [ctx.org.id, invoiceId]);
  if (amount <= 0 || amount > leftOf(i)) throw new UserError(`${i.number} has ${cash(leftOf(i), i.currency)} outstanding.`);
  // Dated no earlier than both sides reached the ledger, so balances agree at every month end.
  const [{ latest }] = await ctx.db.q<{ latest: Day }>(
    'select max(j.date) as latest from journals j where j.org_id = $1 and j.id in ((select journal_id from ar_invoices where id = $2), (select journal_id from receipts where id = $3), (select journal_id from ar_invoices where id = $4), $5)', [ctx.org.id, invoiceId, from.receipt ?? null, from.credit ?? null, from.writeOff ?? null]);
  if (latest && latest > date) date = latest;
  const fx = foreign(i) ? amount : null, side = carried({ total: i.gross, paid: i.paid, fxTotal: i.fx_gross, fxPaid: i.fx_paid }, amount);
  const r = from.receipt ? await one(ctx, 'select * from receipts where org_id = $1 and id = $2 for update', [ctx.org.id, from.receipt]) : null, k = from.credit ? await one(ctx, 'select * from ar_invoices where org_id = $1 and id = $2 for update', [ctx.org.id, from.credit]) : null;
  const other = r ? carried({ total: r.amount, paid: r.allocated, fxTotal: r.fx_amount, fxPaid: r.fx_allocated }, amount) : k ? carried({ total: k.gross, paid: k.paid, fxTotal: k.fx_gross, fxPaid: k.fx_paid }, amount) : side;
  let entry: string | null = null;
  if (side !== other) {
    const ar = await control(ctx, 'ar'), who = { customerId: i.customer_id }, diff = side - other, description = `Change in exchange rate on ${i.number}, ${r ? `paid by ${r.number}` : `credited by ${k.number}`}`;
    date = await postingDate(ctx, date);
    entry = (await post(ctx, { date, description, source: 'exchange', sourceId: invoiceId, lines: [{ accountId: ar.id, ...(diff > 0 ? { credit: diff } : { debit: -diff }), description, ...who }, ...(await exchangeLine(ctx, diff, description, who))] })).id;
  }
  await ctx.db.q('insert into ar_allocations (org_id, invoice_id, receipt_id, credit_id, write_off_journal_id, amount, date, fx_amount, from_amount, journal_id) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)', [ctx.org.id, invoiceId, from.receipt ?? null, from.credit ?? null, from.writeOff ?? null, side, date, fx, other, entry]);
  await ctx.db.q("update ar_invoices set paid = paid + $2, fx_paid = fx_paid + $4, status = case when paid + $2 = gross then $3 else status end where id = $1", [invoiceId, side, from.writeOff ? 'written_off' : 'paid', fx]);
  if (r) await ctx.db.q('update receipts set allocated = allocated + $2, fx_allocated = fx_allocated + $3 where id = $1', [r.id, other, fx]);
  if (k) await ctx.db.q("update ar_invoices set paid = paid + $2, fx_paid = fx_paid + $3, status = case when paid + $2 = gross then 'paid' else status end where id = $1", [k.id, other, fx]);
  if (amount < leftOf(i)) return;
  await finishTasks(ctx, ['call_customer', 'dispute'], invoiceId);
  if (!(await overdue(ctx, i.customer_id)).size) await finishTasks(ctx, 'chase_customer', i.customer_id);
}

/**
 * What a customer paid, in the currency they paid in: the bank account's unless it is said. When the bank turned it into its own
 * currency, `banked` is what reached the account. The rate is only given when it isn't the usual one for the day.
 */
export interface NewReceipt { customerId: string; date: Day; amount: number; currency?: string; banked?: number | null; rate?: number | null; bankAccountId: string; reference?: string; allocate?: { invoiceId: string; amount: number }[] | 'auto' }
export async function recordReceipt(ctx: Ctx, r: NewReceipt): Promise<{ id: string; number: string; journalId: string; allocated: number }> {
  need(ctx, 'ar.process');
  if (!(r.amount > 0)) throw new UserError('Enter the amount received.');
  if (!isDay(r.date) || r.date > ctx.today) throw new UserError('Enter the date the money arrived, today or earlier.');
  return inTx(ctx, async (c) => {
    const cust = await one(c, 'select * from customers where org_id = $1 and id = $2', [c.org.id, r.customerId], 'Choose a customer.');
    const bank = await one(c, 'select * from bank_accounts where org_id = $1 and id = $2', [c.org.id, r.bankAccountId], 'Choose the bank account it was paid into.');
    const ar = await control(c, 'ar'), cur = r.currency || bank.currency, banked = cur === bank.currency ? r.amount : r.banked ?? 0;
    mayUse(c, cur);
    if (!(banked > 0)) throw new UserError(`Enter what reached ${bank.name} as well, because it was paid in ${cur}.`);
    // One side is in pounds, or the bank's own currency says what it was worth.
    const worth = cur === HOME ? r.amount : bank.currency === HOME ? banked : toPounds(banked, (await rateOn(c, bank.currency, r.date, r.rate))!);
    if (cur !== bank.currency && cur !== HOME) await rateOn(c, cur, r.date, rateFrom(r.amount, worth));
    const number = await nextNumber(c, 'receipt'), fx = cur === HOME ? null : r.amount;
    const [row] = await c.db.q('insert into receipts (org_id, number, customer_id, date, amount, reference, currency, fx_amount, fx_allocated) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id', [c.org.id, number, r.customerId, r.date, worth, r.reference || null, cur, fx, fx && 0]);
    const j = await post(c, { date: await postingDate(c, r.date), description: `Receipt ${number} from ${cust.name}`, source: 'receipt', sourceId: row.id, lines: [{ accountId: bank.account_id, debit: worth, customerId: r.customerId, fxAmount: bank.currency === HOME ? null : banked }, { accountId: ar.id, credit: worth, customerId: r.customerId }] });
    await c.db.q('update receipts set journal_id = $2 where id = $1', [row.id, j.id]);
    let plan = r.allocate === 'auto' || !r.allocate ? await planAllocation(c, r.customerId, r.amount, r.reference ?? '', cur) : r.allocate;
    plan = plan.filter((p) => p.amount > 0);
    if (sum(plan, (p) => p.amount) > r.amount) throw new UserError('You have allocated more than was received.');
    for (const p of plan) { await mayPay(c, p.invoiceId, { customer_id: r.customerId, currency: cur, number }); await settle(c, p.invoiceId, p.amount, r.date, { receipt: row.id }); }
    const allocated = sum(plan, (p) => p.amount);
    await audit(c, 'receipt', row.id, 'recorded', `${number}: ${cash(r.amount, cur)} from ${cust.name}${fx ? `, worth ${money(worth)}` : ''}${allocated < r.amount ? `, ${cash(r.amount - allocated, cur)} not yet allocated` : ''}`);
    if (allocated < r.amount) await toAllocate(c, row.id);
    return { id: row.id, number, journalId: j.id, allocated };
  });
}

/** What a customer paid can only go against an invoice of theirs that has been issued, and only in its own currency. Anything else would need a rate that nobody agreed. */
async function mayPay(ctx: Ctx, invoiceId: string, r: { customer_id: string; currency: string; number: string }): Promise<void> {
  const i = await one(ctx, 'select number, kind, status, customer_id, currency from ar_invoices where org_id = $1 and id = $2', [ctx.org.id, invoiceId], 'That invoice was not found.');
  if (i.customer_id !== r.customer_id) throw new UserError(`${i.number} belongs to a different customer.`);
  if (i.kind !== 'invoice') throw new UserError(`${i.number} is a credit note, so it can't be paid.`);
  if (i.status === 'draft') throw new UserError(`${i.number} hasn't been issued, so nothing can be paid against it.`);
  if (i.currency !== r.currency) throw new UserError(`${i.number} is in ${i.currency} and ${r.number} is in ${r.currency}, so one can't settle the other.`);
}
/** Invoice numbers quoted first, then an exact amount, then an exact total. If none fits, a person decides. */
export async function planAllocation(ctx: Ctx, customerId: string, amount: number, text: string, currency: string = HOME): Promise<{ invoiceId: string; amount: number }[]> {
  const open = await ctx.db.q<{ id: string; number: string; left: number }>("select id, number, coalesce(fx_gross - fx_paid, gross - paid) as left from ar_invoices where org_id = $1 and customer_id = $2 and currency = $3 and kind = 'invoice' and status = 'issued' and gross > paid order by due_date, number", [ctx.org.id, customerId, currency]);
  const quoted = quoting(open, (o) => o.number)(text);
  const fill = (xs: typeof open) => { let left = amount; const out: { invoiceId: string; amount: number }[] = []; for (const x of xs) { const a = Math.min(left, x.left); if (a > 0) { out.push({ invoiceId: x.id, amount: a }); left -= a; } } return out; };
  if (quoted.length) return fill(quoted);
  const exact = open.filter((o) => o.left === amount);
  if (exact.length === 1) return fill(exact);
  if (open.length && sum(open, (o) => o.left) === amount) return fill(open);
  return [];
}

export async function allocate(ctx: Ctx, receiptId: string, parts: { invoiceId: string; amount: number }[]): Promise<void> {
  need(ctx, 'ar.process');
  await inTx(ctx, async (c) => {
    const r = await one(c, 'select * from receipts where org_id = $1 and id = $2 for update', [c.org.id, receiptId]);
    if (r.cancelled_on) throw new UserError(`${r.number} was undone, so it can't pay anything.`);
    const use = parts.filter((p) => p.amount > 0);
    if (!use.length) throw new UserError('Enter an amount against at least one invoice.');
    const free = inOwn(r, 'amount') - inOwn(r, 'allocated');
    if (sum(use, (p) => p.amount) > free) throw new UserError(`Only ${cash(free, r.currency)} of this receipt is left to allocate.`);
    for (const p of use) {
      await mayPay(c, p.invoiceId, r as { customer_id: string; currency: string; number: string });
      await settle(c, p.invoiceId, p.amount, c.today, { receipt: receiptId });
    }
    await audit(c, 'receipt', receiptId, 'allocated', `${cash(sum(use, (p) => p.amount), r.currency)} of ${r.number} allocated`);
    await toAllocate(c, receiptId);
  });
}
/** Uses what is left on a credit note against something else the same customer owes. */
export async function useCredit(ctx: Ctx, creditId: string, parts: { invoiceId: string; amount: number }[]): Promise<void> {
  need(ctx, 'ar.process');
  await inTx(ctx, async (c) => {
    const k = await one(c, 'select * from ar_invoices where org_id = $1 and id = $2 for update', [c.org.id, creditId], 'That credit note was not found.');
    if (k.kind !== 'credit_note') throw new UserError(`${k.number} isn't a credit note.`);
    if (k.status === 'draft') throw new UserError(`${k.number} hasn't been issued, so it can't be used yet.`);
    const use = parts.filter((p) => p.amount > 0), free = leftOf(k);
    if (!use.length) throw new UserError('Enter an amount against at least one invoice.');
    if (sum(use, (p) => p.amount) > free) throw new UserError(free ? `Only ${cash(free, k.currency)} of ${k.number} is left to use.` : `Nothing of ${k.number} is left to use.`);
    for (const p of use) {
      await mayPay(c, p.invoiceId, k as { customer_id: string; currency: string; number: string });
      await settle(c, p.invoiceId, p.amount, c.today, { credit: creditId });
      const i = await one<{ number: string }>(c, 'select number from ar_invoices where org_id = $1 and id = $2', [c.org.id, p.invoiceId]);
      await audit(c, 'ar_invoice', p.invoiceId, 'credited', `${cash(p.amount, k.currency)} of ${k.number} used against ${i.number}`);
      await audit(c, 'ar_invoice', creditId, 'used', `${cash(p.amount, k.currency)} of ${k.number} used against ${i.number}`);
    }
  });
}

/**
 * Takes back a receipt that belonged to someone else, or that the bank returned. The invoices it paid are owed again.
 * After a mistake the bank line is freed so it can be matched properly. After a return it stays, because the money did arrive.
 */
export async function undoReceipt(ctx: Ctx, id: string, o: { reason: string; date?: Day | null; returned?: boolean }): Promise<void> {
  need(ctx, 'ar.process');
  const why = o.reason.trim();
  if (!why) throw new UserError('Say why it is being undone.');
  await inTx(ctx, async (c) => {
    const r = await one(c, 'select r.*, u.name as customer, j.source, j.date as posted from receipts r join customers u on u.id = r.customer_id left join journals j on j.id = r.journal_id where r.org_id = $1 and r.id = $2 for update of r', [c.org.id, id], 'That receipt was not found.');
    if (r.cancelled_on) throw new UserError(`${r.number} has already been undone.`);
    if (r.source !== 'receipt') throw new UserError(`${r.number} came in with the opening balances, so it can't be undone here. Correct it with a journal.`);
    const gone = await refundOn(c, id);
    if (gone) throw new UserError(`Some of ${r.number} was paid back by ${gone.number}. Undo that first.`);
    const want: Day = o.date ?? r.posted;
    if (!isDay(want) || want < r.posted || want > c.today) throw new UserError(`Enter a date between ${showDate(r.posted)}, when it was recorded, and today.`);
    const date = await postingDate(c, want), j = await reverse(c, r.journal_id, date, why);
    const back = await c.db.q("update ar_invoices i set paid = i.paid - a.amount, fx_paid = i.fx_paid - a.fx_amount, status = 'issued' from (select invoice_id, sum(amount) as amount, sum(fx_amount) as fx_amount from ar_allocations where org_id = $1 and receipt_id = $2 group by invoice_id) a where i.id = a.invoice_id returning i.id, i.number, i.currency, a.amount, a.fx_amount", [c.org.id, id]);
    // What the rate had done to them goes back too, no earlier than it was posted.
    for (const x of await c.db.q<{ journal_id: string; date: Day }>('select a.journal_id, k.date from ar_allocations a join journals k on k.id = a.journal_id where a.org_id = $1 and a.receipt_id = $2 order by k.number', [c.org.id, id])) await reverse(c, x.journal_id, await postingDate(c, x.date > date ? x.date : date), why);
    await c.db.q('update receipts set cancelled_on = $2, cancel_journal_id = $3, cancel_reason = $4 where id = $1', [id, date, j.id, why]);
    if (!o.returned) await c.db.q('update bank_transactions set journal_id = null, match_note = null, matched_at = null, by_hand = true where org_id = $1 and journal_id = $2', [c.org.id, r.journal_id]);
    await finishTasks(c, 'allocate_receipt', id, 'cancelled');
    for (const i of back) await audit(c, 'ar_invoice', i.id, 'receipt_undone', `${own(i, 'amount')} from ${r.number} no longer counts, so ${i.number} is owed again. ${why}`);
    await audit(c, 'receipt', id, 'undone', `${r.number}, ${own(r, 'amount')} from ${r.customer}, undone by ${j.number}. ${why}`);
  });
}

export async function setSaleDispute(ctx: Ctx, id: string, disputed: boolean, reason = ''): Promise<void> {
  need(ctx, 'ar.process');
  if (disputed && !reason.trim()) throw new UserError('Record what the customer disputes.');
  await inTx(ctx, async (c) => {
    const i = await one(c, 'select i.*, u.name as customer from ar_invoices i join customers u on u.id = i.customer_id where i.org_id = $1 and i.id = $2 for update of i', [c.org.id, id]);
    if (i.status !== 'issued') throw new UserError(`${i.number} is ${i.status === 'draft' ? 'not issued yet' : 'already settled'}.`);
    await c.db.q('update ar_invoices set disputed = $2, dispute_reason = $3 where id = $1', [id, disputed, disputed ? reason : null]);
    await audit(c, 'ar_invoice', id, disputed ? 'disputed' : 'dispute_settled', `${i.number} ${disputed ? `disputed: ${reason}. Reminders have stopped.` : 'is no longer disputed. Reminders will resume.'}`);
    // They have answered, so there is nobody to ring about a reminder.
    if (disputed) await finishTasks(c, 'call_customer', id);
    if (disputed) await raiseTask(asSystem(c), { kind: 'dispute', title: `Settle the dispute on ${i.number}`, detail: `${i.customer}: ${reason}`, entity: 'ar_invoice', entityId: id, role: 'finance_manager', due: addDays(c.today, 7) });
    else await finishTasks(c, 'dispute', id);
  });
}

export async function writeOff(ctx: Ctx, id: string, reason: string): Promise<void> {
  need(ctx, 'journal.approve');
  if (!reason.trim()) throw new UserError('Record why this debt can\'t be collected.');
  await inTx(ctx, async (c) => {
    const i = await one(c, 'select * from ar_invoices where org_id = $1 and id = $2 for update', [c.org.id, id]);
    const left = i.gross - i.paid;
    if (i.status !== 'issued' || i.kind !== 'invoice' || left <= 0) throw new UserError(`${i.number} has nothing outstanding to write off.`);
    const ar = await control(c, 'ar'), bad = await control(c, 'bad_debt');
    const dept = await maybe<{ department_id: string }>(c, 'select department_id from ar_invoice_lines where invoice_id = $1 and department_id is not null order by net desc, line_no limit 1', [id]);
    const j = await post(c, { date: c.today, description: `Written off: ${i.number}. ${reason}`, source: 'write_off', sourceId: id, lines: [{ accountId: bad.id, debit: left, customerId: i.customer_id, departmentId: dept?.department_id }, { accountId: ar.id, credit: left, customerId: i.customer_id }] });
    await settle(c, id, leftOf(i), c.today, { writeOff: j.id });
    await audit(c, 'ar_invoice', id, 'written_off', `${i.number}: ${cash(leftOf(i), i.currency)}${foreign(i) ? `, in the books at ${money(left)},` : ''} written off. ${reason}`);
  });
}

// Chasing --------------------------------------------------------------------------------------

const STAGES = [{ stage: 3, after: 30 }, { stage: 2, after: 14 }, { stage: 1, after: 3 }], APART = 7;
export const stageFor = (daysLate: number): number => STAGES.find((s) => daysLate >= s.after)?.stage ?? 0;
/** The reminder an invoice is ready for, or 0. They go in order and a week apart, so the first thing a customer hears is never a final demand. */
const nextStage = (i: { due_date: Day; chase_stage: number; last_chased: Day | null }, today: Day): number =>
  (stageFor(daysBetween(i.due_date, today)) > i.chase_stage && (!i.last_chased || daysBetween(i.last_chased, today) >= APART) ? i.chase_stage + 1 : 0);
/** Everything late and not in dispute, for each customer. */
async function overdue(ctx: Ctx, customerId: string | null = null): Promise<Map<string, any[]>> {
  const rows = await ctx.db.q("select i.*, u.name as customer, u.email, u.chase from ar_invoices i join customers u on u.id = i.customer_id where i.org_id = $1 and i.kind = 'invoice' and i.status = 'issued' and i.gross > i.paid and not i.disputed and i.due_date < $2 and ($3::uuid is null or i.customer_id = $3) order by i.customer_id, i.due_date, i.number", [ctx.org.id, ctx.today, customerId]);
  const by = new Map<string, any[]>();
  for (const r of rows) by.set(r.customer_id, [...(by.get(r.customer_id) ?? []), r]);
  return by;
}
async function chased(ctx: Ctx, i: any, stage: number, said: string): Promise<void> {
  await ctx.db.q('update ar_invoices set chase_stage = $2, last_chased = $3 where id = $1', [i.id, stage, ctx.today]);
  await audit(ctx, 'ar_invoice', i.id, 'chased', said);
}
/** For a customer somebody has rung or written to themselves. It counts as the next reminder, so the one after it comes in its turn. */
export async function chasedByHand(ctx: Ctx, customerId: string, how: string): Promise<void> {
  need(ctx, 'ar.process');
  const said = how.trim();
  if (said.length < 3) throw new UserError('Say how you chased them, and what they said.');
  await inTx(ctx, async (c) => {
    const inv = (await overdue(c, customerId)).get(customerId);
    if (!inv) throw new UserError('Nothing they owe is late.');
    for (const i of inv) { await chased(c, i, nextStage(i, c.today) || i.chase_stage, `${i.customer} chased about ${i.number}. ${full(said)}`); await finishTasks(c, 'call_customer', i.id); }
    await audit(c, 'customer', customerId, 'chased', `${inv[0].customer} chased for ${totals(inv, leftOf)}. ${full(said)}`);
    await finishTasks(c, 'chase_customer', customerId);
  });
}
/** One message per customer covering everything overdue, sent only when something has reached a new stage. Somebody who can't be emailed becomes a task. */
export async function chaseOverdue(ctx: Ctx): Promise<number> {
  const byHand: string[] = [];
  let sent = 0;
  for (const [customerId, inv] of await overdue(ctx)) {
    const moved = inv.filter((i) => nextStage(i, ctx.today));
    if (!inv[0].chase || !moved.length) continue;
    const stage = Math.max(...moved.map((i) => nextStage(i, ctx.today))), total = totals(inv, leftOf), not = noEmail(ctx, inv[0].customer, inv[0].email);
    if (not) {
      byHand.push(customerId);
      await raiseTask(ctx, { kind: 'chase_customer', title: `Chase ${inv[0].customer} for ${total}`, detail: `${not}, so NewBooks can't remind them. ${inv.slice(0, 5).map((i) => `${i.number} was due on ${showDate(i.due_date)}`).join(', ')}${inv.length > 5 ? `, and ${inv.length - 5} more` : ''}.`, entity: 'customer', entityId: customerId, role: 'finance_assistant', due: addDays(ctx.today, 3) });
      continue;
    }
    const list = inv.map((i) => `${i.number}, due ${showDate(i.due_date)}: ${cash(leftOf(i), i.currency)}`).join('\n');
    const open = stage === 1 ? `Our records show ${total} is now overdue. If you have paid in the last few days, please ignore this message.` : stage === 2 ? `We contacted you recently about ${total} that is overdue. Please arrange payment, or tell us if there is a problem with any of these invoices.` : `${total} remains unpaid and is now seriously overdue. Please pay within seven days or call us to agree a plan.`;
    await sendMessage(ctx, { kind: 'chase', to: inv[0].email, status: 'queued', entity: 'customer', entityId: customerId, customerId, subject: stage === 3 ? `Overdue account with ${ctx.org.name}: please respond` : `Payment reminder from ${ctx.org.name}`, body: `${open}\n\n${list}\n\nTotal ${total}\n\nPlease quote the invoice number when you pay.\n\nCredit control\n${ctx.org.name}` });
    for (const i of moved) {
      const s = nextStage(i, ctx.today);
      await chased(ctx, i, s, `Reminder ${s} prepared for ${i.customer}, ${daysBetween(i.due_date, ctx.today)} days after ${i.number} was due`);
      if (s === 3) await raiseTask(ctx, { kind: 'call_customer', title: `Call ${i.customer} about ${i.number}`, detail: `${cash(leftOf(i), i.currency)} was due on ${showDate(i.due_date)}, and two reminders have gone unanswered.`, entity: 'ar_invoice', entityId: i.id, role: 'finance_manager', due: addDays(ctx.today, 2), high: true });
    }
    await automated(ctx, 'chase', 'customer', customerId);
    sent++;
  }
  // Nobody has to chase someone who has paid, or who can be emailed after all.
  await ctx.db.q("update tasks set status = 'done', done_at = nb_now() where org_id = $1 and kind = 'chase_customer' and status = 'open' and not entity_id = any($2::uuid[])", [ctx.org.id, byHand]);
  return sent;
}

// Open items at any date -------------------------------------------------------------------------

/** What a refund has settled by a day, of the document whose row goes by the given name. */
const givenBack = (kind: 'receipt' | 'sale' | 'bill', d: string): string => `(select coalesce(sum(l.amount),0)::bigint as gone, coalesce(sum(coalesce(l.fx_amount, l.amount)),0)::bigint as fx_gone from refund_lines l join refunds f on f.id = l.refund_id where l.${kind}_id = ${d}.id and l.date <= $2 and (f.cancelled_on is null or f.cancelled_on > $2))`;
/** Money given back before what it settles was in the books. Until then whoever has it owes it. */
const paidEarly = (side: 'customer' | 'supplier'): string => `select f.id, f.number, coalesce(f.reference, f.number), u.id, u.name, f.date, f.date, f.amount, 'refund', false, f.currency, sum(l.amount)::bigint, sum(coalesce(l.fx_amount, l.amount))::bigint
       from refund_lines l join refunds f on f.id = l.refund_id join ${side}s u on u.id = f.${side}_id join journals j on j.id = f.journal_id
       where l.org_id = $1 and l.date > $2 and j.date <= $2 and (f.cancelled_on is null or f.cancelled_on > $2) group by f.id, u.id`;
/** `outstanding` is in pounds, as the ledger has it. `left` is what is owed in the document's own currency. */
export interface OpenItem { id: string; number: string; ref: string; party_id: string; party: string; date: Day; due: Day; gross: number; outstanding: number; currency: string; left: number; disputed: boolean; kind: string }
/**
 * What was owed on any day, item by item. Years of settled invoices can't change the answer, so only two kinds are
 * looked at: items not settled now, and items whose settlement changed after the day asked about.
 */
export async function openSales(ctx: Ctx, at: Day): Promise<OpenItem[]> {
  return ctx.db.q<OpenItem>(
    `with later as (
       select a.invoice_id, a.credit_id, a.receipt_id from ar_allocations a where a.org_id = $1 and a.date > $2
       union all select a.invoice_id, a.credit_id, a.receipt_id from receipts r join ar_allocations a on a.receipt_id = r.id where r.org_id = $1 and r.cancelled_on > $2
       union all select null, l.sale_id, l.receipt_id from refund_lines l where l.org_id = $1 and l.date > $2 and l.bill_id is null
       union all select null, l.sale_id, l.receipt_id from refunds f join refund_lines l on l.refund_id = f.id where f.org_id = $1 and f.cancelled_on > $2 and l.bill_id is null
     ), look as (
       select id from ar_invoices where org_id = $1 and paid < gross union select id from receipts where org_id = $1 and allocated < amount
       union select invoice_id from later where invoice_id is not null union select credit_id from later where credit_id is not null union select receipt_id from later where receipt_id is not null
     )
     select * from (
       select i.id, i.number, i.number as ref, u.id as party_id, u.name as party, i.invoice_date as date, i.due_date as due, i.gross, i.kind, i.disputed, i.currency,
         (case when i.kind = 'credit_note' then -1 else 1 end) * (i.gross - t.used - b.gone) as outstanding, (case when i.kind = 'credit_note' then -1 else 1 end) * (coalesce(i.fx_gross, i.gross) - t.fx_used - b.fx_gone) as left
       from look k join ar_invoices i on i.id = k.id cross join lateral ${givenBack('sale', 'i')} b
         cross join lateral (select coalesce(sum(case when a.invoice_id = i.id then a.amount else a.from_amount end),0)::bigint as used, coalesce(sum(coalesce(a.fx_amount, a.amount)),0)::bigint as fx_used from ar_allocations a left join receipts x on x.id = a.receipt_id where (a.invoice_id = i.id or a.credit_id = i.id) and a.date <= $2 and (x.cancelled_on is null or x.cancelled_on > $2)) t
         join customers u on u.id = i.customer_id join journals j on j.id = i.journal_id where i.org_id = $1 and j.date <= $2
       union all
       select r.id, r.number, coalesce(r.reference, r.number), u.id, u.name, r.date, r.date, r.amount, 'receipt', false, r.currency, -(r.amount - t.used - b.gone), -(coalesce(r.fx_amount, r.amount) - t.fx_used - b.fx_gone)
       from look k join receipts r on r.id = k.id cross join lateral ${givenBack('receipt', 'r')} b
         cross join lateral (select coalesce(sum(a.from_amount),0)::bigint as used, coalesce(sum(coalesce(a.fx_amount, a.amount)),0)::bigint as fx_used from ar_allocations a where a.receipt_id = r.id and a.date <= $2) t
         join customers u on u.id = r.customer_id join journals j on j.id = r.journal_id where r.org_id = $1 and j.date <= $2 and (r.cancelled_on is null or r.cancelled_on > $2)
       union all ${paidEarly('customer')}) x
     where outstanding <> 0 order by party, due, number`, [ctx.org.id, at]);
}
export async function openPurchases(ctx: Ctx, at: Day): Promise<OpenItem[]> {
  return ctx.db.q<OpenItem>(
    `with look as (
       select id from ap_invoices where org_id = $1 and paid < gross
       union select a.invoice_id from payments p join journals pj on pj.id = p.journal_id join payment_allocations a on a.payment_id = p.id where p.org_id = $1 and pj.org_id = $1 and pj.date > $2
       union select a.invoice_id from payments p join payment_allocations a on a.payment_id = p.id where p.org_id = $1 and p.cancelled_on > $2
       union select l.bill_id from refund_lines l where l.org_id = $1 and l.date > $2 and l.bill_id is not null
       union select l.bill_id from refunds f join refund_lines l on l.refund_id = f.id where f.org_id = $1 and f.cancelled_on > $2 and l.bill_id is not null
     )
     select * from (
       select i.id, i.number, i.supplier_ref as ref, s.id as party_id, s.name as party, i.invoice_date as date, i.due_date as due, i.gross, i.kind, i.disputed, i.currency,
         (case when i.kind = 'credit_note' then -1 else 1 end) * i.gross - t.used + b.gone as outstanding, (case when i.kind = 'credit_note' then -1 else 1 end) * coalesce(i.fx_gross, i.gross) - t.fx_used + b.fx_gone as left
       from look k join ap_invoices i on i.id = k.id cross join lateral ${givenBack('bill', 'i')} b
         cross join lateral (select coalesce(sum(a.amount),0)::bigint as used, coalesce(sum(coalesce(a.fx_amount, a.amount)),0)::bigint as fx_used from payment_allocations a join payments p on p.id = a.payment_id join journals pj on pj.id = p.journal_id where a.invoice_id = i.id and pj.date <= $2 and (p.cancelled_on is null or p.cancelled_on > $2)) t
         join suppliers s on s.id = i.supplier_id join journals j on j.id = i.journal_id where i.org_id = $1 and j.date <= $2
       union all ${paidEarly('supplier')}) x
     where outstanding <> 0 order by party, due, number`, [ctx.org.id, at]);
}
export const BUCKETS = ['Not due', '1 to 30', '31 to 60', '61 to 90', 'Over 90'] as const;
export const bucketOf = (due: Day, at: Day): number => { const d = daysBetween(due, at); return d <= 0 ? 0 : d <= 30 ? 1 : d <= 60 ? 2 : d <= 90 ? 3 : 4; };
export interface Aged { party_id: string; party: string; buckets: number[]; total: number }
export function age(items: OpenItem[], at: Day): Aged[] {
  const m = new Map<string, Aged>();
  for (const i of items) {
    const a = m.get(i.party_id) ?? { party_id: i.party_id, party: i.party, buckets: [0, 0, 0, 0, 0], total: 0 };
    a.buckets[bucketOf(i.due, at)] += i.outstanding; a.total += i.outstanding; m.set(i.party_id, a);
  }
  return [...m.values()].sort((a, b) => b.total - a.total);
}

export interface CustomerIn { currency?: string; abroad?: string | null; name: string; email?: string; address?: string; termsDays: number; chase: boolean }
export async function saveCustomer(ctx: Ctx, s: CustomerIn, id?: string): Promise<string> {
  need(ctx, 'ar.process');
  if (!s.name.trim()) throw new UserError('Enter the customer\'s name.');
  if (s.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s.email)) throw new UserError('Enter a valid email address, or leave it empty.');
  if (!Number.isInteger(s.termsDays) || s.termsDays < 0 || s.termsDays > 365) throw new UserError('Payment terms must be between 0 and 365 days.');
  mayUse(ctx, s.currency || HOME);
  const more = [s.currency || HOME, ['services', 'goods'].includes(s.abroad ?? '') ? s.abroad : null];
  return inTx(ctx, async (c) => {
    if (id) {
      const old = await one(c, 'select email from customers where org_id = $1 and id = $2 for update', [c.org.id, id]);
      await c.db.q('update customers set name = $2, email = $3, terms_days = $4, chase = $5, address = $6, currency = $7, abroad = $8 where id = $1', [id, s.name.trim(), s.email || null, s.termsDays, s.chase, s.address?.trim() || null, ...more]);
      await readdress(c, 'customer_id', id, old.email, s.email || null);
      await audit(c, 'customer', id, 'updated', `${s.name} updated`);
      return id;
    }
    const base = s.name.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6) || 'CUS';
    const [{ n }] = await c.db.q<{ n: number }>('select count(*) as n from customers where org_id = $1 and code like $2', [c.org.id, `${base}%`]);
    const [r] = await c.db.q('insert into customers (org_id, code, name, email, terms_days, chase, address, currency, abroad) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id', [c.org.id, `${base}${String(n + 1).padStart(2, '0')}`, s.name.trim(), s.email || null, s.termsDays, s.chase, s.address?.trim() || null, ...more]);
    await audit(c, 'customer', r.id, 'created', `${s.name} added`);
    return r.id as string;
  });
}
