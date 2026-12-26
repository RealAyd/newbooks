import { randomUUID } from 'node:crypto';
import { Ctx, UserError, asSystem, inTx, need } from '../context';
import { audit, automated, finishTasks, insertAll, knowsFiles, maybe, nextNumber, one, raiseTask, signOff, turnedDown, unsend } from '../core';
import { NewJournal, chosen, post, postingDate, reverse } from './ledger';
import { onPaper, paperwork, sendSlips, takeBack } from './pay-papers';
import { remindHmrc } from './paye-filing';
import { EmployeeRow, EmployerRow, STANDS, ScheduleRow, asEmployer, cameWithPay, decideAll, employer, fullName, load, payAccounts, schedules, theEmployer, yearFor } from './pay-records';
import { Built, Flag, NO_HOURS, Person, Typed, build, firstPeriod, periodName } from '../payroll/build';
import { Period, Schedule, nextPeriod, periodOn, taxMonth, taxPeriod, taxYear, taxYearName, workingDay } from '../payroll/calendar';
import { STANDING } from '../payroll/deductions';
import { Working, explain } from '../payroll/explain';
import { LEAVE, Leave, isFamily } from '../payroll/leave';
import { LINES, LineKind, STATUTORY } from '../payroll/slip';
import { levyDue } from '../payroll/rti';
import { LAST } from '../payroll/years';
import type { Scheme } from '../payroll/deductions';
import { Day, addDays, addMonths, isDay, showDate } from '@/lib/dates';
import { parseCsv } from '@/lib/csv';
import { bp, lineTotal, money, parseHours, sum } from '@/lib/money';
import { few, linesOf, listed, plain, upper } from '@/lib/words';

export interface Run { /** Whether it leaves the bank as one amount, once a file has been made for it. */ as_one: boolean | null; files: number; filed_at: string | null; filed_by: string | null;
  id: string; number: string; schedule_id: string; kind: 'regular' | 'extra'; starts_on: Day; ends_on: Day; pay_day: Day; bank_day: Day; tax_year: number; tax_month: number;
  status: 'draft' | 'submitted' | 'approved' | 'paid' | 'cancelled'; submitted_by: string | null; approved_by: string | null; one_person: boolean; sent_back_by: string | null; sent_back_why: string | null; cancelled_why: string | null;
  allowance: number; recovered: number; compensation: number; levy: number; flags: RunFlag[]; bank_account_id: string | null; journal_id: string | null; paid_on: Day | null;
}
export interface RunFlag extends Flag { employeeId?: string; name?: string }
// Pay runs ---------------------------------------------------------------------------------------

const getRun = (c: Ctx, id: string, lock = true): Promise<Run & { schedule: ScheduleRow }> => one(c, `select r.*, to_jsonb(s) as schedule from pay_runs r join pay_schedules s on s.id = r.schedule_id where r.org_id = $1 and r.id = $2${lock ? ' for update of r' : ''}`, [c.org.id, id], 'That pay run was not found.');
export const runName = (r: Pick<Run, 'kind' | 'starts_on' | 'ends_on' | 'pay_day'>, s: Pick<Schedule, 'frequency'>): string => (r.kind === 'extra' ? `extra pay on ${showDate(r.pay_day)}` : periodName(s, { start: r.starts_on, end: r.ends_on }));
interface Worked { made: { p: Person & { row: EmployeeRow }; b: Built }[]; flags: RunFlag[] }

/** Works out everybody's pay for a run from what is on record now. Nothing is saved. */
async function workOut(c: Ctx, r: Run & { schedule: ScheduleRow }): Promise<Worked> {
  const e = await theEmployer(c), y = yearFor(r.pay_day), flags: RunFlag[] = [];
  const typed = Map.groupBy(await c.db.q<any>('select s.employee_id, l.*, u.name as who from payslip_lines l join payslips s on s.id = l.payslip_id join users u on u.id = l.by_hand where l.org_id = $1 and s.run_id = $2 order by l.line_no', [c.org.id, r.id]), (l) => l.employee_id as string);
  const ids = r.kind === 'extra' ? await c.db.q<{ id: string }>('select employee_id as id from payslips where org_id = $1 and run_id = $2', [c.org.id, r.id])
    : await c.db.q<{ id: string }>('select id from employees where org_id = $1 and schedule_id = $2 and started_on <= $3 and paid_from <= $3 and not once and (left_on is null or left_on >= $4)', [c.org.id, r.schedule_id, r.ends_on, addMonths(r.starts_on, -15)]);
  const made: Worked['made'] = [], theirs = new Map((r.kind === 'regular' ? await onDays(c, r.schedule_id) : []).map((t) => [t.id, t]));
  for (const p of await load(c, ids.map((x) => x.id), r.id)) {
    const flag = (level: Flag['level'], text: string) => flags.push({ level, text, employeeId: p.id, name: p.name }), had = theirs.get(p.id)?.paid;
    // Tax is worked out on the year so far, so this can't go before what they had on the pay days they have moved from.
    if (had && had > r.pay_day) { flag('look', `They have been paid on ${showDate(had)}, on the pay days they had before, so they can't be paid on ${showDate(r.pay_day)}. Whatever they are owed for ${runName(r, r.schedule)} comes with their next pay.`); continue; }
    if (!p.pay.length) { flag('stop', 'What they are paid hasn\'t been entered.'); continue; }
    // Without these the code's allowance for every month since April would count against this pay alone.
    if (!p.before && !p.past.length && r.tax_year === taxYear(e.starts_on) && cameWithPay(e, p.row)) flag('stop', `Enter what they were paid from ${showDate(`${r.tax_year - 1}-04-06`)} until ${showDate(addDays(p.paidFrom, -1))}, because tax is worked out on the year so far. Enter zeros if it was nothing.`);
    const b = build(p, { kind: r.kind, schedule: r.schedule, period: { start: r.starts_on, end: r.ends_on, pays: r.pay_day }, y }, asEmployer(e), (typed.get(p.id) ?? []).map((l): Typed => ({ key: l.key, kind: l.kind, name: l.name, amount: l.amount, quantity: l.quantity, rate: l.rate, accountId: l.account_id, note: l.note, by: l.who })));
    if (r.kind === 'regular' && !b.due && !b.after) { flag('note', `Already paid for ${runName(r, r.schedule)} on other pay days, so they aren't in this run.`); continue; }
    if (r.kind === 'regular' && b.after) {
      // Somebody who left before this period is only here when something is still due to them.
      if (!b.lines.length) continue;
      if (b.slip.gross <= 0) { flag('look', `They left on ${showDate(p.left)}, and have been paid ${money(-b.slip.gross)} too much. Ask them for it back, because there is no pay to take it from.`); continue; }
    }
    made.push({ p, b });
  }
  return { made, flags };
}
const LINE_COLS = { id: 'uuid', payslip_id: 'uuid', line_no: 'int', key: 'text', kind: 'text', name: 'text', amount: 'bigint', quantity: 'numeric', rate: 'bigint', item_id: 'uuid', absence_id: 'uuid', account_id: 'uuid', by_hand: 'uuid', was: 'bigint', note: 'text' };
const SLIP_COLS = { id: 'uuid', run_id: 'uuid', employee_id: 'uuid', department_id: 'uuid', fund_id: 'uuid', tax_code: 'text', tax_week1: 'boolean', ni_letter: 'text', frequency: 'text', after_leaving: 'boolean', final: 'boolean', loan_plan: 'text', postgrad_loan: 'boolean', pension_relief: 'text', enrolled_on: 'date', hours: 'numeric',
  gross: 'bigint', taxable: 'bigint', niable: 'bigint', tax: 'bigint', ni_employee: 'bigint', ni_employer: 'bigint', at_lel: 'bigint', to_pt: 'bigint', to_uel: 'bigint', student: 'bigint', postgrad: 'bigint', pension_on: 'bigint', pension_employee: 'bigint', pension_employer: 'bigint', pension_given: 'bigint', class1a: 'bigint', taken: 'bigint', deducted: 'bigint', net: 'bigint', workings: 'jsonb', flags: 'jsonb' };
