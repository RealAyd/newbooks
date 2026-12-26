import { Ctx, UserError, asSystem, inTx, need, allowed, byOnePerson } from '../context';
import { audit, automated, finishTasks, knowsFiles, maybe, nextNumber, one, raiseTask, readdress, remind, second, sendMessage, signOff, turnedDown, unsend, whose } from '../core';
import { chosen, control, post, postingDate, reverse, withdrawAccruals, Line } from './ledger';
import { exchangeLine, linesInPounds, mayUse, rateOn } from './currencies';
import { afterCredit } from './advance';
import { askFor, costLess } from './assets';
import { VAT_BACK, VAT_KEPT, similarity, suggestAccount } from './coding';
import { coverOf, schoolYear } from './cover';
import { TAX, type Position, costOf, isTaxCode, reclaims, reverseVat, sellOnly, toBill, vatOn } from './tax-codes';
import { Contract, agreedCharge, couldBe, unsettled } from './contracts';
import { askReceiver } from './purchasing';
import { heldOf, repriced, stockAccount } from './stock';
import { paidBack } from './refunds';
import { dashed, inShort } from '@/lib/bank';
import { addDays, Day, isDay, relative, showDate } from '@/lib/dates';
import { HOME, both, cash, foreign, inOwn, nameOf, own, rateFrom, rateText, toPounds } from '@/lib/currency';
import { lineTotal, money, qtyText, sum } from '@/lib/money';
import { bare, full, listed, quoting, upper } from '@/lib/words';

export interface InvoiceLineIn { description: string; qty: number; unitPrice: number; net?: number; vat?: number; taxCode: string; accountId?: string | null; departmentId?: string | null; fundId?: string | null }
/**
 * Amounts are in the document's own currency. The rate is only given when it isn't the usual one for its date. A UK supplier who bills
 * in another currency has to say what the VAT is in pounds, and that is the figure to reclaim.
 */
export interface InvoiceIn {
  currency?: string; rate?: number | null; vatInPounds?: number | null;
  kind?: 'invoice' | 'credit_note'; supplierId: string; supplierRef: string; invoiceDate: Day; dueDate?: Day | null;
  poNumber?: string | null; creditsRef?: string | null; departmentId?: string | null;
  lines: InvoiceLineIn[]; vat?: number | null; gross?: number | null; source?: 'manual' | 'upload' | 'email' | 'import'; extraction?: object; documentId?: string | null;
  /** Nobody here has looked at it. A bill still has to be matched or approved, but a credit note takes money off what somebody is owed there and then. */ unseen?: boolean;
}
export interface ApInvoice {
  id: string; number: string; kind: 'invoice' | 'credit_note'; supplier_id: string; supplier_ref: string; invoice_date: Day; due_date: Day; received_date: Day;
  net: number; vat: number; gross: number; paid: number; status: 'captured' | 'on_hold' | 'approval' | 'posted' | 'paid' | 'rejected'; hold_reason: string | null; disputed: boolean; /** NewBooks stopped it by itself, because it charges for more than is here. */ short: boolean;
  po_id: string | null; credits_invoice_id: string | null; department_id: string | null; journal_id: string | null; override_reason: string | null; extraction: any;
  currency: string; rate: number | null; fx_net: number | null; fx_vat: number | null; fx_gross: number | null; fx_paid: number | null;
}

const getInvoice = (ctx: Ctx, id: string, lock = false): Promise<ApInvoice> => one<ApInvoice>(ctx, `select * from ap_invoices where org_id = $1 and id = $2${lock ? ' for update' : ''}`, [ctx.org.id, id], 'That invoice was not found.');
const plural = (n: number, w: string) => `${qtyText(n)} ${w}${n === 1 ? '' : 's'}`;

/** Registers an invoice or credit note, links it to its order, and runs the match. */
/** The same number from the same supplier, however it is punctuated. */
export const recorded = (ctx: Ctx, supplierId: string, kind: 'invoice' | 'credit_note', ref: string) => maybe<{ id: string; number: string; gross: number; currency: string; fx_gross: number | null }>(ctx, "select id, number, gross, currency, fx_gross from ap_invoices where org_id = $1 and supplier_id = $2 and kind = $3 and status <> 'rejected' and upper(regexp_replace(supplier_ref, '[^A-Za-z0-9]', '', 'g')) = upper(regexp_replace($4, '[^A-Za-z0-9]', '', 'g'))", [ctx.org.id, supplierId, kind, ref]);
export async function captureInvoice(ctx: Ctx, i: InvoiceIn): Promise<{ id: string; number: string; status: string }> {
  need(ctx, 'ap.process');
  const kind = i.kind ?? 'invoice';
  const what = kind === 'invoice' ? 'invoice' : 'credit note', cur = i.currency || HOME, say = (n: number) => cash(n, cur);
  if (!i.supplierRef.trim()) throw new UserError(`Enter the supplier's ${what} number.`);
  if (!isDay(i.invoiceDate)) throw new UserError(`Enter the ${what} date.`);
  if (i.invoiceDate > addDays(ctx.today, 31)) throw new UserError(`${showDate(i.invoiceDate)} is more than a month away. Check the ${what} date.`);
  if (i.dueDate && !isDay(i.dueDate)) throw new UserError('Enter a valid due date.');
  if (!i.lines.length) throw new UserError('Add at least one line.');
  return inTx(ctx, async (c) => {
    const s = await one(c, 'select * from suppliers where org_id = $1 and id = $2', [c.org.id, i.supplierId], 'Choose a supplier.');
    const dup = await recorded(c, i.supplierId, kind, i.supplierRef);
    if (dup) throw new UserError(`${s.name} ${what} ${i.supplierRef} is already recorded as ${dup.number}. It has not been entered again.`);

    const credits = i.creditsRef ? await maybe<ApInvoice>(c, "select * from ap_invoices where org_id = $1 and supplier_id = $2 and kind = 'invoice' and status <> 'rejected' and upper(regexp_replace(supplier_ref, '[^A-Za-z0-9]', '', 'g')) = upper(regexp_replace($3, '[^A-Za-z0-9]', '', 'g'))", [c.org.id, i.supplierId, i.creditsRef]) : null;
    if (i.creditsRef && !credits) throw new UserError(`No invoice ${i.creditsRef} is recorded for ${s.name}.`);
    if (credits && credits.currency !== cur) throw new UserError(`${credits.number} is in ${credits.currency}, so its credit note has to be too.`);
    // A credit note takes back what the invoice put in the books, so it uses the invoice's rate.
    mayUse(c, cur);
    const rate = credits ? credits.rate : await rateOn(c, cur, i.invoiceDate, i.rate);

    const lines = i.lines.map((l) => {
      if (!l.description.trim()) throw new UserError('Every line needs a description.');
      if (!(l.qty > 0)) throw new UserError(`Enter a quantity for ${l.description}.`);
      if (!isTaxCode(l.taxCode)) throw new UserError(`Choose a VAT rate for ${l.description}.`);
      if (sellOnly(l.taxCode)) throw new UserError(`${TAX[l.taxCode].label} is for things you sell. Choose another VAT rate for ${l.description}.`);
      const net = l.net ?? lineTotal(l.qty, l.unitPrice);
      if (Math.abs(net - lineTotal(l.qty, l.unitPrice)) > 1) throw new UserError(`${l.description}: ${qtyText(l.qty)} at ${say(l.unitPrice)} is ${say(lineTotal(l.qty, l.unitPrice))}, but the line says ${say(net)}.`);
      return { ...l, net, vat: l.vat ?? vatOn(net, l.taxCode) };
    });
    const net = sum(lines, (l) => l.net);
    let vat = sum(lines, (l) => l.vat);
    if (i.vat !== null && i.vat !== undefined && i.vat !== vat) {
      // Suppliers may round VAT on the total rather than by line. Allow a penny a line and carry it on the largest line.
      if (Math.abs(i.vat - vat) > Math.max(1, lines.length)) throw new UserError(`VAT on the lines comes to ${say(vat)}, but the ${what} says ${say(i.vat)}. Check the VAT rates.`);
      const big = lines.filter((l) => l.vat > 0).sort((a, b) => b.net - a.net)[0] ?? lines[0];
      big.vat += i.vat - vat; vat = i.vat;
    }
    const gross = net + vat;
    if (i.gross !== null && i.gross !== undefined && i.gross !== gross) throw new UserError(`The lines and VAT add up to ${say(gross)}, but the ${what} total is ${say(i.gross)}. Check the amounts.`);
    if (gross <= 0) throw new UserError(`The ${what} total must be more than zero.`);
    if (rate && vat && i.vatInPounds != null && Math.abs(i.vatInPounds - toPounds(vat, rate)) > Math.max(100, toPounds(vat, rate) / 10)) throw new UserError(`VAT of ${say(vat)} is about ${money(toPounds(vat, rate))} at ${rateText(rate)} to the pound, but ${money(i.vatInPounds)} was entered as the VAT in pounds. Check both.`);
    const worth = rate ? linesInPounds(lines, rate, i.vatInPounds) : lines, inBooks = { net: sum(worth, (l) => l.net), vat: sum(worth, (l) => l.vat) };
    if (inBooks.net + inBooks.vat <= 0) throw new UserError(`${say(gross)} is worth less than a penny.`);

    let po = i.poNumber ? await maybe(c, 'select * from purchase_orders where org_id = $1 and upper(number) = upper($2)', [c.org.id, i.poNumber.trim()]) : null;
    if (i.poNumber && !po) throw new UserError(`There is no purchase order ${i.poNumber}.`);
    if (po && po.supplier_id !== i.supplierId) throw new UserError(`${po.number} was raised to a different supplier.`);
    let inferred = false;
    if (!po && !credits) { po = await inferOrder(c, i.supplierId, kind, lines, cur); inferred = !!po; }
    // Prices are compared in the bill's own currency when the order was placed in it.
    const orderId: string | null = credits?.po_id ?? po?.id ?? null, position = orderId ? await positionOf(c, orderId, cur) : [];
    // What a credit note is for: the bill it names, or an order.
    const original = credits ? await linesIn(c, credits.id) : kind === 'credit_note' ? position : [], originals = pairLines(lines, original);
    let pairs: (OnOrder | null)[] = kind === 'invoice' ? pairLines(lines, position) : lines.map(() => null);
    // A credit for goods goes against the order when they were billed and aren't here. Beside a bill that isn't in the ledger yet, that is
    // any of what it bills that no other credit has taken back. Anything else a credit takes off is money off what they cost.
    const waits = !!credits && !['posted', 'paid'].includes(credits.status);
    if (kind === 'credit_note') {
      const taken = waits ? await waitingBeside(c, credits.id, original) : null;
      let missing = true;
      pairs = goodsFor(lines, originals).map((o, n) => {
        const x = o && position.find((y) => y.po_line_id === o.po_line_id), here = taken && o ? o.qty - (taken.on.get(o.id)?.back ?? 0) : 0;
        if (!x || lines[n].qty > here + x.invoiced - x.received + 1e-9) missing = false;
        return x && lines[n].qty <= (taken ? here : x.invoiced - x.received) + 1e-9 ? x : null;
      });
      // One that nobody has looked at has to be for goods that people have already said aren't here, so it can only take off what wasn't owed.
      if (i.unseen && !(missing && (await maybe(c, 'select 1 from grns where org_id = $1 and po_id = $2 limit 1', [c.org.id, orderId])))) throw new UserError(`It takes ${say(gross)} off what you owe ${s.name}, and it isn't for goods that were billed and recorded as missing. Check that it is right before you enter it.`);
    }

    const number = await nextNumber(c, 'ap');
    const due = kind === 'credit_note' ? i.invoiceDate : i.dueDate ?? addDays(i.invoiceDate, s.terms_days);
    const department = po?.department_id ?? (i.departmentId || null) ?? credits?.department_id ?? (await usualDepartment(c, i.supplierId, { date: i.invoiceDate, net: inBooks.net, currency: cur, fx_net: rate ? net : null }));
    const [row] = await c.db.q(
      `insert into ap_invoices (org_id, number, kind, supplier_id, supplier_ref, invoice_date, due_date, received_date, net, vat, gross, po_id, credits_invoice_id, department_id, source, extraction, currency, rate, fx_net, fx_vat, fx_gross, fx_paid)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22) returning id`,
      [c.org.id, number, kind, i.supplierId, i.supplierRef.trim(), i.invoiceDate, due, c.today, inBooks.net, inBooks.vat, inBooks.net + inBooks.vat, waits || pairs.some(Boolean) ? orderId : po?.id ?? null, credits?.id ?? null, department, i.source ?? 'manual', JSON.stringify(i.extraction ?? {}), cur, rate, ...(rate ? [net, vat, gross, 0] : [null, null, null, null])]);

    const sys = asSystem(c);
    const usual = po || credits ? null : await usualFund(c, i.supplierId);
    const kept = await maybe<{ id: string; code: string; name: string }>(c, "select id, code, name from accounts where org_id = $1 and control = 'stock'", [c.org.id]);
    let n = 0;
    for (const [idx, l] of lines.entries()) {
      const p = pairs[idx], o = originals[idx];
      const known = p?.account_id ?? l.accountId ?? o?.account_id;
      // An unordered item on an order still has to be recorded, so it borrows the order's account until someone decides.
      let accountId = known ?? (await suggestAccount(c, l.description, i.supplierId))?.accountId ?? (kind === 'invoice' || waits ? position[0]?.account_id : undefined);
      if (!accountId) throw new UserError(`Choose an account for ${l.description}.`);
      // Only a line of an order for an item of stock reaches the stock account. Anything else that would have gone there is a cost of stock instead.
      if (kept && accountId === kept.id && !p?.po_line_id) {
        if (l.accountId === kept.id) await chosen(c, kept.id);
        accountId = (await stockAccount(c, 'stock_cost')).id;
      }
      if (!p) await chosen(c, accountId, `Choose an account for ${l.description}.`);
      const covers = kind === 'invoice' ? coverOf(l.description, i.invoiceDate, schoolYear(c)) : null;
      await c.db.q('insert into ap_invoice_lines (org_id, invoice_id, line_no, description, qty, unit_price, net, vat, tax_code, account_id, department_id, fund_id, po_line_id, covers_from, covers_to, fx_unit_price, fx_net, fx_vat) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)',
        [c.org.id, row.id, ++n, l.description.trim(), l.qty, rate ? toPounds(l.unitPrice, rate) : l.unitPrice, worth[idx].net, worth[idx].vat, l.taxCode, accountId, l.departmentId ?? o?.department_id ?? department, l.fundId ?? p?.fund_id ?? o?.fund_id ?? usual, p?.po_line_id ?? null, covers?.from ?? null, covers?.to ?? null, ...(rate ? [l.unitPrice, l.net, l.vat] : [null, null, null])]);
    }
    if (i.documentId) await c.db.q("insert into document_links (org_id, document_id, entity_type, entity_id) values ($1,$2,'ap_invoice',$3) on conflict do nothing", [c.org.id, i.documentId, row.id]);
    await audit(c, 'ap_invoice', row.id, 'captured', `${s.name} ${what} ${i.supplierRef} recorded as ${number}, ${say(gross)}${rate ? `, worth ${money(inBooks.net + inBooks.vat)} at ${rateText(rate)} to the pound` : ''}`, { source: i.source ?? 'manual' });
    if (i.source === 'upload' || i.source === 'email') await automated(sys, 'invoice_read', 'ap_invoice', row.id);
    if (inferred) await audit(sys, 'ap_invoice', row.id, 'linked', kind === 'invoice' ? `No order number was given. The items and prices match ${po!.number}, so it was linked to that order.` : `It doesn't say which invoice it is for. More was billed on ${po!.number} than came, and the items and prices match, so it was linked to that order.`);

    await evaluate(sys, row.id);
    return { id: row.id, number, status: (await getInvoice(c, row.id)).status };
  });
}

/** The department on the contract this bill belongs to, or the one the supplier's last invoices all went to. */
async function usualDepartment(ctx: Ctx, supplierId: string, { date, ...amount }: { date: Day; net: number; currency: string; fx_net: number | null }): Promise<string | null> {
  const its = couldBe({ supplier_id: supplierId, department_id: null, date, ...amount }, await ctx.db.q<Contract>('select * from contracts where org_id = $1 and supplier_id = $2 and $3::date between start_date and end_date', [ctx.org.id, supplierId, date]));
  if (unsettled(its)) return null;
  if (its[0]?.department_id) return its[0].department_id;
  const last = await ctx.db.q<{ department_id: string | null }>("select department_id from ap_invoices where org_id = $1 and supplier_id = $2 and po_id is null and status in ('posted','paid') and not opening order by invoice_date desc, number desc limit 3", [ctx.org.id, supplierId]);
  return last.length && last.every((l) => l.department_id === last[0].department_id) ? last[0].department_id : null;
}

/** The fund this supplier's recent bills were all charged to. If they differ, someone has to choose. */
async function usualFund(ctx: Ctx, supplierId: string): Promise<string | null> {
  const last = await ctx.db.q<{ fund_id: string | null }>("select distinct l.fund_id from ap_invoice_lines l where l.org_id = $1 and l.invoice_id in (select id from ap_invoices where org_id = $1 and supplier_id = $2 and po_id is null and status in ('posted','paid') and not opening order by invoice_date desc, number desc limit 3)", [ctx.org.id, supplierId]);
  return last.length === 1 ? last[0].fund_id : null;
}

