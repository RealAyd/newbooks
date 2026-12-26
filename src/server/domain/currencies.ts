import { type Ctx, UserError, asSystem, currenciesOf, inTx, need, usesCurrencies } from '../context';
import { audit, finishTasks, maybe, raiseTask } from '../core';
import { type Published, monthlyRates, publishedOn, readRates } from '../connect/hmrc-rates';
import { tryAgain } from './mail';
import { type Account, type Line, type Period, madeFor, periodFor, post, reverse } from './ledger';
import { HOME, cash, fromPounds, isCurrency, isRate, nameOf, rateText, shares, toPounds } from '@/lib/currency';
import { addDays, addMonths, type Day, endOfMonth, isDay, showDate, showMonth, startOfMonth } from '@/lib/dates';
import { money, sum } from '@/lib/money';
import { listed } from '@/lib/words';

/**
 * Other currencies. The books are kept in pounds. A document in dollars keeps its dollars beside the pounds they were worth on its own
 * day, and that is never worked out again. What the rate does afterwards is a gain or a loss, posted when the money moves, and at a
 * month end for whatever is still owed.
 */
type Kind = 'exchange' | 'ar_exchange' | 'ap_exchange';
const WANTED: Record<Kind, Parameters<typeof madeFor>[2]> = {
  exchange: [7520, 'Exchange gains and losses', 'expense', 'admin'], ar_exchange: [1101, 'Trade debtors: change in exchange rates', 'asset', 'debtors'], ap_exchange: [2101, 'Trade creditors: change in exchange rates', 'liability', 'creditors'],
};
export const exchangeAccount = (c: Ctx, k: Kind = 'exchange'): Promise<Account> => madeFor(c, k, WANTED[k], 'something was owed in another currency');
/** The line that makes an entry balance when the rate has moved: a loss is a cost, and a gain takes from it. */
export async function exchangeLine(c: Ctx, loss: number, description: string, who: Pick<Line, 'supplierId' | 'customerId'> = {}): Promise<Line[]> {
  return loss ? [{ accountId: (await exchangeAccount(c)).id, ...(loss > 0 ? { debit: loss } : { credit: -loss }), description, ...who }] : [];
}

// Which currencies ---------------------------------------------------------------------------------

/** What is still kept or owed in a currency, so that it can't be switched off underneath it. */
async function inUse(ctx: Ctx, currency: string): Promise<string | null> {
  const [r] = await ctx.db.q<{ what: string }>(
    `select 'a bank account' as what from bank_accounts b join accounts a on a.id = b.account_id where b.org_id = $1 and b.currency = $2 and a.active union all select 'bills to pay' from ap_invoices where org_id = $1 and currency = $2 and status not in ('paid','rejected') and paid < gross
     union all select 'invoices to collect' from ar_invoices where org_id = $1 and currency = $2 and status in ('draft','issued') and paid < gross union all select 'orders' from purchase_orders where org_id = $1 and currency = $2 and status in ('open','part_received')
     union all select 'requests' from requisitions where org_id = $1 and currency = $2 and status in ('submitted','approved') limit 1`, [ctx.org.id, currency]);
  return r?.what ?? null;
}
export async function saveCurrencies(ctx: Ctx, want: string[]): Promise<string[]> {
  need(ctx, 'settings.manage');
  const next = [...new Set(want)].filter((c) => c !== HOME).sort();
  if (next.some((c) => !isCurrency(c))) throw new UserError('Choose currencies from the list.');
  return inTx(ctx, async (c) => {
    const had = currenciesOf(c.org);
    for (const gone of had.filter((x) => !next.includes(x))) { const what = await inUse(c, gone); if (what) throw new UserError(`There are still ${what.replace(/^a /, '')}${what.startsWith('a ') ? 's' : ''} in ${nameOf(gone)}, so it has to stay on.`); }
    await c.db.q("update organisations set settings = jsonb_set(settings, '{currencies}', $2::jsonb) where id = $1", [c.org.id, JSON.stringify(next)]);
    c.org.settings.currencies = next;
    const on = next.filter((x) => !had.includes(x)), off = had.filter((x) => !next.includes(x));
    if (on.length || off.length) await audit(c, 'organisation', c.org.id, 'currencies', [on.length && `${listed(on.map(nameOf))} switched on`, off.length && `${listed(off.map(nameOf))} switched off`].filter(Boolean).join(', ').replace(/^./, (x) => x.toUpperCase()));
    await askRates(c);
    // A bill that came in one of these before it was on has been waiting for somebody.
    if (on.length) await tryAgain(c);
    return next;
  });
}
/** Switches on whatever arrives with records from another system. Whoever runs the move has already seen which they are. */
export async function switchOn(c: Ctx, more: string[]): Promise<void> {
  const had = currenciesOf(c.org), next = [...new Set([...had, ...more])].filter((x) => x !== HOME).sort();
  if (next.length === had.length) return;
  await c.db.q("update organisations set settings = jsonb_set(settings, '{currencies}', $2::jsonb) where id = $1", [c.org.id, JSON.stringify(next)]);
  await audit(asSystem(c), 'organisation', c.org.id, 'currencies', `${listed(next.filter((x) => !had.includes(x)).map(nameOf))} switched on`.replace(/^./, (x) => x.toUpperCase()));
  // A rehearsal is undone, so the organisation that was read in isn't changed.
  await askRates({ ...c, org: { ...c.org, settings: { ...c.org.settings, currencies: next } } });
}
/** Refuses a currency that hasn't been switched on, because it would have no rate and nobody would be watching what it is worth. */
export function mayUse(ctx: Pick<Ctx, 'org'>, currency: string): void {
  if (currency === HOME || currenciesOf(ctx.org).includes(currency)) return;
  throw new UserError(isCurrency(currency) ? `${ctx.org.name} doesn't use ${nameOf(currency)} yet. Switch them on under Exchange rates in Settings first.` : `NewBooks can't keep amounts in ${currency}.`);
}

