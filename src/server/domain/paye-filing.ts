import { Ctx, UserError, asSystem, inTx, need, still } from '../context';
import { audit, automated, finishTasks, insertAll, maybe, raiseTask } from '../core';
import { type SignIn, newTransaction } from '../connect/engine';
import { missing } from '../connect/services';
import { type Marked } from '../connect/xml';
import { ONLINE, type Online, chase, findLost, isLost, reached, sendOnline, signInFor } from './online';
import { AbsenceRow, EmployeeRow, EmployerRow, employer, fullName, schedules, theEmployer } from './pay-records';
import { type PayYear, noPay, payExtras, payYears } from './pay-year';
import { Figures, Filed, Job, Jobs, MonthJob, MonthSaid, SlipRow, State, TheRun, Told, figuresOf, isLast, isNothing, lastSlips, monthId, monthsDue, niSoFar, nothing, paidIn, placeNow, plus, runsDue, slipsOf, states } from './paye-told';
import { type Run, expected } from './payroll';
import { taxMonth, taxMonthDates, taxPeriod, taxWeek, taxYear, taxYearEnd, taxYearName, taxYearStart } from '../payroll/calendar';
import type { Letter } from '../payroll/ni';
import { EPS, EpsIn, FPS, Final, Lack, Late, REPORT_YEARS, Reported, eps, fps, keysOf, lacks, lacksRefs, statementFor, totalsTold } from '../payroll/rti';
import { Day, addDays, addMonths, dayOf, showDate } from '@/lib/dates';
import { sum } from '@/lib/money';
import { few, linesOf, listed } from '@/lib/words';

// Reports to HMRC about pay: one for each pay day and one for each tax month that needs it. They are made from payslips that people have
// been given, sent by whoever runs payroll with their own HMRC sign-in, and followed until HMRC answers.

const NIL = '00000000-0000-0000-0000-000000000000';
const refsOf = (c: Ctx, e: EmployerRow) => ({ office: e.paye_office, reference: e.paye_reference, accounts: e.accounts_reference, agent: c.role === 'practice_accountant' });
export const jobKey = (j: Job): string => `${j.way}.${j.run.id}.${j.year}`;

// One report of pay --------------------------------------------------------------------------------

export interface Report { key: string; job: Job; title: string; people: Reported[]; said: Map<string, Told>; final: Final | null; /** What it leaves for the next report. */ notes: string[]; lacks: Lack[]; /** Why it can't go yet, whatever anybody enters. */ cannot: string | null }
/** Why HMRC, or this version of NewBooks, can't take a report for a tax year yet. */
const early = (c: Ctx, year: number): string | null => !REPORT_YEARS[year] ? `NewBooks doesn't have HMRC's layout for ${taxYearName(year)} yet. Install the version that does.` : c.today < `${year - 1}-03-01` ? `HMRC takes reports for ${taxYearName(year)} from 1 March ${year - 1}.` : null;
const titleOf = (j: Job): string => (j.way === 0 ? `report of ${j.leavers.length === 1 ? 'somebody' : 'people'} leaving` : j.way === -1 ? `report taking back pay on ${showDate(j.run.pay_day)}` : `${j.back.length ? 'corrected ' : ''}report of pay on ${showDate(j.run.pay_day)}`);

