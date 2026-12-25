import { readFile } from 'node:fs/promises';
import { Ctx, UserError, asSystem, inTx, need } from '../context';
import { audit, automated, finishTasks, maybe, noEmail, one, raiseTask, sendMessage } from '../core';
import { AbsenceRow, EmployeeRow, EmployerRow, NO_SICK, STANDS, TOLD, employer, fullName, load, schedules, schemeOf, theEmployer } from './pay-records';
import { payYears } from './pay-year';
import { Run, Workings, nextUnpaid, runName } from './payroll';
import type { File } from './papers';
import { NO_SSP, sickEnds } from '../payroll/leave';
import { ageOn } from '../payroll/ni';
import { Frequency, taxPeriod, taxYear, taxYearEnd, taxYearName } from '../payroll/calendar';
import { PensionLetter, pensionLetter } from '../payroll/letters';
import { P45, p45 } from '../payroll/p45';
import { Letter, P60, PayLine, Payslip, letter, p60, payslip, totalOf } from '../payroll/papers';
import { LINES, LineKind, STATUTORY } from '../payroll/slip';
import { LAST, YEARS } from '../payroll/years';
import { Mark, jpeg, pdf } from '@/lib/pdf';
import { Day, addDays, addMonths, isDay, showDate } from '@/lib/dates';
import { money, sum } from '@/lib/money';
import { linesOf, listed, upper } from '@/lib/words';

// What people are given on paper or online: payslips, P45s, P60s and letters about their pension.
// Payslips are drawn from the payslip each time, because an approved one can't change. The others are kept as they were given.

const PLACE = /\b([A-Z]{1,2}\d[A-Z\d]?)\s*(\d[A-Z]{2})\s*$/i;
/** An address in lines, with the postcode by itself when it is at the end. */
const place = (address: string | null, postcode: string | null = null): { lines: string[]; postcode: string | null } => {
  const all = linesOf(address), found = postcode ? null : all.at(-1)?.match(PLACE);
  if (!found) return { lines: all, postcode };
  const last = all.at(-1)!.replace(PLACE, '').replace(/[,\s]+$/, '');
  return { lines: [...all.slice(0, -1), ...(last ? [last] : [])], postcode: `${found[1]} ${found[2]}`.toUpperCase() };
};
const spaced = (nino: string | null): string => nino?.replace(/(..)(?=.)/g, '$1 ') ?? 'Not known yet';
/** A tax code the way HMRC writes it, with W1 or M1 when each payment is taxed by itself. */
const codeText = (code: string, week1: boolean, f: Frequency): string => `${code}${week1 ? (f === 'month' ? ' M1' : ' W1') : ''}`;
const us = (ctx: Ctx) => ({ name: ctx.org.name, lines: linesOf(ctx.org.address) });
const safe = (s: string) => s.replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim();

// Payslips ---------------------------------------------------------------------------------------

type SlipRow = { id: string; employee_id: string; run: Run; frequency: Frequency; number: string; first_names: string; last_name: string; left_on: Day | null; workings: Workings; tax_code: string; tax_week1: boolean; ni_letter: string; after_leaving: boolean; loan_plan: string | null; pension_relief: string | null; hours: number | null }
  & Record<'gross' | 'tax' | 'ni_employee' | 'ni_employer' | 'student' | 'postgrad' | 'pension_employee' | 'pension_employer' | 'pension_given' | 'net', number>;