// Rates --------------------------------------------------------------------------------------------

export interface Rate { id: string; currency: string; kind: 'use' | 'close'; from_day: Day; to_day: Day; rate: number; source: 'hmrc' | 'typed'; by_name?: string | null; set_at: string }
/** The rate for a day: the newest one that covers it. */
export const rateFor = (ctx: Ctx, currency: string, day: Day): Promise<Rate | null> => maybe<Rate>(ctx, "select * from exchange_rates where org_id = $1 and currency = $2 and kind = 'use' and from_day <= $3 and to_day >= $3 order by from_day desc limit 1", [ctx.org.id, currency, day]);
export const ratesFrom = (ctx: Ctx, from: Day): Promise<Rate[]> => ctx.db.q<Rate>("select r.*, u.name as by_name from exchange_rates r left join users u on u.id = r.set_by where r.org_id = $1 and r.to_day >= $2 and r.currency = any($3::text[]) order by r.from_day desc, r.kind desc, r.currency", [ctx.org.id, from, currenciesOf(ctx.org)]);
/** Far enough from the known rate that it is more likely a slip, such as pounds for a dollar where dollars for a pound were wanted. */
const FAR = 0.25;
async function sane(ctx: Ctx, currency: string, day: Day, rate: number): Promise<void> {
  if (!isRate(rate)) throw new UserError(`Enter how many ${nameOf(currency)} £1 buys.`);
  const near = await maybe<{ rate: number }>(ctx, "select rate from exchange_rates where org_id = $1 and currency = $2 and kind = 'use' order by abs(from_day - $3::date), from_day desc limit 1", [ctx.org.id, currency, day]);
  if (near && Math.abs(rate / near.rate - 1) > FAR) throw new UserError(`${rateText(rate)} is a long way from ${rateText(near.rate)}, the nearest rate for ${nameOf(currency)}. Enter how many of them £1 buys.`);
}
/** The rate a document is turned into pounds at: the one given with it, or the one for its day. */
export async function rateOn(ctx: Ctx, currency: string, day: Day, given?: number | null): Promise<number | null> {
  if (currency === HOME) return null;
  mayUse(ctx, currency);
  if (given != null) { await sane(ctx, currency, day, given); return given; }
  const r = await rateFor(ctx, currency, day);
  if (!r) throw new UserError(`There is no exchange rate for ${nameOf(currency)} in ${showMonth(day)} yet. Add it under Exchange rates, or enter one here.`);
  return r.rate;
}
/** Somebody's own rate. It counts from its day to the end of that month, or until another is entered. Gives how many bills were waiting for it. */
export async function saveRate(ctx: Ctx, r: { currency: string; day: Day; rate: number; close?: boolean }): Promise<number> {
  need(ctx, 'journal.draft');
  mayUse(ctx, r.currency);
  if (r.currency === HOME) throw new UserError('Choose another currency.');
  if (!isDay(r.day) || r.day > addDays(ctx.today, 45)) throw new UserError('Enter the day the rate is for.');
  return inTx(ctx, async (c) => {
    await sane(c, r.currency, r.day, r.rate);
    const p = await periodFor(c, r.day);
    if (p.status === 'closed') throw new UserError(`${p.name} is closed, so its rates can't change.`);
    const kind = r.close ? 'close' : 'use', was = await maybe<{ rate: number }>(c, 'select rate from exchange_rates where org_id = $1 and currency = $2 and kind = $3 and from_day = $4', [c.org.id, r.currency, kind, r.day]);
    await c.db.q(`insert into exchange_rates (org_id, currency, kind, from_day, to_day, rate, source, set_by) values ($1,$2,$3,$4,$5,$6,'typed',$7)
      on conflict (org_id, currency, kind, from_day) do update set rate = excluded.rate, to_day = excluded.to_day, source = 'typed', set_by = excluded.set_by, set_at = nb_now()`, [c.org.id, r.currency, kind, r.day, r.close ? r.day : endOfMonth(r.day), r.rate, c.userId]);
    await audit(c, 'organisation', c.org.id, 'rate', `£1 = ${rateText(r.rate)} ${r.currency} ${r.close ? 'at the end of' : 'from'} ${showDate(r.day)}${was && was.rate !== r.rate ? `, in place of ${rateText(was.rate)}` : ''}`);
    await askRates(c);
    return tryAgain(c);
  });
}
/** Keeps what HMRC published. A rate that somebody typed for the same day stays, because documents may already rest on it. */
async function keepRates(c: Ctx, got: Published[]): Promise<number> {
  let n = 0;
  for (const r of got) n += (await c.db.q("insert into exchange_rates (org_id, currency, kind, from_day, to_day, rate, source, set_by) values ($1,$2,'use',$3,$4,$5,'hmrc',$6) on conflict (org_id, currency, kind, from_day) do nothing returning 1", [c.org.id, r.currency, r.from, r.to, r.rate, c.system ? null : c.userId])).length;
  return n;
}
/** Takes the rates from HMRC's own file, for a server that can't reach its page. */
export async function readRatesFile(ctx: Ctx, text: string): Promise<{ months: string[]; added: number; entered: number }> {
  need(ctx, 'journal.draft');
  const got = readRates(text), months = [...new Set(got.map((r) => startOfMonth(r.from)))].sort().map(showMonth);
  return inTx(ctx, async (c) => {
    const added = await keepRates(c, got);
    if (added) await audit(c, 'organisation', c.org.id, 'rates', `HMRC's exchange rates for ${listed(months)} added from a file`);
    await askRates(c);
    return { months, added, entered: await tryAgain(c) };
  });
}
/** Asks HMRC for one month. Null when it hasn't published it. */
export async function fetchRates(ctx: Ctx, month: Day): Promise<{ added: number; entered: number } | null> {
  need(ctx, 'journal.draft');
  const got = await monthlyRates(ctx, month);
  if (!got) return null;
  return inTx(ctx, async (c) => {
    const n = await keepRates(c, got);
    if (n) await audit(c, 'organisation', c.org.id, 'rates', `HMRC's exchange rates for ${showMonth(month)} read`);
    await askRates(c);
    return { added: n, entered: await tryAgain(c) };
  });
}
const lacking = async (ctx: Ctx, month: Day): Promise<string[]> => {
  const has = new Set((await ctx.db.q<{ currency: string }>("select distinct currency from exchange_rates where org_id = $1 and kind = 'use' and from_day <= $2 and to_day >= $3", [ctx.org.id, endOfMonth(month), startOfMonth(month)])).map((r) => r.currency));
  return currenciesOf(ctx.org).filter((c) => !has.has(c));
};
/** The months that should have a rate by now: this one, the two before it, and the next as soon as it is published. */
export const monthsWanted = (today: Day): Day[] => { const m = startOfMonth(today), next = addMonths(m, 1); return [m, addMonths(m, -1), addMonths(m, -2), ...(publishedOn(next) <= today ? [next] : [])]; };
/** The part of the daily round that asks HMRC. When it can't be reached, somebody is asked for the rates of the month that has none. */
export async function tendRates(ctx: Ctx): Promise<void> {
  if (!usesCurrencies(ctx.org)) return;
  try { for (const m of monthsWanted(ctx.today)) if ((await lacking(ctx, m)).length) await fetchRates(ctx, m); } catch (e) { if (!(e instanceof UserError)) throw e; }
  await inTx(asSystem(ctx), askRates);
}
/** A document can't be turned into pounds without a rate, so somebody is asked as soon as this month has none. */
async function askRates(c: Ctx): Promise<void> {
  const none = await lacking(c, c.today);
  if (!none.length) { await finishTasks(asSystem(c), 'need_rates', c.org.id); return; }
  await raiseTask(asSystem(c), { kind: 'need_rates', title: `Add ${showMonth(c.today)}'s exchange rate${none.length > 1 ? 's' : ''} for ${listed(none.map(nameOf))}`, detail: 'NewBooks reads these from HMRC every month, and hasn\'t been able to. Choose HMRC\'s file or type the rate. Until then nothing new in this currency can be entered.', entity: 'organisation', entityId: c.org.id, role: 'finance_assistant', due: c.today });
}

