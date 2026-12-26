import { type Ctx, UserError, inTx, need } from '../context';
import { audit, maybe, one } from '../core';
import type { Check } from './close';
import { company, type Details } from './company';
import { type Made, made, type ReturnRef, type Row } from './yearly';
import type { TaxNote } from '../filing/accounts';
import { type Bought, compute, type Entry, type Extra, isKind, isPlant, type Kind, kindsFor, type Lent, type Losses, PLANT, type Plant, type Pools, rule, type Sold, type TaxIn, usual, type Worked } from '../filing/computation';
import { type Figures, totals } from '../filing/figures';
import { CT_INSTALMENTS } from '../filing/rates';
import { taxNote } from '../filing/tax-note';
import { addDays, type Day, isDay, showDate } from '@/lib/dates';
import { money, sum } from '@/lib/money';
import { few } from '@/lib/words';

// A company's tax return: its figures come from the yearly accounts, the asset register and the last return, and a person settles what
// those can't say. The calculation is in ../filing/computation.ts.

export interface TaxAnswers {
  /** Somebody has been through the questions for this return. */
  done: boolean;
  /** What an account is for tax, where somebody has said that it isn't what NewBooks took it for. */
  kinds: Record<string, { kind: Kind; why: string }>;
  extras: Extra[];
  /** What the return before this one carried forward, when it wasn't made here. */
  pools: Pools | null; losses: Losses | null;
  others: number; use_loss: boolean; associated: number; holding: boolean;
  /** Whether it should have paid in instalments as a large company. Nothing until somebody has said. */
  instalments: boolean | null;
  lent: Lent[]; owing: number; /** Pence. */ paid: number; note: string;
  /** The tax in pence, for a return that is made with other software. */
  outside: number | null;
}
export const blankTax = (): TaxAnswers => ({ done: false, kinds: {}, extras: [], pools: null, losses: null, others: 0, use_loss: true, associated: 0, holding: false, instalments: null, lent: [], owing: 0, paid: 0, note: '', outside: null });

export interface ReturnRow {
  id: string; accounts_id: string; starts_on: Day; ends_on: Day; answers: TaxAnswers; status: 'draft' | 'final'; kept: Worked | null;
  declared_by: string | null; declared_as: string | null; final_by: string | null; finisher: string | null; final_at: string | null;
}
const ROW = `select r.id, r.accounts_id, r.starts_on, r.ends_on, r.answers, r.status, r.figures as kept, r.declared_by, r.declared_as, r.final_by, u.name as finisher, r.final_at from tax_returns r left join users u on u.id = r.final_by where r.org_id = $1`;
const whole = (r: ReturnRow): ReturnRow => ({ ...r, answers: { ...blankTax(), ...r.answers } });
export const returnRow = async (ctx: Ctx, id: string): Promise<ReturnRow> => whole(await one<ReturnRow>(ctx, `${ROW} and r.id = $2`, [ctx.org.id, id], 'That tax return isn\'t here any more.'));
const returnEnding = async (ctx: Ctx, to: Day): Promise<ReturnRow | null> => { const r = await maybe<ReturnRow>(ctx, `${ROW} and r.ends_on = $2`, [ctx.org.id, to]); return r && whole(r); };

// Equipment --------------------------------------------------------------------------------------

