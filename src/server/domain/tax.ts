import { Ctx, Org, UserError, inTx, need } from '../context';
import { audit, finishTasks, maybe, one, raiseTask } from '../core';
import { costChanged } from './advance';
import { askFor, costLess } from './assets';
import { VAT_BACK, VAT_KEPT } from './coding';
import { activity, control, post, postingDate, profitAndLoss, yearOf } from './ledger';
import { heldOf, repriced } from './stock';
import { TAX, TaxCode, registered, reverseVat, vatOn } from './tax-codes';
import { atHmrc, remindVat, vatLink } from './vat-filing';
import { AIA_LIMIT, CT_CHECKED_TO, CT_INSTALMENTS, CT_RATES, type CtRates, wdaRate, wdaWhy } from '../filing/rates';
import { addDays, addMonths, Day, daysBetween, endOfMonth, isDay, showDate, fyStart, showMonth, startOfMonth } from '@/lib/dates';
import { money, mulDiv, sum } from '@/lib/money';

// VAT --------------------------------------------------------------------------------------------

/** `direct` is a sale or a purchase that had no invoice here: money coded from the bank, or an asset sold. An `entry` is a journal posted to a VAT account by hand. */
/** A service from abroad is there twice, because its buyer accounts for the VAT as if they had also sold it. `reverse` is the selling half. */
export interface VatDoc { id: string; type: 'sale' | 'purchase' | 'entry'; direct?: boolean; reverse?: boolean; number: string; party: string; date: Day; net: number; vat: number; late: boolean; href: string }
export interface VatReturn { start: Day; end: Day; box1: number; box2: number; box3: number; box4: number; box5: number; box6: number; box7: number; box8: number; box9: number; docs: VatDoc[]; ledger: number; difference: number; due: Day; warnings: string[]; /** What is in these figures from the software used before. */ before?: VatBefore | null }

export async function nextVatPeriod(ctx: Ctx): Promise<{ start: Day; end: Day }> {
  const last = await maybe<{ end_date: Day }>(ctx, 'select end_date from vat_returns where org_id = $1 order by end_date desc limit 1', [ctx.org.id]), begun = await begins(ctx);
  if (byClaim(ctx.org, ctx.today)) {
    // A claim can cover any run of whole months, and none is needed when there is nothing to claim. So the next one takes everything up to the end of last month.
    const ended = addDays(startOfMonth(ctx.today), -1);
    let start = last && addDays(last.end_date, 1);
    if (!start) { const { buys, other } = await vatDocs(ctx, ctx.today, ctx.today); start = startOfMonth([...buys, ...other].filter((d) => d.vat).map((d) => d.date).sort()[0] ?? ended); }
    return { start, end: ended > start ? ended : endOfMonth(start) };
  }
  // HMRC knows the dates best. A period that ended before these books began belongs to whatever was used then.
  const theirs = atHmrc(await vatLink(ctx))?.periods.filter((p) => p.end >= begun && (!last || p.start > last.end_date)).sort((a, b) => (a.start < b.start ? -1 : 1))[0];
  if (theirs) return { start: theirs.start, end: theirs.end };
  if (last) { const start = addDays(last.end_date, 1); return { start, end: endOfMonth(addMonths(start, 2)) }; }
  // Quarters aligned to the financial year until a return has been finalised. The first begins when the registration did.
  const from: Day | undefined = ctx.org.settings.vatFrom;
  let start = yearOf(ctx, addMonths(ctx.today, -3)).start;
  while (addMonths(start, 6) <= ctx.today || addMonths(start, 3) <= (from && from > begun ? from : begun)) start = addMonths(start, 3);
  return { start: from && from > start ? from : start, end: endOfMonth(addMonths(start, 2)) };
}

/**
 * Sales, purchases and other VAT entries up to a date. They are the ones not declared yet, or the ones on a finished return.
 * What is from before the organisation registered is left out, unless it had VAT to reclaim, as an academy's purchases do.
 */