/** Corrects the coding of anything not bought on an order, before it reaches the ledger. A new department sends the approval to that budget holder. */
export async function recodeInvoice(ctx: Ctx, id: string, lines: { id: string; accountId: string; departmentId?: string | null; fundId?: string | null }[]): Promise<void> {
  await inTx(ctx, async (c) => {
    const inv = await getInvoice(c, id, true);
    const t = await maybe(c, "select assignee_id from tasks where org_id = $1 and kind = 'approve_invoice' and entity_id = $2 and status = 'open'", [c.org.id, id]);
    if (!(t && t.assignee_id === c.userId)) need(c, 'ap.process');
    if (!['captured', 'on_hold', 'approval'].includes(inv.status)) throw new UserError(`${inv.number} is ${inv.status === 'rejected' ? 'rejected' : 'already in the ledger'}. ${inv.status === 'rejected' ? '' : 'Use a journal to move the cost.'}`.trim());
    const said: string[] = [];
    for (const l of lines) {
      const old = await one(c, 'select l.*, a.code from ap_invoice_lines l join accounts a on a.id = l.account_id where l.org_id = $1 and l.invoice_id = $2 and l.id = $3', [c.org.id, id, l.id]);
      if (old.po_line_id) throw new UserError(`${old.description} was bought on an order, so it keeps the order's coding.`);
      const a = await chosen(c, l.accountId, `Choose an account for ${old.description}.`);
      if (old.account_id === a.id && old.department_id === (l.departmentId || null) && old.fund_id === (l.fundId || null)) continue;
      await c.db.q('update ap_invoice_lines set account_id = $2, department_id = $3, fund_id = $4 where id = $1', [l.id, a.id, l.departmentId || null, l.fundId || null]);
      said.push(`${old.description} to ${a.code} ${a.name}`);
    }
    if (!said.length) return;
    await audit(c, 'ap_invoice', id, 'recoded', `${inv.number}: ${said.join('; ')}`);
    const now = await c.db.q('select department_id, sum(net) as net from ap_invoice_lines where invoice_id = $1 group by department_id order by net desc, department_id', [id]);
    if (!inv.po_id && now[0].department_id !== inv.department_id) {
      await c.db.q('update ap_invoices set department_id = $2 where id = $1', [id, now[0].department_id]);
      if (inv.status === 'approval') await route(asSystem(c), await getInvoice(c, id), await c.db.q('select * from ap_invoice_lines where invoice_id = $1 order by line_no', [id]));
    }
  });
}

/** What a line of an order or a bill was priced at, in the currency of the bill it is compared with if it has that, and otherwise in pounds. */
const priceIn = (l: { unit_price: number; fx_unit_price?: number | null }, currency: string, want: string): number => (currency === want ? l.fx_unit_price ?? l.unit_price : l.unit_price);
/** A line of an order, with how much of it has come and been billed. Its price is in the currency of the bill it is held against. */
interface OnOrder extends Position { po_line_id: string; po_id: string; po_number: string; description: string; qty: number; account_id: string; fund_id: string | null; currency: string; department_id: string | null }
const positionOf = async (ctx: Ctx, poId: string, currency = HOME): Promise<OnOrder[]> => (await ctx.db.q<any>('select * from po_line_position where org_id = $1 and po_id = $2 order by line_no', [ctx.org.id, poId])).map((l) => ({ ...l, unit_price: priceIn(l, l.currency, currency) }));
/** The lines of a bill or a credit note, priced in its own currency. */
const linesIn = async (ctx: Ctx, id: string): Promise<any[]> => (await ctx.db.q<any>('select * from ap_invoice_lines where org_id = $1 and invoice_id = $2 order by line_no', [ctx.org.id, id])).map((l) => ({ ...l, unit_price: l.fx_unit_price ?? l.unit_price, invoiced: 0 }));
/**
 * For each line of a credit note, the line of the bill or the order that it takes goods back from. One at a small part of the price is
 * money off, and those goods are still here. One at most of the price is for the goods, even if the supplier keeps some of it back.
 */
const goodsFor = <P extends { unit_price: number; po_line_id: string | null }>(lines: { unitPrice: number }[], from: (P | null)[]): (P | null)[] => from.map((b, n) => (b?.po_line_id && lines[n].unitPrice <= b.unit_price && lines[n].unitPrice * 2 >= b.unit_price ? b : null));
interface Beside { /** By line of the bill: how many go back, and how much comes off in all, in the bill's own money and in pounds. */ on: Map<string, { back: number; own: number; pounds: number }>; /** What comes off without being for one line in particular. */ loose: number }
/** What the credit notes waiting beside a bill take off it. */
async function waitingBeside(ctx: Ctx, billId: string, billed: any[]): Promise<Beside> {
  const out: Beside = { on: new Map(), loose: 0 };
  for (const { id } of await ctx.db.q<{ id: string }>("select id from ap_invoices where org_id = $1 and credits_invoice_id = $2 and kind = 'credit_note' and status in ('captured','on_hold') and not disputed order by invoice_date, number", [ctx.org.id, billId])) {
    const all = await linesIn(ctx, id), rest = all.filter((l) => !l.po_line_id);
    const pairs = pairLines(rest.map((l) => ({ ...l, unitPrice: l.unit_price })), billed.filter((b) => !all.some((l) => l.po_line_id && l.po_line_id === b.po_line_id)));
    for (const l of all) {
      const b = l.po_line_id ? billed.find((x) => x.po_line_id === l.po_line_id) : pairs[rest.indexOf(l)], own = l.fx_net ?? l.net;
      if (!b) { out.loose += own; continue; }
      const t = out.on.get(b.id) ?? { back: 0, own: 0, pounds: 0 };
      out.on.set(b.id, { back: t.back + (l.po_line_id ? l.qty : 0), own: t.own + own, pounds: t.pounds + l.net });
    }
  }
  return out;
}
/** The order a credit note is for, and the line of it that each line of the credit takes goods back from, when it isn't matched to that already. */
async function goodsOn(ctx: Ctx, note: Pick<ApInvoice, 'id' | 'po_id' | 'credits_invoice_id' | 'currency'>): Promise<{ order: string | null; lines: Map<string, string> }> {
  const order = note.credits_invoice_id ? (await getInvoice(ctx, note.credits_invoice_id)).po_id : note.po_id, out = new Map<string, string>();
  if (!order) return { order, lines: out };
  const rest = (await linesIn(ctx, note.id)).filter((l) => !l.po_line_id).map((l) => ({ ...l, unitPrice: l.unit_price }));
  const from = goodsFor<{ unit_price: number; po_line_id: string | null }>(rest, pairLines(rest, note.credits_invoice_id ? await linesIn(ctx, note.credits_invoice_id) : await positionOf(ctx, order, note.currency)));
  rest.forEach((l, n) => { if (from[n]) out.set(l.id, from[n].po_line_id!); });
  return { order, lines: out };
}
/** Finds the one order still to be billed, or billed for more than came, whose lines carry these items at these prices. Anything ambiguous is left to a person. */
async function inferOrder(ctx: Ctx, supplierId: string, kind: 'invoice' | 'credit_note', lines: { description: string; unitPrice: number; qty: number }[], currency: string): Promise<any | null> {
  const open = await ctx.db.q(`select p.* from po_line_position p where p.org_id = $1 and p.supplier_id = $2 and p.currency = $3 and (${kind === 'invoice' ? "p.po_status in ('open','part_received','received') and p.invoiced < p.qty or p.po_status = 'closed' and p.invoiced < p.received" : 'p.invoiced > p.received'}) order by p.po_number, p.line_no`, [ctx.org.id, supplierId, currency]);
  const orders = [...new Set(open.map((l) => l.po_id))];
  const suits = (p: any, l: { unitPrice: number; qty: number }) => { const at = priceIn(p, p.currency, currency); return kind === 'invoice' ? at === l.unitPrice : goodsFor([l], [{ ...p, unit_price: at }])[0] && l.qty <= p.invoiced - p.received + 1e-9; };
  const fits = orders.filter((o) => lines.every((l) => open.some((p) => p.po_id === o && suits(p, l) && similarity(p.description, l.description) >= 0.6)));
  if (fits.length !== 1) return null;
  return one(ctx, 'select * from purchase_orders where org_id = $1 and id = $2', [ctx.org.id, fits[0]]);
}

/** Pairs invoice lines with order lines: best description and price first, each order line used once. */
export function pairLines<P extends { description: string; unit_price: number; qty: number; invoiced: number }>(lines: { description: string; unitPrice: number }[], order: P[]): (P | null)[] {
  const out: (P | null)[] = lines.map(() => null);
  const scores: { i: number; j: number; s: number }[] = [];
  lines.forEach((l, i) => order.forEach((p, j) => {
    const text = similarity(l.description, p.description);
    let s = text + (l.unitPrice === p.unit_price ? 0.5 : 0) + (p.invoiced < p.qty ? 0.1 : 0);
    if (lines.length === 1 && order.length === 1 && text > 0) s += 0.5;
    if (text >= 0.5 || (text > 0 && l.unitPrice === p.unit_price)) scores.push({ i, j, s });
  }));
  const used = new Set<number>();
  for (const { i, j } of scores.sort((a, b) => b.s - a.s)) if (!out[i] && !used.has(j)) { out[i] = order[j]; used.add(j); }
  return out;
}

async function hold(ctx: Ctx, inv: ApInvoice, reason: string): Promise<void> {
  if (inv.status === 'on_hold' && inv.hold_reason === reason) return;
  await ctx.db.q("update ap_invoices set status = 'on_hold', hold_reason = $2 where id = $1", [inv.id, reason]);
  await audit(ctx, 'ap_invoice', inv.id, 'held', `${inv.number} held: ${reason}`);
}

const tolerance = (ctx: Ctx) => ({ percent: Number(ctx.org.settings?.priceTolerancePercent ?? 1), pence: Number(ctx.org.settings?.priceTolerancePence ?? 1000) });

/**
 * The match. An invoice line is payable when, counting what has already been invoiced and any credit
 * note waiting alongside it, no more is being charged for than has been received, at the ordered price.
 * It posts the invoice when every line passes, and otherwise holds it and gives the job to one person.
 */
export async function evaluate(ctx: Ctx, invoiceId: string): Promise<ApInvoice['status']> {
  const inv = await getInvoice(ctx, invoiceId, true);
  if (!['captured', 'on_hold'].includes(inv.status)) return inv.status;
  if (inv.disputed) { await hold(ctx, inv, inv.hold_reason ?? 'Disputed with the supplier.'); return 'on_hold'; }
  const lines = await ctx.db.q('select * from ap_invoice_lines where invoice_id = $1 order by line_no', [invoiceId]);
  if (inv.kind === 'credit_note') {
    const bill = inv.credits_invoice_id ? await getInvoice(ctx, inv.credits_invoice_id) : null;
    if (!bill || ['posted', 'paid'].includes(bill.status)) return route(ctx, inv, lines);
    // It goes into the ledger with its bill, and may be all that was holding that up.
    const became = await evaluate(ctx, bill.id), now = await getInvoice(ctx, invoiceId);
    if (['captured', 'on_hold'].includes(now.status)) await hold(ctx, now, `Waiting for invoice ${bill.supplier_ref}, which is ${became === 'approval' ? 'waiting for approval' : became === 'rejected' ? 'rejected' : 'still on hold'}.`);
    return (await getInvoice(ctx, invoiceId)).status;
  }
  if (!inv.po_id) return route(ctx, inv, lines);

  const po = await one(ctx, 'select o.*, u.name as receiver from purchase_orders o left join users u on u.id = o.receiver_id where o.org_id = $1 and o.id = $2', [ctx.org.id, inv.po_id]);
  const pos = await ctx.db.q('select * from po_line_position where org_id = $1 and po_id = $2', [ctx.org.id, inv.po_id]);
  const beside = await waitingBeside(ctx, invoiceId, await linesIn(ctx, invoiceId));
  const tol = tolerance(ctx);
  const problems: { status: string; note: string }[] = [];
  for (const l of lines) {
    const p = pos.find((x) => x.po_line_id === l.po_line_id), its = beside.on.get(l.id) ?? { back: 0, own: 0, pounds: 0 };
    /** Takes what a credit note says without saying which line it is for off what is too much on this one. */
    const less = (over: number): number => { const n = Math.min(Math.max(0, over), beside.loose); beside.loose -= n; return over - n; };
    let status = 'matched', note = '';
    if (!p) {
      if (less(inOwn(l, 'net') - its.own) > 0) { status = 'no_line'; note = `"${l.description}" is not on ${po.number}`; } else note = 'Credited in full';
    } else {
      const credited = its.back, charged = l.qty - credited, free = p.received - p.invoiced;
      // An order in the bill's own currency is held to its price. In any other, what each is worth in pounds is all there is to compare.
      const alike = p.currency === inv.currency, cur = alike ? inv.currency : HOME, was = priceIn(p, p.currency, inv.currency), now = alike ? inOwn(l, 'unit_price') : l.unit_price;
      // How much more there is to pay than the ones that aren't credited were ordered at, once everything that is credited is taken off.
      const agreed = charged * was, all = l.qty * now - (alike ? its.own : its.pounds) - agreed, over = alike ? less(all) : all, off = its.own > 0 || over !== all;
      const total = Math.round(Math.abs(over));
      const within = over < 0.5 || ((alike && inv.rate ? toPounds(total, inv.rate) : total) <= tol.pence && over * 100 <= agreed * tol.percent + 1e-6);
      const priceNote = now <= was ? `What was credited for ${p.description} leaves ${cash(total, cur)} more to pay than the ones received were ordered at` : `${p.description} was ordered at ${cash(was, cur)} and invoiced at ${cash(now, cur)}, ${cash(total, cur)} more in total${off ? ' after what has been credited' : ''}${alike ? '' : `. The order is in ${nameOf(p.currency)} and the invoice in ${nameOf(inv.currency)}, so these are what each was worth in pounds`}`;
      if (charged > free + 1e-9) {
        status = p.received === 0 ? 'no_receipt' : 'qty';
        note = p.received === 0 ? `Nothing has been confirmed as received for ${qtyText(l.qty)} x ${p.description}` : `Invoiced for ${qtyText(l.qty)} x ${p.description}, ${qtyText(p.received)} received${p.invoiced > 0 ? `, ${qtyText(p.invoiced)} already invoiced` : ''}${credited > 0 ? `, ${qtyText(credited)} credited` : ''}`;
        if (!within) { note += `. ${priceNote}`; problems.push({ status: 'price', note: priceNote }); }
      } else if (!within) { status = 'price'; note = priceNote; }
      else if (!charged) note = 'Credited in full';
      else note = `${qtyText(charged)} received at ${cash(was, cur)}${total ? `, small price difference of ${cash(total, cur)} accepted` : ''}`;
    }
    await ctx.db.q('update ap_invoice_lines set match_status = $2, match_note = $3 where id = $1', [l.id, status, note]);
    if (status !== 'matched') problems.push({ status, note });
  }
  await automated(ctx, 'invoice_match', 'ap_invoice', invoiceId);
  const has = (...s: string[]) => problems.some((p) => s.includes(p.status));
  if (!problems.length) {
    await audit(ctx, 'ap_invoice', invoiceId, 'matched', `${inv.number} matched to ${po.number}: every line received at the ordered price`);
    await postInvoice(ctx, invoiceId);
    await finishTasks(ctx, ['price_query', 'line_query'], invoiceId);
    await askReceiver(ctx, inv.po_id!);
    return 'posted';
  }
  await hold(ctx, inv, [...new Set(problems.filter((p) => !(p.status === 'price' && problems.some((q) => q !== p && q.note.includes(p.note)))).map((p) => p.note))].join('. ') + '.');
  if (has('qty', 'no_receipt')) { await askReceiver(ctx, inv.po_id!); }
  const sup = await one(ctx, 'select name from suppliers where id = $1', [inv.supplier_id]);
  if (has('price')) await raiseTask(ctx, { kind: 'price_query', title: `Price difference on ${sup.name} invoice ${inv.supplier_ref}`, detail: problems.filter((p) => p.status === 'price').map((p) => p.note).join('. ') + '.', entity: 'ap_invoice', entityId: invoiceId, role: 'finance_manager', due: addDays(ctx.today, 2) });
  else await finishTasks(ctx, 'price_query', invoiceId);
  if (has('no_line')) await raiseTask(ctx, { kind: 'line_query', title: `Unordered item on ${sup.name} invoice ${inv.supplier_ref}`, detail: problems.filter((p) => p.status === 'no_line').map((p) => p.note).join('. ') + '.', entity: 'ap_invoice', entityId: invoiceId, role: 'finance_assistant', due: addDays(ctx.today, 2) });
  return 'on_hold';
}

/** Invoices without an order: agreed contract charges post themselves, everything else goes to the budget holder. */
async function route(ctx: Ctx, inv: ApInvoice, lines: any[]): Promise<ApInvoice['status']> {
  if (inv.kind === 'credit_note') { await postInvoice(ctx, inv.id); return 'posted'; }
  const agreed = await agreedCharge(ctx, inv);
  if (agreed) {
    await ctx.db.q('update ap_invoices set department_id = coalesce(department_id, $2) where id = $1', [inv.id, agreed.contract.department_id]);
    await ctx.db.q("update ap_invoice_lines set match_status = 'matched', match_note = $2, department_id = coalesce(department_id, $3) where invoice_id = $1", [inv.id, `Agreed ${agreed.every} charge under ${agreed.contract.number}`, agreed.contract.department_id]);
    await audit(ctx, 'ap_invoice', inv.id, 'matched', `${inv.number} is the agreed ${agreed.every} charge under contract ${agreed.contract.number}, so it needed no separate approval`);
    await automated(ctx, 'invoice_match', 'ap_invoice', inv.id);
    await postInvoice(ctx, inv.id);
    return 'posted';
  }
  const dept = inv.department_id ? await maybe(ctx, 'select * from departments where org_id = $1 and id = $2', [ctx.org.id, inv.department_id]) : null;
  const sup = await one(ctx, 'select name from suppliers where id = $1', [inv.supplier_id]);
  await ctx.db.q("update ap_invoices set status = 'approval', hold_reason = $2 where id = $1", [inv.id, `Waiting for ${dept?.manager_user_id ? `the ${dept.name} budget holder` : 'finance'} to approve. There is no purchase order.`]);
  await raiseTask(ctx, { not: [await enteredBy(ctx, inv.id)], kind: 'approve_invoice', title: `Approve ${sup.name} invoice ${inv.supplier_ref}`, detail: `${both(inv, 'gross')} for ${lines.map((l) => l.description).join(', ')}. No purchase order was raised.`, entity: 'ap_invoice', entityId: inv.id, assignee: dept?.manager_user_id, role: 'finance_manager', due: addDays(ctx.today, 3) });
  await audit(ctx, 'ap_invoice', inv.id, 'routed', `${inv.number} sent to ${dept?.manager_user_id ? `the ${dept.name} budget holder` : await whose(ctx, 'finance_manager', 'ap.override')} because there is no purchase order`);
  return 'approval';
}

