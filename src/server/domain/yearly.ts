import { type Ctx, UserError, asSystem, inTx, need, usesCurrencies } from '../context';
import { audit, automated, finishTasks, maybe, one, raiseTask } from '../core';
import { type Check, closeChecks } from './close';
import { company, type Details, inOffice, missing, named, type OfficerRow, officers } from './company';
import { remind as remindHouse } from './accounts-filing';
import { type ForAccounts, forAccounts, startReturn } from './ct-return';
import { type Account, control, isDirectors, type Period, post } from './ledger';
import { type AccountsIn, accountsPage, type Officer, type Small, type Told } from '../filing/accounts';
import { payBy, taxPeriods } from '../filing/computation';
import { type Amounts, ASKED, counts, type Figures, firstEnd, type Framework, type Size, sizeOf, spanOf, totals, whole, yearOf } from '../filing/figures';
import { type Heading, headingOf, type Held, type Leaf, place } from '../filing/headings';
import { forCompaniesHouse } from '../filing/ixbrl';
import { addDays, addMonths, type Day, endOfMonth, fyOf, fyStart, isDay, monthsBetween, showDate, startOfMonth } from '@/lib/dates';
import { money, sum } from '@/lib/money';
import { few, listed } from '@/lib/words';
import { keepsStock } from './stock';

// A company's yearly accounts: made from the ledger, finished by what the directors say, and kept as they were signed. The pages themselves
// are in ../filing/accounts.ts, and the tax that goes into them is in ct-return.ts.

// The years --------------------------------------------------------------------------------------

/** The same day some months later. A month end stays a month end, as company law counts it. */
const later = (d: Day, months: number): Day => (d === endOfMonth(d) ? endOfMonth(addMonths(startOfMonth(d), months)) : addMonths(d, months));
/**
 * When Companies House needs the accounts: nine months after the period ends. First accounts for more than a year are due nine months after
 * the company's first birthday, or three months after they end if that is later.
 */
export const accountsDue = (from: Day, to: Day, formed: Day | null): Day => {
  if (from !== formed || to < later(from, 12)) return later(to, 9);
  const birthday = later(later(from, 12), 9), end = later(to, 3);
  return birthday > end ? birthday : end;
};
export interface Due { accounts: Day; /** The tax itself, for each return. */ tax: Day[]; returns: Day }
export const dueFor = (from: Day, to: Day, formed: Day | null): Due => ({ accounts: accountsDue(from, to, formed), tax: taxPeriods(from, to).map((p) => payBy(p.to)), returns: later(to, 12) });

export interface Span { from: Day; to: Day }
/** Every period the company has to make accounts for, from the first one that is in the books here. */
export async function spans(ctx: Ctx, formed: Day | null): Promise<(Span & { /** NewBooks only has what was left at the end of it. */ elsewhere: boolean })[]> {
  const o = ctx.org.id, rows = await ctx.db.q<Span & { used: boolean }>(`select min(p.start_date) as "from", max(p.end_date) as "to",
      exists (select 1 from ledger_lines l where l.org_id = $1 and l.date between min(p.start_date) and max(p.end_date) and (l.source not in ('opening','opening_item') or l.account_type in ('income','expense'))) as used
    from periods p where p.org_id = $1 group by p.fy order by 1`, [o]);
  const [{ first }] = await ctx.db.q<{ first: Day | null }>("select min(date) as first from journals where org_id = $1 and status = 'posted'", [o]), m = ctx.org.year_start_month;
  const end = formed && firstEnd(formed, addDays(addMonths(fyStart(fyOf(formed, m), m), 12), -1));
  return rows.filter((r) => r.from <= ctx.today && (!first || r.to >= first) && !(end && r.to < end)).map((r) => ({ from: end === r.to ? formed! : r.from, to: r.to, elsewhere: !r.used && !!first && first >= r.from && first <= r.to }));
}

export interface ReturnRef { id: string; from: Day; to: Day; status: 'draft' | 'final' }
export interface Year extends Span { elsewhere: boolean; over: boolean; due: Due; accounts: Pick<Row, 'id' | 'framework' | 'status' | 'approved_on'> | null; returns: ReturnRef[] }
export async function years(ctx: Ctx): Promise<Year[]> {
  const c = await company(ctx), all = await spans(ctx, c.formed_on);
  const rows = await ctx.db.q<Pick<Row, 'id' | 'framework' | 'status' | 'approved_on' | 'starts_on' | 'ends_on'>>('select id, framework, status, approved_on, starts_on, ends_on from yearly_accounts where org_id = $1', [ctx.org.id]), returns = await returnsOf(ctx);
  return all.map((s) => {
    const accounts = rows.find((r) => r.ends_on === s.to) ?? null, from = accounts?.starts_on ?? s.from;
    return { ...s, from, over: s.to < ctx.today, due: dueFor(from, s.to, c.formed_on), accounts, returns: returns.filter((r) => r.accounts_id === accounts?.id) };
  }).reverse();
}
const returnsOf = (ctx: Ctx, id?: string) => ctx.db.q<ReturnRef & { accounts_id: string }>('select id, accounts_id, starts_on as "from", ends_on as "to", status from tax_returns where org_id = $1 and ($2::uuid is null or accounts_id = $2) order by ends_on', [ctx.org.id, id ?? null]);

// What the directors say -------------------------------------------------------------------------

/** Last year's figures, copied in from accounts that were made somewhere else. Whole pounds. */
export interface Before { amounts: Amounts; dividends: number; people: number | null; /** Somebody compared them with the signed accounts. */ checked: boolean }
/** What each kind of equipment had cost and lost when the period began, and what was sold before the books moved here. Whole pounds, by account code. */
export type Start = Record<string, { cost: number; used: number; sold_cost: number; sold_used: number }>;
export interface Answers {
  /** Somebody has been through the questions for this period. */
  done: boolean;
  /** It isn't in a group, a charity, or in banking, insurance or investment, which all need other accounts. */
  ordinary: boolean;
  /** Leases that belong in the balance sheet: there are none, they are in it, or they still have to be put there. */
  leases: 'none' | 'in' | 'out';
  /** The part of the long-term loans that is due within a year. */
  soon: number;
  /** Changes to the tax of earlier years that are in this year's charge. */
  tax_earlier: number;
  told: Omit<Told, 'small'>; small: Omit<Small, 'tax' | 'tax_before'>;
  before: Before | null; start: Start | null;
}
export const POLICIES: Small['policies'] = {
  turnover: 'Turnover is what the company has earned from its customers in the period, excluding VAT', assets: 'Fixed assets are shown at cost less depreciation, which is charged in equal amounts over the time they are expected to last',
  stock: 'Stocks are valued at cost, or at what they could be sold for less the cost of selling them if that is lower', leases: 'Rent under leases of a year or less, and leases of things of low value, is charged evenly over the lease',
  pensions: 'The company pays into its employees\' own pension pots, and what it pays is a cost of the period the work was done in', tax: 'The tax charge is the corporation tax on the period\'s profit, together with any change in deferred tax. Deferred tax is the tax on income and costs that are taxed in a different period from the one they are in here',
};
/**
 * From periods that begin in 2026 a small company puts most of its leases in its balance sheet. Before that, and always for a micro-entity,
 * only an agreement that in effect buys the thing goes there.
 */