async function vatDocs(ctx: Ctx, start: Day, end: Day, on: string | null = null): Promise<{ sales: VatDoc[]; buys: VatDoc[]; other: (VatDoc & { control: string })[] }> {
  const inside = (Object.keys(TAX) as TaxCode[]).filter((k) => TAX[k].inVat), from: Day | null = (!on && ctx.org.settings.vatFrom) || null;
  const of = (or: string) => `${on ? 'i.vat_return_id = $5' : '$5::uuid is null and i.vat_return_id is null'} and ($6::date is null or i.invoice_date >= $6 or ${or} <> 0)`, inOrder = (docs: VatDoc[]) => docs.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const sales = await ctx.db.q<VatDoc>(
    `select i.id, 'sale' as type, i.number, c.name as party, i.invoice_date as date, i.invoice_date < $4 as late, '/receivables/' || i.id as href,
       (case when i.kind = 'credit_note' then -1 else 1 end) * coalesce((select sum(l.net) from ar_invoice_lines l where l.invoice_id = i.id and l.tax_code = any($3::text[])),0) as net,
       (case when i.kind = 'credit_note' then -1 else 1 end) * i.vat as vat
     from ar_invoices i join customers c on c.id = i.customer_id where i.org_id = $1 and i.status <> 'draft' and not i.opening and ${of('i.vat')} and i.invoice_date <= $2 order by i.invoice_date, i.number`, [ctx.org.id, end, inside, start, on, from]);
  const bought = await ctx.db.q<VatDoc & { own_net: number; own_vat: number }>(
    `select i.id, 'purchase' as type, i.supplier_ref as number, s.name as party, i.invoice_date as date, i.invoice_date < $4 as late, '/payables/' || i.id as href,
       (case when i.kind = 'credit_note' then -1 else 1 end) * coalesce(t.net, 0) as net, (case when i.kind = 'credit_note' then -1 else 1 end) * coalesce(t.vat, 0) as vat,
       (case when i.kind = 'credit_note' then -1 else 1 end) * coalesce(t.own_net, 0) as own_net, (case when i.kind = 'credit_note' then -1 else 1 end) * coalesce(t.own_vat, 0) as own_vat
     from ap_invoices i join suppliers s on s.id = i.supplier_id
       left join lateral (select sum(l.net) filter (where l.tax_code = any($3::text[])) as net, sum(l.vat - l.cost_vat + l.reverse_vat - l.reverse_kept) as vat,
         sum(l.net) filter (where l.reverse_vat > 0) as own_net, sum(l.reverse_vat) as own_vat from ap_invoice_lines l where l.invoice_id = i.id) t on true
     where i.org_id = $1 and i.status in ('posted','paid') and not i.opening and ${of('t.vat')} and i.invoice_date <= $2 order by i.invoice_date, i.number`, [ctx.org.id, end, inside, start, on, from]);
  const straight = await ctx.db.q<VatDoc & { tax_code: string }>(
    `select j.id, case e.box when 6 then 'sale' else 'purchase' end as type, true as direct, j.number, j.description as party, j.date, j.date < $3 as late, '/ledger/journals/' || j.id as href, e.net, e.vat, e.tax_code
     from vat_entries e join journals j on j.id = e.journal_id where e.org_id = $1 and j.date <= $2 and ${on ? 'e.vat_return_id = $4' : '$4::uuid is null and e.vat_return_id is null'} and ($5::date is null or j.date >= $5 or e.vat <> 0) order by j.date, j.number`, [ctx.org.id, end, start, on, from]);
  const other = await ctx.db.q<VatDoc & { control: string }>(
    `select l.id, 'entry' as type, l.number, l.journal_description as party, l.date, l.date < $3 as late, l.control, 0 as net, case when l.control = 'vat_out' then -l.amount else l.amount end as vat, '/ledger/journals/' || l.journal_id as href
     from ledger_lines l where l.org_id = $1 and l.control in ('vat_out','vat_in') and l.source not in ('ar_invoice','ar_credit','ap_invoice','ap_credit','opening','vat_return') and l.date <= $2 and not exists (select 1 from vat_entries e where e.journal_id = l.journal_id)
       and ${on ? 'exists (select 1 from vat_return_lines v where v.journal_line_id = l.id and v.vat_return_id = $4)' : '$4::uuid is null and not exists (select 1 from vat_return_lines v where v.journal_line_id = l.id)'} order by l.date, l.number, l.line_no`, [ctx.org.id, end, start, on]);
  const buys = bought.map(({ own_net, own_vat, ...d }): VatDoc => d), direct = straight.map(({ tax_code, ...d }): VatDoc => d);
  // The selling half of each service from abroad.
  const own = [...bought.filter((d) => d.own_vat).map(({ own_net, own_vat, ...d }): VatDoc => ({ ...d, type: 'sale', reverse: true, net: own_net, vat: own_vat })), ...straight.filter((d) => d.tax_code === 'V' && registered(ctx.org, d.date)).map(({ tax_code, ...d }): VatDoc => ({ ...d, type: 'sale', reverse: true, vat: vatOn(d.net, 'S') }))];
  return { sales: inOrder([...sales, ...own, ...direct.filter((d) => d.type === 'sale')]), buys: inOrder([...buys, ...direct.filter((d) => d.type === 'purchase')]), other };
}
/** VAT on sales and purchases that came in with the opening balances and hasn't been moved to the HMRC account by a return yet. Money owed is negative. */
async function openingVat(ctx: Ctx): Promise<{ out: number; in: number }> {
  const [r] = await ctx.db.q<{ out: number; in: number; gone: boolean }>("select coalesce(sum(amount) filter (where control = 'vat_out'),0) as out, coalesce(sum(amount) filter (where control = 'vat_in'),0) as in, exists (select 1 from vat_returns v where v.org_id = $1 and v.boxes ? 'opening') as gone from ledger_lines where org_id = $1 and source = 'opening' and control in ('vat_out','vat_in')", [ctx.org.id]);
  return r.gone ? { out: 0, in: 0 } : { out: r.out, in: r.in };
}
/** The day these books begin: the day after the balances that were moved in, or the first entry of all. */
export async function begins(ctx: Ctx): Promise<Day> {
  const r = await maybe<{ d: Day | null }>(ctx, "select coalesce((select max(cutover) + 1 from migrations_in where org_id = $1 and status = 'committed'), (select min(date) from journals where org_id = $1 and source not in ('opening','opening_item'))) as d", [ctx.org.id]);
  return r?.d ?? ctx.today;
}
/** The boxes a person copies from the software used before, for the part of a VAT period that is in there. Boxes 3 and 5 follow from them. */
export const BEFORE_BOXES = ['box1', 'box2', 'box4', 'box6', 'box7', 'box8', 'box9'] as const;
export interface VatBefore { start: Day; end: Day; boxes: Record<(typeof BEFORE_BOXES)[number], number>; from: string; by: string; on: Day }
/** The part of a period that was in other software, when the books moved in part-way through it. `has` is what was entered for it. */
export async function movedDuring(ctx: Ctx, start: Day, end: Day): Promise<{ end: Day; from: string; has: VatBefore | null } | null> {
  const m = byClaim(ctx.org, end) ? null : await maybe<{ cutover: Day; source_system: string }>(ctx, "select cutover, source_system from migrations_in where org_id = $1 and status = 'committed' and cutover >= $2 and cutover < $3 and not exists (select 1 from vat_returns v where v.org_id = $1 and v.end_date >= $2) order by cutover desc limit 1", [ctx.org.id, start, end]);
  if (!m) return null;
  const b: VatBefore | undefined = ctx.org.settings.vatBefore;
  return { end: m.cutover, from: m.source_system, has: b && b.start === start && b.end === m.cutover ? b : null };
}
/** The part that came from other software, in one sentence, for whoever adds the documents up. */
export const partOf = (b: VatBefore): string => `Also counted: ${showDate(b.start)} to ${showDate(b.end)} from ${b.from}, with ${money(b.boxes.box1)} of VAT on ${money(b.boxes.box6)} of sales and ${money(b.boxes.box4)} of VAT on ${money(b.boxes.box7)} of purchases. Entered by ${b.by} on ${showDate(b.on)}.`;
/** Keeps what the software used before says about the first part of a VAT period. Nothing there is entered as noughts. */
export async function saveBefore(ctx: Ctx, start: Day, end: Day, boxes: VatBefore['boxes']): Promise<void> {
  need(ctx, 'tax.edit');
  await inTx(ctx, async (c) => {
    const m = await movedDuring(c, start, end);
    if (!m) throw new UserError('Nothing in this period was in other software.');
    if (Object.values(boxes).some((n) => !Number.isSafeInteger(n))) throw new UserError('Enter each box in pounds and pence.');
    const b: VatBefore = { start, end: m.end, boxes, from: m.from, by: c.userName, on: c.today };
    await c.db.q("update organisations set settings = jsonb_set(settings, '{vatBefore}', $2::jsonb) where id = $1", [c.org.id, JSON.stringify(b)]);
    await audit(c, 'organisation', c.org.id, 'vat_before', `VAT for ${showDate(start)} to ${showDate(m.end)} entered from ${m.from}: ${money(boxes.box1 + boxes.box2)} on sales, ${money(boxes.box4)} on purchases`);
  });
}
/** Net mistakes in earlier returns that can be put right on the current one: always up to the first, and up to the second within 1% of box 6. Checked in VAT Notice 700/12 on 25 December 2026. */
const ERROR_LEAST = 1_000_000, ERROR_MOST = 5_000_000;
/**
 * Everything with a tax point up to the end date that has not been on a return before. An invoice that
 * arrives after its quarter was filed is therefore picked up by the next return, and never twice.
 */
