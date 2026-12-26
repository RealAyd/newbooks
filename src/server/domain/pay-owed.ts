import { Ctx, UserError, asSystem, inTx, need } from '../context';
import { audit, finishTasks, maybe, one, raiseTask } from '../core';
import { Account, post, postingDate } from './ledger';
import { STANDS, employer, payAccounts, schedules } from './pay-records';
import { runName, undoPayment } from './payroll';
import { nextPeriod, payeDue, periodOn, taxMonth, taxMonthDates, taxYear, workingDay } from '../payroll/calendar';
import { YEARS } from '../payroll/years';
import { ORDERS, OrderKind } from '../payroll/deductions';
import { Day, addDays, addMonths, endOfMonth, isDay, showDate, showMonth } from '@/lib/dates';
import { money, sum } from '@/lib/money';
import { few, namingPerson } from '@/lib/words';

/** What was kept back from pay, or is owed on top of it, and has to be sent on. */
export type Owes = 'paye' | 'pensions' | 'pay_other';
/** The accounts that hold what payroll owes, starting with what people themselves are owed. */
export const OWED_ON: readonly string[] = ['wages', 'paye', 'pensions', 'pay_other'];
export const OWES: Record<Owes, string> = { paye: 'HMRC', pensions: 'Pension', pay_other: 'Other deductions' };
export interface Owed {
  kind: Owes; /** For other deductions: the order, or the name of the deduction. */ whose: string; to: string; reference: string | null; /** The last day of the month it was taken in. */ upto: Day; label: string; due: Day;
  parts: { name: string; amount: number }[]; total: number; left: number;
}
/** Which month of pay a day belongs to. HMRC's months end on the 5th, and everybody else's at the end of the month. */
const monthEnd = (kind: Owes, d: Day): Day => (kind === 'paye' ? taxMonthDates(taxYear(d), taxMonth(d)).end : endOfMonth(d));
const dueBy = (kind: Owes, upto: Day, quarterly: boolean): Day => {
  if (kind !== 'paye') return workingDay(`${addDays(upto, 1).slice(0, 8)}${kind === 'pensions' ? '22' : '19'}`);
  const m = taxMonth(upto);
  return payeDue(taxYear(upto), quarterly ? Math.ceil(m / 3) * 3 : m);
};
const labelOf = (kind: Owes, upto: Day): string => (kind === 'paye' ? `${showDate(addDays(addMonths(upto, -1), 1))} to ${showDate(upto)}` : showMonth(upto));
/** An entry made by a pay run or a payment of one, or the one that undid it. */
export const OURS = "(j.source in ('payroll','pay_payment') or (j.source = 'reversal' and exists (select 1 from journals o where o.org_id = j.org_id and o.id = j.reversal_of and o.source in ('payroll','pay_payment'))))";

/** SQL: a run that was in the ledger at a day. One cancelled since, in a later month because its own had closed, still counts before that. */
const STOOD = `(r.status in ${STANDS} or (r.status = 'cancelled' and exists (select 1 from journals o join journals b on b.id = o.reversed_by where o.id = r.journal_id and b.date > $2::date))) and ($2::date is null or (select j.date from journals j where j.id = r.journal_id) <= $2)`;