export const allLeases = (row: Pick<Row, 'framework' | 'starts_on'>): boolean => row.framework === 'small' && row.starts_on >= LEASES_FROM;
const LEASES_FROM = '2026-01-01', OLD_LEASES = 'Rent under leases that leave the risks and rewards of owning the thing with its owner is charged evenly over the lease';
/** The usual words about leases for a period, unless the company has written its own. */
const leasePolicy = (from: Day, was: string): string => (from >= LEASES_FROM ? (was === OLD_LEASES ? POLICIES.leases : was) : was === POLICIES.leases ? OLD_LEASES : was);
/** How NewBooks treats other currencies. It goes in the accounts of a company that uses any. */
export const CURRENCY = 'What is bought, sold and paid in another currency is recorded in pounds at the rate for its day, or a rate for its month that is close to it. What is owed and held in another currency at the end of the period is shown at the rate on the last day. The differences are part of the profit or loss';
/** The accounts have to say how what stock cost was worked out. Where NewBooks keeps the stock, it knows. */
const AVERAGE = `${POLICIES.stock}. What each item cost is the average of what was paid for it`;
const stockPolicy = (kept: boolean, was: string): string => (kept && was === POLICIES.stock ? AVERAGE : !kept && was === AVERAGE ? POLICIES.stock : was);
export const blank = (): Answers => ({
  done: false, ordinary: false, leases: 'none', soon: 0, tax_earlier: 0,
  told: { people: 0, people_before: null, dormant: false, trading: 'yes', winding_up: false, length: '', loans: [], guarantees: [], commitments: [], security: '', elsewhere: '', show_profit: false },
  small: { doubts: '', policies: POLICIES, lives: {}, secured: 0, secured_on: '', five_years: 0, late_debtors: 0, short_leases: { cost: 0, within: 0, between: 0, after: 0 }, related: [], events: '', exceptional: '', shares: [], donations: [], parent: '' },
  before: null, start: null,
});

/** What was signed, and what it was made from. */
export interface Kept { now: Figures; before: Figures | null; told: Told; leaves: Leaf[] }
export interface Row {
  id: string; starts_on: Day; ends_on: Day; framework: Framework; answers: Answers; status: 'draft' | 'approved'; kept: Kept | null;
  approved_on: Day | null; signed_by: string | null; signer: string | null; approved_by: string | null; approver: string | null; approved_at: string | null;
}
const ROW = `select y.id, y.starts_on, y.ends_on, y.framework, y.answers, y.status, y.figures as kept, y.approved_on, y.signed_by, o.name as signer, y.approved_by, u.name as approver, y.approved_at
  from yearly_accounts y left join officers o on o.id = y.signed_by left join users u on u.id = y.approved_by where y.org_id = $1`;
export const rowOf = (ctx: Ctx, id: string): Promise<Row> => one<Row>(ctx, `${ROW} and y.id = $2`, [ctx.org.id, id], 'Those accounts aren\'t here any more.');
export const rowEnding = (ctx: Ctx, to: Day): Promise<Row | null> => maybe<Row>(ctx, `${ROW} and y.ends_on = $2`, [ctx.org.id, to]);

// From the ledger --------------------------------------------------------------------------------

/** Every account with what it held on the last day. Income, costs and dividends are only for the period, and earlier ones are in the profit and loss account. */
export async function heldFor(ctx: Ctx, from: Day, to: Day): Promise<Held[]> {
  const rows = await ctx.db.q<Held & { during: number; earlier: number }>(`select a.id, a.code, a.name, a.type, a.fs_line, a.control, a.ct_treatment, a.heading,
      coalesce(sum(d.debit - d.credit) filter (where d.date >= $2), 0) as during, coalesce(sum(d.debit - d.credit) filter (where d.date < $2), 0) as earlier
    from accounts a left join ledger_days d on d.org_id = a.org_id and d.account_id = a.id and d.date <= $3 where a.org_id = $1 group by a.id order by a.code`, [ctx.org.id, from, to]);
  const passing = (a: Held) => ['income', 'expense'].includes(a.type) || headingOf(a) === 'dividends', gone = sum(rows.filter(passing), (r) => r.earlier);
  return rows.map(({ during, earlier, ...a }) => ({ ...a, amount: passing(a as Held) ? during : during + earlier + (a.control === 'retained' ? gone : 0) }));
}
/** What sales and scrapping took off each equipment account, in pence. */
const soldFrom = async (ctx: Ctx, from: Day, to: Day): Promise<Record<string, number>> => Object.fromEntries((await ctx.db.q<{ id: string; n: number }>(`select a.id, sum(case when a.ct_treatment = 'capital' then -l.amount else l.amount end) as n
  from ledger_lines l join accounts a on a.id = l.account_id where l.org_id = $1 and l.source = 'disposal' and a.fs_line = 'fixed_assets' and l.date between $2 and $3 group by a.id`, [ctx.org.id, from, to])).map((r) => [r.id, r.n]));
const hasBooks = async (ctx: Ctx, by: Day): Promise<boolean> => !!(await maybe(ctx, 'select 1 from ledger_days where org_id = $1 and date <= $2 limit 1', [ctx.org.id, by]));

/**
 * Whether anything happened that company law counts. A company stays dormant when all it did was issue the shares it was formed with
 * (Companies Act 2006, section 1169). Fees to Companies House don't count either, but the ledger can't tell those from other costs.
 * Balances brought in from other software count when there are sales or costs among them, because then something did happen.
 */
async function busy(ctx: Ctx, from: Day, to: Day): Promise<boolean> {
  const shares = (await ctx.db.q<Account>('select * from accounts where org_id = $1', [ctx.org.id])).filter((a) => ['share_capital', 'capital_unpaid'].includes(headingOf(a))).map((a) => a.id);
  return !!(await maybe(ctx, `select 1 from ledger_lines l where l.org_id = $1 and l.date between $2 and $3 and case when l.source in ('opening','opening_item') then l.account_type in ('income','expense')
    else not exists (select 1 from journal_lines s where s.journal_id = l.journal_id and s.account_id = any($4::uuid[])) end limit 1`, [ctx.org.id, from, to, shares]));
}
/** How many people the company employed on average: everybody who had a contract at some time in a month, averaged over the months. Null when payroll isn't run here. */
export async function peopleIn(ctx: Ctx, from: Day, to: Day): Promise<number | null> {
  const all = await ctx.db.q<{ started_on: Day; left_on: Day | null }>('select started_on, left_on from employees where org_id = $1', [ctx.org.id]);
  if (!all.length) return null;
  const months = Array.from({ length: monthsBetween(from, to) + 1 }, (_, i) => startOfMonth(addMonths(startOfMonth(from), i)));
  return Math.round(sum(months, (m) => all.filter((p) => p.started_on <= endOfMonth(m) && (!p.left_on || p.left_on >= m)).length) / months.length);
}

