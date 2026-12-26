import { kindOf } from './coding';
import { Ctx, UserError, hasModule, inTx, need, asSystem } from '../context';
import { audit, carryPapers, maybe, nextNumber, one, raiseTask, finishTasks, signOff, turnedDown } from '../core';
import { addDays, addMonths, Day, endOfMonth, fyLabel, fyOf, fyStart, isDay, showDate, showMonth } from '@/lib/dates';
import { nameOf } from '@/lib/currency';
import { money, sum } from '@/lib/money';
import { oneOf } from '@/lib/pick';

export interface Account { id: string; code: string; name: string; type: 'asset' | 'liability' | 'equity' | 'income' | 'expense'; fs_line: string; control: string | null; ct_treatment: string; active: boolean; /** Where it goes in the yearly accounts, when that isn't the usual place for its kind. */ heading?: string | null }
export interface Line { accountId: string; debit?: number; credit?: number; description?: string; departmentId?: string | null; fundId?: string | null; supplierId?: string | null; customerId?: string | null; /** On a bank account that holds another currency: how much of it came in, or went out below nothing. */ fxAmount?: number | null }

/** Financial statement lines, in presentation order. */
export const FS = {
  turnover: { label: 'Turnover', side: 'pl' }, cost_of_sales: { label: 'Cost of sales', side: 'pl' }, other_income: { label: 'Other income', side: 'pl' },
  staff_costs: { label: 'Staff costs', side: 'pl' }, premises: { label: 'Premises', side: 'pl' }, it: { label: 'IT and software', side: 'pl' },
  admin: { label: 'Administration', side: 'pl' }, depreciation: { label: 'Depreciation', side: 'pl' }, tax: { label: 'Corporation tax', side: 'pl' },
  fixed_assets: { label: 'Fixed assets', side: 'bs' }, stock: { label: 'Stock', side: 'bs' }, debtors: { label: 'Debtors and prepayments', side: 'bs' }, cash: { label: 'Cash at bank', side: 'bs' },
  creditors: { label: 'Creditors due within one year', side: 'bs' }, long_term: { label: 'Creditors due after one year', side: 'bs' }, provisions: { label: 'Provisions', side: 'bs' }, equity: { label: 'Capital and reserves', side: 'bs' },
} as const;
export type FsLine = keyof typeof FS;
/** Schools and charities have income and direct costs, not turnover and cost of sales. */
export const lineLabel = (ctx: Pick<Ctx, 'org'>, line: FsLine): string => (ctx.org.sector === 'business' ? FS[line].label : ({ turnover: 'Income', cost_of_sales: 'Direct costs' } as Partial<Record<FsLine, string>>)[line] ?? FS[line].label);