export interface Statement { rows: Owed[]; left: number; ledger: number; /** On the account from something other than payroll: what was brought in, and anything entered by hand. */ others: number; /** What payroll put on the account, by its payslips and by the ledger. These are always the same. */ detail: number; ours: number }
/** Everything owed of one kind, month by month. Whatever has been paid settles the oldest first, which is how HMRC treats it too. */
export async function owedOf(ctx: Ctx, kind: Owes, at?: Day): Promise<Statement> {
  const e = await employer(ctx), acc = await maybe<Account>(ctx, 'select * from accounts where org_id = $1 and control = $2 order by code limit 1', [ctx.org.id, kind]);
  if (!e || !acc) return { rows: [], left: 0, ledger: 0, others: 0, detail: 0, ours: 0 };
  const p = [ctx.org.id, at ?? null], rows = new Map<string, Owed>();
  const add = (whose: string, to: string, reference: string | null, pays: Day, name: string, amount: number) => {
    const upto = monthEnd(kind, pays), k = `${whose} ${upto}`, x = rows.get(k) ?? rows.set(k, { kind, whose, to, reference, upto, label: labelOf(kind, upto), due: dueBy(kind, upto, e.quarterly), parts: [], total: 0, left: 0 }).get(k)!, part = x.parts.find((y) => y.name === name);
    if (part) part.amount += amount; else x.parts.push({ name, amount });
    x.total += amount;
  };
  if (kind === 'paye') {
    const runs = await ctx.db.q<any>(`select r.pay_day, r.allowance, r.recovered, r.compensation, r.levy, sum(s.tax) as tax, sum(s.ni_employee) as employee, sum(s.ni_employer) as employer, sum(s.class1a) as class1a, sum(s.student + s.postgrad) as loans from pay_runs r join payslips s on s.run_id = r.id where r.org_id = $1 and ${STOOD} group by r.id order by r.pay_day, r.number`, p);
    for (const r of runs) for (const [name, amount] of [['Income tax', r.tax], ['National Insurance from employees', r.employee], ['National Insurance from the employer', r.employer + r.class1a], ['Student loans', r.loans], ['Apprenticeship Levy', r.levy], ['Employment Allowance', -r.allowance], ['Family leave pay reclaimed', -(r.recovered + r.compensation)]] as const) add('', 'HMRC', e.accounts_reference, r.pay_day, name, amount || 0);
  } else if (kind === 'pensions') {
    for (const r of await ctx.db.q<any>(`select r.pay_day, sum(s.pension_employee) as employee, sum(s.pension_employer) as employer from pay_runs r join payslips s on s.run_id = r.id where r.org_id = $1 and ${STOOD} group by r.id having sum(s.pension_employee) <> 0 or sum(s.pension_employer) <> 0 order by r.pay_day, r.number`, p)) for (const [name, amount] of [['From employees', r.employee], ['From the employer', r.employer]] as const) add('', e.pension_name ?? 'the pension provider', e.pension_reference, r.pay_day, name, amount);
  } else {
    for (const r of await ctx.db.q<any>(`select r.pay_day, o.order_id, x.kind, x.payee, x.reference, sum(o.amount) as amount from payslip_orders o join payslips s on s.id = o.payslip_id join pay_runs r on r.id = s.run_id join employee_orders x on x.id = o.order_id where o.org_id = $1 and ${STOOD} group by r.id, o.order_id, x.kind, x.payee, x.reference order by r.pay_day, r.number, x.payee, o.order_id`, p)) add(r.order_id, r.payee, r.reference, r.pay_day, ORDERS[r.kind as OrderKind].name, r.amount);
    for (const r of await ctx.db.q<any>(`select r.pay_day, min(l.name) as name, -sum(l.amount) as amount from payslip_lines l join payslips s on s.id = l.payslip_id join pay_runs r on r.id = s.run_id where l.org_id = $1 and l.kind = 'deduct' and l.account_id is null and ${STOOD} group by r.id, lower(l.name) order by r.pay_day, r.number, 2`, p)) add(r.name.toLowerCase(), r.name, null, r.pay_day, 'Taken from pay', r.amount);
  }
  const [b] = await ctx.db.q<{ ledger: number; ours: number }>(`select coalesce(sum(l.credit - l.debit),0) as ledger, coalesce(sum(l.credit - l.debit) filter (where ${OURS}),0) as ours from journal_lines l join journals j on j.id = l.journal_id where j.org_id = $1 and l.account_id = $3 and j.status = 'posted' and ($2::date is null or j.date <= $2)`, [...p, acc.id]);
  const paid = await ctx.db.q<{ whose: string; amount: number }>('select whose, sum(amount) as amount from pay_payments where org_id = $1 and kind = $3 and ($2::date is null or date <= $2) and (cancelled_on is null or ($2::date is not null and (select j.date from journals j where j.id = cancel_journal_id) > $2)) group by whose', [...p, kind]);
  const others = b.ledger - b.ours, list = [...rows.values()].filter((x) => x.parts.some((y) => y.amount)).sort((x, y) => (x.upto === y.upto ? x.to.localeCompare(y.to) || x.whose.localeCompare(y.whose) : x.upto < y.upto ? -1 : 1));
  for (const x of list) { x.parts = x.parts.filter((y) => y.amount); x.left = x.total; }
  if (others > 0) list.unshift({ kind, whose: '', to: list[0]?.to ?? OWES[kind], reference: null, upto: monthEnd(kind, addMonths(e.starts_on, -1)), label: 'From before payroll came here, or entered by hand', due: dueBy(kind, monthEnd(kind, addMonths(e.starts_on, -1)), e.quarterly), parts: [{ name: 'Already on the account', amount: others }], total: others, left: others });
  const settle = (xs: Owed[], pot: number) => { for (const x of xs) if (x.left < 0) { pot -= x.left; x.left = 0; } for (const x of xs) { const n = Math.min(pot, x.left); x.left -= n; pot -= n; } if (pot && xs.length) xs.at(-1)!.left -= pot; return xs.length ? 0 : pot; };
  // Money sent for one deduction can't settle another, but something entered by hand could belong to any of them.
  let loose = Math.max(0, -others);
  if (kind === 'pay_other') for (const w of new Set(list.map((x) => x.whose))) settle(list.filter((x) => x.whose === w), paid.find((x) => x.whose === w)?.amount ?? 0);
  else loose += sum(paid, (x) => x.amount);
  if (loose) settle(list, loose);
  return { rows: list, left: sum(list, (x) => x.left), ledger: b.ledger, others, detail: sum([...rows.values()], (x) => x.total) - sum(paid, (x) => x.amount), ours: b.ours };
}