/** The figures on a payslip, as they are stored. */
const figures = ({ p, b }: Worked['made'][number]) => ({
  employee_id: p.id, department_id: b.pay?.departmentId ?? null, fund_id: b.pay?.fundId ?? null, tax_code: b.code, tax_week1: b.week1, ni_letter: b.letter, frequency: b.in.frequency, after_leaving: b.after, final: b.final, loan_plan: b.slip.student ? p.plan : null, postgrad_loan: !!b.slip.postgrad,
  pension_relief: b.slip.pension ? b.in.scheme?.relief ?? null : null, enrolled_on: b.enrolled, hours: b.hours, gross: b.slip.gross, taxable: b.slip.taxable, niable: b.slip.niable, tax: b.slip.tax.tax, ni_employee: b.slip.ni.employee, ni_employer: b.slip.ni.employer, at_lel: b.slip.ni.atLel, to_pt: b.slip.ni.toPt, to_uel: b.slip.ni.toUel,
  student: b.slip.student, postgrad: b.slip.postgrad, pension_on: b.slip.pension?.on ?? 0, pension_employee: b.slip.pension?.employee ?? 0, pension_employer: b.slip.pension?.employer ?? 0, pension_given: b.given, class1a: b.slip.class1a, taken: sum(b.slip.taken, (t) => t.amount + t.fee), deducted: b.slip.deducted, net: b.slip.net,
});
export interface Workings {
  tax: { due: number; free: number; taxable: number; bands: { amount: number; rate: number; tax: number }[]; cumulative: boolean; limited: boolean }; before: { taxable: number; tax: number }; number: number; limits: Built['slip']['limits'];
  director: { weeks: number; way: string } | null; standing: string; scheme: Scheme | null; attachable: number; sortCode: string | null; account: string | null; accountName: string | null; refund: boolean; /** Who and where they were on the day, so a payslip never changes. */ who: { name: string; lines: string[]; nino: string | null }; /** How each deduction was worked out, for anybody who opens the payslip. */ steps: Working[]; /** What their pension was before they were put back in it. */ out: { from: Day | null; left: Day | null; refund: boolean; why: string | null } | null;
}
async function save(c: Ctx, r: Run, w: Worked): Promise<void> {
  const people = new Map((await c.db.q<{ id: string; by: string; key: string }>('select s.employee_id as id, l.by_hand as by, l.key from payslip_lines l join payslips s on s.id = l.payslip_id where l.org_id = $1 and s.run_id = $2 and l.by_hand is not null', [c.org.id, r.id])).map((x) => [`${x.id} ${x.key}`, x.by]));
  for (const t of ['payslip_orders', 'payslip_lines']) await c.db.q(`delete from ${t} where org_id = $1 and payslip_id in (select id from payslips where org_id = $1 and run_id = $2)`, [c.org.id, r.id]);
  // Whoever has a payslip open is still looking at the same one afterwards.
  const had = new Map((await c.db.q<{ id: string; who: string }>('delete from payslips where org_id = $1 and run_id = $2 returning id, employee_id as who', [c.org.id, r.id])).map((x) => [x.who, x.id]));
  const slips = w.made.map((m) => ({ ...m, id: had.get(m.p.id) ?? randomUUID() }));
  await insertAll(c, 'payslips', SLIP_COLS, slips.map(({ id, p, b }) => ({
    id, run_id: r.id, ...figures({ p, b }), flags: b.flags,
    workings: { tax: { due: b.slip.tax.due, free: b.slip.tax.free, taxable: b.slip.tax.taxable, bands: b.slip.tax.bands, cumulative: b.slip.tax.cumulative, limited: b.slip.tax.limited }, before: { taxable: b.in.before.taxable, tax: b.in.before.tax }, number: b.after ? 1 : taxPeriod(b.in.pays, b.in.frequency).told, limits: b.slip.limits, director: b.in.director ? { weeks: b.in.director.weeks, way: b.in.director.way } : null, standing: b.standing, scheme: b.in.scheme, attachable: b.slip.attachable, sortCode: p.row.sort_code, account: p.row.account_number, accountName: p.row.account_name, refund: !!b.in.refund, who: { name: p.name, lines: linesOf(p.row.address, p.row.postcode, p.row.country), nino: p.nino },
      steps: explain(b.in, b.slip, { orders: new Map(p.orders.map((o) => [o.id, o])), noPension: p.pension === 'out' ? `They left the pension${p.pensionLeft ? ` on ${showDate(p.pensionLeft)}` : ''}.` : p.pension === 'none' ? 'They aren\'t assessed for the pension.' : b.after ? 'Nothing is due after they have left.' : `${STANDING[b.standing]}.` }),
      out: b.enrolled && p.pension === 'out' ? { from: p.pensionFrom, left: p.pensionLeft, refund: p.refund, why: p.row.pension_why } : null } satisfies Workings,
  })));
  await insertAll(c, 'payslip_lines', LINE_COLS, slips.flatMap(({ id, p, b }) => b.lines.map((l, i) => ({ id: randomUUID(), payslip_id: id, line_no: i + 1, key: l.key, kind: l.kind, name: l.name, amount: l.amount, quantity: l.quantity ?? null, rate: l.rate ?? null, item_id: l.itemId ?? null, absence_id: l.absenceId ?? null, account_id: l.accountId ?? null, by_hand: l.by ? people.get(`${p.id} ${l.key}`) : null, was: l.by ? l.was ?? null : null, note: l.by ? l.note ?? null : null }))));
  await insertAll(c, 'payslip_orders', { payslip_id: 'uuid', order_id: 'uuid', amount: 'bigint', fee: 'bigint', asked: 'bigint', protect: 'bigint', behind: 'bigint', guard: 'bigint' }, slips.flatMap(({ id, b }) => b.slip.taken.map(({ id: order_id, ...t }) => ({ payslip_id: id, order_id, ...t }))));
  await c.db.q('update pay_runs set flags = $2 where id = $1', [r.id, JSON.stringify(w.flags)]);
}
/** Works a draft out again. Whatever somebody typed is kept. */
export async function refresh(c: Ctx, runId: string): Promise<void> {
  const r = await getRun(c, runId);
  if (r.status !== 'draft') return;
  // An average that couldn't be known when time away was recorded may be known now.
  for (const x of await c.db.q<{ id: string }>("select distinct a.employee_id as id from absences a join employees e on e.id = a.employee_id where a.org_id = $1 and e.schedule_id = $2 and a.entitled and a.awe is null and not a.void and a.kind not in ('unpaid','strike')", [c.org.id, r.schedule_id])) await decideAll(c, x.id, 'open');
  await save(c, r, await workOut(c, r));
}
/** After a change to somebody's record, every draft they could be in is worked out again. */
export async function redraft(c: Ctx): Promise<void> {
  for (const r of await c.db.q<{ id: string }>("select id from pay_runs where org_id = $1 and status = 'draft' order by pay_day, number", [c.org.id])) await refresh(c, r.id);
}

/** Somebody who is paid on some pay days, with what settles which of them there is anything to pay them on. */
interface Theirs { id: string; /** The first day paid here. */ from: Day; left: Day | null; /** Family pay that goes on after they have left. */ family: [Day, Day][]; /** The last day they have been paid for, whichever pay days it was on. */ upto: Day | null; /** The last pay day they have had on other pay days than these. */ paid: Day | null }
const onDays = (c: Ctx, scheduleId: string): Promise<Theirs[]> => c.db.q<Theirs>(`select e.id, greatest(e.started_on, e.paid_from) as "from", e.left_on as "left", f.family, h.upto, h.paid from employees e
  left join lateral (select coalesce(jsonb_agg(jsonb_build_array(a.starts_on, least(a.ends_on + 6, a.starts_on + 272))), '[]') as family from absences a where a.employee_id = e.id and e.left_on is not null and not e.died and a.entitled and not a.void and a.kind in (${(Object.keys(LEAVE) as Leave[]).filter(isFamily).map((k) => `'${k}'`).join(',')})) f on true
  left join lateral (select max(r.ends_on) as upto, max(r.pay_day) filter (where r.schedule_id <> $2) as paid from payslips s join pay_runs r on r.id = s.run_id where s.employee_id = e.id and r.kind = 'regular' and r.status in ${STANDS}) h on true
  where e.org_id = $1 and e.schedule_id = $2 and not e.once order by e.id`, [c.org.id, scheduleId]);
/** They work, or have family pay after leaving, on a day in this period that nobody has paid them for. */
const dueIn = (t: Theirs, p: Period): boolean => {
  const to = t.left === null || t.left > p.end || t.family.some(([a, b]) => a <= p.end && b >= p.start) ? p.end : t.left;
  return t.from <= p.end && to >= p.start && !(t.upto && t.upto >= to) && !(t.paid && t.paid > p.pays);
};
/** They have worked, or will, on a day in this period or a later one that nobody has paid them for. */
const worksFrom = (t: Theirs, p: Period): boolean => t.left === null || (t.left >= p.start && !(t.upto && t.upto >= t.left));
interface Next { period: Period; /** Who there is to pay in it. */ who: Theirs[]; /** Everybody who has worked, or will, in it or after it without having been paid. */ working: Theirs[] }
/**
 * The next pay period that has somebody to pay and no run yet. One in which nobody was due anything is passed over, and isn't gone back
 * to: if somebody turns out to have worked then, it comes to them as back pay.
 */
async function nextPay(c: Ctx, s: ScheduleRow, e: EmployerRow): Promise<Next | null> {
  const [runs, all] = await Promise.all([c.db.q<{ d: Day; gone: boolean }>("select starts_on as d, bool_and(status = 'cancelled') as gone from pay_runs where org_id = $1 and schedule_id = $2 and kind = 'regular' group by starts_on", [c.org.id, s.id]), onDays(c, s.id)]);
  const had = new Map(runs.map((r) => [r.d, r.gone])), last = runs.filter((r) => !r.gone).map((r) => r.d).sort().at(-1) ?? '';
  for (let p = firstPeriod(s, e.starts_on); ; p = nextPeriod(s, p)) {
    if (!all.some((t) => worksFrom(t, p) || t.family.some(([, b]) => b >= p.start))) return null;
    if (!(had.get(p.start) ?? p.start > last)) continue;
    const who = all.filter((t) => dueIn(t, p));
    if (who.length) return { period: p, who, working: all.filter((t) => worksFrom(t, p)) };
  }
}
export const nextUnpaid = async (c: Ctx, s: ScheduleRow, e: EmployerRow): Promise<Period | null> => (await nextPay(c, s, e))?.period ?? null;
/** The first pay day, up to and including `to`, that there is somebody to pay on and no run for yet. */
export async function expected(c: Ctx, s: ScheduleRow, e: EmployerRow, to: Day): Promise<Day | null> {
  const p = await nextUnpaid(c, s, e);
  return p && p.pays <= to ? p.pays : null;
}
/** Everybody whose work hasn't all been paid for, on some pay days. Family pay after they left doesn't count. */
export const stillToPay = async (c: Ctx, s: ScheduleRow, e: EmployerRow): Promise<string[]> => ((await nextPay(c, s, e))?.working ?? []).map((t) => t.id);
async function addRun(c: Ctx, s: ScheduleRow, p: Period, kind: Run['kind']): Promise<string> {
  yearFor(p.pays);
  const number = await nextNumber(c, 'payroll');
  const [r] = await c.db.q<{ id: string }>('insert into pay_runs (org_id, number, schedule_id, kind, starts_on, ends_on, pay_day, bank_day, tax_year, tax_month) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning id', [c.org.id, number, s.id, kind, p.start, p.end, p.pays, p.bank, taxYear(p.pays), taxMonth(p.pays)]);
  return r.id;
}
/** Works out the next pay for a schedule, ready for somebody to check. */
export async function prepareRun(ctx: Ctx, scheduleId: string): Promise<{ id: string; number: string }> {
  need(ctx, 'payroll.run');
  return inTx(ctx, async (c) => {
    const e = await theEmployer(c), s = await one<ScheduleRow>(c, 'select * from pay_schedules where org_id = $1 and id = $2', [c.org.id, scheduleId], 'Choose how often they are paid.');
    if (!s.active) throw new UserError(`${s.name} isn't used any more. Start using it again under Payroll settings.`);
    const before = await maybe<{ number: string }>(c, "select number from pay_runs where org_id = $1 and schedule_id = $2 and kind = 'regular' and status = 'draft' order by pay_day limit 1", [c.org.id, s.id]);
    if (before) throw new UserError(`${before.number} is still being checked. Finish that one first.`);
    const p = await nextUnpaid(c, s, e);
    if (!p) throw new UserError(`Nobody on ${s.name} has any pay due.`);
    if (p.start > addMonths(c.today, 2)) throw new UserError(`The next pay is for ${periodName(s, p)}, which is too far ahead.`);
    const id = await addRun(c, s, p, 'regular');
    await refresh(c, id);
    const r = await getRun(c, id), n = await c.db.q<{ id: string }>('select id from payslips where run_id = $1', [id]);
    for (const x of n) await automated(asSystem(c), 'payslip', 'payslip', x.id);
    await audit(c, 'pay_run', id, 'prepared', `${r.number} worked out for ${runName(r, s)}: ${n.length} ${n.length === 1 ? 'person' : 'people'}`);
    await raiseTask(asSystem(c), { kind: 'check_pay', title: `Check pay for ${runName(r, s)}`, detail: `${r.number} has been worked out for ${n.length} ${n.length === 1 ? 'person' : 'people'}, to be paid on ${showDate(r.bank_day)}. Enter any hours or changes, look at what it points out, then send it for approval.`, entity: 'pay_run', entityId: id, role: 'management_accountant', due: sooner(addDays(r.bank_day, -3), c.today) });
    return { id, number: r.number };
  });
}
const sooner = (d: Day, least: Day): Day => (d < least ? least : d);