/** Something from the asset register that a return has to deal with. `plant` is nothing when somebody has to say what it is. */
export interface Gear { id: string; number: string; name: string; kind: string; acquired: Day; cost: number; disposed_on: Day | null; proceeds: number; plant: Plant | null; /** Somebody has said, so it isn't a guess. */ said: boolean }
/** Cars have allowances of their own, and people put them in the register by their make. Makes that are also ordinary words need the model as well. */
const MAKES = /\b(audi|bmw|byd|citro[eë]n|cupra|dacia|fiat|ford|genesis|honda|hyundai|jaguar|jeep|kia|land ?rover|range ?rover|lexus|mazda|mercedes(-benz)?|mg ?\d|mg ?zs|mini (cooper|one|countryman|clubman|electric)|mitsubishi|nissan|peugeot|polestar|porsche|renault|seat (leon|ibiza|ateca|arona|tarraco)|skoda|škoda|subaru|suzuki|tesla|toyota|vauxhall|volkswagen|volvo|vw)\b/i;
/** What something is for capital allowances, when that is plain from its name and its account. */
export function likely(x: { name: string; kind: string; allowance: boolean }): Plant | null {
  if (/\b(vans?|lorr(y|ies)|trucks?|pick-?ups?|fork-?lifts?|trailers?|tractors?|motor-?(bikes?|cycles?)|bikes?|bicycles?)\b/i.test(x.name)) return 'main';
  if (/\b(cars?|motors?|vehicles?|saloon|hatchback|suv|estate|coupe|convertible|cabriolet)\b/i.test(`${x.name} ${x.kind}`) || MAKES.test(x.name)) return null;
  // Heating, wiring and the like go into a slower pool, and a desk lamp doesn't.
  if (/\b(heating|boilers?|radiators?|lighting|wiring|electrical|plumbing|air.?con\w*|ventilation|lifts?|insulation|solar)\b/i.test(x.name)) return null;
  return x.allowance ? 'main' : null;
}
async function gearFor(ctx: Ctx, from: Day, to: Day): Promise<Gear[]> {
  const rows = await ctx.db.q<{ id: string; number: string; name: string; class: string; allowance: boolean; acquired: Day; cost: number; disposed_on: Day | null; proceeds: number | null; tax_kind: Plant | null }>(
    `select x.id, x.number, x.name, a.name as class, a.allowance, x.acquired, x.cost, x.disposed_on, x.proceeds, x.tax_kind from assets x join accounts a on a.id = x.cost_account_id
     where x.org_id = $1 and (x.acquired between $2 and $3 or x.disposed_on between $2 and $3) order by x.acquired, x.number`, [ctx.org.id, from, to]);
  return rows.map(({ class: c, allowance, tax_kind, proceeds, ...x }) => { const kind = c.replace(/: cost$/i, ''); return { ...x, kind, proceeds: proceeds ?? 0, plant: tax_kind ?? likely({ name: x.name, kind, allowance }), said: !!tax_kind }; });
}
/** What a return spent according to the ledger, next to what the register says was bought. Things that came with the books when they moved here aren't in either. */
async function spentOn(ctx: Ctx, from: Day, to: Day): Promise<{ ledger: number; register: number }> {
  const [l] = await ctx.db.q<{ n: number }>("select coalesce(sum(l.amount), 0) as n from ledger_lines l join accounts a on a.id = l.account_id where l.org_id = $1 and a.fs_line = 'fixed_assets' and a.ct_treatment = 'capital' and l.source not in ('opening','disposal') and l.date between $2 and $3", [ctx.org.id, from, to]);
  const [r] = await ctx.db.q<{ n: number }>("select coalesce(sum(cost), 0) as n from assets where org_id = $1 and acquired between $2 and $3 and acquired > coalesce((select max(date) from journals where org_id = $1 and source = 'opening' and status = 'posted'), '1900-01-01')", [ctx.org.id, from, to]);
  return { ledger: l.n, register: r.n };
}
/** What equipment is still worth in the books at the end of a period, for the kinds that had tax allowances. In pence, or nothing when the register can't say. */
async function worthAt(ctx: Ctx, to: Day): Promise<number | null> {
  const rows = await ctx.db.q<{ name: string; class: string; allowance: boolean; tax_kind: Plant | null; left: number }>(
    `select x.name, a.name as class, a.allowance, x.tax_kind, x.cost - x.accumulated + coalesce((select sum(d.amount) from asset_depreciation d join periods p on p.id = d.period_id where d.asset_id = x.id and p.start_date > $2), 0) as left
     from assets x join accounts a on a.id = x.cost_account_id where x.org_id = $1 and x.acquired <= $2 and (x.disposed_on is null or x.disposed_on > $2)`, [ctx.org.id, to]);
  return rows.length ? sum(rows.filter((r) => { const p = r.tax_kind ?? likely({ name: r.name, kind: r.class, allowance: r.allowance }); return p && p !== 'none'; }), (r) => r.left) : null;
}