/** Finance sees every invoice. A budget holder sees the ones they are asked to approve and the ones for their department. */
export async function mayOpenInvoice(ctx: Ctx, id: string): Promise<boolean> {
  if (allowed(ctx, 'ap.view')) return true;
  if (!allowed(ctx, 'req.approve')) return false;
  return !!(await maybe(ctx, "select 1 from ap_invoices i where i.org_id = $1 and i.id = $2 and (i.department_id = $4 or exists (select 1 from departments d where d.id = i.department_id and d.manager_user_id = $3) or exists (select 1 from tasks t where t.org_id = i.org_id and t.entity_id = i.id and t.assignee_id = $3))", [ctx.org.id, id, ctx.userId, ctx.departmentId]));
}
/** Who typed it in. Nobody did if it came by email or was read from a file by itself. */
const enteredBy = async (ctx: Ctx, id: string): Promise<string | null> => (await maybe<{ user_id: string }>(ctx, "select user_id from audit_log where org_id = $1 and entity_id = $2 and action = 'captured' and actor = 'user' order by id limit 1", [ctx.org.id, id]))?.user_id ?? null;
/** Whether this person can approve it now, and if not, why. */
export async function canApprove(ctx: Ctx, id: string): Promise<{ ok: boolean; why?: string }> {
  const inv = await getInvoice(ctx, id);
  if (inv.status !== 'approval') return { ok: false };
  const t = await maybe(ctx, "select t.assignee_id, u.name from tasks t left join users u on u.id = t.assignee_id where t.org_id = $1 and t.kind = 'approve_invoice' and t.entity_id = $2 and t.status = 'open'", [ctx.org.id, id]);
  if (t?.assignee_id !== ctx.userId && !allowed(ctx, 'ap.override')) return { ok: false };
  return second(ctx, 'ap.override', await enteredBy(ctx, id), 'You entered this invoice, so someone else needs to approve it.');
}

export async function decideInvoice(ctx: Ctx, id: string, approve: boolean, comment = ''): Promise<void> {
  await inTx(ctx, async (c) => {
    const inv = await getInvoice(c, id, true);
    if (inv.status !== 'approval') throw new UserError(`${inv.number} is not waiting for approval.`);
    const t = await maybe(c, "select * from tasks where org_id = $1 and kind = 'approve_invoice' and entity_id = $2 and status = 'open'", [c.org.id, id]);
    if (t?.assignee_id !== c.userId && !allowed(c, 'ap.override')) throw new UserError('This invoice is waiting for someone else to approve.');
    const alone = await signOff(c, 'ap.override', await enteredBy(c, id), 'You entered this invoice, so someone else needs to approve it.');
    if (!approve && !comment.trim()) throw new UserError('Say why the invoice should not be paid.');
    // A limit is for what something costs, which includes any VAT that can't be reclaimed.
    const [{ cost }] = await c.db.q<{ cost: number }>('select coalesce(sum(l.net + case when a.vat_blocked or not $3::boolean then l.vat else 0 end),0) as cost from ap_invoice_lines l join accounts a on a.id = l.account_id where l.org_id = $1 and l.invoice_id = $2', [c.org.id, id, reclaims(c.org, inv.invoice_date)]);
    if (approve && t?.assignee_id === c.userId && cost > c.approvalLimit && !allowed(c, 'ap.override')) {
      await c.db.q("update ap_invoices set hold_reason = $2 where id = $1", [id, `Approved by ${c.userName}. Above their limit, so finance approves as well.`]);
      await audit(c, 'ap_invoice', id, 'approved', `${inv.number} approved by the budget holder, above their ${money(c.approvalLimit, { round: true })} limit`);
      await raiseTask(asSystem(c), { not: [c.userId, await enteredBy(c, id)], kind: 'approve_invoice', title: t.title, detail: `${t.detail} Already approved by ${c.userName}, above their limit.`, entity: 'ap_invoice', entityId: id, role: 'finance_manager', due: addDays(c.today, 2) });
      return;
    }
    await finishTasks(c, 'approve_invoice', id);
    if (!approve) {
      await c.db.q("update ap_invoices set status = 'rejected', hold_reason = $2 where id = $1", [id, comment]);
      await audit(c, 'ap_invoice', id, 'rejected', `${inv.number} rejected: ${comment}`);
      await turnDownWith(asSystem(c), inv);
      await writeAbout(asSystem(c), inv, 'rejected', comment);
      return;
    }
    await audit(c, 'ap_invoice', id, 'approved', `${inv.number} approved for payment${alone}${comment ? `: ${comment}` : ''}`);
    await postInvoice(asSystem(c), id);
  });
}