/** What to quote to HMRC. Four figures for the month go on the end when it is paid early or late. */
export function payeReference(accounts: string, upto: Day, on: Day, quarterly = false): string {
  const m = taxMonth(upto), n = quarterly ? Math.ceil(m / 3) * 3 : m, end = taxMonthDates(taxYear(upto), n).end;
  return on > end && on < addMonths(end, 1) ? accounts : `${accounts}${String(taxYear(upto)).slice(2)}${String(n).padStart(2, '0')}`;
}

/** Records money sent to HMRC, the pension provider, a court or anybody else it was kept back for. */
export async function payOwed(ctx: Ctx, o: { kind: Owes; whose?: string; amount: number; date: Day; bankAccountId?: string | null; reference?: string | null }): Promise<{ id: string; journalId: string }> {
  need(ctx, 'payroll.run');
  if (!(o.amount > 0)) throw new UserError('Enter what was paid.');
  if (!isDay(o.date) || o.date > ctx.today) throw new UserError('Enter the day it was paid, today or earlier.');
  return inTx(ctx, async (c) => {
    const e = await employer(c), a = await payAccounts(c), s = await owedOf(c, o.kind), whose = o.kind === 'pay_other' ? o.whose ?? '' : '', mine = s.rows.filter((x) => x.whose === whose);
    if (o.kind === 'pay_other' && !whose) throw new UserError('Choose which deduction it was for.');
    const bank = await one<{ id: string; name: string; account_id: string }>(c, 'select id, name, account_id from bank_accounts where org_id = $1 and id = $2', [c.org.id, o.bankAccountId ?? e?.bank_account_id], 'Choose the account it was paid from.');
    let pot = o.amount;
    const covers = mine.filter((x) => x.left > 0).filter((x) => { const some = pot > 0; pot -= x.left; return some; }), first = covers[0], last = covers.at(-1), over = o.amount - sum(mine, (x) => x.left);
    if (over > 0) throw new UserError(mine.some((x) => x.left > 0) ? `Only ${money(sum(mine, (x) => x.left))} is owed. Check the amount.` : 'Nothing is owed there.');
    const when = !last ? '' : first === last ? last.label : o.kind === 'paye' ? `up to ${showDate(last.upto)}` : `${first.label} to ${last.label}`, date = await postingDate(c, o.date);
    // The ledger is read by more people than payroll is, so it doesn't say whose court order or loan this was.
    const j = await post(asSystem(c), { date, description: o.kind === 'paye' ? `PAYE and National Insurance paid to HMRC, ${when}` : o.kind === 'pensions' ? `Pension contributions paid, ${when}` : `Deductions from pay sent on, ${when}`, source: 'pay_payment', sourceId: a[o.kind].id, lines: [{ accountId: a[o.kind].id, debit: o.amount }, { accountId: bank.account_id, credit: o.amount }] });
    const [r] = await c.db.q<{ id: string }>('insert into pay_payments (org_id, kind, whose, date, amount, reference, bank_account_id, journal_id, created_by) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id', [c.org.id, o.kind, whose, date, o.amount, o.reference?.trim() || null, bank.id, j.id, c.system ? null : c.userId]);
    await audit(c, 'pay_payment', r.id, 'paid', `${money(o.amount)} paid to ${mine[0]?.to ?? OWES[o.kind]} from ${bank.name} on ${showDate(date)}`);
    await remindOwed(c);
    return { id: r.id, journalId: j.id };
  });
}
/** Several deductions sent on together, such as every child maintenance payment for a month. All of them are recorded, or none. */
export async function payEach(ctx: Ctx, each: { whose: string; amount: number }[], o: { date: Day; bankAccountId?: string | null }): Promise<number> {
  need(ctx, 'payroll.run');
  if (!each.length) throw new UserError('Choose what was paid.');
  await inTx(ctx, async (c) => { for (const x of each) await payOwed(c, { kind: 'pay_other', ...x, ...o }); });
  return sum(each, (x) => x.amount);
}
/** Where HMRC and the Department for Work and Pensions are paid. docs/uk-rules.md says where these were read. */
export const HMRC_BANK = { name: 'HMRC Cumbernauld', sort: '08 32 10', account: '12001039' };
export const DWP_BANK = { sort: '60 70 80', account: '10025634' };
/** Takes back a payment that was recorded by mistake, so it is owed again. */
export async function undoOwed(ctx: Ctx, id: string, why: string): Promise<void> {
  need(ctx, 'payroll.run');
  if (!why.trim()) throw new UserError('Say what happened.');
  await inTx(ctx, async (c) => {
    const p = await one<any>(c, "select * from pay_payments where org_id = $1 and id = $2 and kind <> 'wages' for update", [c.org.id, id], 'That payment was not found.');
    if (p.cancelled_on) throw new UserError('That payment has already been undone.');
    await undoPayment(c, { id: p.journal_id, date: p.date }, why.trim());
    await audit(c, 'pay_payment', id, 'undone', `${money(p.amount)} to ${OWES[p.kind as Owes]} is no longer recorded as paid: ${why.trim()}`);
    await remindOwed(c);
  });
}
/** Puts what is due in the next week on somebody's list, once for each place it goes, and takes it off when it has been paid. */
export async function remindOwed(c: Ctx): Promise<void> {
  if (!(await employer(c))) return;
  const a = await payAccounts(c), sys = asSystem(c);
  for (const kind of ['paye', 'pensions', 'pay_other'] as const) {
    const s = await owedOf(c, kind), soon = s.rows.filter((x) => x.left > 0 && x.due <= addDays(c.today, 7)), left = sum(soon, (x) => x.left), first = soon[0];
    if (!first) { await finishTasks(sys, 'pay_owed', a[kind].id); continue; }
    const title = kind === 'paye' ? `Pay HMRC ${money(left)}` : kind === 'pensions' ? `Pay ${money(left)} to ${first.to}` : `Send on ${money(left)} taken from pay`, had = await maybe<{ due_on: Day; title: string }>(c, "select due_on, title from tasks where org_id = $1 and kind = 'pay_owed' and entity_id = $2 and status = 'open'", [c.org.id, a[kind].id]);
    if (had && had.due_on === first.due && had.title === title) continue;
    if (had) await finishTasks(sys, 'pay_owed', a[kind].id);
    await raiseTask(sys, { kind: 'pay_owed', title, detail: `${soon.map((x) => `${kind === 'pay_other' ? `${x.to}, ` : ''}${x.label}: ${money(x.left)}`).join('. ')}. It has to arrive by ${showDate(first.due)}.`, entity: 'account', entityId: a[kind].id, role: 'management_accountant', due: first.due, high: first.due <= addDays(c.today, 2) });
  }
}

