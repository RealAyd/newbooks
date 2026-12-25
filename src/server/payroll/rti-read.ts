import { type Node, at, inner, readXml, words, wordsAt } from '../connect/xml';
import { LATE } from './rti';
import { type Day, showDate } from '@/lib/dates';
import { money } from '@/lib/money';
import { toCsv } from '@/lib/csv';

/**
 * Turns a payroll report back into words. Pages and downloads are made from the message itself, so what people check is what HMRC gets.
 */
export interface Fact { label: string; text: string; /** In pence, when it is money. */ amount?: number }
export interface Group { title: string; facts: Fact[] }
export interface PersonTold { /** Their place in the report, from 1. */ place: number; number: string; name: string; notes: string[]; taxable: number; tax: number; employee: number; employer: number; taxableYear: number; taxYear: number; groups: Group[] }
export interface ReportTold { facts: Fact[]; people: PersonTold[] }

const pence = (v: string | null): number => Math.round(Number(v ?? 0) * 100);
/** How the contents of an element are said. A number is money. */
type Say = (v: string, x: Node) => string | number;
type Field = [path: string, label: string, say: Say];
const as: Say = (v) => v, sum: Say = (v) => pence(v), day: Say = (v) => showDate(v as Day), yes: Say = () => 'Yes', from = (o: Record<string, string>): Say => (v) => o[v] ?? v;
const nameOf = (x: Node | null): string => inner(x, '*').map((k) => words(k)).join(' ');
const NINO: Say = (v) => v.replace(/^(..)(..)(..)(..)(.?)$/, '$1 $2 $3 $4 $5').trim();
const APRIL = 'since 6 April', KINDS: [string, string][] = [['SMP', 'Maternity pay'], ['SPP', 'Paternity pay'], ['SAP', 'Adoption pay'], ['ShPP', 'Shared parental pay'], ['SPBP', 'Bereavement pay'], ['SNCP', 'Neonatal care pay']];

