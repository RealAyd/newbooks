import { longDate, type Day } from '@/lib/dates';
import { money } from '@/lib/money';
import { plain } from '@/lib/words';
import { el, marked, readXml, words, Xml, type Kid, type Marked, type Node } from '@/server/connect/xml';
import { inTime, type TaxYear, type Worked } from './computation';

/**
 * HMRC's form CT600, the company tax return, written the way HMRC's service reads it (version 3 of the form).
 * Only the parts an ordinary company uses are here: the main form, and the page about loans to people who own part of the company (CT600A).
 * A company that pays its tax in instalments has more to say than this, so the service doesn't make its return.
 * Every figure comes from the worked calculation. Nothing is added up again here that the calculation has already added up.
 */
export const CT_SPACE = 'http://www.govtalk.gov.uk/taxation/CT/5';
/** HMRC's name for this kind of message. */
export const CT_CLASS = 'HMRC-CT-CT600';
/** What HMRC files a return under: the company's ten-digit reference. */
export const ctKeys = (utr: string): [type: string, value: string][] => [['UTR', utr]];
/** The words somebody agrees to when they declare a return, as HMRC gives them. */
export const DECLARATION = 'I declare that the information I have given on this Company Tax Return and any supplementary pages is correct and complete to the best of my knowledge and belief. I understand that giving false information in the return, or concealing any part of the company\'s profits or tax payable, can lead to both the company and me being prosecuted.';

export interface Bank { bank: string; sort: string; account: string; name: string }
export interface FormIn {
  company: { name: string; /** The company's number at Companies House. */ number: string | null; /** HMRC's ten-digit reference for the company. */ utr: string };
  worked: Worked;
  /** Whether the accounts that go with the return cover exactly this period, or a longer one. */
  accounts: 'same' | 'different';
  /** Another return is made at the same time, for the rest of the same accounts. */
  more: boolean;
  /** A loan made in this period was given up or written off before the period ended. */
  released: boolean;
  /** Where HMRC is to pay anything back. HMRC asks for it on every return. */
  bank: Bank | null;
  /** Who declares that the return is right, and what they are in the company. */
  declared: { name: string; as: string };
}