export async function vatReturn(ctx: Ctx, start: Day, end: Day): Promise<VatReturn> {
  if (!isDay(end) || !isDay(start) || end < start) throw new UserError('Choose a valid VAT period.');
  const { sales, buys, other } = await vatDocs(ctx, start, end), moved = await movedDuring(ctx, start, end), old = moved?.has?.boxes;
  const box1 = sum(sales, (d) => d.vat) + sum(other.filter((o) => o.control === 'vat_out'), (o) => o.vat) + (old?.box1 ?? 0);
  const box4 = sum(buys, (d) => d.vat) + sum(other.filter((o) => o.control === 'vat_in'), (o) => o.vat) + (old?.box4 ?? 0);
  const docs = [...sales, ...buys, ...other];

  // The check: these documents against what the VAT accounts say, leaving out what earlier returns cleared and anything after the end date.
  const brought = await openingVat(ctx), [{ all }] = await ctx.db.q<{ all: number }>("select coalesce(sum(amount),0) as all from ledger_totals where org_id = $1 and control in ('vat_out','vat_in')", [ctx.org.id]), bal = brought.out + brought.in - all;
  const [{ after }] = await ctx.db.q<{ after: number }>(
    `select coalesce(sum(v),0) as after from (
       select (case when kind = 'credit_note' then -vat else vat end) as v from ar_invoices where org_id = $1 and status <> 'draft' and not opening and vat_return_id is null and invoice_date > $2
       union all select -(case when i.kind = 'credit_note' then -1 else 1 end) * coalesce((select sum(l.vat - l.cost_vat - l.reverse_kept) from ap_invoice_lines l where l.invoice_id = i.id),0) from ap_invoices i where i.org_id = $1 and i.status in ('posted','paid') and not i.opening and i.vat_return_id is null and i.invoice_date > $2
       union all select -l.amount from ledger_lines l where l.org_id = $1 and l.control in ('vat_out','vat_in') and l.source not in ('ar_invoice','ar_credit','ap_invoice','ap_credit','opening','vat_return') and l.date > $2) x`, [ctx.org.id, end]);
  const ledger = bal - after, box2 = old?.box2 ?? 0, box3 = box1 + box2, box5 = box3 - box4, own = box5 - (old ? old.box1 + old.box2 - old.box4 : 0);
  const [{ held }] = await ctx.db.q<{ held: number }>("select count(*) as held from ap_invoices where org_id = $1 and status in ('captured','on_hold','approval') and invoice_date <= $2", [ctx.org.id, end]);
  const warnings: string[] = [];
  const late = docs.filter((d) => d.late).length, claim = byClaim(ctx.org, end);
  if (late) warnings.push(`${late} item${late === 1 ? '' : 's'} dated before this period ${late === 1 ? 'hasn\'t' : 'haven\'t'} been ${claim ? 'claimed' : 'on a return'} yet, so ${late === 1 ? 'it is' : 'they are'} included here.`);
  // Buying something and claiming late is no error. Leaving a sale off is.
  const missed = Math.abs(sum([...sales, ...other.filter((o) => o.control === 'vat_out')].filter((d) => d.late && !d.reverse), (d) => d.vat));
  if (!claim && missed > ERROR_LEAST && (missed > ERROR_MOST || missed * 100 > Math.abs(sum(sales, (d) => d.net) + (old?.box6 ?? 0)))) warnings.push(`${money(missed)} of that is VAT on sales from before this period. HMRC lets you put an earlier mistake right here only up to ${money(ERROR_LEAST, { round: true })}, or up to ${money(ERROR_MOST, { round: true })} if it is no more than 1% of your sales in box 6. This is more, so it has to be reported to HMRC separately. Ask your accountant first.`);
  if (held) warnings.push(`${held} purchase invoice${held === 1 ? ' is' : 's are'} on hold or waiting for approval. ${held === 1 ? 'Its' : 'Their'} VAT is not reclaimed until ${held === 1 ? 'it is' : 'they are'} posted.`);
  const [{ exempt }] = await ctx.db.q<{ exempt: number }>(`select (select coalesce(sum(case when i.kind = 'credit_note' then -l.net else l.net end),0) from ar_invoice_lines l join ar_invoices i on i.id = l.invoice_id where i.org_id = $1 and l.tax_code = 'E' and i.id = any($2::uuid[]))
    + (select coalesce(sum(net),0) from vat_entries where org_id = $1 and box = 6 and tax_code = 'E' and journal_id = any($2::uuid[])) as exempt`, [ctx.org.id, sales.map((d) => d.id)]);
  // Import VAT that was put off isn't on any supplier's bill. It is on a statement that HMRC makes for each month.
  const [{ goods }] = await ctx.db.q<{ goods: number }>("select coalesce(sum(case when i.kind = 'credit_note' then -l.net else l.net end),0) as goods from ap_invoice_lines l join ap_invoices i on i.id = l.invoice_id where i.org_id = $1 and l.tax_code = 'I' and i.id = any($2::uuid[])", [ctx.org.id, buys.map((d) => d.id)]);
  if (goods > 0 && !claim && !(await maybe(ctx, "select 1 from journals where org_id = $1 and source = 'import_vat' and status = 'posted' and reversed_by is null and date between $2 and $3", [ctx.org.id, start, end]))) warnings.push(`Goods from abroad came to ${money(goods)}, and no import VAT has been entered. If you put it off instead of paying at the border, enter it below from the monthly statement HMRC makes for you.`);
  if (exempt > 0) warnings.push(`${money(exempt)} of these sales are exempt from VAT. That can limit the VAT you reclaim on purchases, and NewBooks has not limited it. Check with your accountant first.`);
  if (!claim) {
    // Six months after a bill was due, VAT follows the money. Someone has to check the facts first, so this says what it comes to and leaves the return alone.
    const six = "(greatest(i.due_date, i.invoice_date) + interval '6 months')::date", upTo = end < ctx.today ? end : ctx.today, vi = await control(ctx, 'vat_in'), how = `NewBooks has not included it. To put it on the return, post a journal to ${vi.code} ${vi.name}.`;
    const [{ unpaid, back }] = await ctx.db.q<{ unpaid: number; back: number }>(
      `select count(*) as unpaid, coalesce(sum(round(t.vat::numeric * (i.gross - i.paid) / i.gross)),0)::bigint as back from ap_invoices i cross join lateral (select sum(l.vat - l.cost_vat) as vat from ap_invoice_lines l where l.invoice_id = i.id) t
       where i.org_id = $1 and i.kind = 'invoice' and i.status = 'posted' and not i.opening and i.paid < i.gross and t.vat > 0 and ${six} between $2 and $3`, [ctx.org.id, start, upTo]);
    if (unpaid) warnings.push(`${unpaid} purchase invoice${unpaid === 1 ? '' : 's'} went six months past due in this period and still ${unpaid === 1 ? 'isn\'t' : 'aren\'t'} paid. HMRC wants the VAT you reclaimed on ${unpaid === 1 ? 'it' : 'them'} back until you pay, which is ${money(back)}. ${how}`);
    const [{ relief }] = await ctx.db.q<{ relief: number }>(
      `select coalesce(sum(round(i.vat::numeric * a.amount / i.gross)),0)::bigint as relief from ar_allocations a join ar_invoices i on i.id = a.invoice_id
       where a.org_id = $1 and a.write_off_journal_id is not null and i.vat > 0 and not i.opening and greatest(a.date, ${six}) between $2 and $3`, [ctx.org.id, start, upTo]);
    if (relief) warnings.push(`Debts you have written off include ${money(relief)} of VAT, and are now more than six months past due. You can usually claim it back as bad debt relief. ${how}`);
  }
  const { vatFrom, vatAdded } = ctx.org.settings as { vatFrom?: Day; vatAdded?: string };
  if (vatFrom && vatAdded) {
    // Sent between the day the registration began and the moment the number was entered here, and not credited since.
    const [{ bare }] = await ctx.db.q<{ bare: number }>("select count(*) as bare from ar_invoices i join journals j on j.id = i.journal_id where i.org_id = $1 and i.kind = 'invoice' and not i.opening and i.vat = 0 and i.invoice_date between $2 and $3 and j.posted_at < $4::timestamptz and exists (select 1 from ar_invoice_lines l where l.invoice_id = i.id and l.tax_code = 'O') and i.gross > coalesce((select sum(k.gross) from ar_invoices k where k.credits_invoice_id = i.id and k.status <> 'draft'),0)", [ctx.org.id, vatFrom, end, vatAdded]);
    if (bare) warnings.push(`${bare} sales invoice${bare === 1 ? '' : 's'} dated from ${showDate(vatFrom)} had no VAT, because your VAT number wasn't here yet. HMRC expects VAT on ${bare === 1 ? 'it, so credit it' : 'them, so credit each one'} and send it again.`);
    const [{ coded }] = await ctx.db.q<{ coded: number }>(`select count(*) as coded from journals j where j.org_id = $1 and $5 <> 'academy' and j.source = 'bank' and j.status = 'posted' and j.reversed_by is null and j.date between $2 and $3 and j.posted_at < $4::timestamptz
      and not exists (select 1 from vat_entries e where e.journal_id = j.id and e.vat <> 0) and exists (select 1 from journal_lines l join accounts a on a.id = l.account_id where l.journal_id = j.id and l.debit > 0 and a.type = 'expense' and a.fs_line <> 'staff_costs' and not a.vat_blocked)`, [ctx.org.id, vatFrom, end, vatAdded, ctx.org.sector]);
    if (coded) warnings.push(`${coded} payment${coded === 1 ? '' : 's'} dated from ${showDate(vatFrom)} ${coded === 1 ? 'was' : 'were'} coded from the bank before your VAT number was here, so any VAT in ${coded === 1 ? 'it' : 'them'} is still part of the cost. To reclaim it, undo ${coded === 1 ? 'the match' : 'each match'} in Banking and say what it was again.`);
  }
  const bare = (await ctx.db.q<{ name: string }>("select distinct s.name from ap_invoices i join suppliers s on s.id = i.supplier_id where i.org_id = $1 and i.id = any($2::uuid[]) and coalesce(s.vat_number,'') = '' and i.vat > 0 order by s.name", [ctx.org.id, buys.filter((d) => d.vat > 0).map((d) => d.id)])).map((s) => s.name);
  if (bare.length) warnings.push(`${bare.length > 3 ? `${bare.slice(0, 2).join(', ')} and ${bare.length - 2} others` : bare.join(' and ')} charged VAT, but ${bare.length === 1 ? 'has' : 'have'} no VAT number here. A VAT invoice has to show one, so check ${bare.length === 1 ? 'theirs' : 'each one'} and add it to the supplier.`);
  if (claim && box5 < 0 && -box5 < CLAIM_LEAST && !coversYear(start, end)) warnings.push(`This is under ${money(CLAIM_LEAST, { round: true })}. HMRC takes a claim that small only if it covers at least 12 months, so wait until there is more.`);
  if (end > ctx.today) warnings.push('This period has not ended yet.');
  if (old && (brought.out || brought.in) && old.box4 - old.box1 - old.box2 !== brought.out + brought.in) warnings.push(`The balances you moved in have ${money(Math.abs(brought.out + brought.in))} of VAT ${brought.out + brought.in > 0 ? 'to come back' : 'to pay'}, and what you entered from ${moved!.from} comes to ${money(Math.abs(old.box4 - old.box1 - old.box2))} ${old.box4 - old.box1 - old.box2 > 0 ? 'to come back' : 'to pay'}. Check them against each other.`);
  if (moved && !old) warnings.push(`${showDate(start)} to ${showDate(moved.end)} is in ${moved.from}, so its VAT isn't in these figures yet. Enter what ${moved.from} shows for those dates.`);
  return { start, end, box1, box2, box3, box4, box5, box6: sum(sales, (d) => d.net) + (old?.box6 ?? 0), box7: sum(buys, (d) => d.net) + (old?.box7 ?? 0), box8: old?.box8 ?? 0, box9: old?.box9 ?? 0, docs, ledger, difference: own - ledger, due: addDays(addMonths(addDays(end, 1), 1), 6), warnings, before: moved?.has ?? null };
}