// Working it out ---------------------------------------------------------------------------------

/** An account in the profit, with what NewBooks takes it for and what somebody says it is. */
export type Judged = Entry & { usual: Kind };
export interface Return {
  row: ReturnRow; input: TaxIn; worked: Worked; accounts: Judged[]; gear: Gear[]; /** Where the pools and losses at the start come from. */ carried: 'start' | 'here' | 'typed' | 'unknown';
  prev: ReturnRow | null; spent: { ledger: number; register: number }; checks: Check[]; /** Its figures are settled, so the accounts can use them. */ ready: boolean;
}
/** What the accounts take from the return or returns that go with them. */
export interface ForAccounts { each: Return[]; /** Pence, like `posted`: what the returns come to, and what is in the accounts now. */ owed: number; posted: number; ready: boolean; note: TaxNote | null; /** What deferred tax should be, in pounds. */ deferred: number | null }

export async function forAccounts(ctx: Ctx, acc: Row, figures: Figures, refs: ReturnRef[]): Promise<ForAccounts> {
  const co = await company(ctx), each: Return[] = [], o = ctx.org.id;
  for (const ref of refs) each.push(await returnFor(ctx, await returnRow(ctx, ref.id), acc, figures, refs, each.at(-1) ?? null, co));
  const [{ posted, later }] = await ctx.db.q<{ posted: number; later: number }>(`select coalesce(sum(d.debit - d.credit) filter (where coalesce(a.heading, 'tax') = 'tax'), 0) as posted, coalesce(sum(d.debit - d.credit) filter (where a.heading = 'tax_later'), 0) as later
    from ledger_days d join accounts a on a.id = d.account_id where d.org_id = $1 and a.fs_line = 'tax' and d.date between $2 and $3`, [o, acc.starts_on, acc.ends_on]);
  const owed = sum(each, (r) => r.row.answers.outside ?? r.worked.payable), here = each.filter((r) => r.row.answers.outside === null), end = here.at(-1)?.worked, worth = end && here.length === each.length ? await worthAt(ctx, acc.ends_on) : null;
  // Tax on what is left is measured at the average rate, because the rate depends on the profit.
  const rate = end && end.profit > 0 ? end.net / end.profit : 19, deferred = worth === null || !end ? null : Math.round(((worth / 100 - end.left.pools.main - end.left.pools.special) * rate) / 100);
  const small = acc.framework === 'small' && here.length === each.length && each.length > 0;
  return { each, owed, posted, ready: each.length > 0 && each.every((r) => r.ready), note: small ? taxNote(here.map((r) => r.worked), figures, { earlier: acc.answers.tax_earlier, deferred: Math.round(later / 100) }) : null, deferred };
}