/** Code, name, kind, statement line, what NewBooks uses it for, how tax treats it, and where it goes in the yearly accounts. */
type Seed = [string, string, Account['type'], FsLine, string?, string?, string?];
export const CHART: Seed[] = [
  ['0010', 'Leasehold improvements: cost', 'asset', 'fixed_assets', undefined, 'capital'], ['0011', 'Leasehold improvements: depreciation', 'asset', 'fixed_assets'],
  ['0020', 'Computer equipment: cost', 'asset', 'fixed_assets', undefined, 'capital'], ['0021', 'Computer equipment: depreciation', 'asset', 'fixed_assets', 'acc_dep'],
  ['0030', 'Furniture and fittings: cost', 'asset', 'fixed_assets', undefined, 'capital'], ['0031', 'Furniture and fittings: depreciation', 'asset', 'fixed_assets'],
  ['0040', 'Plant and machinery: cost', 'asset', 'fixed_assets', undefined, 'capital'], ['0041', 'Plant and machinery: depreciation', 'asset', 'fixed_assets'],
  ['1000', 'Stock', 'asset', 'stock', 'stock'],
  ['1100', 'Trade debtors', 'asset', 'debtors', 'ar'], ['1150', 'Prepayments', 'asset', 'debtors', 'prepayments'],
  ['1200', 'Current account', 'asset', 'cash', 'bank'], ['1210', 'Reserve account', 'asset', 'cash', 'bank'],
  ['2100', 'Trade creditors', 'liability', 'creditors', 'ap'], ['2110', 'Goods received not invoiced', 'liability', 'creditors', 'grni'], ['2120', 'Accruals', 'liability', 'creditors', 'accruals'], ['2130', 'Deferred income', 'liability', 'creditors', 'deferred'],
  ['2200', 'VAT on sales', 'liability', 'creditors', 'vat_out'], ['2201', 'VAT on purchases', 'liability', 'creditors', 'vat_in'], ['2202', 'VAT owed to HMRC', 'liability', 'creditors', 'vat_hmrc'],
  ['2210', 'PAYE and National Insurance', 'liability', 'creditors', 'paye'], ['2220', 'Pension contributions', 'liability', 'creditors', 'pensions'], ['2230', 'Net wages', 'liability', 'creditors', 'wages'], ['2231', 'Other deductions from pay', 'liability', 'creditors', 'pay_other'], ['2240', 'Corporation tax', 'liability', 'creditors', 'ct_liability'],
  ['2250', 'Directors\' loan accounts', 'liability', 'creditors'], ['2300', 'Bank loan', 'liability', 'long_term'], ['2400', 'Deferred tax', 'liability', 'provisions', undefined, undefined, 'deferred_tax'],
  ['2900', 'Suspense', 'liability', 'creditors', 'suspense'],
  ['3000', 'Share capital', 'equity', 'equity', undefined, undefined, 'share_capital'], ['3050', 'Dividends', 'equity', 'equity', undefined, undefined, 'dividends'], ['3100', 'Retained earnings', 'equity', 'equity', 'retained'],
  ['4000', 'Sales', 'income', 'turnover'], ['4010', 'Services', 'income', 'turnover'], ['4020', 'Other sales', 'income', 'turnover'],
  ['4900', 'Other income', 'income', 'other_income'], ['4910', 'Bank interest', 'income', 'other_income', undefined, undefined, 'interest_in'], ['4920', 'Profit or loss on disposal', 'income', 'other_income', 'disposal', 'depreciation'],
  ['5000', 'Materials', 'expense', 'cost_of_sales'], ['5005', 'Cost of stock sold', 'expense', 'cost_of_sales', 'stock_cost'], ['5006', 'Stock written off', 'expense', 'cost_of_sales', 'stock_adjust'], ['5010', 'Subcontractors', 'expense', 'cost_of_sales', undefined, undefined, 'direct'], ['5020', 'Equipment hire', 'expense', 'cost_of_sales', undefined, undefined, 'direct'],
  ['6000', 'Salaries', 'expense', 'staff_costs', 'salaries'], ['6010', 'Employer National Insurance', 'expense', 'staff_costs', 'employer_ni'], ['6020', 'Employer pension', 'expense', 'staff_costs', 'employer_pension'], ['6030', 'Recruitment', 'expense', 'staff_costs', undefined, undefined, 'overheads'], ['6040', 'Training', 'expense', 'staff_costs', undefined, undefined, 'overheads'], ['6050', 'Agency staff', 'expense', 'staff_costs', undefined, undefined, 'overheads'],
  ['7000', 'Rent', 'expense', 'premises'], ['7010', 'Business rates', 'expense', 'premises'], ['7020', 'Light and heat', 'expense', 'premises'], ['7030', 'Building maintenance', 'expense', 'premises'], ['7040', 'Cleaning', 'expense', 'premises'],
  ['7100', 'IT equipment under £500', 'expense', 'it'], ['7110', 'Software licences', 'expense', 'it'], ['7120', 'Telephone and internet', 'expense', 'it'],
  ['7200', 'Travel', 'expense', 'admin'], ['7210', 'Client entertaining', 'expense', 'admin', undefined, 'disallowable'], ['7300', 'Legal and professional', 'expense', 'admin'], ['7310', 'Audit and accountancy', 'expense', 'admin'], ['7320', 'Insurance', 'expense', 'admin'],
  ['7400', 'Marketing', 'expense', 'admin'], ['7500', 'Bank charges', 'expense', 'admin'], ['7510', 'Loan interest', 'expense', 'admin', undefined, undefined, 'interest_out'], ['7600', 'Office supplies', 'expense', 'admin'], ['7700', 'Bad debts', 'expense', 'admin', 'bad_debt'], ['7710', 'Fines and penalties', 'expense', 'admin', undefined, 'disallowable'], ['7720', 'Gifts to charity', 'expense', 'admin', undefined, 'disallowable'],
  ['8000', 'Depreciation', 'expense', 'depreciation', 'depreciation', 'depreciation'], ['9000', 'Corporation tax charge', 'expense', 'tax', 'ct_charge', 'tax'], ['9010', 'Deferred tax charge', 'expense', 'tax', undefined, 'tax', 'tax_later'],
];
/** Business entertainment: HMRC does not allow the VAT to be reclaimed. */
const VAT_BLOCKED = new Set(['7210']);
const EDUCATION: Seed[] = [
  ['4100', 'General annual grant', 'income', 'turnover'], ['4110', 'Pupil premium', 'income', 'turnover'], ['4120', '16 to 19 bursary fund', 'income', 'turnover'], ['4130', 'Lettings and catering', 'income', 'other_income'],
  ['5100', 'Educational supplies', 'expense', 'cost_of_sales'], ['5110', 'Examination fees', 'expense', 'cost_of_sales'], ['5120', 'Student bursary support', 'expense', 'cost_of_sales'], ['5130', 'Catering', 'expense', 'cost_of_sales'],
];

export async function createChart(ctx: Ctx): Promise<void> {
  const rows = ctx.org.sector === 'academy' ? [...CHART.filter((c) => !['1000', '2250', '2400', '3000', '3050', '4000', '4010', '4020', '5000', '5005', '5006', '5010', '5020', '7510', '7720', '9010'].includes(c[0])), ...EDUCATION] : CHART;
  for (const [code, name, type, fs, control, ct, heading] of rows)
    await ctx.db.q('insert into accounts (org_id, code, name, type, fs_line, control, ct_treatment, vat_blocked, allowance, heading) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)', [ctx.org.id, code, name, type, fs, control ?? null, ct ?? 'allowable', VAT_BLOCKED.has(code), ['0020', '0030', '0040'].includes(code), heading ?? null]);
}