/** One payslip, or everybody's in a pay run. */
async function slipFacts(c: Ctx, o: { slip: string } | { run: string; ids?: string[] }): Promise<{ row: SlipRow; slip: Payslip }[]> {
  const one = 'slip' in o, rows = await c.db.q<SlipRow>(`select s.*, to_jsonb(r) as run, k.frequency, e.number, e.first_names, e.last_name, e.left_on from payslips s join pay_runs r on r.id = s.run_id join pay_schedules k on k.id = r.schedule_id join employees e on e.id = s.employee_id
    where s.org_id = $1 and ${one ? 's.id' : 's.run_id'} = $2 and ($3::uuid[] is null or s.id = any($3::uuid[])) order by lower(e.last_name), lower(e.first_names), e.number`, [c.org.id, one ? o.slip : o.run, one ? null : o.ids ?? null]);
  if (!rows.length) return [];
  const run = rows[0].run, ids = rows.map((r) => r.id), name = (await employer(c))?.pension_name;
  const [lines, orders, years] = await Promise.all([
    c.db.q<{ payslip_id: string; kind: LineKind; name: string; amount: number; quantity: number | null; rate: number | null }>('select payslip_id, kind, name, amount, quantity, rate from payslip_lines where org_id = $1 and payslip_id = any($2::uuid[]) order by payslip_id, line_no', [c.org.id, ids]),
    c.db.q<{ payslip_id: string; amount: number; fee: number; payee: string; reference: string | null; total: number; owed: number | null }>(`select t.payslip_id, t.amount, t.fee, o.payee, o.reference, o.owed, (select sum(x.amount) from payslip_orders x join payslips s on s.id = x.payslip_id join pay_runs r on r.id = s.run_id where x.order_id = t.order_id and (r.id = $3 or (r.status in ${STANDS} and (r.pay_day, r.number) < ($4::date, $5::text)))) as total
      from payslip_orders t join employee_orders o on o.id = t.order_id where t.org_id = $1 and t.payslip_id = any($2::uuid[]) and t.amount + t.fee > 0 order by o.received_on, o.payee, o.id`, [c.org.id, ids, run.id, run.pay_day, run.number]),
    payYears(c, run.tax_year, rows.map((r) => r.employee_id), run),
  ]);
  const L = Map.groupBy(lines, (l) => l.payslip_id), O = Map.groupBy(orders, (l) => l.payslip_id);
  return rows.map((s) => {
    const ls = L.get(s.id) ?? [], held = O.get(s.id) ?? [], y = years.get(s.employee_id)!, w = s.workings, f = s.frequency, period = taxPeriod(run.pay_day, f), pension = `Pension${name ? `, ${name}` : ''}`;
    const pay: PayLine[] = [...ls.filter((l) => LINES[l.kind].cash && l.kind !== 'deduct').map((l) => ({ name: l.name, amount: l.amount, detail: l.quantity && l.rate ? `${l.quantity} at ${money(l.rate)}` : null })), ...(s.pension_given ? [{ name: 'Given up for your pension', amount: -s.pension_given }] : [])];
    const off: PayLine[] = [
      { name: 'Income Tax', amount: s.tax, detail: s.tax < 0 ? 'Tax given back to you' : null }, { name: 'National Insurance', amount: s.ni_employee },
      ...(s.student ? [{ name: `Student loan${s.loan_plan ? `, plan ${s.loan_plan}` : ''}`, amount: s.student }] : []), ...(s.postgrad ? [{ name: 'Postgraduate loan', amount: s.postgrad }] : []),
      ...(s.pension_employee ? [{ name: pension, amount: s.pension_employee, detail: s.pension_employee < 0 ? 'Given back because you opted out' : null }] : []),
      ...held.flatMap((t) => [{ name: t.payee, amount: t.amount, detail: t.reference ? `Reference ${t.reference}` : null }, ...(t.fee ? [{ name: 'Our charge for taking it', amount: t.fee }] : [])]),
      ...ls.filter((l) => l.kind === 'deduct').map((l) => ({ name: l.name, amount: -l.amount })),
    ];
    const benefits = ls.filter((l) => l.kind === 'benefit'), ni = sum(y.ni, (n) => n.employee), what = runName(run, { frequency: f });
    const notes = [
      ...(s.after_leaving ? [`You left on ${showDate(s.left_on)}, and this was paid to you after that. It comes to ${money(s.gross)} before deductions, with ${money(s.tax)} of Income Tax taken. It isn't on your P45, so keep this with it.`] : []),
      ...(benefits.length ? [`${money(totalOf(benefits))} of benefits was taxed with this pay, but isn't part of what you are paid: ${listed(benefits.map((b) => `${b.name} ${money(b.amount)}`))}.`] : []),
      ...held.map((t) => `${money(t.total)} has been taken for ${t.payee}${t.reference ? ` (${t.reference})` : ''} so far${t.owed ? `, out of ${money(t.owed)}` : ''}.`),
    ];
    return { row: s, slip: {
      from: us(c), to: { name: w.who?.name ?? `${s.first_names} ${s.last_name}`, lines: w.who?.lines ?? [] }, title: ['approved', 'paid'].includes(run.status) ? 'Payslip' : run.status === 'cancelled' ? 'Cancelled payslip' : 'Draft payslip',
      about: [['Pay day', showDate(run.pay_day)], ['For', what]],
      facts: [['Payroll number', s.number], ['National Insurance number', spaced(w.who?.nino ?? null)], ['Tax code', codeText(s.tax_code, s.tax_week1, f)], ['National Insurance letter', s.ni_letter], [f === 'month' ? 'Tax month' : 'Tax week', String(period.told)]],
      pay, off, gross: s.gross, taken: s.gross - s.net, net: s.net,
      paid: s.net > 0 ? `${run.bank_day === run.pay_day ? 'paid' : `paid on ${showDate(run.bank_day)}`}${w.account ? ` into the account ending ${w.account.slice(-4)}` : ''}` : '',
      soFar: { title: `Since 6 April ${run.tax_year - 1}, in this job`, rows: [['Taxable pay', y.taxable], ['Income Tax', y.tax], ['National Insurance', ni], ...(y.student ? [['Student loan', y.student] as [string, number]] : []), ...(y.postgrad ? [['Postgraduate loan', y.postgrad] as [string, number]] : []), ...(y.pensionNet + y.pensionOther ? [['Your pension contributions', y.pensionNet + y.pensionOther] as [string, number]] : [])] },
      ours: [['National Insurance', s.ni_employer], ...(s.pension_employer ? [[s.pension_given ? 'Pension, with what you gave up' : 'Pension', s.pension_employer] as [string, number]] : [])], notes,
    } };
  });
}
export async function payslipPaper(ctx: Ctx, id: string): Promise<File> {
  const [s] = await slipFacts(ctx, { slip: id });
  if (!s) throw new UserError('That payslip was not found.');
  const name = `Payslip ${s.row.run.pay_day} ${s.row.first_names} ${s.row.last_name}`;
  return { name: `${safe(name)}.pdf`, data: pdf(payslip(s.slip), name) };
}
/** Everybody's payslips in one file, a new page for each. `paper` leaves out whoever gets theirs online or by email. */
export async function payslipsPaper(ctx: Ctx, runId: string, paper = false): Promise<File> {
  need(ctx, 'payroll.view');
  const r = await one<Run>(ctx, 'select * from pay_runs where org_id = $1 and id = $2', [ctx.org.id, runId], 'That pay run was not found.'), ids = paper ? await onPaper(ctx, runId) : undefined, all = await slipFacts(ctx, { run: runId, ids });
  if (!all.length) throw new UserError(paper ? 'Everybody gets their payslip online or by email, so there is nothing to print.' : 'Nobody is in this pay run.');
  return { name: `Payslips ${r.number}.pdf`, data: pdf(all.flatMap((s) => payslip(s.slip)), `Payslips ${r.number}`) };
}
/** Somebody's own payslip, or one that whoever runs payroll can open. */
export const ownSlip = async (ctx: Ctx, id: string): Promise<boolean> => !!(await maybe(ctx, `select 1 from payslips s join pay_runs r on r.id = s.run_id join employees e on e.id = s.employee_id where s.org_id = $1 and s.id = $2 and e.user_id = $3 and r.status in ${STANDS}`, [ctx.org.id, id, ctx.userId]));

// Getting things to people --------------------------------------------------------------------------

export type How = 'online' | 'email' | 'paper';
/** SQL: `e` is an employee. How a payslip or a form reaches them: in NewBooks when they sign in, by email when that was chosen, and otherwise on paper. */
const MEMBER = 'exists (select 1 from memberships m where m.org_id = e.org_id and m.user_id = e.user_id and m.active)';
export async function reach(c: Ctx, e: Pick<EmployerRow, 'email_slips'>, ids: string[]): Promise<Map<string, { how: How; name: string; email: string | null; number: string }>> {
  const rows = await c.db.q<{ id: string; number: string; first_names: string; last_name: string; email: string | null; login: string | null }>(`select e.id, e.number, e.first_names, e.last_name, e.email, case when ${MEMBER} then (select u.email from users u where u.id = e.user_id) end as login from employees e where e.org_id = $1 and e.id = any($2::uuid[])`, [c.org.id, ids]);
  return new Map(rows.map((r) => [r.id, { number: r.number, name: fullName(r), email: r.login ?? r.email, how: r.login ? 'online' : e.email_slips && !noEmail(c, fullName(r), r.email) ? 'email' : 'paper' }]));
}
/** The payslips in a run that have to be printed. */
export async function onPaper(c: Ctx, runId: string): Promise<string[]> {
  const e = await employer(c), rows = await c.db.q<{ id: string; employee_id: string }>('select id, employee_id from payslips where org_id = $1 and run_id = $2', [c.org.id, runId]);
  const by = e ? await reach(c, e, rows.map((r) => r.employee_id)) : new Map();
  return rows.filter((r) => by.get(r.employee_id)?.how === 'paper').map((r) => r.id);
}
/** Gives everybody in an approved run their payslip. The message to somebody who signs in has no figures in it. */
export async function sendSlips(c: Ctx, r: Run, frequency: Frequency): Promise<void> {
  const e = await theEmployer(c), sys = asSystem(c), rows = await c.db.q<{ id: string; employee_id: string; before: Day | null }>(`select s.id, s.employee_id, (select max(m.on_date) from messages m join payslips o on o.id = m.entity_id join pay_runs x on x.id = o.run_id where m.org_id = s.org_id and m.entity_type = 'payslip' and m.kind in ('payslip','payslip_file') and m.status = 'sent' and o.employee_id = s.employee_id and x.status = 'cancelled' and x.schedule_id = $3 and x.kind = $4 and x.starts_on = $5 and x.pay_day = $6) as before
    from payslips s join employees e on e.id = s.employee_id where s.org_id = $1 and s.run_id = $2 order by e.number`, [c.org.id, r.id, r.schedule_id, r.kind, r.starts_on, r.pay_day]);
  const by = await reach(c, e, rows.map((s) => s.employee_id)), what = runName(r, { frequency });
  for (const s of rows) {
    const p = by.get(s.employee_id)!, again = s.before ? ` It replaces the one you were sent on ${showDate(s.before)}.` : '';
    if (p.how === 'paper') continue;
    await sendMessage(sys, { kind: p.how === 'online' ? 'payslip' : 'payslip_file', to: p.email!, status: 'queued', entity: 'payslip', entityId: s.id, subject: `Your payslip for ${what}`, body: `${p.name},\n\nYour payslip for ${what} is ${p.how === 'online' ? 'ready' : 'attached'}.${again} You will be paid on ${showDate(r.bank_day)}.\n\n${p.how === 'online' ? 'Please open NewBooks to see it.\n\n' : ''}${c.org.name}` });
    await automated(sys, 'pay_paper', 'payslip', s.id);
  }
}

