import { createHash } from 'node:crypto';
import { Ctx, UserError, asSystem, hasModule, inTx, need } from '../context';
import { audit, maybe, nextNumber, one } from '../core';
import { bringIn } from './advance';
import { switchOn } from './currencies';
import { type Account, DIRECTORS, FS, FsLine, accounts, control, isDirectors, post, periodFor, treatmentOf, trialBalance, typeOf } from './ledger';
import { tokens } from './coding';
import { controlChecks } from './close';
import { opened, stockAccount } from './stock';
import { costVatRate } from './tax-codes';
import { store } from './documents';
import { addDays, Day, dayOf, isDay, parseDate, showDate } from '@/lib/dates';
import { parseCsv } from '@/lib/csv';
import { xlsx } from '@/lib/xlsx';
import { HOME, amountIn, isCurrency, nameOf, rateFrom } from '@/lib/currency';
import { lineTotal, money, parseMoney, qtyText, sum } from '@/lib/money';
import { listed } from '@/lib/words';

/**
 * Closing balances are only part of a move. These files also carry what is still open: part-delivered orders,
 * unpaid invoices, money not yet allocated, items the bank has not cleared, costs paid in advance, contracts and assets.
 */
export const FILES = {
  trial_balance: { name: 'Trial balance', need: ['code', 'name'], use: 'code, name, debit, credit (or balance)', more: 'currency, balance_in_currency', required: true },
  suppliers: { name: 'Suppliers', need: ['name'], use: 'name, email, address, vat_number, terms_days, sort_code, account_number', more: 'currency, abroad, iban, bic' },
  customers: { name: 'Customers', need: ['name'], use: 'name, email, address, terms_days', more: 'currency, abroad' },
  open_ap: { name: 'Unpaid supplier items', need: ['supplier', 'reference', 'date', 'amount'], use: 'supplier, reference, date, due_date, amount, type (invoice, credit or payment)', more: 'currency, amount_in_currency' },
  open_ar: { name: 'Unpaid customer items', need: ['customer', 'reference', 'date', 'amount'], use: 'customer, reference, date, due_date, amount, type (invoice, credit or receipt)', more: 'currency, amount_in_currency' },
  open_orders: { name: 'Open purchase orders', need: ['order', 'supplier', 'description', 'ordered', 'received', 'invoiced', 'unit_price', 'account'], use: 'order, date, supplier, department, description, ordered, received, invoiced, unit_price, account, vat_rate', more: 'currency, unit_price_in_currency' },
  uncleared: { name: 'Items the bank has not cleared', need: ['account', 'date', 'reference', 'amount'], use: 'account, date, reference, amount (payments negative)', more: 'currency, amount_in_currency' },
  assets: { name: 'Fixed assets', need: ['name', 'account', 'acquired', 'cost', 'depreciation', 'life_months'], use: 'name, account, acquired, cost, depreciation, life_months, location, serial' },
  stock: { name: 'Items in stock', need: ['code', 'name', 'quantity', 'cost'], use: 'code, name, quantity, cost (of all of them, not each), unit, supplier, reorder_at, reorder_quantity, selling_price' },
  advance: { name: 'Paid in advance', need: ['description', 'account', 'end', 'amount'], use: 'description, party, account, end, amount (what is left at the closing date)' },
  contracts: { name: 'Contracts', need: ['title', 'supplier', 'start', 'end', 'annual_value'], use: 'title, supplier, start, end, notice_days, annual_value, auto_renews, licences_bought, licences_used', more: 'currency, annual_value_in_currency' },
  history: { name: 'Past transactions', need: ['date', 'reference', 'account', 'amount'], use: 'date, reference, account, party, description, amount' },
} as const;
export type FileKind = keyof typeof FILES;
type Row = Record<string, string>;
export interface MigrationCheck { key: string; title: string; state: 'pass' | 'fail' | 'note'; detail: string; rows?: string[] }
export interface MigrationReport { at: string; passed: boolean; fingerprint: string; checks: MigrationCheck[]; compared: { code: string; name: string; source: number; result: number }[]; loaded: { what: string; count: number; value: number | null }[] }
export interface Project { id: string; name: string; source_system: string; cutover: Day; status: 'preparing' | 'rehearsed' | 'committed'; mapping: Record<string, string>; last_report: MigrationReport | null; rehearsals: number; committed_at: string | null }

export async function createProject(ctx: Ctx, p: { name: string; source: string; cutover: Day }): Promise<string> {
  need(ctx, 'migration.run');
  if (!p.source.trim()) throw new UserError('Say which system you are moving from.');
  if (!isDay(p.cutover) || p.cutover > ctx.today) throw new UserError('Choose the date of the closing balances, today or earlier.');
  return inTx(ctx, async (c) => {
    // Books that were set up before there was stock get its account now, so that a balance can be put there.
    if (hasModule(c.org, 'stock')) await stockAccount(c, 'stock');
    const [r] = await c.db.q('insert into migrations_in (org_id, name, source_system, cutover, created_by) values ($1,$2,$3,$4,$5) returning id', [c.org.id, p.name.trim() || `Move from ${p.source.trim()}`, p.source.trim(), p.cutover, c.userId]);
    await audit(c, 'migration', r.id, 'created', `Move from ${p.source.trim()} started, with balances at ${showDate(p.cutover)}`);
    return r.id as string;
  });
}
const project = (ctx: Ctx, id: string, lock = false) => one<Project>(ctx, `select * from migrations_in where org_id = $1 and id = $2${lock ? ' for update' : ''}`, [ctx.org.id, id]);
const ALIAS: Record<string, string> = { account_code: 'code', nominal_code: 'code', nominal: 'code', account_name: 'name', invoice_number: 'reference', invoice_no: 'reference', ref: 'reference', invoice_date: 'date', due: 'due_date', outstanding: 'amount', balance_due: 'amount', order_number: 'order', po_number: 'order', order_no: 'order', qty_ordered: 'ordered', qty_received: 'received', qty_invoiced: 'invoiced', price: 'unit_price', currency_code: 'currency', foreign_amount: 'amount_in_currency', currency_amount: 'amount_in_currency', original_amount: 'amount_in_currency', start_date: 'start', end_date: 'end', last_day: 'end', accumulated_depreciation: 'depreciation', purchase_date: 'acquired', supplier_name: 'supplier', customer_name: 'customer', notice: 'notice_days', vat_no: 'vat_number', payment_terms: 'terms_days', item_code: 'code', sku: 'code', item_name: 'name', qty: 'quantity', on_hand: 'quantity', quantity_on_hand: 'quantity', total_cost: 'cost', stock_value: 'cost', reorder_level: 'reorder_at', sale_price: 'selling_price' };

const rowsOf = (csv: string): Row[] => parseCsv(csv).map((r) => { const out: Row = {}; for (const [k, v] of Object.entries(r)) { const to = ALIAS[k] ?? k; if (!(to in out) || !out[to]) out[to] = v; } return out; });
const has = (kind: FileKind, cols: Row): boolean => FILES[kind].need.every((n) => n in cols) && (kind !== 'trial_balance' || 'balance' in cols || ('debit' in cols && 'credit' in cols));
const OWED = '(unpaid|open|outstanding|aged|invoices?|items?)', HINTS: [RegExp, FileKind][] = [
  [/\btrial|\btb\b|\bnominal/i, 'trial_balance'], [/\bprepa|\bin advance\b|\bdeferred\b/i, 'advance'], [/histor|transactions?\b|archive|\bpast\b/i, 'history'], [/unclear|unpresent|not cleared|reconcil/i, 'uncleared'], [/\bstock\b|\binventory\b/i, 'stock'], [/\bassets?\b/i, 'assets'], [/contract|agreement/i, 'contracts'], [/\borders?\b/i, 'open_orders'],
  [new RegExp(`${OWED}.*(supplier|creditor|payable|purchase)|(supplier|creditor|payable|purchase).*${OWED}|\\b${OWED} ap\\b`, 'i'), 'open_ap'], [new RegExp(`${OWED}.*(customer|debtor|receivable|sales)|(customer|debtor|receivable|sales).*${OWED}|\\b${OWED} ar\\b`, 'i'), 'open_ar'],
  [/supplier|creditor|vendor/i, 'suppliers'], [/customer|debtor|client/i, 'customers'],
];
/** Works out what a file holds from its columns, and from its name where two kinds look alike. Null means a person has to say. */
export function recognise(filename: string, csv: string): FileKind | null {
  const cols = rowsOf(csv.split(/\r?\n/).slice(0, 40).join('\n'))[0];
  if (!cols) return null;
  const name = filename.replace(/\.[^.]*$/, '').replace(/[^A-Za-z0-9]+/g, ' '), fits = (Object.keys(FILES) as FileKind[]).filter((k) => has(k, cols)), hint = HINTS.find(([re, k]) => fits.includes(k) && re.test(name));
  if (hint) return hint[1];
  if (fits.includes('trial_balance') && 'debit' in cols) return 'trial_balance';
  // Only the columns are left to go on. The more of them a kind needs, the surer the match.
  const most = Math.max(...fits.map((k) => FILES[k].need.length)), best = fits.filter((k) => FILES[k].need.length === most);
  if (best.length === 1 && most > 2) return best[0];
  const owed = best.find((k) => k === 'open_ap' || k === 'open_ar');
  if (owed) return owed;
  if (best.includes('history')) return 'party' in cols || 'description' in cols ? 'history' : null;
  return best.includes('suppliers') && ('sort_code' in cols || 'account_number' in cols) ? 'suppliers' : null;
}
/** Every column a file can have, for an empty copy to fill in. The ones for other currencies are only there for somebody who uses them. */
export const headings = (kind: FileKind, abroad = false): string[] => { const f = FILES[kind], cols = (x: string) => x.replace(/\([^)]*\)/g, '').split(',').map((y) => y.trim()); return [...(kind === 'trial_balance' ? ['code', 'name', 'debit', 'credit'] : cols(f.use)), ...(abroad && 'more' in f ? cols(f.more) : [])]; };