async function returnFor(ctx: Ctx, row: ReturnRow, acc: Row, figures: Figures, refs: ReturnRef[], twin: Return | null, co: Details): Promise<Return> {
  const a = row.answers, s = { from: row.starts_on, to: row.ends_on }, prev = twin?.row ?? (await returnEnding(ctx, addDays(s.from, -1))), kinds = await judged(ctx, figures, a, refs);
  const known = prev && prev.answers.outside === null, before: { pools: Pools; losses: Losses } | null = !known ? null : twin ? twin.worked.left : prev.kept?.left ?? (await made(ctx, prev.accounts_id)).tax.each.find((r) => r.row.id === prev.id)?.worked.left ?? null;
  const carried = before ? 'here' : co.formed_on === s.from ? 'start' : a.pools && a.losses ? 'typed' : 'unknown', gear = await gearFor(ctx, s.from, s.to), sure = gear.filter((g): g is Gear & { plant: Plant } => !!g.plant), round = (p: number) => Math.round(p / 100);
  const input: TaxIn = {
    ...s, accounts: { from: acc.starts_on, to: acc.ends_on }, before: totals(figures.amounts).before, entries: kinds, extras: a.extras,
    bought: sure.filter((g) => g.acquired >= s.from && g.acquired <= s.to).map((g): Bought => ({ id: g.id, name: g.name, on: g.acquired, cost: round(g.cost), plant: g.plant })),
    sold: sure.filter((g) => g.disposed_on && g.disposed_on >= s.from && g.disposed_on <= s.to).map((g): Sold => ({ id: g.id, name: g.name, on: g.disposed_on!, cost: round(g.cost), got: round(g.proceeds), plant: g.plant })),
    pools: before?.pools ?? a.pools ?? { main: 0, special: 0 }, losses: before?.losses ?? a.losses ?? { early: 0, later: 0 }, others: a.associated ? a.others : 0, use_loss: a.use_loss, associated: a.associated, holding: a.holding, lent: a.lent, owing: a.owing, paid: a.paid,
  };
  const worked = row.kept ?? compute(input), spent = await spentOn(ctx, s.from, s.to), r = { row, input, worked, accounts: kinds, gear, carried, prev, spent } as const, list = checksFor(ctx, r, acc, refs, co);
  return { ...r, checks: list, ready: list.every((c) => c.state !== 'todo' || AFTER.includes(c.key)) };
}

/** Every account in the profit, with what it is for tax. Tax itself isn't one of them. */
async function judged(ctx: Ctx, figures: Figures, a: TaxAnswers, refs: ReturnRef[]): Promise<Judged[]> {
  const mine = (figures.detail ?? []).filter((d) => !['tax', 'tax_later'].includes(d.heading)), treatment = new Map((await ctx.db.q<{ id: string; t: string }>('select id, ct_treatment as t from accounts where org_id = $1', [ctx.org.id])).map((x) => [x.id, x.t]));
  const early = refs.length > 1 ? new Map((await ctx.db.q<{ id: string; n: number }>('select account_id as id, sum(debit - credit) as n from ledger_days where org_id = $1 and date between $2 and $3 group by account_id', [ctx.org.id, figures.from, refs[0].to])).map((x) => [x.id, x.n])) : null;
  return mine.map((d) => {
    const guess = usual(d, treatment.get(d.id) ?? 'allowable'), said = a.kinds[d.id], of = rule(guess).of, kind = said && kindsFor(of).includes(said.kind) ? said.kind : guess;
    return { ...d, kind, usual: guess, ...(said?.why && { why: said.why }), ...(early && { first: Math.round(((early.get(d.id) ?? 0) * (of === 'income' ? -1 : 1)) / 100) }) };
  });
}