/** The accounts payroll posts to. An organisation that has its payroll done elsewhere may stop using any of them. */
export const PAY_ACCOUNTS = ['wages', 'paye', 'pensions', 'pay_other', 'salaries', 'employer_ni', 'employer_pension'] as const;
export type PayAccount = (typeof PAY_ACCOUNTS)[number];
/** What sort of account each line of the statements holds, and how corporation tax treats it. */
export const typeOf = (line: FsLine): Account['type'] => (['turnover', 'other_income'].includes(line) ? 'income' : line === 'equity' ? 'equity' : ['creditors', 'long_term', 'provisions'].includes(line) ? 'liability' : FS[line].side === 'bs' ? 'asset' : 'expense');
export const treatmentOf = (line: FsLine): string => (line === 'depreciation' ? 'depreciation' : line === 'tax' ? 'tax' : 'allowable');
/** Adds an account, or renames one. The kind of account and where it appears never change once it exists, so earlier statements still agree. */
export async function saveAccount(ctx: Ctx, a: { code: string; name: string; line: string; active?: boolean; /** Not allowed as a cost when corporation tax is worked out. */ taxed?: boolean; /** Equipment that can be written off against tax in the year it is bought. */ allowance?: boolean }, id?: string): Promise<string> {
  need(ctx, 'settings.manage');
  const name = a.name.trim(), code = a.code.trim();
  if (!name) throw new UserError('Give the account a name.');
  return inTx(ctx, async (c) => {
    if (id) {
      const old = await one<Account>(c, 'select * from accounts where org_id = $1 and id = $2 for update', [c.org.id, id], 'That account was not found.');
      const off = a.active === false;
      if (off && old.control && !((PAY_ACCOUNTS as readonly string[]).includes(old.control) && !(await maybe(c, 'select 1 from payroll_employer where org_id = $1', [c.org.id])))) throw new UserError(`NewBooks posts to ${old.code} ${old.name} itself, so it has to stay in use.`);
      if (off && (await balanceOf(c, id, '9999-12-31'))) throw new UserError(`${old.code} ${old.name} still has a balance. Clear it with a journal first.`);
      await c.db.q('update accounts set name = $2, active = $3 where id = $1', [id, name, !off]);
      await audit(c, 'account', id, 'updated', `${old.code} ${old.name === name ? name : `renamed from ${old.name} to ${name}`}${off === !old.active ? '' : off ? ', no longer in use' : ', back in use'}`);
      return id;
    }
    if (!/^\d{4}$/.test(code)) throw new UserError('Account codes have four digits, like 7030.');
    if (!oneOf(FS, a.line)) throw new UserError('Choose where the account appears in the statements.');
    if ((await c.db.q('select 1 from accounts where org_id = $1 and code = $2', [c.org.id, code])).length) throw new UserError(`${code} is already in use.`);
    const line = a.line as FsLine;
    // Things kept for years need two accounts side by side: what they cost, and how much of that has been used up.
    const pair = line === 'fixed_assets' ? String(Number(code) + 1).padStart(4, '0') : null;
    if (pair && (await c.db.q('select 1 from accounts where org_id = $1 and code = $2', [c.org.id, pair])).length) throw new UserError(`Fixed assets need two codes in a row, and ${pair} is already in use.`);
    const add = async (code: string, name: string, treatment: string) => (await c.db.q<{ id: string }>('insert into accounts (org_id, code, name, type, fs_line, ct_treatment, allowance) values ($1,$2,$3,$4,$5,$6,$7) returning id', [c.org.id, code, name, typeOf(line), line, treatment, treatment === 'capital' && !!a.allowance]))[0].id;
    const made = await add(code, pair ? `${name}: cost` : name, pair ? 'capital' : a.taxed && typeOf(line) === 'expense' && treatmentOf(line) === 'allowable' ? 'disallowable' : treatmentOf(line));
    if (pair) await add(pair, `${name}: depreciation`, 'allowable');
    await audit(c, 'account', made, 'added', `${code} ${name} added under ${FS[line].label.toLowerCase()}`);
    return made;
  });
}

export async function createYear(ctx: Ctx, fy: number): Promise<void> {
  const start = fyStart(fy, ctx.org.year_start_month);
  for (let i = 0; i < 12; i++) {
    const s = addMonths(start, i);
    await ctx.db.q('insert into periods (org_id, fy, number, name, start_date, end_date) values ($1,$2,$3,$4,$5,$6) on conflict do nothing', [ctx.org.id, fy, i + 1, showMonth(s), s, endOfMonth(s)]);
  }
}

/** Money between the company and its directors, which can be owed either way. */
export const isDirectors = (a: Pick<Account, 'name' | 'type' | 'control'>): boolean => !a.control && ['asset', 'liability'].includes(a.type) && DIRECTORS.test(a.name);
export const DIRECTORS = /\bdirectors?\b.*\b(loans?|current|accounts?)\b|\bloans? (from|to) (the )?directors?\b/i;
export const accounts = (ctx: Ctx, where = ''): Promise<Account[]> => ctx.db.q<Account>(`select * from accounts where org_id = $1 ${where} order by code`, [ctx.org.id]);
/** An account NewBooks posts to by itself. Books that were set up before it was needed get it the first time it is, at the first free code from the one given. */
export async function madeFor(c: Ctx, kind: string, [from, name, type, line]: [code: number, name: string, type: Account['type'], line: FsLine], why: string): Promise<Account> {
  const had = await maybe<Account>(c, 'select * from accounts where org_id = $1 and control = $2 order by code limit 1', [c.org.id, kind]);
  if (had) return had;
  const used = new Set((await c.db.q<{ code: string }>('select code from accounts where org_id = $1', [c.org.id])).map((a) => a.code));
  const code = Array.from({ length: 90 }, (_, i) => String(from + i)).find((x) => !used.has(x));
  if (!code) throw new UserError(`There is no free account code near ${from} for ${name.toLowerCase()}.`);
  const [a] = await c.db.q<Account>('insert into accounts (org_id, code, name, type, fs_line, control) values ($1,$2,$3,$4,$5,$6) returning *', [c.org.id, code, name, type, line, kind]);
  await audit(asSystem(c), 'account', a.id, 'added', `${code} ${name} added, because ${why}`);
  return a;
}
export const control = (ctx: Ctx, c: string): Promise<Account> => one<Account>(ctx, 'select * from accounts where org_id = $1 and control = $2 order by code limit 1', [ctx.org.id, c], `This organisation has no "${c}" control account.`);