export interface Overdrawn { id: string; code: string; name: string; start: number; lent: number; repaid: number; end: number; /** The most that was owed at once. */ most: number }
/** What the directors' accounts say was lent to them, in pence. An account the company owes on counts as nothing lent. */
export async function overdrawn(ctx: Ctx, from: Day, to: Day): Promise<Overdrawn[]> {
  const mine = (await ctx.db.q<Account>('select * from accounts where org_id = $1 order by code', [ctx.org.id])).filter(isDirectors), out: Overdrawn[] = [];
  for (const a of mine) {
    const days = await ctx.db.q<{ date: Day; n: number }>('select date, sum(debit - credit) as n from ledger_days where org_id = $1 and account_id = $2 and date <= $3 group by date order by date', [ctx.org.id, a.id, to]), o: Overdrawn = { id: a.id, code: a.code, name: a.name, start: 0, lent: 0, repaid: 0, end: 0, most: 0 };
    let held = 0;
    for (const d of days) {
      const was = Math.max(0, held), now = Math.max(0, (held += d.n));
      if (d.date < from) { o.start = o.most = now; continue; }
      o.lent += Math.max(0, now - was); o.repaid += Math.max(0, was - now); o.most = Math.max(o.most, now);
    }
    o.end = Math.max(0, held);
    if (o.start || o.most) out.push(o);
  }
  return out;
}

// Making them ------------------------------------------------------------------------------------

/** Last year's lines as they were signed, from every heading in the ledger. */
export function fold(framework: Framework, a: Amounts): Amounts {
  const n = (...hs: Heading[]) => sum(hs, (h) => a[h] ?? 0), t = totals(a);
  const all: Amounts = framework === 'micro'
    ? { turnover: n('turnover'), other_income: n('other_income', 'interest_in'), materials: n('materials'), staff: n('staff', 'direct_staff'), depreciation: n('depreciation'), overheads: n('overheads', 'direct', 'distribution', 'interest_out'), tax: n('tax', 'tax_later'),
      capital_unpaid: n('capital_unpaid'), tangible: t.fixed, cash: t.current - n('prepayments'), prepayments: n('prepayments'), other_creditors: t.owedSoon, loans_later: t.owedLater, provisions: t.provisions, accruals: n('accruals'), retained: t.equity }
    : { ...a, materials: t.direct, direct_staff: 0, direct: 0, overheads: t.admin, staff: 0, depreciation: 0, tax: t.tax, tax_later: 0 };
  return Object.fromEntries(ASKED[framework].map(([h]) => [h, all[h] ?? 0]).filter(([, v]) => v));
}
/** The period before this one, for a company that has had one. */
export const spanBefore = (row: Pick<Row, 'starts_on'>, formed: Day | null): Span => { const to = addDays(row.starts_on, -1), from = addMonths(row.starts_on, -12); return { from: formed && formed > from ? formed : formed && formed > addMonths(row.starts_on, -18) ? formed : from, to }; };
/** What the ledger knows about the year before, to start somebody off. Null when it knows nothing. */
export async function guessBefore(ctx: Ctx, row: Row, formed: Day | null): Promise<Before | null> {
  const s = spanBefore(row, formed);
  if (!(await hasBooks(ctx, s.to))) return null;
  const { figures } = yearOf({ ...s, held: await heldFor(ctx, s.from, s.to), gone: {}, opening: null, classes: {} });
  return { amounts: fold(row.framework, figures.amounts), dividends: figures.dividends, people: await peopleIn(ctx, s.from, s.to), checked: false };
}
const typedFigures = (b: Before, s: Span): Figures => ({ ...s, amounts: b.amounts, opening: (b.amounts.retained ?? 0) - totals(b.amounts).profit + b.dividends, dividends: b.dividends, assets: [] });

export interface Made {
  row: Row; company: Details; officers: OfficerRow[]; figures: Figures; /** The accounts behind each figure. */ leaves: Leaf[];
  /** The company's first accounts. */ first: boolean; last: Row | null; before: Figures | null;
  /** What the ledger says the profit and loss account began with, and what last year's accounts say, when they are more than a rounding apart. */
  off: { ledger: number; signed: number } | null;
  /** What each kind of equipment began with is known, and agrees with last year's accounts. */
  assets: { known: boolean; off: number };
  told: Told; tax: ForAccounts; returns: ReturnRef[]; overdrawn: Overdrawn[]; people: number | null; /** Something happened that company law counts. */ busy: boolean;
  /** The last month, when it is closed and has to be opened for the tax, and the months closed since. */ opens: { month: string; later: string[] } | null;
}
/** Rounding, kept up for years, can take the ledger this many pounds away from the figures that were signed. */
const NEAR = 5;

async function startOf(ctx: Ctx, row: Row, first: boolean, before: Figures | null, held: Held[]) {
  const nothing = { classes: {} as Record<string, { cost: number; used: number }>, gone: {} as Record<string, number>, known: true, off: 0 };
  if (first) return nothing;
  if (before?.assets.length || (before && row.answers.before === null)) return { ...nothing, classes: Object.fromEntries(before.assets.map((a) => [a.code, { cost: a.cost.end, used: a.used.end }])) };
  const day = addDays(row.starts_on, -1);
  if (await hasBooks(ctx, day)) {
    const classes: typeof nothing.classes = {};
    for (const l of place(await heldFor(ctx, day, day))) if (l.asset) { const c = (classes[l.asset.code] ??= { cost: 0, used: 0 }); if (l.asset.part === 'cost') c.cost = Math.round(l.amount / 100); else c.used = Math.round(-l.amount / 100); }
    const total = sum(Object.values(classes), (c) => c.cost - c.used), signed = before && totals(before.amounts).fixed, off = signed === null ? 0 : signed - total, big = Object.values(classes).sort((a, b) => b.cost - a.cost)[0];
    if (off && Math.abs(off) <= NEAR && big) { big.cost += off; return { ...nothing, classes }; }
    return { ...nothing, classes, off };
  }
  const typed = row.answers.start;
  if (!typed) return { ...nothing, known: false };
  const idOf = (code: string) => held.find((h) => h.code === code)?.id ?? '', gone: Record<string, number> = {};
  for (const [code, s] of Object.entries(typed)) { gone[idOf(code)] = s.sold_cost * 100; gone[idOf(String(+code + 1).padStart(4, '0'))] = s.sold_used * 100; }
  const off = before ? totals(before.amounts).fixed - sum(Object.values(typed), (s) => s.cost - s.used) : 0;
  return { classes: Object.fromEntries(Object.entries(typed).map(([code, s]) => [code, { cost: s.cost, used: s.used }])), gone, known: true, off };
}