export const addFile = (ctx: Ctx, id: string, kind: FileKind, filename: string, csv: string): Promise<number> => addRows(ctx, id, kind, filename, rowsOf(csv));
/** Keeps the rows of one kind for a move, in place of any it had. They come from a file, or straight from the system that is being left. */
export async function addRows(ctx: Ctx, id: string, kind: FileKind, filename: string, rows: Row[]): Promise<number> {
  need(ctx, 'migration.run');
  const def = FILES[kind];
  if (!def) throw new UserError('Choose what the file contains.');
  if (!rows.length) throw new UserError(`${filename} has no rows in it.`);
  if (rows.length > 200_000) throw new UserError('Split files with more than 200,000 rows.');
  const missing = def.need.filter((n) => !(n in rows[0]));
  if (kind === 'trial_balance' && !('balance' in rows[0]) && !('debit' in rows[0] && 'credit' in rows[0])) missing.push('debit and credit' as never);
  if (missing.length) throw new UserError(`${filename} needs a column called ${missing.join(', ')}. The columns for ${def.name.toLowerCase()} are: ${def.use}.`);
  await inTx(ctx, async (c) => {
    const m = await project(c, id, true);
    if (m.status === 'committed') throw new UserError('This move is finished, so its files can\'t be changed.');
    await c.db.q('insert into migration_files (org_id, migration_id, kind, filename, rows) values ($1,$2,$3,$4,$5) on conflict (migration_id, kind) do update set filename = excluded.filename, rows = excluded.rows, uploaded_at = nb_now()', [c.org.id, id, kind, filename, JSON.stringify(rows)]);
    if (kind === 'trial_balance') { const s = await suggestMapping(c, rows); await c.db.q('update migrations_in set mapping = $2 where id = $1', [id, JSON.stringify({ ...s, ...Object.fromEntries(Object.entries(m.mapping).filter(([k, v]) => v && k in s)) })]); }
    await settle(c, id);
    await audit(c, 'migration', id, 'file_added', `${def.name}: ${rows.length} row${rows.length === 1 ? '' : 's'} from ${filename}`);
  });
  return rows.length;
}
/** Takes away the rows of one kind, when the system that is being left turns out to have none. */
export async function dropRows(ctx: Ctx, id: string, kind: FileKind): Promise<void> {
  need(ctx, 'migration.run');
  await inTx(ctx, async (c) => {
    const m = await project(c, id, true);
    if (m.status === 'committed') throw new UserError('This move is finished, so its files can\'t be changed.');
    const gone = await c.db.q('delete from migration_files where org_id = $1 and migration_id = $2 and kind = $3 returning filename', [c.org.id, id, kind]);
    if (!gone.length) return;
    await settle(c, id);
    await audit(c, 'migration', id, 'file_removed', `${FILES[kind].name}: taken away, because there are none`);
  });
}
/** The rows of one kind as a file, to look through, put right and add again. */
export async function fileOf(ctx: Ctx, id: string, kind: FileKind): Promise<{ name: string; rows: string[][] } | null> {
  need(ctx, 'migration.run');
  const f = (await files(ctx, id))[kind];
  if (!f) return null;
  const cols = [...new Set([...headings(kind), ...f.rows.flatMap((r) => Object.keys(r))])];
  return { name: `${FILES[kind].name}.csv`, rows: [cols, ...f.rows.map((r) => cols.map((k) => r[k] ?? ''))] };
}
type Files = Partial<Record<FileKind, { filename: string; rows: Row[] }>>;
export async function files(ctx: Ctx, id: string): Promise<Files> {
  return Object.fromEntries((await ctx.db.q('select kind, filename, rows from migration_files where org_id = $1 and migration_id = $2 order by kind', [ctx.org.id, id])).map((f) => [f.kind, { filename: f.filename, rows: f.rows }]));
}

/** Words that make something with "computer" or "machinery" in its name a running cost and not the thing itself. */
const COST = String.raw`(?!.*\b(hire|rental|repairs?|maintenance|running|insurance|support|costs?|expenses?|consumables?|software)\b)`, thing = (words: string) => new RegExp(String.raw`^${COST}.*\b(${words})\b`, 'i');
/** What other systems usually call an account, and ours. The first that fits both the name and the side of the balance is suggested. */
const KNOWN: [RegExp, string][] = [
  [/^(trade )?debtors?( (control|ledger).*)?$|\b(trade|accounts) receivables?\b|\bsales ledger\b/i, '1100'], [/\b(goods received|grni|received not invoiced)\b/i, '2110'], [/^(trade )?creditors?( (control|ledger).*)?$|\b(trade|accounts) payables?\b|\bpurchase ledger\b/i, '2100'],
  [/\b(sales|output) (tax|vat)\b/i, '2200'], [/\b(purchase|input) (tax|vat)\b/i, '2201'], [/\bvat\b|\bvalue added/i, '2202'],
  [/\bemployer.*\b(ni|nic|n\.i|national insurance)\b|\b(ni|nic|national insurance)\b.*\bemployer/i, '6010'], [/\bpensions?\b/i, '6020'], [/\bpensions?\b/i, '2220'], [/\b(paye|p\.a\.y\.e|national insurance|nic)\b/i, '2210'], [/\bwages\b/i, '2230'], [/\bcorporation tax\b/i, '2240'], [/\bcorporation tax\b/i, '9000'],
  [DIRECTORS, '2250'], [/\bdeferred tax/i, '2400'], [/\bdeferred tax/i, '9010'], [/^dividends?( paid| declared| voted)?$/i, '3050'],
  [/\bsavings?\b|\b(reserve|deposit) account\b/i, '1210'], [/\b(current|business) account\b|\bbank\b(?!.*(loan|charge|fee|interest))/i, '1200'], [/^(?!.*\bdirector).*\bloans?\b/i, '2300'],
  [/\bretained|profit and loss (account|reserve)|\breserves?\b|\bbrought forward\b/i, '3100'], [/\bshares?\b/i, '3000'], [/\bsuspense\b/i, '2900'], [/^(?!.*\b(cost|written|write|adjust\w*|movement|change)\b).*\b(stocks?|inventory)\b/i, '1000'], [/\bprepa(y|id)|\bpaid in advance\b/i, '1150'], [/\baccruals?\b/i, '2120'], [/\bdeferred (income|revenue)|\breceived in advance\b/i, '2130'],
  [/^(sales|turnover|revenue)\b/i, '4000'], [/\b(other|sundry|misc\w*) (income|revenue|sales)\b/i, '4900'], [/\binterest (received|receivable|income|earned)\b|\bbank interest\b/i, '4910'], [/\binterest (paid|payable|on)\b|\b(loan|mortgage|hire purchase|bank|overdraft) interest\b/i, '7510'],
  [/^(purchases|materials?|cost of (goods|sales))\b/i, '5000'], [/\bsub-?contract/i, '5010'], [/\b(equipment|plant|tools?|machinery) hire\b/i, '5020'],
  [/^(?!.*\bdirect\b).*\b(wages|salar\w+|payroll|remuneration)\b/i, '6000'], [/\brecruit/i, '6030'], [/\btraining\b/i, '6040'], [/\bagency (staff|workers?|labour)\b/i, '6050'],
  [/\brent\b/i, '7000'], [/\b(business|general) rates\b|^rates\b/i, '7010'], [/\b(electricity|gas|heat\w*|lighting|energy|utilities)\b|^light\b/i, '7020'], [/^((building|property|premises) )?(repairs?|maintenance)( (and|&) (maintenance|renewals|repairs))?$/i, '7030'], [/\bcleaning\b/i, '7040'],
  [/\bsoftware\b/i, '7110'], [/\b(tele)?phones?\b|\bmobiles?\b|\bbroadband\b|\binternet\b/i, '7120'], [/^(?!.*\bentertain).*\b(travel\w*|mileage|subsistence)\b/i, '7200'], [/^(?!.*\b(staff|travel)).*\bentertain/i, '7210'],
  [/^(?!.*\bnational\b).*\binsurance\b/i, '7320'], [/\b(audit|accountan\w+|book-?keeping)\b/i, '7310'], [/\b(legal|professional|solicitors?)\b/i, '7300'], [/\b(advertis\w+|marketing)\b/i, '7400'], [/\b(bank|card|merchant) (charge|fee)s?\b/i, '7500'], [/\b(stationery|printing|postage)\b|\boffice (supplies|costs|expenses)\b/i, '7600'],
  [/\bbad debts?\b/i, '7700'], [/\b(fines?|penalt\w+)\b/i, '7710'], [/^(?!.*\bpolitical).*\b(charit\w+|donations?)\b/i, '7720'], [/\bdepreciation\b/i, '8000'],
  ...([['leasehold', '0010', '0011'], ['computers?|it equipment', '0020', '0021'], ['furniture|fixtures|fittings', '0030', '0031'], ['plant|machinery', '0040', '0041']] as const).flatMap(([words, cost, dep]): [RegExp, string][] => [[thing(words), cost], [thing(words), dep]]),
];
/** The side a balance is normally on: 1 for a debit, -1 for a credit, and 0 where it could be either. */
const side = (a: Pick<Account, 'type' | 'name' | 'control' | 'heading'>): number =>
  ['bank', 'ar', 'ap', 'vat_out', 'vat_in', 'vat_hmrc', 'suspense', 'retained', 'disposal'].includes(a.control ?? '') || isDirectors(a) ? 0 : a.type === 'expense' || a.heading === 'dividends' || (a.type === 'asset' && !/depreciation/i.test(a.name)) ? 1 : -1;
