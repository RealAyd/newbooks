import { PRODUCT, VERSION } from '../connect/hmrc';
import { type Item, payBy, PLANT, type Pool, type Row, rule, type Worked } from './computation';
import { type Bit, DASH, figures, type Html, html, PAPER, Tags, type When } from './ixbrl';
import { CT_RATES, LOAN_RATES, partOfYear, WDA_RATES } from './rates';
import { addDays, type Day, daysBetween } from '@/lib/dates';
import { sum } from '@/lib/money';
import { listed } from '@/lib/words';

// The tax computation as a page: what is read before the return is declared, and what HMRC gets with it. Sections 1 and 2 keep the order and
// the words of HMRC's "Prescription of Computations" (November 2025), which is why they don't sound like the rest of NewBooks.

/**
 * HMRC's own dictionary for computations. It can't be downloaded at the moment, so its address isn't known here, and a real return can't be
 * sent until it is. tests/ct/README.md says what to check before filling this in.
 */
export const CT_DICTIONARY: { entry: string; names: { ct: string } } | null = null;
/** Stands in for it on drafts and in the demonstration. It leads nowhere, so nobody could take the page for one that HMRC would accept. */
const NONE = { entry: 'https://practice.invalid/computation.xsd', names: { ct: 'https://practice.invalid/computation' } };

export interface WorkingsIn { company: { name: string; number: string }; utr: string; worked: Worked; /** Anything the company wants HMRC to know. */ note: string; draft: boolean }

const whole = (n: number): string => (n < 0 ? `(${(-n).toLocaleString('en-GB')})` : (n || 0).toLocaleString('en-GB'));
/** Pence, printed as pounds and pence. */
const exact = (p: number): string => (Math.abs(p) / 100).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).replace(/^(.*)$/, p < 0 ? '($1)' : '$1');
const percent = (rate: number): string => `${rate / 100}%`;
interface Line { label: Bit; value: Bit; as?: 'sum' | 'total' }
type Lines = (Line | false | null | undefined)[];
const table = (lines: Lines, head: Bit = '£'): Html => html`<table><tr><th class="what"></th><th class="n">${head}</th></tr>${lines.filter((l): l is Line => !!l).map((l) => html`<tr${l.as ? html` class="${l.as}"` : ''}><td class="what">${l.label}</td><td class="n">${l.value}</td></tr>`)}</table>`;
const grid = (heads: Bit[], rows: Bit[][], sums: number[] = []): Html => html`<table class="grid"><tr>${heads.map((h, i) => html`<th class="${i ? 'n' : 'what'}">${h}</th>`)}</tr>${rows.map((r, k) => html`<tr${sums.includes(k) ? html` class="sum"` : ''}>${r.map((c, i) => html`<td class="${i ? 'n' : 'what'}">${c}</td>`)}</tr>`)}</table>`;

const PARTS = { 2: 'Accounting Non-Taxable Income Deducted', 3: 'Accounting Disallowable Expenditure Addback', 4: 'Accounting Taxable Income Addback', 5: 'Accounting Allowable Expenditure Deducted' } as const;