/** A claim below this has to cover at least 12 months. Checked on GOV.UK on 25 December 2026. */
export const CLAIM_LEAST = 10_000;
export const coversYear = (start: Day, end: Day): boolean => addMonths(start, 12) <= addDays(end, 1);
/** Whether VAT comes back on form VAT126 and not on a return. That is how an academy that isn't registered reclaims it. */
export const byClaim = (org: Org, on: Day): boolean => org.sector === 'academy' && !registered(org, on);
export interface ClaimLine { id: string; date: Day; party: string; vatNumber: string | null; number: string; what: string; vat: number; href: string }
/** What form VAT126 asks for about each invoice: its date, who it is from, their VAT number, what it was for and the VAT. */
export async function claimLines(ctx: Ctx, docs: VatDoc[]): Promise<ClaimLine[]> {
  const more = new Map((await ctx.db.q<{ id: string; vat_number: string | null; what: string }>("select i.id, s.vat_number, (select string_agg(l.description, ', ' order by l.line_no) from ap_invoice_lines l where l.invoice_id = i.id and l.vat > l.cost_vat) as what from ap_invoices i join suppliers s on s.id = i.supplier_id where i.org_id = $1 and i.id = any($2::uuid[])", [ctx.org.id, docs.filter((d) => d.type === 'purchase' && d.vat).map((d) => d.id)])).map((x) => [x.id, x]));
  return docs.filter((d) => d.type !== 'sale' && d.vat).map((d) => ({ id: d.id, date: d.date, party: d.party, vatNumber: more.get(d.id)?.vat_number ?? null, number: d.number, what: more.get(d.id)?.what ?? d.party, vat: d.vat, href: d.href }));
}

/** Taxable sales in 12 months above which someone must register. Checked on GOV.UK on 25 December 2026. */
export const VAT_LIMIT = 9_000_000;
/**
 * Sales in the last 12 months that count towards having to register. For a business that is everything in its sales accounts,
 * however it came in. Elsewhere those accounts hold grants and donations too, so only what was invoiced counts. Exempt sales never do.
 */