/** Puts together everything a report has to say, from the payslips and from what HMRC knows already. */
async function compose(c: Ctx, e: EmployerRow, d: Jobs, j: Job, late: Late | null): Promise<Report> {
  const { year, run } = j, gone = j.way === -1 ? [run] : j.back, corrects = gone.length > 0, over = c.today > taxYearEnd(year), mine = j.way === 1 ? await slipsOf(c, [run.id]) : [], theirs = gone.length ? await slipsOf(c, gone.map((g) => g.id)) : [];
  const ids = [...new Set([...mine, ...theirs].map((s) => s.employee_id).concat(j.leavers))], upTo = j.way === 0 ? null : { id: j.way === 1 ? run.id : NIL, pay_day: run.pay_day, number: run.number };
  const list = <T,>(sql: string) => c.db.q<T & { employee_id: string }>(sql, [c.org.id, ids]);
  const [rows, pay, away, before, years, extras, last, known] = await Promise.all([
    c.db.q<EmployeeRow>('select * from employees where org_id = $1 and id = any($2::uuid[]) order by lower(last_name), lower(first_names), number', [c.org.id, ids]),
    list<{ from_date: Day; basis: 'salary' | 'hourly'; hours: number | null }>('select employee_id, from_date, basis, hours from employee_pay where org_id = $1 and employee_id = any($2::uuid[]) order by from_date, id'),
    list<AbsenceRow>('select * from absences where org_id = $1 and employee_id = any($2::uuid[]) and not void order by starts_on, created_at, id'),
    list<{ taxable: number; tax: number; ni: { earned: number }[] }>('select employee_id, taxable, tax, ni from employee_before where org_id = $1 and employee_id = any($2::uuid[])'),
    payYears(c, year, ids, upTo), payExtras(c, year, ids, upTo), lastSlips(c, ids), states(c, d.filings, ids),
  ]);
  const people: Reported[] = [], said = new Map<string, Told>(), notes: string[] = [];
  for (const p of rows) {
    const s = known.get(p.id)!, slip = mine.find((x) => x.employee_id === p.id) ?? null, old = theirs.filter((x) => x.employee_id === p.id).at(-1) ?? null, recent = last.find((x) => x.employee_id === p.id) ?? null, leaver = j.leavers.includes(p.id), from: SlipRow | null = slip ?? old ?? recent;
    const full = slip ? figuresOf(slip) : nothing(), had = gone.reduce((n, g) => plus(n, s.runs.get(g.id)?.figures ?? nothing()), nothing()), change = plus(full, had, -1), after = slip ? slip.after_leaving : gone.some((g) => s.runs.get(g.id)?.after), end = taxYearEnd(year);
    // Once HMRC has a last day it keeps that one, because a different date would look like a second job.
    const lastDay = p.left_on && !p.once ? s.left ?? p.left_on : null, left = lastDay && lastDay <= end && (leaver || slip?.final || after || (slip ? p.left_on! <= slip.ends_on : s.left)) ? lastDay : null;
    if (!leaver && ((!s.last && isNothing(full)) || (corrects && isNothing(change) && !(left && !s.left)))) continue;
    // HMRC treats every payment after somebody has left as a new job, unless the second and later ones only change the totals. After the
    // year has ended, only its totals can be put right.
    const again = !!after && !corrects && [...s.runs.values()].some((x) => x.after && x.year === year), now: Figures = again || (corrects && over) ? nothing() : change;
    const y: PayYear = years.get(p.id) ?? noPay(), x = extras.get(p.id), sofar = s.years[year] ?? { known: [], letters: [] }, letters = [...new Set([...y.ni.map((n) => n.letter), ...Object.keys(now.ni), ...sofar.letters])], rate = pay.filter((r) => r.employee_id === p.id && r.from_date <= (from?.ends_on ?? c.today)).at(-1) ?? pay.find((r) => r.employee_id === p.id) ?? null;
    const pays = j.way !== 0 ? run.pay_day : recent?.tax_year === year ? recent.pay_day : [taxYearStart(year), c.today, end].sort()[1], frequency = p.once ? 'week' as const : from?.frequency ?? run.schedule.frequency, came = p.started_on < p.paid_from, elsewhere = before.some((b) => b.employee_id === p.id && (b.taxable || b.tax || b.ni.some((n) => n.earned)));
    // Whoever paid them before has told HMRC that they started. Nobody has when they came this tax year without any pay so far.
    const starts = !p.once && !s.started && (!came || (taxYear(p.started_on) === year && !elsewhere)), code = from?.tax_code ?? p.tax_code, director = slip?.workings.director as { way: string } | null | undefined, week = p.director_from && taxYear(p.director_from) === year && !s.weeks.includes(year) && !(came && p.director_from < p.paid_from) ? taxWeek(p.director_from) : 1;
    const share = away.filter((a) => a.employee_id === p.id && a.kind === 'shared' && a.entitled).at(-1), partner = share ? `${share.partner_first ?? ''} ${share.partner_last ?? ''}`.trim() : '', asks = y.statutory.shpp > 0 && !!share && (!partner || partner !== s.partner), long = (a: AbsenceRow) => a.employee_id === p.id && a.starts_on <= pays && (!a.ends_on || (a.ends_on >= pays && a.ends_on >= addMonths(a.starts_on, 3)));
    // HMRC says not to change more than one of these in the same report.
    const is = { title: p.title, first: p.first_names, last: p.last_name, born: p.born, gender: p.gender }, was = s.last, moved = was ? ([['name', is.first !== was.first || is.last !== was.last], ['date of birth', is.born !== was.born], ['sex', is.gender !== was.gender]] as const).filter(([, m]) => m).map(([k]) => k) : [];
    if (was && moved.length > 1) {
      if (moved[0] === 'name') Object.assign(is, { born: was.born }); if (moved.includes('sex')) is.gender = was.gender;
      notes.push(`${fullName(p)}'s ${listed(moved.slice(1))} ${moved.length > 2 ? 'have' : 'has'} changed too. HMRC takes one change at a time, so ${moved.length > 2 ? 'those go' : 'that goes'} with the next report.`);
    }
    const r: Reported = {
      id: p.id, number: p.number, title: is.title, firstNames: is.first, lastName: is.last, nino: p.nino, born: is.born, gender: is.gender, address: linesOf(p.address), postcode: /^(JE|GY|IM)\d/i.test(p.postcode ?? '') ? null : p.postcode, country: p.country,
      partner: asks ? { firstNames: share!.partner_first ?? '', lastName: share!.partner_last ?? '', nino: share!.partner_nino } : null, director: director ? { way: director.way === 'yearly' ? 'AN' : 'AL', week: week > 1 ? week : null } : null,
      starter: starts ? { on: p.started_on, statement: statementFor({ statement: p.statement, p45: p.p45, tax_code: code }), student: !!p.loan_plan, postgrad: p.postgrad } : null, workplace: p.workplace_postcode, oldNumber: !s.moved && p.old_number && p.old_number !== p.number ? p.old_number : null,
      irregular: p.irregular || (!!slip && !slip.gross && away.some(long)), left, once: p.once, frequency, pays, period: p.once ? taxWeek(pays) : taxPeriod(pays, frequency).told, hours: rate?.hours ?? null, varies: rate?.basis === 'hourly', code, week1: from?.tax_week1 ?? p.tax_week1, after: !!after, strike: !!slip?.strike, plan: from?.loan_plan ?? (now.student ? p.loan_plan : null),
      late: corrects || j.way === 0 || again ? 'H' : leaver || c.today <= run.pay_day ? null : late, now, known: sofar.known,
      year: { taxable: y.taxable, tax: y.tax, student: y.student, postgrad: y.postgrad, benefits: y.benefits, pensionNet: y.pensionNet, pensionOther: y.pensionOther, class1a: x?.class1a ?? 0, statutory: { ...y.statutory, spbp: y.statutory.spbp - (x?.north?.amount ?? 0) }, ni: x?.north ?? null },
      insurance: letters.map((l) => ({ letter: l as Letter, now: now.ni[l] ?? { earned: 0, employee: 0, employer: 0 }, year: niSoFar(y, l), counts: !!x?.letters.includes(l) || sofar.letters.includes(l) })),
    };
    people.push(r);
    said.set(p.id, {
      run: slip ? full : null, number: p.number, ...is, started: starts, left, partner: asks ? partner : null, week: r.director?.week != null, moved: !!r.oldNumber, after: !!after, known: totalsTold(r), letters: r.insurance.filter((i) => i.counts && i.letter !== 'X').map((i) => i.letter),
    });
  }
  const final: Final | null = j.way === 1 && (await isLast(c, e, run)) && !(corrects && d.filings.some((f) => f.tax_year === year && f.said.final)) ? { year: true } : null;
  return { key: jobKey(j), job: j, title: titleOf(j), people, said, final, notes, cannot: early(c, year), lacks: lacks({ ...refsOf(c, e), people }, c.today) };
}
export interface Totals { people: number; taxable: number; tax: number; employee: number; employer: number }
export const totalsOf = (r: Pick<Report, 'people'>): Totals => ({ people: r.people.length, taxable: sum(r.people, (p) => p.now.taxable), tax: sum(r.people, (p) => p.now.tax), employee: sum(r.people, (p) => sum(p.insurance, (i) => i.now.employee)), employer: sum(r.people, (p) => sum(p.insurance, (i) => i.now.employer)) });