// Joins with the bank ----------------------------------------------------------------------------

/** Something payroll expects to leave the bank. The bank line that pays it settles it without anybody typing anything. */
export interface Expected { amount: number; from: Day; to: Day; text: string; kind: 'wages' | Owes; payee: string; /** What the payment should quote. */ quote: string | null; runId?: string; whose?: string; /** For pay: who it covers, when it isn't everybody still to be paid. */ people?: string[] }
export async function expected(c: Ctx): Promise<{ since: Day; whole: Expected[]; each: { runId: string; text: string; from: Day; to: Day; people: { id: string; amount: number; /** Whether the words on a bank line name them. */ named: (text: string) => boolean }[] }[] } | null> {
  const e = await employer(c), whole: Expected[] = [], each: NonNullable<Awaited<ReturnType<typeof expected>>>['each'] = [];
  if (!e) return null;
  const runs = await c.db.q<any>("select r.*, to_jsonb(x) as schedule, s.employee_id, w.first_names, w.last_name, s.workings->>'account' is not null as reach, s.net - coalesce((select sum(p.amount) from pay_payments p where p.run_id = r.id and p.employee_id = s.employee_id and p.cancelled_on is null), 0) as left_over from pay_runs r join pay_schedules x on x.id = r.schedule_id join payslips s on s.run_id = r.id join employees w on w.id = s.employee_id where r.org_id = $1 and r.status = 'approved' order by r.pay_day, r.number, w.number", [c.org.id]);
  for (const [runId, xs] of Map.groupBy(runs, (x) => x.id as string)) {
    const r = xs[0], owed = xs.filter((x) => x.left_over > 0).map((x) => ({ id: x.employee_id as string, amount: x.left_over as number, named: namingPerson(x.first_names, x.last_name) })), span = { from: addDays(r.bank_day, -5), to: addDays(r.bank_day, r.schedule.frequency === 'week' ? 6 : 13), text: `${r.number}, pay for ${runName(r, r.schedule)}` };
    if (!owed.length) continue;
    // A file for the bank only has the people with an account, and the others are paid another way.
    const filed = r.as_one !== null ? owed.filter((x) => xs.find((y) => y.employee_id === x.id)!.reach) : owed, part = filed.length && filed.length < owed.length ? filed : owed;
    if (r.as_one === null ? e.each_person : !r.as_one) each.push({ runId, ...span, people: part }); else whole.push({ amount: sum(part, (x) => x.amount), kind: 'wages', payee: '', quote: null, runId, ...(part === owed ? {} : { people: part.map((x) => x.id) }), ...span });
  }
  for (const kind of ['paye', 'pensions', 'pay_other'] as const) for (const [whose, xs] of Map.groupBy((await owedOf(c, kind)).rows.filter((x) => x.left > 0), (x) => x.whose)) {
    // One month, several together, or everything up to now. What is paid settles the oldest first whichever it was.
    const ways = new Map<number, Owed>();
    let run = 0;
    for (const x of xs) { if (!ways.has(x.left)) ways.set(x.left, x); run += x.left; if (!ways.has(run)) ways.set(run, x); }
    for (const [amount, x] of ways) whole.push({ amount, kind, whose, payee: x.to, quote: x.reference, from: addDays(addMonths(x.upto, -1), 1), to: addMonths(x.due, 3), text: kind === 'paye' ? `PAYE and National Insurance for ${x.label}` : `${x.to}, ${x.label}` });
  }
  return { since: e.starts_on, whole, each };
}

