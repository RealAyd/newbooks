import { type Kid, type Marked, el, marked, opt } from '../connect/xml';
import { FREQUENCIES, Frequency, taxYearEnd, taxYearStart } from './calendar';
import type { STATUTORY } from './slip';
import type { Letter } from './ni';
import type { Plan } from './years';
import { Day, addDays, showDate } from '@/lib/dates';
import { listed, plain } from '@/lib/words';

/**
 * The two reports an employer makes to HMRC: a Full Payment Submission for each pay day, and an Employer Payment Summary for a tax month
 * that has something else to say. This turns figures into HMRC's messages and says what is missing. There is no database here.
 * From HMRC's schemas for 2026 to 2027 and "Guidance on RTI Data Items from April 2026", read on 25 December 2026.
 */
export const REPORT_YEARS: Record<number, { fps: string; eps: string; version: string }> = {
  2027: { fps: 'http://www.govtalk.gov.uk/taxation/PAYE/RTI/FullPaymentSubmission/26-27/1', eps: 'http://www.govtalk.gov.uk/taxation/PAYE/RTI/EmployerPaymentSummary/26-27/1', version: '2027-v1.0' },
};
export const FPS = 'HMRC-PAYE-RTI-FPS', EPS = 'HMRC-PAYE-RTI-EPS';

export type Stat = (typeof STATUTORY)[number];
export interface Amounts { taxable: number; tax: number; student: number; postgrad: number; benefits: number; /** What they paid into a pension, before and after tax. */ pensionNet: number; pensionOther: number }
/** One payment. `nonTax` is money that is neither taxed nor counted for National Insurance, and `fromNet` is what came off after them. */
export interface Paid extends Amounts { nonTax: number; fromNet: number }
export interface NiPaid { earned: number; employee: number; employer: number }
export interface NiSoFar extends NiPaid { atLel: number; toPt: number; toUel: number }
export interface NiTold { letter: Letter; now: NiPaid; year: NiSoFar; /** They earned enough in some week or month for HMRC to want this. */ counts: boolean }
export const LATE = {
  G: 'There was a good reason, such as a fault, illness or a bank holiday', F: 'It was for work done that day, or for somebody paid under £96 a week who worked less than a week', D: 'It was an expense or benefit that only National Insurance is due on',
  A: 'It was a notional payment from an employer abroad', B: 'It was a notional payment in shares or other securities', C: 'It was some other notional payment', H: 'It corrects an earlier report',
} as const;
export type Late = keyof typeof LATE;

export interface Reported {
  id: string; number: string; title: string | null; firstNames: string; lastName: string; nino: string | null; born: Day; gender: 'F' | 'M' | null; address: string[]; postcode: string | null; country: string | null;
  /** The other parent, told once when somebody has shared parental pay. */ partner: { firstNames: string; lastName: string; nino: string | null } | null;
  /** AN works a director's National Insurance out over the year, and AL each time they are paid. The week is when they were appointed. */ director: { way: 'AN' | 'AL'; week: number | null } | null;
  /** Told once, when they are first paid. */ starter: { on: Day; statement: 'A' | 'B' | 'C' | null; student: boolean; postgrad: boolean } | null;
  workplace: string | null; /** What an earlier system called them, told once. */ oldNumber: string | null; /** No regular work, or away for three months or more. */ irregular: boolean; left: Day | null; /** Taken on for one payment, which has no first or last day. */ once: boolean;
  frequency: Frequency; pays: Day; /** The tax week or month. */ period: number; hours: number | null; /** They are paid by the hour, so there may be no usual hours. */ varies: boolean; code: string; week1: boolean; after: boolean; strike: boolean; plan: Plan | null; late: Late | null;
  now: Paid; /** The totals HMRC has been told this tax year. They are given from then on, even when they are back to nothing. */ known: string[]; year: Amounts & { class1a: number; statutory: Partial<Record<Stat, number>>; /** Bereavement pay under Northern Ireland's rules. */ ni: { amount: number; postcode: string | null; miscarriage: boolean } | null };
  insurance: NiTold[];
}
export type Final = { year: true } | { ceased: Day };
export interface Refs { office: string | null; reference: string | null; accounts: string | null; /** It goes from an accountant who acts for the employer. */ agent?: boolean }
export interface FpsIn extends Refs { year: number; people: Reported[]; final: Final | null }

