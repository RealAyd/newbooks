import { randomInt, randomUUID } from 'node:crypto';
import { type Ctx, LookAgain, UserError, allowed, asSystem, inTx, need } from '../context';
import { audit, knowsFiles, maybe, one } from '../core';
import { type Seen, asking, callOff, look, setUp } from '../connect/bank-pay';
import { Outside } from '../connect/reach';
import { missing, practises } from '../connect/services';
import { type Asked, LAYOUTS, type Layout, type Made, type Payee, bacsDays, makeFile } from '../paying/files';
import { employer } from './pay-records';
import { type PayLine, UNSETTLED, askToPay, payList, releaseRun, toPay } from './payables';
import { wageList } from './payroll';
import { type Day, showDate } from '@/lib/dates';
import { HOME, cash } from '@/lib/currency';
import { dashed } from '@/lib/bank';
import { toCsv } from '@/lib/csv';
import { money, sum } from '@/lib/money';
import { full, listed } from '@/lib/words';

// Paying what has been approved, either with a file for the bank or by agreeing each payment there. Nobody can be paid from here alone:
// a run has two people's approval first, and the money only leaves once somebody agrees it at the bank.

const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789', random = (n: number): string => Array.from({ length: n }, () => LETTERS[randomInt(LETTERS.length)]).join('');
interface From { name: string; sort_code: string | null; account_number: string | null; currency: string; pay_file: Layout; pay_as_one: boolean; service_user: string | null }
/** What stops a run going in the bank's own file, so that it is paid from the plain list instead. */
function whyList(from: From, currency: string, lines: { name: string; sort: string; account: string; amount: number }[]): string | null {
  if (from.pay_file === 'list') return null;
  const away = lines.filter((l) => !/^\d{6}$/.test(l.sort) || !/^\d{8}$/.test(l.account)), most = from.pay_file === 'bacs' ? 20_000_000_00 : 1_000_000_00, over = lines.filter((l) => l.amount > most);
  if (currency !== HOME || from.currency !== HOME) return 'The bank\'s file only pays in pounds, so pay these by hand from the plain list.';
  if (away.length) return `${listed(away.map((l) => l.name))} ${away.length === 1 ? 'isn\'t' : 'aren\'t'} paid to a UK sort code and account number, so this run has the plain list.`;
  if (over.length) return `${listed(over.map((l) => l.name))} ${over.length === 1 ? 'is' : 'are'} to be paid more than ${money(most, { round: true })}, the most the bank's file can carry for one payment, so this run has the plain list.`;
  if (!from.sort_code || !from.account_number) return `${from.name} has no sort code and account number under Settings, so this run has the plain list.`;
  return null;
}
export interface FilePlan { layout: Layout; name: string; /** Why it isn't the bank's own file. */ why: string | null; asOne: boolean; /** When it reaches people if it is sent today. */ day: Day; /** HSBC takes a file only on its day. */ notYet: boolean; files: number; filedAt: string | null; filedBy: string | null; arrivesOn: Day | null }
interface RunRow { id: string; number: string; as_one: boolean | null; files: number; filed_at: string | null; filed_by: string | null; by: string | null; arrives_on: Day | null }
function planOf(ctx: Ctx, r: RunRow, from: From, currency: string, day: Day, lines: Parameters<typeof whyList>[2], usual: boolean): FilePlan {
  const why = whyList(from, currency, lines), layout = why ? 'list' : from.pay_file, now = day < ctx.today ? ctx.today : day;
  return { layout, name: LAYOUTS[layout].name, why, asOne: layout === 'bacs' || (lines.length > 1 && currency === HOME && (r.as_one ?? usual)), day: layout === 'bacs' ? bacsDays(day, ctx.today).paid : now, notYet: layout === 'hsbc' && day > ctx.today, files: r.files, filedAt: r.filed_at, filedBy: r.by, arrivesOn: r.arrives_on };
}
const fileOf = (r: RunRow, p: FilePlan, from: From, o: { us: string; day: Day; today: Day; wages: boolean; payees: Payee[] }): Made => makeFile({ layout: p.layout, number: r.number, asOne: p.asOne, from: { name: o.us, sort: from.sort_code ?? '', account: from.account_number ?? '', serviceUser: from.service_user }, day: o.day, today: o.today, wages: o.wages, payees: o.payees, before: r.files, random } satisfies Asked);