/** A bill that won't be paid as it stands needs explaining to whoever sent it. The message is a draft, because the reason was written for colleagues. */
async function writeAbout(ctx: Ctx, inv: ApInvoice, what: 'rejected' | 'disputed' | 'short', reason: string): Promise<void> {
  const s = await one<{ email: string | null }>(ctx, 'select email from suppliers where org_id = $1 and id = $2', [ctx.org.id, inv.supplier_id]);
  const it = inv.kind === 'credit_note' ? 'credit note' : 'invoice', about = `${it} ${inv.supplier_ref}, dated ${showDate(inv.invoice_date)}, for ${own(inv, 'gross')}`;
  const again = await maybe(ctx, "select 1 from messages where org_id = $1 and kind = 'about_bill' and entity_id = $2 and status in ('draft','queued','failed')", [ctx.org.id, inv.id]);
  await unsend(ctx, 'about_bill', inv.id);
  await sendMessage(ctx, { kind: 'about_bill', to: s.email, status: 'draft', entity: 'ap_invoice', entityId: inv.id, supplierId: inv.supplier_id, subject: `Your ${it} ${inv.supplier_ref}`,
    body: `${what === 'rejected' ? `We can't accept ${about}.` : what === 'short' ? `This is about ${about}${inv.status === 'paid' ? ', which we have paid' : '. We can\'t pay it as it is'}.` : `We have a question about ${about}, and can't ${inv.kind === 'credit_note' ? 'use' : 'pay'} it until it is settled.`}\n\n${full(upper(reason.trim()))}\n\n${what === 'rejected' ? `If there is a corrected ${it}, please send it to this address. If you think this is a mistake, please reply to this message.` : 'Please reply to this message.'}\n\nAccounts payable\n${ctx.org.name}` });
  if (!again) await automated(ctx, 'about_bill', 'ap_invoice', inv.id);
}
/** What a supplier can be told about hearing from us: only what has happened, or is about to. */
export async function hearing(ctx: Ctx, id: string, about: string): Promise<string> {
  const m = await maybe<{ status: string; on: Day }>(ctx, "select status, coalesce(nb_day(sent_at), on_date)::text as on from messages where org_id = $1 and entity_type = 'ap_invoice' and entity_id = $2 and kind = 'about_bill' and status <> 'discarded' order by created_at desc, id limit 1", [ctx.org.id, id]);
  return !m ? `Please ask us if you would like to know ${about}.` : m.status === 'sent' ? `We wrote to you on ${showDate(m.on)} to say ${about}.` : `A colleague will write to you to say ${about}.`;
}

/** Accepts a higher price or an unordered charge. Quantities can only be settled by a receipt or a credit note. */
export async function acceptDifference(ctx: Ctx, id: string, reason: string, accounts: Record<string, string> = {}): Promise<void> {
  need(ctx, 'ap.override');
  if (!reason.trim()) throw new UserError('Give a reason. It will appear in the exceptions report.');
  await inTx(ctx, async (c) => {
    const inv = await getInvoice(c, id, true);
    if (inv.status !== 'on_hold') throw new UserError(`${inv.number} is not on hold.`);
    if (inv.kind === 'credit_note') throw new UserError(`${inv.number} goes in with the invoice it is for. Settle that one first.`);
    if (inv.disputed) throw new UserError('Settle the dispute first.');
    const lines = await c.db.q('select id, description, net, fx_net, match_status, match_note from ap_invoice_lines where invoice_id = $1 order by line_no', [id]);
    const bad = lines.find((l) => !['matched', 'price', 'no_line'].includes(l.match_status));
    if (bad) throw new UserError(`${bad.match_note}. That needs a delivery or a credit note, not an approval.`);
    const alone = await signOff(c, 'ap.override', await enteredBy(c, id), 'You entered this invoice, so someone else needs to accept the difference.');
    const extra = lines.filter((l) => l.match_status === 'no_line');
    for (const l of extra) if (accounts[l.id]) {
      await chosen(c, accounts[l.id], `Choose an account for ${l.description}.`);
      await c.db.q('update ap_invoice_lines set account_id = $2 where id = $1', [l.id, accounts[l.id]]);
    }
    await c.db.q('update ap_invoices set override_reason = $2, override_by = $3 where id = $1', [id, reason, c.userId]);
    await audit(c, 'ap_invoice', id, 'difference_accepted', `${inv.number}: ${[lines.some((l) => l.match_status === 'price') ? 'price difference' : '', ...extra.map((l) => `unordered ${l.description}, ${cash(inOwn(l, 'net'), inv.currency)},`)].filter(Boolean).join(' and ')} accepted${alone}. ${reason}`);
    await finishTasks(c, ['price_query', 'line_query'], id);
    await postInvoice(asSystem(c), id);
  });
}
/** Credit notes that are waiting for a bill to go into the ledger. */
const waitingFor = (ctx: Ctx, billId: string): Promise<ApInvoice[]> => ctx.db.q<ApInvoice>("select * from ap_invoices where org_id = $1 and credits_invoice_id = $2 and kind = 'credit_note' and status in ('captured','on_hold') order by invoice_date, number", [ctx.org.id, billId]);
/** A bill that is turned down never reaches the ledger, so a credit note for it has nothing to take off. */
async function turnDownWith(ctx: Ctx, bill: ApInvoice): Promise<void> {
  for (const x of await waitingFor(ctx, bill.id)) {
    const why = `Invoice ${bill.supplier_ref} was rejected, so there is nothing for it to credit.`;
    await ctx.db.q("update ap_invoices set status = 'rejected', hold_reason = $2 where id = $1", [x.id, why]);
    await unsend(ctx, 'about_bill', x.id);
    await audit(ctx, 'ap_invoice', x.id, 'rejected', `${x.number} rejected: ${why}`);
  }
}

/** Says what became of it if it was in a payment run, because the money may be on its way already. */
export async function setDispute(ctx: Ctx, id: string, disputed: boolean, reason = '', tell = false): Promise<string> {
  need(ctx, 'ap.process');
  if (disputed && !reason.trim()) throw new UserError('Say what is in dispute.');
  return inTx(ctx, async (c) => {
    const inv = await getInvoice(c, id, true);
    // One that was paid all the same can still be settled.
    if (inv.status === 'rejected' || (inv.status === 'paid' && (disputed || !inv.disputed))) throw new UserError(`${inv.number} is already ${inv.status}.`);
    await c.db.q('update ap_invoices set disputed = $2, short = false, hold_reason = $3 where id = $1', [id, disputed, disputed ? `In dispute: ${reason}` : null]);
    await audit(c, 'ap_invoice', id, disputed ? 'disputed' : 'dispute_settled', `${inv.number} ${disputed ? `marked as disputed: ${reason}` : 'is no longer disputed'}`);
    if (disputed && tell) await writeAbout(asSystem(c), inv, 'disputed', reason);
    if (!disputed) { await unsend(c, 'about_bill', id); await evaluate(asSystem(c), id); return ''; }
    return (await outOfRun(c, id)).said;
  });
}
/** Takes a bill in dispute out of the payment run it is in. Says so, or why it couldn't be and is `stuck` in it. */
async function outOfRun(c: Ctx, id: string): Promise<{ said: string; stuck: boolean }> {
  const x = await maybe<{ item: string; run_id: string }>(c, "select x.id as item, x.run_id from payment_run_items x join payment_runs r on r.id = x.run_id where x.org_id = $1 and x.invoice_id = $2 and x.included and r.status in ('proposed','approved') limit 1", [c.org.id, id]);
  if (!x) return { said: '', stuck: false };
  const run = await lockRun(c, x.run_id);
  try { return { said: await takeOut(asSystem(c), run, x.item, { why: 'it is in dispute' }), stuck: false }; } catch (e) {
    if (!(e instanceof UserError)) throw e;
    return { stuck: true, said: `${run.files ? `${run.files === 1 ? 'A file has' : `${run.files} files have`} been made for ${run.number} with it in. If one is at the bank already, it will still be paid.` : e.message} Nothing more can be sent to the bank from ${run.number} until this is settled or taken out.` };
  }
}

// Billed for what isn't here -----------------------------------------------------------------------

/** Something on an order that was billed and isn't here, once what has been credited, or never will be, is left out. */
interface Extra { id: string; description: string; billed: number; here: number; over: number; /** How many of those we sent back. */ returned: number }
export const extraOn = async (ctx: Ctx, poId: string): Promise<Extra[]> => (await ctx.db.q<any>("select p.*, coalesce((select -sum(l.qty) from grn_lines l join grns g on g.id = l.grn_id where l.po_line_id = p.po_line_id and g.went_back), 0) as returned from po_line_position p where p.org_id = $1 and p.po_id = $2 order by p.line_no", [ctx.org.id, poId]))
  .filter((p) => toBill(p) < 0).map((p) => ({ id: p.po_line_id, description: p.description, billed: Number((p.invoiced + p.not_billed).toFixed(3)), here: p.received, over: -toBill(p), returned: Math.min(-toBill(p), p.returned) }));
/** What to ask the supplier for, in words fit to send. */
async function askingFor(ctx: Ctx, poId: string): Promise<string> {
  const po = await one<{ number: string; status: string }>(ctx, 'select number, status from purchase_orders where org_id = $1 and id = $2', [ctx.org.id, poId]), all = await extraOn(ctx, poId), open = po.status !== 'closed';
  if (all.length && all.every((x) => x.returned === x.over)) return `We sent back ${listed(all.map((x) => `${qtyText(x.over)} x ${x.description}`))} from order ${po.number}. Please send a credit note${open ? ', or tell us when replacements will arrive' : ''}.`;
  return `Our records for order ${po.number} show ${listed(all.map((x) => `${qtyText(x.here)} received out of the ${qtyText(x.billed)} you have invoiced (${x.description})`))}. Please send a credit note for the difference${open ? ', or tell us when the rest will arrive' : ''}.`;
}
/**
 * Keeps bills in step with what is here. One already in the ledger for more than that isn't paid until the supplier credits the
 * difference or sends the rest, and goes on by itself once either has happened. `stop` is for when something has just come off a
 * delivery. At any other time somebody may have said to pay it all the same, and that stands. A dispute that a person raised is theirs.
 */
export async function billedOver(c: Ctx, poId: string, stop = false): Promise<string[]> {
  const extra = await extraOn(c, poId), stopped: string[] = [], notes: string[] = [];
  const bills = await c.db.q<ApInvoice & { each: { line: string; qty: number; price: number }[] }>(`select i.*, x.each from ap_invoices i join (select l.invoice_id, json_agg(json_build_object('line', l.po_line_id, 'price', coalesce(l.fx_unit_price, l.unit_price),
      'qty', l.qty - coalesce((select sum(k.qty) from ap_invoice_lines k join ap_invoices n on n.id = k.invoice_id where n.credits_invoice_id = l.invoice_id and n.status in ('posted','paid') and k.po_line_id = l.po_line_id), 0)) order by l.line_no) as each from ap_invoice_lines l where l.org_id = $1 and l.po_line_id is not null group by l.invoice_id) x on x.invoice_id = i.id
    where i.org_id = $1 and i.po_id = $2 and i.kind = 'invoice' and i.status in ('posted','paid') order by i.invoice_date desc, i.number desc`, [c.org.id, poId]);
  // The latest bills are the ones to stop, and no more of them than it takes. What has been credited on a bill no longer counts.
  const need = new Map(extra.map((x) => [x.id, x.over])), cover = new Set<string>();
  for (const b of bills) if (b.gross > b.paid) for (const l of b.each) if (l.qty > 1e-9 && (need.get(l.line) ?? 0) > 1e-9) { need.set(l.line, need.get(l.line)! - l.qty); cover.add(b.id); }
  if (extra.length) {
    const po = await one<{ number: string; status: string; supplier: string }>(c, 'select o.number, o.status, s.name as supplier from purchase_orders o join suppliers s on s.id = o.supplier_id where o.org_id = $1 and o.id = $2', [c.org.id, poId]);
    for (const b of bills.filter((x) => cover.has(x.id) && (x.short || (stop && !x.disputed)))) {
      const why = `${extra.filter((x) => b.each.some((l) => l.line === x.id)).map((x) => `${qtyText(x.billed)} x ${x.description} billed for ${po.number}, and ${qtyText(x.here)} received`).join('. ')}.`;
      if (b.hold_reason !== `In dispute: ${why}`) await c.db.q('update ap_invoices set disputed = true, short = true, hold_reason = $2 where id = $1', [b.id, `In dispute: ${why}`]);
      if (!b.short) { stopped.push(b.supplier_ref); await audit(c, 'ap_invoice', b.id, 'disputed', `${b.number} can't be paid as it is: ${why}`); }
      const run = await outOfRun(c, b.id);
      if (run.stuck) notes.push(`${b.supplier_ref}: ${run.said}`);
    }
    // One of them is enough to write about, and it may have been paid already.
    const about = bills.find((b) => cover.has(b.id)) ?? bills.find((b) => b.each.some((l) => l.qty > 1e-9 && extra.some((x) => x.id === l.line)));
    const drafted = about && !!(await maybe(c, "select 1 from messages where org_id = $1 and kind = 'about_bill' and entity_id = $2 and status in ('draft','failed')", [c.org.id, about.id]));
    if (about && (!about.disputed || about.short) && (stop || drafted)) await writeAbout(c, about, 'short', await askingFor(c, poId));
    const worth = about ? sum(extra, (x) => { const l = bills.flatMap((b) => b.each).find((y) => y.line === x.id); return l ? lineTotal(x.over, l.price) : 0; }) : 0, only = extra.length === 1 ? extra[0] : null;
    await raiseTask(c, { kind: 'credit_due', entity: 'po', entityId: poId, role: 'finance_assistant', due: addDays(c.today, 7), title: `Ask ${po.supplier} for a credit note`,
      detail: [only ? `They have billed ${qtyText(only.billed)} x ${only.description} on ${po.number} and ${only.here ? `${qtyText(only.here)} ${only.here === 1 ? 'is' : 'are'}` : 'none are'} here. ${only.here ? `The other ${qtyText(only.over)}` : 'They'} came to ${cash(worth, about?.currency)} before VAT.` : `They have billed more on ${po.number} than is here: ${listed(extra.map((x) => `${qtyText(x.billed)} x ${x.description} with ${qtyText(x.here)} here`))}. The rest came to ${cash(worth, about?.currency)} before VAT.`,
        `This closes by itself when the credit note is entered${po.status === 'closed' ? '' : ' or the rest comes'}. If none is coming, ${po.status === 'closed' ? 'say so on the order' : 'close the order and say so there'}.`, ...notes].join(' ') });
  } else await finishTasks(c, 'credit_due', poId);
  for (const b of bills.filter((x) => (x.short && !cover.has(x.id)) || !extra.length)) {
    if (b.disputed && !b.short) continue;
    await unsend(c, 'about_bill', b.id);
    if (!b.short) continue;
    await c.db.q('update ap_invoices set disputed = false, short = false, hold_reason = null where id = $1', [b.id]);
    await audit(c, 'ap_invoice', b.id, 'dispute_settled', `${b.number} is no longer in dispute: what it charges for is here, or has been settled with the supplier`);
  }
  return stopped;
}
/**
 * A credit note for goods can come before anybody here says that they have gone, and then it went to cost. Once they are off the order it
 * is what settles them, so it goes against the order, or as much of it as they need, and nobody is asked for another.
 */
export async function alreadyCredited(c: Ctx, poId: string): Promise<void> {
  const notes = await c.db.q<ApInvoice>("select i.* from ap_invoices i left join ap_invoices b on b.id = i.credits_invoice_id where i.org_id = $1 and coalesce(b.po_id, i.po_id) = $2 and i.kind = 'credit_note' and i.status in ('posted','paid') and exists (select 1 from ap_invoice_lines l where l.invoice_id = i.id and l.po_line_id is null) order by i.invoice_date, i.number", [c.org.id, poId]);
  const free = new Map<string, { id: string; note: string; qty: number }[]>();
  for (const n of notes) for (const [id, line] of (await goodsOn(c, n)).lines) free.set(line, [...(free.get(line) ?? []), { id, note: n.id, qty: (await one<{ qty: number }>(c, 'select qty from ap_invoice_lines where org_id = $1 and id = $2', [c.org.id, id])).qty }]);
  if (!free.size) return;
  for (const p of await positionOf(c, poId)) {
    let invoiced = p.invoiced, without = p.not_billed, spare = 0;
    for (const l of free.get(p.po_line_id) ?? []) {
      if (invoiced - p.received < l.qty - 1e-9) { spare += l.qty; continue; }
      await c.db.q('update ap_invoice_lines set po_line_id = $2 where id = $1', [l.id, p.po_line_id]);
      await c.db.q('update ap_invoices set po_id = coalesce(po_id, $2) where id = $1', [l.note, poId]);
      invoiced -= l.qty; without += Math.min(l.qty, Math.max(0, -without));
    }
    // A credit for more than has gone so far: only what has gone is settled by it.
    without -= Math.max(0, Math.min(invoiced + without - p.received, spare - Math.max(0, -without)));
    if (without !== p.not_billed) await c.db.q('update po_lines set not_billed = $3 where org_id = $1 and id = $2', [c.org.id, p.po_line_id, Number(without.toFixed(3))]);
  }
}

export async function rejectInvoice(ctx: Ctx, id: string, reason: string, tell = true): Promise<void> {
  need(ctx, 'ap.process');
  if (!reason.trim()) throw new UserError('Say why this invoice is being rejected.');
  await inTx(ctx, async (c) => {
    const inv = await getInvoice(c, id, true);
    if (['posted', 'paid'].includes(inv.status)) throw new UserError(`${inv.number} is already in the ledger. Ask the supplier for a credit note.`);
    if (inv.status === 'rejected') throw new UserError(`${inv.number} is already rejected.`);
    await c.db.q("update ap_invoices set status = 'rejected', hold_reason = $2 where id = $1", [id, reason]);
    await finishTasks(c, ['price_query', 'line_query', 'approve_invoice'], id, 'cancelled');
    await audit(c, 'ap_invoice', id, 'rejected', `${inv.number} rejected: ${reason}`);
    await turnDownWith(asSystem(c), inv);
    // Anything already written about a dispute no longer says how things stand.
    if (tell) await writeAbout(asSystem(c), inv, 'rejected', reason); else await unsend(c, 'about_bill', id);
    if (inv.po_id) { await askReceiver(asSystem(c), inv.po_id); }
  });
}

/** The accounting for a purchase invoice or credit note. Goods already accrued are cleared from the accrual, not expensed twice. */
async function postInvoice(ctx: Ctx, id: string): Promise<void> {
  const inv = await getInvoice(ctx, id, true);
  if (inv.journal_id) return;
  const sup = await one(ctx, 'select name from suppliers where id = $1', [inv.supplier_id]);
  const lines = await ctx.db.q('select l.*, a.ct_treatment, a.vat_blocked from ap_invoice_lines l join accounts a on a.id = l.account_id where l.invoice_id = $1 order by l.line_no', [id]);
  const credit = inv.kind === 'credit_note', goods = credit ? await goodsOn(ctx, inv) : null, order = goods?.order ?? inv.po_id;
  const pos = order ? await positionOf(ctx, order) : [];
  const out: Line[] = [];
  const add = (accountId: string, amount: number, extra: Partial<Line>) => { const v = credit ? -amount : amount; if (v) out.push({ accountId, ...(v > 0 ? { debit: v } : { credit: -v }), ...extra }); };
  const grni = await control(ctx, 'grni'), back = reclaims(ctx.org, inv.invoice_date);
  // Lines for an item of stock: whatever the invoice adds to or takes from the order's price changes what the item cost.
  const items = new Map(order ? (await ctx.db.q<{ id: string; item_id: string | null }>('select id, item_id from po_lines where org_id = $1 and po_id = $2', [ctx.org.id, order])).map((x) => [x.id, x.item_id]) : []), repricing: { itemId: string; value: number; note: string; held?: number }[] = [];
  const vatIn = await control(ctx, 'vat_in'), swing = foreign(inv) ? 'Price and exchange rate difference' : 'Price difference';
  let kept = 0, own20 = 0, own20kept = 0;
  for (const l of lines) {
    const common = { departmentId: l.department_id, fundId: l.fund_id, supplierId: inv.supplier_id, description: l.description };
    const p = pos.find((x) => x.po_line_id === l.po_line_id), vat = back && !l.vat_blocked ? 0 : l.vat;
    let vatAccrued = 0, more = 0, late = 0;
    if (p) {
      // Something that was never going to be billed, or credited, has nothing kept for it, so what the supplier says now is all cost.
      const freed = credit ? -Math.min(l.qty, Math.max(0, -p.not_billed)) : Math.min(l.qty, Math.max(0, p.not_billed)), its = lineTotal(Math.abs(freed), p.unit_price);
      // Clears exactly what the receipts accrued, to the penny, however the order was split up.
      const before = p.invoiced + p.not_billed, after = (credit ? before - l.qty : before + l.qty) - freed;
      const net = Math.abs(lineTotal(after, p.unit_price) - lineTotal(before, p.unit_price)), cleared = Math.abs(costOf(after, p.unit_price, p.cost_vat_rate) - costOf(before, p.unit_price, p.cost_vat_rate));
      vatAccrued = cleared - net;
      add(grni.id, cleared, { ...common, departmentId: null, fundId: null });
      add(l.account_id, its, common);
      add(l.account_id, l.net - net - its, { ...common, description: `${swing}: ${l.description}` });
      late = its + Math.round((vat * Math.abs(freed)) / l.qty);
      more = l.net - net - late;
      if (freed) await ctx.db.q('update po_lines set not_billed = not_billed - $3 where org_id = $1 and id = $2', [ctx.org.id, p.po_line_id, freed]);
    } else {
      // A credit for more than is missing settles what is missing. The rest comes off what it cost, until those have gone as well.
      const x = pos.find((y) => y.po_line_id === goods?.lines.get(l.id)), settles = x ? Math.min(l.qty, Math.max(0, -toBill(x))) : 0;
      let net = 0;
      if (x && settles) {
        const billed = x.invoiced + x.not_billed, left = billed - settles, cleared = costOf(billed, x.unit_price, x.cost_vat_rate) - costOf(left, x.unit_price, x.cost_vat_rate);
        net = lineTotal(billed, x.unit_price) - lineTotal(left, x.unit_price); vatAccrued = cleared - net;
        add(grni.id, cleared, { ...common, departmentId: null, fundId: null });
        await ctx.db.q('update po_lines set not_billed = not_billed - $3 where org_id = $1 and id = $2', [ctx.org.id, x.po_line_id, settles]);
        await ctx.db.q('update ap_invoices set po_id = $2 where id = $1', [id, order]);
      }
      add(l.account_id, l.net - net, common);
    }
    kept += vat;
    add(l.account_id, vat - vatAccrued, { ...common, description: `${vat < vatAccrued ? VAT_BACK : VAT_KEPT}: ${l.description}` });
    if (p) more += vat - vatAccrued;
    // A service from abroad: the buyer owes the VAT that the supplier didn't charge, and reclaims it unless it is the kind that can't be.
    const mine = reverseVat(ctx.org, inv.invoice_date, l.net, l.tax_code);
    if (mine) {
      const stays = l.vat_blocked ? mine : 0;
      own20 += mine; own20kept += stays;
      add(l.account_id, stays, { ...common, description: `${VAT_KEPT}: ${l.description}` });
      await ctx.db.q('update ap_invoice_lines set reverse_vat = $2, reverse_kept = $3 where id = $1', [l.id, mine, stays]);
    }
    if (late && items.get(l.po_line_id)) repricing.push({ itemId: items.get(l.po_line_id)!, value: credit ? -late : late, held: await heldOf(ctx, items.get(l.po_line_id)!, order!), note: `${sup.name} ${credit ? 'credited' : 'billed'} ${l.description} after all on ${inv.supplier_ref}` });
    if (more && items.get(l.po_line_id)) repricing.push({ itemId: items.get(l.po_line_id)!, value: credit ? -more : more, note: `${sup.name} ${inv.supplier_ref} came to ${more > 0 !== credit ? 'more' : 'less'} than the order for ${l.description}` });
  }
  await ctx.db.q('update ap_invoice_lines l set cost_vat = l.vat from accounts a where a.id = l.account_id and l.org_id = $1 and l.invoice_id = $2 and (a.vat_blocked or not $3::boolean)', [ctx.org.id, id, back]);
  add(vatIn.id, inv.vat - kept, { supplierId: inv.supplier_id, description: `VAT on ${inv.supplier_ref}` });
  if (own20) {
    add(vatIn.id, own20 - own20kept, { supplierId: inv.supplier_id, description: `Reverse charge reclaimed on ${inv.supplier_ref}` });
    add((await control(ctx, 'vat_out')).id, -own20, { supplierId: inv.supplier_id, description: `Reverse charge owed on ${inv.supplier_ref}` });
  }
  const ap = await control(ctx, 'ap');
  add(ap.id, -inv.gross, { supplierId: inv.supplier_id, description: `${sup.name} ${inv.supplier_ref}` });
  const date = await postingDate(ctx, inv.invoice_date);
  const j = await post(ctx, { date, description: `${sup.name} ${credit ? 'credit note' : 'invoice'} ${inv.supplier_ref}`, source: credit ? 'ap_credit' : 'ap_invoice', sourceId: id, lines: out });
  await ctx.db.q("update ap_invoices set status = 'posted', hold_reason = case when disputed then hold_reason else null end, journal_id = $2, posted_at = nb_now() where id = $1", [id, j.id]);
  for (const x of repricing) await repriced(ctx, { ...x, date, sourceId: id, journalId: j.id });
  await audit(ctx, 'ap_invoice', id, 'posted', `${inv.number} posted by ${j.number}${date !== inv.invoice_date ? `, dated ${showDate(date)} because the months before that are closed` : ''}`);
  await automated(ctx, 'invoice_post', 'ap_invoice', id);
  if (credit && inv.credits_invoice_id) await afterCredit(ctx, 'bill', inv.credits_invoice_id, date, inv.supplier_ref);
  if (!credit && !inv.po_id) await withdrawAccruals(asSystem(ctx), { supplierId: inv.supplier_id, ref: inv.supplier_ref, date, lines: lines.map((l) => ({ accountId: l.account_id, description: l.description })) });
  const capital = await ctx.db.q<{ account_id: string; cost: number }>("select l.account_id, sum(l.net + l.cost_vat + l.reverse_kept) as cost from ap_invoice_lines l join accounts a on a.id = l.account_id where l.org_id = $1 and l.invoice_id = $2 and a.ct_treatment = 'capital' group by l.account_id order by l.account_id", [ctx.org.id, id]);
  if (!credit && capital.length) await askFor(ctx, id);
  // What a supplier takes off the price of something comes off the register as well.
  if (credit && inv.credits_invoice_id) for (const x of capital) await costLess(ctx, { invoiceId: inv.credits_invoice_id, accountId: x.account_id, amount: x.cost, date, why: `${sup.name} credited ${money(x.cost)} on ${inv.supplier_ref}` });
  if (!credit) for (const x of await waitingFor(ctx, id)) await evaluate(ctx, x.id);
  if (order) await billedOver(ctx, order);
}

/** After a delivery: every invoice held against the order is matched again. Returns the ones now payable. */
export async function rematch(ctx: Ctx, poId: string): Promise<string[]> {
  const held = await ctx.db.q<{ id: string; number: string; supplier_ref: string }>("select id, number, supplier_ref from ap_invoices where org_id = $1 and po_id = $2 and kind = 'invoice' and status in ('captured','on_hold') order by invoice_date, number", [ctx.org.id, poId]);
  const out: string[] = [];
  for (const h of held) if ((await evaluate(ctx, h.id)) === 'posted') out.push(h.supplier_ref);
  return out;
}

// Payment runs ---------------------------------------------------------------------------------

export interface Eligible { id: string; number: string; kind: string; supplier_id: string; supplier: string; supplier_ref: string; due_date: Day; /** In pounds, as it is in the books. */ outstanding: number; currency: string; /** What is owed in its own currency. */ left: number; reason: string | null }
/** Every unpaid invoice that is due by a day, with either a clear run to payment or the one reason it can't be paid yet. `payOn` is when the money would leave, if that is sooner. */
export async function eligibility(ctx: Ctx, upTo: Day, payOn: Day = upTo): Promise<Eligible[]> {
  const rows = await ctx.db.q(
    `select j.date as entered, i.id, i.number, i.kind, i.supplier_id, s.name as supplier, i.supplier_ref, i.due_date, i.gross - i.paid as outstanding, i.currency, coalesce(i.fx_gross - i.fx_paid, i.gross - i.paid) as own_left, i.status, i.hold_reason, i.disputed, s.active, s.bank_verified, coalesce(s.bank_iban, case when s.bank_sort_code is not null then s.bank_account end) as pay_to,
       exists (select 1 from payment_run_items x join payment_runs r on r.id = x.run_id where x.invoice_id = i.id and x.included and r.status in ('proposed','approved')) as in_run
     from ap_invoices i join suppliers s on s.id = i.supplier_id left join journals j on j.id = i.journal_id
     where i.org_id = $1 and i.status in ('captured','on_hold','approval','posted') and i.gross > i.paid order by s.name, i.due_date, i.number`, [ctx.org.id]);
  const net = new Map<string, number>();
  const out: Eligible[] = rows.map((r) => {
    let reason: string | null = null;
    if (r.status !== 'posted') reason = r.hold_reason ?? 'Not matched yet.';
    else if (r.disputed) reason = r.hold_reason ?? 'In dispute.';
    else if (r.in_run) reason = 'Already in another payment run.';
    else if (!r.pay_to) reason = 'No bank details are held for this supplier.';
    else if (!r.bank_verified) reason = 'The supplier\'s bank details have not been verified.';
    else if (r.kind === 'invoice' && r.due_date > upTo) reason = `Not due until ${showDate(r.due_date)}.`;
    // Until it is in the books there is nothing for the money to pay off, or for a credit to come off.
    else if (r.entered && r.entered > payOn) reason = `It is dated ${showDate(r.entered)}, which is after the payment.`;
    if (!reason) net.set(r.supplier_id + r.currency, (net.get(r.supplier_id + r.currency) ?? 0) + (r.kind === 'credit_note' ? -r.own_left : r.own_left));
    return { id: r.id, number: r.number, kind: r.kind, supplier_id: r.supplier_id, supplier: r.supplier, supplier_ref: r.supplier_ref, due_date: r.due_date, outstanding: r.outstanding, currency: r.currency, left: r.own_left, reason };
  });
  for (const e of out) if (!e.reason && (net.get(e.supplier_id + e.currency) ?? 0) <= 0) e.reason = 'Credits are at least as much as the invoices due, so there is nothing to pay.';
  return out;
}

/** A run pays in one currency: the bank account's own, or for an account in pounds any that the bank will turn them into. */
export async function proposeRun(ctx: Ctx, payDate: Day, bankAccountId: string, upTo: Day = payDate, currency?: string): Promise<{ id: string; number: string; count: number; /** In the run's currency. */ total: number; currency: string }> {
  need(ctx, 'pay.prepare');
  if (!isDay(payDate) || payDate < ctx.today) throw new UserError('Choose a payment date of today or later.');
  return inTx(ctx, async (c) => {
    const bank = await one<{ name: string; currency: string }>(c, 'select name, currency from bank_accounts where org_id = $1 and id = $2', [c.org.id, bankAccountId], 'Choose the account to pay from.'), cur = currency || bank.currency;
    if (bank.currency !== HOME && cur !== bank.currency) throw new UserError(`${bank.name} holds ${nameOf(bank.currency)}, so it can only pay bills in them. Choose another account for ${nameOf(cur)}.`);
    // A run in pounds says which bills it can't hold. One in euros is only about bills in euros.
    const all = (await eligibility(c, upTo, payDate)).filter((e) => cur === HOME || e.currency === cur).map((e) => (e.reason || e.currency === cur ? e : { ...e, reason: `It is in ${nameOf(e.currency)}, so it needs a run of its own.` }));
    const ok = all.filter((e) => !e.reason);
    if (!ok.length) throw new UserError(all.length ? `Nothing can be paid by then. ${all.length} unpaid invoice${all.length === 1 ? ' is' : 's are'} listed under Payables with the reason.` : 'There are no unpaid invoices.');
    const number = await nextNumber(c, 'run');
    const [r] = await c.db.q('insert into payment_runs (org_id, number, pay_date, bank_account_id, prepared_by, exclusions, currency) values ($1,$2,$3,$4,$5,$6,$7) returning id',
      [c.org.id, number, payDate, bankAccountId, c.userId, JSON.stringify(all.filter((e) => e.reason).map(({ id, supplier, supplier_ref, outstanding, currency, left, reason }) => ({ id, supplier, supplier_ref, outstanding, ...(currency === HOME ? {} : { currency, left }), reason }))), cur]);
    const signed = (e: Eligible, n: number) => (e.kind === 'credit_note' ? -n : n);
    const sys = asSystem(c);
    for (const e of ok) {
      await c.db.q('insert into payment_run_items (org_id, run_id, invoice_id, amount, fx_amount) values ($1,$2,$3,$4,$5)', [c.org.id, r.id, e.id, signed(e, e.outstanding), cur === HOME ? null : signed(e, e.left)]);
      await automated(sys, 'payment_select', 'ap_invoice', e.id);
    }
    const total = sum(ok, (e) => signed(e, e.left));
    await audit(c, 'payment_run', r.id, 'proposed', `${number} proposed: ${await askToApprove(c, r.id)}`);
    // A run that was turned down has been put right once its preparer proposes another.
    await c.db.q("update tasks set status = 'done', done_at = nb_now(), done_by = $2 where org_id = $1 and kind = 'turned_down' and entity_type = 'payment_run' and assignee_id = $2 and status = 'open'", [c.org.id, c.userId]);
    return { id: r.id, number, count: ok.length, total, currency: cur };
  });
}

/** Puts a run on the list of somebody who can approve it, or brings what their list says about it up to date. Gives what is in it, in words. */
async function askToApprove(c: Ctx, runId: string): Promise<string> {
  const run = await one<{ number: string; currency: string; pay_date: Day; prepared_by: string | null; by: string | null; n: number; total: number; pay: number }>(c, 'select r.number, r.currency, r.pay_date, r.prepared_by, u.name as by, count(x.id)::int as n, coalesce(sum(x.amount), 0) as total, coalesce(sum(coalesce(x.fx_amount, x.amount)), 0) as pay from payment_runs r left join users u on u.id = r.prepared_by left join payment_run_items x on x.run_id = r.id and x.included where r.org_id = $1 and r.id = $2 group by r.id, u.id', [c.org.id, runId]);
  const said = `${plural(run.n, 'item')}, ${paySaid(run, [run])}, to pay on ${showDate(run.pay_date)}`;
  await raiseTask(asSystem(c), { not: run.prepared_by ? [run.prepared_by] : undefined, kind: 'approve_run', title: `Approve payment run ${run.number}`, detail: `${said}.${run.by ? ` Prepared by ${run.by}.` : ''}`, entity: 'payment_run', entityId: runId, role: 'finance_manager', due: run.pay_date, high: true });
  return said;
}
interface RunRow { id: string; number: string; status: 'proposed' | 'approved' | 'released' | 'cancelled'; currency: string; pay_date: Day; prepared_by: string | null; files: number; filed_at: string | null; filed_by: string | null }
const lockRun = (c: Ctx, id: string): Promise<RunRow> => one<RunRow>(c, 'select * from payment_runs where org_id = $1 and id = $2 for update', [c.org.id, id], 'That payment run was not found.');
interface Stuck { id: string; ref: string; supplier: string; why: string }
/** The bills in a run that can't be paid from it as they stand, and why. `also` is one that has been taken out, to see whether it could go back. */
async function stuckIn(ctx: Ctx, runId: string, also: string | null = null): Promise<Stuck[]> {
  const rows = await ctx.db.q<{ id: string; supplier_ref: string; supplier: string; kind: string; status: string; disputed: boolean; same: boolean; payment: string | null; other: string | null }>(
    `select x.id, i.supplier_ref, s.name as supplier, i.kind, i.status, i.disputed, i.gross - i.paid = abs(x.amount) as same,
       (select p.number from payment_allocations a join payments p on p.id = a.payment_id where a.org_id = x.org_id and a.invoice_id = i.id and p.cancelled_on is null order by p.date desc, p.number desc limit 1) as payment,
       (select o.number from payment_run_items y join payment_runs o on o.id = y.run_id where y.org_id = x.org_id and y.invoice_id = i.id and y.included and y.run_id <> x.run_id and o.status in ('proposed','approved') order by o.number limit 1) as other
     from payment_run_items x join ap_invoices i on i.id = x.invoice_id join suppliers s on s.id = i.supplier_id
     where x.org_id = $1 and x.run_id = $2 and (x.included or x.id = $3) and not exists (select 1 from payments p where p.run_id = x.run_id and p.supplier_id = i.supplier_id)
     order by s.name, i.supplier_ref, i.number`, [ctx.org.id, runId, also]);
  return rows.flatMap((r) => {
    const why = r.status === 'paid' ? `has been ${r.payment || r.kind === 'invoice' ? 'paid' : 'paid back'}${r.payment ? ` by ${r.payment}` : ''}` : r.disputed ? 'is in dispute' : r.other ? `is in ${r.other}` : r.status !== 'posted' || !r.same ? 'is no longer owed as it was' : null;
    return why ? [{ id: r.id, ref: r.supplier_ref, supplier: r.supplier, why }] : [];
  });
}
/** Takes a bill out of a run, or puts it back before the run has been approved. Says what that did. */
export async function toggleRunItem(ctx: Ctx, runId: string, itemId: string, included: boolean, files = 0): Promise<string> {
  need(ctx, 'pay.prepare');
  return inTx(ctx, async (c) => {
    const run = await lockRun(c, runId);
    if (!included) return takeOut(c, run, itemId, { files });
    if (run.status !== 'proposed') throw new UserError(`${run.number} has been ${run.status}, so nothing can be added to it. Prepare another run.`);
    const it = await one(c, 'select x.included, i.supplier_ref from payment_run_items x join ap_invoices i on i.id = x.invoice_id where x.org_id = $1 and x.run_id = $2 and x.id = $3', [c.org.id, runId, itemId]);
    if (it.included) return `${it.supplier_ref} is already in ${run.number}.`;
    const no = (await stuckIn(c, runId, itemId)).find((x) => x.id === itemId);
    if (no) throw new UserError(`${no.ref} ${no.why}, so it can't go back into ${run.number}.`);
    await c.db.q('update payment_run_items set included = true where id = $1', [itemId]);
    await audit(c, 'payment_run', runId, 'item_added', `${it.supplier_ref} put back into ${run.number}`);
    await askToApprove(c, runId);
    return `${it.supplier_ref} put back into ${run.number}.`;
  });
}
/**
 * Takes a bill out. A run that has been approved can only ever pay less than was approved, so it needs no second approval, and nothing
 * that may be on its way at the bank can come out. A run with nobody left to pay is over.
 */
async function takeOut(c: Ctx, run: RunRow, itemId: string, o: { files?: number; why?: string } = {}): Promise<string> {
  const approved = run.status === 'approved';
  if (!approved && run.status !== 'proposed') throw new UserError(`${run.number} has already been ${run.status}, so it can't be changed.`);
  const all = await c.db.q<{ id: string; amount: number; supplier_ref: string; supplier_id: string; supplier: string; kind: string }>('select x.id, x.amount, i.supplier_ref, i.supplier_id, s.name as supplier, i.kind from payment_run_items x join ap_invoices i on i.id = x.invoice_id join suppliers s on s.id = i.supplier_id where x.org_id = $1 and x.run_id = $2 and x.included order by i.invoice_date, i.number', [c.org.id, run.id]);
  const it = all.find((x) => x.id === itemId);
  if (!it) return `That invoice isn't in ${run.number} any more.`;
  if (approved) {
    if (await maybe(c, 'select 1 from payments where org_id = $1 and run_id = $2 and supplier_id = $3', [c.org.id, run.id, it.supplier_id])) throw new UserError(`${it.supplier} has been paid from ${run.number}, so ${it.supplier_ref} can't come out of it.`);
    await notAtBank(c, run, it.supplier_id);
    await knowsFiles(c, run, o.files ?? 0, `${it.supplier} will still be paid.`);
    if (it.kind === 'credit_note') throw new UserError(`Without ${it.supplier_ref}, ${it.supplier} would be paid more than was approved. Cancel ${run.number} and prepare another.`);
  }
  // Somebody going through a run that hasn't been approved may be about to take out more, so it is left as they leave it.
  const settle = approved || !!o.why, rest = all.filter((x) => x.supplier_id === it.supplier_id && x !== it), with1 = settle && rest.length && sum(rest, (x) => x.amount) <= 0 ? rest : [];
  await c.db.q('update payment_run_items set included = false where id = any($1::uuid[])', [[it, ...with1].map((x) => x.id)]);
  await audit(c, 'payment_run', run.id, 'item_removed', `${it.supplier_ref} taken out of ${run.number}${o.why ? ` because ${o.why}` : ''}`);
  for (const x of with1) await audit(c, 'payment_run', run.id, 'item_removed', `${x.supplier_ref} taken out of ${run.number} because there is nothing left for it to come off`);
  const said = `${it.supplier_ref} taken out of ${run.number}${with1.length ? `, and ${listed(with1.map((x) => x.supplier_ref))} with it` : ''}.`;
  if (!settle || (await runTotals(c, run.id)).length) { await (approved ? askToPay : askToApprove)(c, run.id); return said; }
  const some = !!(await maybe(c, 'select 1 from payments where org_id = $1 and run_id = $2 and cancelled_on is null', [c.org.id, run.id]));
  await c.db.q(some ? "update payment_runs set status = 'released', released_at = nb_now(), as_one = false where id = $1" : "update payment_runs set status = 'cancelled' where id = $1", [run.id]);
  await finishTasks(c, ['approve_run', 'pay_run'], run.id, some ? 'done' : 'cancelled');
  await audit(c, 'payment_run', run.id, some ? 'finished' : 'cancelled', some ? `${run.number} finished, because everybody left in it has been paid` : `${run.number} cancelled, because nothing is left in it`);
  return `${said} ${some ? 'Everybody left in it has been paid, so it is finished.' : 'Nothing is left in it, so it has been cancelled.'}`;
}

/** What each supplier is still to be paid: `total` in pounds, as the bills are in the books, and `pay` in the run's currency. */
async function runTotals(ctx: Ctx, runId: string): Promise<{ supplier_id: string; name: string; email: string | null; total: number; pay: number; verified: boolean }[]> {
  return ctx.db.q('select s.id as supplier_id, s.name, s.email, s.bank_verified as verified, sum(x.amount) as total, sum(coalesce(x.fx_amount, x.amount)) as pay from payment_run_items x join ap_invoices i on i.id = x.invoice_id join suppliers s on s.id = i.supplier_id where x.org_id = $1 and x.run_id = $2 and x.included and not exists (select 1 from payments p where p.run_id = x.run_id and p.supplier_id = s.id) group by s.id order by s.name, s.id', [ctx.org.id, runId]);
}

export async function approveRun(ctx: Ctx, runId: string): Promise<void> {
  need(ctx, 'pay.approve');
  await inTx(ctx, async (c) => {
    const run = await one(c, 'select * from payment_runs where org_id = $1 and id = $2 for update', [c.org.id, runId]);
    if (run.status !== 'proposed') throw new UserError(`${run.number} is not waiting for approval.`);
    const alone = await signOff(c, 'pay.approve', run.prepared_by, 'You prepared this payment run, so someone else needs to approve it.');
    const [no] = await stuckIn(c, runId);
    if (no) throw new UserError(`${no.ref} from ${no.supplier} ${no.why}, so it has to come out of this run before anybody approves it.`);
    const totals = await runTotals(c, runId);
    const total = sum(totals, (t) => t.total);
    if (!totals.length) throw new UserError('Every item has been taken out of this run.');
    const neg = totals.find((t) => t.pay <= 0);
    if (neg) throw new UserError(`${neg.name} comes to ${cash(neg.pay, run.currency)} once credits are counted. Take its credit note out or cancel the run.`);
    const unverified = totals.find((t) => !t.verified);
    if (unverified) throw new UserError(`${unverified.name}'s bank details changed after this run was prepared and have not been verified.`);
    if (total > c.approvalLimit) throw new UserError(`This run is ${paySaid(run, totals)}, above your ${money(c.approvalLimit)} limit. A finance director or chief executive with a higher limit needs to approve it.`);
    // What is approved is a payment to an account, not only to a name, so the accounts are kept with the run.
    await c.db.q('insert into payment_run_payees (org_id, run_id, supplier_id, sort_code, account, iban, bic) select org_id, $2, id, bank_sort_code, bank_account, bank_iban, bank_bic from suppliers where org_id = $1 and id = any($3::uuid[])', [c.org.id, runId, totals.map((t) => t.supplier_id)]);
    await c.db.q("update payment_runs set status = 'approved', approved_by = $2, approved_at = nb_now(), one_person = $3 where id = $1", [runId, c.userId, !!alone]);
    await finishTasks(c, 'approve_run', runId);
    await audit(c, 'payment_run', runId, 'approved', `${run.number} approved${alone}: ${paySaid(run, totals)} to ${plural(totals.length, 'supplier')}`);
    await askToPay(c, runId);
  });
}

/** Asks whoever prepares payments to make this one, now that it has been approved. `why` says what went wrong with an earlier try. */
export async function askToPay(c: Ctx, runId: string, why?: string): Promise<void> {
  const run = await one(c, 'select r.number, r.currency, r.pay_date, r.prepared_by, b.name as bank from payment_runs r join bank_accounts b on b.id = r.bank_account_id where r.org_id = $1 and r.id = $2', [c.org.id, runId]), totals = await runTotals(c, runId);
  await raiseTask(asSystem(c), { kind: 'pay_run', title: `Pay ${run.number}`, detail: `${why ? `${why} ` : ''}${paySaid(run as { currency: string }, totals)} to ${plural(totals.length, 'supplier')} from ${run.bank}, to pay on ${showDate(run.pay_date)}.`, entity: 'payment_run', entityId: runId, role: 'finance_assistant', due: run.pay_date < c.today ? c.today : run.pay_date, high: true });
}
const paySaid = (run: { currency: string }, ts: { total: number; pay: number }[]): string => (run.currency === HOME ? money(sum(ts, (t) => t.total)) : `${cash(sum(ts, (t) => t.pay), run.currency)} (${money(sum(ts, (t) => t.total))})`);
/** The approver's other answer. The run goes no further, its invoices are free for another, and whoever prepared it hears why. */
export async function declineRun(ctx: Ctx, runId: string, why: string): Promise<void> {
  need(ctx, 'pay.approve');
  if (!why.trim()) throw new UserError('Say why you are turning it down, so whoever prepared it knows what to change.');
  await inTx(ctx, async (c) => {
    const run = await one(c, 'select * from payment_runs where org_id = $1 and id = $2 for update', [c.org.id, runId]);
    if (run.status !== 'proposed') throw new UserError(`${run.number} is not waiting for approval.`);
    const totals = await runTotals(c, runId);
    await c.db.q("update payment_runs set status = 'cancelled', declined_by = $2, declined_why = $3 where id = $1", [runId, c.userId, why.trim()]);
    await finishTasks(c, 'approve_run', runId);
    await audit(c, 'payment_run', runId, 'rejected', `${run.number} turned down: ${why.trim()}`);
    await turnedDown(c, { entity: 'payment_run', entityId: runId, title: `${run.number} was turned down: ${paySaid(run, totals)} to ${plural(totals.length, 'supplier')}`, why, to: run.prepared_by });
  });
}

/** Runs that were turned down and had some of the same invoices, for whoever decides on this one. */
export const declinedBefore = (ctx: Ctx, runId: string): Promise<{ id: string; number: string; by: string | null; why: string; n: number }[]> =>
  ctx.db.q(`select r.id, r.number, u.name as by, r.declined_why as why, count(*)::int as n from payment_runs r join payment_run_items y on y.run_id = r.id and y.included join payment_run_items x on x.run_id = $2 and x.invoice_id = y.invoice_id and x.included left join users u on u.id = r.declined_by
    where r.org_id = $1 and r.declined_by is not null and r.id <> $2 group by r.id, r.number, u.name, r.declined_why order by r.number desc limit 3`, [ctx.org.id, runId]);
export interface PayLine { supplier_id: string; name: string; sort_code: string; account: string; /** An account abroad has these instead. */ iban: string; bic: string; /** In the run's currency. */ amount: number; reference: string }
export interface ToPay { number: string; currency: string; lines: (PayLine & { /** What has happened to the supplier's details since the run was approved: they are others now, or have to be checked again. */ since: 'changed' | 'unsure' | null })[]; /** Why nothing more can be sent to the bank as it stands. */ stop: string | null }
/** What to pay at the bank, one line for each supplier. NewBooks never moves money itself, so an approved run is paid from this list. */
export async function payList(ctx: Ctx, runId: string): Promise<{ number: string; currency: string; lines: PayLine[] }> {
  const { number, currency, lines, stop } = await toPay(ctx, runId);
  if (stop) throw new UserError(stop);
  return { number, currency, lines: lines.map(({ since, ...l }) => l) };
}
/** An account that was approved, by enough of it to recognise it. */
export const toWhere = (l: Pick<PayLine, 'sort_code' | 'account' | 'iban' | 'bic'>): string => (l.iban ? inShort(l) : l.account ? `${dashed(l.sort_code)} ending ${l.account.slice(-4)}` : '');
/** The same for whoever is looking at the run or recording what has been paid, who has to see it even when no more can be sent. */
export async function toPay(ctx: Ctx, runId: string): Promise<ToPay> {
  if (!allowed(ctx, 'pay.approve')) need(ctx, 'pay.prepare');
  const run = await one(ctx, 'select * from payment_runs where org_id = $1 and id = $2', [ctx.org.id, runId], 'That payment run was not found.');
  if (!['approved', 'released'].includes(run.status)) throw new UserError(`${run.number} has to be approved before it can be paid.`);
  // Once it has been paid the list shows the accounts the money went to, and until then the ones that were approved, whatever the supplier's record says now.
  const rows = run.status === 'released'
    ? await ctx.db.q('select s.id as supplier_id, s.name, p.to_sort_code as sort_code, p.to_account as account, p.to_iban as iban, p.to_bic as bic, true as verified, true as same, coalesce(p.fx_amount, p.amount) as amount from payments p join suppliers s on s.id = p.supplier_id where p.org_id = $1 and p.run_id = $2 order by s.name, s.id', [ctx.org.id, runId])
    : await ctx.db.q(`select s.id as supplier_id, s.name, f.sort_code, f.account, f.iban, f.bic, s.bank_verified as verified, f.run_id is not null and (f.sort_code, f.account, f.iban, f.bic) is not distinct from (s.bank_sort_code, s.bank_account, s.bank_iban, s.bank_bic) as same, sum(coalesce(x.fx_amount, x.amount)) as amount
        from payment_run_items x join ap_invoices i on i.id = x.invoice_id join suppliers s on s.id = i.supplier_id left join payment_run_payees f on f.run_id = x.run_id and f.supplier_id = s.id
        where x.org_id = $1 and x.run_id = $2 and x.included and not exists (select 1 from payments p where p.run_id = x.run_id and p.supplier_id = s.id) group by s.id, f.run_id, f.supplier_id order by s.name, s.id`, [ctx.org.id, runId]);
  const moved = rows.find((r) => !r.same), unsure = rows.find((r) => !r.verified), [held] = run.status === 'approved' && !moved && !unsure ? await stuckIn(ctx, runId) : [];
  const stop = moved ? `${moved.name}'s bank details changed after ${run.number} was approved, so it can't pay them. If they asked for the change, take their invoices out of this run and prepare another for them. If they didn't, refuse the change on their page.`
    : unsure ? `${unsure.name}'s bank details have to be checked again before ${run.number} can pay them.`
      : held ? `${held.ref} from ${held.supplier} ${held.why}, so nothing more can be sent to the bank from ${run.number} until it is ${held.why === 'is in dispute' ? 'settled or ' : ''}taken out.` : null;
  return { number: run.number, currency: run.currency, stop, lines: rows.map((r) => ({ supplier_id: r.supplier_id, name: r.name, sort_code: r.sort_code ?? '', account: r.account ?? '', iban: r.iban ?? '', bic: r.bic ?? '', amount: r.amount, reference: run.number, since: !r.same ? 'changed' : !r.verified ? 'unsure' : null })) };
}
/**
 * What each payment in another currency should take from the bank, in pounds, at the rate for the day it is sent. The bank's own
 * rate is never quite this, so what it really took can be put in its place.
 */
export async function expectTaken(ctx: Ctx, runId: string): Promise<{ supplier_id: string; name: string; pay: number; pounds: number }[]> {
  const run = await one(ctx, 'select r.currency, r.pay_date, r.status, b.currency as bank_currency from payment_runs r join bank_accounts b on b.id = r.bank_account_id where r.org_id = $1 and r.id = $2', [ctx.org.id, runId]);
  if (run.currency === HOME || run.bank_currency !== HOME || run.status !== 'approved') return [];
  const rate = (await rateOn(ctx, run.currency, run.pay_date < ctx.today ? run.pay_date : ctx.today))!;
  return (await runTotals(ctx, runId)).map((t) => ({ supplier_id: t.supplier_id, name: t.name, pay: t.pay, pounds: toPounds(t.pay, rate) }));
}
/**
 * Records the payments once they have been sent from the bank: ledger entries, allocations and remittances. `took` is what the bank
 * took in pounds for each supplier, when it had to change them into another currency.
 */
export interface Release {
  /** The day the money left, when the bank has said. Otherwise the day the run was for, or today if that has passed. */ date?: Day;
  /** It left the bank as one amount, so it is one entry that one line on the statement belongs to. Otherwise there is one for each supplier. */ asOne?: boolean;
  /** Only these have been paid, and the rest of the run is still to pay. */ suppliers?: string[];
  /** Somebody says that the money did go to the account that was approved, though the supplier's details have changed since. */ went?: boolean;
  /** The day comes from the bank, so it is taken as it is. Somebody typing one is told when it can't be right. */ seen?: boolean;
  /** A payment that somebody agreed at the bank from here, with the account it went to and the one it came from. */ via?: { id: string; supplier_id: string; to_sort_code: string; to_account: string }; bankAccountId?: string;
}
export interface Released { payments: string[]; /** In the run's currency. */ total: number; currency: string; entries: { id: string; number: string; suppliers: string[]; amount: number }[]; /** How many suppliers are still to be paid. */ left: number }
export async function releaseRun(ctx: Ctx, runId: string, took: Record<string, number> = {}, o: Release = {}): Promise<Released> {
  need(ctx, 'pay.prepare');
  return inTx(ctx, async (c) => {
    const paid: string[] = [], entries: Released['entries'] = [];
    const run = await one(c, 'select r.*, b.account_id as bank_gl, b.name as bank, b.currency as bank_currency, b.pay_as_one from payment_runs r join bank_accounts b on b.id = coalesce($3, r.bank_account_id) where r.org_id = $1 and r.id = $2 for update of r', [c.org.id, runId, o.bankAccountId ?? null]);
    if (run.status !== 'approved') throw new UserError(run.status === 'released' ? `${run.number} is already recorded as paid.` : `${run.number} must be approved first.`);
    const ap = await control(c, 'ap'), all = await runTotals(c, runId), totals = o.suppliers ? all.filter((t) => o.suppliers!.includes(t.supplier_id)) : all;
    if (!totals.length) throw new UserError('Choose who was paid.');
    const atBank = o.via ? [] : await c.db.q<{ name: string }>(`select s.name from bank_payments b join suppliers s on s.id = b.supplier_id where b.org_id = $1 and b.run_id = $2 and b.supplier_id = any($3::uuid[]) and ${UNSETTLED} order by s.name`, [c.org.id, runId, totals.map((t) => t.supplier_id)]);
    if (atBank.length) throw new UserError(`A payment to ${listed(atBank.map((x) => x.name))} that was started from here is still with the bank. NewBooks records it once the bank has made it. If nobody is going to agree it, stop it first.`);
    const accounts = new Map((await toPay(c, runId)).lines.map((l) => [l.supplier_id, l])), moved = o.via || o.went ? undefined : totals.map((t) => accounts.get(t.supplier_id)!).find((l) => l.since);
    if (moved) throw new UserError(`${moved.name}'s bank details ${moved.since === 'changed' ? `changed after ${run.number} was approved` : `have to be checked again since ${run.number} was approved`}. ${toWhere(moved) ? `It was to pay ${toWhere(moved)}. If the money did go there, say so when you record it.` : 'If they have been paid, say so when you record it.'} If nobody has sent it, take their invoices out of this run instead.`);
    const fx = run.currency !== HOME, asOne = !fx && totals.length > 1 && (o.asOne ?? run.as_one ?? run.pay_as_one), left0 = o.date ?? (run.pay_date < c.today ? c.today : run.pay_date), entered = await postingDate(c, left0);
    // A bill can't be paid off before it is in the books. The bank's word for the day is taken, and the entry waits for the bill.
    const bills = await c.db.q<{ supplier_id: string; supplier_ref: string; invoice_date: Day; on: Day }>('select i.supplier_id, i.supplier_ref, i.invoice_date, j.date as on from payment_run_items x join ap_invoices i on i.id = x.invoice_id join journals j on j.id = i.journal_id where x.org_id = $1 and x.run_id = $2 and x.included and i.supplier_id = any($3::uuid[]) and j.date > $4 order by j.date desc, i.supplier_ref', [c.org.id, runId, totals.map((t) => t.supplier_id), entered]);
    if (bills.length && !o.via && !o.seen) throw new UserError(`${bills[0].supplier_ref} is ${bills[0].on === bills[0].invoice_date ? 'dated' : 'in the books from'} ${showDate(bills[0].on)}, so that is the earliest day it can be recorded as paid.`);
    const dates = new Map(totals.map((t) => [t.supplier_id, bills.find((b) => asOne || b.supplier_id === t.supplier_id)?.on ?? entered]));
    const sys = asSystem(c), rate = await rateOn(c, run.currency, entered < c.today ? entered : c.today), shared: { id: string; line: Line }[] = [];
    for (const t of totals) {
      const number = await nextNumber(c, 'payment'), date = dates.get(t.supplier_id)!, to = accounts.get(t.supplier_id)!;
      // The bills leave at what they were worth when they arrived. The money leaves at what it is worth now, and the difference is a gain or a loss.
      const left = !fx ? t.total : run.bank_currency === HOME ? took[t.supplier_id] ?? toPounds(t.pay, rate!) : toPounds(t.pay, rate!);
      if (fx && !(left > 0)) throw new UserError(`Enter what the bank took for ${t.name}.`);
      if (fx) await rateOn(c, run.currency, date < c.today ? date : c.today, rateFrom(t.pay, left));
      const went = o.via ? [o.via.to_sort_code, o.via.to_account, null, null] : [to.sort_code || null, to.account || null, to.iban || null, to.bic || null];
      const [p] = await c.db.q('insert into payments (org_id, number, run_id, supplier_id, date, amount, currency, fx_amount, to_sort_code, to_account, to_iban, to_bic) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) returning id', [c.org.id, number, runId, t.supplier_id, date, left, run.currency, fx ? t.pay : null, ...went]);
      if (asOne) shared.push({ id: p.id, line: { accountId: ap.id, debit: t.total, supplierId: t.supplier_id, description: `Payment ${number} to ${t.name}` } });
      const j = asOne ? null : await post(sys, { date, description: `Payment ${number} to ${t.name}`, source: 'payment', sourceId: p.id, lines: [{ accountId: ap.id, debit: t.total, supplierId: t.supplier_id }, { accountId: run.bank_gl, credit: left, supplierId: t.supplier_id, fxAmount: run.bank_currency === HOME ? null : -t.pay }, ...(await exchangeLine(c, left - t.total, `Change in exchange rate on ${number} to ${t.name}`, { supplierId: t.supplier_id }))] });
      if (j) { await c.db.q('update payments set journal_id = $2 where id = $1', [p.id, j.id]); entries.push({ id: j.id, number: j.number, suppliers: [t.supplier_id], amount: left }); }
      const items = await c.db.q('select x.amount, x.fx_amount, i.id, i.number, i.kind, i.supplier_ref, i.invoice_date, i.gross, i.paid, i.status, i.disputed from payment_run_items x join ap_invoices i on i.id = x.invoice_id where x.run_id = $1 and x.included and i.supplier_id = $2 order by i.invoice_date, i.number for update of i', [runId, t.supplier_id]);
      for (const it of items) {
        if (it.status !== 'posted' || it.gross - it.paid !== Math.abs(it.amount)) throw new UserError(`${it.number} has changed since the run was approved. Cancel the run and prepare a new one.`);
        await c.db.q('insert into payment_allocations (org_id, payment_id, invoice_id, amount, fx_amount) values ($1,$2,$3,$4,$5)', [c.org.id, p.id, it.id, it.amount, it.fx_amount]);
        await c.db.q("update ap_invoices set paid = gross, fx_paid = fx_gross, status = 'paid' where id = $1", [it.id]);
        await audit(sys, 'ap_invoice', it.id, 'paid', `${it.number} ${it.kind === 'credit_note' ? 'set against' : 'paid by'} ${number}${it.disputed ? ', while it was in dispute' : ''}`);
      }
      await sendMessage(sys, {
        kind: 'remittance', to: t.email, status: 'queued', entity: 'payment', entityId: p.id, supplierId: t.supplier_id, subject: `Remittance advice ${number} from ${c.org.name}`,
        body: `We have paid ${cash(t.pay, run.currency)} to your account on ${showDate(o.seen || o.via ? left0 : date)}.\n\n${items.map((it) => `${it.kind === 'credit_note' ? 'Credit note' : 'Invoice'} ${it.supplier_ref}, ${showDate(it.invoice_date)}: ${cash(inOwn(it, 'amount'), run.currency)}`).join('\n')}\n\nTotal ${cash(t.pay, run.currency)}\nOur reference ${number}\n\n${c.org.name}`,
      });
      await automated(sys, 'remittance', 'payment', p.id);
      paid.push(p.id);
    }
    if (asOne) {
      const j = await post(sys, wholeRun(run, dates.get(totals[0].supplier_id)!, shared.map((x) => x.line)));
      await c.db.q('update payments set journal_id = $2 where id = any($1::uuid[])', [paid, j.id]);
      entries.push({ id: j.id, number: j.number, suppliers: totals.map((t) => t.supplier_id), amount: sum(totals, (t) => t.total) });
    }
    if (o.via) await c.db.q('update bank_payments set payment_id = $2 where id = $1', [o.via.id, paid[0]]);
    const total = sum(totals, (t) => t.pay), left = all.length - totals.length;
    if (left) await askToPay(c, runId); else await c.db.q("update payment_runs set status = 'released', released_at = nb_now(), as_one = $2 where id = $1", [runId, asOne]);
    if (!left) await finishTasks(c, 'pay_run', runId);
    await audit(c, 'payment_run', runId, left ? 'part_released' : 'released', `${run.number} recorded as paid from ${run.bank}: ${plural(totals.length, 'payment')}${asOne ? ' in one amount' : ''}, ${cash(total, run.currency)}${left ? `, with ${plural(left, 'supplier')} still to pay` : ''}${bills.length ? `. The bank made it on ${showDate(left0)}, before ${bills[0].supplier_ref} was in the books, so it is entered on ${showDate(bills[0].on)}` : ''}${o.went && totals.some((t) => accounts.get(t.supplier_id)!.since) ? `. ${c.userName} says it went to the accounts that were approved` : ''}`);
    return { payments: paid, total, currency: run.currency, entries, left };
  });
}
export interface DueRun { id: string; number: string; bank_account_id: string; /** The statement can show it from here. */ from: Day; to: Day; asOne: boolean; people: { id: string; name: string; amount: number }[] }
/**
 * Approved runs in pounds that nobody has recorded as paid, for the bank statement to settle. A supplier whose payment is being agreed
 * at the bank from here is left out, because the bank answers for that one itself.
 */
export async function runsToPay(ctx: Ctx): Promise<DueRun[]> {
  const rows = await ctx.db.q<any>(`select r.id, r.number, r.bank_account_id, least(nb_day(r.approved_at), r.pay_date) as begins, greatest(nb_day(r.approved_at), r.pay_date) as ends, coalesce(r.as_one, a.pay_as_one) as as_one, s.id as supplier_id, s.name, sum(x.amount) as amount
    from payment_runs r join bank_accounts a on a.id = r.bank_account_id join payment_run_items x on x.run_id = r.id and x.included join ap_invoices i on i.id = x.invoice_id join suppliers s on s.id = i.supplier_id
    where r.org_id = $1 and r.status = 'approved' and r.currency = $2 and not exists (select 1 from payments p where p.run_id = r.id and p.supplier_id = s.id) and not exists (select 1 from bank_payments b where b.run_id = r.id and b.supplier_id = s.id and ${UNSETTLED})
    group by r.id, a.pay_as_one, s.id having sum(x.amount) > 0 order by r.pay_date, r.number, s.name, s.id`, [ctx.org.id, HOME]);
  return [...Map.groupBy(rows, (r) => r.id as string).values()].map((xs) => ({ id: xs[0].id, number: xs[0].number, bank_account_id: xs[0].bank_account_id, from: xs[0].begins, to: addDays(xs[0].ends, 10), asOne: xs[0].as_one, people: xs.map((x) => ({ id: x.supplier_id, name: x.name, amount: x.amount })) }));
}
/** The entry for a run that left the bank as one amount: what each supplier was paid, and a single figure from the bank. */
const wholeRun = (run: { id: string; number: string; bank_gl: string }, date: Day, lines: Line[]): Parameters<typeof post>[1] => ({ date, description: `${run.number}, ${plural(lines.length, 'payment')} to suppliers in one amount`, source: 'payment_run', sourceId: run.id, lines: [...lines, { accountId: run.bank_gl, credit: sum(lines, (l) => l.debit ?? 0) }] });
/** A payment started from here that the bank hasn't settled yet, or that it has made and that isn't in the books. The table goes by the name `b`. */
export const UNSETTLED = "(b.status in ('asking','waiting','agreed') or (b.status = 'sent' and b.payment_id is null))";
/**
 * What the bank really took for a payment in another currency, once its statement says. The payment is posted again at that, so the
 * bank account agrees to the penny, and the difference goes to exchange gains and losses. Gives the entry that stands.
 */
export async function tookInstead(ctx: Ctx, id: string, pounds: number): Promise<string> {
  return inTx(ctx, async (c) => {
    const p = await one(c, 'select p.*, s.name as supplier, b.account_id as bank_gl, j.date as posted from payments p join suppliers s on s.id = p.supplier_id join payment_runs r on r.id = p.run_id join bank_accounts b on b.id = r.bank_account_id join journals j on j.id = p.journal_id where p.org_id = $1 and p.id = $2 for update of p', [c.org.id, id]);
    if (p.amount === pounds || p.currency === HOME) return p.journal_id as string;
    const [{ owed }] = await c.db.q<{ owed: number }>('select sum(amount) as owed from payment_allocations where org_id = $1 and payment_id = $2', [c.org.id, id]), date = await postingDate(c, p.posted), was = p.amount as number;
    await reverse(c, p.journal_id, date, `the bank took ${money(pounds)}, not ${money(was)}`);
    const ap = await control(c, 'ap'), who = { supplierId: p.supplier_id };
    const j = await post(c, { date, description: `Payment ${p.number} to ${p.supplier}`, source: 'payment', sourceId: id, lines: [{ accountId: ap.id, debit: owed, ...who }, { accountId: p.bank_gl, credit: pounds, ...who }, ...(await exchangeLine(c, pounds - owed, `Change in exchange rate on ${p.number} to ${p.supplier}`, who))] });
    await c.db.q('update payments set amount = $2, journal_id = $3 where id = $1', [id, pounds, j.id]);
    await audit(c, 'payment', id, 'bank_rate', `The bank took ${money(pounds)} for ${own(p, 'amount')}. It was entered at ${money(was)}, so ${p.number} was posted again by ${j.number}.`);
    return j.id;
  });
}
/**
 * For a payment the bank returned, or that was recorded but never made. The invoices are owed again and can go into another run,
 * which needs its own approval. A returned payment usually means the account details are wrong, so they have to be checked again.
 */
export async function undoPayment(ctx: Ctx, id: string, o: { reason: string; date: Day; returned: boolean }): Promise<void> {
  need(ctx, 'pay.approve');
  const why = o.reason.trim();
  if (!why) throw new UserError('Say what happened to the payment.');
  await inTx(ctx, async (c) => {
    const p = await one(c, 'select p.*, s.name as supplier, j.date as posted, j.source from payments p join suppliers s on s.id = p.supplier_id left join journals j on j.id = p.journal_id where p.org_id = $1 and p.id = $2 for update of p', [c.org.id, id], 'That payment was not found.');
    if (p.cancelled_on) throw new UserError(`${p.number} has already been undone.`);
    if (p.source !== 'payment' && p.source !== 'payment_run') throw new UserError(`${p.number} came in with the opening balances, so it can't be undone here. Correct it with a journal.`);
    if (!isDay(o.date) || o.date < p.posted || o.date > c.today) throw new UserError(`Enter a date between ${showDate(p.posted)}, when it was recorded, and today.`);
    if (!o.returned && (await maybe(c, 'select 1 from bank_transactions where org_id = $1 and journal_id = $2', [c.org.id, p.journal_id]))) throw new UserError(`${p.number} is on the bank statement, so it did leave the bank. Undo the match first if that is wrong, or record that the bank returned it.`);
    const shared = p.source === 'payment_run';
    // The amount that left was wrong from the start, so its entry is put right on its own day and no day in between shows it wrongly.
    if (shared && !o.returned && (await postingDate(c, p.posted)) !== p.posted) throw new UserError(`${p.number} was recorded as part of one amount on ${showDate(p.posted)}, and that month is closed. Say that the bank sent it back instead, which puts it right today.`);
    const date = shared && !o.returned ? p.posted as Day : await postingDate(c, o.date), j = shared ? await takeFrom(c, p as Shared, date, why, o.returned) : await reverse(c, p.journal_id, date, why);
    // The rest of a run that is still being paid was approved without this, so paying it again needs an approval of its own.
    await c.db.q("update payment_run_items x set included = false from ap_invoices i, payment_runs r where x.run_id = $2 and r.id = x.run_id and r.status = 'approved' and i.id = x.invoice_id and i.supplier_id = $3 and x.org_id = $1", [c.org.id, p.run_id, p.supplier_id]);
    const back = await c.db.q("update ap_invoices i set paid = i.paid - abs(a.amount), fx_paid = i.fx_paid - abs(a.fx_amount), status = 'posted' from (select invoice_id, sum(amount) as amount, sum(fx_amount) as fx_amount from payment_allocations where org_id = $1 and payment_id = $2 group by invoice_id) a where i.id = a.invoice_id returning i.id, i.number", [c.org.id, id]);
    await c.db.q('update payments set cancelled_on = $2, cancel_journal_id = $3, cancel_reason = $4 where id = $1', [id, date, j.id, why]);
    for (const i of back) await audit(c, 'ap_invoice', i.id, 'payment_undone', `${p.number} ${o.returned ? 'was returned by the bank' : 'was never made'}, so ${i.number} is owed again. ${why}`);
    await unsend(c, 'remittance', id);
    await audit(c, 'payment', id, 'undone', `${p.number}, ${own(p, 'amount')} to ${p.supplier}, ${o.returned ? 'returned by the bank' : 'not made'}. Undone by ${j.number}. ${why}`);
    if (o.returned) {
      await c.db.q('update suppliers set bank_verified = false where id = $1', [p.supplier_id]);
      await audit(c, 'supplier', p.supplier_id, 'bank_returned', `The bank returned ${p.number}. Payments to ${p.supplier} are stopped until the account details are checked.`);
      await raiseTask(asSystem(c), { kind: 'verify_bank', title: `Check ${p.supplier}'s bank details`, detail: `The bank returned ${p.number} for ${own(p, 'amount')}. ${why} Call the supplier on a number you already hold.`, entity: 'supplier', entityId: p.supplier_id, role: 'finance_manager', high: true });
    }
  });
}
interface Shared { id: string; number: string; supplier: string; supplier_id: string; amount: number; journal_id: string; run_id: string; posted: Day }
/**
 * Takes one payment out of a run that left the bank as one amount. When the bank sent it back, that is an entry of its own, and its own
 * line on the statement. When it was never made, the amount that left was smaller, so the run's entry is made again without it.
 */
async function takeFrom(c: Ctx, p: Shared, date: Day, why: string, returned: boolean): Promise<{ id: string; number: string }> {
  const ap = await control(c, 'ap'), run = await one(c, 'select r.id, r.number, l.account_id as bank_gl from payment_runs r join journal_lines l on l.journal_id = $3 and l.credit > 0 where r.org_id = $1 and r.id = $2', [c.org.id, p.run_id, p.journal_id]) as { id: string; number: string; bank_gl: string };
  if (returned) return post(c, { date, description: `Payment ${p.number} to ${p.supplier} sent back by the bank: ${why}`, source: 'payment', sourceId: p.id, lines: [{ accountId: run.bank_gl, debit: p.amount, supplierId: p.supplier_id }, { accountId: ap.id, credit: p.amount, supplierId: p.supplier_id }] });
  const rest = await c.db.q<{ id: string; number: string; name: string; supplier_id: string; amount: number }>('select p.id, p.number, s.name, p.supplier_id, p.amount from payments p join suppliers s on s.id = p.supplier_id where p.org_id = $1 and p.journal_id = $2 and p.id <> $3 order by s.name, s.id', [c.org.id, p.journal_id, p.id]);
  const gone = await reverse(c, p.journal_id, date, `${p.number} to ${p.supplier} was never made. ${why}`);
  if (rest.length) {
    const j = await post(c, wholeRun(run, date, rest.map((x) => ({ accountId: ap.id, debit: x.amount, supplierId: x.supplier_id, description: `Payment ${x.number} to ${x.name}` }))));
    await c.db.q('update payments set journal_id = $2 where id = any($1::uuid[])', [rest.map((x) => x.id), j.id]);
  }
  return gone;
}
/** Stops at what has been paid: whoever is left goes back to being owed, and the run is finished. */
export async function finishRun(ctx: Ctx, runId: string, files = 0): Promise<number> {
  need(ctx, 'pay.prepare');
  return inTx(ctx, async (c) => {
    const run = await lockRun(c, runId), left = await runTotals(c, runId);
    if (run.status !== 'approved' || !(await maybe(c, 'select 1 from payments where org_id = $1 and run_id = $2', [c.org.id, runId]))) throw new UserError(`Nobody has been paid from ${run.number} yet. Cancel it instead.`);
    await notAtBank(c, run);
    await knowsFiles(c, run, files, 'whoever is left in it will still be paid.');
    await c.db.q('update payment_run_items x set included = false from ap_invoices i where x.org_id = $1 and x.run_id = $2 and x.included and i.id = x.invoice_id and i.supplier_id = any($3::uuid[])', [c.org.id, runId, left.map((t) => t.supplier_id)]);
    await c.db.q("update payment_runs set status = 'released', released_at = nb_now(), as_one = false where id = $1", [runId]);
    await finishTasks(c, 'pay_run', runId);
    await audit(c, 'payment_run', runId, 'finished', `${run.number} finished with ${listed(left.map((t) => t.name))} left out, ${paySaid(run, left)}`);
    return left.length;
  });
}
async function notAtBank(c: Ctx, run: { id: string }, supplierId: string | null = null): Promise<void> {
  const [x] = await c.db.q<{ name: string }>(`select s.name from bank_payments b join suppliers s on s.id = b.supplier_id where b.org_id = $1 and b.run_id = $2 and ($3::uuid is null or b.supplier_id = $3) and ${UNSETTLED} order by s.name limit 1`, [c.org.id, run.id, supplierId]);
  if (x) throw new UserError(`The payment to ${x.name} is still with the bank. Wait for its answer, or stop it first if nobody has agreed it.`);
}
export async function cancelRun(ctx: Ctx, runId: string, files = 0): Promise<void> {
  need(ctx, 'pay.prepare');
  await inTx(ctx, async (c) => {
    const run = await lockRun(c, runId);
    if (!['proposed', 'approved'].includes(run.status)) throw new UserError(`${run.number} is already ${run.status}.`);
    if (await maybe(c, 'select 1 from payments where org_id = $1 and run_id = $2 and cancelled_on is null', [c.org.id, runId])) throw new UserError(`Some of ${run.number} has been paid, so it can't be cancelled. Finish it without the rest instead.`);
    await notAtBank(c, run);
    await knowsFiles(c, run, files, 'everybody in it will still be paid.');
    await c.db.q("update payment_runs set status = 'cancelled' where id = $1", [runId]);
    await finishTasks(c, ['approve_run', 'pay_run'], runId, 'cancelled');
    await audit(c, 'payment_run', runId, 'cancelled', `${run.number} cancelled`);
  });
}

// Suppliers ------------------------------------------------------------------------------------

/** Paid either at a UK sort code and account number, or at an account abroad: its IBAN or number, and the code of its bank. */
export interface SupplierIn { currency?: string; abroad?: string | null; iban?: string; bic?: string; name: string; email?: string; address?: string; vatNumber?: string; termsDays: number; sortCode?: string; accountNumber?: string; defaultAccountId?: string | null }
const cleanBank = (s?: string) => (s ?? '').replace(/[^0-9]/g, '');
/** An IBAN carries two digits that check the rest, so a mistyped one can be told from a right one. */
export function isIban(s: string): boolean {
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(s)) return false;
  let left = 0;
  for (const ch of (s.slice(4) + s.slice(0, 4)).replace(/[A-Z]/g, (x) => String(x.charCodeAt(0) - 55))) left = (left * 10 + Number(ch)) % 97;
  return left === 1;
}
export interface PayTo { bank_sort_code: string | null; bank_account: string | null; bank_iban: string | null; bank_bic: string | null }
/** Checks an account abroad. Outside the countries that use IBANs an account has a plain number, which nothing in it can check. */
export function abroadAccount(iban = '', bic = ''): { iban: string | null; bic: string | null } {
  const a = iban.toUpperCase().replace(/[\s-]/g, ''), b = bic.toUpperCase().replace(/\s/g, '');
  if (!a && !b) return { iban: null, bic: null };
  if (!a) throw new UserError('Enter the IBAN or account number as well as the bank\'s code.');
  if (/^[A-Z]{2}\d{2}/.test(a) ? !isIban(a) : !/^[A-Z0-9]{4,34}$/.test(a)) throw new UserError(/^[A-Z]{2}\d{2}/.test(a) ? 'That IBAN isn\'t right. Check it against the supplier\'s own paper.' : 'Enter an IBAN, or the account number the supplier gave you.');
  if (b && !/^[A-Z]{6}[A-Z0-9]{2}([A-Z0-9]{3})?$/.test(b)) throw new UserError('A BIC, which some banks call a SWIFT code, has 8 or 11 letters and numbers.');
  if (!b && !isIban(a)) throw new UserError('Enter the BIC, or SWIFT code, of the supplier\'s bank. An account number alone doesn\'t say which bank it is at.');
  return { iban: a, bic: b || null };
}
const sameAccount = (a: PayTo, b: PayTo) => a.bank_sort_code === b.bank_sort_code && a.bank_account === b.bank_account && a.bank_iban === b.bank_iban && a.bank_bic === b.bank_bic;
const NOWHERE: PayTo = { bank_sort_code: null, bank_account: null, bank_iban: null, bank_bic: null };
const priorOf = (s: any): PayTo => ({ bank_sort_code: s.prior_sort_code, bank_account: s.prior_account, bank_iban: s.prior_iban, bank_bic: s.prior_bic });
/** The number that says which account it is, or nothing if none is held. */
export const accountOf = (s: Partial<PayTo>): string | null => s.bank_iban ?? s.bank_account ?? null;
function checkSupplier(ctx: Ctx, s: SupplierIn): PayTo {
  if (!s.name.trim()) throw new UserError('Enter the supplier\'s name.');
  if (s.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s.email)) throw new UserError('Enter a valid email address, or leave it empty.');
  if (!Number.isInteger(s.termsDays) || s.termsDays < 0 || s.termsDays > 365) throw new UserError('Payment terms must be between 0 and 365 days.');
  const sc = cleanBank(s.sortCode), an = cleanBank(s.accountNumber);
  if (sc && sc.length !== 6) throw new UserError('A sort code has six digits.');
  if (an && an.length !== 8) throw new UserError('An account number has eight digits.');
  if (!!sc !== !!an) throw new UserError('Enter both the sort code and the account number.');
  const away = abroadAccount(s.iban, s.bic);
  if (an && away.iban) throw new UserError('Enter either a UK sort code and account number or an account abroad, not both.');
  mayUse(ctx, s.currency || HOME);
  return { bank_sort_code: sc || null, bank_account: an || null, bank_iban: away.iban, bank_bic: away.bic };
}
export async function saveSupplier(ctx: Ctx, s: SupplierIn, id?: string): Promise<string> {
  need(ctx, 'ap.process');
  const now = checkSupplier(ctx, s), an = accountOf(now), more = [now.bank_iban, now.bank_bic, s.currency || HOME, ['services', 'goods'].includes(s.abroad ?? '') ? s.abroad : null];
  return inTx(ctx, async (c) => {
    if (!id) {
      const base = s.name.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6) || 'SUP';
      const [{ n }] = await c.db.q<{ n: number }>('select count(*) as n from suppliers where org_id = $1 and code like $2', [c.org.id, `${base}%`]);
      const [r] = await c.db.q('insert into suppliers (org_id, code, name, email, vat_number, terms_days, bank_sort_code, bank_account, default_account_id, address, bank_iban, bank_bic, currency, abroad) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) returning id',
        [c.org.id, `${base}${String(n + 1).padStart(2, '0')}`, s.name.trim(), s.email || null, s.vatNumber || null, s.termsDays, now.bank_sort_code, now.bank_account, s.defaultAccountId || null, s.address?.trim() || null, ...more]);
      await audit(c, 'supplier', r.id, 'created', `${s.name} added`);
      if (an) await bankChanged(c, r.id, s.name);
      return r.id as string;
    }
    const old = await one(c, 'select * from suppliers where org_id = $1 and id = $2 for update', [c.org.id, id]);
    const changed = !sameAccount(old as PayTo, now);
    // The last details that were checked are kept until the new ones have been, in case it turns out that nobody at the supplier asked for a change.
    const checked: PayTo = old.bank_verified ? old as PayTo : priorOf(old), back = changed && !!an && sameAccount(checked, now);
    const prior = !changed ? priorOf(old) : back || !an ? NOWHERE : checked;
    await c.db.q('update suppliers set name=$2, email=$3, vat_number=$4, terms_days=$5, bank_sort_code=$6, bank_account=$7, default_account_id=$8, bank_verified=$9, address=$10, prior_sort_code=$11, prior_account=$12, prior_iban=$13, prior_bic=$14, bank_iban=$15, bank_bic=$16, currency=$17, abroad=$18 where id = $1',
      [id, s.name.trim(), s.email || null, s.vatNumber || null, s.termsDays, now.bank_sort_code, now.bank_account, s.defaultAccountId || null, changed ? back : old.bank_verified, s.address?.trim() || null, prior.bank_sort_code, prior.bank_account, prior.bank_iban, prior.bank_bic, ...more]);
    await readdress(c, 'supplier_id', id, old.email, s.email || null);
    await audit(c, 'supplier', id, 'updated', `${s.name} updated`, { emailWas: old.email });
    if (changed && an && !back) await bankChanged(c, id, s.name);
    else if (changed) {
      await audit(c, 'supplier', id, an ? 'bank_restored' : 'bank_removed', an ? `Bank details for ${s.name} put back to the ones that were checked before, ending ${an.slice(-4)}` : `Bank details for ${s.name} removed. Nothing can be paid until new ones are entered and checked.`, { sortCode: old.bank_sort_code ?? old.bank_bic, account: accountOf(old) });
      await finishTasks(c, 'verify_bank', id, 'cancelled'); await finishTasks(c, 'turned_down', id);
    }
    return id;
  });
}
/** A changed bank account is the commonest payment fraud, so nothing is paid until a second person has checked it. */
async function bankChanged(ctx: Ctx, id: string, name: string): Promise<void> {
  await audit(ctx, 'supplier', id, 'bank_changed', `Bank details entered for ${name}. Payments are stopped until ${byOnePerson(ctx.org) ? 'they have been checked with the supplier' : 'a second person verifies them'}.`);
  await finishTasks(ctx, 'turned_down', id);
  await raiseTask(asSystem(ctx), { not: [ctx.userId], kind: 'verify_bank', title: `Verify new bank details for ${name}`, detail: `Entered by ${ctx.userName}. Call the supplier on a number you already hold, not one from the message that asked for the change.`, entity: 'supplier', entityId: id, role: 'finance_manager', due: addDays(ctx.today, 2), high: true });
}
export async function verifyBank(ctx: Ctx, id: string, how: string): Promise<void> {
  need(ctx, 'suppliers.bank');
  if (how.trim().length < 5) throw new UserError('Record who you spoke to and the number you called.');
  await inTx(ctx, async (c) => {
    const s = await one(c, 'select * from suppliers where org_id = $1 and id = $2 for update', [c.org.id, id]);
    if (!accountOf(s)) throw new UserError('There are no bank details to verify.');
    if (s.bank_verified) throw new UserError('These bank details are already verified.');
    const last = await maybe<{ user_id: string }>(c, "select user_id from audit_log where org_id = $1 and entity_id = $2 and action = 'bank_changed' order by id desc limit 1", [c.org.id, id]);
    const alone = await signOff(c, 'suppliers.bank', last?.user_id, 'You entered these bank details, so someone else needs to check them.');
    await c.db.q('update suppliers set bank_verified = true, prior_sort_code = null, prior_account = null, prior_iban = null, prior_bic = null where id = $1', [id]);
    await audit(c, 'supplier', id, 'bank_verified', `Bank details for ${s.name} verified${alone}: ${how}`);
    await finishTasks(c, 'verify_bank', id);
  });
}
/**
 * The other thing a phone call can show. Either nobody at the supplier asked for a change, so the details that were checked before
 * go back, or the ones entered are wrong, so they are cleared. Either way no money can go to the account that was refused.
 */