/** Accounts that NewBooks keeps in step with a list of its own: what is owed each way, deliveries, the bank, VAT and stock. */
const KEPT = ['ap', 'ar', 'grni', 'bank', 'vat_in', 'vat_out', 'stock', 'ap_exchange', 'ar_exchange'];
/** An account somebody chose for a line of a bill, a sale or pay. One that is kept in step with a list is refused, because the two would stop agreeing. */
export async function chosen(ctx: Ctx, id: string | null | undefined, missing = 'Choose an account.', instead = 'a cost or asset account'): Promise<Account> {
  const a = await one<Account>(ctx, 'select * from accounts where org_id = $1 and id = $2 and active', [ctx.org.id, id || null], missing);
  if (a.control && KEPT.includes(a.control)) throw new UserError(`${a.code} ${a.name} is kept up to date by NewBooks. Choose ${instead}.`);
  return a;
}

export interface Period { id: string; fy: number; number: number; name: string; start_date: Day; end_date: Day; status: 'open' | 'closed' }
/** The month a date is in, or null when the books have no month for it yet. A date many years away is a slip, like 2062, so it is refused. */
async function monthOf(ctx: Ctx, date: Day): Promise<Period | null> {
  if (!isDay(date)) throw new UserError('Enter a valid date.');
  const p = await maybe<Period>(ctx, 'select * from periods where org_id = $1 and $2::date between start_date and end_date', [ctx.org.id, date]);
  const fy = fyOf(date, ctx.org.year_start_month), now = fyOf(ctx.today, ctx.org.year_start_month);
  if (!p && (fy < now - 7 || fy > now + 1)) throw new UserError(`${showDate(date)} is too far from today to post to.`);
  return p;
}
/** The last month that has been closed, if it ends on or after a day. Whatever was added before it would change every balance sheet since. */
const closedSince = (ctx: Ctx, date: Day) => maybe<{ name: string; end_date: Day }>(ctx, "select name, end_date from periods where org_id = $1 and status = 'closed' and end_date >= $2 order by end_date desc limit 1", [ctx.org.id, date]);
/** The month a date is in. Its year is added when it is first needed, unless a later month has been closed. */
export async function periodFor(ctx: Ctx, date: Day): Promise<Period> {
  const p = await monthOf(ctx, date);
  if (p) return p;
  const shut = await closedSince(ctx, date);
  if (shut) throw new UserError(`The books have no month for ${showDate(date)}, and one can't be added now that ${shut.name} is closed. Use a date in an open month.`);
  await createYear(ctx, fyOf(date, ctx.org.year_start_month));
  return one<Period>(ctx, 'select * from periods where org_id = $1 and $2::date between start_date and end_date', [ctx.org.id, date]);
}
export const periods = (ctx: Ctx): Promise<Period[]> => ctx.db.q<Period>('select * from periods where org_id = $1 order by start_date', [ctx.org.id]);
/** Once a month has been closed, whatever is dated in it or before it belongs in the first open month after it, even when the date is from before the books began. */
export async function postingDate(ctx: Ctx, date: Day): Promise<Day> {
  const p = await monthOf(ctx, date), shut = await closedSince(ctx, date);
  if (!shut) { if (!p) await periodFor(ctx, date); return date; }
  const n = await maybe<{ start_date: Day }>(ctx, "select start_date from periods where org_id = $1 and status = 'open' and start_date > $2 order by start_date limit 1", [ctx.org.id, shut.end_date]);
  if (n) return n.start_date;
  throw new UserError(`${shut.name} is closed and no later period is open.`);
}

/** VAT that comes without an invoice, for the VAT return: which box the amount before VAT goes in (6 for a sale, 7 for a purchase), and both amounts. Money going back is negative. */
export interface VatEntry { box: 6 | 7; code: string; net: number; vat: number }
/** Everything that makes an entry, by the name people know it by. */
export const SOURCES = {
  manual: 'Journal', opening: 'Opening balances', opening_item: 'Opening balances', reversal: 'Reversal',
  grn: 'Goods received', order_closed: 'Order closed', ap_invoice: 'Supplier invoice', ap_credit: 'Supplier credit note', payment: 'Payment', payment_run: 'Payment run',
  ar_invoice: 'Sales invoice', ar_credit: 'Credit note', receipt: 'Customer receipt', refund: 'Refund', write_off: 'Write-off', bank: 'Bank',
  accrual: 'Accrual', prepayment: 'Paid in advance', depreciation: 'Depreciation', disposal: 'Disposal', revaluation: 'Month end exchange rates', exchange: 'Exchange difference',
  stock_issue: 'Cost of stock sold', stock_adjust: 'Stock written off or found', stock_count: 'Stock count', stock_opening: 'Stock already held', stock_price: 'Change in what stock cost',
  payroll: 'Pay run', pay_payment: 'Pay and deductions paid', vat_return: 'VAT return', import_vat: 'VAT on goods from abroad', bursary: 'Bursary',
} as const;
export type Source = keyof typeof SOURCES;
export const sourceName = (s: string): string => SOURCES[s as Source] ?? s;
export interface NewJournal {
  date: Day; description: string; source: Source; sourceId?: string | null; lines: Line[]; reversalOf?: string; vat?: VatEntry;
  /** The day it comes out again. The entry that takes it out is posted when this one is. */
  autoReverseOn?: Day | null;
  /** The one this corrects, which was turned down, withdrawn or taken out, or is the person's own and still waiting. */
  replaces?: string | null;
  /** The earlier month's entry this was filled in from. */
  startedFrom?: string | null;
}