// Suppliers ------------------------------------------------------------------------------------

const RUN = 'select r.id, r.number, r.as_one, r.files, r.filed_at, r.filed_by, r.arrives_on, u.name as by, r.pay_date, r.status, r.currency as run_currency, b.name, b.sort_code, b.account_number, b.currency, b.pay_file, b.pay_as_one, b.service_user from payment_runs r join bank_accounts b on b.id = r.bank_account_id left join users u on u.id = r.filed_by where r.org_id = $1 and r.id = $2';
type SupplierRun = RunRow & From & { pay_date: Day; status: string; run_currency: string };
const forFile = (l: PayLine): Payee => ({ name: l.name, sort: l.sort_code, account: l.account, amount: l.amount, reference: l.reference });
/** A file as it is handed over. */
export interface Handed extends Made { /** It is in the bank's own layout, to be uploaded there, and not a list to read. */ upload: boolean }
/** What the file for a run would be, for the page that offers it, and whether there has been one. */
export async function filePlan(ctx: Ctx, runId: string): Promise<FilePlan> {
  const r = await one<SupplierRun>(ctx, RUN, [ctx.org.id, runId]), lines = (await toPay(ctx, runId)).lines.map(forFile);
  return planOf(ctx, r, r, r.run_currency, r.pay_date, lines, r.pay_as_one);
}
/** The file that makes a run's payments at the bank, or the plain list where the bank's own layout isn't known. `seen` is how many files whoever asks has been told about. */
export async function runFile(ctx: Ctx, runId: string, seen?: number): Promise<Handed> {
  if (!allowed(ctx, 'pay.approve')) need(ctx, 'pay.prepare');
  return inTx(ctx, async (c) => {
    const r = await one<SupplierRun>(c, `${RUN} for update of r`, [c.org.id, runId], 'That payment run was not found.'), { number, currency, lines } = await payList(c, runId);
    if (r.status === 'approved' && seen !== undefined) await knowsFiles(c, r, seen, 'uploading another would pay everybody twice.');
    // Once it has been paid this is only a record of where the money went.
    if (r.status === 'released' || currency !== HOME || lines.some((l) => l.iban)) {
      const abroad = currency !== HOME || lines.some((l) => l.iban);
      if (r.status !== 'released') await filed(c, 'payment_runs', 'payment_run', r, { day: r.pay_date, asOne: null, what: 'Payment list', n: lines.length, total: cash(sum(lines, (l) => l.amount), currency) });
      return { upload: false, name: `${number} payments.csv`, type: 'text/csv', day: r.pay_date, asOne: false, text: toCsv([['Name', 'Sort code', 'Account number', ...(abroad ? ['IBAN or account abroad', 'BIC', 'Currency'] : []), 'Amount', 'Reference'], ...lines.map((l) => [l.name, dashed(l.sort_code), l.account, ...(abroad ? [l.iban, l.bic, currency] : []), (l.amount / 100).toFixed(2), l.reference])]) };
    }
    const open = await c.db.q<{ name: string }>(`select s.name from bank_payments b join suppliers s on s.id = b.supplier_id where b.org_id = $1 and b.run_id = $2 and ${UNSETTLED} order by s.name`, [c.org.id, runId]);
    if (open.length) throw new UserError(`A payment to ${listed(open.map((x) => x.name))} is already set up at the bank from here, so a file would pay it twice. Wait for the bank's answer, or stop it first.`);
    const p = planOf(c, r, r, currency, r.pay_date, lines.map(forFile), r.pay_as_one), made = fileOf(r, p, r, { us: c.org.name, day: r.pay_date, today: c.today, wages: false, payees: lines.map(forFile) });
    await filed(c, 'payment_runs', 'payment_run', r, { day: made.day, asOne: p.layout === 'list' ? null : made.asOne, what: p.layout === 'list' ? 'Payment list' : `File for ${p.name}`, n: lines.length, total: money(sum(lines, (l) => l.amount)) });
    return { ...made, upload: p.layout !== 'list' };
  });
}
/** Remembers that a file was made, by whom and with what in it, so that the same payments aren't sent to the bank twice without anybody noticing. */
async function filed(c: Ctx, table: 'payment_runs' | 'pay_runs', entity: string, r: RunRow, f: { day: Day; /** Null when only the person at the bank decides. */ asOne: boolean | null; what: string; n: number; total: string }): Promise<void> {
  await c.db.q(`update ${table} set files = files + 1, filed_at = nb_now(), filed_by = $2, arrives_on = $3, as_one = coalesce($4, as_one) where id = $1`, [r.id, c.userId, f.day, f.asOne]);
  await audit(c, entity, r.id, 'listed', `${f.what} for ${r.number} downloaded${r.files ? ', which has been done before' : ''}: ${f.n} payment${f.n === 1 ? '' : 's'}, ${f.total}`);
}