export async function made(ctx: Ctx, id: string): Promise<Made> {
  const row = await rowOf(ctx, id), c = await company(ctx), all = await officers(ctx), last = await rowEnding(ctx, addDays(row.starts_on, -1)), first = !last && c.formed_on === row.starts_on;
  const s = { from: row.starts_on, to: row.ends_on }, returns = await returnsOf(ctx, id), a = row.answers;
  const about = { row, company: c, officers: all, first, last, returns, overdrawn: await overdrawn(ctx, s.from, s.to), people: await peopleIn(ctx, s.from, s.to), busy: await busy(ctx, s.from, s.to), opens: await opensFor(ctx, s.to) };
  if (row.kept) return { ...about, figures: row.kept.now, leaves: row.kept.leaves, before: row.kept.before, told: row.kept.told, off: null, assets: { known: true, off: 0 }, tax: await forAccounts(ctx, row, row.kept.now, returns) };
  const before = last ? last.kept?.now ?? (await made(ctx, last.id)).figures : a.before ? typedFigures(a.before, spanBefore(row, c.formed_on)) : null;
  const held = await heldFor(ctx, s.from, s.to), start = await startOf(ctx, row, first, before, held), sold = await soldFrom(ctx, s.from, s.to);
  for (const [k, v] of Object.entries(start.gone)) sold[k] = (sold[k] ?? 0) + v;
  const base = { ...s, held, gone: sold, soon: a.soon * 100, classes: start.classes }, plain = yearOf({ ...base, opening: null });
  // A micro-entity's accounts only give the total of its capital and reserves, so the rest of them comes off.
  const signed = before && (before.amounts.retained ?? 0) - (last || row.framework === 'small' ? 0 : await otherEquity(ctx, s, held)), near = signed !== null && Math.abs(plain.figures.opening - signed) <= NEAR;
  const { figures, leaves } = near ? yearOf({ ...base, opening: signed }) : plain, tax = await forAccounts(ctx, row, figures, returns);
  const small = row.framework === 'small' && { small: { ...a.small, tax: tax.note, tax_before: last?.kept?.told.small?.tax ?? null } };
  return { ...about, figures, leaves, before, off: signed === null || near ? null : { ledger: plain.figures.opening, signed }, assets: { known: start.known, off: start.off }, told: { ...a.told, ...small }, tax };
}
async function opensFor(ctx: Ctx, day: Day): Promise<Made['opens']> {
  const [last, ...since] = await ctx.db.q<{ name: string; start_date: Day }>("select name, start_date from periods where org_id = $1 and status = 'closed' and end_date >= $2 order by start_date", [ctx.org.id, day]);
  return last && last.start_date <= day ? { month: last.name, later: since.map((p) => p.name) } : null;
}
/** What opening a closed month for the tax does to the months closed since. Nothing when it is the last one that is closed. */
export const alsoChanges = (o: Made['opens']): string => {
  const n = o?.later.length;
  return n ? ` What is owed at the end of ${n === 1 ? `${o.later[0]}, which is` : `${o.later[0]} to ${o.later[n - 1]}, which are`} closed as well, changes by the same amount.` : '';
};
async function otherEquity(ctx: Ctx, s: Span, held: Held[]): Promise<number> {
  const mine = held.filter((h) => h.type === 'equity' && !['retained', 'dividends'].includes(headingOf(h))), moved = await ctx.db.q<{ n: number }>("select coalesce(sum(amount), 0) as n from ledger_lines where org_id = $1 and account_id = any($2::uuid[]) and date between $3 and $4 and source <> 'opening'", [ctx.org.id, mine.map((m) => m.id), s.from, s.to]);
  return Math.round((moved[0].n - sum(mine, (m) => m.amount)) / 100);
}

/** Everything the page needs. `signed` is nothing until the directors have approved the accounts. */
export const accountsIn = (m: Made, signed: AccountsIn['signed'], today: Day): AccountsIn => ({
  framework: m.row.framework, company: m.company, officers: officersIn(m, signed?.on ?? today), now: m.figures, before: m.before, told: m.told, signed,
});
const officersIn = (m: Made, on: Day): Officer[] => named(m.officers, m.row.starts_on, m.row.ends_on, on);
/** The accounts as they stand: what the directors signed, or a draft of it. */
export async function document(ctx: Ctx, id: string, copy: 'members' | 'public'): Promise<{ row: Row; html: string }> {
  const kept = await one<{ html: string | null }>(ctx, `select ${copy === 'members' ? 'document' : 'public_document'} as html from yearly_accounts where org_id = $1 and id = $2`, [ctx.org.id, id]);
  if (kept.html) return { row: await rowOf(ctx, id), html: kept.html };
  const m = await made(ctx, id), page = accountsPage(accountsIn(m, null, ctx.today), copy);
  return { row: m.row, html: copy === 'public' ? forCompaniesHouse(page) : page };
}

// What has to be right before they are signed ----------------------------------------------------

const pounds = (n: number): string => money(n * 100, { round: true });
const sizesOf = (m: Made): { now: Size; then: Size | null; had: Framework | null } => ({ now: sizeOf(m.figures, m.told.people), then: m.before && m.told.people_before !== null ? sizeOf(m.before, m.told.people_before) : null, had: m.last?.framework ?? null });
const allows = (m: Made, f: Framework): boolean => { const s = sizesOf(m); return counts(f, s.now, s.then, s.had && (s.had === f || f === 'small')); };