// One summary of a tax month -----------------------------------------------------------------------

export interface Summary { job: MonthJob; title: string; lacks: Lack[]; cannot: string | null }
export const monthTitle = (j: Pick<MonthJob, 'start' | 'end'>): string => `summary for ${showDate(j.start)} to ${showDate(j.end)}`;
const summaryOf = (c: Ctx, e: EmployerRow, j: MonthJob): Summary => ({ job: j, title: monthTitle(j), lacks: lacksRefs(refsOf(c, e)), cannot: early(c, j.year) });
/** The figures as HMRC takes them. It ties money reclaimed to a tax month only near that month, and otherwise takes it for the year so far. */
const epsOf = (c: Ctx, e: EmployerRow, j: MonthJob): EpsIn => ({
  ...refsOf(c, e), year: j.year, nobody: j.nobody ? { from: j.start, to: j.end } : null, inactive: j.inactive, allowance: j.allowance, final: j.final,
  recovered: j.recovered && { month: c.today >= addMonths(j.start, -1) && c.today <= j.due ? j.month : null, pay: j.recovered.pay, extra: j.recovered.extra, ni: j.recovered.ni ?? undefined }, levy: j.levy && { ...j.levy, month: j.month },
});
const saysOf = (j: MonthJob): MonthSaid => ({ nobody: j.nobody, allowance: j.allowance, recovered: j.recovered, levy: j.levy, final: j.final, inactive: j.inactive });

