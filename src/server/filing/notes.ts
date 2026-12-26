import { longDate } from '@/lib/dates';
import { sum } from '@/lib/money';
import { full } from '@/lib/words';
import { either, LATER, type Line, type Note, reserve, type Sheet, type Small, SOON, type TaxNote } from './accounts';
import { type AssetClass, totals } from './figures';
import { type Bit, html, type Html, type Split } from './ixbrl';

/** The dictionary's own kinds of equipment. Each can be used once in a set of accounts, so a second one of the same kind isn't given a name. */
const KINDS: [RegExp, string][] = [[/leasehold|improvement/i, 'LeaseholdImprovements'], [/computer|laptop|\bit\b|server/i, 'ComputerEquipment'], [/furnitur|fitting|fixture/i, 'FurnitureFittings'], [/office/i, 'OfficeEquipment'],
  [/motor|vehicle|\bcars?\b|\bvans?\b/i, 'MotorVehicles'], [/plant|machin|oven/i, 'PlantMachinery'], [/tool|equipment/i, 'ToolsEquipment'], [/land|building|property|freehold/i, 'LandBuildings']];
const MOST = 4;

const added = (xs: AssetClass[], part: 'cost' | 'used', of: keyof AssetClass['cost']) => sum(xs, (a) => a[part][of]);
/** What was there, what came, what went and what is left, for each kind of thing the company owns. */
function movements(s: Sheet, all: AssetClass[], tags: { cost: string; added: string; gone: string; used: string; charge: string; back: string; net: string; split: string | null }, words: { used: string; charge: string }): Html {
  // A page is only so wide. The law asks for the totals, so the smaller kinds can share a column.
  const big = [...all].sort((a, b) => Math.max(b.cost.start, b.cost.end) - Math.max(a.cost.start, a.cost.end)).slice(0, all.length > MOST + 1 ? MOST : MOST + 1), taken = new Set<string>();
  const columns: { name: string; of: AssetClass[]; split?: Split; untagged?: boolean }[] = all.filter((a) => big.includes(a)).map((a) => {
    const kind = tags.split && KINDS.find(([p]) => p.test(a.name))?.[1], use = kind && !taken.has(kind) ? kind : null;
    if (use) taken.add(use);
    return { name: a.name, of: [a], ...(use ? { split: { [`core:${tags.split}`]: `core:${use}` } } : { untagged: true }) };
  });
  if (all.length > big.length) columns.push({ name: 'Other', of: all.filter((a) => !big.includes(a)), untagged: true });
  if (columns.length > 1) columns.push({ name: 'Total', of: all }); else columns[0] = { name: columns[0].name, of: all };
  const row = (label: string, tag: string, value: (c: AssetClass[]) => number, when = s.end, less = false): Bit[] => [label, ...columns.map((c) => s.amount(c.untagged ? undefined : tag, value(c.of), when, { split: c.split, less }))];
  const first = longDate(s.x.now.from), end = longDate(s.x.now.to), used = all.some((a) => a.used.start || a.used.added || a.used.end), blank = columns.map(() => '');
  const rows = [[html`<b>Cost</b>`, ...blank], row(`At ${first}`, tags.cost, (c) => added(c, 'cost', 'start'), s.start), row('Additions', tags.added, (c) => added(c, 'cost', 'added'), s.year), row('Disposals', tags.gone, (c) => added(c, 'cost', 'gone'), s.year, true), row(`At ${end}`, tags.cost, (c) => added(c, 'cost', 'end')),
    ...(used ? [[html`<b>${words.used}</b>`, ...blank], row(`At ${first}`, tags.used, (c) => added(c, 'used', 'start'), s.start), row(words.charge, tags.charge, (c) => added(c, 'used', 'added'), s.year), row('On disposals', tags.back, (c) => added(c, 'used', 'gone'), s.year, true), row(`At ${end}`, tags.used, (c) => added(c, 'used', 'end'))] : []),
    [html`<b>Carrying amount</b>`, ...blank], row(`At ${end}`, tags.net, (c) => added(c, 'cost', 'end') - added(c, 'used', 'end')), row(`At ${longDate(s.start.to)}`, tags.net, (c) => added(c, 'cost', 'start') - added(c, 'used', 'start'), s.start)];
  return s.grid(['', ...columns.map((c) => html`${c.name}<br/>£`)], rows, used ? [4, 9] : [4]);
}