export async function checks(ctx: Ctx, m: Made): Promise<Check[]> {
  const { row, told, figures, company: c } = m, a = row.answers, at = `/yearly/${row.id}`, span = spanOf(row.starts_on, row.ends_on), out: Check[] = [], lacks = missing(c), t = totals(figures.amounts);
  const add = (key: string, title: string, bad: string | false | null | undefined, good: string, more: Partial<Check> = {}) => out.push({ key, title, state: bad ? 'todo' : 'done', detail: bad || good, ...more });
  add('company', 'The company\'s details', lacks.length ? `Still to fill in: ${listed(lacks)}.` : '', `${c.name}, number ${c.number}.`, { href: '/yearly/company' });
  const directors = m.officers.filter((o) => o.role === 'director'), during = directors.filter((o) => o.starts_on <= row.ends_on && (!o.ends_on || o.ends_on >= row.starts_on));
  add('directors', 'Everybody who was a director', !during.length ? `Nobody is down as a director in this ${span}.` : !directors.some((o) => inOffice(o, ctx.today)) && 'Nobody is down as a director now, so nobody can sign.', `${few(during.map((o) => o.name), 4)}.`, { href: '/yearly/company' });
  // A month that nothing was ever entered in needs nobody's checks. Those are closed when the accounts are approved. Months before the
  // year count too, because whatever goes into one of them changes what this year began with.
  const open = await ctx.db.q<{ name: string; used: boolean }>(`select p.name, exists (select 1 from journals j where j.org_id = p.org_id and j.period_id = p.id and j.status <> 'rejected') as used
    from periods p where p.org_id = $1 and p.status = 'open' and p.start_date <= $2 order by p.start_date`, [ctx.org.id, row.ends_on]), busy = open.filter((p) => p.used);
  add('months', 'Every month closed', row.ends_on >= ctx.today ? `The ${span} ends on ${showDate(row.ends_on)}. These figures are only what has happened so far.` : busy.length > 0 && `${few(busy.map((p) => p.name), 3)} ${busy.length === 1 ? 'is' : 'are'} still open.`,
    open.length ? `Every month with something in it is closed. NewBooks closes the ${open.length === 1 ? 'one' : open.length} that nothing was posted to when the accounts are approved.` : `Nothing can change in the ${span} any more.`, { href: '/close' });
  const held = await heldFor(ctx, row.starts_on, row.ends_on), waiting = held.find((h) => h.control === 'suspense');
  add('suspense', 'Suspense cleared', !!waiting?.amount && `${money(Math.abs(waiting.amount))} is in suspense and needs its proper account.`, 'Nothing is in suspense.', { href: waiting && `/ledger/accounts/${waiting.id}` });
  if (!m.first) {
    add('before', `The figures for the ${m.before ? spanOf(m.before.from, m.before.to) : 'year'} before`, m.last ? m.last.status === 'draft' && `The accounts to ${showDate(m.last.ends_on)} haven't been approved, so their figures can still change.` : !a.before?.checked && 'Copy them in from last year\'s accounts, or check the ones NewBooks has filled in.', m.last ? 'They are the ones the directors approved.' : 'Checked against last year\'s accounts.', { href: m.last ? `/yearly/${m.last.id}` : `${at}/before` });
    if (m.before) add('opening', 'The ledger carries on from last year', m.off && `Last year's accounts left ${pounds(m.off.signed)} in the profit and loss account, and the ledger began with ${pounds(m.off.ledger)}. Something was posted to an earlier year since, or a figure is wrong.`, 'The profit and loss account began with what last year\'s accounts left in it.', { href: m.last ? '/ledger/journals' : `${at}/before` });
    if (row.framework === 'small' && (figures.assets.length || !m.assets.known)) add('assets', 'What the equipment began with', !m.assets.known ? 'The books moved here part-way through, so NewBooks needs to know what each kind of equipment had cost at the start.' : m.assets.off !== 0 && `Last year's accounts had ${pounds(Math.abs(m.assets.off))} ${m.assets.off > 0 ? 'more' : 'less'} in fixed assets than this.`, 'It agrees with last year\'s accounts.', { href: `${at}/before` });
  }
  add('questions', 'What the ledger can\'t know', !a.done ? 'Somebody has to answer some questions about the company.' : !a.ordinary && 'NewBooks can\'t make accounts for a company in a group, a charity, or a business in banking, insurance or investment. An accountant can.', 'Answered.', { href: `${at}/questions` });
  add('leases', 'Leases', a.leases === 'out' && `A ${allLeases(row) ? 'lease for more than a year' : 'finance lease or hire purchase agreement'} belongs in the balance sheet, and NewBooks doesn't work out how. Ask an accountant to post it.`, a.leases === 'in' ? 'They are in the balance sheet.' : 'There are none that belong in the balance sheet.', { href: `${at}/questions` });
  const micro = allows(m, 'micro'), small = allows(m, 'small');
  add('size', 'The right kind of accounts', !small ? 'The company is too big for small company accounts. It needs an audit, and accounts that NewBooks doesn\'t make.' : row.framework === 'micro' && !micro && 'The company is too big for the shorter accounts of a micro-entity. Change to small company accounts.', row.framework === 'micro' ? 'The company is small enough for the shorter accounts of a micro-entity.' : `It is a small company.${micro ? ' It could make shorter accounts, as a micro-entity.' : ''}`);
  // The law wants every loan to a director shown, even one that was paid back before the year ended.
  const lent = m.overdrawn, ends = Math.round(sum(lent, (o) => o.end) / 100), said = sum(told.loans, (l) => l.start + l.lent - l.repaid - l.dropped), most = Math.max(0, ...lent.map((o) => o.most));
  if (lent.length || told.loans.length) add('loans', 'Loans to directors', Math.abs(ends - said) > 1 ? `The ledger says directors owed the company ${pounds(ends)} on ${showDate(row.ends_on)}, and the answers say ${pounds(said)}.` : !told.loans.length && `Directors owed the company as much as ${money(most)} during the ${span}. It has to be shown, although it was paid back.`, 'They agree with the ledger.', { href: `${at}/questions` });
  if (row.framework === 'small') {
    const shares = figures.amounts.share_capital ?? 0, listedShares = sum(told.small!.shares, (s) => s.nominal);
    if (c.limited_by === 'shares') add('shares', 'Share capital', listedShares !== shares && `The ledger has ${pounds(shares)} of share capital, and the shares listed come to ${pounds(listedShares)}.`, `${pounds(shares)}, as in the ledger.`, { href: `${at}/questions` });
  }
  const { tax } = m, wrong = tax.owed + a.tax_earlier * 100 - tax.posted;
  add('tax', 'The tax in the accounts', !tax.ready ? 'Finish the tax return\'s figures first. The tax goes into the accounts.' : Math.abs(wrong) >= 100 && `The tax return comes to ${money(tax.owed)}${a.tax_earlier ? ` and earlier years change by ${pounds(a.tax_earlier)}` : ''}, and the accounts have ${money(tax.posted)}.`, `${money(tax.posted)}, as on the tax return.`, { href: m.returns[0] && `/yearly/tax/${m.returns[0].id}`, ...(tax.ready && Math.abs(wrong) >= 100 && row.ends_on < ctx.today && { go: 'Look at the return' }) });
  const later_ = figures.amounts.deferred_tax ?? 0;
  if (row.framework === 'micro') { if (later_) add('deferred', 'Deferred tax', `The ledger has ${pounds(later_)} of deferred tax, which a micro-entity can't have in its accounts.`, ''); }
  else if (tax.deferred !== null && Math.abs(tax.deferred - later_) > 1) out.push({ key: 'deferred', title: 'Deferred tax', state: 'note', detail: `The tax allowances on equipment have run ${tax.deferred >= 0 ? 'ahead of' : 'behind'} its depreciation. The tax on that is about ${pounds(Math.abs(tax.deferred))}, and the ledger has ${pounds(later_)}.` });
  if (told.dormant && m.busy) out.push({ key: 'dormant', title: 'A dormant company', state: figures.amounts.turnover ? 'todo' : 'note', href: `${at}/questions`,
    detail: figures.amounts.turnover ? `The answers say that nothing happened, and the books have ${pounds(figures.amounts.turnover)} of turnover.` : 'The answers say that nothing happened, and there are entries in the books. Only the shares the company was formed with, and a few fees and penalties paid to Companies House, can be left out of account.' });
  if (!whole(row.starts_on, row.ends_on) && !told.length) add('length', 'Why the period isn\'t a year', 'The accounts have to say why.', '', { href: `${at}/questions` });
  return out;
}