/** A payment outside the usual pay days, for people who are named. Its lines are typed. */
export async function prepareExtra(ctx: Ctx, o: { scheduleId: string; payDay: Day; employeeIds: string[] }): Promise<{ id: string; number: string }> {
  need(ctx, 'payroll.run');
  if (!isDay(o.payDay) || o.payDay < addMonths(ctx.today, -1)) throw new UserError('Choose the day they will be paid.');
  if (!o.employeeIds.length) throw new UserError('Choose who to pay.');
  return inTx(ctx, async (c) => {
    const e = await theEmployer(c), s = await one<ScheduleRow>(c, 'select * from pay_schedules where org_id = $1 and id = $2', [c.org.id, o.scheduleId]);
    if (o.payDay < e.starts_on) throw new UserError(`Pay before ${showDate(e.starts_on)} was worked out somewhere else.`);
    const who = await c.db.q<{ id: string; schedule_id: string }>('select id, schedule_id from employees where org_id = $1 and id = any($2::uuid[])', [c.org.id, o.employeeIds]);
    const had = await maybe<EmployeeRow & { run: string }>(c, "select e.*, r.number as run from employees e join payslips s on s.employee_id = e.id join pay_runs r on r.id = s.run_id where e.org_id = $1 and e.id = any($2::uuid[]) and e.once and r.status <> 'cancelled' order by r.number limit 1", [c.org.id, o.employeeIds]);
    if (had) throw new UserError(`${fullName(had)} was taken on for one payment, and ${had.run} has it. If there is more work for them, add them again.`);
    if (who.length !== new Set(o.employeeIds).size || who.some((x) => x.schedule_id !== s.id)) throw new UserError('Choose people who are paid on the same days.');
    const next = await nextUnpaid(c, s, e);
    if (next && next.pays <= o.payDay && next.pays >= e.starts_on) throw new UserError(`Work out the pay for ${periodName(s, next)} first. Each payslip carries on from the one before.`);
    await notBefore(c, who.map((x) => x.id), o.payDay, null);
    // It belongs to the week or month it is paid in, with whatever else was paid for it.
    let p = periodOn(s, addMonths(o.payDay, -2));
    while (nextPeriod(s, p).pays <= o.payDay) p = nextPeriod(s, p);
    if (s.frequency === 'month' && p.pays.slice(0, 7) < o.payDay.slice(0, 7)) p = nextPeriod(s, p);
    const id = await addRun(c, s, { ...p, pays: o.payDay, bank: workingDay(o.payDay) }, 'extra'), r = await getRun(c, id);
    await insertAll(c, 'payslips', { ...SLIP_COLS }, who.map((x) => ({ id: randomUUID(), run_id: id, employee_id: x.id, tax_code: '0T', tax_week1: true, ni_letter: 'A', frequency: s.frequency, after_leaving: false, final: false, postgrad_loan: false, gross: 0, taxable: 0, niable: 0, tax: 0, ni_employee: 0, ni_employer: 0, at_lel: 0, to_pt: 0, to_uel: 0, student: 0, postgrad: 0, pension_on: 0, pension_employee: 0, pension_employer: 0, pension_given: 0, class1a: 0, taken: 0, deducted: 0, net: 0, workings: {}, flags: [] })));
    await refresh(c, id);
    await audit(c, 'pay_run', id, 'prepared', `${r.number} started for ${runName(r, s)}: ${who.length} ${who.length === 1 ? 'person' : 'people'}`);
    await raiseTask(asSystem(c), { kind: 'check_pay', title: `Finish ${runName(r, s)}`, detail: `Enter what each person is being paid in ${r.number}, then send it for approval.`, entity: 'pay_run', entityId: id, assignee: c.userId, role: 'management_accountant', due: r.bank_day });
    return { id, number: r.number };
  });
}

/** Starts the one payment for somebody who was taken on for a single piece of work, with the amount already in it. */
export async function payOnce(ctx: Ctx, o: { employeeId: string; payDay: Day; amount: number; name?: string | null }): Promise<{ id: string; number: string }> {
  need(ctx, 'payroll.run');
  if (!(o.amount > 0)) throw new UserError('Enter what they are being paid.');
  return inTx(ctx, async (c) => {
    const p = await one<EmployeeRow>(c, 'select * from employees where org_id = $1 and id = $2', [c.org.id, o.employeeId], 'That person was not found.');
    if (!p.once) throw new UserError(`${fullName(p)} is paid with everybody else.`);
    const r = await prepareExtra(c, { scheduleId: p.schedule_id, payDay: o.payDay, employeeIds: [p.id] });
    await typeLine(c, { runId: r.id, employeeId: p.id, kind: 'other', name: o.name?.trim() || `Work from ${showDate(p.started_on)} to ${showDate(p.left_on)}`, amount: o.amount });
    return r;
  });
}

/** Tax is worked out on the year so far, so nobody can be paid for a day before a payslip they have already been given. */
async function notBefore(c: Ctx, ids: string[], day: Day, number: string | null): Promise<void> {
  const r = await maybe<{ number: string; pay_day: Day }>(c, `select r.number, r.pay_day from pay_runs r where r.org_id = $1 and r.status in ${STANDS} and (r.pay_day > $3 or (r.pay_day = $3 and r.number > $4)) and exists (select 1 from payslips s where s.run_id = r.id and s.employee_id = any($2::uuid[])) order by r.pay_day desc, r.number desc limit 1`, [c.org.id, ids, day, number ?? '~']);
  if (r) throw new UserError(`${r.number} has been approved for ${showDate(r.pay_day)}, which is after ${showDate(day)}. Tax is worked out on the year so far, so pay them on that day or later, or cancel ${r.number} first.`);
}