// How things are written ---------------------------------------------------------------------------

/** 1234 pence as 12.34. */
export const amount = (p: number): string => (p === 0 ? '0.00' : `${p < 0 ? '-' : ''}${Math.floor(Math.abs(p) / 100)}.${String(Math.abs(p) % 100).padStart(2, '0')}`);
const some = (name: string, p: number, attrs?: Record<string, string>) => (p ? el(name, attrs ?? {}, amount(p)) : null);
const kept = (s: string | null | undefined, allowed: RegExp, first: RegExp, most: number): string => { let out = [...plain(s ?? '')].map((c) => (allowed.test(c) ? c : ' ')).join('').replace(/ +/g, ' ').trim(); while (out && !first.test(out[0])) out = out.slice(1).trim(); return out.slice(0, most).trim(); };
/** HMRC takes names in A to Z with spaces, hyphens and apostrophes, and nothing else. */
export const hmrcName = (s: string | null | undefined): string => kept(s, /[A-Za-z \-']/, /[A-Za-z]/, 35);
const line = (s: string | null | undefined, first = /[A-Za-z0-9]/): string => kept(s, /[A-Za-z0-9 .,\-()/=!"%&*;<>'+:?]/, first, 35);
/** Up to two forenames in full, or the initials when that is all there is. */
function forenames(s: string): Kid {
  const all = plain(s).split(/\s+/).map(hmrcName).filter(Boolean), whole = all.filter((x) => x.length > 1).slice(0, 2);
  return whole.length ? whole.map((x) => el('Fore', x)) : opt('Initials', all.map((x) => x[0]).join('').slice(0, 5));
}
/** HMRC's bands for the hours somebody normally works in a week. E is only for people with no regular pattern. */
export const hoursBand = (h: number | null): 'A' | 'B' | 'C' | 'D' | 'E' => (h === null ? 'E' : h < 16 ? 'A' : h < 24 ? 'B' : h < 30 ? 'C' : 'D');
const NEEDS_WORKPLACE: readonly string[] = ['F', 'I', 'L', 'S', 'N', 'E', 'D', 'K'], NO_EMPLOYEE: readonly string[] = ['X', 'C', 'K', 'S'], REDUCED: readonly string[] = ['B', 'E', 'I'];
const WORKPLACE = /^[A-Z]([0-9]|[0-9]{2}|([A-HJ-Y][0-9]{1,2})|([0-9][A-Z])|([A-HJ-Y][0-9]?[A-Z])) [0-9][ABD-HJLNP-UW-Z]{2}$/;
export const NI_POSTCODE = /^BT[0-9]{1,2} [0-9][ABD-HJLNP-UW-Z]{2}$/;
/**
 * The statement about their other work that goes with a new person's first report. HMRC's own tool for employers settles it from the code
 * on a P45, and says C for anybody who made no statement and so is on 0T. Empty when a code came straight from HMRC and nobody has said.
 */
export function statementFor(p: { statement: 'A' | 'B' | 'C' | null; p45: boolean; tax_code: string }): 'A' | 'B' | 'C' | null {
  const second = /^(BR|0T|D[0-8])$/.test(codeFor(p.tax_code).text);
  return p.p45 ? (second ? 'C' : 'B') : p.statement ?? (second ? 'C' : null);
}
/** "SK100" is told as K100 with the regime S beside it. */
export function codeFor(code: string): { text: string; regime: 'S' | 'C' | null } { const c = code.replace(/\s/g, '').toUpperCase(), m = /^([SC])(?=[0-9KBD])(.+)$/.exec(c); return m ? { text: m[2], regime: m[1] as 'S' | 'C' } : { text: c, regime: null }; }
const yearText = (y: number): string => `${String(y - 1).slice(2)}-${String(y).slice(2)}`;

const refs = (x: Refs): [string, string][] => [['TaxOfficeNumber', x.office ?? ''], ['TaxOfficeReference', (x.reference ?? '').toUpperCase()]];
export const keysOf = refs;
function envelope(x: Refs & { year: number }, space: string, top: string, contents: Kid[]): Marked {
  const s = REPORT_YEARS[x.year];
  return marked((mark) => el('IRenvelope', { xmlns: space },
    el('IRheader', el('Keys', refs(x).map(([type, v]) => el('Key', { Type: type }, v))), el('PeriodEnd', taxYearEnd(x.year)), el('DefaultCurrency', 'GBP'), el('Manifest', el('Contains', el('Reference', el('Namespace', space), el('SchemaVersion', s.version), el('TopElementName', top)))), mark, el('Sender', x.agent ? 'Agent' : 'Employer')),
    el(top, ...contents)));
}
const finalOf = (f: Final | null): Kid => f && el('FinalSubmission', 'year' in f ? el('ForYear', 'yes') : [el('BecauseSchemeCeased', 'yes'), el('DateSchemeCeased', f.ceased)]);
const yes = (name: string, is: boolean): Kid => is && el(name, 'yes');

const TOTALS = (y: Reported['year']): [name: string, p: number][] => [
  ['StudentLoansTD', y.student], ['PostgradLoansTD', y.postgrad], ['BenefitsTaxedViaPayrollYTD', y.benefits], ['EmpeePenContribnsPaidYTD', y.pensionNet], ['EmpeePenContribnsNotPaidYTD', y.pensionOther], ['Class1ANICsYTD', y.class1a],
  ['SMPYTD', y.statutory.smp ?? 0], ['SPPYTD', y.statutory.spp ?? 0], ['SAPYTD', y.statutory.sap ?? 0], ['ShPPYTD', y.statutory.shpp ?? 0], ['SPBPYTD', y.statutory.spbp ?? 0], ['SNCPYTD', y.statutory.sncp ?? 0],
];
/** Which of the totals for the year a report gives. The rest have been nothing all year. */
export const totalsTold = (p: Pick<Reported, 'year' | 'known'>): string[] => TOTALS(p.year).filter(([k, n]) => n || p.known.includes(k)).map(([k]) => k);

/** The report for one pay day. The person at place n in the list is Employee[n] in anything HMRC says about it. */
export function fps(x: FpsIn): Marked {
  return envelope(x, REPORT_YEARS[x.year].fps, 'FullPaymentSubmission', [
    el('EmpRefs', el('OfficeNo', x.office), el('PayeRef', (x.reference ?? '').toUpperCase()), el('AORef', x.accounts)), el('RelatedTaxYear', yearText(x.year)),
    x.people.map((p) => {
      const lines = p.address.map((l) => line(l)).filter(Boolean).slice(0, 4), code = codeFor(p.code), y = p.year, n = p.now, plan = p.plan && `0${p.plan}`, place = p.workplace && p.insurance.some((i) => i.counts && NEEDS_WORKPLACE.includes(i.letter)) ? p.workplace : null, country = line(p.country, /[A-Za-z]/);
      const totals = new Map(TOTALS(y)), given = totalsTold(p), td = (...names: string[]): Kid => names.filter((k) => given.includes(k)).map((k) => el(k, amount(totals.get(k)!)));
      return el('Employee',
        el('EmployeeDetails',
          opt('NINO', p.nino), el('Name', opt('Ttl', kept(p.title, /[A-Za-z\- .']/, /[A-Za-z]/, 35)), forenames(p.firstNames), el('Sur', hmrcName(p.lastName))),
          (lines.length > 0 || p.postcode || country) && el('Address', lines.map((l) => el('Line', l)), country ? el('ForeignCountry', country) : opt('UKPostcode', kept(p.postcode, /[A-Za-z0-9 ]/, /[A-Za-z0-9]/, 10))),
          el('BirthDate', p.born), el('Gender', p.gender), p.partner && (y.statutory.shpp ?? 0) > 0 && el('PartnerDetails', opt('NINO', p.partner.nino), el('Name', forenames(p.partner.firstNames), el('Sur', hmrcName(p.partner.lastName))))),
        el('Employment',
          p.director && [el('DirectorsNIC', p.director.way), opt('TaxWkOfApptOfDirector', p.director.week)],
          p.starter && !p.once && el('Starter', el('StartDate', p.starter.on), opt('StartDec', p.starter.statement), yes('StudentLoan', p.starter.student), yes('PostgradLoan', p.starter.postgrad)),
          opt('EmployeeWorkplacePostcode', place), el('PayId', line(p.number)), p.oldNumber && el('PayIdChgd', el('PayrollIdChangedIndicator', 'yes'), el('OldPayrollId', line(p.oldNumber))),
          yes('IrrEmp', p.irregular && !p.once), opt('LeavingDate', !p.once && p.left),
          el('FiguresToDate', el('TaxablePay', amount(y.taxable)), el('TotalTax', amount(y.tax)), td('StudentLoansTD', 'PostgradLoansTD', 'BenefitsTaxedViaPayrollYTD', 'EmpeePenContribnsPaidYTD', 'EmpeePenContribnsNotPaidYTD')),
          el('Payment',
            el('PayFreq', p.once ? 'IO' : FREQUENCIES[p.frequency].code), el('PmtDate', p.pays), opt('LateReason', p.late), el(p.frequency === 'month' ? 'MonthNo' : 'WeekNo', p.period), el('PeriodsCovered', '1'), yes('PmtAfterLeaving', p.after), el('HoursWorked', hoursBand(p.hours)),
            el('TaxCode', { BasisNonCumulative: p.week1 ? 'yes' : null, TaxRegime: code.regime }, code.text), el('TaxablePay', amount(n.taxable)), some('NonTaxOrNICPmt', n.nonTax), some('DednsFromNetPay', n.fromNet), el('PayAfterStatDedns', amount(afterTax(p))),
            some('BenefitsTaxedViaPayroll', n.benefits), td('Class1ANICsYTD'), some('EmpeePenContribnsPaid', n.pensionNet), some('EmpeePenContribnsNotPaid', n.pensionOther),
            n.student ? el('StudentLoanRecovered', { PlanType: plan ?? '01' }, amount(n.student)) : null, some('PostgradLoanRecovered', n.postgrad), el('TaxDeductedOrRefunded', amount(n.tax)), yes('OnStrike', p.strike),
            td('SMPYTD', 'SPPYTD', 'SAPYTD', 'ShPPYTD', 'SPBPYTD'),
            y.ni && [el('SPBPNIREYTD', amount(y.ni.amount)), el('MiscarriageNIRE', y.ni.miscarriage ? 'yes' : 'no'), el('EmployeeWorkplacePostcodeNIRE', y.ni.postcode)], td('SNCPYTD')),
          p.insurance.filter((i) => i.counts && i.letter !== 'X').map((i) => el('NIlettersAndValues', el('NIletter', i.letter), el('GrossEarningsForNICsInPd', amount(i.now.earned)), el('GrossEarningsForNICsYTD', amount(i.year.earned)), el('AtLELYTD', amount(i.year.atLel)), el('LELtoPTYTD', amount(i.year.toPt)), el('PTtoUELYTD', amount(i.year.toUel)),
            el('TotalEmpNICInPd', amount(i.now.employer)), el('TotalEmpNICYTD', amount(i.year.employer)), el('EmpeeContribnsInPd', amount(i.now.employee)), el('EmpeeContribnsYTD', amount(i.year.employee))))));
    }),
    finalOf(x.final),
  ]);
}
/** Pay left after tax, National Insurance and student loans, with taxed benefits still in it. */
export const afterTax = (p: Pick<Reported, 'now' | 'insurance'>): number => p.now.taxable - p.now.tax - p.now.student - p.now.postgrad - p.insurance.reduce((n, i) => n + i.now.employee, 0);

export interface Inactive { from: Day; to: Day }
export interface EpsIn extends Refs {
  year: number; /** Nobody was paid in these dates, which are whole tax months. */ nobody: Inactive | null; /** Nobody will be paid for a while. */ inactive: Inactive | null; /** Whether Employment Allowance is claimed, told once each year. */ allowance: boolean | null;
  /** What has been reclaimed so far this tax year. A kind that is back to nothing is given as nothing, and one that was never reclaimed is left out. */ recovered: { month: number | null; pay: Partial<Record<Stat, number>>; extra: Partial<Record<Stat, number>>; /** The part under Northern Ireland's rules. */ ni?: { pay: number; extra: number } } | null;
  levy: { due: number; month: number; allowance: number } | null; final: Final | null;
}
/** The report for a tax month, with whatever a pay day's report can't say. */
export function eps(x: EpsIn): Marked {
  const r = x.recovered, NAME: [Stat, string][] = [['smp', 'SMP'], ['spp', 'SPP'], ['sap', 'SAP'], ['shpp', 'ShPP'], ['spbp', 'SPBP']], given = (name: string, p: number | undefined): Kid => p !== undefined && el(name, amount(p)), back = (pre: string, post: string, of: Partial<Record<Stat, number>>, ni: number | undefined, there: string): Kid => [NAME.map(([k, n]) => given(`${pre}${n}${post}`, of[k])), given(there, ni), given(`${pre}SNCP${post}`, of.sncp)];
  return envelope(x, REPORT_YEARS[x.year].eps, 'EmployerPaymentSummary', [
    el('EmpRefs', el('OfficeNo', x.office), el('PayeRef', (x.reference ?? '').toUpperCase()), el('AORef', x.accounts)),
    x.nobody && [el('NoPaymentForPeriod', 'yes'), el('NoPaymentDates', el('From', x.nobody.from), el('To', x.nobody.to))], x.inactive && el('PeriodOfInactivity', el('From', x.inactive.from), el('To', x.inactive.to)),
    x.allowance !== null && el('EmpAllceInd', x.allowance ? 'yes' : 'no'),
    r && el('RecoverableAmountsYTD', opt('TaxMonth', r.month), back('', 'Recovered', r.pay, r.ni?.pay, 'SPBPRecoveredInNorthernIreland'), back('NICCompensationOn', '', r.extra, r.ni?.extra || undefined, 'NICCompensationOnSPBPinNorthernIreland')),
    x.levy && el('ApprenticeshipLevy', el('LevyDueYTD', amount(x.levy.due)), el('TaxMonth', x.levy.month), el('AnnualAllce', amount(x.levy.allowance))),
    el('RelatedTaxYear', yearText(x.year)), finalOf(x.final),
  ]);
}

// What is missing ----------------------------------------------------------------------------------

/** Something HMRC would refuse the whole report for, and which page puts it right. */
export interface Lack { who: string | null; text: string; where: 'settings' | 'details' | 'pay' | 'away' }
export const lacksRefs = (x: Refs): Lack[] => {
  const none = [!x.office || !x.reference ? 'PAYE reference' : '', !x.accounts ? 'Accounts Office reference' : ''].filter(Boolean);
  return none.length ? [{ who: null, text: `Enter your ${listed(none)}. HMRC's letter that set you up as an employer has ${none.length > 1 ? 'both' : 'it'}.`, where: 'settings' }] : [];
};
/** The rules HMRC checks that depend on what somebody has entered. Everything else follows from how the report is made. */
export function lacks(x: Pick<FpsIn, 'people'> & Refs, today: Day): Lack[] {
  const out = lacksRefs(x);
  for (const p of x.people) {
    const who = `${p.firstNames} ${p.lastName}`, no = (where: Lack['where'], text: string) => out.push({ who: p.id, text, where }), lines = p.address.map((l) => line(l)).filter(Boolean).length, letters = p.insurance.filter((i) => i.counts).map((i) => i.letter as string);
    if (!hmrcName(p.lastName) || !hmrcName(p.firstNames)) no('details', `Enter ${who}'s name in the letters A to Z. HMRC takes no others.`);
    if (!p.gender) no('details', `Enter ${who}'s sex as HMRC has it.`);
    if (p.born > today || p.born <= `${+today.slice(0, 4) - 130}${today.slice(4)}`) no('details', `Check ${who}'s date of birth, ${showDate(p.born)}.`);
    if (lines < 2 && (!p.nino || p.starter || p.once || p.country)) no('details', `Enter two lines of ${who}'s address. HMRC needs it for ${!p.nino ? 'anybody without a National Insurance number' : p.starter || p.once ? 'somebody new' : 'an address abroad'}.`);
    if (p.starter && !p.once && !p.starter.statement) no('details', `Enter which statement ${who} chose when they started: A, B or C.`);
    if (p.starter && p.starter.on > addDays(today, 30)) no('details', `${who} starts on ${showDate(p.starter.on)}. HMRC takes this up to 30 days before.`);
    if (p.left && p.left > addDays(today, 30)) no('details', `${who} leaves on ${showDate(p.left)}. HMRC takes this up to 30 days before.`);
    if (p.hours === null && !p.varies) no('pay', `Enter the hours ${who} works in a week. HMRC asks for them.`);
    if (letters.some((l) => NEEDS_WORKPLACE.includes(l)) && !WORKPLACE.test(p.workplace ?? '')) no('details', `Enter the postcode where ${who} works. HMRC needs it for a freeport or investment zone.`);
    if (letters.some((l) => REDUCED.includes(l)) && (p.gender === 'M' || p.born > '1961-04-05')) no('details', `Check ${who}'s National Insurance. The reduced rate is only for women born before 6 April 1961.`);
    if (p.insurance.some((i) => NO_EMPLOYEE.includes(i.letter) && (i.now.employee || i.year.employee))) no('details', `Check ${who}'s National Insurance. Somebody on that letter pays none.`);
    if (p.insurance.filter((i) => i.counts).length > 4) no('details', `${who} has had more than four National Insurance letters this tax year, and HMRC takes four.`);
    if (p.partner && (!hmrcName(p.partner.firstNames) || !hmrcName(p.partner.lastName))) no('away', `Enter the name of the parent ${who} shares leave with. HMRC asks for it once.`);
    if (p.year.ni && !NI_POSTCODE.test(p.year.ni.postcode ?? '')) no('away', `Enter the Northern Ireland postcode where ${who} works, for their bereavement pay.`);
  }
  return out;
}

/** Levy due so far this tax year. HMRC rounds the levy, a month's share of the allowance and what is left all down: to a pound, a penny and a pound. */
export function levyDue(paybill: number, rate: number, allowance: number, month: number): number {
  const pounds = (p: number) => Math.floor(p / 100) * 100;
  return Math.max(0, pounds(pounds(Math.floor((paybill * rate) / 10_000)) - Math.floor(allowance / 12) * month));
}
/** Whether a day is inside the tax year a report is for. */
export const inYear = (d: Day, year: number): boolean => d >= taxYearStart(year) && d <= taxYearEnd(year);