/** The tax for the year, and why it isn't simply the profit times the rate. */
function taxNote(s: Sheet, now: TaxNote, before: TaxNote | null): Html {
  const line = (label: string, tag: string | undefined, of: (t: TaxNote) => number, o: Partial<Line> = {}): Line => ({ label, tag: tag && `core:${tag}`, now: of(now), before: before && of(before), ...o });
  const current = (t: TaxNote) => t.current + t.earlier, all = (t: TaxNote) => current(t) + t.deferred, a = totals(s.x.now.amounts), b = s.x.before && totals(s.x.before.amounts), names = [...new Set([...now.steps, ...(before?.steps ?? [])].map((x) => x.what))];
  const at = (t: TaxNote, profit: number) => Math.round((profit * t.rate) / 100), left = (t: TaxNote | null, profit: number) => (t ? all(t) - at(t, profit) - sum(t.steps, (x) => x.amount) : 0);
  return html`${s.table(true, [line('Corporation tax on the profit for the year', 'CurrentTaxForPeriod', (t) => t.current), line('Changes to the tax of earlier years', 'IncreaseDecreaseInCurrentTaxFromAdjustmentForPriorPeriods', (t) => t.earlier),
    !!(now.earlier || before?.earlier) && line('Total current tax', 'TotalCurrentTaxExpenseCredit', current, { as: 'sum' }), line('Deferred tax', 'TotalDeferredTaxExpenseCredit', (t) => t.deferred), line('Tax on profit', 'TaxTaxCreditOnProfitOrLossOnOrdinaryActivities', all, { as: 'total', always: true })], { years: !!before })}
<p>The tax differs from the profit multiplied by the ${before && before.rate !== now.rate ? html`rate of tax, which was ${s.tags.percent('core:ApplicableTaxRate', now.rate, s.year)} (${s.tags.percent('core:ApplicableTaxRate', before.rate, s.last!)} last year)` : html`${s.tags.percent('core:ApplicableTaxRate', now.rate, s.year)} rate of corporation tax`} for these reasons:</p>${
    s.table(true, [{ label: `${either(a.before, b?.before, 'Profit', 'Loss')} before taxation`, tag: 'core:ProfitLossOnOrdinaryActivitiesBeforeTax', now: a.before, before: b?.before, always: true },
      { label: 'Tax on that at the rate above', tag: 'core:TaxExpenseCreditApplicableTaxRate', now: at(now, a.before), before: before && at(before, b!.before), as: 'sum' },
      ...names.map((what): Line => { const of = (t: TaxNote | null) => sum(t?.steps.filter((x) => x.what === what) ?? [], (x) => x.amount), tag = now.steps.find((x) => x.what === what)?.tag; return { label: what, tag: tag && `core:${tag}`, now: of(now), before: before && of(before) }; }),
      { label: 'Other differences and rounding', now: left(now, a.before), before: left(before, b?.before ?? 0) },
      line('Tax on profit', 'TaxTaxCreditOnProfitOrLossOnOrdinaryActivities', all, { as: 'total', always: true })], { years: !!before })}`;
}

function policies(s: Sheet, m: Small): Html {
  const { now } = s.x, t = s.tags, p = m.policies, has = (h: 'stock' | 'deferred_tax') => !!(now.amounts[h] || s.x.before?.amounts[h]), lives = now.assets.filter((a) => a.kind !== 'investments' && m.lives[a.code]);
  const say = (title: string, tag: string, words: string, more: Bit = null) => words && html`<h3>${title}</h3><p>${t.text(`core:${tag}`, full(words), s.year)}</p>${more}`;
  return html`${say('Turnover', 'RevenueRecognitionPolicy', p.turnover)}${now.assets.length > 0 && say('Fixed assets', 'PropertyPlantEquipmentPolicy', p.assets, lives.length > 0 && s.grid(['', 'Expected to last'], lives.map((a) => [a.name, m.lives[a.code]])))}${has('stock') && say('Stocks', 'InventoriesPolicy', p.stock)}
${say('Debtors, creditors and loans', 'FinancialInstrumentsRecognitionMeasurementPolicy', 'Amounts due from customers and to suppliers are recorded at the amount of the invoice. An amount the company doesn\'t expect to collect is written off as a cost. Bank loans are recorded at the amount borrowed less what has been repaid, and interest is charged as it builds up')}${
    say('Other currencies', 'ForeignCurrencyTranslationOperationsPolicy', p.currency ?? '')}${say('Leases', 'LeasesPolicy', p.leases)}${say('Pensions', 'DefinedContributionPensionsPolicy', p.pensions)}${say('Tax', 'TaxPolicy', p.tax)}`;
}