// Sending ------------------------------------------------------------------------------------------

interface Filing { kind: 'fps' | 'eps'; entity: string; title: string; year: number; month: number; marked: Marked | null; said: object; runs: { id: string; way: 1 | -1 }[]; people: { id: string; said: Told }[] }
/** Keeps a report just before it goes, or one that went from somewhere else. From then on HMRC counts as having it, until it says otherwise. */
async function record(c: Ctx, f: Filing): Promise<string> {
  const at = placeNow(c), [{ id }] = await c.db.q<{ id: string }>(`insert into filings (org_id, kind, entity_id, title, practice, test, status, body, reference, follow, sent_by, answered_at, elsewhere, tax_year, tax_month, said)
    values ($1, $2, $3, $4, $5, $6, $7::text, $8, $9, $10, $11, case when $7::text = 'accepted' then nb_now() end, $12, $13, $14, $15) returning id`,
  [c.org.id, f.kind, f.entity, f.title, at.practice, at.test, f.marked ? 'sending' : 'accepted', f.marked?.xml ?? '', f.marked?.shown ?? null, JSON.stringify({ cls: f.kind === 'fps' ? FPS : EPS, transaction: newTransaction(), correlation: null, url: null, after: null }), c.system ? null : c.userId, !f.marked, f.year, f.month, JSON.stringify(f.said)]);
  await insertAll(c, 'filing_runs', { filing_id: 'uuid', run_id: 'uuid', way: 'int' }, f.runs.map((r) => ({ filing_id: id, run_id: r.id, way: r.way })));
  await insertAll(c, 'filing_people', { filing_id: 'uuid', employee_id: 'uuid', place: 'int', said: 'jsonb' }, f.people.map((p, i) => ({ filing_id: id, employee_id: p.id, place: i + 1, said: p.said })));
  await audit(c, 'filing', id, 'sent', f.marked ? `${f.title[0].toUpperCase()}${f.title.slice(1)} sent to HMRC${at.practice ? ' (the practice copy)' : at.test ? ' (its test service)' : ''}` : `Recorded that HMRC had the ${f.title} from other software`);
  await finishTasks(c, f.kind === 'fps' ? 'tell_hmrc' : 'tell_hmrc_month', f.entity);
  return id;
}
const filingOf = (c: Ctx, e: EmployerRow, r: Report, sends: boolean): Filing => ({
  kind: 'fps', entity: r.job.run.id, title: r.title, year: r.job.year, month: r.job.run.tax_year === r.job.year ? r.job.run.tax_month : 1, marked: sends ? fps({ ...refsOf(c, e), year: r.job.year, people: r.people, final: r.final }) : null,
  said: { final: r.final, late: r.people.find((p) => p.late && p.late !== 'H')?.late ?? null, corrects: r.job.way !== 1 || r.job.back.length > 0, ...totalsOf(r) }, people: r.people.map((p) => ({ id: p.id, said: r.said.get(p.id)! })),
  runs: [...(r.job.way === 1 ? [{ id: r.job.run.id, way: 1 as const }] : []), ...(r.job.way === -1 ? [r.job.run] : r.job.back).map((b) => ({ id: b.id, way: -1 as const }))],
});
const monthFiling = (c: Ctx, e: EmployerRow, j: MonthJob, sends: boolean): Filing => ({ kind: 'eps', entity: j.id, title: monthTitle(j), year: j.year, month: j.month, marked: sends ? eps(epsOf(c, e, j)) : null, said: saysOf(j), runs: [], people: [] });