export async function refuseBank(ctx: Ctx, id: string, how: string, unchanged: boolean): Promise<void> {
  need(ctx, 'suppliers.bank');
  if (how.trim().length < 5) throw new UserError('Record who you spoke to and what they said.');
  await inTx(ctx, async (c) => {
    const s = await one(c, 'select * from suppliers where org_id = $1 and id = $2 for update', [c.org.id, id]);
    const mine = accountOf(s), was = priorOf(s), to = unchanged ? was : NOWHERE;
    if (!mine) throw new UserError('There are no bank details to check.');
    if (s.bank_verified) throw new UserError('These bank details are already verified.');
    if (unchanged && !accountOf(was)) throw new UserError('No earlier details were checked, so there is nothing to go back to.');
    const last = await maybe<{ user_id: string | null }>(c, "select user_id from audit_log where org_id = $1 and entity_id = $2 and action = 'bank_changed' order by id desc limit 1", [c.org.id, id]);
    await c.db.q('update suppliers set bank_sort_code = $2, bank_account = $3, bank_iban = $4, bank_bic = $5, bank_verified = $6, prior_sort_code = null, prior_account = null, prior_iban = null, prior_bic = null where id = $1', [id, to.bank_sort_code, to.bank_account, to.bank_iban, to.bank_bic, unchanged]);
    await audit(c, 'supplier', id, 'bank_refused', `Bank details ending ${mine.slice(-4)} refused for ${s.name}: ${full(how.trim())} ${unchanged ? `The ones checked before, ending ${accountOf(was)!.slice(-4)}, are back in use.` : 'Payments are stopped until the right ones are entered and checked.'}`, { sortCode: s.bank_sort_code ?? s.bank_bic, account: mine });
    await finishTasks(c, 'verify_bank', id);
    await turnedDown(c, { entity: 'supplier', entityId: id, title: unchanged ? `${s.name} hasn't changed its bank details` : `The bank details for ${s.name} are wrong`, why: `${full(how.trim())}${unchanged ? ' Whoever asked for the change may not be the supplier, so don\'t reply to them.' : ''}`, to: last?.user_id });
  });
}

