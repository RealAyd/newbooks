import { Ctx, UserError, asSystem, inTx, need } from '../context';
import { audit, finishTasks, maybe, nextNumber, one, raiseTask } from '../core';
import { AbsenceRow, EmployeeRow, STANDS, ScheduleRow, TOLD, absencesOf, cameWithPay, decideAll, employer, fullName, load, payAccounts, schedules, theEmployer } from './pay-records';
import { redraft } from './payroll';
import { paperwork } from './pay-papers';
import { FREQUENCIES, Frequency, Period, periodOn, taxYear, taxYearName, taxYearStart } from '../payroll/calendar';
import { LEAVE, Leave } from '../payroll/leave';
import { LETTERS, Letter, NI_BASIS, NiBasis, ageOn, letterFor } from '../payroll/ni';
import { ORDERS, OrderKind, PENSION_ON, PensionOn, RELIEF, Relief } from '../payroll/deductions';
import { readCode } from '../payroll/paye';
import { NI_POSTCODE } from '../payroll/rti';
import { LAST, Plan, YEARS } from '../payroll/years';
import { Item, Person, familyUntil, zero } from '../payroll/build';
import { Day, addDays, addMonths, daysBetween, isDay, showDate } from '@/lib/dates';
import { money } from '@/lib/money';
import { few, listed } from '@/lib/words';

const clean = (v?: string | null): string | null => v?.replace(/\s+/g, ' ').trim() || null;
const day = (d: Day | null | undefined, what: string): Day => { if (!d || !isDay(d)) throw new UserError(`${what} needs a date.`); return d; };

// Setting payroll up ------------------------------------------------------------------------------

export interface EmployerIn {
  payeOffice?: string | null; payeReference?: string | null; accountsReference?: string | null; startsOn: Day; small: boolean; allowance: boolean; levy: boolean; /** Their part of the levy allowance, when connected employers share it. */ levyShare?: number | null; quarterly: boolean; bankAccountId: string | null; eachPerson: boolean;
  /** Send payslips as files to people who don't sign in. */ emailSlips?: boolean;
  /** What was used, reclaimed or paid earlier in the same tax year, from the system used before. */
  before?: { allowance?: number; recovered?: number; compensation?: number; levy?: number; paybill?: number };
}
/** The employer's own details. The first time, it also puts the accounts in place that pay is posted to. */
export async function saveEmployer(ctx: Ctx, e: EmployerIn): Promise<void> {
  need(ctx, 'payroll.run');
  const office = clean(e.payeOffice), reference = clean(e.payeReference)?.toUpperCase() ?? null, accounts = clean(e.accountsReference)?.toUpperCase().replace(/\s/g, '') ?? null;
  if (office && !/^\d{3}$/.test(office)) throw new UserError('The first part of an employer PAYE reference is three figures, such as 123 in 123/AB456.');
  if (reference && !/^[A-Z0-9]{1,10}$/.test(reference)) throw new UserError('The second part of an employer PAYE reference is up to ten letters and figures, such as AB456 in 123/AB456.');
  if (!office !== !reference) throw new UserError('Enter both parts of the employer PAYE reference.');
  if (accounts && !/^\d{3}P[A-Z]\d{7}[\dX]$/.test(accounts)) throw new UserError('An Accounts Office reference looks like 123PA00012345. It is on the letter HMRC sent when you registered as an employer.');
  day(e.startsOn, 'The first pay day here');
  const y = YEARS[taxYear(e.startsOn)], share = e.levy ? e.levyShare ?? null : null;
  if (share !== null && !(share >= 0 && share <= (y ?? YEARS[LAST]).levy.allowance)) throw new UserError(`Your share of the levy allowance is between nothing and the whole ${money((y ?? YEARS[LAST]).levy.allowance, { round: true })}.`);
  if (!y) throw new UserError(`NewBooks can work out pay from ${showDate(taxYearStart(Math.min(...Object.keys(YEARS).map(Number))))}, so choose a pay day after that.`);
  await inTx(ctx, async (c) => {
    const old = await employer(c), paid = await maybe<{ d: Day }>(c, "select min(pay_day) as d from pay_runs where org_id = $1 and status <> 'cancelled'", [c.org.id]);
    if (old && old.starts_on !== e.startsOn && paid?.d) throw new UserError(`Pay has already been worked out here for ${showDate(paid.d)}, so the first pay day can't change.`);
    if (e.bankAccountId) await one(c, 'select id from bank_accounts where org_id = $1 and id = $2', [c.org.id, e.bankAccountId], 'Choose the account people are paid from.');
    const before = JSON.stringify(e.before && Object.values(e.before).some(Boolean) ? { ...e.before, year: taxYear(e.startsOn) } : {});
    await c.db.q(`insert into payroll_employer (org_id, paye_office, paye_reference, accounts_reference, starts_on, small_employer, allowance, levy, quarterly, bank_account_id, each_person, before, email_slips, levy_share) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
      on conflict (org_id) do update set paye_office = $2, paye_reference = $3, accounts_reference = $4, starts_on = $5, small_employer = $6, allowance = $7, levy = $8, quarterly = $9, bank_account_id = $10, each_person = $11, before = $12, email_slips = $13, levy_share = $14, updated_at = nb_now()`,
    [c.org.id, office, reference, accounts, e.startsOn, e.small, e.allowance, e.levy, e.quarterly, e.bankAccountId, e.eachPerson, before, !!e.emailSlips, share]);
    if (!old) await payAccounts(c);
    await audit(c, 'payroll', c.org.id, old ? 'updated' : 'created', old ? 'Payroll settings changed' : `Payroll set up, for pay days from ${showDate(e.startsOn)}`);
    if (old) await redraft(c);
  });
}

export interface SchemeIn { name: string; reference?: string | null; /** How people reach the provider to opt out, such as its website or phone number. */ contact?: string | null; relief: Relief; on: PensionOn; /** Percentages, as 3 for 3%. */ employer: number; employee: number; occupational: boolean; wait: number; reenrolOn: Day | null }
/** The workplace pension people are enrolled in. The least each side can pay is checked for the usual kind of scheme. */
export async function savePension(ctx: Ctx, s: SchemeIn | null): Promise<void> {
  need(ctx, 'payroll.run');
  const bp = (n: number) => Math.round(n * 100);
  if (s) {
    if (!clean(s.name)) throw new UserError('Enter the name of the pension scheme.');
    if (!(s.relief in RELIEF) || !(s.on in PENSION_ON)) throw new UserError('Choose how contributions are taken, and what they are worked out on.');
    if (![s.employer, s.employee].every((n) => Number.isFinite(n) && n >= 0 && n <= 100)) throw new UserError('Contributions are percentages between 0 and 100.');
    if (![0, 1, 2, 3].includes(s.wait)) throw new UserError('You can wait up to three months before assessing somebody new.');
  }
  await inTx(ctx, async (c) => {
    const e = await employer(c), y = YEARS[Math.max(...Object.keys(YEARS).map(Number))];
    if (!e) throw new UserError('Set up payroll first.');
    if (s?.on === 'band' && (bp(s.employer) < y.pension.employer || bp(s.employer) + bp(s.employee) < y.pension.total)) throw new UserError(`On earnings between the limits, you have to pay at least ${y.pension.employer / 100}%, and ${y.pension.total / 100}% together with what they pay.`);
    if (!s && (await maybe(c, "select 1 from employees where org_id = $1 and pension = 'in' and left_on is null", [c.org.id]))) throw new UserError('People are paying into this pension. Take them out of it first.');
    await c.db.q('update payroll_employer set pension_name = $2, pension_reference = $3, pension_relief = $4, pension_on = $5, pension_employer = $6, pension_employee = $7, pension_occupational = $8, pension_wait = $9, reenrol_on = $10, pension_contact = $11, updated_at = nb_now() where org_id = $1',
      s ? [c.org.id, clean(s.name), clean(s.reference), s.relief, s.on, bp(s.employer), bp(s.employee), s.occupational, s.wait, s.reenrolOn, clean(s.contact)] : [c.org.id, null, null, null, null, null, null, false, 0, null, null]);
    await audit(c, 'payroll', c.org.id, 'updated', s ? `Pension set to ${clean(s.name)}: ${s.employer}% from the employer and ${s.employee}% from employees` : 'Pension scheme removed');
    await redraft(c);
    await paperwork(c);
  });
}