export async function turnover(ctx: Ctx, at: Day): Promise<number> {
  const invoiced = (which: string) => `(select coalesce(sum(case when i.kind = 'credit_note' then -l.net else l.net end),0) from ar_invoice_lines l join ar_invoices i on i.id = l.invoice_id join accounts a on a.id = l.account_id where i.org_id = $1 and i.status <> 'draft' and not i.opening and i.invoice_date > $2 and i.invoice_date <= $3 and ${which})`;
  // A service from abroad counts as if the buyer had sold it to themselves, and a service to a business abroad doesn't count at all.
  const bought = "(select coalesce(sum(case when i.kind = 'credit_note' then -l.net else l.net end),0) from ap_invoice_lines l join ap_invoices i on i.id = l.invoice_id where i.org_id = $1 and i.status in ('posted','paid') and not i.opening and i.invoice_date > $2 and i.invoice_date <= $3 and l.tax_code = 'V') + (select coalesce(sum(e.net),0) from vat_entries e join journals j on j.id = e.journal_id where e.org_id = $1 and e.tax_code = 'V' and j.date > $2 and j.date <= $3)";
  const [{ t }] = await ctx.db.q<{ t: number }>(`select ${ctx.org.sector === 'business' ? `(select coalesce(-sum(amount),0) from ledger_totals where org_id = $1 and fs_line = 'turnover' and date > $2 and date <= $3) - ${invoiced("l.tax_code in ('E','F') and a.fs_line = 'turnover'")}` : invoiced("l.tax_code not in ('E','F')")} + ${bought} as t`, [ctx.org.id, addMonths(at, -12), at]);
  return t;
}
/** Part of the daily round. Someone who isn't registered is told when their sales pass the limit, because they have until 30 days after the end of that month. */
export async function watchTurnover(ctx: Ctx): Promise<void> {
  const t = ctx.org.vat_number ? 0 : await turnover(ctx, ctx.today);
  if (t <= VAT_LIMIT) {
    await finishTasks(ctx, 'register_vat', ctx.org.id);
    // Whatever was agreed was about those sales. Passing the limit again is a new question.
    if (ctx.org.settings.vatException) await ctx.db.q("update organisations set settings = settings - 'vatException' where id = $1", [ctx.org.id]);
    return;
  }
  if (ctx.org.settings.vatException || (await maybe(ctx, "select 1 from tasks where org_id = $1 and kind = 'register_vat' and status = 'open'", [ctx.org.id]))) return;
  await raiseTask(ctx, { kind: 'register_vat', title: 'Register for VAT', detail: `Sales in the 12 months to ${showDate(ctx.today)} come to ${money(t)}, leaving out exempt ones. Above ${money(VAT_LIMIT, { round: true })} you have to register within 30 days of the end of the month. Enter your VAT number in Settings when you have it.`, entity: 'organisation', entityId: ctx.org.id, role: 'finance_director', due: addDays(endOfMonth(ctx.today), 30), high: true });
}
export interface VatException { on: Day; by: string; why: string }
/** Sales are over the limit but nobody has to register, because HMRC has agreed an exception or because they are exempt. NewBooks stops asking. */
export async function noNeedToRegister(ctx: Ctx, why: string): Promise<void> {
  need(ctx, 'settings.manage');
  if (!why.trim()) throw new UserError('Say why you don\'t have to register, such as the date of HMRC\'s letter.');
  await inTx(ctx, async (c) => {
    if (c.org.vat_number) throw new UserError(`${c.org.name} is already registered.`);
    const x: VatException = { on: c.today, by: c.userName, why: why.trim().slice(0, 500) };
    await c.db.q("update organisations set settings = jsonb_set(settings, '{vatException}', $2::jsonb) where id = $1", [c.org.id, JSON.stringify(x)]);
    await finishTasks(c, 'register_vat', c.org.id, 'cancelled');
    await audit(c, 'organisation', c.org.id, 'vat_exception', `Recorded that ${c.org.name} doesn't have to register for VAT: ${x.why}`);
  });
}
/**
 * Someone who registers part-way through has had VAT in their costs. What they have been billed since the registration
 * began can be reclaimed after all, so it moves out of the cost and onto the next return.
 */
export async function reclaimSince(ctx: Ctx, from: Day): Promise<{ invoices: number; vat: number }> {
  const lines = await ctx.db.q("select l.id, l.invoice_id, l.account_id, l.department_id, l.fund_id, l.description, l.net, l.cost_vat, a.ct_treatment, p.item_id, p.po_id, i.kind, i.credits_invoice_id, i.supplier_id, i.supplier_ref, i.invoice_date, s.name as supplier from ap_invoice_lines l join ap_invoices i on i.id = l.invoice_id join accounts a on a.id = l.account_id join suppliers s on s.id = i.supplier_id left join po_lines p on p.id = l.po_line_id where l.org_id = $1 and i.status in ('posted','paid') and not i.opening and i.invoice_date >= $2 and l.cost_vat > 0 and not a.vat_blocked order by i.invoice_date, i.number, l.line_no", [ctx.org.id, from]);
  const ids = [...new Set(lines.map((l) => l.invoice_id as string))], vatIn = await control(ctx, 'vat_in');
  for (const id of ids) {
    const ls = lines.filter((l) => l.invoice_id === id), i = ls[0], credit = i.kind === 'credit_note', total = sum(ls, (l) => l.cost_vat), date = await postingDate(ctx, i.invoice_date), why = `the VAT on ${i.supplier_ref} can be reclaimed`;
    const j = await post(ctx, { date, description: `${i.supplier} ${i.supplier_ref}, VAT reclaimed after registering`, source: credit ? 'ap_credit' : 'ap_invoice', sourceId: id, lines: [
      { accountId: vatIn.id, supplierId: i.supplier_id, description: `VAT on ${i.supplier_ref}`, ...(credit ? { credit: total } : { debit: total }) },
      ...ls.map((l) => ({ accountId: l.account_id, departmentId: l.department_id, fundId: l.fund_id, supplierId: l.supplier_id, description: `${VAT_BACK}: ${l.description}`, ...(credit ? { debit: l.cost_vat } : { credit: l.cost_vat }) }))] });
    await ctx.db.q('update ap_invoice_lines set cost_vat = 0 where org_id = $1 and id = any($2::uuid[])', [ctx.org.id, ls.map((l) => l.id)]);
    for (const l of ls) {
      await costChanged(ctx, l.id, l.net + l.cost_vat, l.net);
      // Stock and equipment are listed at what they cost, so the lists follow the ledger.
      if (l.item_id) await repriced(ctx, { itemId: l.item_id, value: credit ? l.cost_vat : -l.cost_vat, date, sourceId: id, journalId: j.id, note: `VAT reclaimed on ${i.supplier_ref} for ${l.description}`, held: await heldOf(ctx, l.item_id, l.po_id) });
      else if (l.ct_treatment === 'capital') await costLess(ctx, { invoiceId: credit ? i.credits_invoice_id : id, accountId: l.account_id, amount: credit ? -l.cost_vat : l.cost_vat, date, why });
    }
    if (await maybe(ctx, "select 1 from tasks where org_id = $1 and kind = 'register_asset' and entity_id = $2 and status = 'open'", [ctx.org.id, id])) await askFor(ctx, id);
    await audit(ctx, 'ap_invoice', id, 'vat_reclaimed', `${money(total)} of VAT moved out of the cost, because the organisation is registered from ${showDate(from)}`);
  }
  // Services bought from abroad since then have VAT to account for here, which nobody charged. It is owed and reclaimed on the same return.
  const away = await ctx.db.q("select l.id, l.invoice_id, l.account_id, l.department_id, l.fund_id, l.description, l.net, l.tax_code, a.vat_blocked, i.kind, i.supplier_id, i.supplier_ref, i.invoice_date, s.name as supplier from ap_invoice_lines l join ap_invoices i on i.id = l.invoice_id join accounts a on a.id = l.account_id join suppliers s on s.id = i.supplier_id where l.org_id = $1 and i.status in ('posted','paid') and not i.opening and i.invoice_date >= $2 and l.tax_code = 'V' and l.reverse_vat = 0 order by i.invoice_date, i.number, l.line_no", [ctx.org.id, from]);
  for (const id of new Set(away.map((l) => l.invoice_id as string))) {
    const ls = away.filter((l) => l.invoice_id === id).map((l) => ({ ...l, mine: reverseVat(ctx.org, l.invoice_date, l.net, l.tax_code) })).filter((l) => l.mine), i = ls[0], sign = i?.kind === 'credit_note' ? -1 : 1;
    if (!i) continue;
    const side = (accountId: string, n: number, more: object) => (n * sign > 0 ? { accountId, debit: Math.abs(n), supplierId: i.supplier_id, ...more } : { accountId, credit: Math.abs(n), supplierId: i.supplier_id, ...more }), due = sum(ls, (l) => l.mine), stays = ls.filter((l) => l.vat_blocked);
    await post(ctx, { date: await postingDate(ctx, i.invoice_date), description: `${i.supplier} ${i.supplier_ref}, reverse charge after registering`, source: sign < 0 ? 'ap_credit' : 'ap_invoice', sourceId: id, lines: [
      side((await control(ctx, 'vat_out')).id, -due, { description: `Reverse charge owed on ${i.supplier_ref}` }), side(vatIn.id, due - sum(stays, (l) => l.mine), { description: `Reverse charge reclaimed on ${i.supplier_ref}` }),
      ...stays.map((l) => side(l.account_id, l.mine, { departmentId: l.department_id, fundId: l.fund_id, description: `${VAT_KEPT}: ${l.description}` }))] });
    for (const l of ls) { await ctx.db.q('update ap_invoice_lines set reverse_vat = $2, reverse_kept = $3 where id = $1', [l.id, l.mine, l.vat_blocked ? l.mine : 0]); if (l.vat_blocked) await costChanged(ctx, l.id, l.net, l.net + l.mine); }
    await audit(ctx, 'ap_invoice', id, 'vat_reclaimed', `${money(due)} of VAT accounted for on services from abroad, because the organisation is registered from ${showDate(from)}`);
  }
  // Requests, and orders with nothing delivered, stop counting VAT against the budget. An order that has been part delivered keeps it until its invoice clears the accrual.
  if (from <= ctx.today) {
    await ctx.db.q("update requisition_lines l set cost_vat_rate = 0 from requisitions r, accounts a where r.id = l.requisition_id and a.id = l.account_id and l.org_id = $1 and r.status = 'submitted' and not a.vat_blocked", [ctx.org.id]);
    await ctx.db.q("update po_lines l set cost_vat_rate = 0 from purchase_orders o, accounts a where o.id = l.po_id and a.id = l.account_id and l.org_id = $1 and o.status = 'open' and not a.vat_blocked and not exists (select 1 from grn_lines g where g.po_line_id = l.id)", [ctx.org.id]);
  }
  return { invoices: ids.length, vat: sum(lines, (l) => (l.kind === 'credit_note' ? -l.cost_vat : l.cost_vat)) };
}