/** These wait until the accounts are signed, so they don't hold up the figures. */
const AFTER = ['accounts', 'utr', 'prev'];
function checksFor(ctx: Ctx, r: Omit<Return, 'checks' | 'ready'>, acc: Row, refs: ReturnRef[], co: Details): Check[] {
  const { row, worked: w, gear, carried, prev, spent } = r, a = row.answers, at = `/yearly/tax/${row.id}`, out: Check[] = [];
  const add = (key: string, title: string, bad: string | false | null | undefined, good: string, more: Partial<Check> = {}) => out.push({ key, title, state: bad ? 'todo' : 'done', detail: bad || good, ...more });
  if (a.outside !== null) { add('outside', 'Made with other software', '', `The tax comes to ${money(a.outside)}. NewBooks puts it in the accounts and leaves the return to you.`, { href: `${at}/questions` }); return out; }
  add('questions', 'What NewBooks can\'t know', !a.done && 'Somebody has to answer some questions about tax.', 'Answered.', { href: `${at}/questions` });
  add('brought', 'What the last return carried forward', carried === 'unknown' && 'Copy in what was left of the pools and any losses from the last return.', carried === 'here' ? `Taken from the return to ${showDate(prev!.ends_on)}.` : carried === 'start' ? 'There is nothing, because this is the company\'s first.' : 'Copied from the last return.', { href: `${at}/questions` });
  const unsure = gear.filter((g) => !g.plant);
  if (gear.length) add('gear', 'What each piece of equipment is', unsure.length > 0 && `Say what ${few(unsure.map((g) => g.name), 3)} ${unsure.length === 1 ? 'is' : 'are'}, because different kinds have different allowances.`, gear.every((g) => g.said) ? 'Somebody has said what everything is.' : `NewBooks took ${gear.length === 1 ? 'it' : gear.some((g) => g.said) ? 'some of it' : 'all of it'} for ordinary equipment, from what it is called. Look at the list for anything that isn't, such as a car.`, { href: `${at}#equipment` });
  if (spent.ledger !== spent.register) out.push({ key: 'spent', title: 'Equipment in the ledger and in the asset register', state: 'note', detail: `The ledger has ${money(spent.ledger)} spent on equipment, and the register has ${money(spent.register)} bought. Allowances are only claimed on what is in the register.`, href: '/assets' });
  const loans = acc.answers.told.loans, owed = sum(loans, (l) => l.start + l.lent - l.repaid - l.dropped), fresh = sum(loans, (l) => Math.max(0, Math.min(l.lent, l.start + l.lent - l.repaid - l.dropped))), listed = sum(a.lent, (l) => l.owed);
  if (loans.length || a.lent.length || a.owing) add('loans', 'Loans to directors and other owners', a.owing < owed ? `The accounts say directors owed ${pounds(owed)} at the end, and this return says ${pounds(a.owing)}.` : refs.length === 1 && listed < fresh && `The accounts say ${pounds(fresh)} lent to directors in the period was still owed at the end, and this return says ${pounds(listed)}. There is tax to pay on it.`, listed ? `${pounds(listed)} lent in the period was still owed at the end.` : 'Nothing lent in the period was still owed at the end.', { href: `${at}/questions` });
  const large = Math.floor(CT_INSTALMENTS / 100 / (a.associated + 1));
  if (w.profit + w.exempt > large) add('instalments', 'Paying in instalments', a.instalments === null && `Profits are over ${pounds(large)}, so the company may have had to pay in instalments. Say whether it did.`, a.instalments ? 'It had to pay in instalments.' : 'It didn\'t have to.', { href: `${at}/questions` });
  w.cant.forEach((c, i) => out.push({ key: `cant:${i}`, title: 'Something NewBooks doesn\'t work out', state: 'todo', detail: c }));
  add('accounts', 'The accounts it goes with', acc.status !== 'approved' && 'The directors have to approve them first.', `Approved on ${acc.approved_on && showDate(acc.approved_on)}.`, { href: `/yearly/${acc.id}` });
  add('utr', 'The company\'s tax reference', !co.utr && 'HMRC\'s letters about corporation tax have a Unique Taxpayer Reference with ten digits.', `It is ${co.utr}.`, { href: '/yearly/company' });
  if (prev && prev.status !== 'final' && prev.answers.outside === null) add('prev', 'The return before this one', `The return to ${showDate(prev.ends_on)} isn't final, so what it carries forward can still change.`, '', { href: `/yearly/tax/${prev.id}` });
  return out;
}
const pounds = (n: number): string => money(n * 100, { round: true });

export interface Shown { accounts: Made; mine: Return }
export async function taxReturn(ctx: Ctx, id: string): Promise<Shown> {
  const row = await returnRow(ctx, id), accounts = await made(ctx, row.accounts_id);
  return { accounts, mine: accounts.tax.each.find((r) => r.row.id === id)! };
}
/** What the loans in the accounts come to on the return: only what was lent in the period and was still owed when it ended. */
export const lentFrom = (m: Made): { lent: Lent[]; owing: number } => {
  const loans = m.row.answers.told.loans.map((l) => ({ ...l, end: l.start + l.lent - l.repaid - l.dropped, name: m.officers.find((o) => o.id === l.officer)?.name ?? '' }));
  return { lent: loans.filter((l) => l.lent && l.end > 0).map((l) => ({ name: l.name, owed: Math.min(l.end, l.lent), early: 0, back: [] })), owing: sum(loans, (l) => Math.max(0, l.end)) };
};