/** HMRC reads plain letters, digits and a few signs. Anything else is written the nearest way it can read. */
export const readable = (s: string, most: number): string => [...plain(s)].map((c) => (/[A-Za-z0-9 ,.()/&'\-"!%*_+:@<>?=;]/.test(c) ? c : ' ')).join('').replace(/ +/g, ' ').trim().slice(0, most).trim();
const MOST = 99_999_999_999;
const pounds = (n: number): string => { if (!Number.isSafeInteger(n) || n < 0 || n > MOST) throw new Error(`The form can't hold ${n} as whole pounds.`); return `${n}.00`; };
const pence = (p: number): string => { if (!Number.isSafeInteger(p) || p < 0 || p > MOST * 100 + 99) throw new Error(`The form can't hold ${p} as pounds and pence.`); return `${Math.trunc(p / 100)}.${String(p % 100).padStart(2, '0')}`; };
const has = (k: Kid): boolean => (Array.isArray(k) ? k.some(has) : k instanceof Xml ? true : k !== null && k !== undefined && k !== false && k !== '');
const yes = (name: string, is: boolean): Kid => is && el(name, 'yes');
/** Whole pounds, or nothing at all when there is nothing. */
const some = (name: string, n: number): Kid => n > 0 && el(name, pounds(n));
const somePence = (name: string, p: number): Kid => p > 0 && el(name, pence(p));
/** A part of the form, left out when nothing is in it. */
const group = (name: string, ...kids: Kid[]): Kid => has(kids) && el(name, ...kids);

interface Back { name: string; on: Day; amount: number; how: 'repaid' | 'released' }
/** What was paid back or given up in time to take the tax away, a line for each time, and never more than the person owed. */
export function paidBack(w: Worked): Back[] {
  const out: Back[] = [];
  for (const p of w.loans.lent) {
    let left = p.owed;
    for (const b of p.back.filter((x) => x.on > w.to && x.on <= inTime(w.to)).sort((a, z) => (a.on < z.on ? -1 : a.on > z.on ? 1 : 0))) { const amount = Math.min(left, b.amount); if (amount > 0) out.push({ name: p.name, on: b.on, amount, how: b.how }); left -= amount; }
  }
  return out;
}

/** What stops the form from being written, in words for whoever is preparing the return. */
export function lacking(x: FormIn, today: Day): string[] {
  const out: string[] = [], w = x.worked, said = (s: string, most: number) => readable(s, most).length >= 2;
  if (!/^\d{10}$/.test(x.company.utr)) out.push('HMRC\'s reference for the company, its UTR, has to be ten digits.');
  if (!said(x.company.name, 56)) out.push('The company\'s name is needed.');
  if (x.company.number && !/^[A-Z0-9]{2,8}$/.test(x.company.number)) out.push('The company\'s number isn\'t one that HMRC can read.');
  if (!said(x.declared.name, 56)) out.push('The name of the person who declares the return is needed.');
  if (!said(x.declared.as, 56)) out.push('What that person is in the company is needed, such as "Director".');
  if (x.bank && !(/^\d{6}$/.test(x.bank.sort) && /^\d{8}$/.test(x.bank.account) && said(x.bank.bank, 56) && said(x.bank.name, 28))) out.push('The bank details for a repayment aren\'t complete. HMRC needs the name of the bank, a sort code of six digits, an account number of eight digits and the name of the account.');
  if (w.to > today) out.push('The period hasn\'t ended yet.');
  if (paidBack(w).some((b) => b.on > today)) out.push('A loan can only be shown as paid back once it has been. One of the dates is still to come.');
  if (w.loans.lent.some((l) => !said(l.name, 56))) out.push('Everybody the company lent money to needs a name.');
  if (w.loans.lent.length > 999) out.push('HMRC\'s form holds 999 loans at most.');
  return [...out, ...w.cant];
}

const details = (y: TaxYear): Xml => el('Details', el('Profit', pounds(y.profit)), el('TaxRate', (y.rate / 100).toFixed(2)), el('Tax', pence(y.tax)));

/** The page about loans to people who own part of the company, which is only there when there were any. */
function loansPage(x: FormIn): Kid {
  const w = x.worked, l = w.loans, back = paidBack(w), of = (how: Back['how']) => back.filter((b) => b.how === how).reduce((n, b) => n + b.amount, 0);
  return l.total > 0 && el('LoansByCloseCompanies', el('BeforeEndPeriod', x.released ? 'yes' : 'no'),
    el('LoansInformation', l.lent.map((p) => el('Loan', el('Name', readable(p.name, 56)), el('AmountOfLoan', pounds(p.owed)))), el('TotalLoans', pounds(l.total)), el('TaxChargeable', pence(l.tax))),
    back.length > 0 && el('ReliefEarlierThan', back.map((b) => el('Loan', el('Name', readable(b.name, 56)), el(b.how === 'repaid' ? 'AmountRepaid' : 'AmountReleasedOrWrittenOff', pounds(b.amount)), el('Date', b.on))),
      some('TotalAmountRepaid', of('repaid')), some('TotalAmountReleasedOrWritten', of('released')), el('TotalLoans', pounds(l.back)), el('ReliefDue', pence(l.relief))),
    some('TotalLoansOutstanding', l.owing), el('TaxPayable', pence(l.due)));
}

/**
 * Everything on the form apart from the files that go with it, as it is kept once somebody has declared it.
 * Boxes with nothing in them are left out, which is how HMRC wants them, apart from the few it always asks for.
 */
export function formOf(x: FormIn): string {
  const w = x.worked, p = w.plant, l = w.loans, page = l.total > 0, [one, two] = w.years, taxed = w.profit > 0, any = w.income > 0 || w.trading > 0 || w.loss > 0 || w.turnover > 0;
  const used = w.deficit_used + w.loss_used + w.later_used, pair = (name: string, charge: number, allowance: number): Kid => group(name, some('BalancingCharges', charge), some('CapitalAllowances', allowance));
  // The allowance for new cars with no emissions has a box of its own only for periods that began before April 2026.
  const before = w.from < '2026-04-01';
  return [
    el('CompanyInformation', el('CompanyName', readable(x.company.name, 56)), x.company.number && el('RegistrationNumber', x.company.number), el('Reference', x.company.utr), el('CompanyType', '0'), el('PeriodCovered', el('From', w.from), el('To', w.to))),
    el('ReturnInfoSummary', yes('ThisPeriod', w.back > 0), yes('MultipleReturns', x.more), el('Accounts', el(x.accounts === 'same' ? 'ThisPeriodAccounts' : 'DifferentPeriod', 'yes')), el('Computations', el('ThisPeriodComputations', 'yes')), page && el('SupplementaryPages', el('CT600A', 'yes'))),
    el('Turnover', el('Total', pounds(w.turnover))),
    el('CompanyTaxCalculation',
      el('Income', el('Trading', el('Profits', pounds(w.trading)), some('LossesBroughtForward', w.early_used), el('NetProfits', pounds(w.trading - w.early_used))), some('NonTradingLoanProfitsAndGains', w.interest), some('PropertyBusinessIncome', w.rent)),
      any && el('ProfitsBeforeOtherDeductions', pounds(w.income)),
      group('DeductionsAndReliefs', some('NonTradeDeficits', w.deficit_used), some('TradingLosses', w.loss_used), some('TradingLossesCarriedForward', w.later_used), some('Total', used)),
      any && el('ChargesAndReliefs', el('ProfitsBeforeDonationsAndGroupRelief', pounds(w.before_gifts)), some('QualifyingDonations', w.gifts_used)),
      el('ChargeableProfits', pounds(w.profit)),
      taxed && el('CorporationTaxChargeable', w.small && el('AssociatedCompanies', el('ThisPeriod', String(w.associated)), el('StartingOrSmallCompaniesRate', 'yes')),
        el('FinancialYearOne', el('Year', String(one.year)), details(one)), two && el('FinancialYearTwo', el('Year', String(two.year)), details(two))),
      taxed && el('CorporationTax', pence(w.tax)), somePence('MarginalReliefForRingFenceTrades', w.relief), el('NetCorporationTaxChargeable', pence(w.net))),
    el('CalculationOfTaxOutstandingOrOverpaid', somePence('NetCorporationTaxLiability', w.net), page && el('LoansToParticipators', pence(l.due)), (w.net > 0 || page) && el('TaxChargeable', pence(w.payable)), el('TaxPayable', pence(w.payable))),
    (w.payable > 0 || w.paid > 0) && el('TaxReconciliation', somePence('TaxAlreadyPaid', w.paid), el('TaxOutstandingOrOverpaid', w.back > 0 ? el('TaxOverpaid', pence(w.back)) : el('TaxOutstanding', pence(w.owed)))),
    group('IndicatorsAndInformation', some('FrankedInvestmentIncome', w.exempt)),
    group('AllowancesAndCharges', some('AIACapitalAllowancesInc', p.aia), pair('MachineryAndPlantSpecialRatePool', p.special.charge, p.special.aia + p.special.written), pair('MachineryAndPlantMainPool', p.main.charge, p.main.aia + p.main.written),
      before && pair('ZeroEmissionsCars', 0, p.zero), !before && pair('Others', 0, p.zero)),
    group('QualifyingExpenditure', some('MachineryAndPlantExpenditure', p.zero), some('MachineryAndPlantLongLife', p.special.bought), some('OtherMachineryAndPlant', p.main.bought + p.main.cars + p.special.cars)),
    group('LossesDeficitsAndExcess', group('AmountArising', group('LossesOfTradesUK', some('Arising', w.loss)), group('Loans', some('Arising', w.deficit)))),
    group('OverpaymentsAndRepayments', w.back > 0 && el('RepaymentsForThePeriodCoveredByThisReturn', el('CorporationTax', pence(w.back))),
      x.bank && el('BankAccountDetails', el('BankName', readable(x.bank.bank, 56)), el('SortCode', x.bank.sort), el('AccountNumber', x.bank.account), el('AccountName', readable(x.bank.name, 28)))),
    el('Declaration', el('AcceptDeclaration', 'yes'), el('Name', readable(x.declared.name, 56)), el('Status', readable(x.declared.as, 56))),
    loansPage(x),
  ].filter((k): k is Xml => k instanceof Xml).map((k) => k.text).join('');
}

// Sending ----------------------------------------------------------------------------------------

/** A page that goes with the return: the computation or the accounts, as people and computers both read it. */
export interface Attached { name: string; html: string }
export interface ReturnIn { /** What `formOf` made. */ form: string; utr: string; to: Day; /** Who sends it: the company itself, or an accountant for it. */ sender: 'Company' | 'Agent'; computation: Attached; accounts: Attached }
/** A file inside the message. HMRC wants it without the line that says it is XML, and encoded so that it can't be mistaken for part of the form. */
const inside = (a: Attached): Xml => el('Instance', el('EncodedInlineXBRLDocument', { Filename: readable(a.name, 80).replace(/[/:*"<>]/g, '-') }, Buffer.from(a.html.replace(/^\ufeff/, '').replace(/^<\?xml[^>]*\?>\s*/, ''), 'utf8').toString('base64')));
/** The whole return as it goes inside a message to HMRC: its header, the form, the computation and the accounts, with HMRC's mark on all of it. */
export function returnMessage(x: ReturnIn): Marked {
  return marked((mark) => el('IRenvelope', { xmlns: CT_SPACE },
    el('IRheader', el('Keys', ctKeys(x.utr).map(([type, v]) => el('Key', { Type: type }, v))), el('PeriodEnd', x.to), el('DefaultCurrency', 'GBP'), mark, el('Sender', x.sender)),
    el('CompanyTaxReturn', { ReturnType: 'new' }, new Xml(x.form), el('AttachedFiles', el('XBRLsubmission', el('Computation', inside(x.computation)), el('Accounts', inside(x.accounts)))))));
}

// Showing ----------------------------------------------------------------------------------------

type Show = 'text' | 'yes' | 'day' | 'pounds' | 'pence' | 'rate';
/** Every box that NewBooks fills in: where it is in HMRC's layout, its number on the form, and HMRC's words for it. */
const BOXES: Record<string, [box: string, label: string, show: Show, part: string]> = (() => {
  const out: Record<string, [string, string, Show, string]> = {};
  const part = (name: string, under: string, rows: [path: string, box: string, label: string, show?: Show][]) => { for (const [path, box, label, show] of rows) out[`${under}${path}`] = [box, label, show ?? 'pounds', name]; };
  part('The company', 'CompanyInformation/', [['CompanyName', '1', 'Company name', 'text'], ['RegistrationNumber', '2', 'Company registration number', 'text'], ['Reference', '3', 'Tax reference', 'text'], ['CompanyType', '4', 'Type of company', 'text'],
    ['PeriodCovered/From', '30', 'Start of the period this return is for', 'day'], ['PeriodCovered/To', '35', 'End of the period', 'day']]);
  part('About this return', 'ReturnInfoSummary/', [['ThisPeriod', '40', 'A repayment is due for this return period', 'yes'], ['MultipleReturns', '50', 'Making more than one return for this company now', 'yes'],
    ['Accounts/ThisPeriodAccounts', '80', 'I attach accounts for the period to which this return relates', 'yes'], ['Accounts/DifferentPeriod', '85', 'I attach accounts for a different period', 'yes'],
    ['Computations/ThisPeriodComputations', '80', 'I attach computations for the period to which this return relates', 'yes'], ['SupplementaryPages/CT600A', '95', 'Loans to participators by close companies (page CT600A)', 'yes']]);
  part('Income', '', [['Turnover/Total', '145', 'Total turnover from trade']]);
  part('Income', 'CompanyTaxCalculation/', [['Income/Trading/Profits', '155', 'Trading profits'], ['Income/Trading/LossesBroughtForward', '160', 'Trading losses brought forward set against trading profits'], ['Income/Trading/NetProfits', '165', 'Net trading profits'],
    ['Income/NonTradingLoanProfitsAndGains', '170', 'Bank, building society or other interest, and profits from non-trading loan relationships'], ['Income/PropertyBusinessIncome', '190', 'Income from a property business'],
    ['ProfitsBeforeOtherDeductions', '235', 'Profits before other deductions and reliefs'],
    ['DeductionsAndReliefs/NonTradeDeficits', '260', 'Non-trade deficits for this accounting period from loan relationships and derivative contracts'], ['DeductionsAndReliefs/TradingLosses', '275', 'Trading losses of this or a later accounting period'],
    ['DeductionsAndReliefs/TradingLossesCarriedForward', '285', 'Trading losses carried forward and claimed against total profits'], ['DeductionsAndReliefs/Total', '295', 'Total of deductions and reliefs'],
    ['ChargesAndReliefs/ProfitsBeforeDonationsAndGroupRelief', '300', 'Profits before qualifying donations and group relief'], ['ChargesAndReliefs/QualifyingDonations', '305', 'Qualifying donations'],
    ['ChargeableProfits', '315', 'Profits chargeable to Corporation Tax']]);
  part('Tax', 'CompanyTaxCalculation/', [['CorporationTaxChargeable/AssociatedCompanies/ThisPeriod', '326', 'Number of associated companies in this period', 'text'],
    ['CorporationTaxChargeable/AssociatedCompanies/StartingOrSmallCompaniesRate', '329', 'The company is chargeable at the small profits rate or entitled to marginal relief', 'yes'],
    ['CorporationTaxChargeable/FinancialYearOne/Year', '330', 'Financial year', 'text'], ['CorporationTaxChargeable/FinancialYearOne/Details/Profit', '335', 'Amount of profit'], ['CorporationTaxChargeable/FinancialYearOne/Details/TaxRate', '340', 'Rate of tax', 'rate'],
    ['CorporationTaxChargeable/FinancialYearOne/Details/Tax', '345', 'Tax', 'pence'],
    ['CorporationTaxChargeable/FinancialYearTwo/Year', '380', 'Financial year', 'text'], ['CorporationTaxChargeable/FinancialYearTwo/Details/Profit', '385', 'Amount of profit'], ['CorporationTaxChargeable/FinancialYearTwo/Details/TaxRate', '390', 'Rate of tax', 'rate'],
    ['CorporationTaxChargeable/FinancialYearTwo/Details/Tax', '395', 'Tax', 'pence'],
    ['CorporationTax', '430', 'Corporation Tax', 'pence'], ['MarginalReliefForRingFenceTrades', '435', 'Marginal relief', 'pence'], ['NetCorporationTaxChargeable', '440', 'Corporation Tax chargeable', 'pence']]);
  part('Tax to pay', 'CalculationOfTaxOutstandingOrOverpaid/', [['NetCorporationTaxLiability', '475', 'Net Corporation Tax liability', 'pence'], ['LoansToParticipators', '480', 'Tax payable on loans and arrangements to participators', 'pence'],
    ['TaxChargeable', '510', 'Tax chargeable', 'pence'], ['TaxPayable', '525', 'Self-assessment of tax payable', 'pence']]);
  part('Tax to pay', 'TaxReconciliation/', [['TaxAlreadyPaid', '595', 'Tax already paid (and not already repaid)', 'pence'], ['TaxOutstandingOrOverpaid/TaxOutstanding', '600', 'Tax outstanding', 'pence'],
    ['TaxOutstandingOrOverpaid/TaxOverpaid', '605', 'Tax overpaid including surplus or payable credits', 'pence']]);
  part('Other information', 'IndicatorsAndInformation/', [['FrankedInvestmentIncome', '620', 'Franked investment income or exempt ABGH distributions']]);
  part('Equipment', 'AllowancesAndCharges/', [['AIACapitalAllowancesInc', '690', 'Annual investment allowance'], ['MachineryAndPlantSpecialRatePool/BalancingCharges', '700', 'Machinery and plant, special rate pool: balancing charges'],
    ['MachineryAndPlantSpecialRatePool/CapitalAllowances', '695', 'Machinery and plant, special rate pool: capital allowances'], ['MachineryAndPlantMainPool/BalancingCharges', '710', 'Machinery and plant, main pool: balancing charges'],
    ['MachineryAndPlantMainPool/CapitalAllowances', '705', 'Machinery and plant, main pool: capital allowances'], ['ZeroEmissionsCars/CapitalAllowances', '726', 'Zero-emission cars: capital allowances'], ['Others/CapitalAllowances', '725', 'Other allowances']]);
  part('Equipment', 'QualifyingExpenditure/', [['MachineryAndPlantExpenditure', '760', 'Machinery and plant on which first-year allowance is claimed'], ['MachineryAndPlantLongLife', '770', 'Machinery and plant on long-life assets and integral features'],
    ['OtherMachineryAndPlant', '775', 'Other machinery and plant']]);
  part('Losses', 'LossesDeficitsAndExcess/AmountArising/', [['LossesOfTradesUK/Arising', '780', 'Losses of trades carried on wholly or partly in the UK'], ['Loans/Arising', '795', 'Non-trade deficits on loan relationships and derivative contracts']]);
  part('Repayment', 'OverpaymentsAndRepayments/', [['RepaymentsForThePeriodCoveredByThisReturn/CorporationTax', '865', 'Repayment of Corporation Tax', 'pence'], ['BankAccountDetails/BankName', '920', 'Name of bank or building society', 'text'],
    ['BankAccountDetails/SortCode', '925', 'Branch sort code', 'text'], ['BankAccountDetails/AccountNumber', '930', 'Account number', 'text'], ['BankAccountDetails/AccountName', '935', 'Name of account', 'text']]);
  part('Declaration', 'Declaration/', [['AcceptDeclaration', '', 'The declaration is made', 'yes'], ['Name', '975', 'Name', 'text'], ['Status', '985', 'Status', 'text']]);
  part('Loans to directors and other participators', 'LoansByCloseCompanies/', [['BeforeEndPeriod', 'A5', 'Loans made during the period were released or written off before the end of the period', 'yes'],
    ['LoansInformation/Loan/Name', 'A10', 'Name of participator or associate', 'text'], ['LoansInformation/Loan/AmountOfLoan', 'A10', 'Amount of loan'],
    ['LoansInformation/TotalLoans', 'A15', 'Total loans made during the return period which have not been repaid, released or written off before the end of the period'],
    ['LoansInformation/TaxChargeable', 'A20', 'Tax due before any relief for loans repaid, released or written off after the end of the period', 'pence'],
    ['ReliefEarlierThan/Loan/Name', 'A25', 'Name of participator or associate', 'text'], ['ReliefEarlierThan/Loan/AmountRepaid', 'A25', 'Amount repaid'], ['ReliefEarlierThan/Loan/AmountReleasedOrWrittenOff', 'A25', 'Amount released or written off'],
    ['ReliefEarlierThan/Loan/Date', 'A25', 'Date of repayment, release or write off', 'day'], ['ReliefEarlierThan/TotalAmountRepaid', 'A30', 'Total amount repaid'], ['ReliefEarlierThan/TotalAmountReleasedOrWritten', 'A35', 'Total amount released or written off'],
    ['ReliefEarlierThan/TotalLoans', 'A40', 'Total loans repaid, released or written off within nine months of the end of the period'], ['ReliefEarlierThan/ReliefDue', 'A45', 'Relief due', 'pence'],
    ['TotalLoansOutstanding', 'A75', 'Total of all loans outstanding at the end of the return period'], ['TaxPayable', 'A80', 'Tax payable on loans to participators', 'pence']]);
  return out;
})();
const inPence = (v: string): number => { const [whole, part = '0'] = v.split('.'); return +whole * 100 + +part.padEnd(2, '0').slice(0, 2); };
const WORDS: Record<Show, (v: string) => string> = {
  text: (v) => v, yes: (v) => (v === 'no' ? 'No' : 'Yes'), day: (v) => longDate(v), pounds: (v) => money(inPence(v), { round: true }), pence: (v) => money(inPence(v)), rate: (v) => `${+v}%`,
};
export interface Box { /** Its number on HMRC's form. */ box: string; label: string; value: string; part: string }
/** What a kept form says, box by box, read back from the very text that goes to HMRC. Anything in it that has no box here is a mistake. */
export function boxesOf(form: string): Box[] {
  const out: Box[] = [];
  const walk = (n: Node, path: string): void => {
    const kids = n.kids.filter((k): k is Node => typeof k !== 'string');
    for (const k of kids) walk(k, path ? `${path}/${k.name}` : k.name);
    if (kids.length || !words(n)) return;
    const b = BOXES[path];
    if (!b) throw new Error(`The form has ${path} in it, which NewBooks has no box for.`);
    out.push({ box: b[0], label: b[1], value: WORDS[b[2]](words(n)), part: b[3] });
  };
  walk(readXml(`<Form>${form}</Form>`), '');
  return out;
}
/** The same for a form that hasn't been kept yet. */
export const boxes = (x: FormIn): Box[] => boxesOf(formOf(x));