/** What HMRC's monthly statement of postponed import VAT says for one month. It is owed and reclaimed on the same return, and neither is on a supplier's bill. */
export async function enterImportVat(ctx: Ctx, m: { month: Day; vat: number }): Promise<string> {
  need(ctx, 'tax.edit');
  if (!isDay(m.month) || startOfMonth(m.month) > ctx.today) throw new UserError('Choose a month that has begun.');
  if (!(m.vat > 0)) throw new UserError('Enter the import VAT on the statement.');
  return inTx(ctx, async (c) => {
    const end = endOfMonth(m.month), date = end > c.today ? c.today : end, name = showMonth(m.month);
    if (!registered(c.org, end)) throw new UserError(`${c.org.name} isn't registered for VAT, so it can't put import VAT off.`);
    const had = await maybe<{ number: string }>(c, "select number from journals where org_id = $1 and source = 'import_vat' and status = 'posted' and reversed_by is null and date between $2 and $3", [c.org.id, startOfMonth(m.month), end]);
    if (had) throw new UserError(`Import VAT for ${name} is already in ${had.number}. Reverse that entry first if it was wrong.`);
    const on = await maybe<{ end_date: Day }>(c, 'select end_date from vat_returns where org_id = $1 and end_date >= $2 order by end_date limit 1', [c.org.id, end]);
    if (on) throw new UserError(`The return to ${showDate(on.end_date)} has already been finalised, so this would be late. Ask your accountant how to put it right.`);
    const vo = await control(c, 'vat_out'), vi = await control(c, 'vat_in'), description = `Import VAT put off, from HMRC's statement for ${name}`;
    const j = await post(c, { date: await postingDate(c, date), description, source: 'import_vat', lines: [{ accountId: vi.id, debit: m.vat }, { accountId: vo.id, credit: m.vat }] });
    await audit(c, 'journal', j.id, 'import_vat', `${money(m.vat)} of import VAT for ${name} entered from HMRC's statement`);
    return j.number;
  });
}

export interface PastReturn { id: string; start_date: Day; end_date: Day; boxes: Omit<VatReturn, 'docs'> & { claim?: boolean }; journal_id: string | null; journal: string | null; finalised_at: string; by: string | null }
export const pastReturns = (ctx: Ctx): Promise<PastReturn[]> => { need(ctx, 'tax.view'); return ctx.db.q<PastReturn>('select r.*, u.name as by, j.number as journal from vat_returns r left join users u on u.id = r.finalised_by left join journals j on j.id = r.journal_id where r.org_id = $1 order by r.end_date desc', [ctx.org.id]); };
/** What was on a return that has been finalised. */
export async function declared(ctx: Ctx, r: PastReturn): Promise<VatDoc[]> { need(ctx, 'tax.view'); const d = await vatDocs(ctx, r.start_date, r.end_date, r.id); return [...d.sales, ...d.buys, ...d.other]; }

/** Freezes the figures, marks every document as declared, and moves the balance to the HMRC account. Sending it is a separate step, in vat-filing.ts. */
export async function finaliseVat(ctx: Ctx, start: Day, end: Day): Promise<string> {
  need(ctx, 'tax.edit');
  const claim = byClaim(ctx.org, end), what = claim ? 'claim' : 'return';
  if (end >= ctx.today) throw new UserError(`A ${what} can be finalised once its period has ended.`);
  if (claim && (end !== endOfMonth(end) || start > startOfMonth(end))) throw new UserError('A claim has to cover at least one whole month, and end on the last day of a month.');
  return inTx(ctx, async (c) => {
    const last = await maybe<{ end_date: Day }>(c, 'select end_date from vat_returns where org_id = $1 order by end_date desc limit 1', [c.org.id]);
    if (last && last.end_date >= end) throw new UserError(`A ${what} for this period or a later one has already been finalised.`);
    if (last && last.end_date >= start) throw new UserError(`The last one ended on ${showDate(last.end_date)}, so this ${what} starts on ${showDate(addDays(last.end_date, 1))} or later.`);
    const v = await vatReturn(c, start, end), moved = await movedDuring(c, start, end), brought = await openingVat(c), old = v.before?.boxes;
    if (moved && !moved.has) throw new UserError(`${showDate(start)} to ${showDate(moved.end)} is in ${moved.from}. Enter what it shows for those dates first, or noughts if there was no VAT.`);
    if (claim && v.box5 >= 0) throw new UserError('There is no VAT to claim in these dates.');
    if (v.difference !== 0) throw new UserError(`The ${what} and the VAT accounts differ by ${money(Math.abs(v.difference))}. Find the difference before finalising.`);
    const vo = await control(c, 'vat_out'), vi = await control(c, 'vat_in'), hm = await control(c, 'vat_hmrc');
    const dc = (accountId: string, amount: number) => (amount >= 0 ? { accountId, debit: amount } : { accountId, credit: -amount });
    const name = `VAT ${what}`;
    // What came in with the opening balances moves too, so the two VAT accounts are empty after every return.
    const out = v.box1 - (old?.box1 ?? 0) - brought.out, into = v.box4 - (old?.box4 ?? 0) + brought.in;
    const j = out || into ? await post(c, { date: await postingDate(c, end), description: `${name} ${showDate(start)} to ${showDate(end)}`, source: 'vat_return', lines: [dc(vo.id, out), dc(vi.id, -into), dc(hm.id, into - out)] }) : null;
    const { docs, before, ...rest } = v, boxes = { ...rest, ...(before ? { before } : {}), ...(brought.out || brought.in ? { opening: brought.out + brought.in } : {}) };
    const [r] = await c.db.q('insert into vat_returns (org_id, start_date, end_date, boxes, journal_id, finalised_by) values ($1,$2,$3,$4,$5,$6) returning id', [c.org.id, start, end, JSON.stringify({ ...boxes, ...(claim ? { claim } : {}) }), j?.id ?? null, c.userId]);
    const ids = (t: string) => docs.filter((d) => d.type === t && !d.direct && !d.reverse).map((d) => d.id);
    await c.db.q('update ar_invoices set vat_return_id = $2 where org_id = $1 and id = any($3::uuid[])', [c.org.id, r.id, ids('sale')]);
    await c.db.q('update ap_invoices set vat_return_id = $2 where org_id = $1 and id = any($3::uuid[])', [c.org.id, r.id, ids('purchase')]);
    await c.db.q('update vat_entries set vat_return_id = $2 where org_id = $1 and journal_id = any($3::uuid[])', [c.org.id, r.id, docs.filter((d) => d.direct && !d.reverse).map((d) => d.id)]);
    for (const id of ids('entry')) await c.db.q('insert into vat_return_lines (journal_line_id, org_id, vat_return_id) values ($1,$2,$3)', [id, c.org.id, r.id]);
    await audit(c, 'vat_return', r.id, 'finalised', `${name} to ${showDate(end)} finalised: ${money(Math.abs(v.box5))} ${v.box5 >= 0 ? 'to pay' : 'to reclaim'}. Not sent to HMRC yet.`);
    if (!claim) await remindVat(c, null);
    return r.id as string;
  });
}