const slipOf = (c: Ctx, run: Run, employeeId: string): Promise<{ id: string }> => one(c, 'select id from payslips where org_id = $1 and run_id = $2 and employee_id = $3', [c.org.id, run.id, employeeId], 'They aren\'t in this pay run.');
const draftOnly = (r: Run): void => { if (r.status !== 'draft') throw new UserError(`${r.number} ${r.status === 'submitted' ? 'has gone for approval. Take it back first' : `is ${r.status}`}, so its payslips can't be changed.`); };
export interface LineIn { runId: string; employeeId: string; /** A line NewBooks works out, or one entered before. Leave it out for a new one. */ key?: string | null; kind?: LineKind; name?: string; amount?: number | null; quantity?: number | null; rate?: number | null; accountId?: string | null; note?: string }
/** Changes a line on a draft payslip, or adds one. The figure NewBooks worked out is kept beside it. */
export async function typeLine(ctx: Ctx, l: LineIn): Promise<void> {
  need(ctx, 'payroll.run');
  await inTx(ctx, async (c) => {
    const r = await getRun(c, l.runId);
    draftOnly(r);
    const s = await slipOf(c, r, l.employeeId), old = l.key ? await one<any>(c, 'select * from payslip_lines where org_id = $1 and payslip_id = $2 and key = $3', [c.org.id, s.id, l.key], 'That line is no longer on the payslip.') : null;
    const kind = (old?.kind ?? l.kind) as LineKind, k = LINES[kind];
    if (!k) throw new UserError('Choose what the line is for.');
    if (!old && ((STATUTORY as readonly string[]).includes(kind) || kind === 'ssp')) throw new UserError('Record the time away on their page, and NewBooks works out the statutory pay.');
    const quantity = l.quantity ?? null, rate = l.rate ?? old?.rate ?? null, minus = ['deduct', 'sacrifice'].includes(kind);
    if (quantity !== null && !(quantity >= 0 && quantity <= 99_999)) throw new UserError('Enter a quantity of zero or more.');
    const worked = quantity !== null && rate !== null ? lineTotal(quantity, rate) : l.amount ?? null;
    if (worked === null) throw new UserError('Enter an amount.');
    const amount = minus ? -Math.abs(worked) : old?.kind === 'away' ? -worked : worked, name = (l.name ?? '').trim() || old?.name || k.name, note = l.note?.trim() || null;
    if (old && !old.key.startsWith('own:') && kind !== 'hours' && !note) throw new UserError('Say why it should be different from what NewBooks worked out.');
    if (kind === 'expenses' && !(l.accountId ?? old?.account_id)) throw new UserError('Choose the account the expenses belong to.');
    if (l.accountId) await chosen(c, l.accountId);
    if (old) await c.db.q('update payslip_lines set amount = $2, quantity = $3, rate = $4, name = $5, note = $6, was = case when by_hand is null then amount else was end, by_hand = $7, account_id = coalesce($8, account_id) where id = $1', [old.id, amount, quantity ?? old.quantity, rate, name, note, c.userId, l.accountId ?? null]);
    else await c.db.q('insert into payslip_lines (org_id, payslip_id, line_no, key, kind, name, amount, quantity, rate, account_id, by_hand, note) select $1, $2, coalesce(max(line_no), 0) + 1, $3, $4, $5, $6, $7, $8, $9, $10, $11 from payslip_lines where payslip_id = $2', [c.org.id, s.id, `own:${randomUUID()}`, kind, name, amount, quantity, rate, l.accountId ?? null, c.userId, note]);
    await refresh(c, r.id);
    await audit(c, 'pay_run', r.id, 'changed', `${r.number}: ${name} ${old ? 'changed' : 'added'} for ${await nameOf(c, l.employeeId)}${note ? `. ${note}` : ''}`);
  });
}
const nameOf = async (c: Ctx, id: string): Promise<string> => fullName(await one<EmployeeRow>(c, 'select * from employees where org_id = $1 and id = $2', [c.org.id, id]));
/** Takes away a line somebody added, or goes back to what NewBooks worked out. */
export async function clearLine(ctx: Ctx, o: { runId: string; employeeId: string; key: string }): Promise<void> {
  need(ctx, 'payroll.run');
  await inTx(ctx, async (c) => {
    const r = await getRun(c, o.runId);
    draftOnly(r);
    const s = await slipOf(c, r, o.employeeId), l = await one<any>(c, 'select * from payslip_lines where org_id = $1 and payslip_id = $2 and key = $3 and by_hand is not null', [c.org.id, s.id, o.key], 'That line is already as NewBooks worked it out.');
    await c.db.q('delete from payslip_lines where id = $1', [l.id]);
    await refresh(c, r.id);
    await audit(c, 'pay_run', r.id, 'changed', `${r.number}: ${l.name} ${o.key.startsWith('own:') ? 'taken away from' : 'put back as it was worked out for'} ${await nameOf(c, o.employeeId)}`);
  });
}
/** Hours for several people at once, from a time sheet or a rota. Overtime is paid at so many times their usual rate. */
export async function typeHours(ctx: Ctx, runId: string, rows: { employeeId: string; hours: number; overtime?: number }[], times = 1.5): Promise<number> {
  need(ctx, 'payroll.run');
  if (!(times >= 1 && times <= 5)) throw new UserError('Overtime is paid at between one and five times the usual rate.');
  return inTx(ctx, async (c) => {
    const r = await getRun(c, runId);
    draftOnly(r);
    let n = 0;
    for (const h of rows) {
      if (!(h.hours >= 0 && h.hours <= 999) || !((h.overtime ?? 0) >= 0)) throw new UserError(`${await nameOf(c, h.employeeId)}: enter hours of zero or more.`);
      const s = await slipOf(c, r, h.employeeId), ls = await c.db.q<any>("select * from payslip_lines where org_id = $1 and payslip_id = $2 and kind = 'hours' and key like 'pay:%' order by line_no", [c.org.id, s.id]);
      if (!ls.length) throw new UserError(`${await nameOf(c, h.employeeId)} is paid a salary, so hours aren't needed.`);
      if (ls.length > 1) throw new UserError(`${await nameOf(c, h.employeeId)}'s rate changed during this time. Enter their hours at each rate on their payslip.`);
      await c.db.q("update payslip_lines set was = case when by_hand is null then amount else was end, by_hand = $2, quantity = $3, amount = $4 where id = $1", [ls[0].id, c.userId, h.hours, lineTotal(h.hours, ls[0].rate)]);
      if (h.overtime !== undefined) {
        const rate = Math.round(ls[0].rate * times);
        await c.db.q("delete from payslip_lines where payslip_id = $1 and key = 'own:overtime'", [s.id]);
        if (h.overtime) await c.db.q("insert into payslip_lines (org_id, payslip_id, line_no, key, kind, name, amount, quantity, rate, by_hand) select $1, $2, coalesce(max(line_no), 0) + 1, 'own:overtime', 'overtime', $3, $4, $5, $6, $7 from payslip_lines where payslip_id = $2", [c.org.id, s.id, LINES.overtime.name, lineTotal(h.overtime, rate), h.overtime, rate, c.userId]);
      }
      n++;
    }
    await refresh(c, r.id);
    await audit(c, 'pay_run', r.id, 'changed', `${r.number}: hours entered for ${n} ${n === 1 ? 'person' : 'people'}`);
    return n;
  });
}