/** What can change the stock account: a delivery, a supplier's invoice, an order closed without one, the opening balances, and stock's own movements. */
const STOCK_MOVES = ['grn', 'ap_invoice', 'ap_credit', 'order_closed', 'opening', 'stock_issue', 'stock_adjust', 'stock_count', 'stock_opening', 'stock_price'];
/** Writes the header and lines without posting. */
export async function draft(ctx: Ctx, j: NewJournal, status: 'draft' | 'pending' = 'draft'): Promise<{ id: string; number: string }> {
  const lines = j.lines.filter((l) => (l.debit ?? 0) !== 0 || (l.credit ?? 0) !== 0);
  if (lines.length < 2) throw new UserError('A journal needs at least two lines with amounts.');
  const d = sum(lines, (l) => l.debit ?? 0), c = sum(lines, (l) => l.credit ?? 0);
  if (d !== c) throw new UserError(`The journal does not balance. Debits are ${money(d)} and credits are ${money(c)}, a difference of ${money(Math.abs(d - c))}.`);
  const p = await periodFor(ctx, j.date);
  if (p.status !== 'open') throw new UserError(`${p.name} is closed. Use a date in an open period.`);
  // The stock account holds exactly what the stock list comes to, so only what moves stock may post to it. Where stock isn't kept here, it is an account like any other.
  if (!STOCK_MOVES.includes(j.source)) {
    const [held] = await ctx.db.q<{ code: string; name: string }>("select code, name from accounts where org_id = $1 and control = 'stock' and id = any($2::uuid[]) and ($3 or exists (select 1 from stock_items where org_id = $1 and on_hand > 0)) limit 1", [ctx.org.id, lines.map((l) => l.accountId), hasModule(ctx.org, 'stock')]);
    if (held) throw new UserError(`${held.code} ${held.name} is kept in step with the stock list, so nothing is posted to it by hand${j.source === 'reversal' ? ', and an entry that moved stock can\'t be taken out' : ''}. Write stock off, count it, or put it back with a credit note.${j.source === 'manual' ? ' To keep the account by hand, switch Stock off in Settings while nothing is held.' : ''}`);
  }
  // An account at the bank that holds dollars has to know how many moved, not only what they were worth.
  if (j.source !== 'revaluation' && j.source !== 'reversal') {
    const bare = lines.filter((l) => l.fxAmount == null).map((l) => l.accountId), [kept] = bare.length ? await ctx.db.q<{ name: string; currency: string }>("select name, currency from bank_accounts where org_id = $1 and currency <> 'GBP' and account_id = any($2::uuid[]) limit 1", [ctx.org.id, bare]) : [];
    if (kept) throw new UserError(`${kept.name} is kept in ${nameOf(kept.currency)}, so entries in pounds can't be posted to it by hand. Code the line on its statement instead.`);
  }
  const number = await nextNumber(ctx, 'journal');
  const [row] = await ctx.db.q<{ id: string }>('insert into journals (org_id, number, date, period_id, description, source, source_id, status, created_by, reversal_of, auto_reverse_on, replaces, started_from) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) returning id',
    [ctx.org.id, number, j.date, p.id, j.description, j.source, j.sourceId ?? null, status, ctx.userId, j.reversalOf ?? null, j.autoReverseOn ?? null, j.replaces ?? null, j.startedFrom ?? null]);
  let n = 0;
  for (const l of lines)
    await ctx.db.q('insert into journal_lines (org_id, journal_id, line_no, account_id, department_id, fund_id, supplier_id, customer_id, description, debit, credit, fx_amount) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)',
      [ctx.org.id, row.id, ++n, l.accountId, l.departmentId ?? null, l.fundId ?? null, l.supplierId ?? null, l.customerId ?? null, l.description ?? j.description, l.debit ?? 0, l.credit ?? 0, l.fxAmount ?? null]);
  if (j.vat) await ctx.db.q('insert into vat_entries (journal_id, org_id, box, tax_code, net, vat) values ($1,$2,$3,$4,$5,$6)', [row.id, ctx.org.id, j.vat.box, j.vat.code, j.vat.net, j.vat.vat]);
  return { id: row.id, number };
}

/** Posts a journal raised by a tested accounting rule. People go through submitJournal and approveJournal. */
export async function post(ctx: Ctx, j: NewJournal): Promise<{ id: string; number: string }> {
  const r = await draft(ctx, j);
  await ctx.db.q("update journals set status = 'posted', posted_by = $2, posted_at = nb_now() where id = $1", [r.id, ctx.userId]);
  // Most entries follow from a document. Somebody chose to post a reversal, unless it was already due.
  await audit(j.source === 'reversal' ? ctx : asSystem(ctx), 'journal', r.id, 'posted', `${r.number} posted: ${j.description}`, { source: j.source });
  return r;
}

/** SQL: somebody took this entry (`j`) out of the accounts. One that comes out by itself the month after was always going to, so it still counts. */
const TAKES_OUT = "from journals x where x.org_id = j.org_id and x.source = 'reversal' and x.source_id = j.id and not (x.id is not distinct from j.reversed_by and (j.source in ('accrual','revaluation') or coalesce(x.date >= j.auto_reverse_on, false)))";
export const TAKEN_OUT = `exists (select 1 ${TAKES_OUT})`;
/** SQL: which entry took it out. */
export const OUT_BY = `(select x.id ${TAKES_OUT} order by x.number limit 1) as out_id, (select x.number ${TAKES_OUT} order by x.number limit 1) as out_number`;
/** What decides whether an entry somebody made can be corrected and sent again. */
export interface Fate { id: string; number: string; source: string; status: string; created_by: string | null; taken_out: boolean; corrected_by: string | null; corrected_number: string | null }
export const FATE = `${TAKEN_OUT} as taken_out, (select n.id from journals n where n.replaces = j.id) as corrected_by, (select n.number from journals n where n.replaces = j.id) as corrected_number`;
export const correctable = (ctx: Ctx, j: Fate): boolean => j.source === 'manual' && !j.corrected_by && (['rejected', 'withdrawn'].includes(j.status) || (j.status === 'pending' && j.created_by === ctx.userId) || (j.status === 'posted' && j.taken_out));