// Forms that are kept ---------------------------------------------------------------------------------

export interface Form { id: string; employee_id: string; kind: 'p45' | 'p60' | 'pension'; year: number; figures: any; replaces: string | null; void: boolean; given_on: Day | null; given_how: How | null; made_on: Day }
export const FORMS: Record<Form['kind'], string> = { p45: 'P45', p60: 'P60', pension: 'Pension letter' };
export const formsOf = (c: Ctx, employeeId: string): Promise<Form[]> => c.db.q<Form>('select * from pay_forms where org_id = $1 and employee_id = $2 and not void order by made_on desc, created_at desc, kind, id', [c.org.id, employeeId]);
const keep = async (c: Ctx, f: { employeeId: string; kind: Form['kind']; year: number; figures: unknown; replaces?: string | null; on?: Day; how?: How | null }): Promise<string> =>
  (await c.db.q<{ id: string }>('insert into pay_forms (org_id, employee_id, kind, year, figures, replaces, made_on, made_by, given_on, given_how) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning id', [c.org.id, f.employeeId, f.kind, f.year, JSON.stringify(f.figures), f.replaces ?? null, f.on ?? c.today, c.system ? null : c.userId, f.how ? f.on ?? c.today : null, f.how ?? null]))[0].id;
/** HMRC's logo, which goes on every part of a P45. HMRC gives it out itself, so it isn't in NewBooks. */
export async function hmrcLogo(): Promise<Buffer | null> { const at = process.env.NEWBOOKS_HMRC_LOGO; if (!at) return null; try { const b = await readFile(/* turbopackIgnore: true */ at); return jpeg(b) ? b : null; } catch { return null; } }
async function draw(forms: Form[]): Promise<Buffer> {
  const picture = forms.some((f) => f.kind === 'p45') ? await hmrcLogo() : null, logo = picture && jpeg(picture);
  const pages: Mark[][] = forms.flatMap((f) => (f.kind === 'p45' ? p45(f.figures as P45, logo) : f.kind === 'p60' ? [p60(f.figures as P60)] : letter(f.figures as Letter)));
  return pdf(pages, forms.length === 1 ? FORMS[forms[0].kind] : `${FORMS[forms[0].kind]}s`, { arial: forms[0].kind === 'p45', picture });
}
/** A form as it was given. */
export async function formPaper(ctx: Ctx, id: string): Promise<File> {
  const f = await one<Form & { first_names: string; last_name: string }>(ctx, 'select f.*, e.first_names, e.last_name from pay_forms f join employees e on e.id = f.employee_id where f.org_id = $1 and f.id = $2', [ctx.org.id, id], 'That form was not found.');
  return { name: `${safe(`${FORMS[f.kind]} ${f.kind === 'p60' ? f.year : f.made_on} ${fullName(f)}`)}.pdf`, data: await draw([f]) };
}
export const ownForm = async (ctx: Ctx, id: string): Promise<boolean> => !!(await maybe(ctx, 'select 1 from pay_forms f join employees e on e.id = f.employee_id where f.org_id = $1 and f.id = $2 and not f.void and e.user_id = $3', [ctx.org.id, id, ctx.userId]));

/** Gets a form to somebody the quickest way there is. Nothing happens when it has to be printed. */
async function pass(c: Ctx, form: { id: string; kind: 'p45' | 'p60'; year: number; again?: boolean }, p: { how: How; name: string; email: string | null }): Promise<How> {
  if (p.how === 'paper') return 'paper';
  const online = p.how === 'online', what = form.kind === 'p45' ? 'P45' : `P60 for ${taxYearName(form.year)}`;
  if (p.email) await sendMessage(asSystem(c), { kind: online ? 'pay_form' : 'pay_form_file', to: p.email, status: 'queued', entity: 'pay_form', entityId: form.id, subject: `Your ${what}`,
    body: `${p.name},\n\nYour ${what} is ${online ? 'ready' : 'attached'}.${form.again ? ' It replaces the one you had before, because the figures have changed.' : ''} ${form.kind === 'p45' ? 'Keep Part 1A, and give Parts 2 and 3 to your new employer.' : 'Keep it, because you need it for a tax return and to claim some benefits.'}\n\n${online ? 'Please open NewBooks to see it.\n\n' : ''}${c.org.name}` });
  await c.db.q('update pay_forms set given_on = $2, given_how = $3 where id = $1', [form.id, c.today, p.how]);
  await automated(asSystem(c), 'pay_paper', 'pay_form', form.id);
  return p.how;
}
/** Somebody has handed over forms that were printed. */
export async function gaveForms(ctx: Ctx, o: { ids: string[]; on: Day }): Promise<number> {
  need(ctx, 'payroll.run');
  if (!isDay(o.on) || o.on > ctx.today) throw new UserError('Enter the day they were given it.');
  return inTx(ctx, async (c) => {
    const rows = await c.db.q<{ id: string; employee_id: string; kind: Form['kind']; year: number }>("update pay_forms set given_on = $3, given_how = 'paper' where org_id = $1 and id = any($2::uuid[]) and given_on is null and not void and made_on <= $3 returning id, employee_id, kind, year", [c.org.id, o.ids, o.on]);
    if (!rows.length) throw new UserError('Choose the forms that were given out, and the day, which can\'t be before they were made.');
    for (const f of rows) { await audit(c, 'employee', f.employee_id, 'given', `${FORMS[f.kind]}${f.kind === 'p60' ? ` for ${taxYearName(f.year)}` : ''} given on ${showDate(o.on)}`); if (f.kind === 'p45') await finishTasks(c, 'give_p45', f.employee_id); }
    for (const y of new Set(rows.filter((f) => f.kind === 'p60').map((f) => f.year))) await p60Task(c, y);
    return rows.length;
  });
}

