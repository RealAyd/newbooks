import { sum } from '@/lib/money';
import type { Line, Sheet } from './accounts';
import { either } from './accounts';
import { type Framework, totals } from './figures';
import { type Heading, HEADINGS, type Held, type Leaf, toPounds } from './headings';
import type { Html, Split } from './ixbrl';

/** One account's share of the profit, in whole pounds, positive in its usual direction. All of them together come to the profit in the accounts. */
export interface Detail { id: string; code: string; name: string; heading: Heading; control: string | null; amount: number }

/** Shares each line of the accounts out over the accounts behind it, so that the detail always adds up to what was signed. */
export function detailOf(leaves: Leaf[], pounds: Record<string, number>, held: Held[]): Detail[] {
  const way = (h: Heading) => (HEADINGS[h].of === 'income' ? -1 : 1), control = new Map(held.map((h) => [h.id, h.control]));
  return leaves.filter((l) => ['income', 'expense'].includes(HEADINGS[l.heading].of)).flatMap((l) => {
    const each = toPounds(l.from.map((f) => ({ key: f.id, amount: f.amount })), pounds[l.key]);
    return l.from.map((f) => ({ id: f.id, code: f.code, name: f.name, heading: l.heading, control: control.get(f.id) ?? null, amount: each[f.id] * way(l.heading) || 0 }));
  }).filter((d) => d.amount).sort((a, b) => (a.code < b.code ? -1 : 1));
}

// The names HMRC wants on it ---------------------------------------------------------------------