// Changing them ----------------------------------------------------------------------------------

/** Accounts that nobody has approved yet, held while they are changed. */
async function draftOf(c: Ctx, id: string): Promise<Row> {
  await one(c, 'select id from yearly_accounts where org_id = $1 and id = $2 for update', [c.org.id, id], 'Those accounts aren\'t here any more.');
  const row = await rowOf(c, id);
  if (row.status !== 'draft') throw new UserError('The directors have approved these accounts, so they can\'t be changed. Take the approval back first.');
  return row;
}
const nameOf = (r: Pick<Row, 'starts_on' | 'ends_on'>): string => `Accounts to ${showDate(r.ends_on)}`;

export async function beginAccounts(ctx: Ctx, to: Day): Promise<string> {
  need(ctx, 'tax.edit');
  return inTx(ctx, async (c) => {
    const co = await company(c), lacks = missing(co);
    if (c.org.sector !== 'business') throw new UserError('NewBooks makes yearly accounts for limited companies. Schools and charities have accounts of their own kind.');
    if (lacks.length) throw new UserError(`Fill in the company's details first. Still missing: ${listed(lacks)}.`);
    const span = (await spans(c, co.formed_on)).find((s) => s.to === to);
    if (!span) throw new UserError('The books here have no year that ends on that day.');
    if (await rowEnding(c, to)) throw new UserError('Those accounts have been started already.');
    const last = await rowEnding(c, addDays(span.from, -1)), first = !last && span.from === co.formed_on, was = last?.answers ?? blank();
    // Most answers are the same every year. Whatever was about last year alone is left out.
    const people = await peopleIn(c, span.from, to), used = await busy(c, span.from, to);
    const loans = (await overdrawn(c, span.from, to)), directors = (await officers(c)).filter((o) => o.role === 'director' && inOffice(o, to)), alone = directors.length === 1 ? directors[0].id : '';
    const answers: Answers = { ...was, done: false, tax_earlier: 0, before: null, start: null,
      told: { ...was.told, people: people ?? was.told.people, people_before: last ? was.told.people : null, dormant: !used, trading: !used ? 'never' : 'yes', length: '', winding_up: false, commitments: was.told.commitments.map((k) => ({ ...k, before: k.amount })),
        loans: loans.map((o) => ({ officer: alone, terms: '', start: Math.round(o.start / 100), lent: Math.round(o.lent / 100), repaid: Math.round(o.repaid / 100), dropped: 0 })) },
      small: { ...was.small, doubts: '', events: '', exceptional: '', donations: [], late_debtors: 0, lives: { ...was.small.lives, ...await livesOf(c, to) }, policies: { ...was.small.policies, leases: leasePolicy(span.from, was.small.policies.leases), stock: stockPolicy(await keepsStock(c), was.small.policies.stock), currency: usesCurrencies(c.org) ? was.small.policies.currency ?? CURRENCY : undefined } } };
    const [{ id }] = await c.db.q<{ id: string }>("insert into yearly_accounts (org_id, starts_on, ends_on, framework, answers) values ($1,$2,$3,'micro',$4) returning id", [c.org.id, span.from, to, JSON.stringify(answers)]);
    for (const p of taxPeriods(span.from, to)) await startReturn(c, id, p.from, p.to);
    if (!last && !first) await c.db.q('update yearly_accounts set answers = $2 where id = $1', [id, JSON.stringify({ ...answers, before: await guessBefore(c, await rowOf(c, id), co.formed_on) })]);
    if (!allows(await made(c, id), 'micro')) {
      await c.db.q("update yearly_accounts set framework = 'small' where id = $1", [id]);
      if (!last && !first) await c.db.q('update yearly_accounts set answers = $2 where id = $1', [id, JSON.stringify({ ...answers, before: await guessBefore(c, await rowOf(c, id), co.formed_on) })]);
    }
    await audit(c, 'yearly_accounts', id, 'started', `${nameOf({ starts_on: span.from, ends_on: to })} started`);
    await finishTasks(c, 'start_yearly', c.org.id);
    return id;
  });
}
/** How long each kind of equipment is expected to last, from the asset register. */
async function livesOf(ctx: Ctx, to: Day): Promise<Record<string, string>> {
  const rows = await ctx.db.q<{ code: string; least: number; most: number }>('select a.code, min(x.life_months)::int as least, max(x.life_months)::int as most from assets x join accounts a on a.id = x.cost_account_id where x.org_id = $1 and x.acquired <= $2 and (x.disposed_on is null or x.disposed_on > $2) group by a.code', [ctx.org.id, to]);
  const say = (months: number) => (months % 12 ? `${months} months` : `${months / 12} year${months === 12 ? '' : 's'}`);
  return Object.fromEntries(rows.map((r) => [r.code, r.least === r.most ? say(r.least) : r.least % 12 || r.most % 12 ? `${say(r.least)} to ${say(r.most)}` : `${r.least / 12} to ${say(r.most)}`]));
}
/** For accounts that were started by mistake. The tax return for them goes too. */
export async function dropAccounts(ctx: Ctx, id: string): Promise<void> {
  need(ctx, 'tax.edit');
  await inTx(ctx, async (c) => {
    const row = await draftOf(c, id);
    await c.db.q('delete from yearly_accounts where id = $1', [id]);
    await audit(c, 'yearly_accounts', id, 'removed', `${nameOf(row)} removed. Nobody had approved them.`);
  });
}
async function change(ctx: Ctx, id: string, what: string, to: (row: Row, c: Ctx) => Promise<Partial<Pick<Row, 'framework' | 'answers'>>> | Partial<Pick<Row, 'framework' | 'answers'>>): Promise<void> {
  need(ctx, 'tax.edit');
  await inTx(ctx, async (c) => {
    const row = await draftOf(c, id), next = { framework: row.framework, answers: row.answers, ...(await to(row, c)) };
    await c.db.q('update yearly_accounts set framework = $2, answers = $3 where id = $1', [id, next.framework, JSON.stringify(next.answers)]);
    await audit(c, 'yearly_accounts', id, 'changed', `${nameOf(row)}: ${what}`);
  });
}
export const saveKind = (ctx: Ctx, id: string, framework: Framework): Promise<void> => change(ctx, id, `changed to ${framework === 'micro' ? 'micro-entity' : 'small company'} accounts`, async (row, c) => {
  if (row.framework === framework) return {};
  // The two layouts have different lines, so last year's figures are asked for again.
  const next = { ...row, framework }, had = row.answers.before;
  return { framework, answers: { ...row.answers, before: had && ((await guessBefore(c, next, (await company(c)).formed_on)) ?? { amounts: {}, dividends: had.dividends, people: had.people, checked: false }) } };
});