export interface ScheduleIn { name: string; frequency: Frequency; /** Weekly pay: the first day of any one period, and days from its end to pay day. Monthly: the day of the month, 31 for the last. */ anchor: Day | null; payDay: number; inArrears: boolean }
export async function saveSchedule(ctx: Ctx, s: ScheduleIn, id?: string | null): Promise<string> {
  need(ctx, 'payroll.run');
  const name = clean(s.name), month = s.frequency === 'month';
  if (!name) throw new UserError('Give this pay day a name, such as Monthly staff.');
  if (!(s.frequency in FREQUENCIES)) throw new UserError('Choose how often they are paid.');
  if (!Number.isInteger(s.payDay) || s.payDay < (month ? 1 : 0) || s.payDay > 31) throw new UserError(month ? 'Choose a day of the month from 1 to 31.' : 'Choose how many days after the week ends they are paid.');
  const anchor = month ? '2026-04-01' : day(s.anchor, 'The first day of a pay period');
  return inTx(ctx, async (c) => {
    if (!(await employer(c))) throw new UserError('Set up payroll first.');
    if (!id) {
      const [r] = await c.db.q<{ id: string }>('insert into pay_schedules (org_id, name, frequency, anchor, pay_day, in_arrears) values ($1,$2,$3,$4,$5,$6) returning id', [c.org.id, name, s.frequency, anchor, s.payDay, month && s.inArrears]);
      await audit(c, 'payroll', c.org.id, 'updated', `Pay day added: ${name}, ${FREQUENCIES[s.frequency].name.toLowerCase()}`);
      return r.id;
    }
    const old = await one<any>(c, 'select * from pay_schedules where org_id = $1 and id = $2', [c.org.id, id]);
    const moved = old.frequency !== s.frequency || old.anchor !== anchor || old.pay_day !== s.payDay || old.in_arrears !== (month && s.inArrears);
    if (moved && (await maybe(c, "select 1 from pay_runs where org_id = $1 and schedule_id = $2 and status <> 'cancelled' limit 1", [c.org.id, id]))) throw new UserError('Pay has been worked out on these days already. Add a new pay day, and move people to it.');
    await c.db.q('update pay_schedules set name = $2, frequency = $3, anchor = $4, pay_day = $5, in_arrears = $6 where id = $1', [id, name, s.frequency, anchor, s.payDay, month && s.inArrears]);
    await audit(c, 'payroll', c.org.id, 'updated', `Pay day changed: ${name}`);
    return id;
  });
}

/** Stops using a pay day once nobody is paid on it, or starts using it again. What was paid on it stays on record. */
export async function useSchedule(ctx: Ctx, id: string, on: boolean): Promise<void> {
  need(ctx, 'payroll.run');
  await inTx(ctx, async (c) => {
    const s = await one<ScheduleRow>(c, 'select * from pay_schedules where org_id = $1 and id = $2 for update', [c.org.id, id], 'That pay day was not found.');
    if (s.active === on) return;
    if (!on) {
      const who = await c.db.q<EmployeeRow>('select * from employees where org_id = $1 and schedule_id = $2 and (left_on is null or left_on >= $3) order by last_name, first_names, number', [c.org.id, id, c.today]);
      if (who.length) throw new UserError(`${few(who.map(fullName), 3)} ${who.length === 1 ? 'is' : 'are'} still paid on it.`);
      const open = await maybe<{ number: string }>(c, "select number from pay_runs where org_id = $1 and schedule_id = $2 and status in ('draft','submitted','approved') order by pay_day, number limit 1", [c.org.id, id]);
      if (open) throw new UserError(`${open.number} isn't finished yet.`);
    }
    await c.db.q('update pay_schedules set active = $2 where id = $1', [id, on]);
    await audit(c, 'payroll', c.org.id, 'updated', `${s.name} ${on ? 'is used as a pay day again' : 'is no longer used as a pay day'}`);
  });
}

// People ------------------------------------------------------------------------------------------

export interface DetailsIn { title?: string | null; firstNames: string; lastName: string; nino?: string | null; born: Day; gender: 'F' | 'M' | null; address?: string | null; postcode?: string | null; country?: string | null; email?: string | null; job?: string | null; scheduleId: string; startedOn: Day; userId?: string | null; irregular?: boolean;
  /** What the system that paid them before called them, if it was something else. */ oldNumber?: string | null; /** Taken on for one piece of work with one payment, up to a last day. */ once?: boolean; lastDay?: Day | null }
export interface PayIn { from: Day; basis: 'salary' | 'hourly'; amount: number; hours: number | null; works?: number[]; departmentId?: string | null; fundId?: string | null }
export interface TaxIn {
  /** A P45 from this tax year, a starter checklist, or a code HMRC has sent. */ from: 'p45' | 'checklist' | 'code'; code?: string | null; week1?: boolean; statement?: 'A' | 'B' | 'C' | null; earlierPay?: number; earlierTax?: number; /** The day a new code counts from. */ on?: Day | null;
  niBasis?: NiBasis; niUntil?: Day | null; apprenticeFrom?: Day | null; directorFrom?: Day | null; directorTo?: Day | null; directorWay?: 'yearly' | 'usual'; plan?: Plan | null; postgrad?: boolean;
  /** Where they work, for a freeport or an investment zone. */ workplace?: string | null;
}
export interface BankIn { sortCode: string; accountNumber: string; accountName?: string | null }