/** Shared words over all the words in either name, so that "Sales" is never taken for "VAT on sales". */
function alike(a: string, b: string): number {
  const x = tokens(a), y = tokens(b), both = [...x].filter((w) => y.has(w)).length;
  return both ? both / (x.size + y.size - both) : 0;
}
/**
 * A suggestion for every old code: the same code and a similar name, then the usual names, then the closest name.
 * An account whose balance would be on the wrong side is never suggested, because a cost taken for a debt still adds up.
 * Nor are two old bank accounts suggested for one of ours, because then neither could be reconciled.
 */
export async function suggestMapping(ctx: Ctx, tb: Row[]): Promise<Record<string, string>> {
  const mine = await accounts(ctx, 'and active'), out: Record<string, string> = {}, banks = new Set<string>();
  for (const r of tb) {
    const balance = 'debit' in r ? (parseMoney(r.debit) ?? 0) - (parseMoney(r.credit) ?? 0) : parseMoney(r.balance ?? '') ?? 0, name = r.name ?? '';
    const close = mine.map((a) => ({ a, s: alike(a.name, name) })).filter((x) => x.s >= 0.6).sort((x, y) => y.s - x.s).map((x) => x.a);
    const tried = [mine.find((a) => a.code === r.code && alike(a.name, name) >= 0.5), mine.find((a) => a.name.toLowerCase() === name.toLowerCase()), ...KNOWN.filter(([re]) => re.test(name)).map(([, code]) => mine.find((a) => a.code === code)), ...close];
    const to = tried.find((a) => a && side(a) * balance >= 0 && !banks.has(a.code));
    if (to?.control === 'bank') banks.add(to.code);
    out[r.code] = to?.code ?? '';
  }
  return out;
}
export async function saveMapping(ctx: Ctx, id: string, mapping: Record<string, string>): Promise<void> {
  need(ctx, 'migration.run');
  await inTx(ctx, async (c) => {
    const m = await project(c, id, true);
    if (m.status === 'committed') throw new UserError('This move is finished.');
    const codes = new Set((await accounts(c)).map((a) => a.code));
    for (const v of Object.values(mapping)) if (v && !codes.has(v) && !(v.startsWith('new:') && v.slice(4) in FS)) throw new UserError(`There is no account ${v}.`);
    await c.db.q('update migrations_in set mapping = $2 where id = $1', [id, JSON.stringify({ ...m.mapping, ...mapping })]);
    await settle(c, id);
    await audit(c, 'migration', id, 'mapped', 'Account mapping changed');
  });
}

// Reading ----------------------------------------------------------------------------------------

/** What something is in its own currency, beside its pounds. */
interface Abroad { currency: string; own: number }
interface Tb { code: string; name: string; balance: number; fx: Abroad | null }
interface Item { party: string; ref: string; date: Day; due: Day | null; amount: number; type: 'invoice' | 'credit' | 'cash'; fx: Abroad | null }
interface Order { order: string; date: Day; supplier: string; department: string; description: string; ordered: number; received: number; invoiced: number; price: number; account: string; tax: string; fx: Abroad | null }
class Reader {
  bad: string[] = [];
  constructor(private what: string) {}
  private fail(i: number, why: string) { this.bad.push(`${this.what}, row ${i + 2}: ${why}`); }
  money(i: number, r: Row, k: string, blank: number | null = null): number { const v = !r[k] && blank !== null ? blank : parseMoney(r[k] ?? ''); if (v === null) { this.fail(i, `${k} "${r[k] ?? ''}" is not an amount`); return 0; } return v; }
  currency(i: number, r: Row): string { const c = (r.currency ?? '').trim().toUpperCase() || HOME; if (!isCurrency(c)) { this.fail(i, `currency "${r.currency}" is not one NewBooks can keep`); return HOME; } return c; }
  /** The same amount in the row's own currency. It has to be there, because the rate it was entered at can't be guessed. */
  own(i: number, r: Row, k: string, pounds: number): Abroad | null {
    const currency = this.currency(i, r), col = `${k}_in_currency`;
    if (currency === HOME) return null;
    const own = amountIn(r[col] ?? '', currency);
    if (own === null) { this.fail(i, `${col} "${r[col] ?? ''}" is not an amount in ${nameOf(currency)}`); return null; }
    if (Math.sign(own) !== Math.sign(pounds)) { this.fail(i, own && pounds ? `${k} and ${col} point different ways` : `${own ? k : col} is nothing and the other isn't`); return null; }
    return { currency, own };
  }
  num(i: number, r: Row, k: string, blank = 0): number { if (!r[k]) return blank; const v = Number(r[k].replace(/,/g, '')); if (!Number.isFinite(v) || v < 0) { this.fail(i, `${k} "${r[k]}" is not a number`); return blank; } return v; }
  date(i: number, r: Row, k: string, or?: Day): Day { if (!r[k] && or) return or; const d = parseDate(r[k] ?? ''); if (!d) { this.fail(i, `${k} "${r[k] ?? ''}" is not a date`); return '2000-01-01'; } return d; }
  text(i: number, r: Row, k: string): string { if (!r[k]?.trim()) this.fail(i, `${k} is empty`); return (r[k] ?? '').trim(); }
}
const VAT: Record<string, string> = { '20': 'S', '5': 'R', '0': 'Z', S: 'S', R: 'R', Z: 'Z', E: 'E', O: 'O', '': 'S' };
function read(f: Partial<Record<FileKind, { rows: Row[] }>>, cutover: Day) {
  const bad: string[] = [];
  const each = <T>(kind: FileKind, fn: (r: Row, i: number, x: Reader) => T): T[] => { const x = new Reader(FILES[kind].name); const out = (f[kind]?.rows ?? []).map((r, i) => fn(r, i, x)); bad.push(...x.bad); return out; };
  const size = (a: Abroad | null): Abroad | null => a && { ...a, own: Math.abs(a.own) };
  const where = (r: Row, i: number, x: Reader, what: string): 'services' | 'goods' | null => { const v = (r.abroad ?? '').trim().toLowerCase(); if (v === 'services' || v === 'goods') return v; if (v && !/^(no|n|false)$/.test(v)) x.bad.push(`${what}, row ${i + 2}: abroad "${r.abroad}" should be services or goods`); return null; };
  const items = (kind: 'open_ap' | 'open_ar', party: string): Item[] => each(kind, (r, i, x) => {
    const raw = x.money(i, r, 'amount'), t = (r.type ?? '').toLowerCase();
    const type = /pay|receipt|cash/.test(t) ? 'cash' as const : /credit/.test(t) || (raw < 0 && !t) ? 'credit' as const : 'invoice' as const;
    return { party: x.text(i, r, party), ref: x.text(i, r, 'reference'), date: x.date(i, r, 'date'), due: r.due_date ? x.date(i, r, 'due_date') : null, amount: Math.abs(raw), type, fx: size(x.own(i, r, 'amount', raw)) };
  }).filter((a) => a.amount !== 0);
  return {
    bad,
    tb: each('trial_balance', (r, i, x): Tb => { const balance = 'debit' in r ? x.money(i, r, 'debit', 0) - x.money(i, r, 'credit', 0) : x.money(i, r, 'balance', 0); return { code: x.text(i, r, 'code'), name: r.name ?? '', balance, fx: r.balance_in_currency || balance ? x.own(i, r, 'balance', balance) : null }; }),
    suppliers: each('suppliers', (r, i, x) => ({ name: x.text(i, r, 'name'), email: r.email || null, address: r.address || null, vat: r.vat_number || null, terms: x.num(i, r, 'terms_days', 30), sort: (r.sort_code ?? '').replace(/\D/g, '') || null, bank: (r.account_number ?? '').replace(/\D/g, '') || null, currency: r.currency ? x.currency(i, r) : null, abroad: where(r, i, x, 'Suppliers'), iban: (r.iban ?? '').replace(/\s/g, '').toUpperCase() || null, bic: (r.bic ?? '').replace(/\s/g, '').toUpperCase() || null })),
    customers: each('customers', (r, i, x) => ({ name: x.text(i, r, 'name'), email: r.email || null, address: r.address || null, terms: x.num(i, r, 'terms_days', 30), currency: r.currency ? x.currency(i, r) : null, abroad: where(r, i, x, 'Customers') })),
    ap: items('open_ap', 'supplier'), ar: items('open_ar', 'customer'),
    orders: each('open_orders', (r, i, x): Order => { const tax = VAT[(r.vat_rate ?? '').replace(/%/g, '').trim().toUpperCase()]; if (!tax) x.bad.push(`Open purchase orders, row ${i + 2}: VAT rate "${r.vat_rate}" is not one NewBooks knows`); const price = x.money(i, r, 'unit_price'); return { order: x.text(i, r, 'order'), date: x.date(i, r, 'date', cutover), supplier: x.text(i, r, 'supplier'), department: r.department ?? '', description: x.text(i, r, 'description'), ordered: x.num(i, r, 'ordered'), received: x.num(i, r, 'received'), invoiced: x.num(i, r, 'invoiced'), price, account: x.text(i, r, 'account'), tax: tax ?? 'S', fx: x.own(i, r, 'unit_price', price) }; }),
    uncleared: each('uncleared', (r, i, x) => { const amount = x.money(i, r, 'amount'); return { account: x.text(i, r, 'account'), date: x.date(i, r, 'date'), ref: x.text(i, r, 'reference'), amount, fx: x.own(i, r, 'amount', amount) }; }),
    assets: each('assets', (r, i, x) => ({ name: x.text(i, r, 'name'), account: x.text(i, r, 'account'), acquired: x.date(i, r, 'acquired'), cost: x.money(i, r, 'cost'), dep: Math.abs(x.money(i, r, 'depreciation', 0)), life: x.num(i, r, 'life_months'), location: r.location || null, serial: r.serial || null })),
    stock: each('stock', (r, i, x) => ({ code: x.text(i, r, 'code').toUpperCase(), name: x.text(i, r, 'name'), qty: x.num(i, r, 'quantity'), cost: x.money(i, r, 'cost'), unit: r.unit || 'each', supplier: r.supplier || null, at: r.reorder_at ? x.num(i, r, 'reorder_at') : null, more: r.reorder_quantity ? x.num(i, r, 'reorder_quantity') : null, sells: r.selling_price ? x.money(i, r, 'selling_price') : null })).filter((s) => s.qty || s.cost),
    advance: each('advance', (r, i, x) => ({ description: x.text(i, r, 'description'), party: r.party || r.supplier || r.customer || null, account: x.text(i, r, 'account'), end: x.date(i, r, 'end'), amount: x.money(i, r, 'amount') })),
    contracts: each('contracts', (r, i, x) => { const value = x.money(i, r, 'annual_value'); return { title: x.text(i, r, 'title'), supplier: x.text(i, r, 'supplier'), start: x.date(i, r, 'start'), end: x.date(i, r, 'end'), notice: x.num(i, r, 'notice_days', 30), value, fx: x.own(i, r, 'annual_value', value), renews: /^(y|yes|true|1)$/i.test(r.auto_renews ?? ''), bought: r.licences_bought ? x.num(i, r, 'licences_bought') : null, used: r.licences_used ? x.num(i, r, 'licences_used') : null }; }),
    history: each('history', (r, i, x) => ({ date: x.date(i, r, 'date'), ref: x.text(i, r, 'reference'), account: x.text(i, r, 'account'), party: r.party || null, description: r.description || r.reference, amount: x.money(i, r, 'amount') })),
  };
}
type Data = ReturnType<typeof read>;
/** What is left of an order line once everything both received and invoiced has been taken off. */
const remaining = (o: Order) => { const done = Math.min(o.received, o.invoiced); return { qty: o.ordered - done, received: o.received - done, ahead: o.invoiced - done }; };
const received = (o: Order): number => lineTotal(remaining(o).received, o.price);
const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
const list = (xs: string[]) => [...new Set(xs)];
/** Every currency but pounds that anything in the files is in. */
const others = (d: Data): string[] => list([...[...d.ap, ...d.ar, ...d.orders, ...d.uncleared, ...d.contracts, ...d.tb].flatMap((x) => x.fx?.currency ?? []), ...[...d.suppliers, ...d.customers].flatMap((x) => x.currency ?? [])]).filter((x) => x !== HOME).sort();
/** The currency somebody trades in: what their row says, or else the one that everything still open with them is in. */
const theirs = (p: { name: string; currency: string | null }, open: Item[]): string => { const used = list(open.filter((i) => key(i.party) === key(p.name)).map((i) => i.fx?.currency ?? HOME)); return p.currency ?? (used.length === 1 ? used[0] : HOME); };