// Documents ----------------------------------------------------------------------------------------

export interface Amounts { net: number; vat: number }
/**
 * What each line of a document is worth in pounds. The whole is turned into pounds once and shared out, so that the lines add up to
 * what the document is worth. When the invoice says what its VAT is in pounds, that is the VAT, because it is what the supplier told HMRC.
 */
export function linesInPounds(lines: Amounts[], rate: number, vatInPounds?: number | null): Amounts[] {
  const net = shares(lines.map((l) => l.net), toPounds(sum(lines, (l) => l.net), rate)), whole = sum(lines, (l) => l.vat), vat = shares(lines.map((l) => l.vat), whole ? vatInPounds ?? toPounds(whole, rate) : 0);
  return lines.map((_, i) => ({ net: net[i], vat: vat[i] }));
}

// Month end ----------------------------------------------------------------------------------------

export interface Close { rate: number; /** Where it came from: somebody entered it for the day, it is HMRC's for the next month, or it is the month's own. */ how: 'day' | 'next' | 'month'; from: Day }
/** The rate at the end of a day. HMRC's rate for the next month is set about a week before this one ends, so it is the nearest that is published. */
export async function closingRate(ctx: Ctx, currency: string, day: Day): Promise<Close | null> {
  const own = await maybe<Rate>(ctx, "select * from exchange_rates where org_id = $1 and currency = $2 and kind = 'close' and from_day = $3", [ctx.org.id, currency, day]);
  if (own) return { rate: own.rate, how: 'day', from: day };
  const next = await maybe<Rate>(ctx, "select * from exchange_rates where org_id = $1 and currency = $2 and kind = 'use' and from_day = $3", [ctx.org.id, currency, addDays(day, 1)]);
  if (next) return { rate: next.rate, how: 'next', from: next.from_day };
  const r = await rateFor(ctx, currency, day);
  return r && { rate: r.rate, how: 'month', from: r.from_day };
}
/** Something kept in another currency on a day: what is owed to suppliers or by customers, or what a bank account holds. Money coming to the organisation is above nothing. */
export interface Held { side: 'owed' | 'due' | 'bank'; currency: string; accountId?: string; name: string; /** How many documents it is made of. */ n: number; amount: number; /** What it is in the books at. */ pounds: number; close: Close | null; /** What it is worth at the closing rate. */ worth: number | null; /** What it has gained since it was entered, or lost below nothing. */ change: number }
export async function heldAbroad(ctx: Ctx, day: Day): Promise<Held[]> {
  const { openPurchases, openSales } = await import('./receivables'), out: Omit<Held, 'close' | 'worth' | 'change'>[] = [];
  for (const [side, items, sign] of [['due', await openSales(ctx, day), 1], ['owed', await openPurchases(ctx, day), -1]] as const)
    for (const cur of [...new Set(items.filter((i) => i.currency !== HOME).map((i) => i.currency))].sort()) {
      const its = items.filter((i) => i.currency === cur);
      out.push({ side, currency: cur, name: side === 'due' ? 'Owed by customers' : 'Owed to suppliers', n: its.length, amount: sign * sum(its, (i) => i.left), pounds: sign * sum(its, (i) => i.outstanding) });
    }
  for (const b of await ctx.db.q(`select b.*, coalesce((select sum(l.fx_amount) from journal_lines l join journals j on j.id = l.journal_id where l.org_id = b.org_id and l.account_id = b.account_id and j.status = 'posted' and j.date <= $2),0) as moved,
      coalesce((select sum(l.debit - l.credit) from journal_lines l join journals j on j.id = l.journal_id where l.org_id = b.org_id and l.account_id = b.account_id and j.status = 'posted' and j.date <= $2),0) as pounds from bank_accounts b where b.org_id = $1 and b.currency <> 'GBP' order by b.name, b.id`, [ctx.org.id, day]))
    out.push({ side: 'bank', currency: b.currency, accountId: b.account_id, name: b.name, n: 1, amount: b.moved, pounds: b.pounds });
  const got: Held[] = [];
  for (const h of out.filter((x) => x.amount || x.pounds)) {
    const close = await closingRate(ctx, h.currency, day), worth = close && toPounds(h.amount, close.rate);
    got.push({ ...h, close, worth, change: worth === null ? 0 : worth - h.pounds });
  }
  return got;
}
export interface Revaluation { held: Held[]; /** What has still to be posted for each account. */ due: { accountId: string | null; kind: 'ar_exchange' | 'ap_exchange' | 'bank'; name: string; amount: number }[]; missing: string[] }
/** What the change in rates comes to at a month end, against what has been posted for it already. */
export async function revaluationDue(ctx: Ctx, day: Day): Promise<Revaluation> {
  const held = await heldAbroad(ctx, day), missing = [...new Set(held.filter((h) => !h.close).map((h) => h.currency))], due: Revaluation['due'] = [];
  for (const [kind, side, name] of [['ar_exchange', 'due', 'what customers owe'], ['ap_exchange', 'owed', 'what suppliers are owed']] as const) {
    const a = await maybe<Account>(ctx, 'select * from accounts where org_id = $1 and control = $2', [ctx.org.id, kind]), want = sum(held.filter((h) => h.side === side), (h) => h.change);
    const [{ has }] = a ? await ctx.db.q<{ has: number }>("select coalesce(sum(l.debit - l.credit),0) as has from journal_lines l join journals j on j.id = l.journal_id where l.org_id = $1 and l.account_id = $2 and j.status = 'posted' and j.date <= $3", [ctx.org.id, a.id, day]) : [{ has: 0 }];
    if (want !== has) due.push({ accountId: a?.id ?? null, kind, name, amount: want - has });
  }
  for (const h of held) if (h.side === 'bank' && h.change) due.push({ accountId: h.accountId!, kind: 'bank', name: h.name, amount: h.change });
  return { held, due, missing };
}
/**
 * Brings what is owed or held in other currencies to what it is worth at the end of the month. For bills and invoices it comes out
 * again the next day, because the gain or loss is worked out afresh when they are paid. A bank account is simply worth that much now.
 */