export async function submitJournal(ctx: Ctx, j: Omit<NewJournal, 'source'>): Promise<{ id: string; number: string }> {
  need(ctx, 'journal.draft');
  return inTx(ctx, async (c) => {
    if (!j.description.trim()) throw new UserError('Say what the journal is for.');
    if (j.autoReverseOn) {
      if (j.autoReverseOn <= j.date) throw new UserError('It can only come out again on a later day.');
      // Better to hear now that a day is too far ahead than when it is approved.
      await periodFor(c, j.autoReverseOn);
    }
    const old = j.replaces ? await one<Fate>(c, `select j.id, j.number, j.source, j.status, j.created_by, ${FATE} from journals j where j.org_id = $1 and j.id = $2 for update of j`, [c.org.id, j.replaces]) : null;
    if (old?.corrected_by) throw new UserError(`${old.number} has already been corrected by ${old.corrected_number}.`);
    if (old && !correctable(c, old)) throw new UserError(`${old.number} still stands, so it can't be sent again.`);
    if (old?.status === 'pending') await withdrawn(c, old, 'replaced by the person who prepared it');
    const ids = [...new Set(j.lines.map((l) => l.accountId))];
    const locked = await c.db.q<Account>("select * from accounts where org_id = $1 and id = any($2::uuid[]) and control in ('ap','ar','grni','ap_exchange','ar_exchange')", [c.org.id, ids]);
    if (locked.length) throw new UserError(`${locked[0].code} ${locked[0].name} is kept in step with its own ledger, so journals can't be posted to it. Raise an invoice or credit note instead.`);
    const r = await draft(c, { ...j, source: 'manual' }, 'pending');
    await audit(c, 'journal', r.id, 'submitted', `${r.number} submitted for approval${old ? ` in place of ${old.number}` : ''}: ${j.description}`);
    if (old) { await finishTasks(c, 'turned_down', old.id); await carryPapers(c, 'journal', old.id, r.id); }
    await raiseTask(c, { not: [c.userId], kind: 'approve_journal', title: `Approve journal ${r.number}`, detail: `${j.description}, ${money(sum(j.lines, (l) => l.debit ?? 0))}. Prepared by ${c.userName}.`, entity: 'journal', entityId: r.id, role: 'finance_manager', due: addDays(c.today, 2) });
    return r;
  });
}

async function withdrawn(c: Ctx, j: { id: string; number: string }, how: string): Promise<void> {
  await c.db.q("update journals set status = 'withdrawn' where id = $1", [j.id]);
  await audit(c, 'journal', j.id, 'withdrawn', `${j.number} ${how}`);
  await finishTasks(c, 'approve_journal', j.id, 'cancelled');
}
/** Whoever prepared it can take it back for as long as nobody has decided. */
export async function withdrawJournal(ctx: Ctx, id: string): Promise<void> {
  need(ctx, 'journal.draft');
  await inTx(ctx, async (c) => {
    const j = await one(c, 'select id, number, status, created_by from journals where org_id = $1 and id = $2 for update', [c.org.id, id]);
    if (j.created_by !== c.userId) throw new UserError('Only the person who prepared it can withdraw it.');
    if (j.status !== 'pending') throw new UserError(`${j.number} is no longer waiting for approval.`);
    await withdrawn(c, j, 'withdrawn by the person who prepared it');
  });
}

/** Gives the entry that takes it out again, when it was set to come out the month after. */
export async function decideJournal(ctx: Ctx, id: string, approve: boolean, comment = ''): Promise<{ number: string; date: Day } | null> {
  need(ctx, 'journal.approve');
  return inTx(ctx, async (c) => {
    const j = await one(c, "select * from journals where org_id = $1 and id = $2 for update", [c.org.id, id]);
    if (j.status !== 'pending') throw new UserError(`${j.number} is not waiting for approval.`);
    const alone = await signOff(c, 'journal.approve', j.created_by, 'You prepared this journal, so someone else needs to approve it.');
    if (approve) await c.db.q("update journals set status = 'posted', posted_by = $2, posted_at = nb_now() where id = $1", [id, c.userId]);
    else {
      if (!comment.trim()) throw new UserError('Say why you are turning it down, so whoever prepared it can correct it.');
      await c.db.q("update journals set status = 'rejected', declined_by = $2, declined_why = $3 where id = $1", [id, c.userId, comment.trim()]);
      await turnedDown(c, { entity: 'journal', entityId: id, title: `${j.number} was turned down: ${j.description}`, why: comment, to: j.created_by });
    }
    await audit(c, 'journal', id, approve ? 'approved' : 'rejected', `${j.number} ${approve ? `approved and posted${alone}` : 'turned down'}${comment ? `: ${comment}` : ''}`);
    await finishTasks(c, 'approve_journal', id);
    return approve && j.auto_reverse_on ? comesOut(c, j) : null;
  });
}
/** Posts the entry that takes a journal out again on the day it was set to, so the next month is right from its first day. */
async function comesOut(c: Ctx, j: { id: string; auto_reverse_on: Day }): Promise<{ number: string; date: Day }> {
  const date = await postingDate(c, j.auto_reverse_on);
  return { number: (await reverse(asSystem(c), j.id, date, 'it was set to come out on this day')).number, date };
}
/** Journals approved before NewBooks posted these by itself. */
export async function overdueReversals(ctx: Ctx): Promise<number> {
  const rows = await ctx.db.q<{ id: string; auto_reverse_on: Day }>("select id, auto_reverse_on from journals where org_id = $1 and source = 'manual' and status = 'posted' and auto_reverse_on is not null and reversed_by is null order by date, number", [ctx.org.id]);
  // There is always a month open to post to, because the one we are in can't be closed.
  if (rows.length) await periodFor(ctx, ctx.today);
  for (const j of rows) await comesOut(ctx, j);
  return rows.length;
}