// Corporation tax --------------------------------------------------------------------------------

export interface CtInputs { associated: number; losses: number; pool: number; adjustments: { label: string; amount: number }[] }
export interface CtStep { label: string; amount: number; note?: string; href?: string; total?: boolean; items?: { text: string; amount: number; href?: string }[] }
export interface CtResult { fy: number; start: Day; end: Day; complete: boolean; toDate: number; projected: number; steps: CtStep[]; taxable: number; tax: number; relief: number; effective: number | null; alreadyProvided: number; payBy: Day; /** HMRC normally wants the tax in instalments, so `payBy` is not the day it is due. */ instalments: boolean; fileBy: Day; assumptions: string[]; inputs: CtInputs }

/** Tax at one set of rates, on `part` of a `whole` year. Between the limits it is the main rate, less 3/200 of the distance to the upper limit. */
export function ctOn(profit: number, associated = 0, part = 12, whole = 12, r: CtRates = CT_RATES[CT_RATES.length - 1]): { tax: number; relief: number; how: string } {
  if (profit <= 0) return { tax: 0, relief: 0, how: 'No taxable profit' };
  const lower = mulDiv(r.lower, part, whole * (associated + 1)), upper = mulDiv(r.upper, part, whole * (associated + 1));
  if (profit <= lower) return { tax: mulDiv(profit, r.small, 10000), relief: 0, how: `Small profits rate, ${r.small / 100}%` };
  const full = mulDiv(profit, r.main, 10000);
  if (profit > upper) return { tax: full, relief: 0, how: `Main rate, ${r.main / 100}%` };
  const relief = mulDiv(upper - profit, r.fraction[0], r.fraction[1]);
  return { tax: full - relief, relief, how: relief ? `${r.main / 100}% of ${money(profit)} is ${money(full)}, less ${money(relief)} marginal relief` : `Main rate, ${r.main / 100}%` };
}
/** Tax for a year, at the rates in force on its dates. If they change part-way through, the profit and the limits are shared out by days, as HMRC does. */
export function ctFor(profit: number, associated: number, start: Day, end: Day, rates: CtRates[] = CT_RATES): { tax: number; relief: number; how: string } {
  const days = (a: Day, b: Day) => daysBetween(a, b) + 1, whole = days(start, end);
  const parts = rates.map((r, i) => {
    const next = rates[i + 1]?.from, from = i && r.from > start ? r.from : start, to = next && next <= end ? addDays(next, -1) : end;
    return { r, from, to, n: from > to ? 0 : days(from, to) };
  }).filter((p) => p.n > 0);
  if (parts.length === 1 || profit <= 0) return ctOn(profit, associated, 1, 1, parts[0].r);
  let left = profit;
  const each = parts.map((p, i) => { const share = i === parts.length - 1 ? left : mulDiv(profit, p.n, whole); left -= share; return { ...p, ...ctOn(share, associated, p.n, whole, p.r), share }; });
  return { tax: sum(each, (e) => e.tax), relief: sum(each, (e) => e.relief), how: each.map((e) => `${money(e.share)} from ${showDate(e.from)} to ${showDate(e.to)}: ${e.how}`).join('. ') };
}

/** Actual results for finished months plus the budget for the rest of the year. */
export async function projectYear(ctx: Ctx, fy: number): Promise<{ actual: Map<string, number>; projected: Map<string, number>; through: Day | null }> {
  const start = fyStart(fy, ctx.org.year_start_month), end = addDays(addMonths(start, 12), -1);
  // A month counts as finished when it is closed, or when it has ended and has been open to posting since.
  const done = await maybe<{ end_date: Day; number: number }>(ctx, 'select end_date, number from periods where org_id = $1 and fy = $2 and end_date < $3 order by number desc limit 1', [ctx.org.id, fy, ctx.today]);
  const acts = done ? await activity(ctx, start, done.end_date) : [];
  const actual = new Map(acts.map((a) => [a.id, a.amount]));
  const rest = await ctx.db.q<{ account_id: string; amount: number }>('select account_id, sum(amount) as amount from budgets where org_id = $1 and fy = $2 and period_no > $3 group by account_id', [ctx.org.id, fy, done?.number ?? 0]);
  const projected = new Map(actual);
  for (const r of rest) projected.set(r.account_id, (projected.get(r.account_id) ?? 0) + r.amount);
  return { actual, projected, through: done ? (done.end_date < end ? done.end_date : end) : null };
}