export async function revalue(ctx: Ctx, periodId: string): Promise<{ numbers: string[]; change: number }> {
  need(ctx, 'journal.draft');
  return inTx(ctx, async (c) => {
    const p = await maybe<Period>(c, 'select * from periods where org_id = $1 and id = $2', [c.org.id, periodId]);
    if (!p) throw new UserError('That month was not found.');
    if (p.status !== 'open') throw new UserError(`${p.name} is closed.`);
    const { due, missing, held } = await revaluationDue(c, p.end_date), numbers: string[] = [];
    if (missing.length) throw new UserError(`There is no exchange rate for ${listed(missing.map(nameOf))} at the end of ${p.name}. Add it under Exchange rates first.`);
    if (!due.length) throw new UserError('Everything in other currencies is already in the books at what it is worth.');
    const at = [...new Set(held.map((h) => `£1 = ${rateText(h.close!.rate)} ${h.currency}`))].join(', ');
    for (const d of due) {
      const acc = d.kind === 'bank' ? d.accountId! : (await exchangeAccount(c, d.kind)).id, amount = Math.abs(d.amount), description = `Change in exchange rates on ${d.name} at ${showDate(p.end_date)}`;
      const j = await post(c, { date: p.end_date, description, source: 'revaluation', sourceId: p.id, lines: [{ accountId: acc, ...(d.amount > 0 ? { debit: amount } : { credit: amount }), description: `${description} (${at})` }, ...(await exchangeLine(c, -d.amount, description))] });
      if (d.kind !== 'bank') await reverse(asSystem(c), j.id, (await periodFor(c, addDays(p.end_date, 1))).start_date, 'it is worked out again when they are paid');
      numbers.push(j.number);
    }
    const change = sum(due, (d) => d.amount);
    await audit(c, 'period', p.id, 'revalued', `What is owed or held in other currencies brought to ${showDate(p.end_date)}'s rates: ${change === 0 ? 'no change overall' : `a ${change > 0 ? 'gain' : 'loss'} of ${money(Math.abs(change))}`}. ${at}.`);
    return { numbers, change };
  });
}
/** What an amount in pounds is in another currency today, for showing beside it. */
export const roughly = async (ctx: Ctx, pence: number, currency: string): Promise<string | null> => { const r = await rateFor(ctx, currency, ctx.today); return r && cash(fromPounds(pence, r.rate), currency, { round: true }); };