/** What payroll will take from the bank, from what has been worked out so far. Later months repeat the latest pay. Null when payroll isn't run here. */
export async function payCash(ctx: Ctx, from: Day, end: Day): Promise<{ date: Day; what: string; amount: number; href: string }[] | null> {
  const e = await employer(ctx), out: { date: Day; what: string; amount: number; href: string }[] = [];
  const last = e && await ctx.db.q<any>("select distinct on (r.schedule_id) r.*, (select coalesce(sum(net),0) from payslips s where s.run_id = r.id) as net from pay_runs r where r.org_id = $1 and r.kind = 'regular' and r.status <> 'cancelled' order by r.schedule_id, r.pay_day desc, r.number desc", [ctx.org.id]);
  if (!e || !last?.length) return null;
  const put = (date: Day, what: string, amount: number, href = '/payroll') => { if (date <= end && amount) out.push({ date, what, amount: -amount, href }); };
  const sides = { paye: new Map<Day, number>(), pensions: new Map<Day, number>(), pay_other: new Map<Day, number>() }, add = (k: Owes, pays: Day, n: number) => { const d = monthEnd(k, pays); sides[k].set(d, (sides[k].get(d) ?? 0) + n); };
  const open = await ctx.db.q<any>("select r.*, to_jsonb(x) as schedule, q.* from pay_runs r join pay_schedules x on x.id = r.schedule_id cross join lateral (select coalesce(sum(s.net - coalesce((select sum(p.amount) from pay_payments p where p.run_id = r.id and p.employee_id = s.employee_id and p.cancelled_on is null), 0)),0) as owed, coalesce(sum(s.tax + s.ni_employee + s.student + s.postgrad + s.class1a),0) as due, coalesce(sum(s.ni_employer),0) as own, coalesce(sum(s.pension_employee + s.pension_employer),0) as pension, coalesce(sum(s.taken + s.deducted),0) as other from payslips s where s.run_id = r.id) q where r.org_id = $1 and r.status in ('draft','submitted','approved') order by r.pay_day, r.number", [ctx.org.id]);
  // The allowance is used up as the year goes on, so it can't just be repeated. All of it goes back if they stop claiming.
  const used = new Map<number, number>(), spare = (y: number, own: number): number => { const got = used.get(y) ?? 0, n = e.allowance ? Math.min(own, Math.max(0, (YEARS[y] ?? Object.values(YEARS).at(-1)!).allowance - got)) : -got; used.set(y, got + n); return n; };
  for (const u of await ctx.db.q<{ y: number; n: number }>(`select tax_year as y, sum(allowance) as n from pay_runs where org_id = $1 and status in ${STANDS} group by 1`, [ctx.org.id])) used.set(u.y, u.n);
  if (e.before.year) used.set(e.before.year, (used.get(e.before.year) ?? 0) + (e.before.allowance ?? 0));
  const count = (pays: Day, r: any) => { add('paye', pays, r.due + r.own - spare(taxYear(pays), r.own)); add('pensions', pays, r.pension); add('pay_other', pays, r.other); };
  for (const r of open) { put(r.bank_day <= from ? addDays(from, 1) : r.bank_day, `Net pay, ${runName(r, r.schedule)}`, r.owed, `/payroll/runs/${r.id}`); if (r.status !== 'approved') count(r.pay_day, r); }
  const each = await ctx.db.q<any>('select run_id, sum(net) as net, sum(tax + ni_employee + student + postgrad + class1a) as due, sum(ni_employer) as own, sum(pension_employee + pension_employer) as pension, sum(taken + deducted) as other from payslips where org_id = $1 and run_id = any($2::uuid[]) group by run_id', [ctx.org.id, last.map((r) => r.id)]);
  const later: { pays: Day; bank: Day; what: string; r: any }[] = [];
  for (const s of (await schedules(ctx)).filter((x) => x.active)) {
    const l = last.find((r) => r.schedule_id === s.id), t = l && each.find((x) => x.run_id === l.id);
    if (!t) continue;
    for (let p = nextPeriod(s, periodOn(s, l.starts_on)); p.bank <= end; p = nextPeriod(s, p)) later.push({ pays: p.pays, bank: p.bank, what: `Net pay, ${runName({ kind: 'regular', starts_on: p.start, ends_on: p.end, pay_day: p.pays }, s)}`, r: t });
  }
  for (const x of later.sort((a, b) => (a.pays < b.pays ? -1 : 1))) { put(x.bank <= from ? addDays(from, 1) : x.bank, x.what, x.r.net); count(x.pays, x.r); }
  const names = { paye: 'PAYE and National Insurance', pensions: 'Pension contributions', pay_other: 'Deductions from pay' };
  for (const k of ['paye', 'pensions', 'pay_other'] as const) {
    const known = new Map<Day, number>(), { rows, others } = await owedOf(ctx, k);
    // What was on the account before, or was entered by hand, isn't pay from any month that payroll knows about.
    if (others > 0 && rows[0].left) put(rows[0].due <= from ? addDays(from, 7) : rows[0].due, `${names[k]} already on the account`, rows[0].left, '/payroll/owed');
    for (const x of others > 0 ? rows.slice(1) : rows) if (x.left) known.set(x.upto, (known.get(x.upto) ?? 0) + x.left);
    for (const upto of [...new Set([...known.keys(), ...sides[k].keys()])].sort()) { const due = dueBy(k, upto, e.quarterly); put(due <= from ? addDays(from, 7) : due, `${names[k]}, ${labelOf(k, upto)}`, (known.get(upto) ?? 0) + (sides[k].get(upto) ?? 0), '/payroll/owed'); }
  }
  return out;
}