// P45 -------------------------------------------------------------------------------------------------

/** What goes on somebody's P45, or why they can't have one. Pay after they left is never on it. */
export async function p45Facts(c: Ctx, id: string): Promise<{ facts: P45; year: number; pays: Day } | { why: string }> {
  const e = await theEmployer(c), p = await one<EmployeeRow>(c, 'select * from employees where org_id = $1 and id = $2', [c.org.id, id], 'That person was not found.'), who = fullName(p);
  if (!p.left_on) return { why: `${who} hasn't left. Enter their last day first.` };
  if (p.once) return { why: `${who} was paid once, for a single piece of work, so there is no P45. Their payslip is the record of it.` };
  if (p.died) return { why: 'Nobody is given a P45 when somebody dies. Give their payslips to whoever is dealing with their affairs.' };
  const last = await maybe<{ run: Run; frequency: Frequency; tax_code: string; tax_week1: boolean; final: boolean; department: string | null }>(c, `select to_jsonb(r) as run, k.frequency, s.tax_code, s.tax_week1, s.final, d.name as department from payslips s join pay_runs r on r.id = s.run_id join pay_schedules k on k.id = r.schedule_id left join departments d on d.id = s.department_id where s.org_id = $1 and s.employee_id = $2 and r.status in ${STANDS} and not s.after_leaving order by r.pay_day desc, r.number desc limit 1`, [c.org.id, id]);
  if (!last || !(last.final || last.run.ends_on >= p.left_on)) return { why: `${who}'s final pay hasn't been approved yet, so their P45 can't be made.` };
  if (!e.paye_office || !e.paye_reference) return { why: 'A P45 needs your employer PAYE reference. Add it under Payroll settings.' };
  const year = Math.max(last.run.tax_year, taxYear(p.left_on)), here = last.run.tax_year === year, y = (await payYears(c, year, [id], last.run)).get(id), pay = y?.taxable ?? 0, tax = y?.tax ?? 0, before = p.earlier_year === year ? { pay: p.earlier_pay, tax: p.earlier_tax } : null;
  // A marking for each payment by itself ends with the tax year.
  const week1 = here && last.tax_week1, at = taxPeriod(here ? last.run.pay_day : p.left_on, last.frequency), home = place(p.address, p.postcode), work = place(c.org.address);
  return { year, pays: last.run.pay_day, facts: {
    office: e.paye_office, reference: e.paye_reference, nino: p.nino, title: p.title, surname: p.last_name, forenames: p.first_names, left: p.left_on, loan: !!p.loan_plan || p.postgrad, code: here ? last.tax_code : p.tax_code, week1,
    toDate: week1 ? null : { frequency: at.of === 12 ? 'month' : 'week', number: at.told, pay: pay + (before?.pay ?? 0), tax: tax + (before?.tax ?? 0) }, here: week1 || before ? { pay, tax } : null,
    number: p.number, department: last.department, gender: p.gender, born: p.born, address: [...home.lines, ...(p.country ? [p.country] : [])], postcode: home.postcode, employer: [c.org.name, ...work.lines], employerPostcode: work.postcode, date: c.today,
  } };
}
/** Makes somebody's P45, once, and gets it to them. HMRC doesn't allow a second one. */
export async function makeP45(ctx: Ctx, employeeId: string): Promise<{ id: string; how: How }> {
  need(ctx, 'payroll.run');
  return inTx(ctx, async (c) => {
    if (await maybe(c, "select 1 from pay_forms where org_id = $1 and employee_id = $2 and kind = 'p45' and not void", [c.org.id, employeeId])) throw new UserError('Their P45 has been made already. HMRC doesn\'t allow a second one.');
    const f = await p45Facts(c, employeeId);
    if ('why' in f) throw new UserError(f.why);
    const id = await keep(c, { employeeId, kind: 'p45', year: f.year, figures: f.facts }), p = (await reach(c, await theEmployer(c), [employeeId])).get(employeeId)!, how = await pass(c, { id, kind: 'p45', year: f.year }, p);
    await audit(c, 'employee', employeeId, 'p45', `P45 made for ${p.name}${how === 'email' ? ', and emailed to them' : how === 'online' ? ', and put with their payslips' : ''}`);
    if (how === 'paper') await raiseTask(asSystem(c), { kind: 'give_p45', title: `Give ${p.name} their P45`, detail: `They left on ${showDate(f.facts.left)}. Print it from their page, get it to them, and record the day.`, entity: 'employee', entityId: employeeId, role: 'management_accountant', due: f.facts.left > c.today ? f.facts.left : c.today });
    return { id, how };
  });
}
/** Takes back a P45 that they haven't had yet, so that a correct one can be made. */
export async function dropP45(ctx: Ctx, id: string): Promise<void> {
  need(ctx, 'payroll.run');
  await inTx(ctx, async (c) => {
    const f = await one<Form>(c, "select * from pay_forms where org_id = $1 and id = $2 and kind = 'p45' and not void for update", [c.org.id, id], 'That P45 was not found.');
    if (f.given_on) throw new UserError('They already have this P45, and HMRC doesn\'t allow a second one. Write to them with the right figures instead.');
    await c.db.q('update pay_forms set void = true where id = $1', [id]);
    await finishTasks(c, 'give_p45', f.employee_id, 'cancelled');
    await audit(c, 'employee', f.employee_id, 'updated', 'P45 taken back before they had it');
  });
}
/** Whether what a form says still agrees with the payslips. A new address or name doesn't call for another form, so those don't count. */
export const sameFigures = (a: object, b: object): boolean => {
  const inOrder = (x: any): unknown => (Array.isArray(x) ? x.map(inOrder) : x && typeof x === 'object' ? Object.keys(x).sort().map((k) => [k, inOrder(x[k])]) : x ?? null);
  const says = (f: any) => JSON.stringify(['before', 'here', 'toDate', 'code', 'week1', 'ni', 'statutory', 'student', 'postgrad', 'loan', 'nino', 'left'].map((k) => inOrder(f[k])));
  return says(a) === says(b);
};

// P60 -------------------------------------------------------------------------------------------------