export interface Hourly { id: string; slipId: string; number: string; name: string; rate: number; /** What stands now, or null when nobody has said yet. */ hours: number | null; overtime: number | null; overtimeRate: number | null; /** More than one rate in the same period, so each is entered on the payslip. */ rates: number }
/** Everybody in a pay run who is paid by the hour. */
export async function hourly(ctx: Ctx, runId: string): Promise<Hourly[]> {
  need(ctx, 'payroll.view');
  return (await ctx.db.q<any>(`select e.id, s.id as slip, e.number, e.first_names, e.last_name, min(l.rate) as rate, count(*) as rates, sum(l.quantity) as hours, bool_or(l.by_hand is null and exists (select 1 from employee_pay p where p.employee_id = e.id and p.hours is null and 'pay:' || p.from_date::text = l.key)) as unsaid, max(o.quantity) as overtime, max(o.rate) as over_rate
    from payslips s join employees e on e.id = s.employee_id join payslip_lines l on l.payslip_id = s.id and l.kind = 'hours' and l.key like 'pay:%' left join payslip_lines o on o.payslip_id = s.id and o.key = 'own:overtime'
    where s.org_id = $1 and s.run_id = $2 group by e.id, s.id order by lower(e.last_name), lower(e.first_names), e.number`, [ctx.org.id, runId])).map((x) => ({ id: x.id, slipId: x.slip, number: x.number, name: fullName(x), rate: x.rate, hours: x.unsaid ? null : x.hours, overtime: x.overtime, overtimeRate: x.over_rate, rates: x.rates }));
}
/** Hours from a file, such as a time clock or a rota makes. People are found by payroll number, or by name when there is none. Several rows for one person are added up. */
export async function bringHours(ctx: Ctx, runId: string, csv: string, times = 1.5): Promise<{ people: number; /** Paid a salary, so their hours aren't needed. */ salaried: string[]; /** Paid at more than one rate in this time, so each has to be entered on the payslip. */ split: string[]; /** Paid by the hour and not in the file. */ missing: string[] }> {
  need(ctx, 'payroll.run');
  const rows = parseCsv(csv), head = Object.keys(rows[0] ?? {}), col = (...names: string[]) => head.find((h) => names.includes(h)), is = (s: string) => plain(s).toLowerCase().replace(/[^a-z]+/g, ' ').trim();
  const at = { number: col('payroll_number', 'number', 'payroll_no', 'payroll_id', 'employee_number', 'employee_no', 'employee_id', 'staff_number', 'works_number'), name: col('name', 'employee', 'employee_name', 'full_name', 'staff_name'), hours: col('hours', 'hours_worked', 'total_hours', 'basic_hours', 'normal_hours', 'standard_hours'), over: col('overtime', 'overtime_hours', 'ot', 'ot_hours') };
  if (!rows.length) throw new UserError('That file has no rows in it.');
  if (!at.hours || (!at.number && !at.name)) throw new UserError('The file needs a column headed "Payroll number" or "Name", and one headed "Hours".');
  const paid = await hourly(ctx, runId), all = await ctx.db.q<{ id: string; number: string; first_names: string; last_name: string }>('select e.id, e.number, e.first_names, e.last_name from payslips s join employees e on e.id = s.employee_id where s.org_id = $1 and s.run_id = $2 order by e.number', [ctx.org.id, runId]), sums = new Map<string, { hours: number; overtime: number }>(), wrong: string[] = [], salaried = new Set<string>(), split = new Set<string>();
  for (const [i, r] of rows.entries()) {
    const number = at.number ? r[at.number].toLowerCase() : '', name = at.name ? r[at.name] : '', found = all.filter((e) => (number ? e.number.toLowerCase() === number : is(fullName(e)) === is(name) || is(`${e.last_name} ${e.first_names}`) === is(name))), who = name || (at.number ? r[at.number] : ''), line = `Line ${i + 2}`;
    const read = (v: string | undefined): number | null => (v ? parseHours(v) : 0), h = read(r[at.hours]), o = at.over ? read(r[at.over]) : 0;
    if (found.length !== 1) wrong.push(who ? `${line}: ${found.length ? `more than one person here is called ${who}. Use payroll numbers` : `${who} isn't in this pay run`}.` : `${line} doesn't say who it is for.`);
    else if (h === null || o === null) wrong.push(`${line}: ${who} needs a number of hours, such as 37.5 or 37:30.`);
    else if (!paid.some((p) => p.id === found[0].id)) salaried.add(fullName(found[0]));
    else if (paid.find((p) => p.id === found[0].id)!.rates > 1) split.add(fullName(found[0]));
    else { const s = sums.get(found[0].id) ?? { hours: 0, overtime: 0 }; sums.set(found[0].id, { hours: s.hours + h, overtime: s.overtime + o }); }
  }
  if (wrong.length) throw new UserError(`${wrong.slice(0, 5).join(' ')}${wrong.length > 5 ? ` ${wrong.length - 5} more rows have something wrong.` : ''} Nothing has been changed.`);
  if (!sums.size) throw new UserError(split.size ? `${listed([...split])} had more than one rate in this time. Enter the hours at each rate on the payslip.` : 'Nobody in that file is paid by the hour in this pay run.');
  const n = await typeHours(ctx, runId, [...sums].map(([employeeId, s]) => ({ employeeId, hours: Math.round(s.hours * 1000) / 1000, overtime: at.over ? Math.round(s.overtime * 1000) / 1000 : undefined })), times);
  return { people: n, salaried: [...salaried], split: [...split], missing: paid.filter((p) => !sums.has(p.id) && !split.has(p.name) && p.hours === null).map((p) => p.name) };
}

export interface Totals { people: number; gross: number; tax: number; ni_employee: number; ni_employer: number; pension_employee: number; pension_employer: number; loans: number; taken: number; deducted: number; class1a: number; net: number }
export const totals = async (ctx: Ctx, runId: string): Promise<Totals> => (await ctx.db.q<Totals>('select count(*) as people, coalesce(sum(gross),0) as gross, coalesce(sum(tax),0) as tax, coalesce(sum(ni_employee),0) as ni_employee, coalesce(sum(ni_employer),0) as ni_employer, coalesce(sum(pension_employee),0) as pension_employee, coalesce(sum(pension_employer),0) as pension_employer, coalesce(sum(student + postgrad),0) as loans, coalesce(sum(taken),0) as taken, coalesce(sum(deducted),0) as deducted, coalesce(sum(class1a),0) as class1a, coalesce(sum(net),0) as net from payslips where org_id = $1 and run_id = $2', [ctx.org.id, runId]))[0];
const people = (n: number): string => `${n} ${n === 1 ? 'person' : 'people'}`;

export interface Compared { employeeId: string; slipId: string | null; number: string; name: string; was: number | null; now: number | null; wasNet: number | null; nowNet: number | null; /** Largest first. */ why: string[] }
/** Everybody whose usual pay is different from last time, and the lines of their payslip that made it so. Empty when there is no last time. */
export async function compared(ctx: Ctx, runId: string): Promise<Compared[]> {
  need(ctx, 'payroll.view');
  const r = await getRun(ctx, runId, false), last = r.kind === 'regular' ? await maybe<{ id: string }>(ctx, `select id from pay_runs where org_id = $1 and schedule_id = $2 and kind = 'regular' and status in ${STANDS} and starts_on < $3 order by starts_on desc limit 1`, [ctx.org.id, r.schedule_id, r.starts_on]) : null;
  if (!last) return [];
  const ids = [last.id, r.id], slips = await ctx.db.q<any>('select s.id, s.run_id, s.employee_id, s.gross, s.net, s.tax_code, s.tax_week1, s.pension_employee + s.pension_employer as pension, s.student + s.postgrad as loan, s.flags, e.number, e.first_names, e.last_name, e.started_on, e.left_on from payslips s join employees e on e.id = s.employee_id where s.org_id = $1 and s.run_id = any($2::uuid[]) order by lower(e.last_name), lower(e.first_names), e.number', [ctx.org.id, ids]);
  // Pay taken off for time away and the statutory pay for it are one thing to whoever reads this.
  const lines = Map.groupBy(await ctx.db.q<{ slip: string; name: string; leave: Leave | null; amount: number }>("select l.payslip_id as slip, case when a.id is null then l.name else a.kind end as name, a.kind as leave, sum(l.amount) as amount from payslip_lines l join payslips s on s.id = l.payslip_id left join absences a on a.id = l.absence_id where l.org_id = $1 and s.run_id = any($2::uuid[]) group by 1, 2, 3 order by 1, 2", [ctx.org.id, ids]), (l) => l.slip);
  const away = (k: Leave): string => (k === 'strike' ? 'a strike' : k === 'unpaid' ? 'unpaid leave' : `${LEAVE[k].name.toLowerCase()} leave`), took = (n: number): string => (n < 0 ? `took off ${money(-n)}` : `added ${money(n)}`);
  const out: Compared[] = [];
  for (const xs of Map.groupBy(slips, (s) => s.employee_id as string).values()) {
    const a = xs.find((x) => x.run_id === last.id), b = xs.find((x) => x.run_id === r.id), e = xs[0], why: string[] = [];
    if (!a) why.push(e.started_on >= r.starts_on ? `Started on ${showDate(e.started_on)}` : 'Not paid last time');
    else if (!b) why.push(e.left_on && e.left_on < r.starts_on ? `Left on ${showDate(e.left_on)}` : 'Not in this run');
    else {
      const of = (s: { id: string }, name: string) => sum((lines.get(s.id) ?? []).filter((l) => l.name === name), (l) => l.amount), names = [...new Map([...(lines.get(a.id) ?? []), ...(lines.get(b.id) ?? [])].map((l) => [l.name, l.leave]))], unsaid = (b.flags as Flag[]).some((f) => f.text === NO_HOURS);
      const moved = names.map(([name, leave]) => ({ name, leave, was: of(a, name), now: of(b, name) })).filter((x) => x.was !== x.now).sort((x, y) => Math.abs(y.now - y.was) - Math.abs(x.now - x.was) || x.name.localeCompare(y.name));
      if (unsaid) why.push('Their hours haven\'t been entered yet');
      for (const x of moved) if (x.leave) why.push(x.now ? `${upper(away(x.leave))} ${took(x.now)}${x.was ? `, and ${took(x.was)} last time` : ''}` : `Last time ${away(x.leave)} ${took(x.was)}`); else if (!unsaid || x.now) why.push(!x.was ? `${x.name} ${money(x.now)}` : !x.now ? `No ${x.name === x.name.toUpperCase() ? x.name : x.name[0].toLowerCase() + x.name.slice(1)}` : `${x.name} ${money(Math.abs(x.now - x.was))} ${x.now > x.was ? 'more' : 'less'}`);
      if (a.tax_code !== b.tax_code || a.tax_week1 !== b.tax_week1) why.push(`Tax code ${b.tax_code}${b.tax_week1 ? ' without earlier months' : ''}, was ${a.tax_code}${a.tax_week1 ? ' without earlier months' : ''}`);
      if (!a.pension !== !b.pension) why.push(b.pension ? 'Pension contributions started' : 'Pension contributions stopped');
      if (!a.loan !== !b.loan) why.push(b.loan ? 'Student loan deductions started' : 'Student loan deductions stopped');
      if (!why.length) continue;
    }
    out.push({ employeeId: e.employee_id, slipId: b?.id ?? null, number: e.number, name: fullName(e), was: a?.gross ?? null, now: b?.gross ?? null, wasNet: a?.net ?? null, nowNet: b?.net ?? null, why });
  }
  return out;
}

/** Says a draft has been checked and sends it to somebody else to approve. */
export async function submitPay(ctx: Ctx, runId: string): Promise<void> {
  need(ctx, 'payroll.run');
  await inTx(ctx, async (c) => {
    await refresh(c, runId);
    const r = await getRun(c, runId);
    if (r.status !== 'draft') throw new UserError(`${r.number} has already gone for approval.`);
    const stops = [...r.flags, ...(await c.db.q<{ flags: Flag[]; name: string }>("select s.flags, e.first_names || ' ' || e.last_name as name from payslips s join employees e on e.id = s.employee_id where s.org_id = $1 and s.run_id = $2 order by e.last_name, e.first_names, e.number", [c.org.id, r.id])).flatMap((s) => s.flags.map((f): RunFlag => ({ ...f, name: s.name })))].filter((f) => f.level === 'stop');
    if (stops.length) throw new UserError(`${stops.slice(0, 3).map((f) => `${f.name}: ${f.text}`).join(' ')}${stops.length > 3 ? ` There are ${stops.length - 3} more to put right.` : ''}`);
    const early = await maybe<{ number: string }>(c, "select number from pay_runs where org_id = $1 and schedule_id = $2 and status in ('draft','submitted') and (pay_day, number) < ($3, $4) order by pay_day, number limit 1", [c.org.id, r.schedule_id, r.pay_day, r.number]);
    if (early) throw new UserError(`${early.number} comes first, because each payslip carries on from the one before. Finish it, or cancel it.`);
    await notBefore(c, (await c.db.q<{ id: string }>('select employee_id as id from payslips where org_id = $1 and run_id = $2', [c.org.id, r.id])).map((x) => x.id), r.pay_day, r.number);
    const t = await totals(c, r.id);
    if (!t.people || (!t.gross && !t.net)) throw new UserError('Nobody is being paid anything in this run.');
    await c.db.q("update pay_runs set status = 'submitted', submitted_by = $2, submitted_at = nb_now(), sent_back_by = null, sent_back_why = null where id = $1", [r.id, c.userId]);
    await finishTasks(c, ['check_pay', 'turned_down'], r.id);
    await audit(c, 'pay_run', r.id, 'submitted', `${r.number} checked and sent for approval: ${people(t.people)}, ${money(t.net)} to pay`);
    await raiseTask(asSystem(c), { not: [c.userId], kind: 'approve_pay', title: `Approve pay for ${runName(r, r.schedule)}`, detail: `${people(t.people)}, ${money(t.net)} to pay on ${showDate(r.bank_day)}. Checked by ${c.userName}.`, entity: 'pay_run', entityId: r.id, role: 'finance_manager', due: r.bank_day, high: true });
  });
}
/** Whoever approves sends it back with a reason, or whoever sent it takes it back. */
export async function sendBack(ctx: Ctx, runId: string, why: string): Promise<void> {
  await inTx(ctx, async (c) => {
    const r = await getRun(c, runId), own = r.submitted_by === c.userId;
    if (r.status !== 'submitted') throw new UserError(`${r.number} isn't waiting for approval.`);
    need(c, own ? 'payroll.run' : 'payroll.approve');
    if (!own && !why.trim()) throw new UserError('Say why you are sending it back, so whoever checked it knows what to change.');
    const t = await totals(c, r.id);
    await c.db.q("update pay_runs set status = 'draft', submitted_by = null, submitted_at = null, sent_back_by = $2, sent_back_why = $3 where id = $1", [r.id, own ? null : c.userId, own ? null : why.trim()]);
    await refresh(c, r.id);
    await finishTasks(c, 'approve_pay', r.id, 'cancelled');
    await audit(c, 'pay_run', r.id, own ? 'withdrawn' : 'rejected', own ? `${r.number} taken back by the person who sent it` : `${r.number} sent back: ${why.trim()}`);
    if (!own) await turnedDown(c, { entity: 'pay_run', entityId: r.id, title: `Pay for ${runName(r, r.schedule)} was sent back: ${money(t.net)} to ${people(t.people)}`, why, to: r.submitted_by });
    else await raiseTask(asSystem(c), { kind: 'check_pay', title: `Check pay for ${runName(r, r.schedule)}`, detail: `${r.number} was taken back so that it could be changed.`, entity: 'pay_run', entityId: r.id, assignee: c.userId, role: 'management_accountant', due: sooner(addDays(r.bank_day, -3), c.today) });
  });
}