const whether = (n: number, what: string): void => { if (!Number.isInteger(n) || n < 0) throw new UserError(`Enter ${what} as a whole number of pounds, or 0.`); };
export async function saveQuestions(ctx: Ctx, id: string, x: Pick<Answers, 'ordinary' | 'leases' | 'soon' | 'tax_earlier' | 'told' | 'small'>): Promise<void> {
  const { told, small } = x;
  if (!Number.isInteger(told.people) || told.people < 0 || (told.people_before !== null && (!Number.isInteger(told.people_before) || told.people_before < 0))) throw new UserError('Enter the number of people employed as a whole number.');
  whether(x.soon, 'the part of the loans due within a year');
  for (const l of told.loans) {
    for (const [n, what] of [[l.start, 'what was owed at the start'], [l.lent, 'what was lent'], [l.repaid, 'what was repaid'], [l.dropped, 'what was written off']] as const) whether(n, what);
    if (!l.officer) throw new UserError('Choose the director each loan was to.');
    if (!l.terms.trim()) throw new UserError('Say what the terms of each loan are, such as the rate of interest and when it has to be repaid.');
    if (l.start + l.lent < l.repaid + l.dropped) throw new UserError('More of a loan was paid back or written off than was ever lent.');
  }
  for (const g of told.guarantees) { whether(g.most, 'the most a guarantee could cost'); if (!g.officer || !g.terms.trim()) throw new UserError('Say who each guarantee is for, and what its terms are.'); }
  for (const k of told.commitments) { whether(k.amount, 'each commitment'); whether(k.before, 'each commitment a year earlier'); if (!k.what.trim()) throw new UserError('Say what each commitment is for.'); }
  for (const r of small.related) { whether(r.amount, 'what went between related parties'); whether(r.owed, 'what is still owed between related parties'); if (!r.who.trim() || !r.what.trim()) throw new UserError('Say who each related party is, and what went on with them.'); }
  for (const s of small.shares) { whether(s.nominal, 'the nominal value of the shares'); if (!s.kind.trim() || !Number.isInteger(s.number) || s.number <= 0) throw new UserError('Say what each kind of share is, and how many there are.'); }
  for (const d of small.donations) { whether(d.amount, 'each political donation'); if (!d.to.trim()) throw new UserError('Say who each political donation was to.'); }
  if (small.secured && !small.secured_on.trim()) throw new UserError('Say what the loans are secured on.');
  await change(ctx, id, 'questions answered', (row) => ({ answers: { ...row.answers, ...x, done: true } }));
}
export async function saveBefore(ctx: Ctx, id: string, b: Before, start: Start | null): Promise<void> {
  await change(ctx, id, 'last year\'s figures entered', async (row, c) => {
    if (await rowEnding(c, addDays(row.starts_on, -1))) throw new UserError('Last year\'s accounts were made here, so their figures are already in these.');
    const t = totals(b.amounts);
    if (t.net !== t.equity) throw new UserError(`Last year's balance sheet doesn't balance. What the company owned less what it owed comes to ${pounds(t.net)}, and its capital and reserves to ${pounds(t.equity)}.`);
    return { answers: { ...row.answers, before: b, start, told: { ...row.answers.told, people_before: b.people } } };
  });
}

/** Puts the tax return's figure into the accounts, on their last day. That month is opened for the one entry if it was closed. */
export async function postTax(ctx: Ctx, id: string): Promise<{ number: string; amount: number }> {
  need(ctx, 'journal.approve');
  return inTx(ctx, async (c) => {
    const row = await draftOf(c, id), m = await made(c, id), diff = m.tax.owed + row.answers.tax_earlier * 100 - m.tax.posted;
    if (row.ends_on >= c.today) throw new UserError(`The period doesn't end until ${showDate(row.ends_on)}.`);
    if (!m.tax.ready) throw new UserError('Finish the tax return\'s figures first.');
    if (!diff) throw new UserError('The accounts already have this amount.');
    const charge = await control(c, 'ct_charge'), owed = await control(c, 'ct_liability');
    const j = await yearEndEntry(c, row, { description: `Corporation tax for the ${spanOf(row.starts_on, row.ends_on)} to ${showDate(row.ends_on)}`, lines: diff > 0 ? [{ accountId: charge.id, debit: diff }, { accountId: owed.id, credit: diff }] : [{ accountId: owed.id, debit: -diff }, { accountId: charge.id, credit: -diff }] });
    await audit(c, 'yearly_accounts', id, 'tax', `Corporation tax of ${money(diff)} posted by ${j.number}`);
    return { number: j.number, amount: diff };
  });
}
/** The same for deferred tax, which only small companies have. */
export async function postDeferred(ctx: Ctx, id: string): Promise<{ number: string; amount: number }> {
  need(ctx, 'journal.approve');
  return inTx(ctx, async (c) => {
    const row = await draftOf(c, id), m = await made(c, id), had = m.figures.amounts.deferred_tax ?? 0;
    if (row.framework !== 'small' || m.tax.deferred === null) throw new UserError('These accounts have no deferred tax.');
    if (row.ends_on >= c.today) throw new UserError(`The period doesn't end until ${showDate(row.ends_on)}.`);
    const diff = (m.tax.deferred - had) * 100, find = (h: Heading, what: string) => one<Account>(c, 'select * from accounts where org_id = $1 and heading = $2 and active order by code limit 1', [c.org.id, h], `There is no account for ${what}. Add one in the chart of accounts.`);
    if (!diff) throw new UserError('The accounts already have this amount.');
    const charge = await find('tax_later', 'the deferred tax charge'), owed = await find('deferred_tax', 'deferred tax');
    const j = await yearEndEntry(c, row, { description: `Deferred tax at ${showDate(row.ends_on)}`, lines: diff > 0 ? [{ accountId: charge.id, debit: diff }, { accountId: owed.id, credit: diff }] : [{ accountId: owed.id, debit: -diff }, { accountId: charge.id, credit: -diff }] });
    await audit(c, 'yearly_accounts', id, 'tax', `Deferred tax of ${money(diff)} posted by ${j.number}`);
    return { number: j.number, amount: diff };
  });
}
/**
 * The one entry that goes into a month after it has been closed, because the tax is worked out from the figures for the year. The month
 * is checked before and after, as it is whenever it is closed, so the entry can't leave something wrong in it that wasn't there.
 */