/** Records the next report that is due and can go. Whatever is missing something is left for somebody to put right. */
async function next(c: Ctx, tried: Set<string>, late: Record<string, Late | null>): Promise<string | null> {
  const e = await theEmployer(c), d = await runsDue(c, e), fresh = (k: string) => { const is = !tried.has(k); tried.add(k); return is; };
  for (const j of d.jobs) if (fresh(jobKey(j))) { const r = await compose(c, e, d, j, late[jobKey(j)] ?? null); if ((r.people.length || r.final) && !r.cannot && !r.lacks.length) return record(c, filingOf(c, e, r, true)); }
  for (const j of (await monthsDue(c, e, d)).jobs) if (fresh(j.id)) { const s = summaryOf(c, e, j); if (!s.cannot && !s.lacks.length) return record(c, monthFiling(c, e, j, true)); }
  return null;
}
const CLOSED = (ctx: Ctx): void => { need(ctx, 'payroll.run'); const no = missing('hmrc_online', ctx.org); if (no) throw new UserError(`Reports can't go to HMRC from here yet. ${no}`); };
/** Sends one thing and says whether to go on. Anything that isn't about the report itself would stop the next one too. */
async function out(ctx: Ctx, id: string, e: EmployerRow, signIn: SignIn): Promise<{ f: Online; stop: string | null }> {
  const f = await sendOnline(ctx, id, keysOf(refsOf(ctx, e)), signIn);
  return { f, stop: f.answer.signIn || f.status === 'unknown' || (f.status === 'refused' && !f.answer.faults?.length) ? f.problem : null };
}
export interface Sent { filings: Online[]; /** Why the rest didn't go. */ stopped: string | null }
/** How long somebody waits here for HMRC's answers. After that NewBooks goes on asking by itself. */
const WAIT = 20;
export async function sendReports(ctx: Ctx, o: { user: string; password: string; /** Why any are late, by their key. */ late?: Record<string, Late | null>; wait?: number }): Promise<Sent> {
  CLOSED(ctx);
  const signIn = signInFor(ctx, o), e = await theEmployer(ctx), tried = new Set<string>(), ids: string[] = [];
  // Nothing goes twice: whatever was left hanging is settled first.
  await findLost(ctx, signIn, 'paye');
  let stopped: string | null = null;
  while (!stopped) {
    const id = await inTx(ctx, (c) => next(c, tried, o.late ?? {}));
    if (!id) break;
    ids.push(id); stopped = (await out(ctx, id, e, signIn)).stop;
  }
  await chase(ctx, null, o.wait ?? WAIT);
  return { filings: ids.length ? await payeFilings(ctx, ids) : [], stopped };
}

/** Finds out what became of anything that HMRC never answered about. */
export async function findOut(ctx: Ctx, o: { user: string; password: string }): Promise<Online[]> {
  CLOSED(ctx);
  const lost = (await unsettled(ctx)).filter(isLost).map((f) => f.id);
  await findLost(ctx, signInFor(ctx, o), 'paye'); await chase(ctx, null, WAIT);
  return lost.length ? payeFilings(ctx, lost) : [];
}

/** Records that HMRC has some reports already, because they went from other software. */
export async function toldElsewhere(ctx: Ctx, keys: string[]): Promise<number> {
  need(ctx, 'payroll.run');
  return inTx(ctx, async (c) => {
    const e = await theEmployer(c); let n = 0;
    for (const j of (await runsDue(c, e)).jobs.filter((x) => keys.includes(jobKey(x)))) { const d = await runsDue(c, e), at = d.jobs.find((x) => jobKey(x) === jobKey(j)); if (at) { await record(c, filingOf(c, e, await compose(c, e, d, at, null), false)); n++; } }
    for (const j of (await monthsDue(c, e, await runsDue(c, e))).jobs.filter((x) => keys.includes(x.id))) { await record(c, monthFiling(c, e, j, false)); n++; }
    if (!n) throw new UserError('Choose which reports HMRC has.');
    await remindHmrc(c);
    return n;
  });
}