const PERSON: [title: string, fields: Field[]][] = [
  ['About them', [['EmployeeDetails/Name', 'Name', (_, x) => nameOf(x)], ['EmployeeDetails/NINO', 'National Insurance number', NINO], ['EmployeeDetails/Address', 'Address', (_, x) => inner(x, '*').map((k) => words(k)).join(', ')], ['EmployeeDetails/BirthDate', 'Date of birth', day], ['EmployeeDetails/Gender', 'Sex', from({ F: 'Female', M: 'Male' })],
    ['EmployeeDetails/PartnerDetails/Name', 'Parent they share leave with', (_, x) => nameOf(x)], ['EmployeeDetails/PartnerDetails/NINO', 'That parent\'s National Insurance number', NINO]]],
  ['Their job', [['Employment/PayId', 'Payroll number', as], ['Employment/PayIdChgd/OldPayrollId', 'Payroll number before', as], ['Employment/Starter/StartDate', 'Started on', day], ['Employment/Starter/StartDec', 'Statement when they started', as], ['Employment/Starter/StudentLoan', 'Started with a student loan', yes], ['Employment/Starter/PostgradLoan', 'Started with a postgraduate loan', yes], ['Employment/LeavingDate', 'Last day', day],
    ['Employment/IrrEmp', 'Not paid every time', yes], ['Employment/DirectorsNIC', 'Director', from({ AN: 'National Insurance worked out over the year', AL: 'National Insurance worked out each time they are paid' })], ['Employment/TaxWkOfApptOfDirector', 'Became a director in tax week', as], ['Employment/EmployeeWorkplacePostcode', 'Works at', as],
    ['Employment/Payment/HoursWorked', 'Hours in a usual week', from({ A: 'Under 16', B: '16 to 23.99', C: '24 to 29.99', D: '30 or more', E: 'No usual hours' })]]],
  ['This payment', [['Employment/Payment/PmtDate', 'Pay day', day], ['Employment/Payment/PayFreq', 'Paid', from({ W1: 'Every week', W2: 'Every two weeks', W4: 'Every four weeks', M1: 'Every month', IO: 'Only once' })], ['Employment/Payment/MonthNo', 'Tax month', as], ['Employment/Payment/WeekNo', 'Tax week', as], ['Employment/Payment/PeriodsCovered', 'Pay periods it covers', as], ['Employment/Payment/LateReason', 'Why it comes after pay day', from(LATE)], ['Employment/Payment/PmtAfterLeaving', 'Paid after leaving', yes], ['Employment/Payment/OnStrike', 'Was on strike', yes],
    ['Employment/Payment/TaxCode', 'Tax code', (v, x) => `${x.attrs.TaxRegime ?? ''}${v}${x.attrs.BasisNonCumulative ? ', worked out on this pay alone' : ''}`], ['Employment/Payment/TaxablePay', 'Taxable pay', sum], ['Employment/Payment/TaxDeductedOrRefunded', 'Tax', sum], ['Employment/Payment/StudentLoanRecovered', 'Student loan', sum], ['Employment/Payment/StudentLoanRecovered', 'Student loan plan', (_, x) => (x.attrs.PlanType ?? '').replace(/^0/, '')], ['Employment/Payment/PostgradLoanRecovered', 'Postgraduate loan', sum], ['Employment/Payment/BenefitsTaxedViaPayroll', 'Benefits taxed through pay', sum],
    ['Employment/Payment/EmpeePenContribnsPaid', 'Their pension, taken before tax', sum], ['Employment/Payment/EmpeePenContribnsNotPaid', 'Their pension, taken after tax', sum], ['Employment/Payment/NonTaxOrNICPmt', 'Paid without tax or National Insurance', sum], ['Employment/Payment/DednsFromNetPay', 'Taken off after tax and National Insurance', sum], ['Employment/Payment/PayAfterStatDedns', 'Left after tax, National Insurance and loans', sum]]],
  ['In all since 6 April', [['Employment/FiguresToDate/TaxablePay', `Taxable pay ${APRIL}`, sum], ['Employment/FiguresToDate/TotalTax', `Tax ${APRIL}`, sum], ['Employment/FiguresToDate/StudentLoansTD', `Student loan ${APRIL}`, sum], ['Employment/FiguresToDate/PostgradLoansTD', `Postgraduate loan ${APRIL}`, sum], ['Employment/FiguresToDate/BenefitsTaxedViaPayrollYTD', `Benefits taxed through pay ${APRIL}`, sum], ['Employment/FiguresToDate/EmpeePenContribnsPaidYTD', `Their pension, taken before tax, ${APRIL}`, sum], ['Employment/FiguresToDate/EmpeePenContribnsNotPaidYTD', `Their pension, taken after tax, ${APRIL}`, sum],
    ['Employment/Payment/Class1ANICsYTD', `Your National Insurance on money for losing their job ${APRIL}`, sum], ...KINDS.map(([k, what]): Field => [`Employment/Payment/${k}YTD`, `${what} ${APRIL}`, sum]), ['Employment/Payment/SPBPNIREYTD', `Bereavement pay under Northern Ireland's rules ${APRIL}`, sum], ['Employment/Payment/MiscarriageNIRE', 'For a miscarriage', from({ yes: 'Yes', no: 'No' })], ['Employment/Payment/EmployeeWorkplacePostcodeNIRE', 'Works in Northern Ireland at', as]]],
];
const INSURANCE: Field[] = [['GrossEarningsForNICsInPd', 'Pay it is worked out on', sum], ['EmpeeContribnsInPd', 'From them', sum], ['TotalEmpNICInPd', 'From you', sum], ['GrossEarningsForNICsYTD', `Pay it is worked out on ${APRIL}`, sum], ['AtLELYTD', `Up to the lower earnings limit ${APRIL}`, sum], ['LELtoPTYTD', `From there to the primary threshold ${APRIL}`, sum], ['PTtoUELYTD', `From there to the upper earnings limit ${APRIL}`, sum], ['EmpeeContribnsYTD', `From them ${APRIL}`, sum], ['TotalEmpNICYTD', `From you ${APRIL}`, sum]];
const REPORT: Field[] = [
  ['EmpRefs', 'PAYE reference', (_, x) => `${wordsAt(x, 'OfficeNo') ?? ''}/${wordsAt(x, 'PayeRef') ?? ''}`], ['EmpRefs/AORef', 'Accounts Office reference', as], ['RelatedTaxYear', 'Tax year', (v) => `20${v.slice(0, 2)} to 20${v.slice(3)}`],
  ['NoPaymentDates', 'Nobody was paid', (_, x) => `${showDate(wordsAt(x, 'From') as Day)} to ${showDate(wordsAt(x, 'To') as Day)}`], ['PeriodOfInactivity', 'Nobody will be paid', (_, x) => `${showDate(wordsAt(x, 'From') as Day)} to ${showDate(wordsAt(x, 'To') as Day)}`], ['EmpAllceInd', 'Employment Allowance', from({ yes: 'Claimed for this tax year', no: 'No longer claimed for this tax year' })],
  ['RecoverableAmountsYTD/TaxMonth', 'Tax month the money reclaimed is for', as], ...KINDS.map(([k, what]): Field => [`RecoverableAmountsYTD/${k}Recovered`, `${what} reclaimed ${APRIL}`, sum]), ['RecoverableAmountsYTD/SPBPRecoveredInNorthernIreland', `Bereavement pay reclaimed under Northern Ireland's rules ${APRIL}`, sum],
  ...KINDS.map(([k, what]): Field => [`RecoverableAmountsYTD/NICCompensationOn${k}`, `Extra for National Insurance on ${what.toLowerCase()} ${APRIL}`, sum]), ['RecoverableAmountsYTD/NICCompensationOnSPBPinNorthernIreland', `Extra for National Insurance on bereavement pay under Northern Ireland's rules ${APRIL}`, sum],
  ['ApprenticeshipLevy/LevyDueYTD', `Apprenticeship Levy ${APRIL}`, sum], ['ApprenticeshipLevy/TaxMonth', 'Tax month the levy is worked out to', as], ['ApprenticeshipLevy/AnnualAllce', 'Levy allowance for the year', sum], ['FinalSubmission/ForYear', 'Last report for the tax year', yes], ['FinalSubmission/DateSchemeCeased', 'Stopped employing people on', day],
];
const read = (n: Node, fields: Field[]): Fact[] => fields.flatMap(([path, label, say]) => { const x = at(n, path); if (!x) return []; const v = say(words(x).trim(), x); return [typeof v === 'number' ? { label, text: money(v), amount: v } : { label, text: v }]; });