// Supplier enquiries -----------------------------------------------------------------------------

export interface Explanation { stage: string; internal: string; external: string; waitingFor: { name: string; userId: string | null } | null }
/** Works out where an invoice has got to, once for colleagues and once in words fit to send to the supplier. */
export async function explain(ctx: Ctx, id: string): Promise<Explanation> {
  const i = await getInvoice(ctx, id);
  const credit = i.kind === 'credit_note', ref = i.supplier_ref, amount = own(i, 'gross'), it = `${credit ? 'Credit note' : 'Invoice'} ${ref} for ${amount}`;
  if (i.status === 'paid') {
    const p = await maybe(ctx, "select p.number, p.date, exists (select 1 from messages m where m.org_id = p.org_id and m.entity_type = 'payment' and m.entity_id = p.id and m.kind = 'remittance' and m.status = 'sent') as told from payment_allocations a join payments p on p.id = a.payment_id where a.org_id = $1 and a.invoice_id = $2 and p.cancelled_on is null order by p.date desc, p.number desc limit 1", [ctx.org.id, id]);
    const on = p ? ` on ${showDate(p.date)}, reference ${p.number}` : '';
    // A credit note is never paid. It came off a payment, or they gave the money back, or some of each.
    if (credit) {
      const [back] = (await paidBack(ctx, 'bill', id)).filter((r) => !r.cancelled_on).reverse();
      const how = [p && `taken off what we paid${on}`, back && `paid back to us on ${showDate(back.date)}`].filter(Boolean).join(' and ');
      return { stage: 'Settled', internal: back ? `Paid back on ${showDate(back.date)}, ${back.number}.${p ? ` The rest was taken off ${p.number} on ${showDate(p.date)}.` : ''}` : p ? `Taken off ${p.number} on ${showDate(p.date)}.` : 'Settled.', external: `${it} was ${how || 'settled'}.`, waitingFor: null };
    }
    return { stage: 'Paid', internal: `Paid${on}.`, external: `${it} was paid${on}.${p?.told ? ' Remittance advice has been sent.' : ''}`, waitingFor: null };
  }
  if (i.status === 'rejected') return { stage: 'Rejected', internal: `Rejected: ${i.hold_reason}`, external: `${it} was not accepted. ${await hearing(ctx, id, 'why')}`, waitingFor: null };
  if (i.disputed && i.short) return { stage: 'In dispute', internal: i.hold_reason!, external: `${it} is on hold. ${await askingFor(ctx, i.po_id!)}`, waitingFor: null };
  if (i.disputed) return { stage: 'In dispute', internal: i.hold_reason ?? 'In dispute.', external: `${it} is being queried by our team. ${await hearing(ctx, id, 'what the question is')}`, waitingFor: null };
  if (i.status === 'posted') {
    const run = await maybe(ctx, "select r.number, r.pay_date, r.status from payment_run_items x join payment_runs r on r.id = x.run_id where x.org_id = $1 and x.invoice_id = $2 and x.included and r.status in ('proposed','approved') limit 1", [ctx.org.id, id]);
    // A credit note waits for a bill to come off, so nothing about paying it applies.
    if (credit) return run ? { stage: 'In a payment run', internal: `In payment run ${run.number}, which takes it off what they are paid on ${showDate(run.pay_date)}.`, external: `${it} is planned to come off what we pay on ${showDate(run.pay_date)}.`, waitingFor: null }
      : { stage: 'Not used yet', internal: `${i.paid ? `${cash(inOwn(i, 'gross') - inOwn(i, 'paid'), i.currency)} of it is left. It` : 'It'} comes off what they are paid next. If they pay it back instead, record that here.`, external: `${it} will come off our next payment to you.`, waitingFor: null };
    if (run) return { stage: 'In a payment run', internal: `In payment run ${run.number}, to pay on ${showDate(run.pay_date)}.`, external: `${it} is approved and is planned for payment on ${showDate(run.pay_date)}.`, waitingFor: null };
    const [s] = await ctx.db.q('select coalesce(s.bank_iban, s.bank_account) as bank_account, s.bank_verified from ap_invoices i join suppliers s on s.id = i.supplier_id where i.org_id = $1 and i.id = $2', [ctx.org.id, id]);
    if (!s.bank_account) return { stage: 'Approved', internal: 'Approved, but no bank details are held for this supplier, so it can\'t go into a payment run.', external: `${it} is approved. We don't hold your bank details yet, so please send them on your letterhead.`, waitingFor: null };
    const back = await maybe(ctx, 'select p.number, p.cancelled_on, p.cancel_reason from payment_allocations a join payments p on p.id = a.payment_id where a.org_id = $1 and a.invoice_id = $2 and p.cancelled_on is not null order by p.cancelled_on desc, p.number desc limit 1', [ctx.org.id, id]);
    if (!s.bank_verified) return { stage: 'Approved', internal: `${back ? `${back.number} was undone on ${showDate(back.cancelled_on)}: ${back.cancel_reason} ` : ''}Approved, but the supplier's bank details have to be checked ${byOnePerson(ctx.org) ? 'with them' : 'by a second person'} before it can be paid.`, external: back ? `We paid invoice ${ref} for ${amount}, but the payment came back to us. We need to confirm your bank details by phone before we can send it again.` : `${it} is approved. We need to confirm your bank details by phone before we can pay it.`, waitingFor: { name: await whose(ctx, 'finance_manager', 'suppliers.bank'), userId: null } };
    const late = i.due_date < ctx.today;
    return { stage: 'Ready to pay', internal: `Approved. Due ${showDate(i.due_date)}${late ? ` (${relative(i.due_date, ctx.today)})` : ''}, and will be picked up by the next payment run.`, external: `${it} is approved. ${late ? 'It will be included in our next payment run.' : `It is due for payment on ${showDate(i.due_date)}.`}`, waitingFor: null };
  }
  if (i.status === 'approval') {
    const t = await maybe(ctx, "select t.assignee_id, u.name from tasks t left join users u on u.id = t.assignee_id where t.org_id = $1 and t.entity_id = $2 and t.kind = 'approve_invoice' and t.status = 'open'", [ctx.org.id, id]);
    const who = t?.name ?? (await whose(ctx, 'finance_manager', 'ap.override'));
    return { stage: 'Waiting for approval', internal: `Waiting for ${who} to approve. There is no purchase order.`, external: `${it} did not quote a purchase order, so somebody here has to approve it first. Quoting an order number on future invoices will speed up payment.`, waitingFor: { name: who, userId: t?.assignee_id ?? null } };
  }
  const lines = await ctx.db.q('select l.*, p.received, p.qty as ordered, p.invoiced, p.description as item, p.currency as agreed_in, p.unit_price as agreed, p.fx_unit_price as fx_agreed from ap_invoice_lines l left join po_line_position p on p.po_line_id = l.po_line_id where l.invoice_id = $1 order by l.line_no', [id]);
  const po = i.po_id ? await maybe(ctx, 'select o.number, o.receiver_id, u.name as receiver from purchase_orders o left join users u on u.id = o.receiver_id where o.id = $1', [i.po_id]) : null;
  const short = lines.filter((l) => ['qty', 'no_receipt'].includes(l.match_status));
  const price = lines.filter((l) => l.match_status === 'price'), extra = lines.filter((l) => l.match_status === 'no_line');
  const say: string[] = [];
  if (short.length) say.push(`Our records for order ${po?.number} show ${short.map((l) => `${qtyText(l.received - l.invoiced)} received out of the ${qtyText(l.qty)} you have invoiced (${l.item})`).join(' and ')}. We have asked our team to confirm the remaining ${short.length === 1 ? qtyText(l_short(short[0])) : 'items'}. If they have not been sent yet, please tell us the delivery date, or send a credit note for the difference so that we can pay for what has arrived`);
  if (price.length) say.push(price.map((l) => `${l.item} was ordered at ${cash(l.fx_agreed ?? l.agreed, l.agreed_in)} each and invoiced at ${cash(inOwn(l, 'unit_price'), i.currency)}. Please confirm the price or send a credit note`).join('. '));
  if (extra.length) say.push(`${extra.map((l) => l.description).join(' and ')} ${extra.length === 1 ? 'does' : 'do'} not appear on our order. Please tell us who asked for ${extra.length === 1 ? 'it' : 'them'}`);
  return {
    stage: 'On hold', internal: i.hold_reason ?? 'On hold.',
    external: `${it} is on hold. ${say.join('. ') || 'We are checking it against our order'}.`,
    waitingFor: short.length ? { name: po?.receiver ?? 'the receiver', userId: po?.receiver_id ?? null } : price.length ? { name: await whose(ctx, 'finance_manager', 'ap.override'), userId: null } : extra.length ? { name: 'accounts payable', userId: null } : null,
  };
}
const l_short = (l: any): number => l.qty - (l.received - l.invoiced);