/** Tells HMRC, before it happens, that nobody will be paid for some whole tax months, or that there are no more employees at all. */
export async function sendNotice(ctx: Ctx, o: { user: string; password: string } & ({ months: number } | { ceased: Day })): Promise<Online> {
  CLOSED(ctx);
  const signIn = signInFor(ctx, o), e = await theEmployer(ctx);
  const id = await inTx(ctx, async (c) => {
    const year = taxYear(c.today), month = taxMonth(c.today), { start, end } = taxMonthDates(year, month), none: MonthJob = { id: monthId(c.org.id, year, month), year, month, start, end, due: end, again: false, nobody: false, allowance: null, recovered: null, levy: null, final: null, inactive: null };
    if ('months' in o) {
      if (!Number.isInteger(o.months) || o.months < 1 || o.months > 12) throw new UserError('HMRC takes this for between 1 and 12 months at a time.');
      none.inactive = { from: addDays(end, 1), to: addDays(addMonths(addDays(end, 1), o.months), -1) };
      const day = (await Promise.all((await schedules(c)).filter((s) => s.active).map((s) => expected(c, s, e, none.inactive!.to)))).filter((d): d is Day => !!d).sort()[0];
      if (day) throw new UserError(`There are people to pay on ${showDate(day)}. If they have left, enter their last days first.`);
    } else {
      if (o.ceased > c.today) throw new UserError('Enter the day you stopped, which can\'t be in the future.');
      const here = await c.db.q<EmployeeRow>('select * from employees where org_id = $1 and not once and (left_on is null or left_on > $2) order by lower(last_name), lower(first_names), number', [c.org.id, o.ceased]), due = (await runsDue(c, e)).jobs;
      if (here.length) throw new UserError(`${few(here.map(fullName), 3)} still ${here.length === 1 ? 'works' : 'work'} here. Enter ${here.length === 1 ? 'their last day' : 'everybody\'s last day'} first.`);
      if (due.length) throw new UserError('Send the reports that are due first. HMRC has to know when everybody left.');
      none.final = { ceased: o.ceased };
    }
    // The month they are in counts too, when nobody has been paid in it.
    none.nobody = !(await paidIn(c, year, month)) && !(await runsDue(c, e)).filings.some((f) => f.kind === 'eps' && f.entity_id === none.id && f.said.nobody);
    const s = summaryOf(c, e, none); if (s.cannot || s.lacks.length) throw new UserError(s.cannot ?? s.lacks[0].text);
    return record(c, { ...monthFiling(c, e, none, true), title: 'ceased' in o ? 'notice that you have stopped employing people' : `notice that nobody will be paid until ${showDate(none.inactive!.to)}` });
  });
  await out(ctx, id, e, signIn); await chase(ctx, [id], WAIT);
  return (await payeFilings(ctx, [id]))[0];
}

// What there is to see -----------------------------------------------------------------------------