/** Reverses by exchanging debits and credits. The original stays exactly as it was. */
export async function reverse(ctx: Ctx, id: string, date: Day, reason: string): Promise<{ id: string; number: string }> {
  const j = await one(ctx, 'select * from journals where org_id = $1 and id = $2 for update', [ctx.org.id, id]);
  if (j.status !== 'posted') throw new UserError('Only a posted journal can be reversed.');
  if (j.reversed_by) throw new UserError(`${j.number} has already been reversed.`);
  const v = await maybe(ctx, 'select box, tax_code, net, vat from vat_entries where journal_id = $1', [id]);
  const r = await post(ctx, {
    date, description: `Reversal of ${j.number}: ${reason}`, source: 'reversal', sourceId: id, reversalOf: id, vat: v ? { box: v.box, code: v.tax_code, net: 0 - v.net, vat: 0 - v.vat } : undefined,
    lines: await opposite(ctx, id),
  });
  await ctx.db.q('update journals set reversed_by = $2 where id = $1', [id, r.id]);
  return r;
}
const opposite = async (ctx: Ctx, id: string): Promise<Line[]> =>
  (await ctx.db.q('select * from journal_lines where journal_id = $1 order by line_no', [id])).map((l) => ({ accountId: l.account_id, debit: l.credit, credit: l.debit, description: l.description, departmentId: l.department_id, fundId: l.fund_id, supplierId: l.supplier_id, customerId: l.customer_id, fxAmount: l.fx_amount === null ? null : 0 - l.fx_amount }));
/** For an entry that comes out by itself the month after. Both halves go, each on its own day, so neither month shows it was ever there. */
export async function takeOut(ctx: Ctx, j: { id: string; number: string; date: Day; reversed_by: string | null }, why: string): Promise<{ id: string; number: string }> {
  const r = await post(ctx, { date: j.date, description: `${j.number} taken out: ${why}`, source: 'reversal', sourceId: j.id, lines: await opposite(ctx, j.id) });
  if (j.reversed_by) await reverse(ctx, j.reversed_by, (await one<{ date: Day }>(ctx, 'select date from journals where org_id = $1 and id = $2', [ctx.org.id, j.reversed_by])).date, `the entry it ended, ${j.number}, has been taken out`);
  return r;
}
/**
 * A bill can arrive while the month it was accrued in is still open. The bill then posts to that month, so the
 * accrual and its reversal are both undone. Otherwise the cost would count twice in one month and be missing from the next.
 */
export async function withdrawAccruals(ctx: Ctx, bill: { supplierId: string; ref: string; date: Day; lines: { accountId: string; description: string }[] }): Promise<string[]> {
  const p = await periodFor(ctx, bill.date);
  const held = await ctx.db.q<{ id: string; number: string; date: Day; reversed_by: string | null; account_id: string; description: string }>(
    `select j.id, j.number, j.date, j.reversed_by, l.account_id, l.description from journals j join journal_lines l on l.journal_id = j.id
     where j.org_id = $1 and j.source = 'accrual' and j.status = 'posted' and j.period_id = $2 and l.supplier_id = $3 and l.debit > 0 and not ${TAKEN_OUT} order by j.number, l.line_no`, [ctx.org.id, p.id, bill.supplierId]);
  const out: string[] = [];
  for (const a of held) {
    const kind = kindOf(a.description.slice(a.description.indexOf(': ') + 2));
    if (!a.description.includes(bill.ref) && !bill.lines.some((l) => l.accountId === a.account_id && kindOf(l.description) === kind)) continue;
    await takeOut(ctx, a, 'the bill it stood in for has arrived');
    await audit(ctx, 'journal', a.id, 'withdrawn', `${a.number} taken out because ${bill.ref} has arrived`);
    out.push(a.number);
  }
  return out;
}
/** The date doesn't matter for one that comes out by itself the month after: both halves go, each on its own day. */
export async function reverseManual(ctx: Ctx, id: string, date: Day, reason: string) {
  need(ctx, 'journal.approve');
  if (!reason.trim()) throw new UserError('Give a reason for the reversal.');
  return inTx(ctx, async (c) => {
    const j = await one(c, `select j.*, ${TAKEN_OUT} as taken_out, p.name as period, p.status as period_status from journals j join periods p on p.id = j.period_id where j.org_id = $1 and j.id = $2 for update of j`, [c.org.id, id]);
    if (!['manual', 'accrual', 'import_vat'].includes(j.source)) throw new UserError('This journal came from another document. Correct that document instead, so the ledgers stay in step.');
    if (j.taken_out) throw new UserError(`${j.number} has already been reversed.`);
    // Once its own month is closed there is nothing left to correct, because the entry in the month after has cancelled it.
    if (j.reversed_by && j.period_status !== 'open') throw new UserError(`${j.period} is closed, and ${j.number} came out again in the month after, so there is nothing left to reverse.`);
    const r = j.reversed_by ? await takeOut(c, j, reason.trim()) : await reverse(c, id, date, reason);
    await audit(c, 'journal', id, 'reversed', `${j.number} ${j.reversed_by ? 'and the entry that ended it were taken out' : 'reversed'} by ${r.number}: ${reason}`);
    return r;
  });
}