/** What the employer may keep back, or owes on top, once this run is counted. Each is the total for the year less what earlier runs had. */
async function employerSide(c: Ctx, e: EmployerRow, r: Run): Promise<Pick<Run, 'allowance' | 'recovered' | 'compensation' | 'levy'>> {
  const y = yearFor(r.pay_day), b = e.before.year === r.tax_year ? e.before : {};
  const [s] = await c.db.q<{ er: number; bill: number }>(`select coalesce(sum(s.ni_employer),0) as er, coalesce(sum(s.niable) filter (where s.ni_letter <> 'X'),0) as bill from payslips s join pay_runs r on r.id = s.run_id where s.org_id = $1 and r.tax_year = $2 and (r.status in ${STANDS} or r.id = $3)`, [c.org.id, r.tax_year, r.id]);
  const [f] = await c.db.q<{ family: number }>(`select coalesce(sum(l.amount),0) as family from payslip_lines l join payslips s on s.id = l.payslip_id join pay_runs r on r.id = s.run_id where l.org_id = $1 and l.kind = any($4::text[]) and r.tax_year = $2 and (r.status in ${STANDS} or r.id = $3)`, [c.org.id, r.tax_year, r.id, [...STATUTORY]]);
  const [had] = await c.db.q<{ allowance: number; recovered: number; compensation: number; levy: number }>(`select coalesce(sum(allowance),0) as allowance, coalesce(sum(recovered),0) as recovered, coalesce(sum(compensation),0) as compensation, coalesce(sum(levy),0) as levy from pay_runs where org_id = $1 and tax_year = $2 and status in ${STANDS}`, [c.org.id, r.tax_year]);
  const old = await c.db.q<{ ni: { employer: number }[]; statutory: Record<string, number> }>('select ni, statutory from employee_before where org_id = $1 and year = $2', [c.org.id, r.tax_year]);
  const employerNi = s.er + sum(old, (x) => sum(x.ni, (n) => n.employer)), family = f.family + sum(old, (x) => sum(STATUTORY.map((k) => x.statutory[k] ?? 0), (n) => n));
  return {
    // Whoever stops claiming the allowance, or paying the levy, does so for the whole tax year, so what the year has had so far goes back.
    allowance: (e.allowance ? Math.min(y.allowance, employerNi) : 0) - had.allowance - (b.allowance ?? 0),
    recovered: (e.small_employer ? family : bp(family, y.recover.usual)) - had.recovered - (b.recovered ?? 0), compensation: (e.small_employer ? bp(family, y.recover.small - 10_000) : 0) - had.compensation - (b.compensation ?? 0),
    levy: (e.levy ? levyDue(s.bill + (b.paybill ?? 0), y.levy.rate, e.levy_share ?? y.levy.allowance, r.tax_month) : 0) - had.levy - (b.levy ?? 0),
  };
}

/** Whether the entry in the ledger still says exactly what the payslips add up to. */
export async function sameAsPayslips(c: Ctx, r: Run & { schedule: ScheduleRow }): Promise<boolean> {
  const sums = new Map<string, number>(), add = (key: unknown[], amount: number) => { const k = key.join(' '); sums.set(k, (sums.get(k) ?? 0) + amount); };
  for (const l of (await entries(c, r, r)).lines) add([l.accountId, l.departmentId ?? '', l.fundId ?? ''], (l.debit ?? 0) - (l.credit ?? 0));
  for (const l of await c.db.q<{ account_id: string; department_id: string | null; fund_id: string | null; n: number }>('select account_id, department_id, fund_id, sum(credit - debit) as n from journal_lines where org_id = $1 and journal_id = $2 group by 1, 2, 3', [c.org.id, r.journal_id])) add([l.account_id, l.department_id ?? '', l.fund_id ?? ''], l.n);
  return !!r.journal_id && [...sums.values()].every((n) => n === 0);
}
/** The entry an approved run makes: what it cost each department, and what is now owed to people, HMRC, the pension provider and others. */
async function entries(c: Ctx, r: Run & { schedule: ScheduleRow }, side: Awaited<ReturnType<typeof employerSide>>): Promise<NewJournal> {
  const a = await payAccounts(c), slips = await c.db.q<any>('select * from payslips where org_id = $1 and run_id = $2', [c.org.id, r.id]), lines = Map.groupBy(await c.db.q<any>('select l.* from payslip_lines l join payslips s on s.id = l.payslip_id where l.org_id = $1 and s.run_id = $2', [c.org.id, r.id]), (l) => l.payslip_id as string);
  const fees = new Map((await c.db.q<{ id: string; fee: number }>('select o.payslip_id as id, sum(o.fee) as fee from payslip_orders o join payslips s on s.id = o.payslip_id where o.org_id = $1 and s.run_id = $2 group by 1', [c.org.id, r.id])).map((x) => [x.id, x.fee]));
  const what = runName(r, r.schedule), sums = new Map<string, { accountId: string; departmentId: string | null; fundId: string | null; description: string; amount: number }>();
  const put = (accountId: string, amount: number, description: string, departmentId: string | null = null, fundId: string | null = null) => { const k = `${accountId} ${departmentId} ${fundId} ${description}`, x = sums.get(k); if (x) x.amount += amount; else sums.set(k, { accountId, departmentId, fundId, description, amount }); };
  const spend = new Map<string | null, number>();
  for (const s of slips) {
    const d = s.department_id as string | null, f = s.fund_id as string | null, fee = fees.get(s.id) ?? 0;
    for (const l of lines.get(s.id) ?? []) { const k = LINES[l.kind as LineKind]; if (k.cash && l.kind !== 'deduct') put(l.account_id ?? a.salaries.id, l.amount, `Pay for ${what}`, d, f); else if (l.kind === 'deduct') put(l.account_id ?? a.pay_other.id, l.amount, `Taken from pay for ${what}`, null, f); }
    put(a.salaries.id, -s.pension_given - fee, `Pay for ${what}`, d, f);
    put(a.employer_ni.id, s.ni_employer + s.class1a, `Employer National Insurance for ${what}`, d, f);
    put(a.employer_pension.id, s.pension_employer, `Employer pension for ${what}`, d, f);
    put(a.paye.id, -(s.tax + s.ni_employee + s.ni_employer + s.class1a + s.student + s.postgrad), `Owed to HMRC for ${what}`, null, f);
    put(a.pensions.id, -(s.pension_employee + s.pension_employer), `Pension contributions for ${what}`, null, f);
    put(a.pay_other.id, -(s.taken - fee), `Taken from pay for ${what}`, null, f);
    put(a.wages.id, -s.net, `Net pay for ${what}`, null, f);
    spend.set(f, (spend.get(f) ?? 0) + s.gross);
  }
  // These are for the employer as a whole, so they go with the fund that pays most of the wages.
  const fund = [...spend].sort((x, y) => y[1] - x[1])[0]?.[0] ?? null, both = (cost: string, amount: number, text: string) => { put(a.paye.id, amount, text, null, fund); put(cost, -amount, text, null, fund); };
  both(a.employer_ni.id, side.allowance, 'Employment Allowance'); both(a.salaries.id, side.recovered + side.compensation, 'Family leave pay reclaimed from HMRC'); both(a.employer_ni.id, -side.levy, 'Apprenticeship Levy');
  const order = (await c.db.q<{ id: string }>('select id from accounts where org_id = $1 order by type = \'expense\' desc, code', [c.org.id])).map((x) => x.id), depts = (await c.db.q<{ id: string }>('select id from departments where org_id = $1 order by code', [c.org.id])).map((x) => x.id);
  const list = [...sums.values()].filter((x) => x.amount).sort((x, y) => order.indexOf(x.accountId) - order.indexOf(y.accountId) || x.description.localeCompare(y.description) || depts.indexOf(x.departmentId ?? '') - depts.indexOf(y.departmentId ?? '') || String(x.fundId).localeCompare(String(y.fundId)));
  return { date: await postingDate(c, r.ends_on < r.pay_day ? r.ends_on : r.pay_day), description: `Payroll for ${what}`, source: 'payroll', sourceId: r.id, lines: list.map((x) => ({ accountId: x.accountId, departmentId: x.departmentId, fundId: x.fundId, description: x.description, ...(x.amount > 0 ? { debit: x.amount } : { credit: -x.amount }) })) };
}