/** Reports that have gone, the newest first. A try that never got as far as HMRC is left out unless it is asked for by name. */
export const payeFilings = (ctx: Ctx, ids: string[] | null = null, limit = 200): Promise<Online[]> => ctx.db.q<Online>(`${ONLINE} left join pay_runs p on p.id = f.entity_id where f.org_id = $1 and f.kind in ('fps','eps') and case when $2::uuid[] is null then f.status <> 'refused' or ${reached('f')} else f.id = any($2::uuid[]) end order by f.sent_at desc, p.pay_day desc nulls last, p.number desc, f.tax_year desc, f.tax_month desc, f.id limit $3`, [ctx.org.id, ids, limit]);
/** Whatever HMRC hasn't settled yet. */
const unsettled = (c: Ctx): Promise<Online[]> => c.db.q<Online>(`${ONLINE} where f.org_id = $1 and f.kind in ('fps','eps') and f.status in ('sending','unknown','waiting') order by f.sent_at, f.id`, [c.org.id]);
export interface RunTold { ok: boolean; says: string; /** Reports that say something about it, in the order they went. */ sent: Online[] }
/** Whether HMRC has been told of a pay run, or that it was cancelled. Nothing when there is nothing to tell. */
export async function runTold(ctx: Ctx, r: Pick<Run, 'id' | 'status' | 'pay_day'>): Promise<RunTold | null> {
  const at = placeNow(ctx), all = await ctx.db.q<Online & { way: number }>(`select f.*, u.name as by, w.way from filings f join filing_runs w on w.filing_id = f.id left join users u on u.id = f.sent_by where f.org_id = $1 and w.run_id = $2 and f.practice = $3 and f.test = $4 and (f.status <> 'refused' or ${reached('f')}) order by f.sent_at, f.id`, [ctx.org.id, r.id, at.practice, at.test]);
  const last = (way: number) => all.findLast((f) => f.way === way && f.status !== 'refused'), of = (ok: boolean, says: string): RunTold => ({ ok, says, sent: all }), on = (f: Online) => showDate(dayOf(f.sent_at));
  const state = (f: Online, had: string): RunTold => (f.elsewhere ? of(true, `${had} It went from other software.`) : f.status === 'accepted' ? of(true, `${had} The report was accepted on ${showDate(dayOf(f.answered_at!))}.`) : of(false, isLost(f) ? `A report was sent on ${on(f)}, and HMRC never answered.` : `A report was sent on ${on(f)}. HMRC hasn't answered yet.`));
  const told = last(1), back = last(-1), due = async () => { const e = await employer(ctx); return e && (await runsDue(ctx, e)); };
  if (r.status === 'cancelled') {
    if (!told) return null;
    if (back) return state(back, 'HMRC knows that it was cancelled.');
    const now = [...((await due())?.same ?? [])].find(([, x]) => x.id === r.id);
    return now ? of(true, 'The run that replaced it has the same figures, so HMRC has nothing to change.') : of(false, 'HMRC was told about it before it was cancelled, and still has to be told that it was.');
  }
  if (!['approved', 'paid'].includes(r.status)) return null;
  if (told) return state(told, 'HMRC has been told.');
  const d = await due(), same = d?.same.get(r.id);
  if (same) return of(true, `HMRC had the same figures from ${same.number}, which was cancelled.`);
  if (!d?.jobs.some((j) => j.way === 1 && j.run.id === r.id)) return null;
  return of(false, `${all.length ? 'HMRC refused the last report. ' : ''}HMRC ${r.pay_day < ctx.today ? 'should have been told' : 'has to be told'} about it by ${showDate(r.pay_day)}.`);
}
/** Who is at each place in a report that went, and the payslip that their figures came from. */
export const placesOf = (ctx: Ctx, id: string): Promise<{ place: number; employee_id: string; slip_id: string | null }[]> => ctx.db.q("select p.place, p.employee_id, (select s.id from filing_runs r join payslips s on s.run_id = r.run_id and s.employee_id = p.employee_id where r.filing_id = p.filing_id and r.way = 1) as slip_id from filing_people p where p.org_id = $1 and p.filing_id = $2 order by p.place", [ctx.org.id, id]);
/** The message a report would be if it went now. There is none for a tax year whose layout isn't known. */
export const asSent = (c: Ctx, e: EmployerRow, r: Report): string | null => (REPORT_YEARS[r.job.year] ? fps({ ...refsOf(c, e), year: r.job.year, people: r.people, final: r.final }).xml : null);
export const monthAsSent = (c: Ctx, e: EmployerRow, s: Summary): string | null => (REPORT_YEARS[s.job.year] ? eps(epsOf(c, e, s.job)).xml : null);
/** The last try for each thing, when it didn't work. */
async function failed(c: Ctx): Promise<Map<string, Online>> {
  const at = placeNow(c), last = await c.db.q<Online>("select distinct on (entity_id) * from filings where org_id = $1 and kind in ('fps','eps') and practice = $2 and test = $3 order by entity_id, sent_at desc, id", [c.org.id, at.practice, at.test]);
  return new Map(last.filter((f) => f.status === 'refused' && f.problem).map((f) => [f.entity_id, f]));
}
export interface ToTell { employer: EmployerRow; reports: Report[]; months: Summary[]; waits: { run: TheRun; text: string }[]; wait: string | null; same: Map<string, TheRun>; /** Nobody knows yet whether these arrived. */ lost: Online[]; waiting: Online[]; /** The last try, by the pay run or month it was about, when it didn't work. */ failed: Map<string, Online>; /** Why nothing can be sent from this server. */ closed: string | null }
/** Everything HMRC is owed a report of, worked out from one moment. */
export const toTell = (ctx: Ctx): Promise<ToTell | null> => still(ctx, async (c) => {
  need(c, 'payroll.view');
  const e = await employer(c);
  if (!e) return null;
  const d = await runsDue(c, e), m = await monthsDue(c, e, d), reports: Report[] = [], open = await unsettled(c);
  for (const j of d.jobs) { const r = await compose(c, e, d, j, null); if (r.people.length || r.final) reports.push(r); }
  return { employer: e, reports, months: m.jobs.map((j) => summaryOf(c, e, j)), waits: d.waits, wait: m.wait, same: d.same, lost: open.filter(isLost), waiting: open.filter((f) => !isLost(f)), failed: await failed(c), closed: missing('hmrc_online', c.org) };
});

// Keeping up ---------------------------------------------------------------------------------------