const BY_CONTROL: Record<string, string> = { salaries: 'core:WagesSalaries', employer_ni: 'core:SocialSecurityCosts', employer_pension: 'core:PensionCostsDefinedContributionPlan', bad_debt: 'dpl:BadDebtsImpairmentLosses' };
/** The words people use for their overheads, with the nearest name in the dictionary. The first that fits is used. */
const BY_NAME: [RegExp, string][] = [
  [/\bdirectors?\b.*\b(pay|salar\w+|fees?|remuneration)\b/i, 'direp:SalariesFeesDirectors'], [/\brecruit/i, 'dpl:RecruitmentRemunerationServiceCosts'], [/\btraining\b/i, 'dpl:TrainingCosts'], [/\bsub-?contract/i, 'dpl:SubcontractorCosts'], [/\bagency (staff|workers?|labour)\b/i, 'dpl:OtherEmploymentCosts'],
  [/\b(hire purchase|finance lease)\b.*\binterest\b|\binterest\b.*\b(hire purchase|finance lease)/i, 'core:InterestExpenseOnObligationsUnderFinanceLeasesHirePurchaseContracts'], [/\b(hire|leas(e|ing))\b/i, 'core:LeaseExpenseLessee'],
  [/\b(rent|rates|service charge)\b/i, 'dpl:RentRatesServicesCosts'], [/\b(light|heat\w*|electricity|gas|water|energy|utilit\w+)\b/i, 'core:UtilitiesCosts'], [/\b(building|property|premises)\b.*\b(repairs?|maintenance)\b/i, 'core:RepairsMaintenanceExpenseProperty-related'], [/\b(repairs?|maintenance)\b/i, 'core:OtherRepairsMaintenanceExpense'], [/\bcleaning\b/i, 'dpl:CleaningCosts'],
  [/\b(vehicles?|motor|vans?|cars?|fuel|diesel|petrol)\b/i, 'dpl:VehicleCosts'], [/\b(carriage|freight|haulage|delivery|courier)\b/i, 'dpl:FreightHaulageCosts'], [/\b(warehous\w+|storage)\b/i, 'dpl:WarehouseStorageCosts'],
  [/\b(it|software|computers?|hosting|website)\b/i, 'dpl:ITComputingCosts'], [/\b(tele)?phones?\b|\bmobiles?\b|\bbroadband\b|\binternet\b|\btelecom/i, 'dpl:TelecommunicationsCosts'], [/\bstaff (entertain\w*|welfare)\b/i, 'dpl:StaffEntertainingCosts'], [/\bentertain/i, 'dpl:ClientEntertainingCosts'], [/\b(travel\w*|subsistence|mileage)\b/i, 'dpl:TravelSubsistenceCosts'],
  [/\b(audit|accountan\w+|book-?keeping)\b/i, 'dpl:AuditAccountancyCosts'], [/\bconsult/i, 'dpl:ConsultancyCosts'], [/\b(legal|professional|solicitors?)\b/i, 'dpl:LegalProfessionalCosts'], [/\binsurance\b/i, 'core:InsuranceCosts'], [/\b(advertis\w+|marketing|promotion)/i, 'dpl:AdvertisingPromotionsMarketingCosts'],
  [/\b(bank|card|merchant) (charge|fee)s?\b/i, 'dpl:BankCharges'], [/\b(stationery|printing|post(age)?|office (supplies|costs|expenses))\b/i, 'dpl:PrintingPostageStationeryCosts'], [/\bbad debts?\b/i, 'dpl:BadDebtsImpairmentLosses'], [/\b(fines?|penalt\w+)\b/i, 'dpl:FinesPenalties'],
  [/\bpolitical\b/i, 'direp:PoliticalDonations'], [/\b(charit\w+|donations?)\b/i, 'dpl:CharitableDonations'], [/\bsubscriptions?\b/i, 'dpl:SubscriptionsCosts'], [/\bcommission\b/i, 'dpl:ExternalCommissionCosts'], [/\bsecurity\b/i, 'dpl:SecurityCosts'], [/\bhealth (and|&) safety\b/i, 'dpl:HealthSafetyCosts'],
];
const named = (d: Detail, otherwise: string): string => BY_NAME.find(([re]) => re.test(d.name))?.[1] ?? otherwise;
/** What each account is called in the dictionary's part for detailed profit and loss accounts, and whether the dictionary counts it as income there. */
export function tagOf(d: Detail): { name: string; income?: boolean } {
  if (d.control === 'disposal') return { name: 'core:GainLossOnDisposalsPropertyPlantEquipment', income: true };
  if (d.control && BY_CONTROL[d.control]) return { name: BY_CONTROL[d.control] };
  switch (d.heading) {
    case 'turnover': return { name: 'core:TurnoverRevenue' };
    case 'other_income': return { name: /\bgrants?\b/i.test(d.name) ? 'core:GovernmentGrantIncome' : /\bdividends?\b/i.test(d.name) ? 'dpl:IncomeFromShares' : /\bexchange\b/i.test(d.name) ? 'dpl:ForeignExchangeGainLossIncludedInOtherOperatingIncome' : 'dpl:OtherOperatingIncomeExcludingForeignExchangeGainOrLoss' };
    case 'interest_in': return { name: /\bbank\b/i.test(d.name) ? 'dpl:BankInterestSimilarIncomeReceivable' : 'dpl:Non-bankInterestSimilarIncomeReceivable' };
    case 'materials': return { name: 'core:RawMaterialsConsumablesUsed' };
    case 'direct_staff': return { name: 'core:WagesSalaries' };
    case 'direct': return { name: named(d, 'dpl:OtherCosts') };
    case 'distribution': return { name: named(d, 'dpl:FreightHaulageCosts') };
    case 'staff': return { name: named(d, 'dpl:OtherStaffCosts') };
    case 'depreciation': return { name: /\bamorti[sz]/i.test(d.name) ? 'core:AmortisationExpenseIntangibleAssets' : 'core:DepreciationExpensePropertyPlantEquipment' };
    case 'interest_out': { const n = named(d, ''); return { name: /^core:Interest/.test(n) ? n : /\b(bank|loan|overdraft|mortgage)\b/i.test(d.name) ? 'core:InterestExpenseOnBankOverdraftsBankLoansSimilarBorrowings' : 'dpl:Non-bankInterestSimilarCharges' }; }
    default: return { name: named(d, 'dpl:OtherOperationalAdministrationCosts') };
  }
}
const TYPE: Partial<Record<Heading, string>> = { materials: 'CostSales', direct_staff: 'CostSales', direct: 'CostSales', distribution: 'DistributionCosts' };
/** The dictionary has room for this many accounts with one name. */
const ROOM = 40;