export interface P60Line { employeeId: string; number: string; name: string; how: How; facts: P60; form: Form | null; /** The figures have changed since theirs was made. */ changed: boolean }
/** Why the P60s for a tax year can't be made yet, or null once they can. */
export async function p60Wait(c: Ctx, year: number): Promise<string | null> {
  const e = await theEmployer(c), end = taxYearEnd(year);
  if (c.today <= end) return `The tax year ends on ${showDate(end)}.`;
  if (!e.paye_office || !e.paye_reference) return 'A P60 needs your employer PAYE reference. Add it under Payroll settings.';
  const open = await maybe<{ number: string }>(c, "select number from pay_runs where org_id = $1 and tax_year = $2 and status in ('draft','submitted') order by pay_day, number limit 1", [c.org.id, year]);
  if (open) return `${open.number} hasn't been approved yet.`;
  for (const s of (await schedules(c)).filter((x) => x.active)) {
    const p = await nextUnpaid(c, s, e);
    if (p.pays <= end && (await maybe(c, 'select 1 from employees where org_id = $1 and schedule_id = $2 and started_on <= $3 and (left_on is null or left_on >= $4) limit 1', [c.org.id, s.id, p.end, p.start]))) return `Pay for ${runName({ kind: 'regular', starts_on: p.start, ends_on: p.end, pay_day: p.pays }, s)} hasn't been worked out yet.`;
  }
  return null;
}
/** Everybody who worked here on 5 April and was paid in the year, with what their P60 says. */
export async function p60List(c: Ctx, year: number): Promise<P60Line[]> {
  const e = await theEmployer(c), end = taxYearEnd(year), people = await c.db.q<EmployeeRow & { frequency: Frequency; last: { tax_code: string; tax_week1: boolean; frequency: Frequency } | null; form: Form | null }>(`select e.*, k.frequency, (select to_jsonb(x) from (select s.tax_code, s.tax_week1, s.frequency from payslips s join pay_runs r on r.id = s.run_id where s.employee_id = e.id and r.tax_year = $2 and r.status in ${STANDS} order by r.pay_day desc, r.number desc limit 1) x) as last,
      (select to_jsonb(f) from pay_forms f where f.employee_id = e.id and f.kind = 'p60' and f.year = $2 and not f.void and not exists (select 1 from pay_forms n where n.replaces = f.id and not n.void)) as form
    from employees e join pay_schedules k on k.id = e.schedule_id where e.org_id = $1 and e.started_on <= $3 and (e.left_on is null or e.left_on >= $3) order by lower(e.last_name), lower(e.first_names), e.number`, [c.org.id, year, end]);
  const ids = people.map((p) => p.id), [years, by, benefits] = await Promise.all([payYears(c, year, ids), reach(c, e, ids), c.db.q<{ employee_id: string; name: string; amount: number }>(`select s.employee_id, l.name, sum(l.amount)::bigint as amount from payslip_lines l join payslips s on s.id = l.payslip_id join pay_runs r on r.id = s.run_id where l.org_id = $1 and r.tax_year = $2 and l.kind = 'benefit' and r.status in ${STANDS} group by 1, 2 order by 1, 2`, [c.org.id, year])]);
  return people.flatMap((p): P60Line[] => {
    const y = years.get(p.id);
    if (!y) return [];
    const f = p.last?.frequency ?? p.frequency, had = benefits.filter((b) => b.employee_id === p.id), form = p.form;
    const facts: P60 = {
      year, surname: p.last_name, forenames: p.first_names, nino: p.nino, number: p.number, before: p.earlier_year === year ? { pay: p.earlier_pay, tax: p.earlier_tax } : null, here: { pay: y.taxable, tax: y.tax }, code: p.last?.tax_code ?? p.tax_code, week1: (p.last ? p.last.tax_week1 : p.tax_week1) ? (f === 'month' ? 'M1' : 'W1') : null,
      ni: y.ni.map(({ letter: l, atLel, toPt, toUel, employee }) => ({ letter: l, atLel, toPt, toUel, employee })), statutory: Object.fromEntries(STATUTORY.map((k) => [k, y.statutory[k]])) as P60['statutory'], student: y.student, postgrad: y.postgrad, employer: [c.org.name, ...linesOf(c.org.address)], office: e.paye_office ?? '', reference: e.paye_reference ?? '', replacement: false, to: [fullName(p), ...linesOf(p.address, p.postcode, p.country)],
      notes: [...(y.pensionNet ? [`Pay in this employment is after ${money(y.pensionNet)} of pension contributions that were taken before tax.`] : []), ...(had.length ? [`It includes ${money(sum(had, (b) => b.amount))} of benefits that were taxed through your pay, so you won't be taxed on them again: ${listed(had.map((b) => `${b.name} ${money(b.amount)}`))}.`] : [])],
    };
    return [{ employeeId: p.id, number: p.number, name: fullName(p), how: by.get(p.id)!.how, facts, form, changed: !!form && !sameFigures(form.figures, facts) }];
  });
}
/** Makes the P60s for a year that has ended. Anybody whose figures have changed since theirs was made gets a replacement. */
export async function makeP60s(ctx: Ctx, year: number): Promise<{ made: number; replaced: number; paper: number }> {
  need(ctx, 'payroll.run');
  return inTx(ctx, async (c) => {
    const wait = await p60Wait(c, year);
    if (wait) throw new UserError(`P60s for ${taxYearName(year)} can't be made yet. ${wait}`);
    const by = new Map<string, { how: How; name: string; email: string | null }>(), list = (await p60List(c, year)).filter((x) => !x.form || x.changed), out = { made: 0, replaced: 0, paper: 0 };
    for (const [id, p] of await reach(c, await theEmployer(c), list.map((x) => x.employeeId))) by.set(id, p);
    for (const x of list) {
      // One that takes the place of a form somebody already has says so, however many times it is made again before they get it.
      const old = x.form?.given_on ? x.form.id : x.form?.replaces ?? null, again = !!old;
      // One that nobody has had yet is simply made again.
      if (x.form && !x.form.given_on) await c.db.q('update pay_forms set void = true where id = $1', [x.form.id]);
      const id = await keep(c, { employeeId: x.employeeId, kind: 'p60', year, figures: { ...x.facts, replacement: again }, replaces: old }), how = await pass(c, { id, kind: 'p60', year, again }, by.get(x.employeeId)!);
      out[again ? 'replaced' : 'made']++; if (how === 'paper') out.paper++;
      if (again) await audit(c, 'employee', x.employeeId, 'p60', `P60 for ${taxYearName(year)} replaced, because the figures changed`);
    }
    if (out.made) await audit(c, 'payroll', c.org.id, 'p60', `P60s for ${taxYearName(year)} made for ${out.made} ${out.made === 1 ? 'person' : 'people'}`);
    await p60Task(c, year);
    return out;
  });
}
/** Keeps the task to hand out printed P60s in step with how many are left. */
async function p60Task(c: Ctx, year: number): Promise<void> {
  const [{ n }] = await c.db.q<{ n: number }>("select count(*) as n from pay_forms where org_id = $1 and kind = 'p60' and year = $2 and not void and given_on is null", [c.org.id, year]);
  if (!n) { await finishTasks(c, 'give_p60', c.org.id); return; }
  await raiseTask(asSystem(c), { kind: 'give_p60', title: `Give out ${n === 1 ? 'a P60' : `${n} P60s`} for ${taxYearName(year)}`, detail: `${n === 1 ? 'One person gets theirs' : `${n} people get theirs`} on paper. Print them all in one go, hand them out, and record the day. The law gives you until 31 May ${year}.`, entity: 'payroll', entityId: c.org.id, role: 'management_accountant', due: `${year}-05-31` });
}
/** P60s in one file, for printing. `paper` leaves out whoever has theirs already. */
export async function p60sPaper(ctx: Ctx, year: number, paper = false): Promise<File> {
  need(ctx, 'payroll.view');
  const rows = await ctx.db.q<Form>(`select f.* from pay_forms f join employees e on e.id = f.employee_id where f.org_id = $1 and f.kind = 'p60' and f.year = $2 and not f.void and not exists (select 1 from pay_forms n where n.replaces = f.id and not n.void) and (not $3::boolean or f.given_on is null) order by lower(e.last_name), lower(e.first_names), e.number`, [ctx.org.id, year, paper]);
  if (!rows.length) throw new UserError(paper ? 'Everybody has had their P60.' : `No P60s have been made for ${taxYearName(year)}.`);
  return { name: `P60s ${year}.pdf`, data: await draw(rows) };
}