/** Puts whatever HMRC still has to be told on somebody's list, and takes off whatever has been told. */
export async function remindHmrc(c: Ctx): Promise<void> {
  const e = await employer(c), sys = asSystem(c);
  if (!e) return;
  const d = await runsDue(c, e), m = await monthsDue(c, e, d), no = await failed(c), want = new Set<string>(), closed = missing('hmrc_online', c.org), how = closed ? 'It has to go from other software, because this server isn\'t set up to send it.' : 'NewBooks has it ready to check and send.';
  const ask = async (kind: string, entity: string, id: string, title: string, detail: string, due: Day) => { want.add(`${kind} ${id}`); await raiseTask(sys, { kind, title, detail: `${no.has(id) ? `The last try didn't work. ${no.get(id)!.problem} ` : ''}${detail}`, entity, entityId: id, role: 'management_accountant', due, high: due <= c.today }); };
  for (const j of d.jobs) {
    if (j.way === 0) await ask('tell_hmrc', 'pay_run', j.run.id, `Tell HMRC that ${j.leavers.length === 1 ? 'somebody has' : `${j.leavers.length} people have`} left`, `No pay day is coming that would say so. ${how}`, addDays(c.today, 7));
    else await ask('tell_hmrc', 'pay_run', j.run.id, j.way === 1 ? `${j.back.length ? 'Correct what HMRC has for' : 'Tell HMRC about'} pay on ${showDate(j.run.pay_day)}` : `Tell HMRC that nobody was paid from ${j.run.number}`, j.way === 1 && !j.back.length ? `${j.run.kind === 'extra' ? `This is for ${j.run.number}, which was paid outside the usual days. ` : ''}HMRC has to know on or before pay day. ${how}` : `HMRC was told about ${listed((j.way === 1 ? j.back : [j.run]).map((r) => r.number))}, which was cancelled since. ${how}`, j.run.pay_day > c.today ? j.run.pay_day : j.way === 1 && !j.back.length ? j.run.pay_day : c.today);
  }
  for (const j of m.jobs) await ask('tell_hmrc_month', 'pay_month', j.id, `Send HMRC the ${monthTitle(j)}`, `${saysWhy(j)} HMRC wants it by ${showDate(j.due)}. ${how}`, j.due);
  for (const f of (await unsettled(c)).filter(isLost)) await ask(f.kind === 'fps' ? 'tell_hmrc' : 'tell_hmrc_month', f.kind === 'fps' ? 'pay_run' : 'pay_month', f.entity_id, `Find out whether HMRC has the ${f.title}`, 'HMRC\'s answer never came back. Signing in to HMRC from NewBooks finds out what happened.', c.today);
  for (const t of await c.db.q<{ kind: string; entity_id: string }>("select kind, entity_id from tasks where org_id = $1 and status = 'open' and kind in ('tell_hmrc','tell_hmrc_month')", [c.org.id])) if (!want.has(`${t.kind} ${t.entity_id}`)) await finishTasks(sys, t.kind, t.entity_id);
}
/** What a summary has to say, in a sentence or two. */
export function saysWhy(j: MonthSaid): string {
  return [j.nobody && 'Nobody was paid.', j.recovered && 'It gives what you have reclaimed of statutory pay.', j.allowance !== null && (j.allowance ? 'It claims Employment Allowance.' : 'It stops your claim for Employment Allowance.'), j.levy && 'It gives the Apprenticeship Levy so far this year.', j.final && 'It says the tax year is finished.'].filter(Boolean).join(' ');
}
/** After an outcome: the time it saved, or the work it leaves. */
export async function payeAnswered(c: Ctx, f: Online): Promise<void> {
  if (f.status === 'accepted' && !f.answer.byHand) await automated(asSystem(c), 'pay_reported', 'filing', f.id);
  await remindHmrc(c);
}
/** HMRC says which person it means by their place in the report. */
export async function whoAt(c: Ctx, f: Pick<Online, 'id' | 'kind'>, where: string | null): Promise<string | null> {
  const n = f.kind === 'fps' && /Employee\[(\d+)\]/.exec(where ?? '')?.[1];
  const p = n ? await maybe<EmployeeRow>(c, 'select e.* from filing_people p join employees e on e.id = p.employee_id where p.org_id = $1 and p.filing_id = $2 and p.place = $3', [c.org.id, f.id, +n]) : null;
  return p && fullName(p);
}
export type { State, Filed };
