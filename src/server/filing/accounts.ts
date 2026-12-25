import { addDays, type Day, longDate } from '@/lib/dates';
import { sum } from '@/lib/money';
import { full, listed, upper } from '@/lib/words';
import { PRODUCT, VERSION } from '../connect/hmrc';
import { type Figures, type Framework, spanOf, totals, whole } from './figures';
import { type Bit, DASH, type Html, html, type Split, Tags, type When } from './ixbrl';
import { smallNotes } from './notes';

/** The Financial Reporting Council's dictionary for 2026, which HMRC and Companies House both take. Micro-entities use the same file as everybody else. */
const DICTIONARY = {
  entry: 'https://xbrl.frc.org.uk/FRS-102/2026-01-01/FRS-102-2026-01-01.xsd',
  names: { core: 'http://xbrl.frc.org.uk/fr/2026-01-01/core', bus: 'http://xbrl.frc.org.uk/cd/2026-01-01/business', direp: 'http://xbrl.frc.org.uk/reports/2026-01-01/direp', countries: 'http://xbrl.frc.org.uk/cd/2026-01-01/countries' },
};

export interface Company { name: string; number: string; registered_in: 'EW' | 'SC' | 'NI'; limited_by: 'shares' | 'guarantee'; office: string[]; activity: string }
export interface Officer { id: string; name: string; role: 'director' | 'secretary'; /** When they started or stopped, if that was during the period. */ joined?: Day | null; left?: Day | null }
/** Money lent to a director, or a debt of theirs that the company paid. Whole pounds, like everything else that goes into the accounts. */
export interface Loan { officer: string; terms: string; start: number; lent: number; repaid: number; /** Written off or waived. */ dropped: number }
export interface Guarantee { officer: string; terms: string; most: number; paid: number }
export interface Commitment { what: string; amount: number; before: number; kind: 'pension' | 'group' | 'other' }
export interface Related { who: string; what: string; amount: number; owed: number; terms: string }
export interface Shares { kind: string; number: number; nominal: number }
/** How the tax charge comes about: the profit at one rate, then everything that makes the tax more or less than that. */
export interface TaxNote { rate: number; current: number; earlier: number; deferred: number; steps: { what: string; amount: number; tag?: string }[] }

/** What the directors say, because the ledger can't. */
export interface Told {
  people: number; people_before: number | null;
  /** Dormant means that nothing went through the books which the law counts, such as a sale or a cost. */
  dormant: boolean; trading: 'yes' | 'stopped' | 'never'; winding_up: boolean;
  /** Why the period isn't a year long, when it isn't. */
  length: string;
  loans: Loan[]; guarantees: Guarantee[]; commitments: Commitment[]; security: string; elsewhere: string;
  /** Whether the profit and loss account goes on the public record too. */
  show_profit: boolean;
  small?: Small;
}
/** What a small company has to add to that. */
export interface Small {
  doubts: string; policies: { turnover: string; assets: string; stock: string; leases: string; pensions: string; tax: string }; lives: Record<string, string>;
  secured: number; secured_on: string; five_years: number; late_debtors: number; short_leases: { cost: number; within: number; between: number; after: number };
  related: Related[]; events: string; exceptional: string; shares: Shares[]; donations: { to: string; amount: number }[]; parent: string; tax: TaxNote | null; tax_before: TaxNote | null;
}
export interface AccountsIn {
  framework: Framework; company: Company; officers: Officer[]; now: Figures; before: Figures | null; told: Told;
  /** When the directors approved the accounts and which of them signed. Nothing until then. */
  signed: { on: Day; by: string } | null;
}
/** Everything goes to the shareholders and to HMRC. The copy that anybody can look up may say less. */
export type Copy = 'members' | 'public';

const PLACE = { EW: ['England and Wales', 'EnglandWales'], SC: ['Scotland', 'Scotland'], NI: ['Northern Ireland', 'NorthernIreland'] } as const;
const CURRENT = 'core:FinancialInstrumentCurrentNon-currentDimension';
export const SOON: Split = { [CURRENT]: 'core:CurrentFinancialInstruments' }, LATER: Split = { [CURRENT]: 'core:Non-currentFinancialInstruments' };
export const reserve = (r: string): Split => ({ 'core:EquityClassesDimension': `core:${r}` });

/** One line of a statement with both years on it. Its brackets show what is taken away, or what is less than nothing. */
export interface Line { label: Bit; tag?: string; split?: Split; now: number; before?: number | null; less?: boolean; note?: string; as?: 'sum' | 'total' | 'title'; /** Shown even when it is nothing. */ always?: boolean }
export interface Note { key: string; title: string; body: Html; /** About the profit and loss account, so it is left out wherever that is. */ profit?: boolean }