// Pay --------------------------------------------------------------------------------------------

/** Everybody still to be paid who has an account to be paid into. The others are paid another way, and the page says who they are. */
async function wages(ctx: Ctx, runId: string): Promise<{ r: RunRow & { bank_day: Day; status: string }; from: From; payees: Payee[]; each: boolean }> {
  const { run, lines } = await wageList(ctx, runId), e = await employer(ctx);
  const r = await one<RunRow & { bank_day: Day; status: string }>(ctx, 'select r.id, r.number, r.as_one, r.files, r.filed_at, r.filed_by, r.arrives_on, r.bank_day, r.status, u.name as by from pay_runs r left join users u on u.id = r.filed_by where r.org_id = $1 and r.id = $2', [ctx.org.id, run.id]);
  const from = (await maybe<From>(ctx, 'select b.* from bank_accounts b join accounts a on a.id = b.account_id where b.org_id = $1 and b.currency = $2 order by b.id = $3 desc, a.code limit 1', [ctx.org.id, HOME, e?.bank_account_id ?? null])) ?? { name: 'The bank account', sort_code: null, account_number: null, currency: HOME, pay_file: 'list' as const, pay_as_one: false, service_user: null };
  return { r, from, each: !!e?.each_person, payees: lines.filter((l) => l.amount > 0).map((l) => ({ name: l.name, sort: l.sortCode ?? '', account: l.account ?? '', amount: l.amount, reference: l.reference })) };
}
const reachable = (xs: Payee[]): Payee[] => xs.filter((p) => p.sort && p.account);
export async function wagePlan(ctx: Ctx, runId: string): Promise<FilePlan> {
  const w = await wages(ctx, runId);
  return planOf(ctx, w.r, w.from, HOME, w.r.bank_day, reachable(w.payees), !w.each);
}
export async function wageFile(ctx: Ctx, runId: string, seen?: number): Promise<Handed> {
  // It says that somebody is about to pay, so it is for those who do, and not for everybody who can read the payroll.
  need(ctx, 'payroll.run');
  return inTx(ctx, async (c) => {
    await c.db.q('select 1 from pay_runs where org_id = $1 and id = $2 for update', [c.org.id, runId]);
    const w = await wages(c, runId); if (w.r.status === 'approved' && seen !== undefined) await knowsFiles(c, w.r, seen, 'uploading another would pay everybody twice.');
    const p = planOf(c, w.r, w.from, HOME, w.r.bank_day, reachable(w.payees), !w.each), list = p.layout === 'list', payees = list ? w.payees : reachable(w.payees);
    if (!payees.length && !list) throw new UserError('Nobody left to pay has a bank account on this pay run.');
    const made = fileOf(w.r, p, w.from, { us: c.org.name, day: w.r.bank_day, today: c.today, wages: true, payees });
    // Everybody has to be in the file before the statement can be expected to show them all as one amount.
    if (w.r.status === 'approved') await filed(c, 'pay_runs', 'pay_run', w.r, { day: made.day, asOne: list ? null : made.asOne, what: list ? 'Payment list' : `File for ${p.name}`, n: payees.length, total: money(sum(payees, (x) => x.amount)) });
    return { ...made, upload: !list, name: list ? `${w.r.number} pay.csv` : made.name };
  });
}