/** A second person's approval. It posts the payroll, enrols whoever has to be in the pension, and gives everybody their payslip. */
export async function approvePay(ctx: Ctx, runId: string): Promise<{ net: number; people: number }> {
  need(ctx, 'payroll.approve');
  return inTx(ctx, async (c) => {
    const r = await getRun(c, runId), e = await theEmployer(c);
    if (r.status !== 'submitted') throw new UserError(`${r.number} isn't waiting for approval.`);
    const alone = await signOff(c, 'payroll.approve', r.submitted_by, 'You checked this pay run, so someone else needs to approve it.'), t = await totals(c, r.id);
    if (t.net > c.approvalLimit) throw new UserError(`This run pays ${money(t.net)}, above your ${money(c.approvalLimit)} limit. Someone with a higher limit needs to approve it.`);
    // Whatever has changed on somebody's record since has to be seen by whoever checks the run, not slip through here.
    const now = await workOut(c, r), kept = await c.db.q<any>('select s.*, coalesce((select jsonb_agg(jsonb_build_array(l.key, l.amount) order by l.key) from payslip_lines l where l.payslip_id = s.id), \'[]\') as ls from payslips s where s.org_id = $1 and s.run_id = $2', [c.org.id, r.id]);
    const print = (f: Record<string, unknown>, ls: [string, number][]) => JSON.stringify([...['tax_code', 'tax_week1', 'ni_letter', 'gross', 'taxable', 'niable', 'tax', 'ni_employee', 'ni_employer', 'student', 'postgrad', 'pension_employee', 'pension_employer', 'taken', 'deducted', 'net', 'department_id', 'fund_id', 'enrolled_on'].map((k) => f[k] ?? null), [...ls].sort((x, y) => (x[0] < y[0] ? -1 : 1))]);
    const was = new Map(kept.map((k) => [k.employee_id as string, print(k, k.ls)])), changed = [...now.made.filter(({ p, b }) => was.get(p.id) !== print(figures({ p, b }), b.lines.map((l) => [l.key, l.amount]))).map(({ p }) => p.name), ...(await Promise.all(kept.filter((k) => !now.made.some(({ p }) => p.id === k.employee_id)).map((k) => nameOf(c, k.employee_id))))];
    if (changed.length) throw new UserError(`The record of ${few(changed, 4)} has changed since this was checked. Send it back so that it is worked out again.`);
    const side = await employerSide(c, e, r), j = await post(asSystem(c), await entries(c, r, side));
    await c.db.q("update pay_runs set status = 'approved', approved_by = $2, approved_at = nb_now(), one_person = $3, allowance = $4, recovered = $5, compensation = $6, levy = $7, journal_id = $8 where id = $1", [r.id, c.userId, !!alone, side.allowance, side.recovered, side.compensation, side.levy, j.id]);
    await finishTasks(c, 'approve_pay', r.id);
    await audit(c, 'pay_run', r.id, 'approved', `${r.number} approved${alone}: ${people(t.people)}, ${money(t.net)} to pay`);
    await automated(asSystem(c), 'pay_posted', 'pay_run', r.id);
    await enrolments(c, r, now);
    await sendSlips(c, r, r.schedule.frequency);
    const toPrint = (await onPaper(c, r.id)).length;
    if (t.net > 0) await raiseTask(asSystem(c), { kind: 'pay_people', title: `Pay ${people(t.people)} for ${runName(r, r.schedule)}`, detail: `${money(t.net)} has to reach them on ${showDate(r.bank_day)}. Download the payments from ${r.number} and make them at your bank. They are recorded when they show on your statement, or when you say so.${toPrint ? ` ${toPrint === 1 ? 'One person gets their payslip' : `${toPrint} people get their payslips`} on paper, which ${toPrint === 1 ? 'has' : 'have'} to be with them by then. Print ${toPrint === 1 ? 'it' : 'them'} from the same page.` : ''}`, entity: 'pay_run', entityId: r.id, role: 'management_accountant', due: r.bank_day, high: true });
    // Whatever comes next was worked out without this run.
    await redraft(c);
    await paperwork(c);
    await remindHmrc(c);
    return { net: t.net, people: t.people };
  });
}
async function enrolments(c: Ctx, r: Run, w: Worked): Promise<void> {
  const e = await theEmployer(c), sys = asSystem(c);
  for (const { p, b } of w.made.filter((x) => x.b.enrolled)) {
    await c.db.q("update employees set pension = 'in', pension_from = $2, pension_left = null, pension_refund = false, pension_why = null where id = $1", [p.id, b.enrolled]);
    await audit(sys, 'employee', p.id, 'enrolled', `${p.name} enrolled in ${e.pension_name} from ${showDate(b.enrolled)}`);
    await automated(sys, 'enrolled', 'employee', p.id);
  }
  // Everybody who left the pension is put back in every three years.
  if (e.reenrol_on && e.reenrol_on >= r.starts_on && e.reenrol_on <= r.ends_on) {
    await c.db.q('update payroll_employer set reenrol_on = $2 where org_id = $1', [c.org.id, addMonths(e.reenrol_on, 36)]);
    await raiseTask(sys, { kind: 'pension_duty', title: 'Tell The Pensions Regulator that you have re-enrolled your staff', detail: `Re-enrolment was on ${showDate(e.reenrol_on)}. You have to complete the re-declaration by ${showDate(addDays(addMonths(e.reenrol_on, 5), -1))}, even if nobody was put back. The next one is on ${showDate(addMonths(e.reenrol_on, 36))}.`, entity: 'pay_run', entityId: r.id, role: 'management_accountant', due: addDays(addMonths(e.reenrol_on, 5), -1) });
  }
}
/** Stops a run that nobody has been paid from yet. One that was approved comes out of the ledger, so it can be worked out again. `files` is how many files for the bank whoever asks has been told about. */
export async function cancelPay(ctx: Ctx, runId: string, why = '', files = 0): Promise<void> {
  await inTx(ctx, async (c) => {
    const r = await getRun(c, runId), was = r.status;
    need(c, was === 'approved' ? 'payroll.approve' : 'payroll.run');
    if (was === 'paid') throw new UserError(`${r.number} has been paid. Put anything wrong right in the next pay run.`);
    if (was === 'cancelled') throw new UserError(`${r.number} is already cancelled.`);
    if (was === 'approved') {
      if (!why.trim()) throw new UserError('Say why it is being cancelled.');
      // Working it out again would pay these people a second time.
      if (await maybe(c, 'select 1 from pay_payments where org_id = $1 and run_id = $2 and cancelled_on is null group by employee_id having sum(amount) > 0 limit 1', [c.org.id, r.id])) throw new UserError(`Some of ${r.number} has been paid, so it can't be cancelled. If that money came back, or never went, record that first. Otherwise pay the rest, and put anything wrong right in the next pay run.`);
      await knowsFiles(c, r, files, 'everybody in it will still be paid.');
      const next = await maybe<{ number: string }>(c, `select x.number from pay_runs x where x.org_id = $1 and x.status in ${STANDS} and x.id <> $2 and (x.pay_day, x.number) > ($3, $4) and exists (select 1 from payslips a join payslips b on b.employee_id = a.employee_id where a.run_id = $2 and b.run_id = x.id) order by x.pay_day limit 1`, [c.org.id, r.id, r.pay_day, r.number]);
      if (next) throw new UserError(`${next.number} has been approved since, and carries on from this one. Put anything wrong right in the next pay run.`);
      const j = await one<{ date: Day }>(c, 'select date from journals where org_id = $1 and id = $2', [c.org.id, r.journal_id]);
      await reverse(asSystem(c), r.journal_id!, await postingDate(c, j.date), `${r.number} was cancelled: ${why.trim()}`);
      const back = await c.db.q<{ id: string }>(`update employees e set pension = case when s.workings->'out' = 'null' then 'assess' else 'out' end, pension_from = (s.workings#>>'{out,from}')::date, pension_left = (s.workings#>>'{out,left}')::date, pension_refund = coalesce((s.workings#>>'{out,refund}')::boolean, false), pension_why = s.workings#>>'{out,why}'
        from payslips s where s.run_id = $2 and s.employee_id = e.id and s.enrolled_on is not null and e.org_id = $1 and e.pension = 'in' and e.pension_from = s.enrolled_on returning e.id`, [c.org.id, r.id]);
      const e = await theEmployer(c), again = e.reenrol_on && addMonths(e.reenrol_on, -36);
      if (again && again >= r.starts_on && again <= r.ends_on) { await c.db.q('update payroll_employer set reenrol_on = $2 where org_id = $1', [c.org.id, again]); await finishTasks(c, 'pension_duty', r.id, 'cancelled'); }
      for (const x of back) { await finishTasks(c, 'pension_duty', x.id, 'cancelled'); await takeBack(c, x.id); }
      for (const s of await c.db.q<{ id: string }>('select id from payslips where org_id = $1 and run_id = $2', [c.org.id, r.id])) for (const k of ['payslip', 'payslip_file']) await unsend(c, k, s.id);
    }
    await c.db.q("update pay_runs set status = 'cancelled', cancelled_why = $2 where id = $1", [r.id, why.trim() || null]);
    await finishTasks(c, ['check_pay', 'approve_pay', 'pay_people', 'turned_down'], r.id, 'cancelled');
    await audit(c, 'pay_run', r.id, 'cancelled', `${r.number} cancelled${why.trim() ? `: ${why.trim()}` : ''}`);
    await redraft(c);
    await remindHmrc(c);
  });
}

// Paying people ----------------------------------------------------------------------------------