const NINO = /^[A-CEGHJ-PR-TW-Z][A-CEGHJ-NPR-TW-Z]\d{6}[A-D]$/, NEVER = /^(BG|GB|KN|NK|NT|TN|ZZ)/;
const POSTCODE = /^(GIR 0AA|[A-Z]{1,2}\d[A-Z\d]? \d[A-Z]{2})$/;
export const postcode = (v?: string | null): string | null => { const s = (v ?? '').toUpperCase().replace(/[^A-Z0-9]/g, ''); return s ? `${s.slice(0, -3)} ${s.slice(-3)}` : null; };
async function details(c: Ctx, d: DetailsIn, id?: string): Promise<unknown[]> {
  const first = clean(d.firstNames), last = clean(d.lastName), nino = (d.nino ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '') || null, code = postcode(d.postcode), country = clean(d.country);
  if (!first || !last) throw new UserError('Enter their first name and last name, as they are on their passport or birth certificate.');
  for (const n of [first, last]) if (n.length > 70 || !/^\p{L}[\p{L}\p{M}' .-]*$/u.test(n)) throw new UserError(`"${n}" has something in it that HMRC won't accept in a name. Use letters, spaces, hyphens and apostrophes.`);
  day(d.born, 'Date of birth'); day(d.startedOn, 'Start date');
  if (nino && (!NINO.test(nino) || NEVER.test(nino))) throw new UserError('A National Insurance number is two letters, six figures and a letter from A to D, such as QQ 12 34 56 C. Leave it empty if they don\'t have one yet.');
  if (ageOn(d.born, d.startedOn) < 13 || ageOn(d.born, d.startedOn) > 100) throw new UserError('Check their date of birth. It makes them too young, or too old, to have started then.');
  if (d.gender !== 'F' && d.gender !== 'M') throw new UserError('HMRC asks for F or M, as it is on their passport or birth certificate.');
  if (code && !country && !POSTCODE.test(code)) throw new UserError(`${code} isn't a UK postcode. For an address abroad, leave it empty and enter the country.`);
  const lines = (d.address ?? '').split('\n').map((l) => l.trim()).filter(Boolean);
  if (lines.length > 4 || lines.some((l) => l.length > 35)) throw new UserError('HMRC takes up to four lines of address, each up to 35 characters.');
  if (!nino && lines.length < 2) throw new UserError('Enter at least two lines of their address. HMRC needs it to find somebody without a National Insurance number.');
  await one(c, 'select id from pay_schedules where org_id = $1 and id = $2 and (active or id = (select schedule_id from employees where id = $3))', [c.org.id, d.scheduleId, id ?? null], 'Choose when they are paid.');
  if (d.userId) {
    await one(c, 'select user_id from memberships where org_id = $1 and user_id = $2', [c.org.id, d.userId], 'Choose somebody who can sign in here.');
    const other = await maybe<EmployeeRow>(c, 'select * from employees where org_id = $1 and user_id = $2 and id is distinct from $3', [c.org.id, d.userId, id ?? null]);
    if (other) throw new UserError(`That sign-in already belongs to ${fullName(other)}.`);
  }
  const old = clean(d.oldNumber);
  if (old && old.length > 35) throw new UserError('A payroll number can have up to 35 characters.');
  if (d.once && day(d.lastDay, 'The last day of the work') < d.startedOn) throw new UserError('The last day of the work can\'t be before the first.');
  const twin = nino ? await maybe<EmployeeRow>(c, 'select * from employees where org_id = $1 and nino = $2 and left_on is null and id is distinct from $3', [c.org.id, nino, id ?? null]) : null;
  if (twin) throw new UserError(`${fullName(twin)} already has that National Insurance number.`);
  return [d.scheduleId, clean(d.title), first, last, nino, d.born, d.gender, lines.join('\n') || null, country ? null : code, country, clean(d.email)?.toLowerCase() ?? null, clean(d.job), d.startedOn, d.userId || null, !!d.irregular, old, !!d.once];
}
const DETAILS = ['schedule_id', 'title', 'first_names', 'last_name', 'nino', 'born', 'gender', 'address', 'postcode', 'country', 'email', 'job', 'started_on', 'user_id', 'irregular', 'old_number', 'once'];
/** Somebody paid once is always taxed on that payment by itself, whatever they bring from another job. */
const single = (code: string): Record<string, unknown> => ({ tax_code: zero(code), tax_week1: true, statement: null, p45: false, earlier_year: null, earlier_pay: 0, earlier_tax: 0 });

/** The tax code somebody starts on. With no P45 it follows from the statement they ticked on the starter checklist. */
export function startingCode(t: Pick<TaxIn, 'from' | 'code' | 'week1' | 'statement'>, startedOn: Day): { code: string; week1: boolean } {
  if (t.from !== 'checklist') {
    const r = readCode(t.code ?? '');
    if (!r) throw new UserError(`${clean(t.code) ? `${clean(t.code)} isn't a tax code` : 'Enter their tax code'}. They look like 1257L, BR, K475 or S1257L.`);
    return { code: r.text, week1: r.week1 || !!t.week1 };
  }
  const y = YEARS[taxYear(startedOn)] ?? Object.values(YEARS).at(-1)!;
  return t.statement === 'A' ? { code: y.emergency, week1: false } : t.statement === 'B' ? { code: y.emergency, week1: true } : t.statement === 'C' ? { code: 'BR', week1: false } : { code: '0T', week1: true };
}
function taxFields(t: TaxIn, startedOn: Day, today: Day): Record<string, unknown> {
  const { code, week1 } = startingCode(t, startedOn), p45 = t.from === 'p45', year = taxYear(startedOn), zone = /^(freeport|zone)/.test(t.niBasis ?? ''), work = zone ? postcode(t.workplace) : null;
  if (t.niBasis && !(t.niBasis in NI_BASIS)) throw new UserError('Choose which National Insurance they pay.');
  if (zone && !work) throw new UserError('Enter the postcode of the freeport or investment zone site they work at. HMRC needs it to accept that National Insurance letter.');
  if (work && !POSTCODE.test(work)) throw new UserError(`${work} isn't a UK postcode.`);
  if (p45 && ((t.earlierPay ?? 0) < 0 || (t.earlierTax ?? 0) < 0)) throw new UserError('Enter the pay and tax from their P45 as they are printed.');
  if (p45 && week1 && ((t.earlierPay ?? 0) || (t.earlierTax ?? 0))) throw new UserError('A P45 with a week 1 or month 1 code has no pay or tax to carry on from. Leave those empty.');
  if (t.directorTo && (!t.directorFrom || t.directorTo < t.directorFrom)) throw new UserError('Check the days they were a director.');
  return {
    tax_code: code, tax_week1: week1, tax_from: t.on ?? (startedOn > today ? startedOn : today), statement: t.statement ?? (p45 ? 'B' : null), p45, earlier_year: p45 && !week1 ? year : null, earlier_pay: p45 && !week1 ? t.earlierPay ?? 0 : 0, earlier_tax: p45 && !week1 ? t.earlierTax ?? 0 : 0,
    ni_basis: t.niBasis ?? 'standard', ni_until: t.niUntil ?? null, workplace_postcode: work, apprentice_from: t.niBasis === 'apprentice' ? t.apprenticeFrom ?? startedOn : null, director_from: t.directorFrom ?? null, director_to: t.directorTo ?? null, director_way: t.directorWay ?? 'yearly', loan_plan: t.plan ?? null, postgrad: !!t.postgrad,
  };
}
const setting = (f: Record<string, unknown>, from: number): string => Object.keys(f).map((k, i) => `${k} = $${i + from}`).join(', ');
const bankFields = (c: Ctx, b: BankIn | null, name: string): Record<string, unknown> => {
  if (!b || (!b.sortCode.trim() && !b.accountNumber.trim())) return { sort_code: null, account_number: null, account_name: null, bank_by: c.userId, bank_on: c.today };
  const sort = b.sortCode.replace(/\D/g, ''), number = b.accountNumber.replace(/\D/g, '');
  if (sort.length !== 6) throw new UserError('A sort code has six figures.');
  if (number.length !== 8) throw new UserError('An account number has eight figures. If theirs has seven, put a 0 in front.');
  return { sort_code: sort, account_number: number, account_name: clean(b.accountName) ?? name, bank_by: c.userId, bank_on: c.today };
};

/** The first period paid here. Whatever was paid before payroll came here isn't worked out again. */
export function firstHere(s: ScheduleRow, startsOn: Day): Period {
  let p = periodOn(s, addMonths(startsOn, -2));
  while (p.pays < startsOn) p = periodOn(s, addDays(p.end, 1));
  return p;
}
export interface NewPerson { details: DetailsIn; pay: PayIn; tax: TaxIn; bank?: BankIn | null; number?: string | null; /** Paid somewhere else before this day. */ paidFrom?: Day | null }
/** Adds somebody to the payroll. */
export async function addPerson(ctx: Ctx, p: NewPerson, quiet = false): Promise<{ id: string; number: string }> {
  need(ctx, 'payroll.run');
  return inTx(ctx, async (c) => {
    const e = await employer(c);
    if (!e) throw new UserError('Set up payroll first.');
    const d = await details(c, p.details), number = clean(p.number) ?? (await freeNumber(c)), s = (await schedules(c)).find((x) => x.id === p.details.scheduleId)!;
    if (number.length > 35) throw new UserError('A payroll number can have up to 35 characters.');
    if (await maybe(c, 'select 1 from employees where org_id = $1 and lower(number) = lower($2)', [c.org.id, number])) throw new UserError(`${number} is already somebody's payroll number.`);
    if (number.toLowerCase() === String(d[DETAILS.indexOf('old_number')] ?? '').toLowerCase()) throw new UserError('Their old payroll number is the same as the new one. Leave it empty.');
    const once = !!p.details.once, from = once ? p.details.startedOn : [p.paidFrom ?? firstHere(s, e.starts_on).start, p.details.startedOn].reduce((a, b) => (a > b ? a : b)), tax = taxFields(p.tax, p.details.startedOn, c.today), f = { ...tax, ...(once ? { ...single(String(tax.tax_code)), left_on: p.details.lastDay } : {}), ...(p.bank ? bankFields(c, p.bank, `${p.details.firstNames} ${p.details.lastName}`) : {}) }, cols = [...DETAILS, ...Object.keys(f)];
    const [r] = await c.db.q<{ id: string }>(`insert into employees (org_id, number, paid_from, ${cols.join(', ')}) values ($1, $2, $3, ${cols.map((_, i) => `$${i + 4}`).join(', ')}) returning id`, [c.org.id, number, from, ...d, ...Object.values(f)]);
    await payRow(c, r.id, { ...p.pay, from: p.pay.from < p.details.startedOn ? p.details.startedOn : p.pay.from });
    await audit(c, 'employee', r.id, 'created', `${clean(p.details.firstNames)} ${clean(p.details.lastName)} added to payroll as ${number}, ${once ? `for one payment, for work from ${showDate(p.details.startedOn)} to ${showDate(p.details.lastDay)}` : `starting ${showDate(p.details.startedOn)}`}`);
    if (!quiet) await redraft(c);
    return { id: r.id, number };
  });
}
async function freeNumber(c: Ctx): Promise<string> { for (;;) { const n = await nextNumber(c, 'person'); if (!(await maybe(c, 'select 1 from employees where org_id = $1 and number = $2', [c.org.id, n]))) return n; } }
const getPerson = (c: Ctx, id: string): Promise<EmployeeRow> => one<EmployeeRow>(c, 'select * from employees where org_id = $1 and id = $2 for update', [c.org.id, id], 'That person was not found.');
/** What a change was, in names of fields and never amounts, because the audit trail is read by more people than payroll is. */
const LABEL: Record<string, string> = { schedule_id: 'pay day', title: 'title', first_names: 'first names', last_name: 'last name', nino: 'National Insurance number', born: 'date of birth', gender: 'sex', address: 'address', postcode: 'postcode', country: 'country', email: 'email', job: 'job', workplace_postcode: 'workplace', started_on: 'start date', user_id: 'sign-in', irregular: 'irregular work', old_number: 'old payroll number', once: 'being paid once', left_on: 'last day',
  tax_code: 'tax code', tax_week1: 'tax code basis', statement: 'starter statement', p45: 'starter statement', earlier_pay: 'earlier pay', earlier_tax: 'earlier tax', ni_basis: 'National Insurance', ni_until: 'National Insurance', apprentice_from: 'apprenticeship', director_from: 'directorship', director_to: 'directorship', director_way: 'directorship', loan_plan: 'student loan', postgrad: 'postgraduate loan' };
async function change(c: Ctx, id: string, f: Record<string, unknown>, what?: string): Promise<void> {
  const old = await getPerson(c, id), changed = Object.keys(f).filter((k) => String((old as any)[k] ?? '') !== String(f[k] ?? ''));
  if (!changed.length) return;
  await c.db.q(`update employees set ${setting(f, 2)} where id = $1`, [id, ...Object.values(f)]);
  const names = [...new Set(changed.map((k) => LABEL[k]).filter(Boolean))];
  await audit(c, 'employee', id, 'updated', what ?? `${fullName(old)}: ${listed(names)} changed`);
  await redraft(c);
}
/** Saves who somebody is. Says so when it changed how they are taxed. */
export async function saveDetails(ctx: Ctx, id: string, d: DetailsIn): Promise<string> {
  need(ctx, 'payroll.run');
  return inTx(ctx, async (c) => {
    const old = await getPerson(c, id), v = await details(c, d, id), f = Object.fromEntries(DETAILS.map((k, i) => [k, v[i]]));
    const run = await maybe<{ number: string }>(c, "select r.number from payslips s join pay_runs r on r.id = s.run_id where s.org_id = $1 and s.employee_id = $2 and r.status in ('approved','paid') order by r.pay_day limit 1", [c.org.id, id]);
    if (run && old.once !== !!d.once) throw new UserError(old.once ? `They had their one payment in ${run.number}, and HMRC is told that no more will follow. If there is more work for them, add them again.` : `They have already been paid in ${run.number}, so they can't be somebody who is paid only once. Enter their last day instead.`);
    if (run && old.once && old.left_on !== d.lastDay) throw new UserError(`They have been paid for this work in ${run.number}, up to ${showDate(old.left_on)}. That can't change now.`);
    if (old.old_number && old.old_number !== f.old_number && (await maybe(c, `select 1 from filing_people p join filings x on x.id = p.filing_id where p.org_id = $1 and p.employee_id = $2 and x.status <> 'refused' and (p.said->>'moved')::boolean limit 1`, [c.org.id, id]))) throw new UserError('HMRC has been told that their payroll number changed from that one, so it can\'t be altered now.');
    if (run && old.started_on !== d.startedOn) throw new UserError(`They have been paid since ${showDate(old.started_on)}, and HMRC has been told that day. It can't change now.`);
    if (run && old.schedule_id !== d.scheduleId) {
      const [a, b] = [old.schedule_id, d.scheduleId].map(async (s) => (await schedules(c)).find((x) => x.id === s)!), x = await a, y = await b;
      if (x.frequency !== y.frequency) throw new UserError(`${FREQUENCIES[x.frequency].name} and ${FREQUENCIES[y.frequency].name.toLowerCase()} pay can't follow each other on one record. Enter the day they left this one, and add them again on the other.`);
    }
    // A single payment has a last day from the start, and a code that doesn't depend on any other job.
    if (d.once) Object.assign(f, single(old.tax_code), { left_on: d.lastDay });
    else if (old.once) Object.assign(f, { left_on: null });
    if (d.startedOn !== old.started_on) { await c.db.q('update employees set paid_from = greatest($2::date, case when paid_from = started_on then $2::date else paid_from end) where id = $1', [id, d.startedOn]); await c.db.q('update employee_pay set from_date = $2 where org_id = $3 and id = (select id from employee_pay where employee_id = $1 order by from_date limit 1)', [id, d.startedOn, c.org.id]); }
    if (!!d.once !== old.once) {
      const first = firstHere((await schedules(c)).find((x) => x.id === d.scheduleId)!, (await theEmployer(c)).starts_on).start;
      await c.db.q('update employees set died = false, paid_from = $2 where id = $1', [id, d.once || first < d.startedOn ? d.startedOn : first]);
    }
    await change(c, id, f);
    // A letter that was waiting for an address can go now.
    await paperwork(c);
    if (run && old.schedule_id !== d.scheduleId) {
      const [{ upto }] = await c.db.q<{ upto: Day | null }>(`select max(r.ends_on) as upto from payslips s join pay_runs r on r.id = s.run_id where s.org_id = $1 and s.employee_id = $2 and r.kind = 'regular' and r.status in ${STANDS}`, [c.org.id, id]);
      if (upto) return `They have been paid up to ${showDate(upto)}, so ${(await schedules(c)).find((x) => x.id === d.scheduleId)!.name} pays them for the days after that.`;
    }
    return d.once && !old.once ? 'They are taxed with code 0T on this payment by itself, and have no P45 afterwards.' : old.once && !d.once ? 'They are now paid like everybody else. Their tax code stays 0T until you enter the one from their P45 or starter checklist.' : '';
  });
}
export async function saveTax(ctx: Ctx, id: string, t: TaxIn): Promise<void> {
  need(ctx, 'payroll.run');
  await inTx(ctx, async (c) => {
    const p = await getPerson(c, id), f = taxFields(t, p.started_on, c.today);
    await change(c, id, { ...f, ...(p.once ? single(String(f.tax_code)) : t.from === 'code' ? { statement: t.statement ?? p.statement, p45: p.p45, earlier_year: p.earlier_year, earlier_pay: p.earlier_pay, earlier_tax: p.earlier_tax } : {}) });
  });
}
export async function savePayee(ctx: Ctx, id: string, b: BankIn | null): Promise<void> {
  need(ctx, 'payroll.run');
  await inTx(ctx, async (c) => {
    const p = await getPerson(c, id), f = bankFields(c, b, fullName(p));
    if (p.sort_code === f.sort_code && p.account_number === f.account_number && p.account_name === f.account_name) return;
    await change(c, id, f, f.account_number ? `${fullName(p)}: bank details set to the account ending ${String(f.account_number).slice(-4)}` : `${fullName(p)}: bank details removed`);
  });
}

async function payRow(c: Ctx, id: string, p: PayIn): Promise<void> {
  const works = [...new Set(p.works?.length ? p.works : [1, 2, 3, 4, 5])].sort();
  day(p.from, 'The day this pay starts');
  if (!['salary', 'hourly'].includes(p.basis)) throw new UserError('Choose a salary or an hourly rate.');
  if (!Number.isInteger(p.amount) || p.amount < 0) throw new UserError(p.basis === 'salary' ? 'Enter their salary for a year.' : 'Enter their rate for an hour.');
  if (p.hours !== null && !(p.hours > 0 && p.hours <= 168)) throw new UserError('Enter their usual hours a week.');
  if (works.some((d) => d < 0 || d > 6)) throw new UserError('Choose the days they work.');
  if (p.departmentId) await one(c, 'select id from departments where org_id = $1 and id = $2', [c.org.id, p.departmentId], 'Choose a department.');
  await c.db.q('insert into employee_pay (org_id, employee_id, from_date, basis, amount, hours, works, department_id, fund_id, created_by) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) on conflict (employee_id, from_date) do update set basis = $4, amount = $5, hours = $6, works = $7, department_id = $8, fund_id = $9, created_by = $10, created_at = nb_now()', [c.org.id, id, p.from, p.basis, p.amount, p.hours, works.join(''), p.departmentId || null, p.fundId || null, c.userId]);
}
/** What somebody is paid from a day on. A day that has been paid already gives back pay, or takes off what was too much. */
export async function setPay(ctx: Ctx, id: string, p: PayIn): Promise<void> {
  need(ctx, 'payroll.run');
  await inTx(ctx, async (c) => {
    const who = await getPerson(c, id);
    if (p.from < who.started_on) throw new UserError(`They started on ${showDate(who.started_on)}, so pay can't begin before then.`);
    await payRow(c, id, p);
    await audit(c, 'employee', id, 'updated', `${fullName(who)}: pay changed from ${showDate(p.from)}`);
    await redraft(c);
  });
}
export async function dropPay(ctx: Ctx, id: string, from: Day): Promise<void> {
  need(ctx, 'payroll.run');
  await inTx(ctx, async (c) => {
    const who = await getPerson(c, id), rows = await c.db.q<{ d: Day }>('select from_date as d from employee_pay where org_id = $1 and employee_id = $2 order by from_date', [c.org.id, id]);
    if (!rows.some((r) => r.d === from)) throw new UserError('That change of pay has already gone.');
    if (rows[0].d === from) throw new UserError('This is what they started on. Change it, or change their start date.');
    await c.db.q('delete from employee_pay where org_id = $1 and employee_id = $2 and from_date = $3', [c.org.id, id, from]);
    await audit(c, 'employee', id, 'updated', `${fullName(who)}: change of pay from ${showDate(from)} taken off`);
    await redraft(c);
  });
}
/** Records somebody's last day, or takes it away again. Says what still has to be paid after it. */
export async function setLeaving(ctx: Ctx, id: string, on: Day | null, died = false): Promise<string> {
  need(ctx, 'payroll.run');
  return inTx(ctx, async (c) => {
    const p = await getPerson(c, id);
    if (p.once) throw new UserError('They were taken on for one payment, so the last day of the work is part of their details. Change it there.');
    if (on && (!isDay(on) || on < p.started_on)) throw new UserError(died ? 'Enter the day they died, after they started here.' : 'Enter the last day they worked, after they started.');
    if (!on) {
      const final = await maybe<{ number: string }>(c, "select r.number from payslips s join pay_runs r on r.id = s.run_id where s.org_id = $1 and s.employee_id = $2 and s.final and r.status in ('approved','paid') limit 1", [c.org.id, id]);
      if (final) throw new UserError(`Their final pay went through in ${final.number}, and HMRC was told that they left. Add them again as a new starter.`);
    }
    await c.db.q('update employees set left_on = $2, died = $3 where id = $1', [id, on, !!on && died]);
    await audit(c, 'employee', id, on ? 'left' : 'updated', !on ? `${fullName(p)} is not leaving` : died ? `${fullName(p)} died on ${showDate(on)}` : `${fullName(p)} leaves on ${showDate(on)}`);
    await decideAll(c, id);
    await finishTasks(c, 'order_left', id, 'cancelled');
    // Whoever sent an order has to hear that the pay it comes out of is ending.
    const orders = on ? await c.db.q<{ kind: OrderKind; payee: string; reference: string | null }>(`select o.kind, o.payee, o.reference from employee_orders o where o.org_id = $1 and o.employee_id = $2 and (o.ends_on is null or o.ends_on >= $3) and (o.owed is null or o.owed > (select coalesce(sum(t.amount),0) from payslip_orders t join payslips s on s.id = t.payslip_id join pay_runs r on r.id = s.run_id where t.order_id = o.id and r.status in ${STANDS})) order by o.received_on, o.payee, o.id`, [c.org.id, id, on]) : [];
    if (orders.length) await raiseTask(asSystem(c), { kind: 'order_left', title: `Tell ${listed([...new Set(orders.map((o) => o.payee))])} that ${fullName(p)} ${died ? 'has died' : 'is leaving'}`, detail: `${died ? `They died on ${showDate(on)}` : `Their last day is ${showDate(on)}`}. ${orders.map((o) => `${o.payee}${o.reference ? `, reference ${o.reference},` : ''} has to be told by ${showDate(addDays(on!, ORDERS[o.kind].tell))}.`).join(' ')} Anything still paid to them after that has the order taken from it as usual.`, entity: 'employee', entityId: id, assignee: c.userId, role: 'management_accountant', due: addDays(on!, Math.min(...orders.map((o) => ORDERS[o.kind].tell))) });
    await redraft(c);
    await paperwork(c);
    const [after] = on && !died ? await load(c, [id]) : [], going = after && familyUntil(after, on!);
    return going ? `Their ${going.pay} goes on until ${showDate(going.until)}, unless they start work for somebody else. After their final pay it is taxed with code 0T on its own. If they haven't asked for a P45, you can leave their last day out until the last payment, so that their usual code is used.` : '';
  });
}

// Regular additions, deductions and orders --------------------------------------------------------

export interface ItemIn { kind: Item['kind']; name: string; amount: number; from: Day; to?: Day | null; stopAt?: number | null; accountId?: string | null }
export async function addItem(ctx: Ctx, id: string, i: ItemIn): Promise<void> {
  need(ctx, 'payroll.run');
  if (!clean(i.name)) throw new UserError('Say what it is for.');
  if (!(i.amount > 0)) throw new UserError('Enter an amount above zero, for each pay day.');
  day(i.from, 'The first day');
  if (i.to && i.to < i.from) throw new UserError('It has to end after it starts.');
  if (i.stopAt !== null && i.stopAt !== undefined && i.stopAt < i.amount) throw new UserError('The total has to be at least one payment.');
  if (i.kind === 'expenses' && !i.accountId) throw new UserError('Choose the account the expenses belong to.');
  await inTx(ctx, async (c) => {
    const p = await getPerson(c, id);
    if (i.accountId) await one(c, 'select id from accounts where org_id = $1 and id = $2', [c.org.id, i.accountId], 'Choose an account.');
    await c.db.q('insert into employee_items (org_id, employee_id, kind, name, amount, starts_on, ends_on, stop_at, account_id, created_by) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)', [c.org.id, id, i.kind, clean(i.name), i.amount, i.from, i.to ?? null, i.stopAt ?? null, i.accountId ?? null, c.userId]);
    await audit(c, 'employee', id, 'updated', `${fullName(p)}: ${clean(i.name)} added from ${showDate(i.from)}`);
    await redraft(c);
  });
}
/** Stops a regular item or an order. One that has never been used goes altogether. */
async function stop(ctx: Ctx, table: 'employee_items' | 'employee_orders', used: string, itemId: string, on: Day): Promise<void> {
  need(ctx, 'payroll.run');
  await inTx(ctx, async (c) => {
    const i = await one<any>(c, `select x.*, e.first_names, e.last_name from ${table} x join employees e on e.id = x.employee_id where x.org_id = $1 and x.id = $2`, [c.org.id, itemId]), name = i.name ?? `${ORDERS[i.kind as OrderKind].name} to ${i.payee}`;
    if (!isDay(on)) throw new UserError('Enter the last day it counts.');
    // Drafts are worked out again afterwards, so anything they hold can go.
    const past = await maybe(c, `select 1 from ${used} u join payslips s on s.id = u.payslip_id join pay_runs r on r.id = s.run_id where u.org_id = $1 and u.${table === 'employee_items' ? 'item_id' : 'order_id'} = $2 and r.status <> 'draft' limit 1`, [c.org.id, itemId]);
    if (past) await c.db.q(`update ${table} set ends_on = greatest($2::date, starts_on) where id = $1`, [itemId, on]);
    else { await c.db.q(`delete from ${used} where org_id = $1 and ${table === 'employee_items' ? 'item_id' : 'order_id'} = $2`, [c.org.id, itemId]); await c.db.q(`delete from ${table} where id = $1`, [itemId]); }
    await audit(c, 'employee', i.employee_id, 'updated', `${fullName(i)}: ${name} ${past ? `ends on ${showDate(on)}` : 'taken off'}`);
    await redraft(c);
  });
}
export const stopItem = (ctx: Ctx, itemId: string, on: Day): Promise<void> => stop(ctx, 'employee_items', 'payslip_lines', itemId, on);
export const stopOrder = (ctx: Ctx, orderId: string, on: Day): Promise<void> => stop(ctx, 'employee_orders', 'payslip_orders', orderId, on);

/** Says that whoever sent an order has been told that somebody left. */
export async function toldOrders(ctx: Ctx, id: string): Promise<void> {
  need(ctx, 'payroll.run');
  await inTx(ctx, async (c) => {
    const p = await getPerson(c, id);
    if (!(await finishTasks(c, 'order_left', id))) throw new UserError('Nobody is waiting to be told.');
    await audit(c, 'employee', id, 'updated', `Everybody with an order against ${fullName(p)} has been told that they left`);
  });
}
export interface OrderIn { kind: OrderKind; payee: string; reference?: string | null; received: Day; amount?: number; protect?: number; owed?: number | null; fee?: boolean; from?: Day | null }
/** A court order, child maintenance or benefit debt that the employer has been told to take from pay. */
export async function addOrder(ctx: Ctx, id: string, o: OrderIn): Promise<void> {
  need(ctx, 'payroll.run');
  const k = ORDERS[o.kind];
  if (!k) throw new UserError('Choose what kind of order it is.');
  if (!clean(o.payee)) throw new UserError('Say who the money goes to.');
  day(o.received, 'The day you received it');
  if (k.fixed && !((o.amount ?? 0) > 0)) throw new UserError('Enter what the order says to take on each pay day.');
  if (!k.fixed && !(o.owed! > 0) && !o.kind.startsWith('benefit')) throw new UserError('Enter the total that is owed, from the order.');
  if ((o.kind === 'court' || o.kind === 'debt') && !((o.protect ?? 0) > 0)) throw new UserError('Enter the protected earnings rate from the order, which is what they have to be left with.');
  await inTx(ctx, async (c) => {
    const p = await getPerson(c, id);
    await c.db.q('insert into employee_orders (org_id, employee_id, kind, payee, reference, received_on, amount, protect, owed, fee, starts_on, created_by) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)', [c.org.id, id, o.kind, clean(o.payee), clean(o.reference), o.received, k.fixed ? o.amount : 0, o.protect ?? 0, o.owed ?? null, !!o.fee, o.from ?? o.received, c.userId]);
    await audit(c, 'employee', id, 'updated', `${fullName(p)}: order added, to be sent to ${clean(o.payee)}`);
    await redraft(c);
  });
}

// Time away ---------------------------------------------------------------------------------------

export interface AbsenceIn {
  kind: Leave; from: Day; to: Day | null; about?: Day | null; fullPay?: boolean; weeks?: number | null; /** Why they can't have statutory pay, when NewBooks can't know. */ whyNot?: string | null; /** Average weekly earnings in pence, when NewBooks doesn't have enough of their pay to work it out. */ average?: number | null;
  /** Paid somewhere else up to this day, and how many days of it that was. */ settledTo?: Day | null; had?: number;
  /** The other parent, for shared parental pay. */ partner?: { firstNames?: string | null; lastName?: string | null; nino?: string | null } | null; /** Where they work, for bereavement pay in Northern Ireland, and whether it is for a miscarriage. */ niPostcode?: string | null; miscarriage?: boolean;
}
/** The other parent's details, checked as far as they were given. HMRC asks for them once shared parental pay has been paid. */
function otherParent(p: AbsenceIn['partner']): [string | null, string | null, string | null] {
  const first = clean(p?.firstNames), last = clean(p?.lastName), nino = (p?.nino ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '') || null;
  for (const n of [first, last]) if (n && (n.length > 70 || !/^\p{L}[\p{L}\p{M}' .-]*$/u.test(n))) throw new UserError(`"${n}" has something in it that HMRC won't accept in a name. Use letters, spaces, hyphens and apostrophes.`);
  if (nino && (!NINO.test(nino) || NEVER.test(nino))) throw new UserError('The other parent\'s National Insurance number is two letters, six figures and a letter from A to D. Leave it empty if you don\'t have it.');
  return [first, last, nino];
}
export async function recordAbsence(ctx: Ctx, employeeId: string, a: AbsenceIn, id?: string | null): Promise<string> {
  need(ctx, 'payroll.run');
  const k = LEAVE[a.kind];
  if (!k) throw new UserError('Choose what kind of time away it is.');
  day(a.from, 'The first day away');
  if (a.to && a.to < a.from) throw new UserError('The last day away can\'t be before the first.');
  if (k.asks && !a.about) throw new UserError(`${k.asks} is missing.`);
  if (a.weeks && (a.weeks < 1 || a.weeks > k.weeks)) throw new UserError(`${k.pay} lasts up to ${k.weeks} weeks.`);
  if (['shared', 'neonatal'].includes(a.kind) && !a.weeks) throw new UserError(`Enter how many weeks of ${k.pay!.toLowerCase()} they can have. ${a.kind === 'shared' ? 'It is what is left of the 39 weeks, as they and the other parent agreed.' : 'It is one for each full week the baby spent in care, up to 12.'}`);
  const parent = a.kind === 'shared' ? otherParent(a.partner) : [null, null, null], north = a.kind === 'bereavement' ? postcode(a.niPostcode) : null;
  if (north && !NI_POSTCODE.test(north)) throw new UserError(`${north} isn't a postcode in Northern Ireland. They all begin with BT. Leave it empty for anybody who works somewhere else.`);
  if (a.kind === 'bereavement' && a.miscarriage && !north) throw new UserError('Pay after a miscarriage is only for people who work in Northern Ireland. Enter the postcode they work at.');
  if (a.to && (a.kind === 'paternity' || a.kind === 'bereavement') && daysBetween(a.from, a.to) + 1 > 14) throw new UserError(`${k.name} leave is up to two weeks.`);
  return inTx(ctx, async (c) => {
    const p = await getPerson(c, employeeId), all = await absencesOf(c, employeeId), old = id ? all.find((x) => x.id === id) : null;
    if (id && !old) throw new UserError('That absence was not found.');
    if (a.from < p.started_on) throw new UserError(`They started on ${showDate(p.started_on)}.`);
    const clash = all.find((x) => x.id !== id && !x.void && x.starts_on <= (a.to ?? '9999-12-31') && (x.ends_on ?? '9999-12-31') >= a.from);
    if (clash && a.kind === 'sick' && clash.kind === 'maternity') throw new UserError(`They are on maternity leave from ${showDate(clash.starts_on)}, and have maternity pay rather than sick pay while it lasts.`);
    if (clash && a.kind === 'sick' && clash.kind === 'adoption') throw new UserError('Sick pay takes the place of adoption pay in any week they are sick. End the adoption leave the day before, record the sickness, then record the rest of the leave with the same date they were matched.');
    if (clash) throw new UserError(`That overlaps with ${LEAVE[clash.kind].name.toLowerCase()} from ${showDate(clash.starts_on)}${clash.ends_on ? ` to ${showDate(clash.ends_on)}` : ', which has no last day yet'}.`);
    if (a.from < p.paid_from && !a.settledTo && (!a.to || a.to >= p.paid_from) && k.line) throw new UserError(`This began before their pay came to NewBooks on ${showDate(p.paid_from)}. Enter how many days of ${k.pay!.toLowerCase()} they had already been paid, up to the day before.`);
    const told = clean(a.whyNot), typed = a.average !== null && a.average !== undefined && a.average > 0;
    const v = [a.kind, a.from, a.to, a.about ?? null, !!a.fullPay, a.weeks ?? null, a.settledTo ?? (a.from < p.paid_from ? addDays(p.paid_from, -1) : null), a.had ?? 0, !told, told ? `${TOLD}${told}` : null, typed ? a.average! * 10_000 : null, typed ? `entered by ${c.userName}` : null, typed, ...parent, north, north ? !!a.miscarriage : null];
    const cols = ['kind', 'starts_on', 'ends_on', 'about', 'full_pay', 'weeks', 'settled_to', 'had', 'entitled', 'why_not', 'awe', 'awe_how', 'awe_typed', 'partner_first', 'partner_last', 'partner_nino', 'ni_postcode', 'miscarriage'];
    const [r] = old ? await c.db.q<{ id: string }>(`update absences set ${cols.map((x, i) => `${x} = $${i + 2}`).join(', ')} where id = $1 returning id`, [old.id, ...v]) : await c.db.q<{ id: string }>(`insert into absences (org_id, employee_id, recorded_by, ${cols.join(', ')}) values ($1, $2, $3, ${cols.map((_, i) => `$${i + 4}`).join(', ')}) returning id`, [c.org.id, employeeId, c.userId, ...v]);
    await decideAll(c, employeeId);
    // Why somebody is away is health or family information, so the audit trail gives only the dates.
    await audit(c, 'employee', employeeId, 'updated', `${fullName(p)}: time away ${old ? 'changed' : 'recorded'}, from ${showDate(a.from)}${a.to ? ` to ${showDate(a.to)}` : ''}`);
    await redraft(c);
    await paperwork(c);
    return r.id;
  });
}
/** Takes out an absence that was a mistake. If it has been paid, the next payslip puts that right. */
export async function dropAbsence(ctx: Ctx, id: string): Promise<void> {
  need(ctx, 'payroll.run');
  await inTx(ctx, async (c) => {
    const a = await one<AbsenceRow>(c, 'select * from absences where org_id = $1 and id = $2', [c.org.id, id], 'That absence was not found.'), p = await getPerson(c, a.employee_id);
    const paid = await maybe(c, "select 1 from payslip_lines l join payslips s on s.id = l.payslip_id join pay_runs r on r.id = s.run_id where l.org_id = $1 and l.absence_id = $2 and r.status <> 'draft' limit 1", [c.org.id, id]);
    await c.db.q('update absences set linked_to = null where org_id = $1 and linked_to = $2', [c.org.id, id]);
    if (paid) await c.db.q('update absences set void = true where id = $1', [id]);
    else { await c.db.q('delete from payslip_lines where org_id = $1 and absence_id = $2', [c.org.id, id]); await c.db.q('delete from absences where id = $1', [id]); }
    await decideAll(c, a.employee_id);
    await audit(c, 'employee', a.employee_id, 'updated', `${fullName(p)}: time away from ${showDate(a.starts_on)} taken out`);
    await redraft(c);
    await paperwork(c);
  });
}

// Pensions ----------------------------------------------------------------------------------------

/** Somebody's own choice about the pension, or the employer's reason for leaving them out of it. */
export async function choosePension(ctx: Ctx, id: string, o: { choice: 'join' | 'leave' | 'assess' | 'none'; on: Day; why?: string | null }): Promise<string> {
  need(ctx, 'payroll.run');
  day(o.on, 'The day you were told');
  return inTx(ctx, async (c) => {
    const p = await getPerson(c, id), e = await employer(c), name = fullName(p);
    if (o.choice === 'join') {
      if (!e?.pension_name) throw new UserError('Set up the pension first, under Payroll settings.');
      if (p.pension === 'in') throw new UserError(`${name} is already in the pension.`);
      await change(c, id, { pension: 'in', pension_from: o.on, pension_left: null, pension_refund: false, pension_why: null }, `${name} joined ${e.pension_name} on ${showDate(o.on)}`);
      await paperwork(c);
      return `${name} pays into ${e.pension_name} from ${showDate(o.on)}.`;
    }
    if (o.choice === 'leave') {
      if (p.pension !== 'in') throw new UserError(`${name} isn't in the pension.`);
      // They have a month from joining, or from being told about it if that was later, to have everything back.
      const from = p.pension_told && p.pension_told > p.pension_from! ? p.pension_told : p.pension_from!, refund = o.on <= addMonths(from, 1);
      await change(c, id, { pension: 'out', pension_left: o.on, pension_refund: refund, pension_why: clean(o.why) }, `${name} ${refund ? 'opted out of' : 'left'} the pension on ${showDate(o.on)}`);
      await finishTasks(c, 'pension_duty', id, 'cancelled');
      return refund ? `${name} opted out in time, so their next pay gives back what was taken.` : `${name} has left the pension. What has been paid in stays there.`;
    }
    if (o.choice === 'none' && !clean(o.why)) throw new UserError('Say why they don\'t have to be assessed, such as a director without an employment contract.');
    if (p.pension === 'in') throw new UserError(`${name} is in the pension. Take them out of it first.`);
    await change(c, id, { pension: o.choice, pension_from: null, pension_left: null, pension_refund: false, pension_why: o.choice === 'none' ? clean(o.why) : null }, `${name}: ${o.choice === 'none' ? `not assessed for the pension. ${clean(o.why)}` : 'assessed for the pension on each pay day'}`);
    return o.choice === 'none' ? `${name} won't be assessed for the pension.` : `${name} is assessed for the pension on each pay day.`;
  });
}
export async function setContribution(ctx: Ctx, id: string, o: { employee: number | null; employer: number | null }): Promise<void> {
  need(ctx, 'payroll.run');
  const bp = (n: number | null) => { if (n !== null && !(n >= 0 && n <= 100)) throw new UserError('Contributions are percentages between 0 and 100.'); return n === null ? null : Math.round(n * 100); };
  await inTx(ctx, async (c) => { const p = await getPerson(c, id); await change(c, id, { pension_employee: bp(o.employee), pension_employer: bp(o.employer) }, `${fullName(p)}: pension contributions changed`); });
}
// Earlier in the year, from another system --------------------------------------------------------

export interface BeforeIn { year: number; taxable: number; tax: number; student: number; postgrad: number; pensionNet: number; pensionOther: number; ni: { letter: Letter; earned: number; atLel: number; toPt: number; toUel: number; employee: number; employer: number }[]; statutory?: Partial<Record<'smp' | 'sap' | 'spp' | 'shpp' | 'spbp' | 'sncp', number>> }
export async function saveBefore(ctx: Ctx, id: string, b: BeforeIn, quiet = false): Promise<void> {
  need(ctx, 'payroll.run');
  await inTx(ctx, async (c) => {
    const p = await getPerson(c, id), e = await employer(c);
    if (!e || taxYear(e.starts_on) !== b.year) throw new UserError(`Figures from before are only needed for ${e ? taxYearName(taxYear(e.starts_on)) : 'the tax year payroll moved here'}.`);
    if (p.paid_from <= taxYearStart(b.year)) throw new UserError(`${fullName(p)} has been paid here since the tax year began, so there is nothing earlier to add.`);
    const used = await maybe<{ number: string }>(c, "select r.number from payslips s join pay_runs r on r.id = s.run_id where s.org_id = $1 and s.employee_id = $2 and r.tax_year = $3 and r.status in ('approved','paid') order by r.pay_day limit 1", [c.org.id, id, b.year]);
    if (used) throw new UserError(`${used.number} was worked out from these figures. Cancel it first if they are wrong.`);
    if (b.ni.some((n) => !(n.letter in LETTERS)) || new Set(b.ni.map((n) => n.letter)).size !== b.ni.length) throw new UserError('Give each National Insurance letter once.');
    if ([b.taxable, b.student, b.postgrad, ...b.ni.flatMap((n) => [n.earned, n.atLel, n.toPt, n.toUel])].some((n) => n < 0)) throw new UserError('Figures to date can\'t be below zero.');
    const ni = b.ni.map((n) => ({ letter: n.letter, earned: n.earned, atLel: n.atLel, toPt: n.toPt, toUel: n.toUel, employee: n.employee, employer: n.employer }));
    await c.db.q('insert into employee_before (org_id, employee_id, year, taxable, tax, student, postgrad, pension_net, pension_other, ni, statutory) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) on conflict (employee_id, year) do update set taxable = $4, tax = $5, student = $6, postgrad = $7, pension_net = $8, pension_other = $9, ni = $10, statutory = $11', [c.org.id, id, b.year, b.taxable, b.tax, b.student, b.postgrad, b.pensionNet, b.pensionOther, JSON.stringify(ni), JSON.stringify(b.statutory ?? {})]);
    await audit(c, 'employee', id, 'updated', `${fullName(p)}: figures from earlier in ${taxYearName(b.year)} entered`);
    if (!quiet) await redraft(c);
  });
}

// Lists -------------------------------------------------------------------------------------------

export interface PersonLine { id: string; number: string; name: string; job: string | null; department: string | null; schedule: string; started_on: Day; left_on: Day | null; tax_code: string; letter: Letter; pension: Person['pension']; basis: 'salary' | 'hourly' | null; amount: number | null; hours: number | null; /** Taken on for one payment. */ once: boolean; missing: string[] }
export async function people(ctx: Ctx, gone = false): Promise<PersonLine[]> {
  need(ctx, 'payroll.view');
  const us = await employer(ctx), rows = await ctx.db.q<any>(`select e.*, s.name as schedule, p.basis, p.amount, p.hours, d.name as department, exists (select 1 from employee_before b where b.employee_id = e.id) or exists (select 1 from payslips x join pay_runs r on r.id = x.run_id where x.employee_id = e.id and r.status in ${STANDS}) as begun from employees e join pay_schedules s on s.id = e.schedule_id
    left join lateral (select * from employee_pay x where x.employee_id = e.id order by x.from_date <= $2 desc, case when x.from_date <= $2 then x.from_date end desc nulls last, x.from_date limit 1) p on true left join departments d on d.id = p.department_id
    where e.org_id = $1 and ((e.left_on is not null and e.left_on < $2 and not (e.once and not exists (select 1 from payslips x join pay_runs r on r.id = x.run_id where x.employee_id = e.id and r.status in ${STANDS}))) = $3) order by lower(e.last_name), lower(e.first_names), e.number`, [ctx.org.id, ctx.today, gone]);
  return rows.map((r) => ({
    id: r.id, number: r.number, name: fullName(r), job: r.job, department: r.department, schedule: r.schedule, started_on: r.started_on, left_on: r.left_on, tax_code: `${r.tax_code}${r.tax_week1 ? ' (week 1 or month 1)' : ''}`, letter: letterFor(r.born, r.ni_basis, r.ni_until, ctx.today), pension: r.pension, basis: r.basis, amount: r.amount, hours: r.hours, once: r.once,
    missing: [!r.account_number && 'bank details', !r.nino && 'National Insurance number', !r.user_id && !r.email && 'email address', r.amount === null && 'pay', us && !r.begun && cameWithPay(us, r) && 'pay so far this year'].filter((x): x is string => !!x),
  }));
}
export type Whole = Person & { row: EmployeeRow; absenceRows: AbsenceRow[] };
export async function person(ctx: Ctx, id: string): Promise<Whole> {
  need(ctx, 'payroll.view');
  const [p] = await load(ctx, [id]);
  if (!p) throw new UserError('That person was not found.');
  return { ...p, absenceRows: await absencesOf(ctx, id) };
}