export function workingsPage(x: WorkingsIn): string {
  const w = x.worked, t = new Tags({ company: x.company.number, ...(CT_DICTIONARY ?? NONE), draft: x.draft }), during: When = { from: w.from, to: w.to }, end: When = { to: w.to }, start: When = { to: addDays(w.from, -1) };
  const tagged = (tag: string | undefined, n: number, when = during, less = false): Bit => (tag ? t.money(`ct:${tag}`, n, when, { less }) : whole(less ? -n : n)), parts = (n: number) => w.rows.filter((r) => rule(r.kind).part === n), total = (n: number) => sum(parts(n), (r) => r.amount);
  const long = w.share !== null, days = daysBetween(w.from, w.to) + 1, p = w.plant, head = (title: string) => html`<div class="head">${x.draft && html`<p class="draft">Draft</p>`}<p>${x.company.name}</p><h2>${title}</h2><p>Accounting period ${figures(w.from)} to ${figures(w.to)}</p></div>`;

  // Section 1 ------------------------------------------------------------------------------------
  const items = (title: string, list: Item[]) => html`<h3>${title}</h3>${table([...list.map((i) => ({ label: i.why ? html`${i.label}: ${i.why}` : i.label, value: whole(i.amount) })), list.length > 1 && { label: 'Total', value: whole(sum(list, (i) => i.amount)), as: 'sum' as const }])}`;
  const part = (n: 2 | 3 | 4 | 5): Html | false => {
    const rows = parts(n), detail = (r: Row) => r.items.length > 1 || rule(r.kind).list;
    return rows.length > 0 && html`<h3>Part ${n} ${PARTS[n]}</h3>${table([...rows.map((r) => ({ label: rule(r.kind).line, value: tagged(rule(r.kind).tag, r.amount) })), { label: 'Subtotal', value: whole(total(n)), as: 'sum' }])}${rows.filter(detail).map((r) => items(`Breakdown: ${rule(r.kind).line}`, r.items))}`;
  };
  const summary = table([
    { label: 'Profit/(loss) before tax per statutory accounts', value: tagged('ProfitLossPerAccounts', w.before, { from: w.accounts.from, to: w.accounts.to }) },
    ...([2, 3, 4, 5] as const).map((n) => parts(n).length > 0 && { label: `${PARTS[n]} Total`, value: whole(total(n)) }),
    { label: 'Revised Figure Before Tax', value: tagged('AdjustedProfitOrLossBeforeAccountingPeriodAdjustments', w.revised), as: 'sum' as const },
    long && { label: 'Time apportionment figure', value: whole(w.share!) },
    p.charges > 0 && { label: 'Non-accounting Taxable Income Additions Total', value: whole(p.charges) }, p.total > 0 && { label: 'Non-accounting Allowable Expenditure Deducted Total', value: whole(p.total) },
    { label: 'Adjusted Profit/(Loss)', value: w.adjusted < 0 ? tagged('AdjustedLossOfPeriod', w.loss, during, true) : tagged('AdjustedProfitForThePeriod', w.adjusted), as: 'total' },
  ]);
  const adjustments = html`<div class="sheet">${head('Section 1: Accounts Adjustments')}<h3>Part 1 Summary</h3>${summary}${long && html`<p>The accounts cover ${daysBetween(w.accounts.from, w.accounts.to) + 1} days, from ${figures(w.accounts.from)} to ${figures(w.accounts.to)}. The trading result is shared out by days, and ${days} of them fall in this accounting period.${w.from === w.accounts.from ? '' : ' What the first accounting period didn\'t take belongs to this one.'} Interest, rent, dividends and donations are given to the period that they fell in.</p>`}
${part(2)}${part(3)}${part(4)}${part(5)}${p.charges > 0 && html`<h3>Part 6 Non-Accounting Taxable Income Additions</h3>${table([{ label: 'Total balancing charges from capital allowances', value: tagged('TotalBalancingCharges', p.charges) }, { label: 'Subtotal', value: whole(p.charges), as: 'sum' }])}`}${p.total > 0 && html`<h3>Part 7 Non-Accounting Allowable Expenditure Deducted</h3>${table([{ label: 'Total Capital Allowances', value: tagged('TotalCapitalAllowances', p.total) }, { label: 'Subtotal', value: whole(p.total), as: 'sum' }])}`}</div>`;

  // Section 2 ------------------------------------------------------------------------------------
  const [n, of] = partOfYear(w.from, w.to), short = n < of ? `${n}/${of}` : '', used = (q: Pool) => !!(q.start || q.cars || q.bought || q.sold);
  const claimed = p.bought.filter((b) => PLANT[b.plant].pool), nothing = p.bought.filter((b) => !PLANT[b.plant].pool);
  const share = `The annual investment allowance is £1,000,000 for a year${short && `, so ${short} of that for this period, rounded up`}${p.limit !== p.full ? ', less what companies under the same control have claimed' : ''}. £${whole(p.special.aia)} of it is claimed in the special rate pool and £${whole(p.main.aia)} in the main pool.`;
  const rates = (q: Pool, usual: number, special: boolean) => (special ? '' : q.rate === usual ? '' : mixed(w.from, w.to, q.rate)) + (short && !q.small ? `${special || q.rate === usual ? '' : ' '}The period is shorter than a year, so ${short} of a year's allowance is claimed.` : '');
  const pool = (q: Pool, special: boolean): Html => {
    const T = special ? 'SpecialRatePool' : 'MainPool', added = q.cars + q.bought, note = rates(q, special ? 600 : 1800, special), cars = special && q.cars > 0;
    return html`<h3>${t.text(`ct:${special ? 'SpecialRatePoolHeading' : 'PlantAndMachineryMainPoolHeading'}`, special ? 'Special Rate pool' : 'Main pool', during)}</h3>${table([
      { label: 'Unrelieved Qualifying Expenditure brought forward', value: tagged(`${T}WrittenDownValue`, q.start, start) },
      ...(special ? [q.bought > 0 && { label: 'Special rate expenditure on integral features, long-life assets, thermal insulation and solar panels', value: whole(q.bought) }, cars && { label: 'Special rate expenditure on a car that is not a main rate car', value: tagged('SpecialRatePoolExpenditureOnACarThatIsNotAMainRateCar', q.cars) }, { label: 'Total special rate expenditure', value: tagged('SpecialRatePoolTotalSpecialRateExpenditure', added) }]
        : [{ label: 'Qualifying Expenditure added to the pool', value: tagged('MainPoolExpenditureQualifyingForWritingDownAllowance', added) }]),
      { label: 'AQE', value: whole(q.start + added), as: 'sum' },
      ...(q.bought ? [{ label: 'Additions qualifying for AIA', value: tagged(`${T}ExpenditureQualifyingForAnnualInvestmentAllowance`, q.bought) }, { label: 'AIA limit', value: whole(p.limit) }, { label: 'AIA claimed', value: tagged(`${T}AnnualInvestmentAllowance`, q.aia) }, { label: 'AQE less AIA', value: whole(q.start + added - q.aia) }] : []),
      { label: 'Total disposal receipts (TDR)', value: tagged(`${T}TotalDisposalReceipts`, q.sold) }, { label: 'Balance of qualifying expenditure', value: whole(q.balance), as: 'sum' },
      q.small && { label: 'Small Pools Allowance', value: whole(q.written) }, !q.small && { label: 'WDA %', value: percent(q.rate) }, !q.small && { label: 'WDA available', value: whole(q.written) },
      { label: 'WDA claimed', value: tagged(special ? 'SpecialRatePoolWritingDownAllowance' : 'MainPoolWritingDownAllowances', q.written) }, { label: 'Balancing charge', value: tagged(special ? 'SpecialRatePoolBalancingCharge' : 'MainPoolBalancingCharges', q.charge) },
      { label: 'Unrelieved Qualifying Expenditure carried forward', value: tagged(`${T}WrittenDownValue`, q.end, end), as: 'sum' },
      { label: `Total of FYA and WDA claimed in respect of the ${special ? 'special rate' : 'main'} pool`, value: special ? whole(q.written) : tagged('MainPoolTotalFYAAndWDA', q.written + p.zero) }, { label: `Total capital allowances in respect of the ${special ? 'special rate' : 'main'} pool`, value: tagged(`${T}TotalAllowances`, q.written + q.aia + (special ? 0 : p.zero)), as: 'total' },
    ])}${q.bought > 0 && html`<p>${share}</p>`}${note && html`<p>${note}</p>`}${q.small && html`<p>What was left in the pool is no more than £1,000${short && ` x ${short}`}, so all of it is written off.</p>`}`;
  };
  const plant = (p.total > 0 || p.charges > 0 || used(p.main) || used(p.special) || p.bought.length > 0) && html`<div class="sheet">${head('Section 2: Capital Allowances')}<h3>Part 1 Summary</h3>${table([{ label: 'Total Plant and Machinery Allowances', value: whole(p.total) }, { label: 'Total Capital Allowances', value: tagged('TotalCapitalAllowances', p.total), as: 'total' }])}${p.charges > 0 && table([{ label: 'Total Plant and Machinery Balancing Charges', value: whole(p.charges) }, { label: 'Total Balancing Charges', value: tagged('TotalBalancingCharges', p.charges), as: 'total' }])}
${p.zero > 0 && html`<h3>First-year Allowances</h3>${grid(['Type of FYA claimed', html`Qualifying expenditure<br/>£`, html`Rate of FYA<br/>%`, html`Capital allowances<br/>£`, html`Balance to be pooled in a subsequent year<br/>£`], [['Zero-emission cars', tagged('MainPoolCarsWithLowCO2EmissionsFirstYearExpenditure', p.zero), '100', tagged('MainPoolFYAForCarsWithLowCO2Emissions', p.zero), '0'], ['Total expenditure on which FYA claimed', tagged('MainPoolTotalExpenditureQualifyingForFYA', p.zero), '', '', ''], ['Total FYA claimed', '', '', tagged('MainPoolTotalFirstYearAllowances', p.zero), '']], [1])}`}
${(used(p.main) || p.zero > 0) && pool(p.main, false)}${used(p.special) && pool(p.special, true)}
${p.bought.length > 0 && html`<h3>Additions Analysis</h3>${grid(['Asset description', html`Bought<br/>on`, html`Qualifying expenditure<br/>£`, html`Annual Investment Allowance<br/>£`, html`Added to main pool<br/>£`, html`Added to special rate pool<br/>£`, html`FYAs for cars with zero CO2 emissions<br/>£`], [
    ...claimed.map((b) => { const to = PLANT[b.plant].pool, rest = b.cost - b.aia - b.all; return [b.name, figures(b.on), whole(b.cost), whole(b.aia), whole(to === 'main' ? rest : 0), whole(to === 'special' ? rest : 0), whole(b.all)]; }),
    ['Total', '', whole(sum(claimed, (b) => b.cost)), whole(p.aia), whole(p.main.cars + p.main.bought - p.main.aia), whole(p.special.cars + p.special.bought - p.special.aia), whole(p.zero)]], [claimed.length])}${nothing.length > 0 && html`<p>Nothing is claimed on ${listed(nothing.map((b) => `${b.name} (£${whole(b.cost)})`))}.</p>`}`}
${p.sold.length > 0 && html`<h3>Disposals</h3>${grid(['Asset description', html`Sold<br/>on`, html`Cost<br/>£`, html`Sold for<br/>£`, html`Disposal value<br/>£`, 'Pool'], p.sold.map((s) => [s.name, figures(s.on), whole(s.cost), whole(s.got), whole(PLANT[s.plant].pool ? Math.min(s.got, s.cost) : 0), PLANT[s.plant].pool === 'main' ? 'Main' : PLANT[s.plant].pool === 'special' ? 'Special rate' : 'None']))}`}</div>`;

  // Everything after that is ours to set out -----------------------------------------------------
  const o = w.outside, list = (less: boolean) => (i: Item) => ({ label: i.label, value: whole(less ? -i.amount : i.amount) }), some = (...k: (keyof typeof o)[]) => k.some((q) => o[q].length > 0);
  const income = some('interest', 'loan_cost', 'rent', 'rent_cost', 'dividends'), other = (income || some('gifts')) && html`<div class="sheet">${head(`Section 3: ${income ? `Income outside the trade${some('gifts') ? ', and donations' : ''}` : 'Donations'}`)}
${some('interest', 'loan_cost') && html`<h3>Non-trading loan relationships</h3>${table([...o.interest.map(list(false)), ...o.loan_cost.map(list(true)), { label: w.deficit ? 'Net deficit' : 'Net profit', value: whole(w.interest - w.deficit), as: 'total' }])}`}
${some('rent', 'rent_cost') && html`<h3>UK property business</h3>${table([...o.rent.map(list(false)), ...o.rent_cost.map(list(true)), { label: 'Profit from letting property', value: whole(sum(o.rent, (i) => i.amount) - sum(o.rent_cost, (i) => i.amount)), as: 'total' }])}`}
${some('dividends') && html`<h3>Exempt dividends received</h3>${table([...o.dividends.map(list(false)), { label: 'Counted towards the limits for marginal relief, but not taxed', value: whole(w.exempt), as: 'total' }])}`}
${some('gifts') && html`<h3>Qualifying charitable donations</h3>${table([...o.gifts.map(list(false)), { label: 'Paid in the period', value: whole(w.gifts), as: 'sum' }, { label: 'Deducted from total profits', value: whole(w.gifts_used), as: 'total' }])}<p>All of them were gifts of money to UK charities.${w.gifts > w.gifts_used ? ' The rest is more than the profits and can\'t be carried forward.' : ''}</p>`}</div>`;
  const lost = (w.losses.early > 0 || w.losses.later > 0 || w.loss > 0) && html`<h3>Trading losses</h3>${grid(['', html`From before 1 April 2017<br/>£`, html`From 1 April 2017<br/>£`], [
    ['Brought forward', whole(w.losses.early), whole(w.losses.later)], ['Set against profits of this trade', whole(-w.early_used), '0'], ['Set against total profits of this period', '0', whole(-w.later_used)], ['Loss of this period', '0', whole(w.loss)], ['Of which set against other profits of this period', '0', whole(-w.loss_used)], ['Carried forward', whole(w.left.losses.early), whole(w.left.losses.later)]], [5])}${(w.losses.early > 0 || w.losses.later > 0) && html`<p>The deductions allowance for the period is £${whole(w.allowance)}${short && `, which is ${short} of £5,000,000`}. £${whole(w.early_used + w.later_used)} of it is used.</p>`}`;
  const chargeable = html`<h3>Profits chargeable to corporation tax</h3>${table([
    { label: 'Trading profits', value: whole(w.trading) }, w.early_used > 0 && { label: 'Trading losses brought forward, set against trading profits', value: whole(-w.early_used) }, w.interest > 0 && { label: 'Non-trading loan relationships', value: whole(w.interest) }, w.rent > 0 && { label: 'Property business income', value: whole(w.rent) },
    { label: 'Profits before other deductions', value: whole(w.income), as: 'sum' as const }, w.deficit_used > 0 && { label: 'Non-trading deficit on loan relationships', value: whole(-w.deficit_used) }, w.loss_used > 0 && { label: 'Trading loss of this period', value: whole(-w.loss_used) }, w.later_used > 0 && { label: 'Trading losses brought forward, set against total profits', value: whole(-w.later_used) },
    w.gifts_used > 0 && { label: 'Profits before qualifying donations', value: whole(w.before_gifts), as: 'sum' }, w.gifts_used > 0 && { label: 'Qualifying donations', value: whole(-w.gifts_used) }, { label: 'Profits chargeable to corporation tax', value: whole(w.profit), as: 'total' }])}`;
  const all = w.profit + w.exempt, relief = w.years.filter((y) => y.relief > 0), rateOf = (y: number) => CT_RATES.filter((r) => r.from <= `${y}-04-01`).at(-1) ?? CT_RATES[0], limit = (pence: number, y: Worked['years'][number]) => `£${(pence / 100).toLocaleString('en-GB')} x ${y.days}/${days === 366 ? 366 : 365}${w.associated ? ` / ${w.associated + 1}` : ''}`;
  const tax = html`<h3>Corporation tax</h3>${grid(['Financial year', 'Days', html`Profit<br/>£`, 'Rate', html`Tax<br/>£`], [...w.years.map((y) => [`${y.year}, from ${figures(later(`${y.year}-04-01`, w.from))} to ${figures(sooner(`${y.year + 1}-03-31`, w.to))}`, String(y.days), whole(y.profit), percent(y.rate), exact(y.tax)]), ['Corporation tax', String(days), whole(w.profit), '', exact(w.tax)]], [w.years.length])}
${relief.length > 0 && html`<h3>Marginal relief</h3>${grid(['Financial year', html`Lower limit<br/>£`, html`Upper limit<br/>£`, html`Profits with exempt dividends<br/>£`, html`Taxable profits<br/>£`, html`Marginal relief<br/>£`], [...relief.map((y) => [String(y.year), whole(y.lower), whole(y.upper), whole(Math.round((all * y.days) / days)), whole(y.profit), exact(y.relief)]), ['Marginal relief', '', '', '', '', exact(w.relief)]], [relief.length])}
${relief.map((y) => { const r = rateOf(y.year); return html`<p>${y.year}: ${r.fraction[0]}/${r.fraction[1]} x (upper limit less profits with exempt dividends) x taxable profits / profits with exempt dividends. The lower limit is ${limit(r.lower, y)} and the upper limit ${limit(r.upper, y)}. The relief is worked out before any of these are rounded.</p>`; })}`}${w.years.every((y) => y.band === 'small') && w.profit > 0 && html`<p>The company's profits${w.exempt > 0 ? ', with exempt dividends,' : ''} are within the lower limit of £${whole(sum(w.years, (y) => y.lower))}, so the small profits rate applies.</p>`}${
    w.associated > 0 && html`<p>The limits are divided by ${w.associated + 1}, because the company has ${w.associated} associated ${w.associated === 1 ? 'company' : 'companies'}.</p>`}`;
  const l = w.loans, loans = l.lent.length > 0 && html`<h3>Loans to participators</h3>${grid(['', html`Lent in the period and still owed at its end<br/>£`, html`Of which lent before 06/04/2026<br/>£`, html`Repaid or released by ${figures(addDays(payBy(w.to), -1))}<br/>£`], [...l.lent.map((i) => [i.name, whole(i.owed), whole(i.early), whole(Math.min(i.owed, sum(i.back.filter((b) => b.on > w.to && b.on < payBy(w.to)), (b) => b.amount)))]), ['Total', whole(l.total), whole(sum(l.lent, (i) => i.early)), whole(l.back)]], [l.lent.length])}