/** Every reason the move would not be right, found before anything is loaded. */
export async function inspect(ctx: Ctx, m: Project, from?: Files): Promise<{ data: Data; checks: MigrationCheck[] }> {
  const d = read(from ?? await files(ctx, m.id), m.cutover);
  const out: MigrationCheck[] = [];
  const say = (k: string, title: string, bad: string[], good: string, state: 'fail' | 'note' = 'fail') => out.push({ key: k, title, state: bad.length ? state : 'pass', detail: bad.length ? `${bad.length} to look at.` : good, rows: bad.slice(0, 50) });
  say('read', 'Every row can be read', d.bad, 'All dates, amounts and names were read.');
  if (!d.tb.length) { out.push({ key: 'tb', title: 'Trial balance', state: 'fail', detail: 'Add the closing trial balance to continue.' }); return { data: d, checks: out }; }
  const diff = sum(d.tb, (t) => t.balance);
  out.push({ key: 'tb', title: 'The trial balance balances', state: diff ? 'fail' : 'pass', detail: diff ? `Debits and credits differ by ${money(Math.abs(diff))}.` : `Debits and credits are both ${money(sum(d.tb.filter((t) => t.balance > 0), (t) => t.balance))}.` });
  const dupCodes = d.tb.map((t) => t.code).filter((c, i, a) => a.indexOf(c) !== i);
  say('codes', 'Each account appears once', list(dupCodes).map((c) => `${c} is listed more than once`), `${d.tb.length} accounts.`);
  say('mapped', 'Every balance has a home', d.tb.filter((t) => t.balance && !m.mapping[t.code]).map((t) => `${t.code} ${t.name}, ${money(t.balance)}`), 'Every account with a balance is mapped.');
  const mapped = (codes: string[]) => sum(d.tb.filter((t) => codes.includes(m.mapping[t.code])), (t) => t.balance);
  const agree = (k: string, title: string, ledger: number, detail: number, what: string, file: boolean) => out.push({ key: k, title, state: ledger === detail ? 'pass' : 'fail', detail: ledger === detail ? `Both are ${money(ledger)}.` : file ? `The trial balance says ${money(ledger)} and ${what} add up to ${money(detail)}, a difference of ${money(Math.abs(ledger - detail))}.` : `The trial balance has ${money(ledger)} here, so add the file of ${what}.` });
  const sign = (i: Item) => (i.type === 'invoice' ? i.amount : -i.amount);
  agree('ap', 'Unpaid supplier items agree', -mapped(['2100']), sum(d.ap, sign), 'the unpaid supplier items', !!d.ap.length);
  agree('ar', 'Unpaid customer items agree', mapped(['1100']), sum(d.ar, sign), 'the unpaid customer items', !!d.ar.length);
  agree('grni', 'Goods received not invoiced agree', -mapped(['2110']), sum(d.orders, received), 'open orders', !!d.orders.length);
  // Where stock is kept here, the stock account's balance has to be made of items. Where it isn't, the balance is just a balance.
  const kept = hasModule(ctx.org, 'stock'), [shelf] = kept || d.stock.length ? await ctx.db.q<{ code: string }>("select code from accounts where org_id = $1 and control = 'stock' order by code limit 1", [ctx.org.id]) : [];
  if (shelf && (d.stock.length || mapped([shelf.code]))) {
    if (kept) agree('stock', 'Stock agrees with the items in it', mapped([shelf.code]), sum(d.stock, (x) => x.cost), 'the items in stock', !!d.stock.length);
    else out.push({ key: 'stock', title: 'Stock agrees with the items in it', state: 'fail', detail: 'Stock is switched off here. Switch it on in Settings to bring the items in, or take the file away and keep the balance by hand.' });
    say('items', 'Every item in stock makes sense', [...d.stock.filter((x) => !(x.qty > 0)).map((x) => `${x.code} ${x.name} cost ${money(x.cost)}, and none is held`), ...d.stock.filter((x) => x.qty > 0 && x.cost < 0).map((x) => `${x.code} ${x.name} has a cost below zero`), ...d.stock.filter((x) => (x.at === null) !== (x.more === null)).map((x) => `${x.code} ${x.name} has ${x.at === null ? 'an amount to ask for and no level to ask at' : 'a level to ask at and no amount to ask for'}`)], 'They do.');
  }
  say('ahead', 'No order is invoiced ahead of its delivery', d.orders.filter((o) => remaining(o).ahead > 0).map((o) => `${o.order} ${o.description}: ${qtyText(o.invoiced)} invoiced and ${qtyText(o.received)} received`), 'None are.');
  say('orders', 'Order quantities make sense', d.orders.filter((o) => o.received > o.ordered || o.invoiced > o.ordered || o.ordered <= 0).map((o) => `${o.order} ${o.description}: ${qtyText(o.ordered)} ordered, ${qtyText(o.received)} received, ${qtyText(o.invoiced)} invoiced`), 'They do.');
  say('ordercodes', 'Order accounts are mapped', list(d.orders.filter((o) => !m.mapping[o.account]).map((o) => o.account)).map((c) => `Account ${c}`), 'They are.');
  const mine = async (t: string) => new Set((await ctx.db.q<{ name: string }>(`select name from ${t} where org_id = $1`, [ctx.org.id])).map((r) => key(r.name)));
  const sup = await mine('suppliers'), cus = await mine('customers');
  for (const s of d.suppliers) sup.add(key(s.name)); for (const s of d.customers) cus.add(key(s.name));
  say('suppliers', 'Every supplier is on the list', list([...d.ap.map((a) => a.party), ...d.orders.map((o) => o.supplier), ...d.contracts.map((c) => c.supplier), ...d.stock.flatMap((x) => x.supplier ?? [])].filter((n) => !sup.has(key(n)))), 'They are.');
  say('customers', 'Every customer is on the list', list(d.ar.map((a) => a.party).filter((n) => !cus.has(key(n)))), 'They are.');
  const twice = (xs: string[]) => list(xs.filter((x, i, a) => a.indexOf(x) !== i));
  say('duplicates', 'Nothing appears twice', [...twice(d.suppliers.map((s) => key(s.name))).map((n) => `Supplier ${d.suppliers.find((s) => key(s.name) === n)!.name}`), ...twice(d.customers.map((s) => key(s.name))).map((n) => `Customer ${d.customers.find((s) => key(s.name) === n)!.name}`), ...twice(d.ap.map((a) => `${a.party} ${a.ref} ${a.type}`)), ...twice(d.ar.map((a) => a.ref)).map((r) => `Customer item ${r}`), ...twice(d.stock.map((x) => x.code)).map((r) => `Item of stock ${r}`)], 'No duplicates were found.');
  say('after', 'Nothing is dated after the closing date', [...d.ap, ...d.ar].filter((i) => i.date > m.cutover).map((i) => `${i.party} ${i.ref}, ${showDate(i.date)}`), `Everything is dated by ${showDate(m.cutover)}.`);
  const fixed = await ctx.db.q<{ code: string; name: string; cost: boolean }>("select code, name, coalesce(ct_treatment = 'capital', false) as cost from accounts where org_id = $1 and fs_line = 'fixed_assets' order by code", [ctx.org.id]), capital = fixed.filter((a) => a.cost).map((a) => a.code);
  if (d.assets.length) {
    const by = new Map<string, { cost: number; dep: number }>();
    for (const a of d.assets) { const to = m.mapping[a.account] ?? a.account, v = by.get(to) ?? { cost: 0, dep: 0 }; v.cost += a.cost; v.dep += a.dep; by.set(to, v); }
    const bad: string[] = [];
    for (const [code, v] of by) {
      const dep = String(Number(code) + 1).padStart(4, '0');
      if (!capital.includes(code)) bad.push(`Account ${code} is not a fixed asset cost account`);
      if (mapped([code]) !== v.cost) bad.push(`${code}: the trial balance has ${money(mapped([code]))} and the assets cost ${money(v.cost)}`);
      if (-mapped([dep]) !== v.dep) bad.push(`${dep}: the trial balance has ${money(-mapped([dep]))} and the assets have ${money(v.dep)} of depreciation`);
    }
    for (const a of d.assets) if (a.dep > a.cost || !(a.life > 0) || !(a.cost > 0)) bad.push(`${a.name}: check its cost, depreciation and life`);
    say('assets', 'The asset register agrees', bad, `${d.assets.length} asset${d.assets.length === 1 ? ' agrees' : 's agree'} to the ledger.`);
    const listed = new Set([...by.keys()].flatMap((code) => [code, String(Number(code) + 1).padStart(4, '0')])), rest = fixed.filter((a) => !listed.has(a.code) && mapped([a.code]));
    if (rest.length) out.push({ key: 'unregistered', title: 'Fixed assets that are not in the file', state: 'note', detail: 'The ledger has these and the file of assets doesn\'t, so NewBooks can\'t work out their depreciation. Month end will ask for them until they are on the register.', rows: rest.map((a) => `${a.code} ${a.name}: ${money(Math.abs(mapped([a.code])))}`) });
  } else if (mapped(capital)) out.push({ key: 'assets', title: 'The asset register agrees', state: 'note', detail: `The ledger has ${money(mapped(capital))} of fixed assets and no asset file, so NewBooks can't work out future depreciation.` });
  const kinds = new Map((await accounts(ctx)).map((a) => [a.code, a.type])), typeFor = (code: string) => { const v = m.mapping[code] ?? code; return v.startsWith('new:') ? typeOf(v.slice(4) as FsLine) : kinds.get(v); };
  if (d.advance.length) {
    const bad: string[] = [];
    for (const a of d.advance) {
      if (!['expense', 'income'].includes(typeFor(a.account) ?? '')) bad.push(`${a.description}: ${a.account} isn't a cost or an income account`);
      if (!(a.amount > 0)) bad.push(`${a.description}: what is left has to be more than nothing`);
      if (a.end <= m.cutover) bad.push(`${a.description}: it ended on ${showDate(a.end)}, so nothing should be left`);
    }
    for (const [type, code, ledger] of [['expense', '1150', mapped(['1150'])], ['income', '2130', -mapped(['2130']) || 0]] as const) {
      const listed = sum(d.advance.filter((a) => typeFor(a.account) === type), (a) => a.amount);
      if (ledger !== listed) bad.push(`${code}: the trial balance has ${money(ledger)} and the ${type === 'expense' ? 'costs' : 'income'} in the file come to ${money(listed)}`);
    }
    say('advance', 'What is paid in advance agrees', bad, `${d.advance.length} amount${d.advance.length === 1 ? ' agrees' : 's agree'} to the ledger.`);
  } else if (mapped(['1150']) || mapped(['2130'])) out.push({ key: 'advance', title: 'What is paid in advance agrees', state: 'note', detail: `The ledger has ${[mapped(['1150']) && `${money(mapped(['1150']))} of prepayments`, mapped(['2130']) && `${money(-mapped(['2130']))} of deferred income`].filter(Boolean).join(' and ')}, and no file of what it is for, so NewBooks can't share it over the months it covers.` });
  const held = await ctx.db.q<{ code: string; name: string; currency: string }>('select a.code, b.name, b.currency from bank_accounts b join accounts a on a.id = b.account_id where b.org_id = $1', [ctx.org.id]), banks = held.map((a) => a.code);
  // A balance in dollars can't be worked out from the pounds it was in the old books at, so the old system has to say.
  const wrong = (what: string, code: string, fx: Abroad | null): string[] => {
    const b = held.find((x) => x.code === (m.mapping[code] ?? code));
    if (!b || (fx?.currency ?? HOME) === b.currency) return [];
    return [fx ? `${what} is in ${nameOf(fx.currency)}, and ${b.name} is kept in ${nameOf(b.currency)}` : `${what} needs its amount in ${nameOf(b.currency)} as well, because ${b.name} is kept in them`];
  };
  const more = others(d), numbers = list(d.orders.map((o) => o.order)).filter((n) => new Set(d.orders.filter((o) => o.order === n).map((o) => o.fx?.currency ?? HOME)).size > 1);
  if (more.length || held.some((b) => b.currency !== HOME)) say('currencies', 'Amounts in other currencies make sense', [...d.tb.filter((t) => t.balance).flatMap((t) => wrong(`${t.code} ${t.name}`, t.code, t.fx)), ...d.uncleared.flatMap((u) => wrong(u.ref, u.account, u.fx)), ...numbers.map((n) => `${n} is in more than one currency`)], more.length ? `They do. ${listed(more.map(nameOf)).replace(/^./, (x) => x.toUpperCase())} will be switched on.` : 'They do.');
  say('uncleared', 'Uncleared bank items use a bank account', d.uncleared.filter((u) => !banks.includes(m.mapping[u.account] ?? u.account)).map((u) => `${u.ref} is on ${u.account}`), 'They do.');
  say('contracts', 'Contract dates make sense', d.contracts.filter((c) => c.end <= c.start).map((c) => c.title), 'They do.');
  if (d.suppliers.some((s) => s.bank)) out.push({ key: 'bank', title: 'Supplier bank details', state: 'note', detail: 'Bank details come across unverified. Nothing is paid until someone has checked each one.' });
  return { data: d, checks: out };
}