/** A set of accounts while it is being written: its two years, the tags on them, and the tables that everything goes into. */
export class Sheet {
  readonly year: When; readonly end: When; readonly start: When; readonly last: When | null; readonly then: When | null;
  readonly tags: Tags;
  readonly notes: Note[] = [];
  constructor(readonly x: AccountsIn, readonly copy: Copy) {
    const { now, before } = x;
    this.tags = new Tags({ company: x.company.number, ...DICTIONARY, draft: !x.signed });
    this.year = { from: now.from, to: now.to }; this.end = { to: now.to }; this.start = { to: addDays(now.from, -1) };
    this.last = before && { from: before.from, to: before.to }; this.then = before && { to: before.to };
  }
  get span(): string { return spanOf(this.x.now.from, this.x.now.to); }
  /** Which numbered member of the dictionary somebody is. It stays the same through the whole page. */
  who(id: string): Split {
    const { officers } = this.x, one = officers.find((o) => o.id === id), n = officers.filter((o) => o.role === one?.role).findIndex((o) => o.id === id) + 1;
    return { 'bus:EntityOfficersDimension': `bus:${one?.role === 'secretary' ? 'CompanySecretary' : 'Director'}${n}` };
  }
  nameOf(id: string): string { return this.x.officers.find((o) => o.id === id)?.name ?? ''; }
  /** An amount as it is printed. Nothing at all is a dash, which isn't tagged. */
  amount(tag: string | undefined, value: number, when: When, o: { split?: Split; less?: boolean; always?: boolean } = {}): Html {
    if (!value && !o.always) return html`${DASH}`;
    if (tag) return this.tags.money(tag, value, when, o);
    const shown = o.less ? -value : value, text = Math.abs(value).toLocaleString('en-GB');
    return html`${shown < 0 ? `(${text})` : text}`;
  }
  heads(over: boolean): Html {
    const of = (f: Figures) => (over ? html`${upper(spanOf(f.from, f.to))} ended<br/>${longDate(f.to)}` : html`${longDate(f.to)}`);
    return html`<th class="n">${of(this.x.now)}<br/>£</th>${this.x.before && html`<th class="n">${of(this.x.before)}<br/>£</th>`}`;
  }
  /** A statement, or a note with a figure for each year. Lines with nothing in either year are left out, as the law asks. */
  table(over: boolean, lines: (Line | false | null | undefined)[], o: { notes?: boolean; heads?: boolean } = {}): Html {
    const [now, then] = over ? [this.year, this.last] : [this.end, this.then], used = lines.filter((l): l is Line => !!l && (l.as === 'title' || !!l.always || !!l.now || !!l.before));
    const shown = used.filter((l, i) => l.as !== 'title' || (used[i + 1] && used[i + 1].as !== 'title'));
    return html`<table>${o.heads !== false && html`<tr><th class="what"></th>${o.notes && html`<th class="note">Note</th>`}${this.heads(over)}</tr>`}${shown.map((l) => html`<tr${l.as ? html` class="${l.as}"` : ''}><td class="what">${l.label}</td>${o.notes && html`<td class="note">${l.note && this.number(l.note)}</td>`}${
      l.as === 'title' ? html`<td></td>${then && html`<td></td>`}` : html`<td class="n">${this.amount(l.tag, l.now, now, l)}</td>${then && html`<td class="n">${this.amount(l.tag, l.before ?? 0, then, l)}</td>`}`}</tr>`)}</table>`;
  }
  /** Any other table. The first column is words, and `sums` says which rows have a line above them. */
  grid(heads: Bit[], rows: Bit[][], sums: number[] = []): Html {
    return html`<table class="grid"><tr>${heads.map((h, i) => html`<th class="${i ? 'n' : 'what'}">${h}</th>`)}</tr>${rows.map((r, k) => html`<tr${sums.includes(k) ? html` class="sum"` : ''}>${r.map((c, i) => html`<td class="${i ? 'n' : 'what'}">${c}</td>`)}</tr>`)}</table>`;
  }
  number(key: string): string { const i = this.notes.findIndex((n) => n.key === key); return i < 0 ? '' : String(i + 1); }
}

/** "Profit", "Loss", or both words when one year was the one and the other year the other. */
export const either = (now: number, before: number | null | undefined, up: string, down: string): string => {
  const signs = [now, before ?? 0].filter(Boolean);
  return signs.every((v) => v > 0) ? up : signs.every((v) => v < 0) ? down : `${up} (${down.toLowerCase()})`;
};

// What every set has -----------------------------------------------------------------------------