// Changing it ------------------------------------------------------------------------------------

/** Puts a return in place for a period. Whatever the last one said that is usually the same every year comes with it. */
export async function startReturn(c: Ctx, accountsId: string, from: Day, to: Day): Promise<void> {
  const was = (await returnEnding(c, addDays(from, -1)))?.answers ?? blankTax();
  const answers: TaxAnswers = { ...blankTax(), kinds: was.kinds, associated: was.associated, holding: was.holding, use_loss: was.use_loss };
  await c.db.q('insert into tax_returns (org_id, accounts_id, starts_on, ends_on, answers) values ($1,$2,$3,$4,$5)', [c.org.id, accountsId, from, to, JSON.stringify(answers)]);
}
const nameOf = (r: Pick<ReturnRow, 'ends_on'>): string => `Tax return to ${showDate(r.ends_on)}`;
async function draftOf(c: Ctx, id: string): Promise<ReturnRow> {
  await one(c, 'select id from tax_returns where org_id = $1 and id = $2 for update', [c.org.id, id], 'That tax return isn\'t here any more.');
  const row = await returnRow(c, id);
  if (row.status !== 'draft') throw new UserError('This return is final, so it can\'t be changed. Take it back to a draft first.');
  return row;
}
async function change(ctx: Ctx, id: string, what: string, to: (a: TaxAnswers, row: ReturnRow, c: Ctx) => Promise<TaxAnswers> | TaxAnswers): Promise<void> {
  need(ctx, 'tax.edit');
  await inTx(ctx, async (c) => {
    const row = await draftOf(c, id);
    await c.db.q('update tax_returns set answers = $2 where id = $1', [id, JSON.stringify(await to(row.answers, row, c))]);
    await audit(c, 'tax_return', id, 'changed', `${nameOf(row)}: ${what}`);
  });
}
const whether = (n: number, what: string): void => { if (!Number.isInteger(n) || n < 0) throw new UserError(`Enter ${what} as a whole number of pounds, or 0.`); };