// Loading ----------------------------------------------------------------------------------------

async function load(ctx: Ctx, m: Project, d: Data): Promise<MigrationReport['loaded']> {
  const sys = asSystem(ctx);
  const [{ n }] = await ctx.db.q<{ n: number }>('select count(*) as n from journals where org_id = $1', [ctx.org.id]);
  if (n) throw new UserError('This organisation already has transactions. Opening balances can only go into an empty ledger, so use a new organisation.');
  const code = new Map((await accounts(ctx)).map((a) => [a.code, a.id]));
  const to = new Map<string, string>();
  for (const t of d.tb) {
    const v = m.mapping[t.code];
    if (!v) continue;
    if (v.startsWith('new:')) {
      const line = v.slice(4) as FsLine;
      if (code.has(t.code)) throw new UserError(`NewBooks already has an account ${t.code}, so ${t.name} can't be added with that code. Map it to an existing account.`);
      const [a] = await ctx.db.q('insert into accounts (org_id, code, name, type, fs_line, ct_treatment) values ($1,$2,$3,$4,$5,$6) returning id', [ctx.org.id, t.code, t.name || t.code, typeOf(line), line, treatmentOf(line)]);
      code.set(t.code, a.id); to.set(t.code, a.id);
    } else to.set(t.code, code.get(v)!);
  }
  const target = (c: string) => to.get(c) ?? code.get(m.mapping[c] ?? c) ?? null;
  await switchOn(ctx, others(d));
  /** The columns that go with an amount in another currency. The rate is whatever joins it to the pounds in the old books. */
  const fxOf = (i: { amount: number; fx: Abroad | null }) => [i.fx?.currency ?? HOME, i.fx ? rateFrom(i.fx.own, i.amount) : null, i.fx?.own ?? null];

  const ids = async (table: 'suppliers' | 'customers') => new Map((await ctx.db.q<{ id: string; name: string }>(`select id, name from ${table} where org_id = $1`, [ctx.org.id])).map((r) => [key(r.name), r.id]));
  const suppliers = await ids('suppliers'), customers = await ids('customers');
  let k = 0;
  const makeCode = (name: string) => `${name.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6) || 'X'}${String(++k).padStart(3, '0')}`;
  for (const s of d.suppliers) if (!suppliers.has(key(s.name))) { const ok = !s.iban && s.sort?.length === 6 && s.bank?.length === 8; const [r] = await ctx.db.q('insert into suppliers (org_id, code, name, email, vat_number, terms_days, bank_sort_code, bank_account, address, currency, abroad, bank_iban, bank_bic) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) returning id', [ctx.org.id, makeCode(s.name), s.name, s.email, s.vat, Math.min(365, Math.round(s.terms)), ok ? s.sort : null, ok ? s.bank : null, s.address, theirs(s, d.ap), s.abroad, s.iban, s.iban ? s.bic : null]); suppliers.set(key(s.name), r.id); }
  for (const s of d.customers) if (!customers.has(key(s.name))) { const [r] = await ctx.db.q('insert into customers (org_id, code, name, email, terms_days, address, currency, abroad) values ($1,$2,$3,$4,$5,$6,$7,$8) returning id', [ctx.org.id, makeCode(s.name), s.name, s.email, Math.min(365, Math.round(s.terms)), s.address, theirs(s, d.ar), s.abroad]); customers.set(key(s.name), r.id); }

  const suspense = await control(ctx, 'suspense');
  const late = sum(d.uncleared, (u) => u.amount);
  // A bank account that holds another currency opens with that much of it, beside the pounds it was in the old books at.
  const away = new Set((await ctx.db.q<{ account_id: string }>('select account_id from bank_accounts where org_id = $1 and currency <> $2', [ctx.org.id, HOME])).map((b) => b.account_id)), own = new Map<string, number>([...away].map((a) => [a, 0]));
  for (const x of [...d.tb.map((t) => ({ a: target(t.code), n: t.fx?.own ?? 0 })), ...d.uncleared.map((u) => ({ a: target(u.account), n: -(u.fx?.own ?? 0) }))]) if (x.a && away.has(x.a)) own.set(x.a, own.get(x.a)! + x.n);
  const totals = new Map<string, number>();
  for (const t of d.tb) if (t.balance) { const a = target(t.code)!; totals.set(a, (totals.get(a) ?? 0) + t.balance); }
  for (const u of d.uncleared) { const a = target(u.account)!; totals.set(a, (totals.get(a) ?? 0) - u.amount); }
  if (late) totals.set(suspense.id, (totals.get(suspense.id) ?? 0) + late);
  const side = (accountId: string, v: number, moved?: number) => ({ accountId, ...(v > 0 ? { debit: v } : { credit: -v }), ...(away.has(accountId) ? { fxAmount: moved ?? 0 } : {}) });
  const j = await post(sys, { date: m.cutover, description: `Opening balances from ${m.source_system}`, source: 'opening', sourceId: m.id, lines: [...totals].filter(([, v]) => v !== 0).map(([a, v]) => side(a, v, own.get(a))) });
  // Each uncleared item gets its own entry, so its bank line can be matched when it arrives.
  for (const u of d.uncleared) await post(sys, { date: m.cutover, description: `${u.ref}, not yet cleared at ${showDate(m.cutover)}`, source: 'opening_item', sourceId: m.id, lines: [side(target(u.account)!, u.amount, u.fx?.own), side(suspense.id, -u.amount)] });
  for (const b of await ctx.db.q('select id, account_id from bank_accounts where org_id = $1', [ctx.org.id])) await ctx.db.q('update bank_accounts set opening_balance = $2 where id = $1', [b.id, own.get(b.account_id) ?? totals.get(b.account_id) ?? 0]);

  const other = (await ctx.db.q<{ id: string }>("select id from accounts where org_id = $1 and code = '7600'", [ctx.org.id]))[0].id, income = (await ctx.db.q<{ id: string }>("select id from accounts where org_id = $1 and type = 'income' order by code limit 1", [ctx.org.id]))[0].id;
  for (const i of d.ap) {
    const s = suppliers.get(key(i.party))!, credit = i.type !== 'invoice', number = await nextNumber(ctx, 'ap');
    const [r] = await ctx.db.q("insert into ap_invoices (org_id, number, kind, supplier_id, supplier_ref, invoice_date, due_date, received_date, net, vat, gross, status, source, journal_id, posted_at, opening, currency, rate, fx_net, fx_vat, fx_gross, fx_paid) values ($1,$2,$3,$4,$5,$6,$7,$6,$8,0,$8,'posted','import',$9,nb_now(),true,$10,$11,$12,case when $12::bigint is null then null else 0 end,$12,case when $12::bigint is null then null else 0 end) returning id", [ctx.org.id, number, credit ? 'credit_note' : 'invoice', s, i.ref, i.date, i.due ?? (credit ? i.date : addDays(i.date, 30)), i.amount, j.id, ...fxOf(i)]);
    await ctx.db.q("insert into ap_invoice_lines (org_id, invoice_id, line_no, description, qty, unit_price, net, vat, tax_code, account_id, match_status, match_note, fx_unit_price, fx_net, fx_vat) values ($1,$2,1,$3,1,$4,$4,0,'O',$5,'matched','Brought forward',$6,$6,case when $6::bigint is null then null else 0 end)", [ctx.org.id, r.id, i.type === 'cash' ? `Payment on account from ${m.source_system}` : `Balance brought forward from ${m.source_system}`, i.amount, other, i.fx?.own ?? null]);
  }
  for (const i of d.ar) {
    const c = customers.get(key(i.party))!;
    if (i.type === 'cash') { await ctx.db.q('insert into receipts (org_id, number, customer_id, date, amount, reference, journal_id, currency, fx_amount, fx_allocated) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)', [ctx.org.id, await nextNumber(ctx, 'receipt'), c, i.date, i.amount, i.ref, j.id, i.fx?.currency ?? HOME, i.fx?.own ?? null, i.fx ? 0 : null]); continue; }
    const [r] = await ctx.db.q("insert into ar_invoices (org_id, number, kind, customer_id, invoice_date, due_date, reference, net, vat, gross, status, journal_id, opening, currency, rate, fx_net, fx_vat, fx_gross, fx_paid) values ($1,$2,$3,$4,$5,$6,$7,$8,0,$8,'issued',$9,true,$10,$11,$12,case when $12::bigint is null then null else 0 end,$12,case when $12::bigint is null then null else 0 end) returning id", [ctx.org.id, i.ref, i.type === 'credit' ? 'credit_note' : 'invoice', c, i.date, i.due ?? addDays(i.date, i.type === 'credit' ? 0 : 30), 'Brought forward', i.amount, j.id, ...fxOf(i)]);
    await ctx.db.q("insert into ar_invoice_lines (org_id, invoice_id, line_no, description, qty, unit_price, net, vat, tax_code, account_id, fx_unit_price, fx_net, fx_vat) values ($1,$2,1,$3,1,$4,$4,0,'O',$5,$6,$6,case when $6::bigint is null then null else 0 end)", [ctx.org.id, r.id, `Balance brought forward from ${m.source_system}`, i.amount, income, i.fx?.own ?? null]);
  }

  const depts = await ctx.db.q<{ id: string; code: string; name: string }>('select id, code, name from departments where org_id = $1 order by code', [ctx.org.id]);
  const orders = new Map<string, Order[]>();
  for (const o of d.orders) if (remaining(o).qty > 0) orders.set(o.order, [...(orders.get(o.order) ?? []), o]);
  for (const [number, ls] of orders) {
    const f = ls[0];
    let dept = depts.find((x) => key(x.code) === key(f.department) || key(x.name) === key(f.department));
    if (!dept && f.department.trim()) { [dept] = await ctx.db.q('insert into departments (org_id, code, name) values ($1,$2,$3) returning id, code, name', [ctx.org.id, f.department.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12), f.department.trim()]); depts.push(dept!); }
    dept ??= depts[0];
    const all = ls.every((o) => remaining(o).received >= remaining(o).qty), some = ls.some((o) => remaining(o).received > 0);
    const [po] = await ctx.db.q('insert into purchase_orders (org_id, number, date, supplier_id, department_id, title, status, currency, rate) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id', [ctx.org.id, number, f.date, suppliers.get(key(f.supplier)), dept.id, ls.map((o) => o.description).join(', ').slice(0, 200), all ? 'received' : some ? 'part_received' : 'open', ...fxOf({ amount: sum(ls, (o) => lineTotal(o.ordered, o.price)), fx: f.fx && { ...f.fx, own: sum(ls, (o) => lineTotal(o.ordered, o.fx!.own)) } }).slice(0, 2)]);
    let grn: string | null = null, ln = 0;
    for (const o of ls) {
      const r = remaining(o);
      const [l] = await ctx.db.q('insert into po_lines (org_id, po_id, line_no, description, qty, unit_price, tax_code, account_id, cost_vat_rate, fx_unit_price) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning id', [ctx.org.id, po.id, ++ln, o.description, r.qty, o.price, o.tax, target(o.account), r.received > 0 ? 0 : costVatRate(ctx.org, m.cutover, false, o.tax), o.fx?.own ?? null]);
      if (r.received > 0) {
        grn ??= (await ctx.db.q('insert into grns (org_id, number, po_id, date, note) values ($1,$2,$3,$4,$5) returning id', [ctx.org.id, await nextNumber(ctx, 'grn'), po.id, m.cutover, `Received before the move from ${m.source_system}. The accrual is in the opening balances.`]))[0].id;
        await ctx.db.q('insert into grn_lines (org_id, grn_id, po_line_id, qty) values ($1,$2,$3,$4)', [ctx.org.id, grn, l.id, r.received]);
      }
    }
    await audit(sys, 'po', po.id, 'brought_forward', `${number} brought forward: ${ls.map((o) => `${o.description}, ${qtyText(o.ordered)} ordered, ${qtyText(o.received)} received, ${qtyText(o.invoiced)} invoiced`).join('; ')}. Only the part still open is shown.`);
  }
  for (const a of d.assets) {
    const cost = m.mapping[a.account] ?? a.account;
    await ctx.db.q('insert into assets (org_id, number, name, serial, location, cost_account_id, dep_account_id, acquired, cost, life_months, accumulated) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)', [ctx.org.id, await nextNumber(ctx, 'asset'), a.name, a.serial, a.location, code.get(cost), code.get(String(Number(cost) + 1).padStart(4, '0')), a.acquired, a.cost, Math.round(a.life), a.dep]);
  }
  // The opening balances have what the stock cost in all. This says what it is, so nothing more is posted.
  const shelves = new Map((await ctx.db.q<{ id: string; code: string }>('select id, code from stock_items where org_id = $1', [ctx.org.id])).map((i) => [i.code, i.id]));
  for (const x of d.stock) {
    const each = x.qty > 0 ? Math.round(x.cost / x.qty) : null, item = shelves.get(x.code) ?? (await ctx.db.q<{ id: string }>('insert into stock_items (org_id, code, name, unit, supplier_id, buy_price, sell_price, reorder_at, reorder_qty) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id', [ctx.org.id, x.code, x.name, x.unit.trim().toLowerCase(), x.supplier ? suppliers.get(key(x.supplier)) ?? null : null, each, x.sells, x.at, x.more]))[0].id;
    const put = await opened(sys, { itemId: item, qty: x.qty, value: x.cost, date: m.cutover });
    if (put) throw new Error(`${x.code} put ${put} in the ledger during a move`);
  }
  await bringIn(ctx, m.cutover, m.source_system, d.advance.map((a) => ({ ...a, description: a.party && !suppliers.has(key(a.party)) && !customers.has(key(a.party)) ? `${a.description} (${a.party})` : a.description, accountId: target(a.account)!, supplierId: suppliers.get(key(a.party ?? '')) ?? null, customerId: customers.get(key(a.party ?? '')) ?? null })));
  for (const c of d.contracts) await ctx.db.q('insert into contracts (org_id, number, title, supplier_id, start_date, end_date, notice_days, auto_renews, annual_value, licences_bought, licences_used, currency, fx_annual_value) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)', [ctx.org.id, await nextNumber(ctx, 'contract'), c.title, suppliers.get(key(c.supplier)), c.start, c.end, Math.round(c.notice), c.renews, c.value, c.bought, c.used, c.fx?.currency ?? HOME, c.fx?.own ?? null]);
  for (let i = 0; i < d.history.length; i += 1000)
    await ctx.db.q('insert into archive_lines (org_id, migration_id, date, reference, account, party, description, amount) select $1, $2, * from unnest($3::date[], $4::text[], $5::text[], $6::text[], $7::text[], $8::bigint[])', [ctx.org.id, m.id, ...(['date', 'ref', 'account', 'party', 'description', 'amount'] as const).map((f) => d.history.slice(i, i + 1000).map((h) => h[f]))]);
  const value = (i: Item) => (i.type === 'invoice' ? i.amount : -i.amount);
  return [
    { what: 'Accounts with a balance', count: d.tb.filter((t) => t.balance).length, value: null }, { what: 'Suppliers', count: d.suppliers.length, value: null }, { what: 'Customers', count: d.customers.length, value: null },
    { what: 'Unpaid supplier items', count: d.ap.length, value: sum(d.ap, value) }, { what: 'Unpaid customer items', count: d.ar.length, value: sum(d.ar, value) },
    { what: 'Open orders', count: orders.size, value: sum(d.orders, (o) => lineTotal(remaining(o).qty, o.price)) }, { what: 'Uncleared bank items', count: d.uncleared.length, value: late },
    { what: 'Fixed assets', count: d.assets.length, value: sum(d.assets, (a) => a.cost - a.dep) }, { what: 'Items in stock', count: d.stock.length, value: sum(d.stock, (x) => x.cost) }, { what: 'Paid in advance', count: d.advance.length, value: sum(d.advance, (a) => a.amount) }, { what: 'Contracts', count: d.contracts.length, value: sum(d.contracts, (c) => c.value) }, { what: 'Past transactions', count: d.history.length, value: null },
  ].filter((x) => x.count);
}