const POSTCODE = /\s*\b([A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2})\s*$/i;
function office(s: Sheet): Html {
  const lines = s.x.company.office.flatMap((l) => l.split(/,\s*/)).map((l) => l.trim()).filter(Boolean), code = POSTCODE.exec(lines.at(-1) ?? '')?.[1];
  if (code) { const rest = lines.pop()!.replace(POSTCODE, '').trim(); if (rest) lines.push(rest); }
  const at: Split = { 'bus:EntityContactTypeDimension': 'bus:RegisteredOffice' }, town = lines.length > 1 ? lines.pop() : undefined;
  const parts = [...lines.map((l, i) => (i < 3 ? s.tags.text(`bus:AddressLine${i + 1}`, l, s.year, at) : html`${l}`)), town && s.tags.text('bus:PrincipalLocation-CityOrTown', town, s.year, at), code && s.tags.text('bus:PostalCodeZip', code.toUpperCase(), s.year, at)].filter((p): p is Html => !!p);
  return html`${parts.map((p, i) => html`${i > 0 && html`<br/>`}${p}`)}`;
}
function cover(s: Sheet): Html {
  const { company, now, framework, told, signed } = s.x, t = s.tags;
  return html`<div class="sheet cover">${!signed && html`<p class="draft">Draft. The directors haven't approved these accounts.</p>`}<p>Company number ${t.text('bus:UKCompaniesHouseRegisteredNumber', company.number, s.year)}</p>
<h1>${t.text('bus:EntityCurrentLegalOrRegisteredName', company.name, s.year)}</h1>
<p class="title">${t.text('bus:ReportTitle', `Unaudited ${told.dormant ? 'dormant company ' : framework === 'micro' ? 'micro-entity ' : ''}accounts`, s.year)}</p>
<p>for the ${s.span} from ${t.date('bus:StartDateForPeriodCoveredByReport', now.from, s.end)} to ${t.date('bus:EndDateForPeriodCoveredByReport', now.to, s.end)}</p></div>`;
}
function information(s: Sheet): Html {
  const { company, officers, now, before, told } = s.x, t = s.tags, [place, member] = PLACE[company.registered_in];
  const people = (role: Officer['role']) => officers.filter((o) => o.role === role).map((o, i) => html`${i > 0 && html`<br/>`}${t.text('bus:NameEntityOfficer', o.name, s.year, s.who(o.id))}${(o.joined || o.left) && ` (${listed([o.joined && `from ${longDate(o.joined)}`, o.left && `until ${longDate(o.left)}`].filter((x): x is string => !!x))})`}`);
  const secretaries = people('secretary'), rows: [string, Bit][] = [
    [officers.filter((o) => o.role === 'director').length === 1 ? 'Director' : 'Directors', people('director')], ...(secretaries.length ? [['Secretary', secretaries] as [string, Bit]] : []),
    ['Kind of company', t.fixed('bus:LegalFormEntity', `Private company limited by ${company.limited_by}`, s.year, { 'bus:LegalFormEntityDimension': company.limited_by === 'shares' ? 'bus:PrivateLimitedCompanyLtd' : 'bus:CompanyLimitedByGuarantee' })],
    ['Registered in', t.fixed('bus:CountryFormationOrIncorporation', place, s.year, { 'countries:CountriesRegionsDimension': `countries:${member}` })], ['Company number', company.number], ['Registered office', office(s)],
    ['What the company does', t.text('bus:DescriptionPrincipalActivities', company.activity, s.year)], ['Amounts', 'In pounds sterling, rounded to the nearest pound'],
  ];
  return html`<div class="sheet">${head(s, 'About the company')}<table class="facts">${rows.map(([k, v]) => html`<tr><th class="what">${k}</th><td class="what">${v}</td></tr>`)}</table>
${told.winding_up && html`<p>The company is being wound up.</p>`}${!whole(now.from, now.to) && html`<p>${t.text('core:DescriptionReasonsForAnyChangeInReportingPeriodImpactOnComparability', `These accounts cover the period from ${longDate(now.from)} to ${longDate(now.to)}, which isn't a year. ${full(told.length)}${before ? ' The figures for the period before it can\'t be compared with them directly.' : ''}`, s.year)}</p>`}${
    before && whole(now.from, now.to) && !whole(before.from, before.to) && html`<p>The figures for the period before are for ${longDate(before.from)} to ${longDate(before.to)}, which isn't a year, so they can't be compared directly with this year's.</p>`}</div>`;
}
const head = (s: Sheet, title: string, when?: Html): Html => html`<div class="head">${!s.x.signed && html`<p class="draft">Draft</p>`}<p>${s.x.company.name}</p><h2>${title}</h2>${when && html`<p>${when}</p>`}</div>`;

/** The sentences the Companies Act wants above the signature. Companies House looks for some of these words, so they stay as they are. */
function statements(s: Sheet, without: boolean): Html {
  const { framework, told, now } = s.x, t = s.tags, on = longDate(now.to), section = told.dormant ? 480 : 477;
  const regime = 'the provisions applicable to companies subject to the small companies regime', less = s.copy === 'public' && (without || framework === 'small');
  return html`<div class="statements"><p>${t.text(`direp:StatementThatCompanyEntitledToExemptionFromAuditUnderSection${section}CompaniesAct2006RelatingTo${told.dormant ? 'Dormant' : 'Small'}Companies`, `For the ${s.span} ending ${on} the company was entitled to exemption from audit under section ${section} of the Companies Act 2006 relating to ${told.dormant ? 'dormant' : 'small'} companies.`, s.year)}</p>