// Agreeing a payment at the bank ----------------------------------------------------------------

export interface BankPayment { id: string; run_id: string; supplier_id: string; name: string; amount: number; to_sort_code: string; to_account: string; status: 'asking' | 'waiting' | 'agreed' | 'sent' | 'failed'; reason: string | null; problem: string | null; practice: boolean; idempotency: string; asked: object; their_id: string | null; payment_id: string | null; started_at: string; settled_at: string | null; by: string | null }
const PAYMENTS = 'select b.*, s.name, u.name as by from bank_payments b join suppliers s on s.id = b.supplier_id left join users u on u.id = b.started_by where b.org_id = $1';
/** The latest try for each supplier in a run. */
export async function bankPayments(ctx: Ctx, runId: string): Promise<BankPayment[]> {
  return ctx.db.q<BankPayment>(`select distinct on (q.supplier_id) q.* from (${PAYMENTS} and b.run_id = $2) q order by q.supplier_id, q.started_at desc, q.id`, [ctx.org.id, runId]);
}
/** Why nobody can agree payments at the bank from this server, for whoever is looking. Null when they can. */
export const paysClosed = (ctx: Ctx): string | null => missing('bank_pay', ctx.org);

/** What the bank said, in words. A reason that isn't known is said plainly, because TrueLayer adds to them. */
const REASONS: Record<string, string> = {
  authorization_failed: 'It wasn\'t agreed at the bank.', not_authorized: 'It wasn\'t agreed at the bank.', canceled: 'It was called off.', user_canceled_at_provider: 'It was called off at the bank.', expired: 'Nobody agreed it within 15 minutes, so it ended.', provider_expired: 'The bank\'s page ran out of time.',
  insufficient_funds: 'There wasn\'t enough in the account.', payment_limit_exceeded: 'It is more than the bank lets this person pay at once.', invalid_account_details: 'The bank doesn\'t recognise the account it was to go to.', invalid_beneficiary_account: 'The bank doesn\'t recognise the account it was to go to.', invalid_sort_code: 'The bank doesn\'t recognise the sort code it was to go to.',
  blocked: 'It was blocked, which a bank or the payment service does when a payment looks unusual.', provider_rejected: 'The bank turned it down.', rejected: 'The bank turned it down.', scheme_unavailable: 'The bank can\'t make this kind of payment at the moment.', provider_error: 'The bank had a problem of its own.',
};
const CALLED_OFF = ['canceled', 'user_canceled_at_provider', 'expired', 'provider_expired', 'authorization_failed', 'not_authorized'];
export const whyFailed = (reason: string | null): string => (reason && Object.hasOwn(REASONS, reason) ? REASONS[reason] : 'It didn\'t go through, and the bank gave no reason that helps.');

/**
 * Sets up the payment to one supplier at the bank, and gives the page where the person agrees it. If an earlier try got no answer, the
 * very same thing is asked again, which gives the same payment back and never a second one.
 */