const fingerprint = async (ctx: Ctx, m: Project, from?: Files) => createHash('sha256').update(JSON.stringify([m.cutover, m.mapping, from ?? (await files(ctx, m.id))])).digest('hex');
/** After anything about a move changes, it still counts as rehearsed only if the last rehearsal passed on exactly what it holds now. Putting back what was there doesn't ask for another. */
async function settle(c: Ctx, id: string): Promise<void> {
  const m = await project(c, id);
  await c.db.q('update migrations_in set status = $2 where id = $1', [id, m.last_report?.passed && m.last_report.fingerprint === (await fingerprint(c, m)) ? 'rehearsed' : 'preparing']);
}
class Undo extends Error {}
/**
 * The rehearsal is the real thing. It loads everything, compares the resulting ledger with the old one,
 * account by account, and then rolls the whole transaction back, so what is tested is exactly what will run.
 */
async function run(ctx: Ctx, m: Project, keep: boolean): Promise<MigrationReport> {
  const { data, checks } = await inspect(ctx, m);
  const [{ at }] = await ctx.db.q<{ at: string }>('select nb_now() as at');
  const report: MigrationReport = { at: new Date(at).toISOString(), passed: false, fingerprint: await fingerprint(ctx, m), checks, compared: [], loaded: [] };
  if (checks.some((c) => c.state === 'fail')) return report;
  const work = async (c: Ctx) => {
    report.loaded = await load(c, m, data);
    const want = new Map<string, number>();
    for (const t of data.tb) { const v = m.mapping[t.code] ?? '', to = v.startsWith('new:') ? t.code : v; if (t.balance) want.set(to, (want.get(to) ?? 0) + t.balance); }
    const got = await trialBalance(c, m.cutover);
    // Read before the year-end roll-forward, so income and expense are compared as they were supplied.
    report.compared = got.map((a) => ({ code: a.code, name: a.name, source: want.get(a.code) ?? 0, result: a.balance })).filter((x) => x.source || x.result);
    const bad = report.compared.filter((x) => x.source !== x.result);
    checks.push({ key: 'compared', title: 'The new ledger matches the old one', state: bad.length ? 'fail' : 'pass', detail: bad.length ? `${bad.length} accounts differ.` : `All ${report.compared.length} accounts match to the penny.`, rows: bad.map((x) => `${x.code} ${x.name}: ${money(x.source)} before, ${money(x.result)} after`) });
    // Totals can agree while an account sits in the wrong statement, and only the old system's own reports can show that.
    const of = (...types: string[]) => sum(got.filter((a) => types.includes(a.type)), (a) => a.balance), profit = -of('income', 'expense');
    checks.push({ key: 'profit', title: `Compare the profit with ${m.source_system}`, state: 'note', detail: `With this mapping the year so far shows a ${profit < 0 ? 'loss' : 'profit'} of ${money(Math.abs(profit))} and net assets of ${money(of('asset', 'liability'))}. Check both against the old reports, because matching totals can't reveal an account mapped to the wrong place.` });
    // What the asset register is missing was said above. It doesn't stop the move, because it can be added later.
    const ctl = (await controlChecks(c, m.cutover)).filter((k) => k.href !== '/assets');
    const off = ctl.filter((k) => k.difference);
    checks.push({ key: 'controls', title: 'Suppliers, customers and deliveries agree in NewBooks', state: off.length ? 'fail' : 'pass', detail: off.length ? off.map((o) => `${o.name} differs by ${money(Math.abs(o.difference))}`).join('. ') : ctl.map((k) => `${k.name} ${money(k.ledger)}`).join(', ') + '.' });
    report.passed = !checks.some((k) => k.state === 'fail');
    if (!keep || !report.passed) throw new Undo();
    const last = await periodFor(c, m.cutover);
    await c.db.q("update periods set status = 'closed', closed_at = nb_now(), closed_by = $3 where org_id = $1 and end_date <= $2", [c.org.id, m.cutover, c.userId]);
    await audit(asSystem(c), 'period', last.id, 'closed', `Months up to ${showDate(m.cutover)} closed, because their detail is in ${m.source_system}`);
  };
  try { await inTx(ctx, work); } catch (e) { if (!(e instanceof Undo)) throw e; }
  return report;
}