<p>${t.text('direp:StatementThatMembersHaveNotRequiredCompanyToObtainAnAudit', `The members have not required the company to obtain an audit of its accounts for the ${s.span} in accordance with section 476 of the Companies Act 2006.`, s.year)}</p>
<p>${t.text('direp:StatementThatDirectorsAcknowledgeTheirResponsibilitiesUnderCompaniesAct', 'The directors acknowledge their responsibilities for complying with the requirements of the Companies Act 2006 with respect to accounting records and the preparation of accounts.', s.year)}</p>
<p>${t.text('direp:StatementThatAccountsHaveBeenPreparedInAccordanceWithProvisionsSmallCompaniesRegime', framework === 'micro'
    ? `These accounts have been prepared in accordance with the micro-entity provisions of the Companies Act 2006 and with FRS 105, The Financial Reporting Standard applicable to the Micro-entities Regime.${less ? ` They have been delivered in accordance with ${regime}.` : ''}`
    : `These accounts have been prepared in accordance with ${regime}${less ? ', and the company\'s accounts and reports have been delivered in accordance with the same provisions' : ''}.`, s.year)}</p>${
    s.copy === 'public' && without && framework === 'small' && html`<p>${t.text('direp:StatementThatDirectorsHaveElectedNotToDeliverProfitLossAccountUnderSection4445ACompaniesAct2006', 'The directors have chosen not to deliver a copy of the company\'s profit and loss account to the registrar.', s.year)}</p>`}</div>${signature(s, 'accounts')}`;
}
/** Where a director signs. The dictionary dates the approval of the accounts by the day the balance sheet is for. */
export function signature(s: Sheet, of: 'accounts' | 'report'): Html {
  const { signed, officers } = s.x, one = officers.filter((o) => o.role === 'director' && !o.left).length === 1, what = of === 'report' ? 'This report was' : 'These accounts were';
  const by = signed && s.tags.fixed(of === 'report' ? 'direp:DirectorSigningDirectorsReport' : 'core:DirectorSigningFinancialStatements', s.nameOf(signed.by), s.year, s.who(signed.by));
  if (!signed) return html`<div class="signature"><p>${what} approved by the ${one ? 'director' : 'board of directors'} on:</p><p class="line"></p><p>Director</p></div>`;
  const on = s.tags.date(of === 'report' ? 'direp:DateSigningDirectorsReport' : 'core:DateAuthorisationFinancialStatementsForIssue', signed.on, s.end);
  return html`<div class="signature"><p>${what} approved by the ${one ? 'director' : 'board of directors'} on ${on}${one ? '' : ' and signed on its behalf by'}:</p>${s.copy === 'members' && html`<p class="line"></p>`}<p>${by}<br/>Director</p></div>`;
}

/** Things both kinds of company have to say. */
function sharedNotes(s: Sheet): Note[] {
  const { told, before } = s.x, t = s.tags, out: Note[] = [];
  out.push({ key: 'people', title: 'People employed', body: html`<p>On average the company employed ${t.number('core:AverageNumberEmployeesDuringPeriod', told.people, s.year)} ${told.people === 1 ? 'person' : 'people'} during the ${s.span}${before && told.people_before !== null && html` (${whole(before.from, before.to) ? 'last year' : 'the period before'}: ${t.number('core:AverageNumberEmployeesDuringPeriod', told.people_before, s.last!)})`}.</p>` });
  const loans = told.loans.filter((l) => l.start || l.lent), guarantees = told.guarantees.filter((g) => g.most || g.paid), end = (l: Loan) => l.start + l.lent - l.repaid - l.dropped;
  if (loans.length || guarantees.length) {
    const which = (l: Loan): Split => ({ ...s.who(l.officer), 'direp:X-SpecificAdvanceOrCreditDirectorsGroupingDimension': { of: 'direp:SpecificAdvanceOrCreditDirectorsGroupingDimension.domain', n: loans.indexOf(l) + 1 } }), dropped = loans.some((l) => l.dropped);
    const cells = (of: string[], v: number[], split?: Split) => [s.amount(of[0], v[0], s.start, { split }), s.amount(of[1], v[1], s.year, { split }), s.amount(of[2], v[2], s.year, { split, less: true }), ...(dropped ? [s.amount(undefined, v[3], s.year, { less: true })] : []), s.amount(of[0], v[4], s.end, { split })];
    const values = (ls: Loan[]) => [sum(ls, (l) => l.start), sum(ls, (l) => l.lent), sum(ls, (l) => l.repaid), sum(ls, (l) => l.dropped), sum(ls, end)];
    out.push({ key: 'loans', title: 'Loans to directors, and guarantees for them', body: html`${loans.length > 0 && html`${s.grid(['', html`At the start<br/>£`, html`Lent<br/>£`, html`Repaid<br/>£`, ...(dropped ? [html`Written off<br/>£`] : []), html`At the end<br/>£`], [
      ...loans.map((l) => [s.nameOf(l.officer), ...cells(['', 'MadeInPeriod', 'RepaidInPeriod'].map((x) => `direp:AmountSpecificAdvanceOrCredit${x}Directors`), values([l]), which(l))]),
      ['Total', ...cells(['direp:AdvancesCreditsDirectors', 'direp:AdvancesCreditsMadeInPeriodDirectors', 'direp:AdvancesCreditsRepaidInPeriodDirectors'], values(loans))]], [loans.length])}${loans.map((l) => html`<p>${s.nameOf(l.officer)}: ${t.text('direp:DescriptionSpecificAdvanceOrCreditItsConditionsIndicativeInterestRateDirectors', full(l.terms), s.year, which(l))}</p>`)}`}${
      guarantees.length > 0 && html`${s.grid(['', html`The most it could cost<br/>£`, html`Paid so far<br/>£`], [...guarantees.map((g) => [`Guarantee for ${s.nameOf(g.officer)}`, s.amount(undefined, g.most, s.end), s.amount(undefined, g.paid, s.year)]),
        ['Total', s.amount('direp:MaximumLiabilityUnderGuaranteesDirectors', sum(guarantees, (g) => g.most), s.end), s.amount('direp:AmountPaidLiabilityIncurredInFulfillingGuaranteesDirectors', sum(guarantees, (g) => g.paid), s.year)]], [guarantees.length])}<p>${t.text('direp:GeneralDescriptionGuaranteesTheirTermsDirectors', guarantees.map((g) => `${s.nameOf(g.officer)}: ${full(g.terms)}`).join(' '), s.year)}</p>`}` });
  }
  const owed = told.commitments.filter((c) => c.amount || c.before);
  if (owed.length || told.security) {
    const kind = (k: Commitment['kind'], label: string): Line | false => { const of = owed.filter((c) => c.kind === k); return k !== 'other' && of.length > 0 && { label, now: sum(of, (c) => c.amount), before: sum(of, (c) => c.before) }; };
    out.push({ key: 'commitments', title: 'Commitments, guarantees and contingencies', body: html`${owed.length > 0 && html`<p>These aren't included in the balance sheet.</p>${s.table(false, [...owed.map((c) => ({ label: c.what, now: c.amount, before: c.before })), { label: 'Total', tag: 'core:FinancialCommitmentsOtherThanCapitalCommitments', now: sum(owed, (c) => c.amount), before: sum(owed, (c) => c.before), as: 'sum' as const }, kind('pension', 'Of which for pensions'), kind('group', 'Of which for other companies in the group')])}`}${
      told.security && html`<p>${t.text('core:DescriptionFinancialCommitmentsOtherThanCapitalCommitments', `Security given: ${full(told.security)}`, s.year)}</p>`}` });
  }
  if (told.elsewhere) out.push({ key: 'elsewhere', title: 'Arrangements that aren\'t in the balance sheet', body: html`<p>${t.text('core:GeneralDescriptionAnyOff-balanceSheetArrangementsIncludingNaturePurposeFinancialImpactOnEntity', full(told.elsewhere), s.year)}</p>` });
  return out;
}

// The two layouts --------------------------------------------------------------------------------

const profitWord = (now: number, before: number | null | undefined): string => either(now, before, 'Profit', 'Loss');
export function microProfit(s: Sheet): Html {
  const a = s.x.now.amounts, b = s.x.before?.amounts, n = (x: typeof a | undefined, ...hs: (keyof typeof a)[]) => sum(hs, (h) => x?.[h] ?? 0), now = totals(a), then = b && totals(b);
  const line = (label: string, tag: string, hs: (keyof typeof a)[], less = false): Line => ({ label, tag: `core:${tag}`, now: n(a, ...hs), before: b && n(b, ...hs), less });
  return s.table(true, [line('Turnover', 'TurnoverRevenue', ['turnover']), line('Other income', 'OtherOperatingIncomeFormat2', ['other_income', 'interest_in']), line('Cost of raw materials and consumables', 'RawMaterialsConsumablesUsed', ['materials'], true),
    line('Staff costs', 'StaffCostsEmployeeBenefitsExpense', ['staff', 'direct_staff'], true), line('Depreciation and other amounts written off assets', 'DepreciationAmortisationImpairmentExpense', ['depreciation'], true),
    line('Other charges', 'OtherOperatingExpensesFormat2', ['direct', 'distribution', 'overheads', 'interest_out'], true), line('Tax', 'TaxTaxCreditOnProfitOrLossOnOrdinaryActivities', ['tax', 'tax_later'], true),
    { label: profitWord(now.profit, then?.profit), tag: 'core:ProfitLoss', now: now.profit, before: then?.profit, as: 'total', always: true }]);
}
export function microBalance(s: Sheet): Html {
  const a = s.x.now.amounts, b = s.x.before?.amounts, now = totals(a), then = b && totals(b), net = (t: typeof now) => t.current - t.owedSoon;
  return s.table(false, [
    { label: 'Called up share capital not paid', tag: 'core:CalledUpShareCapitalNotPaidNotExpressedAsCurrentAsset', now: a.capital_unpaid ?? 0, before: b?.capital_unpaid },
    { label: 'Fixed assets', tag: 'core:FixedAssets', now: now.fixed, before: then?.fixed },
    { label: 'Current assets', tag: 'core:CurrentAssets', now: now.current - (a.prepayments ?? 0), before: then && then.current - (b?.prepayments ?? 0) },
    { label: 'Prepayments and accrued income', tag: 'core:PrepaymentsAccruedIncomeNotExpressedWithinCurrentAssetSubtotal', now: a.prepayments ?? 0, before: b?.prepayments },
    { label: 'Creditors: amounts falling due within one year', tag: 'core:Creditors', split: SOON, now: now.owedSoon, before: then?.owedSoon, less: true },
    { label: either(net(now), then && net(then), 'Net current assets', 'Net current liabilities'), tag: 'core:NetCurrentAssetsLiabilities', now: net(now), before: then && net(then), as: 'sum' },
    { label: 'Total assets less current liabilities', tag: 'core:TotalAssetsLessCurrentLiabilities', now: (a.capital_unpaid ?? 0) + now.fixed + net(now), before: then && (b?.capital_unpaid ?? 0) + then.fixed + net(then), as: 'sum' },
    { label: 'Creditors: amounts falling due after more than one year', tag: 'core:Creditors', split: LATER, now: now.owedLater, before: then?.owedLater, less: true },
    { label: 'Provisions for liabilities', tag: 'core:ProvisionsForLiabilitiesBalanceSheetSubtotal', now: now.provisions, before: then?.provisions, less: true },
    { label: 'Accruals and deferred income', tag: 'core:AccruedLiabilitiesNotExpressedWithinCreditorsSubtotal', now: a.accruals ?? 0, before: b?.accruals, less: true },
    { label: either(now.net, then?.net, 'Net assets', 'Net liabilities'), tag: 'core:NetAssetsLiabilities', now: now.net, before: then?.net, as: 'total', always: true },
    { label: 'Capital and reserves', tag: 'core:Equity', now: now.equity, before: then?.equity, as: 'total', always: true }]);
}
export function smallProfit(s: Sheet): Html {
  const a = s.x.now.amounts, b = s.x.before?.amounts, now = totals(a), then = b && totals(b), n = (h: keyof typeof a) => ({ now: a[h] ?? 0, before: b?.[h] }), direct = !!(now.direct || then?.direct);
  return s.table(true, [{ label: 'Turnover', tag: 'core:TurnoverRevenue', ...n('turnover') }, { label: 'Cost of sales', tag: 'core:CostSales', now: now.direct, before: then?.direct, less: true },
    direct && { label: `Gross ${profitWord(now.gross, then?.gross).toLowerCase()}`, tag: 'core:GrossProfitLoss', now: now.gross, before: then?.gross, as: 'sum' },
    { label: 'Distribution costs', tag: 'core:DistributionCosts', ...n('distribution'), less: true }, { label: 'Administrative expenses', tag: 'core:AdministrativeExpenses', now: now.admin, before: then?.admin, less: true },
    { label: 'Other operating income', tag: 'core:OtherOperatingIncomeFormat1', ...n('other_income') },
    { label: `Operating ${profitWord(now.operating, then?.operating).toLowerCase()}`, tag: 'core:OperatingProfitLoss', now: now.operating, before: then?.operating, as: 'sum' },
    { label: 'Interest receivable and similar income', tag: 'core:OtherInterestReceivableSimilarIncomeFinanceIncome', ...n('interest_in') }, { label: 'Interest payable and similar expenses', tag: 'core:InterestPayableSimilarChargesFinanceCosts', ...n('interest_out'), less: true },
    { label: `${profitWord(now.before, then?.before)} before taxation`, tag: 'core:ProfitLossOnOrdinaryActivitiesBeforeTax', now: now.before, before: then?.before, as: 'sum', always: true },
    { label: 'Tax on profit', tag: 'core:TaxTaxCreditOnProfitOrLossOnOrdinaryActivities', now: now.tax, before: then?.tax, less: true, note: 'tax' },
    { label: `${profitWord(now.profit, then?.profit)} for the financial ${s.span}`, tag: 'core:ProfitLoss', now: now.profit, before: then?.profit, as: 'total', always: true }], { notes: true });
}
export function smallBalance(s: Sheet): Html {
  const a = s.x.now.amounts, b = s.x.before?.amounts, now = totals(a), then = b && totals(b), n = (h: keyof typeof a) => ({ now: a[h] ?? 0, before: b?.[h] });
  // Accruals can be counted among the creditors, and in this layout they are, so the note about creditors shows them all together.
  const soon = (t: typeof now, x: typeof a) => t.owedSoon + (x.accruals ?? 0), net = (t: typeof now, x: typeof a) => t.current - soon(t, x);
  return s.table(false, [
    { label: 'Called up share capital not paid', tag: 'core:CalledUpShareCapitalNotPaidNotExpressedAsCurrentAsset', ...n('capital_unpaid') }, { label: 'Fixed assets', now: 0, as: 'title' },
    { label: 'Intangible assets', tag: 'core:IntangibleAssets', ...n('intangible'), note: 'intangible' }, { label: 'Tangible assets', tag: 'core:PropertyPlantEquipment', ...n('tangible'), note: 'tangible' }, { label: 'Investments', tag: 'core:InvestmentsFixedAssets', ...n('investments'), note: 'investments' },
    { label: 'Total fixed assets', tag: 'core:FixedAssets', now: now.fixed, before: then?.fixed, as: 'sum' }, { label: 'Current assets', now: 0, as: 'title' },
    { label: 'Stocks', tag: 'core:TotalInventories', ...n('stock') }, { label: 'Debtors', tag: 'core:Debtors', now: now.debtors, before: then?.debtors, note: 'debtors' }, { label: 'Cash at bank and in hand', tag: 'core:CashBankOnHand', ...n('cash') },
    { label: 'Total current assets', tag: 'core:CurrentAssets', now: now.current, before: then?.current, as: 'sum' },
    { label: 'Creditors: amounts falling due within one year', tag: 'core:Creditors', split: SOON, now: soon(now, a), before: then && soon(then, b!), less: true, note: 'soon' },
    { label: either(net(now, a), then && net(then, b!), 'Net current assets', 'Net current liabilities'), tag: 'core:NetCurrentAssetsLiabilities', now: net(now, a), before: then && net(then, b!), as: 'sum' },
    { label: 'Total assets less current liabilities', tag: 'core:TotalAssetsLessCurrentLiabilities', now: (a.capital_unpaid ?? 0) + now.fixed + net(now, a), before: then && (b!.capital_unpaid ?? 0) + then.fixed + net(then, b!), as: 'sum' },
    { label: 'Creditors: amounts falling due after more than one year', tag: 'core:Creditors', split: LATER, now: now.owedLater, before: then?.owedLater, less: true, note: 'later' },
    { label: 'Provisions for liabilities', tag: 'core:ProvisionsForLiabilitiesBalanceSheetSubtotal', now: now.provisions, before: then?.provisions, less: true, note: 'provisions' },
    { label: either(now.net, then?.net, 'Net assets', 'Net liabilities'), tag: 'core:NetAssetsLiabilities', now: now.net, before: then?.net, as: 'total', always: true }, { label: 'Capital and reserves', now: 0, as: 'title' },
    { label: 'Called up share capital', tag: 'core:Equity', split: reserve('ShareCapital'), ...n('share_capital'), note: 'shares' }, { label: 'Share premium account', tag: 'core:Equity', split: reserve('SharePremium'), ...n('share_premium') },
    { label: 'Revaluation reserve', tag: 'core:Equity', split: reserve('RevaluationReserve'), ...n('revaluation') }, { label: 'Other reserves', tag: 'core:Equity', split: reserve('OtherReservesSubtotal'), ...n('other_reserves') },
    { label: 'Profit and loss account', tag: 'core:Equity', split: reserve('RetainedEarningsAccumulatedLosses'), ...n('retained') },
    { label: 'Total capital and reserves', tag: 'core:Equity', now: now.equity, before: then?.equity, as: 'total', always: true }], { notes: true });
}
function report(s: Sheet): Html {
  const { officers, told } = s.x, given = told.small?.donations.filter((d) => d.amount) ?? [];
  return html`<div class="sheet">${head(s, 'Directors\' report')}<p>The directors present their report with the accounts of the company for the ${s.span} ended ${longDate(s.x.now.to)}.</p>