/** The notes of a small company, in the order of the statements they explain. `shared` are the ones a micro-entity has too. */
export function smallNotes(s: Sheet, shared: Note[]): Note[] {
  const { now, before, told } = s.x, m = told.small!, t = s.tags, a = now.amounts, b = before?.amounts, out: Note[] = [], from = (...keys: string[]) => shared.filter((n) => keys.includes(n.key));
  const n = (h: keyof typeof a) => ({ now: a[h] ?? 0, before: b?.[h] }), any = (h: keyof typeof a) => !!(a[h] || b?.[h]), text = (key: string, title: string, tag: string, words: string, profit = false) => { if (words) out.push({ key, title, body: html`<p>${t.text(`core:${tag}`, full(words), s.year)}</p>`, profit }); };
  out.push({ key: 'basis', title: 'How these accounts are prepared', body: html`<p>${t.text('core:StatementComplianceWithApplicableReportingFramework', 'These accounts comply with FRS 102, The Financial Reporting Standard applicable in the UK and Republic of Ireland. Section 1A of that standard, which is for small entities, has been applied.', s.year)}</p>
<p>${t.text('core:GeneralDescriptionBasisMeasurementUsedInPreparingFinancialStatements', 'They are prepared on the historical cost basis.', s.year)} ${t.text('core:FunctionalPresentationCurrencyPolicy', 'They are in pounds sterling, which is the currency the company does its business in.', s.year)}</p>
<p>${t.text('core:DescriptionGoing-concernStatus', `The directors have considered whether the company can carry on trading, looking at least twelve months ahead from the date they approved these accounts. ${m.doubts ? 'The accounts are prepared on the going concern basis, but there is something readers should know' : 'They expect it to, so the accounts are prepared on the going concern basis'}.`, s.year)}${
    m.doubts && html` ${t.text('core:DescriptionWhyEntityNotGoing-concernOrUncertaintiesOverGoing-concernStatus', full(m.doubts), s.year)}`}</p>` });
  t.hide('core:FinancialStatementsArePreparedOnGoing-concernBasisTruefalse', true, s.year);
  out.push({ key: 'policies', title: 'Accounting policies', body: policies(s, m) }, ...from('people'));
  text('exceptional', 'Items of exceptional size or kind', 'ExceptionalItemsFree-textComment', m.exceptional, true);
  if (m.tax) out.push({ key: 'tax', title: 'Tax', body: taxNote(s, m.tax, m.tax_before), profit: true });
  if (now.dividends || before?.dividends) out.push({ key: 'dividends', title: 'Dividends', body: s.table(true, [{ label: 'Dividends declared and paid, or still to be paid', tag: 'core:DividendsPaidOnShares', now: now.dividends, before: before?.dividends }]) });
  const kind = (k: AssetClass['kind']) => now.assets.filter((x) => x.kind === k), ppe = { cost: 'core:PropertyPlantEquipmentGrossCost', added: 'core:TotalAdditionsIncludingFromBusinessCombinationsPropertyPlantEquipment', gone: 'core:DisposalsPropertyPlantEquipment', used: 'core:AccumulatedDepreciationImpairmentPropertyPlantEquipment', charge: 'core:IncreaseFromDepreciationChargeForYearPropertyPlantEquipment', back: 'core:DisposalsDecreaseInDepreciationImpairmentPropertyPlantEquipment', net: 'core:PropertyPlantEquipment', split: 'PropertyPlantEquipmentClassesDimension' };
  if (kind('intangible').length) out.push({ key: 'intangible', title: 'Intangible assets', body: movements(s, kind('intangible'), { cost: 'core:IntangibleAssetsGrossCost', added: 'core:TotalAdditionsIncludingFromBusinessCombinationsIntangibleAssets', gone: 'core:DisposalsIntangibleAssets', used: 'core:AccumulatedAmortisationImpairmentIntangibleAssets', charge: 'core:IncreaseFromAmortisationChargeForYearIntangibleAssets', back: 'core:DisposalsDecreaseInAmortisationImpairmentIntangibleAssets', net: 'core:IntangibleAssets', split: null }, { used: 'Amortisation', charge: `Charge for the ${s.span}` }) });
  if (kind('tangible').length) out.push({ key: 'tangible', title: 'Tangible fixed assets', body: movements(s, kind('tangible'), ppe, { used: 'Depreciation', charge: `Charge for the ${s.span}` }) });
  if (kind('investments').length) out.push({ key: 'investments', title: 'Investments', body: movements(s, kind('investments'), { cost: '', added: '', gone: '', used: '', charge: '', back: '', net: 'core:InvestmentsFixedAssets', split: null }, { used: 'Amounts written off', charge: `Written off in the ${s.span}` }) });
  if (any('trade_debtors') || any('other_debtors') || any('prepayments')) out.push({ key: 'debtors', title: 'Debtors', body: html`${s.table(false, [{ label: 'Trade debtors', tag: 'core:TradeDebtorsTradeReceivables', ...n('trade_debtors') }, { label: 'Prepayments and accrued income', tag: 'core:PrepaymentsAccruedIncome', ...n('prepayments') }, { label: 'Other debtors', tag: 'core:OtherDebtorsBalanceSheetSubtotal', ...n('other_debtors') },
    { label: 'Total', tag: 'core:Debtors', now: totals(a).debtors, before: b && totals(b).debtors, as: 'sum' }])}${m.late_debtors > 0 && html`<p>Of this, £${m.late_debtors.toLocaleString('en-GB')} is due after more than one year.</p>`}` });
  const secured = m.secured > 0 && html`<p>£${t.money('core:LiabilitiesSecuredByAssets', m.secured, s.end)} of what the company owes is secured: ${full(m.secured_on)}</p>`;
  if (['loans', 'trade_creditors', 'tax_due', 'accruals', 'other_creditors'].some((h) => any(h as keyof typeof a))) out.push({ key: 'soon', title: 'Creditors: amounts falling due within one year', body: html`${s.table(false, [{ label: 'Bank loans and overdrafts', tag: 'core:BankBorrowingsOverdrafts', split: SOON, ...n('loans') }, { label: 'Trade creditors', tag: 'core:TradeCreditorsTradePayables', split: SOON, ...n('trade_creditors') },
    { label: 'Taxation and social security', tag: 'core:TaxationSocialSecurityPayable', split: SOON, ...n('tax_due') }, { label: 'Accruals and deferred income', tag: 'core:AccruedLiabilitiesDeferredIncome', split: SOON, ...n('accruals') }, { label: 'Other creditors', tag: 'core:OtherCreditors', split: SOON, ...n('other_creditors') },
    { label: 'Total', tag: 'core:Creditors', split: SOON, now: totals(a).owedSoon + (a.accruals ?? 0), before: b && totals(b).owedSoon + (b.accruals ?? 0), as: 'sum' }])}${!any('loans_later') && !any('other_later') && secured}` });
  if (any('loans_later') || any('other_later')) out.push({ key: 'later', title: 'Creditors: amounts falling due after more than one year', body: html`${s.table(false, [{ label: 'Bank loans', tag: 'core:BankBorrowingsOverdrafts', split: LATER, ...n('loans_later') }, { label: 'Other creditors', tag: 'core:OtherCreditors', split: LATER, ...n('other_later') },
    { label: 'Total', tag: 'core:Creditors', split: LATER, now: totals(a).owedLater, before: b && totals(b).owedLater, as: 'sum' }])}${m.five_years > 0 && html`<p>Of this, £${m.five_years.toLocaleString('en-GB')} is due after more than five years.</p>`}${secured}` });
  if (any('deferred_tax') || any('provisions')) out.push({ key: 'provisions', title: 'Provisions for liabilities', body: html`${s.table(false, [{ label: 'Deferred tax', tag: 'core:TaxationIncludingDeferredTaxationBalanceSheetSubtotal', ...n('deferred_tax') }, { label: 'Other provisions', tag: 'core:OtherProvisionsBalanceSheetSubtotal', ...n('provisions') },
    { label: 'Total', tag: 'core:ProvisionsForLiabilitiesBalanceSheetSubtotal', now: totals(a).provisions, before: b && totals(b).provisions, as: 'sum' }])}${any('deferred_tax') && html`<p>The deferred tax is on equipment, where the tax allowances have run ahead of the depreciation.</p>`}` });
  if (m.shares.length) out.push({ key: 'shares', title: 'Share capital', body: html`<p>Allotted, called up and fully paid:</p>${s.grid(['', 'Number', html`£`], m.shares.map((x, i) => { const split = { 'bus:EntityShareClassesDimension': `bus:OrdinaryShareClass${i + 1}` }; return [t.text('bus:DescriptionShareType', x.kind, s.year, split), t.shares('core:NumberSharesIssuedFullyPaid', x.number, s.end, { split }), t.money('core:NominalValueAllottedShareCapital', x.nominal, s.year, { split })]; }))}` });
  const own = reserve('RetainedEarningsAccumulatedLosses'), profit = totals(a).profit, was = b && totals(b).profit;
  out.push({ key: 'retained', title: 'Profit and loss account in the balance sheet', profit: true, body: s.table(true, [{ label: `At the start of the ${s.span}`, now: now.opening, before: before?.opening }, { label: `${either(profit, was, 'Profit', 'Loss')} for the ${s.span}`, tag: 'core:ProfitLoss', split: own, now: profit, before: was },
    { label: 'Dividends', tag: 'core:DividendsPaid', split: own, now: now.dividends, before: before?.dividends, less: true }, { label: `At the end of the ${s.span}`, now: a.retained ?? 0, before: b?.retained, as: 'total', always: true }]) });
  out.push(...from('loans', 'commitments'));
  const l = m.short_leases;
  if (l.cost || l.within || l.between || l.after) out.push({ key: 'leases', title: 'Short leases, and leases of things of low value', body: html`<p>The company has left these out of the balance sheet, as FRS 102 allows. They cost £${l.cost.toLocaleString('en-GB')} in the ${s.span}. What it is still committed to pay for them:</p>${s.grid(['', '£'], ([['Within one year', l.within], ['After one year and within five', l.between], ['After more than five years', l.after]] as [string, number][]).filter(([, v]) => v).map(([k, v]) => [k, v.toLocaleString('en-GB')]))}` });
  if (m.related.length) out.push({ key: 'related', title: 'Related parties', body: t.text('core:DescriptionNatureTransactionsBalancesWithRelatedParties', html`${m.related.map((r) => html`<p>${full(r.who)} ${full(r.what)}${r.amount ? ` This came to £${r.amount.toLocaleString('en-GB')} in the ${s.span}.` : ''}${r.owed ? ` At the end of the ${s.span} ${r.owed > 0 ? 'the company owed them' : 'they owed the company'} £${Math.abs(r.owed).toLocaleString('en-GB')}.` : ''}${r.terms && ` ${full(r.terms)}`}</p>`)}`, s.year) });
  out.push(...from('elsewhere'));
  if (m.events) out.push({ key: 'events', title: `Events since the end of the ${s.span}`, body: html`<p>${t.text('core:DescriptionEventAfterReportingDate', full(m.events), s.year, { 'core:X-EventAfterReportingDateGroupingDimension': { of: 'core:XEventAfterReportingDateGroupingDimension.domain', n: 1 } })}</p>` });
  text('parent', 'Parent company', 'DescriptionRelationshipsBetweenEntityParentsIncludingAnyChanges', m.parent);
  return out;
}