// Balances ------------------------------------------------------------------------------------
/** A balance the way people say it: what is owed, earned or held counts as a plain number, whichever side of the ledger it sits on. */
export const natural = (a: { type: string }, amount: number): number => (['liability', 'equity', 'income'].includes(a.type) ? -amount : amount) || 0;

export interface Balance extends Account { balance: number }
/** Debit-positive balances at a date. Income and expense are for the financial year containing the date; earlier years sit in retained earnings. */
export async function trialBalance(ctx: Ctx, at: Day): Promise<Balance[]> {
  const start = fyStart(fyOf(at, ctx.org.year_start_month), ctx.org.year_start_month);
  const rows = await ctx.db.q<Balance>(
    `select a.*, coalesce(sum(d.debit - d.credit) filter (where a.type in ('asset','liability','equity') or d.date >= $3), 0) as balance
     from accounts a left join ledger_days d on d.org_id = a.org_id and d.account_id = a.id and d.date <= $2 where a.org_id = $1 group by a.id order by a.code`, [ctx.org.id, at, start]);
  const [{ prior }] = await ctx.db.q<{ prior: number }>("select coalesce(sum(amount),0) as prior from ledger_totals where org_id = $1 and account_type in ('income','expense') and date < $2", [ctx.org.id, start]);
  const re = rows.find((r) => r.control === 'retained');
  if (re) re.balance += prior;
  return rows;
}
export const balanceOf = async (ctx: Ctx, accountId: string, at: Day): Promise<number> =>
  (await ctx.db.q<{ b: number }>('select coalesce(sum(debit - credit),0) as b from ledger_days where org_id = $1 and account_id = $2 and date <= $3', [ctx.org.id, accountId, at]))[0].b;

/** Income and expense by account between two dates. Income is positive and expenses are positive. */
export async function activity(ctx: Ctx, from: Day, to: Day, departmentId?: string | null): Promise<(Account & { amount: number })[]> {
  return ctx.db.q(
    `select a.*, coalesce(sum(case when a.type = 'income' then d.credit - d.debit else d.debit - d.credit end), 0) as amount
     from accounts a left join ledger_days d on d.org_id = a.org_id and d.account_id = a.id and d.date between $2 and $3 and ($4::uuid is null or d.department_id = $4)
     where a.org_id = $1 and a.type in ('income','expense') group by a.id order by a.code`, [ctx.org.id, from, to, departmentId ?? null]);
}

export interface Statement { rows: { line: FsLine; label: string; amount: number; accounts: { id: string; code: string; name: string; amount: number }[] }[]; turnover: number; gross: number; operating: number; beforeTax: number; afterTax: number }
/** Profit and loss. Amounts are signed by their effect on profit: income positive, costs negative. */
export function profitAndLoss(acts: (Account & { amount: number })[]): Statement {
  const rows = (Object.keys(FS) as FsLine[]).filter((k) => FS[k].side === 'pl').map((line) => {
    const as = acts.filter((a) => a.fs_line === line && a.amount !== 0).map((a) => ({ id: a.id, code: a.code, name: a.name, amount: a.type === 'income' ? a.amount : -a.amount }));
    return { line, label: FS[line].label, amount: sum(as, (a) => a.amount), accounts: as };
  });
  const v = (l: FsLine) => rows.find((r) => r.line === l)!.amount;
  const turnover = v('turnover'), gross = turnover + v('cost_of_sales');
  const operating = gross + v('other_income') + v('staff_costs') + v('premises') + v('it') + v('admin') + v('depreciation');
  return { rows, turnover, gross, operating, beforeTax: operating, afterTax: operating + v('tax') };
}
export interface BalanceSheet { rows: { line: FsLine; label: string; amount: number; accounts: { id: string; code: string; name: string; amount: number }[] }[]; netAssets: number; equity: number; profit: number; balances: boolean }
export async function balanceSheet(ctx: Ctx, at: Day): Promise<BalanceSheet> {
  const tb = await trialBalance(ctx, at);
  const profit = -sum(tb.filter((a) => a.type === 'income' || a.type === 'expense'), (a) => a.balance);
  const rows = (Object.keys(FS) as FsLine[]).filter((k) => FS[k].side === 'bs').map((line) => {
    const sign = line === 'equity' ? -1 : 1;
    const as = tb.filter((a) => a.fs_line === line && a.balance !== 0).map((a) => ({ id: a.id, code: a.code, name: a.name, amount: sign * a.balance }));
    if (line === 'equity') as.push({ id: '', code: '', name: 'Profit for the year to date', amount: profit });
    return { line, label: FS[line].label, amount: sum(as, (a) => a.amount), accounts: as };
  });
  const equity = rows.find((r) => r.line === 'equity')!.amount;
  const netAssets = sum(rows.filter((r) => r.line !== 'equity'), (r) => r.amount);
  return { rows, netAssets, equity, profit, balances: netAssets === equity };
}

export function yearOf(ctx: Ctx, d: Day) {
  const m = ctx.org.year_start_month, fy = fyOf(d, m), start = fyStart(fy, m);
  return { fy, start, end: addDays(addMonths(start, 12), -1), label: fyLabel(fy, m) };
}