// Letters about pensions ---------------------------------------------------------------------------------

type Pensioned = EmployeeRow & { frequency: Frequency; login: string | null; put: 'enrolled' | 'again' | null; /** Their letter was sent to the address held now, and couldn't be delivered. */ bounced: boolean };
const PENSIONED = `select e.*, k.frequency, case when ${MEMBER} then (select u.email from users u where u.id = e.user_id) end as login,
  (select case when s.workings->'out' = 'null' then 'enrolled' else 'again' end from payslips s join pay_runs r on r.id = s.run_id where s.employee_id = e.id and s.enrolled_on = e.pension_from and r.status in ${STANDS} limit 1) as put,
  exists (select 1 from messages m join pay_forms f on f.id = m.entity_id where f.employee_id = e.id and m.kind = 'pay_form_file' and m.status = 'discarded' and m.error is not null and m.to_addr = coalesce(case when ${MEMBER} then (select u.email from users u where u.id = e.user_id) end, e.email)) as bounced from employees e join pay_schedules k on k.id = e.schedule_id where e.org_id = $1`;
/** Everything the law says somebody has to be told about the pension, as a letter. */
function pensionFacts(c: Ctx, e: EmployerRow, p: Pensioned, on: Day): PensionLetter {
  const s = schemeOf(e), until = e.pension_wait ? addMonths(p.started_on, e.pension_wait) : null;
  return {
    from: us(c), to: { name: fullName(p), lines: linesOf(p.address, p.postcode, p.country) }, date: on, pension: (YEARS[taxYear(on)] ?? YEARS[LAST]).pension, frequency: p.frequency, scheme: s && { ...s, name: e.pension_name!, contact: e.pension_contact, employee: p.pension_employee ?? s.employee, employer: p.pension_employer ?? s.employer },
    why: p.pension === 'in' ? { kind: p.put ?? 'asked', since: p.pension_from! } : until && until > on ? { kind: 'waiting', until } : { kind: 'open' },
  };
}
const NO_CONTACT = 'The letter has to say how people reach the pension provider to opt out. Add that under Payroll settings.';
const cannot = (e: EmployerRow, p: Pensioned): string | null => (p.pension === 'none' ? 'They aren\'t assessed for the pension, so they don\'t get this letter.' : p.pension === 'out' ? 'They have left the pension. They get a letter when they are put back in it.' : p.pension === 'in' && !e.pension_contact ? NO_CONTACT : null);
const pensioned = (c: Ctx, id: string): Promise<Pensioned> => one<Pensioned>(c, `${PENSIONED} and e.id = $2`, [c.org.id, id], 'That person was not found.');
/** What the letter would be about now, or why there isn't one to send. */
export async function pensionWait(c: Ctx, employeeId: string): Promise<{ why: string | null; email: string | null }> { const p = await pensioned(c, employeeId); return { why: cannot(await theEmployer(c), p), email: p.login ?? p.email }; }
/** The letter as it would go today, to look at or print. */
export async function pensionPaper(ctx: Ctx, employeeId: string): Promise<File> {
  need(ctx, 'payroll.view');
  const e = await theEmployer(ctx), p = await pensioned(ctx, employeeId), no = cannot(e, p);
  if (no) throw new UserError(no);
  return { name: `${safe(`Pension letter ${fullName(p)}`)}.pdf`, data: pdf(letter(pensionLetter(pensionFacts(ctx, e, p, ctx.today))), 'Pension letter') };
}
/** Keeps the letter somebody was given, and when. Their month to opt out runs from it. */
async function gave(c: Ctx, e: EmployerRow, p: Pensioned, on: Day, how: How): Promise<string> {
  const f = pensionFacts(c, e, p, on), id = await keep(c, { employeeId: p.id, kind: 'pension', year: taxYear(on), figures: pensionLetter(f), on, how });
  await c.db.q(`update employees set ${p.pension === 'in' ? 'pension_told' : 'pension_notice'} = $2 where id = $1`, [p.id, on]);
  await finishTasks(c, 'pension_duty', p.id);
  await audit(c, 'employee', p.id, 'updated', `${fullName(p)} was written to about their pension on ${showDate(on)}`);
  return id;
}
async function emailLetter(c: Ctx, e: EmployerRow, p: Pensioned): Promise<void> {
  const id = await gave(c, e, p, c.today, 'email');
  await sendMessage(asSystem(c), { kind: 'pay_form_file', to: (p.login ?? p.email)!, status: 'queued', entity: 'pay_form', entityId: id, subject: 'Your workplace pension', body: `${fullName(p)},\n\nThe letter attached is about your workplace pension. It tells you what happens now and what you can choose, so please read it and keep it.\n\n${c.org.name}` });
  await automated(asSystem(c), 'pay_paper', 'pay_form', id);
}
export async function sendPension(ctx: Ctx, employeeId: string): Promise<void> {
  need(ctx, 'payroll.run');
  await inTx(ctx, async (c) => {
    const e = await theEmployer(c), p = await pensioned(c, employeeId), no = cannot(e, p) ?? noEmail(c, fullName(p), p.login ?? p.email);
    if (no) throw new UserError(`${no.replace(/\.$/, '')}.`);
    await emailLetter(c, e, p);
  });
}
/** Stops a letter that hasn't gone yet, when they turn out not to have been enrolled. */
export async function takeBack(c: Ctx, employeeId: string): Promise<void> {
  const m = await maybe<{ id: string; form: string }>(c, "select m.id, f.id as form from messages m join pay_forms f on f.id = m.entity_id where m.org_id = $1 and f.employee_id = $2 and f.kind = 'pension' and not f.void and m.kind = 'pay_form_file' and m.status in ('draft','queued','failed') and m.claimed_at is null order by m.created_at desc limit 1", [c.org.id, employeeId]);
  if (!m) return;
  await c.db.q("update messages set status = 'discarded' where id = $1", [m.id]);
  await c.db.q('update employees e set pension_told = nullif(e.pension_told, f.given_on), pension_notice = nullif(e.pension_notice, f.given_on) from pay_forms f where f.id = $1 and e.id = f.employee_id', [m.form]);
  await c.db.q('update pay_forms set given_on = null, given_how = null where id = $1', [m.form]); await c.db.q('update pay_forms set void = true where id = $1', [m.form]);
}
/** Somebody was handed or posted the letter. */
export async function toldPension(ctx: Ctx, employeeId: string, on: Day): Promise<void> {
  need(ctx, 'payroll.run');
  await inTx(ctx, async (c) => {
    const e = await theEmployer(c), p = await pensioned(c, employeeId), no = p.pension === 'in' && !e.pension_contact ? null : cannot(e, p);
    if (no) throw new UserError(no);
    if (!isDay(on) || on > c.today || on < (p.pension === 'in' ? p.pension_from! : p.started_on)) throw new UserError('Enter the day they were given the letter.');
    await gave(c, e, p, on, 'paper');
  });
}