export async function rehearse(ctx: Ctx, id: string): Promise<MigrationReport> {
  need(ctx, 'migration.run');
  return inTx(ctx, async (c) => {
    const m = await project(c, id, true);
    if (m.status === 'committed') throw new UserError('This move is finished.');
    const r = await run(c, m, false);
    await c.db.q('update migrations_in set last_report = $2, status = $3, rehearsals = rehearsals + 1 where id = $1', [id, JSON.stringify(r), r.passed ? 'rehearsed' : 'preparing']);
    await audit(c, 'migration', id, 'rehearsed', `Rehearsal ${m.rehearsals + 1} ${r.passed ? 'passed. Nothing was kept.' : `found ${((n) => (n === 1 ? 'one problem' : `${n} problems`))(r.checks.filter((k) => k.state === 'fail').length)}. Nothing was kept.`}`);
    return r;
  });
}
export async function commitMigration(ctx: Ctx, id: string): Promise<MigrationReport> {
  need(ctx, 'migration.run');
  return inTx(ctx, async (c) => {
    const m = await project(c, id, true);
    if (m.status === 'committed') throw new UserError('This move is finished.');
    if (m.status !== 'rehearsed' || m.last_report?.fingerprint !== (await fingerprint(c, m))) throw new UserError('Something has changed since the last rehearsal, so rehearse again first.');
    const r = await run(c, m, true);
    if (!r.passed) throw new UserError('The checks no longer pass. Rehearse again to see why. Nothing has been loaded.');
    await c.db.q("update migrations_in set last_report = $2, status = 'committed', committed_at = nb_now() where id = $1", [id, JSON.stringify(r)]);
    await audit(c, 'migration', id, 'committed', `Opening balances from ${m.source_system} loaded at ${showDate(m.cutover)}`);
    return r;
  });
}