export function readReport(body: string): ReportTold {
  const root = readXml(body), top = at(root, 'FullPaymentSubmission') ?? at(root, 'EmployerPaymentSummary');
  if (!top) throw new Error('That isn\'t a payroll report.');
  return { facts: read(top, REPORT), people: inner(top, 'Employee').map((p, i): PersonTold => {
    const job = at(p, 'Employment'), pay = at(job, 'Payment'), ni = inner(job, 'NIlettersAndValues'), total = (k: string) => ni.reduce((n, x) => n + pence(wordsAt(x, k)), 0), says = (path: string) => wordsAt(job, path);
    return {
      place: i + 1, number: says('PayId') ?? '', name: nameOf({ name: '', attrs: {}, kids: inner(at(p, 'EmployeeDetails/Name'), '*').filter((k) => k.name !== 'Ttl') }), taxable: pence(wordsAt(pay, 'TaxablePay')), tax: pence(wordsAt(pay, 'TaxDeductedOrRefunded')), employee: total('EmpeeContribnsInPd'), employer: total('TotalEmpNICInPd'), taxableYear: pence(says('FiguresToDate/TaxablePay')), taxYear: pence(says('FiguresToDate/TotalTax')),
      notes: [says('Starter/StartDate') && `Started on ${showDate(says('Starter/StartDate') as Day)}`, says('LeavingDate') && `Last day ${showDate(says('LeavingDate') as Day)}`, says('Payment/PmtAfterLeaving') && 'Paid after leaving', says('Payment/PayFreq') === 'IO' && 'Paid only once', says('PayIdChgd/OldPayrollId') && `Was number ${says('PayIdChgd/OldPayrollId')}`, says('Payment/OnStrike') && 'Was on strike', says('Payment/LateReason') === 'H' && 'Corrects what HMRC has'].filter((x): x is string => !!x),
      groups: [...PERSON.map(([title, fields]): Group => ({ title, facts: read(p, fields) })), ...ni.map((x): Group => ({ title: `National Insurance, letter ${wordsAt(x, 'NIletter')}`, facts: read(x, INSURANCE) }))].filter((g) => g.facts.length),
    };
  }) };
}
/** The same as a spreadsheet: a row for each person and a column for each thing HMRC is told, or one fact on each row when nobody is in it. */
export function reportCsv(r: ReportTold): string {
  if (!r.people.length) return toCsv([['What HMRC is told', ''], ...r.facts.map((f) => [f.label, f.amount === undefined ? f.text : f.amount / 100])]);
  // Letters come last and in order, whoever happens to have them.
  const rows = r.people.map((p) => new Map(p.groups.flatMap((g) => g.facts.map((f): [string, Fact] => [g.title.startsWith('National') ? `${g.title}: ${f.label}` : f.label, f])))), order = [...PERSON.flatMap(([, fields]) => fields.map(([, label]) => label)), ...[...new Set(rows.flatMap((x) => [...x.keys()]))].filter((k) => k.startsWith('National Insurance, letter')).sort((a, b) => a.split(':')[0].localeCompare(b.split(':')[0]))], cols = [...new Set(order)].filter((k) => rows.some((x) => x.has(k)));
  return toCsv([cols, ...rows.map((x) => cols.map((k) => { const f = x.get(k); return f ? f.amount === undefined ? f.text : f.amount / 100 : null; }))]);
}