/** Everything that made up the profit, account by account. It goes to shareholders and HMRC, and never on the public record. */
export function detailPage(s: Sheet): Html {
  const { now, before, framework } = s.x, mine = now.detail ?? [], last = before?.detail, sheet: { d: Detail; then: number | null }[] = mine.map((d) => ({ d, then: last ? last.find((l) => l.code === d.code && l.heading === d.heading)?.amount ?? 0 : null }));
  for (const l of last ?? []) if (!mine.some((d) => d.code === l.code && d.heading === l.heading)) sheet.push({ d: { ...l, amount: 0 }, then: l.amount });
  sheet.sort((a, b) => (a.d.code < b.d.code ? -1 : 1));
  // Two accounts with one name are told apart by a number, which stays the same for both years.
  const place = new Map<Detail, { name: string; sign: 1 | -1; split?: Split } | null>(), alike = new Map<string, Detail[]>(), typeFor = (d: Detail) => kindOf(framework, d);
  for (const { d } of sheet) { const key = `${tagOf(d).name} ${typeFor(d) ?? ''}`; alike.set(key, [...(alike.get(key) ?? []), d]); }
  for (const same of alike.values()) same.forEach((d, i) => {
    const { name, income } = tagOf(d), kind = typeFor(d), sign = income === undefined || income === (HEADINGS[d.heading].of === 'income') ? 1 : -1;
    place.set(d, i >= ROOM ? null : { name, sign, split: { ...(kind && { 'dpl:ExpenseTypeDimension': `dpl:${kind}` }), ...(same.length > 1 && { 'dpl:DetailedAnalysisDimension': `dpl:Item${i + 1}` }) } });
  });
  const a = totals(now.amounts), b = before && last ? totals(before.amounts) : null, some = last !== undefined;
  const lines = (hs: Heading[], less: boolean): Line[] => sheet.filter((x) => hs.includes(x.d.heading)).map(({ d, then }) => { const p = place.get(d); return { label: d.control === 'disposal' ? `${d.heading === 'depreciation' ? 'Loss' : 'Profit'} on selling or scrapping equipment` : d.name, tag: p?.name, split: p?.split, now: d.amount, before: then, less, sign: p?.sign }; });
  const total = (label: string, x: number, y: number | undefined, tag?: string, as: 'sum' | 'total' = 'sum', less = false): Line => ({ label, tag, now: x, before: some ? y ?? 0 : null, as, less, always: as === 'total' }), part = (title: string, ls: Line[]): Line[] => (ls.length ? [{ label: title, now: 0, as: 'title' }, ...ls] : []);
  const direct = lines(['materials', 'direct_staff', 'direct'], true), others = lines(['distribution', 'staff', 'overheads', 'depreciation', 'interest_out'], true), income = lines(['other_income', 'interest_in'], false), word = either(a.before, b?.before, 'Profit', 'Loss');
  const costs = (t: typeof a, x: typeof now.amounts) => t.admin + (x.distribution ?? 0) + (x.interest_out ?? 0), extra = (x: typeof now.amounts) => (x.other_income ?? 0) + (x.interest_in ?? 0);
  return s.table(true, [
    ...part('Turnover', lines(['turnover'], false)), ...part('Direct costs', direct), direct.length > 0 && total(`Gross ${either(a.gross, b?.gross, 'profit', 'loss').toLowerCase()}`, a.gross, b?.gross, 'core:GrossProfitLoss'),
    ...part('Other income', income), income.length > 1 && total('Total other income', extra(now.amounts), b ? extra(before!.amounts) : undefined), ...part('Overheads', others), others.length > 1 && total('Total overheads', costs(a, now.amounts), b ? costs(b, before!.amounts) : undefined, undefined, 'sum', true),
    total(`${word} before tax`, a.before, b?.before, 'core:ProfitLossBeforeTax', 'total')], { years: some });
}
/** Which of the law's three kinds of cost this is. Only the longer layout divides its costs up that way. */
const kindOf = (f: Framework, d: Detail): string | undefined => (f === 'micro' || HEADINGS[d.heading].of === 'income' || ['interest_out', 'tax', 'tax_later'].includes(d.heading) || d.control === 'disposal' ? undefined : TYPE[d.heading] ?? 'AdministrativeExpenses');
/** Nothing went through the accounts, or the figures came from somewhere that only had the totals. */
export const hasDetail = (d: Detail[] | undefined): d is Detail[] => sum(d ?? [], (x) => Math.abs(x.amount)) > 0;