/** Links scanned evidence from the old system to the open items it belongs to, by the reference in the file name or its text. */
export async function attachEvidence(ctx: Ctx, id: string, upload: { name: string; bytes: Uint8Array }[]): Promise<{ linked: number; loose: string[] }> {
  need(ctx, 'migration.run');
  const out = { linked: 0, loose: [] as string[] };
  await inTx(ctx, async (c) => {
    const m = await project(c, id);
    if (m.status !== 'committed') throw new UserError('Load the opening balances first, so there is something to link the documents to.');
    const refs = await c.db.q<{ type: string; id: string; ref: string }>("select 'ap_invoice' as type, id, supplier_ref as ref from ap_invoices where org_id = $1 and opening union all select 'ar_invoice', id, number from ar_invoices where org_id = $1 and opening union all select 'po', id, number from purchase_orders where org_id = $1 and requisition_id is null", [c.org.id]);
    for (const f of upload) {
      const doc = await store(c, f, [{ type: 'migration', id }]);
      const hay = [key(f.name), key(doc.text)];
      const hit = refs.filter((r) => key(r.ref).length >= 3 && hay.some((h) => h.includes(key(r.ref))));
      for (const h of hit) await c.db.q('insert into document_links (org_id, document_id, entity_type, entity_id) values ($1,$2,$3,$4) on conflict do nothing', [c.org.id, doc.id, h.type, h.id]);
      if (hit.length) out.linked++; else out.loose.push(f.name);
    }
    await audit(c, 'migration', id, 'evidence', `${upload.length} documents added, ${out.linked} linked to open items`);
  });
  return out;
}
/** Kept with its original reference, and never mixed into the live ledger. */
export async function searchArchive(ctx: Ctx, text: string, limit = 200, on: { from?: Day; to?: Day } = {}) {
  need(ctx, 'documents.view');
  const words = text.trim().split(/\s+/).filter(Boolean).slice(0, 6).map((w) => `%${w.replace(/[\\%_]/g, (m) => `\\${m}`)}%`);
  return ctx.db.q<{ id: number; date: Day; reference: string; account: string; party: string | null; description: string; amount: number }>("select * from archive_lines where org_id = $1 and ($2::text[] = '{}' or (reference || ' ' || account || ' ' || coalesce(party,'') || ' ' || description) ilike all($2::text[])) and ($4::date is null or date >= $4) and ($5::date is null or date <= $5) order by date desc, id limit $3", [ctx.org.id, words, limit, on.from ?? null, on.to ?? null]);
}
export const projects = (ctx: Ctx): Promise<Project[]> => ctx.db.q<Project>('select * from migrations_in where org_id = $1 order by cutover desc, id', [ctx.org.id]);
export const getProject = (ctx: Ctx, id: string): Promise<Project> => project(ctx, id);
export const migrationMaybe = (ctx: Ctx) => maybe<Project>(ctx, "select * from migrations_in where org_id = $1 and status = 'committed' limit 1", [ctx.org.id]);

export interface MoveState { move: Project; files: Partial<Record<FileKind, { filename: string; rows: number }>>; accounts: { code: string; name: string; balance: number; to: string }[]; checks: MigrationCheck[]; /** The last rehearsal still describes these files and this mapping. */ current: boolean; /** Opening balances only go into empty books. */ taken: boolean }
/** Where a move has got to. The checks are run again each time, so they always describe the files as they are now. */
export async function moveState(ctx: Ctx, id: string): Promise<MoveState> {
  need(ctx, 'migration.run');
  const m = await project(ctx, id), f = await files(ctx, id), counts = Object.fromEntries(Object.entries(f).map(([k, v]) => [k, { filename: v!.filename, rows: v!.rows.length }]));
  if (m.status === 'committed') return { move: m, files: counts, accounts: [], checks: m.last_report?.checks ?? [], current: true, taken: false };
  const { data, checks } = await inspect(ctx, m, f), current = !!m.last_report && m.last_report.fingerprint === (await fingerprint(ctx, m, f)), [{ n }] = await ctx.db.q<{ n: number }>('select count(*) as n from journals where org_id = $1', [ctx.org.id]);
  return { move: m, files: counts, accounts: data.tb.map((t) => ({ ...t, to: m.mapping[t.code] ?? '' })), checks: current ? m.last_report!.checks : checks, current, taken: n > 0 };
}
/** The last rehearsal as a workbook to keep, or to show whoever has to agree the move. */
export async function rehearsalBook(ctx: Ctx, id: string): Promise<{ name: string; data: Buffer }> {
  need(ctx, 'migration.run');
  const m = await project(ctx, id), r = m.last_report;
  if (!r) throw new UserError('Rehearse the move first, so there is a result to download.');
  const about = [ctx.org.name, `Balances at ${showDate(m.cutover)} from ${m.source_system}`, `${m.status === 'committed' ? 'Loaded' : `Rehearsal ${m.rehearsals}`} on ${showDate(dayOf(r.at))}. ${r.passed ? 'Every check passed.' : 'Some checks did not pass.'}`];
  return { name: `Move from ${m.source_system} ${m.cutover}.xlsx`.replace(/[^\w .-]+/g, ' '), data: xlsx([
    { name: 'Checks', title: 'Checks', about, cols: [{ label: 'Check', width: 44 }, { label: 'Result', width: 14 }, { label: 'Detail', width: 90 }], rows: r.checks.flatMap((c) => [{ cells: [c.title, { pass: 'Passed', fail: 'Put right', note: 'Note' }[c.state], c.detail], bold: c.state === 'fail' }, ...(c.state === 'pass' ? [] : c.rows ?? []).map((x) => ({ cells: ['', '', x] }))]) },
    ...(r.compared.length ? [{ name: 'Accounts compared', title: 'Every account, before and after', about, cols: [{ label: 'Code', width: 10 }, { label: 'Account', width: 44 }, { label: m.source_system, kind: 'money' as const, width: 18 }, { label: 'NewBooks', kind: 'money' as const, width: 18 }, { label: 'Difference', kind: 'money' as const, width: 18 }], rows: r.compared.map((x) => ({ cells: [x.code, x.name, x.source, x.result, x.result - x.source] })) }] : []),
    ...(r.loaded.length ? [{ name: 'What was loaded', title: m.status === 'committed' ? 'What was loaded' : 'What would be loaded', about, cols: [{ label: 'Records', width: 34 }, { label: 'How many', kind: 'number' as const, width: 14 }, { label: 'Worth', kind: 'money' as const, width: 18 }], rows: r.loaded.map((x) => ({ cells: [x.what, x.count, x.value] })) }] : []),
  ]) };
}

/** A second organisation holding the same verified balances, to try NewBooks with real figures before moving. */
export async function trialCopy(ctx: Ctx, id: string): Promise<string> {
  need(ctx, 'migration.run');
  const { OWNER_LIMIT, createOrganisation, ctxFor } = await import('../org');
  return inTx(ctx, async (c) => {
    const m = await project(c, id);
    if (!m.last_report?.passed || m.last_report.fingerprint !== (await fingerprint(c, m))) throw new UserError('Pass a rehearsal first. The trial then uses the same figures.');
    const org = await createOrganisation(c.db, { name: `${c.org.name} trial`, sector: c.org.sector, yearStartMonth: c.org.year_start_month, vatNumber: c.org.vat_number, companyNumber: c.org.company_number, modules: c.org.modules as any, settings: { ...c.org.settings, trial: true, alone: true } }, c.today);
    // It is theirs to try everything in, whatever their job is, and nobody else is there to approve anything.
    await c.db.q("insert into memberships (org_id, user_id, role, approval_limit) values ($1,$2,'finance_director',$3)", [org.id, c.userId, OWNER_LIMIT]);
    const t = (await ctxFor(c.db, org.id, c.userId!, c.today))!;
    const [p] = await c.db.q("insert into migrations_in (org_id, name, source_system, cutover, mapping, created_by) values ($1,$2,$3,$4,$5,$6) returning id", [org.id, m.name, m.source_system, m.cutover, JSON.stringify(m.mapping), c.userId]);
    await c.db.q('insert into migration_files (org_id, migration_id, kind, filename, rows) select $1, $2, kind, filename, rows from migration_files where org_id = $3 and migration_id = $4', [org.id, p.id, c.org.id, id]);
    if (!(await rehearse(t, p.id)).passed) throw new UserError('The trial could not be loaded. Rehearse again to see why.');
    await commitMigration(t, p.id);
    await audit(c, 'migration', id, 'trial', `Trial organisation "${org.name}" created with these balances`);
    return org.id;
  });
}