// Form SSP1 --------------------------------------------------------------------------------------------------

/** Somebody who needs HMRC's form SSP1, because they are off sick and have no sick pay, or soon won't. They use it to claim a benefit instead. */
export interface Ssp1 { id: string; employeeId: string; name: string; /** The first day sick pay can't be paid for. */ from: Day; by: Day; /** What the form gives as the reason, in its own words. */ why: string; /** When they had sick pay, in this absence and those linked to it. */ paid: { from: Day; to: Day }[]; given: Day | null }
const BOX = {
  left: 'Your contract of employment has ended or will be coming to an end.', years: 'You have been sick on and off for more than 3 years and you did not go back to work for more than 8 weeks before you were sick again.',
  had: 'You will soon have been getting SSP for 28 weeks in a row. Or, you have had SSP for 28 weeks in total, made up of separate times you were sick that were 8 weeks or less apart.', nothing: 'Your earnings in the 8 weeks before your sickness absence began were £0.',
};
/** Who needs one. `soon` leaves out anybody who won't for a while, and spells that ended long ago. */
export async function ssp1For(c: Ctx, ids: string[] | null, soon = false): Promise<Ssp1[]> {
  const rows = await c.db.q<AbsenceRow>("select a.* from absences a join employees e on e.id = a.employee_id where a.org_id = $1 and a.kind = 'sick' and not a.void and not e.died and ($2::uuid[] is null or a.employee_id = any($2::uuid[])) order by a.starts_on, a.id", [c.org.id, ids]), people = new Map((await load(c, [...new Set(rows.map((a) => a.employee_id))])).map((p) => [p.id, p])), out: Ssp1[] = [];
  for (const a of rows) {
    const p = people.get(a.employee_id)!, works = p.pay.findLast((x) => x.from <= a.starts_on)?.works ?? p.pay[0]?.works ?? [], chain = [a], on = (d: Day) => a.starts_on <= d && (!a.ends_on || a.ends_on >= d);
    for (let x = a.linked_to; x; x = chain[0].linked_to) { const y = rows.find((r) => r.id === x); if (!y) break; chain.unshift(y); }
    // Somebody who came back early from maternity leave has maternity pay for it, so there is nothing to claim.
    if (!a.entitled && a.why_not?.startsWith(NO_SICK.baby)) continue;
    const ends = sickEnds(a.settled_to ? addDays(a.settled_to, 1) : a.starts_on, works, a.had), left = p.left && on(p.left) && p.left < ends.from ? addDays(p.left, 1) : null;
    const found = !a.entitled ? { from: a.starts_on, by: addDays(a.starts_on, 7), why: a.why_not?.startsWith(TOLD) ? NO_SSP[a.why_not.slice(TOLD.length)] ?? a.why_not.slice(TOLD.length) : BOX[(Object.keys(NO_SICK) as (keyof typeof NO_SICK)[]).find((k) => a.why_not?.startsWith(NO_SICK[k])) as 'had'] ?? a.why_not ?? '' }
      : left ? { from: left, by: addDays(left, 7), why: BOX.left } : !a.ends_on || a.ends_on >= ends.from ? { ...ends, why: BOX.had } : null;
    if (!found || (soon && (found.by > addDays(c.today, 14) || (a.ends_on && a.ends_on < addDays(c.today, -28))))) continue;
    out.push({ id: a.id, employeeId: p.id, name: p.name, ...found, given: a.ssp1_on, paid: chain.filter((x) => x.entitled).map((x) => ({ from: x.starts_on, to: x === a || !x.ends_on ? addDays(found.from, -1) : x.ends_on })).filter((x) => x.from <= x.to) });
  }
  return out;
}
/** They have been given the form, which is HMRC's and is filled in there. */
export async function gaveSsp1(ctx: Ctx, absenceId: string, on: Day): Promise<void> {
  need(ctx, 'payroll.run');
  await inTx(ctx, async (c) => {
    const a = await one<AbsenceRow>(c, "select * from absences where org_id = $1 and id = $2 and kind = 'sick' and not void", [c.org.id, absenceId], 'That absence was not found.');
    if (!isDay(on) || on > c.today || on < a.starts_on) throw new UserError('Enter the day they were given the form.');
    await c.db.q('update absences set ssp1_on = $2 where id = $1', [a.id, on]);
    await audit(c, 'employee', a.employee_id, 'updated', `They were given a form about their absence on ${showDate(on)}`);
    await paperwork(c);
  });
}

// Every day ------------------------------------------------------------------------------------------------

/**
 * Letters and forms that have fallen due. Each one goes by itself when the person can be reached, and otherwise somebody is asked to print it.
 * It runs after a pay run is approved, when somebody's details change, and in the daily round.
 */