export async function payAtBank(ctx: Ctx, runId: string, supplierId: string, files = 0): Promise<string> {
  need(ctx, 'pay.prepare');
  const closed = paysClosed(ctx); if (closed) throw new UserError(closed);
  const [me] = await ctx.db.q<{ name: string; email: string }>('select name, email from users where id = $1', [ctx.userId]);
  const p = await inTx(ctx, async (c) => {
    const run = await one(c, 'select r.*, b.currency as bank_currency from payment_runs r join bank_accounts b on b.id = r.bank_account_id where r.org_id = $1 and r.id = $2 for update of r', [c.org.id, runId], 'That payment run was not found.');
    if (run.status !== 'approved') throw new UserError(run.status === 'proposed' ? `${run.number} has to be approved before it can be paid.` : `${run.number} is already ${run.status === 'released' ? 'recorded as paid' : 'cancelled'}.`);
    if (run.currency !== HOME) throw new UserError('Only payments in pounds can be set up from here. Make this one at your bank.');
    if (run.pay_date > c.today) throw new UserError(`A payment agreed here leaves straight away, and ${run.number} is to be paid on ${showDate(run.pay_date)}. Come back then.`);
    const l = (await payList(c, runId)).lines.find((x) => x.supplier_id === supplierId);
    if (!l) throw new UserError('That supplier has already been paid from this run.');
    if (!/^\d{6}$/.test(l.sort_code) || !/^\d{8}$/.test(l.account)) throw new UserError(`${l.name} isn't paid to a UK sort code and account number, so make this payment at your bank.`);
    if (l.amount > 1_000_000_00) throw new UserError(`${l.name} is to be paid more than £1,000,000, the most that goes at once this way. Make this payment at your bank.`);
    const had = await maybe<BankPayment>(c, `${PAYMENTS} and b.run_id = $2 and b.supplier_id = $3 and b.status <> 'failed'`, [c.org.id, runId, supplierId]);
    if (had && had.status !== 'asking') throw new UserError(had.status === 'waiting' ? `The payment to ${l.name} is waiting to be agreed at the bank. Stop it before you start another.` : `The bank already has the payment to ${l.name}.`);
    if (had) return had;
    await knowsFiles(c, run as RunRow, files, `this would pay ${l.name} twice.`);
    const practice = practises(c.org), asked = asking(me, { name: l.name, sort: l.sort_code, account: l.account, amount: l.amount, reference: l.reference }, practice);
    const [n] = await c.db.q<{ id: string }>('insert into bank_payments (org_id, run_id, supplier_id, amount, to_name, to_sort_code, to_account, reference, practice, idempotency, asked, started_by) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) returning id', [c.org.id, runId, supplierId, l.amount, l.name, l.sort_code, l.account, l.reference, practice, randomUUID(), JSON.stringify(asked), c.userId]);
    await audit(c, 'payment_run', runId, 'bank_started', `Payment of ${money(l.amount)} to ${l.name} set up at the bank, to be agreed there`);
    return one<BankPayment>(c, `${PAYMENTS} and b.id = $2`, [c.org.id, n.id]);
  });
  try {
    const { id, page } = await setUp(ctx, { key: p.idempotency, body: wordFor(p.asked), practice: p.practice });
    if ((await ctx.db.q("update bank_payments set their_id = $2, status = 'waiting', problem = null, looked_at = nb_now() where id = $1 and status = 'asking' returning id", [p.id, id])).length) return page;
    // Somebody else has done something with it since. If they asked at the same moment, theirs is this same payment.
    const now = await one<BankPayment>(ctx, `${PAYMENTS} and b.id = $2`, [ctx.org.id, p.id]);
    if (now.status === 'waiting' && now.their_id === id) return page;
    // It was stopped before the bank had answered. Nobody is given the page, and it is called off there too in case it is found another way.
    await callOff(ctx, id, randomUUID(), p.practice).catch((e) => { if (!(e instanceof UserError)) throw e; });
    throw new LookAgain(`The payment to ${p.name} was stopped while it was being set up, so nothing has been paid.`);
  } catch (e) {
    if (!(e instanceof UserError)) throw e;
    if (e instanceof LookAgain) throw e;
    // Refused outright, nothing exists there. With no answer it might, so it stays as it is to be asked for again.
    const lost = e instanceof Outside && (e.unknown || e.status === null || e.status === 429 || e.status >= 500);
    await ctx.db.q(lost ? 'update bank_payments set problem = $2 where id = $1' : "update bank_payments set status = 'failed', settled_at = nb_now(), problem = $2 where id = $1 and status = 'asking'", [p.id, e.message]);
    throw e;
  }
}
/** The database keeps what was asked in its own order, so it is always written out in one, and two tries are the same to the letter. */
function wordFor(x: unknown): string {
  if (Array.isArray(x)) return `[${x.map(wordFor).join(',')}]`;
  if (x && typeof x === 'object') return `{${Object.keys(x).sort().map((k) => `${JSON.stringify(k)}:${wordFor((x as Record<string, unknown>)[k])}`).join(',')}}`;
  return JSON.stringify(x);
}