<h3>Directors</h3><p>The directors who held office during the ${s.span} were ${listed(officers.filter((o) => o.role === 'director').map((o) => o.name))}.</p>
${given.length > 0 && html`<h3>Political donations</h3><p>During the ${s.span} the company gave £${s.amount('direp:PoliticalDonations', sum(given, (d) => d.amount), s.year)} for political purposes: ${listed(given.map((d) => `£${d.amount.toLocaleString('en-GB')} to ${d.to}`))}.</p>`}
<p>${s.tags.text('direp:StatementThatDirectorsReportHasBeenPreparedInAccordanceWithProvisionsSmallCompaniesRegime', 'This report has been prepared in accordance with the special provisions of Part 15 of the Companies Act 2006 that apply to companies subject to the small companies regime.', s.year)}</p>${signature(s, 'report')}</div>`;
}

const STYLE = `
@page { size: A4; margin: 20mm }
body { margin: 0; color: #000; background: #fff; font-family: Arial, Helvetica, sans-serif; font-size: 10.5pt; line-height: 1.4 }
.sheet { max-width: 170mm; margin: 0 auto; page-break-after: always }
.sheet.last { page-break-after: auto }
.cover { text-align: center; padding-top: 60mm }
h1 { font-size: 20pt; line-height: 1.25; margin: 14pt 0 }
h2 { font-size: 14pt; margin: 2pt 0 4pt }
h3 { font-size: 11pt; margin: 14pt 0 3pt; page-break-after: avoid }
p { margin: 0 0 6pt }
.title { font-size: 14pt }
.head { border-bottom: 1pt solid #000; margin-bottom: 12pt }
.draft { font-weight: bold; border: 1pt solid #000; padding: 3pt 6pt; display: inline-block }
table { width: 100%; border-collapse: collapse; margin: 0 0 8pt; font-size: 10.5pt; line-height: 1.4; page-break-inside: avoid }
td, th { padding: 2pt 0 2pt 10pt; text-align: right; vertical-align: bottom; font-weight: normal }
td.n { white-space: nowrap }
td.what, th.what { padding-left: 0; text-align: left }
td.note, th.note { width: 28pt; text-align: center }
th.n { width: 78pt; font-weight: bold }
.grid th.n { width: auto }
tr.sum td.n { border-top: 0.75pt solid #000 }
tr.total td { font-weight: bold }
tr.total td.n { border-top: 0.75pt solid #000; border-bottom: 2.25pt double #000 }
tr.title td { font-weight: bold; padding-top: 8pt }
.facts th { width: 45mm; font-weight: bold; vertical-align: top; padding: 4pt 8pt 4pt 0 }
.facts td { vertical-align: top; padding: 4pt 0 }
.statements { margin-top: 12pt }
.signature { margin-top: 14pt; page-break-inside: avoid }
.notes { margin-top: 18pt }
.line { border-bottom: 0.75pt solid #000; width: 70mm; height: 12mm }
`;

/** The accounts as one page of XHTML, which is what is read, printed, signed and filed. */
export function accountsPage(x: AccountsIn, copy: Copy): string {
  const s = new Sheet(x, copy), { framework, told, now, before } = x, t = s.tags, micro = framework === 'micro';
  const traded = [totals(now.amounts), before && totals(before.amounts)].some((v) => v && (v.gross || v.admin || v.before || v.tax)), without = !traded || (copy === 'public' && !told.show_profit);
  const notes = micro ? sharedNotes(s) : smallNotes(s, sharedNotes(s));
  s.notes.push(...notes.filter((n) => !(n.profit && without)));
  const at = html`As at ${t.date('bus:BalanceSheetDate', now.to, s.end)}`, during = html`For the ${s.span} ended ${longDate(now.to)}`;
  const written = s.notes.map((n, i) => html`<h3>${micro ? '' : `${i + 1}. `}${n.title}</h3>${n.body}`);
  const body = html`${cover(s)}${information(s)}${!micro && copy === 'members' && report(s)}${!without && html`<div class="sheet">${head(s, 'Profit and loss account', during)}${micro ? microProfit(s) : smallProfit(s)}</div>`}
<div class="sheet${micro && ' last'}">${head(s, 'Balance sheet', at)}${micro ? microBalance(s) : smallBalance(s)}${statements(s, without && traded)}${micro && s.notes.length > 0 && html`<h2 class="notes">Notes</h2>${written}`}</div>${!micro && html`<div class="sheet last">${head(s, 'Notes to the accounts')}${written}</div>`}`;
  const is = (name: string, member: string | null, dimension = `${name}Dimension`) => t.hide(`bus:${name}`, null, s.year, member ? { [`bus:${dimension}`]: `bus:${member}` } : undefined);
  t.hide('bus:EntityDormantTruefalse', told.dormant, s.year); is('EntityTradingStatus', { yes: null, stopped: 'EntityNoLongerTradingButTradedInPast', never: 'EntityHasNeverTraded' }[told.trading]);
  is('AccountingStandardsApplied', micro ? 'Micro-entities' : 'SmallEntities', 'AccountingStandardsDimension'); is('AccountsStatusAuditedOrUnaudited', 'AuditExempt-NoAccountantsReport', 'AccountsStatusDimension');
  is('AccountsType', copy === 'public' && (without && traded || !micro) ? 'FilletedAccounts' : 'FullAccounts');
  t.hide('bus:NameProductionSoftware', PRODUCT, s.year); t.hide('bus:VersionProductionSoftware', VERSION, s.year);
  return t.page({ title: `${x.company.name} ${DASH} Accounts`, style: STYLE, body });
}