export async function paperwork(c: Ctx): Promise<void> {
  const e = await employer(c), sys = asSystem(c);
  if (!e) return;
  // An email that couldn't be delivered hasn't given anybody anything, so it has to reach them some other way.
  for (const m of await c.db.q<{ id: string; form: string; employee_id: string; kind: Form['kind']; year: number; name: string; left_on: Day }>("select m.id, f.id as form, f.employee_id, f.kind, f.year, e.first_names || ' ' || e.last_name as name, e.left_on from messages m join pay_forms f on f.id = m.entity_id join employees e on e.id = f.employee_id where m.org_id = $1 and m.kind = 'pay_form_file' and m.status = 'failed' and not f.void order by m.created_at, m.id", [c.org.id])) {
    if (m.kind === 'pension') await c.db.q('update employees e set pension_told = nullif(e.pension_told, f.given_on), pension_notice = nullif(e.pension_notice, f.given_on) from pay_forms f where f.id = $1 and e.id = f.employee_id', [m.form]);
    await c.db.q('update pay_forms set given_on = null, given_how = null where id = $1', [m.form]);
    if (m.kind === 'pension') await c.db.q('update pay_forms set void = true where id = $1', [m.form]);
    await c.db.q("update messages set status = 'discarded', error = coalesce(error, 'It couldn''t be sent') where id = $1", [m.id]);
    await audit(sys, 'employee', m.employee_id, 'updated', `The email with their ${m.kind === 'pension' ? 'pension letter' : FORMS[m.kind]} didn't reach them`);
    if (m.kind === 'p45') await raiseTask(sys, { kind: 'give_p45', title: `Give ${m.name} their P45`, detail: 'The email with it didn\'t reach them. Print it from their page, get it to them, and record the day.', entity: 'employee', entityId: m.employee_id, role: 'management_accountant', due: c.today });
    if (m.kind === 'p60') await p60Task(c, m.year);
  }
  // Somebody put in the pension, and somebody new who wasn't. People who came from another system were told by it.
  const letters = await c.db.q<Pensioned>(`${PENSIONED} and (e.left_on is null or e.left_on >= $2) and ((e.pension = 'in' and e.pension_from >= e.paid_from and e.pension_from <= $2 and (e.pension_told is null or e.pension_told < e.pension_from))
    or (e.pension = 'assess' and e.pension_notice is null and e.paid_from <= e.started_on and e.started_on <= $2 and ($3 > 0 or e.started_on + 35 <= $2 or exists (select 1 from payslips s join pay_runs r on r.id = s.run_id where s.employee_id = e.id and r.status in ${STANDS})))) order by e.number`, [c.org.id, c.today, e.pension_wait]);
  for (const p of letters) {
    const name = fullName(p), age = ageOn(p.born, c.today), member = p.pension === 'in';
    if (age < 16 || age >= 75) continue;
    const no = cannot(e, p), not = noEmail(c, name, p.login ?? p.email) ?? (p.bounced ? `An email to ${p.login ?? p.email} didn't reach them` : null);
    if (!no && !not) { await emailLetter(sys, e, p); continue; }
    const by = addDays(member ? p.pension_from! : p.started_on, 42), what = member ? `They have been in ${e.pension_name} since ${showDate(p.pension_from)}.` : e.pension_wait && addMonths(p.started_on, e.pension_wait) > c.today ? `They will be assessed for the pension on ${showDate(addMonths(p.started_on, e.pension_wait))}.` : 'They haven\'t been put in a pension, but can ask to join one.';
    await raiseTask(sys, { kind: 'pension_duty', title: `Tell ${name} about ${member ? 'their' : 'the'} pension`, detail: `${what} The law gives you until ${showDate(by)} to write to them. ${no ? `${no} NewBooks then has the letter ready.` : `${not}, so print the letter from their page and record the day they had it.`}`, entity: 'employee', entityId: p.id, role: 'management_accountant', due: by });
  }
  // Form SSP1 is for whoever is off sick without sick pay, or soon will be.
  const sick = (await ssp1For(c, null, true)).filter((x) => !x.given), held = await c.db.q<{ id: string; given: boolean }>("select t.entity_id as id, exists (select 1 from absences a where a.employee_id = t.entity_id and a.ssp1_on is not null and not a.void) as given from tasks t where t.org_id = $1 and t.kind = 'give_ssp1' and t.status = 'open' order by t.entity_id", [c.org.id]);
  for (const t of held) if (!sick.some((x) => x.employeeId === t.id)) await finishTasks(c, 'give_ssp1', t.id, t.given ? 'done' : 'cancelled');
  for (const x of sick) await raiseTask(sys, { kind: 'give_ssp1', title: `Give ${x.name} form SSP1`, detail: `They ${x.from <= c.today ? 'have had no sick pay' : 'will have no more sick pay'} from ${showDate(x.from)}, and use this form to claim a benefit instead. Their page has what to write on it.`, entity: 'employee', entityId: x.employeeId, role: 'management_accountant', due: x.by });
  // A P45 is due once somebody has left and has had their final pay.
  for (const p of await c.db.q<{ id: string }>(`select e.id from employees e where e.org_id = $1 and e.left_on <= $2 and not e.died and not e.once and e.left_on >= e.paid_from and not exists (select 1 from pay_forms f where f.employee_id = e.id and f.kind = 'p45' and not f.void) and exists (select 1 from payslips s join pay_runs r on r.id = s.run_id where s.employee_id = e.id and r.status in ${STANDS} and not s.after_leaving and r.bank_day <= $2 and (s.final or r.ends_on >= e.left_on)) order by e.left_on, e.number`, [c.org.id, c.today])) {
    if (e.paye_office && e.paye_reference) await makeP45(sys, p.id);
  }
  // HMRC has the last figures for a year by 19 April, so nobody is likely to need a replacement after that.
  const year = taxYear(c.today) - 1;
  if (c.today >= `${year}-04-20` && YEARS[year] && e.starts_on <= taxYearEnd(year) && !(await p60Wait(c, year)) && (await p60List(c, year)).some((x) => !x.form || x.changed)) await makeP60s(sys, year);
}

// Somebody's own ----------------------------------------------------------------------------------------------

export interface Mine { name: string; number: string; slips: { id: string; pay_day: Day; /** The day it reached them, or is due to. */ paid_on: Day; what: string; gross: number; net: number; paid: boolean }[]; forms: Form[] }
/** What the person who is signed in has been given. Nobody sees anything until the pay run has been approved. */
export async function mine(ctx: Ctx): Promise<Mine | null> {
  const p = await maybe<EmployeeRow>(ctx, 'select * from employees where org_id = $1 and user_id = $2', [ctx.org.id, ctx.userId]);
  if (!p) return null;
  const rows = await ctx.db.q<{ id: string; run: Run; frequency: Frequency; gross: number; net: number }>(`select s.id, to_jsonb(r) as run, k.frequency, s.gross, s.net from payslips s join pay_runs r on r.id = s.run_id join pay_schedules k on k.id = r.schedule_id where s.org_id = $1 and s.employee_id = $2 and r.status in ${STANDS} order by r.pay_day desc, r.number desc`, [ctx.org.id, p.id]);
  return { name: fullName(p), number: p.number, slips: rows.map((r) => ({ id: r.id, pay_day: r.run.pay_day, paid_on: r.run.paid_on ?? r.run.bank_day, what: upper(runName(r.run, r)), gross: r.gross, net: r.net, paid: r.run.status === 'paid' })), forms: await formsOf(ctx, p.id) };
}