export type TaxQuestions = Omit<TaxAnswers, 'done' | 'kinds' | 'extras' | 'outside'>;
export async function saveTaxQuestions(ctx: Ctx, id: string, x: TaxQuestions): Promise<void> {
  if (!Number.isInteger(x.associated) || x.associated < 0 || x.associated > 999) throw new UserError('Enter the number of associated companies, or 0.');
  whether(x.others, 'what the other companies have claimed'); whether(x.owing, 'what owners owed the company');
  if (x.pools) { whether(x.pools.main, 'the main pool'); whether(x.pools.special, 'the special rate pool'); }
  if (x.losses) { whether(x.losses.early, 'losses from before April 2017'); whether(x.losses.later, 'losses since April 2017'); }
  if (!(x.paid >= 0)) throw new UserError('Enter the corporation tax already paid for this period, or 0.');
  await change(ctx, id, 'questions answered', (a, row) => {
    for (const l of x.lent) {
      whether(l.owed, 'what was still owed of each loan'); whether(l.early, 'the part lent before 6 April 2026');
      if (!l.name.trim() || l.name.trim().length < 2 || l.name.length > 56) throw new UserError('Enter the name of everybody who borrowed from the company, in no more than 56 letters.');
      if (l.early > l.owed) throw new UserError(`${l.name}: the part lent before 6 April 2026 is more than all of it.`);
      for (const b of l.back) { whether(b.amount, 'what was paid back'); if (!isDay(b.on) || b.on <= row.ends_on || b.on > ctx.today) throw new UserError(`${l.name}: enter only what was paid back after ${showDate(row.ends_on)}, with the day it was.`); }
      if (sum(l.back, (b) => b.amount) > l.owed) throw new UserError(`${l.name}: more was paid back than was owed.`);
    }
    if (sum(x.lent, (l) => l.owed) > x.owing) throw new UserError('What owners owed the company in all can\'t be less than what they were lent in the period and still owed.');
    return { ...a, ...x, done: true };
  });
}
/** What accounts are for tax, and amounts that aren't a whole account. Two returns for one set of accounts share them, because the profit is worked out once. */
export async function saveAdjustments(ctx: Ctx, id: string, x: Pick<TaxAnswers, 'kinds' | 'extras'>): Promise<void> {
  need(ctx, 'tax.edit');
  for (const [, k] of Object.entries(x.kinds)) if (!isKind(k.kind)) throw new UserError('Choose what each account is for tax.');
  for (const e of x.extras) {
    if (!isKind(e.kind) || !rule(e.kind).part) throw new UserError('Choose what each amount is.');
    if (!e.label.trim()) throw new UserError('Say what each amount is for.');
    if (/\b(misc(ellaneous)?|sundry|sundries|various)\b/i.test(e.label)) throw new UserError(`HMRC wants to know what "${e.label.trim()}" is, so describe it.`);
    if (!Number.isInteger(e.amount) || e.amount <= 0) throw new UserError('Enter each amount as a whole number of pounds.');
    if (e.first !== undefined && (!Number.isInteger(e.first) || e.first < 0 || e.first > e.amount)) throw new UserError('The part from the first twelve months can\'t be more than the whole amount.');
  }
  await inTx(ctx, async (c) => {
    const row = await draftOf(c, id), all = await c.db.q<{ id: string; status: string }>('select id, status from tax_returns where org_id = $1 and accounts_id = $2 for update', [c.org.id, row.accounts_id]);
    if (all.some((r) => r.status !== 'draft')) throw new UserError('The other return for these accounts is final, and both use the same profit. Take that one back to a draft first.');
    const untold = Object.entries(x.kinds).find(([, k]) => k.kind === 'untaxed' && !k.why.trim());
    if (untold) throw new UserError('Say why the income isn\'t taxed, because HMRC asks.');
    await c.db.q('update tax_returns set answers = answers || $3::jsonb where org_id = $1 and accounts_id = $2', [c.org.id, row.accounts_id, JSON.stringify(x)]);
    await audit(c, 'tax_return', id, 'changed', `${nameOf(row)}: what is taxed and what can be deducted changed`);
  });
}
/** Says what a piece of equipment is for capital allowances. It stays with the asset, for when it is sold. */
export async function saveGear(ctx: Ctx, kinds: Record<string, string>): Promise<void> {
  need(ctx, 'tax.edit');
  await inTx(ctx, async (c) => {
    for (const [id, k] of Object.entries(kinds)) {
      if (!isPlant(k)) throw new UserError('Choose what each piece of equipment is.');
      const a = await one<{ number: string; name: string; acquired: Day; tax_kind: string | null }>(c, 'select number, name, acquired, tax_kind from assets where org_id = $1 and id = $2 for update', [c.org.id, id]);
      if (a.tax_kind === k) continue;
      const used = await maybe<{ ends_on: Day }>(c, "select ends_on from tax_returns where org_id = $1 and status = 'final' and $2::date between starts_on and ends_on", [c.org.id, a.acquired]);
      if (used) throw new UserError(`The return to ${showDate(used.ends_on)} is final, and ${a.name} is on it.`);
      await c.db.q('update assets set tax_kind = $2 where id = $1', [id, k]);
      await audit(c, 'asset', id, 'tax_kind', `${a.number} ${a.name} counts for tax as: ${PLANT[k].name.toLowerCase()}`);
    }
  });
}
/** For a return that is made with other software, because the accounts still need the tax. Null when it is made here after all. */
export const saveOutside = (ctx: Ctx, id: string, tax: number | null): Promise<void> => change(ctx, id, tax === null ? 'to be made here' : 'made with other software', (a) => {
  if (tax !== null && !(tax >= 0)) throw new UserError('Enter the tax that the return comes to, or 0.');
  return { ...a, outside: tax };
});