/** A supplier chases. The reply is prepared from the live position, and whoever is holding things up is reminded. */
export async function answerEnquiry(ctx: Ctx, messageId: string): Promise<string | null> {
  const m = await one(ctx, 'select * from messages where org_id = $1 and id = $2', [ctx.org.id, messageId]);
  if (!m.supplier_id) return null;
  const sup = await one(ctx, 'select * from suppliers where org_id = $1 and id = $2', [ctx.org.id, m.supplier_id]);
  const asked = `${m.subject}\n${m.body}`;
  const all = await ctx.db.q<ApInvoice>("select * from ap_invoices where org_id = $1 and supplier_id = $2 and kind = 'invoice' order by invoice_date desc, number desc", [ctx.org.id, m.supplier_id]);
  // Numbers introduced as invoices. A reference always has a digit in it, so "invoice for" isn't taken for one.
  const spoken = [...new Set([...asked.matchAll(/\b(?:invoices?|inv)(?:\s+(?:number|no|ref|reference))?[\s#:.]*((?=[A-Z/-]*\d)[A-Z0-9][A-Z0-9/-]{2,})/gi)].map((x) => x[1]!))];
  // Either side may leave the letters off: "invoice 1045" for NL-1045, or NL-1045 for one recorded here as 1045.
  const digits = (r: string) => bare(r).replace(/^[A-Z]+/, ''), same = (q: string, r: string) => bare(q) === bare(r) || (digits(q).length >= 3 && digits(q) === digits(r) && (bare(q) === digits(q) || bare(r) === digits(r)));
  const refs = quoting(all.filter((i) => bare(i.supplier_ref).length >= 3), (i) => i.supplier_ref), quoted = new Set(refs(asked)), named = all.filter((i) => quoted.has(i) || spoken.some((q) => same(q, i.supplier_ref)));
  const missing = spoken.filter((q) => !refs(q).length && !named.some((i) => same(q, i.supplier_ref)));
  const about = named.length ? named : all.filter((i) => !['paid', 'rejected'].includes(i.status));
  const parts: string[] = [];
  for (const i of about.slice(0, 10)) {
    const e = await explain(ctx, i.id);
    parts.push(e.external);
    // Asked about a different invoice, so telling a colleague they asked about this one would be wrong.
    if (e.waitingFor && i.po_id && (named.length || !missing.length)) {
      const t = await maybe(ctx, "select * from tasks where org_id = $1 and kind = 'confirm_receipt' and entity_id = $2 and status = 'open'", [ctx.org.id, i.po_id]);
      if (t && t.last_reminded !== ctx.today) {
        await ctx.db.q("update tasks set priority = 'high' where id = $1", [t.id]);
        await remind(ctx, t.id, `${sup.name} has asked when invoice ${i.supplier_ref} will be paid.`);
      }
    }
  }
  const unknown = missing.length ? [`We have no record of invoice ${missing.slice(0, 5).join(' or ')}. Please send a copy to this address and quote our purchase order number.`] : [];
  const body = [...unknown, ...parts].join('\n\n') || 'All of the invoices we hold for you have been paid. If you are expecting payment for another, please send a copy and quote our purchase order number.';
  const id = await sendMessage(ctx, { kind: 'enquiry_reply', to: m.from_addr, status: 'draft', entity: about[0] ? 'ap_invoice' : undefined, entityId: about[0]?.id, supplierId: m.supplier_id, replyTo: messageId, subject: /^re:/i.test(m.subject) ? m.subject : `Re: ${m.subject}`, body: `Thank you for your message.\n\n${body}\n\nAccounts payable\n${ctx.org.name}` });
  await audit(ctx, 'message', messageId, 'reply_prepared', `Reply prepared for ${sup.name}`, { replyId: id });
  await automated(ctx, 'enquiry_reply', 'message', messageId);
  return id;
}