/** SQL: what somebody on a payslip `s` is still to be sent. The bank can send one person's pay back when everybody else had theirs. */
const LEFT = "s.net - coalesce((select sum(p.amount) from pay_payments p where p.run_id = s.run_id and p.employee_id = s.employee_id and p.cancelled_on is null), 0)";
export interface PayTo { employeeId: string; number: string; name: string; sortCode: string | null; account: string | null; amount: number; paid: number; reference: string; /** Their details have changed since the run was approved. */ moved: boolean }
/** Who is still to be paid from an approved run, to the details that were approved. */
export async function wageList(ctx: Ctx, runId: string): Promise<{ run: Run; lines: PayTo[] }> {
  need(ctx, 'payroll.view');
  const r = await getRun(ctx, runId, false);
  if (!['approved', 'paid'].includes(r.status)) throw new UserError(`${r.number} has to be approved before anybody can be paid.`);
  const rows = await ctx.db.q<any>(`select s.net, ${LEFT} as amount, s.workings, e.id, e.number, e.first_names, e.last_name, e.sort_code, e.account_number from payslips s join employees e on e.id = s.employee_id where s.org_id = $1 and s.run_id = $2 and s.net <> 0 order by lower(e.last_name), lower(e.first_names), e.number`, [ctx.org.id, runId]);
  return { run: r, lines: rows.map((x) => ({ employeeId: x.id, number: x.number, name: x.workings.accountName || fullName(x), sortCode: x.workings.sortCode, account: x.workings.account, amount: x.amount, paid: x.net - x.amount, reference: `${ctx.org.name.replace(/[^A-Za-z0-9 ]/g, '').slice(0, 11).trim().toUpperCase()} PAY`, moved: x.sort_code !== x.workings.sortCode || x.account_number !== x.workings.account })) };
}
/** Records that people have been paid, which is what the bank statement is matched to. It covers everybody who is still to be paid unless some are named. */
export async function recordPaid(ctx: Ctx, runId: string, o: { date: Day; bankAccountId?: string | null; employeeIds?: string[] }): Promise<{ net: number; journals: { id: string; employeeId: string | null; amount: number }[]; left: number }> {
  need(ctx, 'payroll.run');
  return inTx(ctx, async (c) => {
    const r = await getRun(c, runId), e = await theEmployer(c), a = await payAccounts(c);
    if (r.status !== 'approved') throw new UserError(r.status === 'paid' ? `${r.number} is already recorded as paid.` : `${r.number} must be approved first.`);
    if (!isDay(o.date) || o.date > c.today || o.date < addDays(r.starts_on, -1)) throw new UserError('Enter the day they were paid, today or earlier.');
    const bank = await one<{ id: string; name: string; account_id: string }>(c, 'select id, name, account_id from bank_accounts where org_id = $1 and id = $2', [c.org.id, o.bankAccountId ?? e.bank_account_id], 'Choose the account they were paid from.');
    const all = (await c.db.q<{ employee_id: string; number: string; left: number }>(`select s.employee_id, e.number, ${LEFT} as left from payslips s join employees e on e.id = s.employee_id where s.org_id = $1 and s.run_id = $2 order by e.number`, [c.org.id, r.id])).filter((s) => s.left), now = o.employeeIds ? all.filter((s) => o.employeeIds!.includes(s.employee_id)) : all;
    if (!now.length) throw new UserError('Choose who was paid.');
    const what = runName(r, r.schedule), date = await postingDate(c, o.date), journals: { id: string; employeeId: string | null; amount: number }[] = [];
    // The ledger is read by more people than payroll is, so a payment to one person is described by their number.
    for (const p of (r.as_one === null ? e.each_person : !r.as_one) ? now.map((s) => ({ who: [s], text: `Pay for ${what}, number ${s.number}` })) : [{ who: now, text: now.length === 1 && all.length > 1 ? `Pay for ${what}, number ${now[0].number}` : `Pay for ${what}` }]) {
      const amount = sum(p.who, (s) => s.left);
      if (!amount) continue;
      const j = await post(asSystem(c), { date, description: p.text, source: 'pay_payment', sourceId: r.id, lines: [{ accountId: a.wages.id, ...(amount > 0 ? { debit: amount } : { credit: -amount }) }, { accountId: bank.account_id, ...(amount > 0 ? { credit: amount } : { debit: -amount }) }] });
      for (const s of p.who) await c.db.q("insert into pay_payments (org_id, kind, run_id, employee_id, date, amount, bank_account_id, journal_id, created_by) values ($1,'wages',$2,$3,$4,$5,$6,$7,$8)", [c.org.id, r.id, s.employee_id, date, s.left, bank.id, j.id, c.system ? null : c.userId]);
      journals.push({ id: j.id, employeeId: p.who.length === 1 ? p.who[0].employee_id : null, amount });
    }
    const net = sum(now, (s) => s.left), left = sum(all, (s) => s.left) - net;
    if (now.length === all.length) { await c.db.q("update pay_runs set status = 'paid', paid_on = $2, bank_account_id = $3 where id = $1", [r.id, date, bank.id]); await finishTasks(c, 'pay_people', r.id); }
    await audit(c, 'pay_run', r.id, 'paid', `${r.number} recorded as paid from ${bank.name} on ${showDate(date)}: ${money(net)}${now.length < all.length ? ` to ${people(now.length)}, with ${people(all.length - now.length)} still to pay` : ''}`);
    return { net, journals, left };
  });
}
const payAgain = async (c: Ctx, r: Run & { schedule: ScheduleRow }, detail: string): Promise<void> => {
  const [x] = await c.db.q<{ n: number; left: number }>(`select count(*) as n, coalesce(sum(left_over),0) as left from (select ${LEFT} as left_over from payslips s where s.org_id = $1 and s.run_id = $2) q where left_over <> 0`, [c.org.id, r.id]);
  await c.db.q("update pay_runs set status = 'approved', paid_on = null where id = $1 and status = 'paid'", [r.id]);
  await finishTasks(c, 'pay_people', r.id, 'cancelled');
  await raiseTask(asSystem(c), { kind: 'pay_people', title: `Pay ${people(x.n)} for ${runName(r, r.schedule)}`, detail: `${money(x.left)} is still to be paid. ${detail}`, entity: 'pay_run', entityId: r.id, role: 'management_accountant', due: sooner(r.bank_day, c.today), high: true });
};
/** Takes back a record of payment that never happened. The run is still approved, so it can be paid. */
export async function undoPaid(ctx: Ctx, runId: string, why: string, journalId?: string): Promise<void> {
  need(ctx, journalId ? 'bank.process' : 'payroll.approve');
  if (!why.trim()) throw new UserError('Say what happened.');
  await inTx(ctx, async (c) => {
    const r = await getRun(c, runId), js = await c.db.q<{ id: string; date: Day }>('select journal_id as id, min(date) as date from pay_payments where org_id = $1 and run_id = $2 and cancelled_on is null and amount > 0 and ($3::uuid is null or journal_id = $3) group by 1 order by 1', [c.org.id, r.id, journalId ?? null]);
    if (!js.length) throw new UserError(`${r.number} isn't recorded as paid.`);
    if (await maybe(c, 'select 1 from pay_payments where org_id = $1 and run_id = $2 and cancelled_on is null and amount < 0', [c.org.id, r.id])) throw new UserError('The bank has sent some of this back since, so it was paid. Record what came back instead.');
    for (const j of js) await undoPayment(c, j, why.trim());
    await payAgain(c, r, `It was recorded as paid by mistake: ${why.trim()}`);
    await audit(c, 'pay_run', r.id, 'unpaid', `${r.number} is no longer recorded as paid: ${why.trim()}`);
  });
}
/** The bank sent one person's pay back, usually because the account was wrong or closed. They are owed it again. */
export async function returnPay(ctx: Ctx, runId: string, o: { employeeId: string; date: Day; bankAccountId?: string | null; why: string }): Promise<{ amount: number; journalId: string }> {
  need(ctx, 'payroll.run');
  if (!o.why.trim()) throw new UserError('Say why the bank sent it back.');
  return inTx(ctx, async (c) => {
    const r = await getRun(c, runId), a = await payAccounts(c), who = await one<EmployeeRow>(c, 'select * from employees where org_id = $1 and id = $2', [c.org.id, o.employeeId]);
    const [p] = await c.db.q<{ amount: number; bank: string; date: Day }>('select coalesce(sum(amount),0) as amount, (array_agg(bank_account_id order by created_at desc, id))[1] as bank, max(date) as date from pay_payments where org_id = $1 and run_id = $2 and employee_id = $3 and cancelled_on is null', [c.org.id, r.id, who.id]);
    if (!(p.amount > 0)) throw new UserError(`${fullName(who)} hasn't been recorded as paid from ${r.number}.`);
    if (!isDay(o.date) || o.date > c.today || o.date < p.date) throw new UserError('Enter the day the money came back.');
    const bank = await one<{ id: string; account_id: string }>(c, 'select id, account_id from bank_accounts where org_id = $1 and id = $2', [c.org.id, o.bankAccountId ?? p.bank], 'Choose the account it came back to.');
    const date = await postingDate(c, o.date), j = await post(asSystem(c), { date, description: `Pay for ${runName(r, r.schedule)} sent back by the bank, number ${who.number}`, source: 'pay_payment', sourceId: r.id, lines: [{ accountId: bank.account_id, debit: p.amount }, { accountId: a.wages.id, credit: p.amount }] });
    await c.db.q("insert into pay_payments (org_id, kind, run_id, employee_id, date, amount, bank_account_id, journal_id, reference, created_by) values ($1,'wages',$2,$3,$4,$5,$6,$7,$8,$9)", [c.org.id, r.id, who.id, date, -p.amount, bank.id, j.id, o.why.trim(), c.userId]);
    await payAgain(c, r, `The bank sent back what was paid to ${fullName(who)}: ${o.why.trim()}`);
    await audit(c, 'pay_run', r.id, 'returned', `${r.number}: the bank sent back ${fullName(who)}'s pay. ${o.why.trim()}`);
    return { amount: p.amount, journalId: j.id };
  });
}
/** Reverses the entry for a recorded payment and lets go of its bank line. */
export async function undoPayment(c: Ctx, j: { id: string; date: Day }, why: string): Promise<void> {
  const back = await reverse(asSystem(c), j.id, await postingDate(c, j.date), why);
  await c.db.q('update bank_transactions set journal_id = null, match_note = null, matched_at = null, by_hand = true where org_id = $1 and journal_id = $2', [c.org.id, j.id]);
  await c.db.q('update pay_payments set cancelled_on = $2, cancel_journal_id = $3, cancel_reason = $4 where org_id = $5 and journal_id = $1', [j.id, c.today, back.id, why, c.org.id]);
}

/** The day NewBooks works a pay out by itself: far enough ahead for the hours to go in and a second person to look. */
const startsOn = (s: Schedule, p: Period): Day => addDays(p.bank, s.frequency === 'month' ? -10 : -4);
export interface Ahead { schedule: ScheduleRow; period: Period; name: string; /** When NewBooks works it out by itself. */ works: Day; people: number; /** The rates for its tax year are held. */ known: boolean; /** A pay on the same days that is still being checked, which has to be finished first. */ draft: string | null }
/** The next pay that nobody has started yet, on each of the pay days in use that there is anybody to pay on. */
export async function ahead(ctx: Ctx): Promise<Ahead[]> {
  const e = await employer(ctx);
  if (!e) return [];
  return (await Promise.all((await schedules(ctx)).filter((s) => s.active).map(async (s): Promise<Ahead | null> => {
    const [n, d] = await Promise.all([nextPay(ctx, s, e), maybe<{ number: string }>(ctx, "select number from pay_runs where org_id = $1 and schedule_id = $2 and kind = 'regular' and status = 'draft' order by pay_day limit 1", [ctx.org.id, s.id])]);
    return n && { schedule: s, period: n.period, name: periodName(s, n.period), works: startsOn(s, n.period), people: n.who.length, known: taxYear(n.period.pays) <= LAST, draft: d?.number ?? null };
  }))).filter((x) => x !== null);
}

/** The daily round: works out each pay in good time, and warns before the rates run out. */
export async function preparePay(c: Ctx): Promise<number> {
  const e = await employer(c);
  if (!e) return 0;
  let n = 0;
  for (const s of (await schedules(c)).filter((x) => x.active)) {
    const p = await nextUnpaid(c, s, e);
    if (!p) continue;
    if (taxYear(p.pays) > LAST) { if (addMonths(c.today, 1) >= `${LAST}-04-06`) await raiseTask(c, { kind: 'pay_rates', title: `Get HMRC's rates for ${taxYearName(LAST + 1)}`, detail: `NewBooks can work out pay up to 5 April ${LAST}. Install the version that has the new year's rates before ${showDate(p.pays)}, or nobody can be paid.`, entity: 'pay_schedule', entityId: s.id, role: 'management_accountant', due: addDays(p.bank, -10), high: true }); continue; }
    if (startsOn(s, p) > c.today || (await maybe(c, "select 1 from pay_runs where org_id = $1 and schedule_id = $2 and kind = 'regular' and status = 'draft'", [c.org.id, s.id]))) continue;
    await prepareRun(c, s.id); n++;
  }
  return n;
}