async function yearEndEntry(c: Ctx, row: Row, j: { description: string; lines: { accountId: string; debit?: number; credit?: number }[] }): Promise<{ id: string; number: string }> {
  const p = await one<Period>(c, 'select * from periods where org_id = $1 and $2::date between start_date and end_date for update', [c.org.id, row.ends_on]);
  if (p.status === 'open') return post(c, { date: row.ends_on, source: 'manual', ...j });
  need(c, 'period.close');
  const wrong = async () => (await closeChecks(c, p)).filter((k) => k.state === 'todo'), before = new Set((await wrong()).map((k) => k.key)), more = alsoChanges(await opensFor(c, row.ends_on));
  await c.db.q("update periods set status = 'open' where id = $1", [p.id]);
  const done = await post(c, { date: row.ends_on, source: 'manual', ...j });
  await c.db.q("update periods set status = 'closed' where id = $1", [p.id]);
  const now = (await wrong()).filter((k) => !before.has(k.key));
  if (now.length) throw new UserError(`${p.name} couldn't be closed again with this entry in it. ${now.map((k) => `${k.title}: ${k.detail}`).join(' ')}`);
  await audit(c, 'period', p.id, 'reopened', `${p.name} was opened to post ${done.number}, ${j.description.charAt(0).toLowerCase()}${j.description.slice(1)}, and closed again${more && `.${more}`}`);
  return done;
}

// Signing them -----------------------------------------------------------------------------------

/** Records that the directors approved the accounts, and keeps both copies exactly as they were. */
export async function approveAccounts(ctx: Ctx, id: string, x: { on: Day; by: string }): Promise<void> {
  need(ctx, 'tax.file');
  await inTx(ctx, async (c) => {
    const row = await draftOf(c, id), m = await made(c, id), todo = (await checks(c, m)).filter((k) => k.state === 'todo'), who = m.officers.find((o) => o.id === x.by);
    if (todo.length) throw new UserError(`These accounts can't be approved until ${todo.length === 1 ? 'this is' : 'these are'} done: ${todo.map((t) => t.title.charAt(0).toLowerCase() + t.title.slice(1)).join('; ')}.`);
    if (!isDay(x.on) || x.on > c.today || x.on <= row.ends_on) throw new UserError(`Enter the day the directors approved the accounts, after ${showDate(row.ends_on)} and no later than today.`);
    if (!who || who.role !== 'director' || !inOffice(who, x.on)) throw new UserError(`Choose somebody who was a director on ${showDate(x.on)}.`);
    const all = accountsIn(m, x, c.today), kept: Kept = { now: m.figures, before: m.before, told: m.told, leaves: m.leaves };
    // Whatever is still open has nothing in it, or the checks would have said so. Closing it keeps anything from being posted into the year later.
    const shut = await c.db.q<{ name: string }>("update periods set status = 'closed', closed_at = nb_now(), closed_by = $3 where org_id = $1 and status = 'open' and start_date <= $2 returning name", [c.org.id, row.ends_on, c.userId]);
    if (shut.length) await audit(c, 'yearly_accounts', id, 'months closed', `${shut.length === 1 ? `${shut[0].name}, which had nothing in it, was` : `${shut.length} months with nothing in them were`} closed with the accounts to ${showDate(row.ends_on)}`);
    await c.db.q("update yearly_accounts set status = 'approved', figures = $2, document = $3, public_document = $4, approved_on = $5, signed_by = $6, approved_by = $7, approved_at = nb_now() where id = $1",
      [id, JSON.stringify(kept), accountsPage(all, 'members'), forCompaniesHouse(accountsPage(all, 'public')), x.on, x.by, c.userId]);
    await audit(c, 'yearly_accounts', id, 'approved', `${nameOf(row)} approved by the directors on ${showDate(x.on)} and signed by ${who.name}`);
    await automated(c, 'yearly_accounts', 'yearly_accounts', id);
    await finishTasks(c, 'finish_yearly', id);
    await remindHouse(c, id);
  });
}
/** Nothing that has been sent can be taken back. The database checks that as well. */
export async function undoApproval(ctx: Ctx, id: string, why: string): Promise<void> {
  need(ctx, 'tax.file');
  if (!why.trim()) throw new UserError('Say why the accounts have to change.');
  await inTx(ctx, async (c) => {
    const row = await rowOf(c, id);
    if (row.status !== 'approved') throw new UserError('These accounts haven\'t been approved.');
    await c.db.q("update yearly_accounts set status = 'draft', figures = null, document = null, public_document = null, approved_on = null, signed_by = null, approved_by = null, approved_at = null where org_id = $1 and id = $2", [c.org.id, id]);
    await audit(c, 'yearly_accounts', id, 'reopened', `${nameOf(row)} taken back to a draft: ${why.trim()}`);
    await remindHouse(c, id);
  });
}

/** Keeps a task open for a year that has ended, until its accounts are started and then until they are approved. */
export async function remindYearly(c: Ctx): Promise<void> {
  if (c.org.sector !== 'business' || !c.org.modules.includes('tax') || !c.org.company_number) return;
  const over = (await years(c)).filter((y) => y.over && !y.elsewhere).reverse(), next = over.find((y) => !y.accounts), sys = asSystem(c);
  if (next) await raiseTask(sys, { kind: 'start_yearly', title: `Start the yearly accounts to ${showDate(next.to)}`, detail: `Companies House needs them by ${showDate(next.due.accounts)}. The corporation tax is due by ${showDate(next.due.tax[0])}, and the tax return by ${showDate(next.due.returns)}.`, entity: 'company', entityId: c.org.id, role: 'management_accountant', due: addMonths(next.to, 3) });
  else await finishTasks(sys, 'start_yearly', c.org.id);
  for (const y of over) if (y.accounts?.status === 'draft') await raiseTask(sys, { kind: 'finish_yearly', title: `Finish the yearly accounts to ${showDate(y.to)}`, detail: `The directors have to approve them, and Companies House needs them by ${showDate(y.due.accounts)}.`, entity: 'yearly_accounts', entityId: y.accounts.id, role: 'finance_manager', due: y.due.accounts });
  // Once the accounts are approved they have to reach Companies House, and each return that goes with them has to reach HMRC.
  for (const y of over) if (y.accounts?.status === 'approved') await remindHouse(c, y.accounts.id);
  const gone = new Set((await c.db.q<{ id: string }>("select entity_id as id from filings where org_id = $1 and kind = 'ct' and status <> 'refused'", [c.org.id])).map((f) => f.id));
  for (const y of over) for (const r of y.accounts?.status === 'approved' ? y.returns : []) {
    if (gone.has(r.id)) await finishTasks(sys, 'send_return', r.id);
    else await raiseTask(sys, { kind: 'send_return', title: `Send the tax return to ${showDate(r.to)} to HMRC`, detail: `${r.status === 'final' ? 'It has been declared.' : 'Somebody at the company has to declare it first.'} HMRC needs it by ${showDate(y.due.returns)}.`, entity: 'tax_return', entityId: r.id, role: 'finance_manager', due: y.due.returns });
  }
}