/** Asks what became of one payment, and records it in the books once the bank has made it. */
async function follow(ctx: Ctx, p: BankPayment, seen?: Seen): Promise<BankPayment> {
  if (!p.their_id) return p;
  let s: Pick<Seen, 'status' | 'reason' | 'on' | 'from'> = seen ?? { status: 'sent', reason: null, on: null, from: null };
  if (!seen && p.status !== 'sent') s = await look(ctx, p.their_id, p.practice);
  await inTx(asSystem(ctx), async (c) => {
    const now = await one<BankPayment & { from_sort_code: string | null; from_account: string | null; on: Day | null }>(c, 'select b.*, nb_day(b.settled_at) as on from bank_payments b where b.org_id = $1 and b.id = $2 for update', [c.org.id, p.id]);
    if (now.status === 'failed' || (now.status === 'sent' && now.payment_id)) return;
    if (now.status !== s.status) {
      await c.db.q("update bank_payments set status = $2, reason = $3, problem = null, from_sort_code = $4, from_account = $5, looked_at = nb_now(), settled_at = case when $2 in ('sent','failed') then nb_now() end where id = $1", [p.id, s.status, s.reason, s.from?.sort ?? null, s.from?.account ?? null]);
      if (s.status === 'sent') await audit(c, 'payment_run', p.run_id, 'bank_sent', `The bank has made the payment of ${money(p.amount)} to ${p.name}`);
      if (s.status === 'failed') {
        await audit(c, 'payment_run', p.run_id, 'bank_failed', `The payment of ${money(p.amount)} to ${p.name} wasn't made. ${whyFailed(s.reason)}`);
        // Somebody who called it off knows. Anything else has to be put right.
        if (!CALLED_OFF.includes(s.reason ?? '')) await askToPay(c, p.run_id, `The payment to ${p.name} didn't go through. ${whyFailed(s.reason)}`);
      }
    } else await c.db.q('update bank_payments set looked_at = nb_now(), problem = null where id = $1', [p.id]);
  });
  if (s.status === 'sent') await enter(ctx, p.id, s.on);
  return one<BankPayment>(ctx, `${PAYMENTS} and b.id = $2`, [ctx.org.id, p.id]);
}
/** Enters a payment that the bank has made. The money has gone whatever the records say, so if it can't be entered somebody is told and it is tried again each day. */
async function enter(ctx: Ctx, id: string, on: Day | null): Promise<void> {
  const payer: Ctx = { ...asSystem(ctx), role: 'finance_manager' };
  try {
    await inTx(payer, async (c) => {
      const p = await one<BankPayment & { from_sort_code: string | null; from_account: string | null; made: Day }>(c, "select b.*, nb_day(b.settled_at) as made from bank_payments b where b.org_id = $1 and b.id = $2 for update", [c.org.id, id]);
      if (p.payment_id || p.status !== 'sent') return;
      // The person chooses the account at the bank, so it can be another of ours than the run says.
      const other = p.from_account ? await maybe<{ id: string }>(c, 'select id from bank_accounts where org_id = $1 and sort_code = $2 and account_number = $3 and currency = $4', [c.org.id, p.from_sort_code, p.from_account, HOME]) : null;
      await releaseRun(c, p.run_id, {}, { date: on && on <= c.today ? on : p.made <= c.today ? p.made : c.today, asOne: false, suppliers: [p.supplier_id], via: p, bankAccountId: other?.id });
    });
  } catch (e) {
    if (!(e instanceof UserError)) throw e;
    await ctx.db.q('update bank_payments set problem = $2 where id = $1', [id, e.message]);
    const p = await one<BankPayment>(ctx, `${PAYMENTS} and b.id = $2`, [ctx.org.id, id]);
    await inTx(asSystem(ctx), (c) => askToPay(c, p.run_id, `The bank has paid ${p.name}, but it couldn't be entered here. ${full(e.message)}`));
  }
}
/** The person has come back from the bank. The bank's answer can take a few seconds, so it is asked for a few times. */
export async function backFromBank(ctx: Ctx, theirId: string): Promise<{ runId: string; said: string }> {
  need(ctx, 'pay.prepare');
  let p = await maybe<BankPayment>(ctx, `${PAYMENTS} and b.their_id = $2`, [ctx.org.id, theirId]);
  if (!p) throw new UserError('That payment wasn\'t started from here, or was started for another organisation.');
  for (let n = 0; n < 4 && p.status !== 'failed' && !(p.status === 'sent' && p.payment_id); n++) { if (n) await new Promise((r) => setTimeout(r, p!.practice ? 50 : 1500)); p = await follow(ctx, p); }
  return { runId: p.run_id, said: sayOf(p) };
}
const sayOf = (p: BankPayment): string => (p.status === 'sent' ? (p.payment_id ? `The bank has paid ${p.name} ${money(p.amount)}, and it has been recorded.` : `The bank has paid ${p.name} ${money(p.amount)}, but it couldn't be entered here. ${p.problem ?? ''}`.trim())
  : p.status === 'failed' ? `The payment to ${p.name} wasn't made. ${whyFailed(p.reason)}` : p.status === 'agreed' ? `You agreed the payment to ${p.name}. NewBooks records it as soon as the bank has made it.` : `The payment to ${p.name} hasn't been agreed yet. It ends by itself after 15 minutes.`);