export interface PayCheck { key: string; title: string; state: 'done' | 'todo' | 'note'; detail: string; href: string }
/** What month end needs from payroll. Nothing when payroll isn't run here. */
export async function payChecks(ctx: Ctx, p: { start_date: Day; end_date: Day; name: string }): Promise<PayCheck[]> {
  const e = await employer(ctx);
  if (!e || e.starts_on > p.end_date) return [];
  const out: PayCheck[] = [], missing: string[] = [], had: string[] = [];
  for (const s of await schedules(ctx)) for (let k = periodOn(s, addMonths(p.start_date, -1)); (k.end < k.pays ? k.end : k.pays) <= p.end_date; k = nextPeriod(s, k)) {
    if ((k.end < k.pays ? k.end : k.pays) < p.start_date || k.pays < e.starts_on) continue;
    if (!(await maybe(ctx, 'select 1 from employees where org_id = $1 and schedule_id = $2 and started_on <= $3 and paid_from <= $3 and not once and (left_on is null or left_on >= $4) limit 1', [ctx.org.id, s.id, k.end, k.start]))) continue;
    const ok = await maybe(ctx, `select 1 from pay_runs where org_id = $1 and schedule_id = $2 and starts_on = $3 and kind = 'regular' and status in ${STANDS}`, [ctx.org.id, s.id, k.start]);
    (ok ? had : missing).push(runName({ kind: 'regular', starts_on: k.start, ends_on: k.end, pay_day: k.pays }, s));
  }
  if (missing.length || had.length) out.push({ key: 'pay', title: 'Payroll approved', state: missing.length ? 'todo' : 'done', detail: missing.length ? `Pay for ${few(missing, 3)} hasn't been approved, so its cost isn't in ${p.name}.` : `Pay for ${few(had, 3)} is in the ledger.`, href: '/payroll' });
  const off: string[] = [], late: string[] = [], hand: string[] = [];
  for (const k of ['paye', 'pensions', 'pay_other'] as const) {
    const s = await owedOf(ctx, k, p.end_date);
    if (s.ours !== s.detail) off.push(`${OWES[k]} by ${money(Math.abs(s.ours - s.detail))}`);
    for (const x of s.rows) if (x.left > 0 && x.due <= p.end_date) late.push(`${x.to}, ${money(x.left)}`);
    const [m] = await ctx.db.q<{ n: number; code: string | null }>(`select count(distinct j.id) as n, min(a.code) as code from journal_lines l join journals j on j.id = l.journal_id join accounts a on a.id = l.account_id where j.org_id = $1 and a.control = $2 and j.status = 'posted' and j.date between $3 and $4 and j.source = 'manual'`, [ctx.org.id, k, e.starts_on > p.start_date ? e.starts_on : p.start_date, p.end_date]);
    if (m.n) hand.push(`${m.n} on ${m.code}`);
  }
  const w = await wagesOwed(ctx, p.end_date);
  if (w.ours !== w.detail) off.push(`net pay by ${money(Math.abs(w.ours - w.detail))}`);
  out.push({ key: 'pay_ledger', title: 'Payroll agreed to the ledger', state: off.length ? 'todo' : hand.length ? 'note' : 'done', detail: off.length ? `The payslips and the ledger differ for ${off.join(', ')}.` : hand.length ? `The payslips agree. Journals were also entered by hand to the accounts payroll uses: ${hand.join(', ')}.` : 'Net pay, PAYE, pensions and other deductions agree with the payslips.', href: '/payroll/owed' });
  if (late.length) out.push({ key: 'pay_late', title: 'Money taken from pay sent on', state: 'note', detail: `Overdue at the end of ${p.name}: ${few(late, 3)}.`, href: '/payroll/owed' });
  return out;
}
/** Net pay that has been approved and not yet paid, by the payslips and by the ledger. */
export async function wagesOwed(ctx: Ctx, at: Day): Promise<{ detail: number; ours: number }> {
  const [d] = await ctx.db.q<{ net: number; paid: number }>(`select (select coalesce(sum(s.net),0) from payslips s join pay_runs r on r.id = s.run_id where s.org_id = $1 and ${STOOD}) as net,
    (select coalesce(sum(p.amount),0) from pay_payments p where p.org_id = $1 and p.kind = 'wages' and p.date <= $2 and (p.cancelled_on is null or (select j.date from journals j where j.id = p.cancel_journal_id) > $2)) as paid`, [ctx.org.id, at]);
  const [l] = await ctx.db.q<{ ours: number }>(`select coalesce(sum(l.credit - l.debit),0) as ours from journal_lines l join journals j on j.id = l.journal_id join accounts a on a.id = l.account_id where j.org_id = $1 and a.control = 'wages' and j.status = 'posted' and j.date <= $2 and ${OURS}`, [ctx.org.id, at]);
  return { detail: d.net - d.paid, ours: l.ours };
}