${table([{ label: `Tax at ${percent(LOAN_RATES[0].rate)} on what was lent before 6 April 2026, and ${percent(LOAN_RATES[1].rate)} on the rest`, value: exact(l.tax) }, l.relief > 0 && { label: 'Less relief for what was repaid or released before the tax was due', value: exact(-l.relief) }, { label: 'Tax on loans to participators', value: exact(l.due), as: 'total' }])}`;
  const payable = html`<h3>Tax payable</h3>${table([{ label: 'Corporation tax', value: exact(w.tax) }, w.relief > 0 && { label: 'Marginal relief', value: exact(-w.relief) }, l.due > 0 && { label: 'Tax on loans to participators', value: exact(l.due) }, { label: 'Tax payable', value: exact(w.payable), as: 'sum' as const }, w.paid > 0 && { label: 'Already paid', value: exact(-w.paid) }, { label: w.back ? 'Overpaid' : 'Still to pay', value: exact(w.back || w.owed), as: 'total' }])}<p>Corporation tax for the period is due by ${figures(payBy(w.to))}.</p>`;

  const facts: [string, Bit][] = [
    ['Company', t.text('ct:CompanyName', x.company.name, during)], ['Company number', x.company.number], ['Unique taxpayer reference', t.text('ct:TaxReference', x.utr, during)],
    ['Period of account', html`${t.dateInFigures('ct:PeriodOfAccountStartDate', w.accounts.from, during)} to ${t.dateInFigures('ct:PeriodOfAccountEndDate', w.accounts.to, during)}`], ['Accounting period', html`${t.dateInFigures('ct:StartOfPeriodCoveredByReturn', w.from, during)} to ${t.dateInFigures('ct:EndOfPeriodCoveredByReturn', w.to, during)}`],
    ['Profits chargeable', `£${whole(w.profit)}`], ['Tax payable', `£${exact(w.payable)}`], ['Prepared with', `${PRODUCT} ${VERSION}`],
  ];
  const front = html`<div class="sheet"><div class="head">${x.draft && html`<p class="draft">Draft. This computation isn't part of a finished return yet.</p>`}<p>${x.company.name}</p><h2>Corporation tax computation</h2></div><table class="facts">${facts.map(([k, v]) => html`<tr><th class="what">${k}</th><td class="what">${v}</td></tr>`)}</table>${x.note && html`<h3>Notes from the company</h3>${x.note.split(/\n+/).filter(Boolean).map((line) => html`<p>${line}</p>`)}`}</div>`;
  const body = html`${front}
${adjustments}
${plant || ''}
${other || ''}
<div class="sheet last">${head(`Section ${other ? 4 : 3}: Losses, profits and tax`)}${lost}${chargeable}${tax}${loans}${payable}</div>`;
  return t.page({ title: `${x.company.name} ${DASH} Computation`, style: PAPER, body });
}

const later = (a: Day, b: Day): Day => (a > b ? a : b), sooner = (a: Day, b: Day): Day => (a < b ? a : b);
/** How a rate that changed part-way through the period was worked out. */
function mixed(from: Day, to: Day, rate: number): string {
  const now = WDA_RATES.filter((r) => r.from <= from).at(-1) ?? WDA_RATES[0], next = WDA_RATES.find((r) => r.from > from && r.from <= to);
  if (!next) return `The main rate is ${percent(rate)} for periods that begin on or after ${figures(now.from)}.`;
  const before = daysBetween(from, next.from), days = daysBetween(from, to) + 1;
  return `The main rate went from ${percent(now.rate)} to ${percent(next.rate)} on ${figures(next.from)}. (${before} x ${percent(now.rate)} + ${days - before} x ${percent(next.rate)}) / ${days} days is ${percent(rate)}, rounded up to two decimals.`;
}