export async function ctEstimate(ctx: Ctx, fy: number): Promise<CtResult> {
  const start = fyStart(fy, ctx.org.year_start_month), end = addDays(addMonths(start, 12), -1);
  const saved = ctx.org.settings?.ct?.[fy] ?? {};
  const inputs: CtInputs = { associated: saved.associated ?? 0, losses: saved.losses ?? 0, pool: saved.pool ?? 0, adjustments: saved.adjustments ?? [] };
  const accs = await activity(ctx, start, end);
  const { actual, projected, through } = await projectYear(ctx, fy);
  const profit = (m: Map<string, number>) => profitAndLoss(accs.map((a) => ({ ...a, amount: m.get(a.id) ?? 0 }))).beforeTax;
  const before = profit(projected), complete = end < ctx.today;
  const steps: CtStep[] = [{ label: 'Profit before tax', amount: before, note: complete ? 'From the ledger for the full year' : `Actual to ${through ? showDate(through) : 'date'} plus budget for the rest of the year`, href: '/reports/profit-and-loss' }];

  const back = async (treatment: string, label: string, note: string) => {
    const rows = accs.filter((a) => a.ct_treatment === treatment).map((a) => ({ a, amount: (a.type === 'income' ? -1 : 1) * (projected.get(a.id) ?? 0) })).filter((x) => x.amount !== 0);
    if (rows.length) steps.push({ label, amount: sum(rows, (r) => r.amount), note, items: rows.map((r) => ({ text: `${r.a.code} ${r.a.name}`, amount: r.amount, href: `/ledger/accounts/${r.a.id}` })) });
    return sum(rows, (r) => r.amount);
  };
  let taxable = before;
  taxable += await back('depreciation', 'Add back depreciation and disposals', 'Accounting depreciation is not deductible. Capital allowances replace it.');
  taxable += await back('disallowable', 'Add back costs that are not deductible', 'Client entertaining, including the VAT on it, and fines');

  const adds = await ctx.db.q<{ code: string; name: string; id: string; allowance: boolean; amount: number }>("select a.code, a.name, a.id, a.allowance, sum(l.amount) as amount from ledger_lines l join accounts a on a.id = l.account_id where l.org_id = $1 and a.ct_treatment = 'capital' and l.source not in ('opening','disposal') and l.date between $2 and $3 group by a.id having sum(l.amount) <> 0 order by a.code", [ctx.org.id, start, end]);
  const plant = adds.filter((a) => a.allowance), others = adds.filter((a) => !a.allowance);
  const aia = Math.min(Math.max(0, sum(plant, (a) => a.amount)), AIA_LIMIT);
  if (aia) { steps.push({ label: 'Annual investment allowance', amount: -aia, note: 'Full cost of equipment and furniture bought in the year, up to £1 million', items: plant.map((a) => ({ text: `${a.code} ${a.name}`, amount: -a.amount, href: `/ledger/accounts/${a.id}` })) }); taxable -= aia; }
  const [{ proceeds }] = await ctx.db.q<{ proceeds: number }>('select coalesce(sum(proceeds),0) as proceeds from assets where org_id = $1 and disposed_on between $2 and $3', [ctx.org.id, start, end]);
  const pool = inputs.pool - proceeds, rate = wdaRate(start, end), why = wdaWhy(start, end);
  if (pool > 0) { const w = mulDiv(pool, rate, 10000); steps.push({ label: 'Writing-down allowance', amount: -w, note: `${(rate / 100).toFixed(2)}% of a ${money(pool, { round: true })} main pool${why && `. ${why.slice(0, -1)}`}` }); taxable -= w; }
  if (pool < 0) { steps.push({ label: 'Balancing charge', amount: -pool, note: 'Sale proceeds were more than the main pool' }); taxable += -pool; }
  for (const a of inputs.adjustments) { steps.push({ label: a.label, amount: a.amount, note: 'Entered by your team' }); taxable += a.amount; }
  if (inputs.losses > 0 && taxable > 0) { const use = Math.min(inputs.losses, taxable); steps.push({ label: 'Losses brought forward', amount: -use }); taxable -= use; }
  steps.push({ label: 'Taxable profit', amount: taxable, total: true });
  const t = ctFor(taxable, inputs.associated, start, end), share = Math.floor(CT_INSTALMENTS / (inputs.associated + 1)), instalments = taxable > share && t.tax >= 1_000_000;
  steps.push({ label: 'Corporation tax', amount: t.tax, total: true, note: t.how });
  const [{ already }] = await ctx.db.q<{ already: number }>("select coalesce(sum(amount),0) as already from ledger_totals where org_id = $1 and control = 'ct_charge' and date between $2 and $3", [ctx.org.id, start, end]);
  // A year that has ended can still have months to close, and depreciation and accruals arrive with each one.
  const open = complete ? await ctx.db.q<{ start_date: Day; number: number }>("select start_date, number from periods where org_id = $1 and fy = $2 and status = 'open' order by number", [ctx.org.id, fy]) : [], last = open.at(-1);
  const assumptions = [
    'This is an estimate for planning. It is not a tax computation to file.',
    ...(last ? [`${open.length === 1 ? `${showMonth(last.start_date)} is` : last.number - open[0].number === open.length - 1 ? `${showMonth(open[0].start_date)} to ${showMonth(last.start_date)} are` : `${open.length} months of the year are`} still open, so the profit can change.`] : []),
    `Rates were checked on GOV.UK for periods up to ${showDate(CT_CHECKED_TO)}.${end > CT_CHECKED_TO ? ' This year runs past that date, so check whether the rates have changed.' : ''}`,
    ...(start < CT_RATES[0].from ? [`NewBooks has no rates for before ${showDate(CT_RATES[0].from)}, so it has used the ones from that day.`] : []),
    ...(instalments ? [`The profit is over ${money(share, { round: true })}${inputs.associated ? `, which is £1.5 million shared between ${inputs.associated + 1} companies` : ''}. HMRC normally wants the tax in instalments then, starting before the year ends. NewBooks doesn't work out their dates or amounts, and there are exceptions, such as the first year over the limit.`] : []),
    'There are no dividends received from other companies, which would affect marginal relief.',
    inputs.associated ? `${inputs.associated} associated compan${inputs.associated === 1 ? 'y' : 'ies'}, so the limits are divided by ${inputs.associated + 1}.` : 'There are no associated companies.',
    ...(others.length ? [`${money(sum(others, (p) => p.amount))} spent on ${others.map((p) => p.name.replace(/: cost$/, '').toLowerCase()).join(' and ')} is left out of capital allowances. Some of it may qualify, so ask your adviser.`] : []),
    ...(plant.length ? [`None of the equipment bought is a car, and all of it is owned by the company.${inputs.associated ? ' Companies controlled by the same person share one annual investment allowance, and this assumes the others haven\'t used it.' : ''}`] : []),
    ...(inputs.pool ? [] : ['No main pool has been entered, so there is no writing-down allowance.']),
  ];
  return { fy, start, end, complete, toDate: profit(actual), projected: before, steps, taxable, tax: t.tax, relief: t.relief, effective: taxable > 0 ? (t.tax / taxable) * 100 : null, alreadyProvided: already, payBy: addMonths(addDays(end, 1), 9), instalments, fileBy: endOfMonth(addMonths(end, 12)), assumptions, inputs };
}

export async function saveCtInputs(ctx: Ctx, fy: number, i: CtInputs): Promise<void> {
  need(ctx, 'tax.edit');
  if (!Number.isInteger(i.associated) || i.associated < 0 || i.associated > 999) throw new UserError('Enter the number of associated companies.');
  if (!(i.losses >= 0) || !(i.pool >= 0)) throw new UserError('Losses and the main pool must be zero or more.');
  await inTx(ctx, async (c) => {
    const o = await one(c, 'select settings from organisations where id = $1 for update', [c.org.id]);
    const settings = { ...o.settings, ct: { ...(o.settings.ct ?? {}), [fy]: i } };
    await c.db.q('update organisations set settings = $2 where id = $1', [c.org.id, JSON.stringify(settings)]);
    await audit(c, 'tax', null, 'ct_inputs', `Corporation tax inputs changed for the year ending ${fy}`, i);
  });
}
/** Posts the difference between the estimate and what is already in the ledger. */
export async function provideTax(ctx: Ctx, fy: number, date: Day): Promise<{ number: string; amount: number }> {
  need(ctx, 'journal.approve');
  return inTx(ctx, async (c) => {
    const r = await ctEstimate(c, fy);
    if (!r.complete) throw new UserError('The year has not finished. Post the charge once the final month is complete.');
    const diff = r.tax - r.alreadyProvided;
    if (!diff) throw new UserError('The ledger already holds this amount.');
    if (date < r.start || date > r.end) throw new UserError(`Use a date in the year, up to ${showDate(r.end)}.`);
    const ch = await control(c, 'ct_charge'), li = await control(c, 'ct_liability');
    const j = await post(c, { date, description: `Corporation tax estimate for the year to ${showDate(r.end)}`, source: 'manual', lines: diff > 0 ? [{ accountId: ch.id, debit: diff }, { accountId: li.id, credit: diff }] : [{ accountId: li.id, debit: -diff }, { accountId: ch.id, credit: -diff }] });
    await audit(c, 'tax', j.id, 'ct_provided', `Corporation tax of ${money(diff)} posted by ${j.number}`);
    return { number: j.number, amount: diff };
  });
}