/** Asks about every payment that isn't settled, for one run or for all of them. Gives what became of each, in words. */
export async function followPayments(ctx: Ctx, runId?: string): Promise<string[]> {
  const open = await ctx.db.q<BankPayment>(`${PAYMENTS} and ${UNSETTLED} and ($2::uuid is null or b.run_id = $2) order by b.started_at, b.id`, [ctx.org.id, runId ?? null]), out: string[] = [];
  for (const p of open) {
    // One that never got an answer can't be asked about. After a day nobody can still be on the page where it is agreed.
    if (p.status === 'asking') { if (Date.now() - new Date(p.started_at).getTime() > 86_400_000) await ctx.db.q("update bank_payments set status = 'failed', reason = 'expired', settled_at = nb_now() where id = $1 and status = 'asking'", [p.id]); continue; }
    try { out.push(sayOf(await follow(ctx, p))); } catch (e) { if (!(e instanceof UserError)) throw e; await ctx.db.q('update bank_payments set problem = $2 where id = $1', [p.id, e.message]); out.push(e.message); }
  }
  return out;
}
/** Calls off a payment that nobody has agreed. If the bank already has it, that is said instead. */
export async function stopAtBank(ctx: Ctx, id: string): Promise<{ runId: string; said: string }> {
  need(ctx, 'pay.prepare');
  let p = await one<BankPayment>(ctx, `${PAYMENTS} and b.id = $2`, [ctx.org.id, id], 'That payment was not found.');
  if (p.status === 'asking') {
    // Nobody was ever given the page where it is agreed, so nobody can agree it.
    await ctx.db.q("update bank_payments set status = 'failed', reason = 'canceled', settled_at = nb_now() where id = $1 and status = 'asking'", [id]);
    await audit(ctx, 'payment_run', p.run_id, 'bank_stopped', `The payment to ${p.name} was stopped before the bank had it`);
    return { runId: p.run_id, said: `The payment to ${p.name} has been stopped.` };
  }
  if (p.status !== 'waiting') throw new UserError(p.status === 'failed' ? `The payment to ${p.name} has already ended.` : `The bank already has the payment to ${p.name}, so it can't be stopped from here.`);
  await callOff(ctx, p.their_id!, randomUUID(), p.practice);
  for (let n = 0; n < 4 && p.status === 'waiting'; n++) { if (n) await new Promise((r) => setTimeout(r, p.practice ? 50 : 1000)); p = await follow(ctx, p); }
  return { runId: p.run_id, said: p.status === 'failed' ? `The payment to ${p.name} has been stopped.` : p.status === 'waiting' ? `The bank has been asked to stop the payment to ${p.name}. Check again in a minute.` : sayOf(p) };
}
