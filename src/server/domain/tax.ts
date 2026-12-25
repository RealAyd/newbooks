import { Ctx, UserError, inTx, need } from '../context';
import { audit, maybe, one } from '../core';
import { activity, control, post, postingDate, profitAndLoss, yearOf } from './ledger';
import { TAX, TaxCode } from './tax-codes';
import { addDays, addMonths, Day, daysBetween, endOfMonth, isDay, showDate, fyStart, showMonth } from '@/lib/dates';
import { money, mulDiv, sum } from '@/lib/money';

// VAT --------------------------------------------------------------------------------------------

export interface VatDoc { id: string; type: 'sale' | 'purchase' | 'entry'; number: string; party: string; date: Day; net: number; vat: number; late: boolean; href: string }
export interface VatReturn { start: Day; end: Day; box1: number; box2: number; box3: number; box4: number; box5: number; box6: number; box7: number; box8: number; box9: number; docs: VatDoc[]; ledger: number; difference: number; due: Day; warnings: string[] }

export async function nextVatPeriod(ctx: Ctx): Promise<{ start: Day; end: Day }> {
  const last = await maybe<{ end_date: Day }>(ctx, 'select end_date from vat_returns where org_id = $1 order by end_date desc limit 1', [ctx.org.id]);
  if (last) { const start = addDays(last.end_date, 1); return { start, end: endOfMonth(addMonths(start, 2)) }; }
  // Quarters aligned to the financial year until a return has been finalised.
  let start = yearOf(ctx, addMonths(ctx.today, -3)).start;
  while (addMonths(start, 6) <= ctx.today) start = addMonths(start, 3);
  return { start, end: endOfMonth(addMonths(start, 2)) };
}

/** Sales, purchases and other VAT entries up to a date. They are the ones not declared yet, or the ones on a finished return. */
async function vatDocs(ctx: Ctx, start: Day, end: Day, on: string | null = null): Promise<{ sales: VatDoc[]; buys: VatDoc[]; other: (VatDoc & { control: string })[] }> {
  const inside = (Object.keys(TAX) as TaxCode[]).filter((k) => TAX[k].inVat), of = on ? 'i.vat_return_id = $5' : '$5::uuid is null and i.vat_return_id is null';
  const sales = await ctx.db.q<VatDoc>(
    `select i.id, 'sale' as type, i.number, c.name as party, i.invoice_date as date, i.invoice_date < $4 as late, '/receivables/' || i.id as href,
       (case when i.kind = 'credit_note' then -1 else 1 end) * coalesce((select sum(l.net) from ar_invoice_lines l where l.invoice_id = i.id and l.tax_code = any($3::text[])),0) as net,
       (case when i.kind = 'credit_note' then -1 else 1 end) * i.vat as vat
     from ar_invoices i join customers c on c.id = i.customer_id where i.org_id = $1 and i.status <> 'draft' and not i.opening and ${of} and i.invoice_date <= $2 order by i.invoice_date, i.number`, [ctx.org.id, end, inside, start, on]);
  const buys = await ctx.db.q<VatDoc>(
    `select i.id, 'purchase' as type, i.supplier_ref as number, s.name as party, i.invoice_date as date, i.invoice_date < $4 as late, '/payables/' || i.id as href,
       (case when i.kind = 'credit_note' then -1 else 1 end) * coalesce(t.net, 0) as net, (case when i.kind = 'credit_note' then -1 else 1 end) * coalesce(t.vat, 0) as vat
     from ap_invoices i join suppliers s on s.id = i.supplier_id
       left join lateral (select sum(l.net) filter (where l.tax_code = any($3::text[])) as net, sum(l.vat) filter (where not a.vat_blocked) as vat from ap_invoice_lines l join accounts a on a.id = l.account_id where l.invoice_id = i.id) t on true
     where i.org_id = $1 and i.status in ('posted','paid') and not i.opening and ${of} and i.invoice_date <= $2 order by i.invoice_date, i.number`, [ctx.org.id, end, inside, start, on]);
  const other = await ctx.db.q<VatDoc & { control: string }>(
    `select l.id, 'entry' as type, l.number, l.journal_description as party, l.date, l.date < $3 as late, l.control, 0 as net, case when l.control = 'vat_out' then -l.amount else l.amount end as vat, '/ledger/journals/' || l.journal_id as href
     from ledger_lines l where l.org_id = $1 and l.control in ('vat_out','vat_in') and l.source not in ('ar_invoice','ar_credit','ap_invoice','ap_credit','opening','vat_return') and l.date <= $2
       and ${on ? 'exists (select 1 from vat_return_lines v where v.journal_line_id = l.id and v.vat_return_id = $4)' : '$4::uuid is null and not exists (select 1 from vat_return_lines v where v.journal_line_id = l.id)'} order by l.date`, [ctx.org.id, end, start, on]);
  return { sales, buys, other };
}
/**
 * Everything with a tax point up to the end date that has not been on a return before. An invoice that
 * arrives after its quarter was filed is therefore picked up by the next return, and never twice.
 */
export async function vatReturn(ctx: Ctx, start: Day, end: Day): Promise<VatReturn> {
  if (!isDay(end) || !isDay(start) || end < start) throw new UserError('Choose a valid VAT period.');
  const { sales, buys, other } = await vatDocs(ctx, start, end);
  const box1 = sum(sales, (d) => d.vat) + sum(other.filter((o) => o.control === 'vat_out'), (o) => o.vat);
  const box4 = sum(buys, (d) => d.vat) + sum(other.filter((o) => o.control === 'vat_in'), (o) => o.vat);
  const docs = [...sales, ...buys, ...other];

  // The check: these documents against what the VAT accounts say, leaving out what earlier returns cleared and anything after the end date.
  const [{ bal }] = await ctx.db.q<{ bal: number }>("select (select coalesce(sum(amount),0) from ledger_lines where org_id = $1 and source = 'opening' and control in ('vat_out','vat_in')) - (select coalesce(sum(amount),0) from ledger_totals where org_id = $1 and control in ('vat_out','vat_in')) as bal", [ctx.org.id]);
  const [{ after }] = await ctx.db.q<{ after: number }>(
    `select coalesce(sum(v),0) as after from (
       select (case when kind = 'credit_note' then -vat else vat end) as v from ar_invoices where org_id = $1 and status <> 'draft' and not opening and vat_return_id is null and invoice_date > $2
       union all select -(case when i.kind = 'credit_note' then -1 else 1 end) * coalesce((select sum(l.vat) from ap_invoice_lines l join accounts a on a.id = l.account_id where l.invoice_id = i.id and not a.vat_blocked),0) from ap_invoices i where i.org_id = $1 and i.status in ('posted','paid') and not i.opening and i.vat_return_id is null and i.invoice_date > $2
       union all select -l.amount from ledger_lines l where l.org_id = $1 and l.control in ('vat_out','vat_in') and l.source not in ('ar_invoice','ar_credit','ap_invoice','ap_credit','opening','vat_return') and l.date > $2) x`, [ctx.org.id, end]);
  const ledger = bal - after, box3 = box1, box5 = box3 - box4;
  const [{ held }] = await ctx.db.q<{ held: number }>("select count(*) as held from ap_invoices where org_id = $1 and status in ('captured','on_hold','approval') and invoice_date <= $2", [ctx.org.id, end]);
  const warnings: string[] = [];
  const late = docs.filter((d) => d.late).length;
  if (late) warnings.push(`${late} item${late === 1 ? '' : 's'} dated before this period ${late === 1 ? 'was' : 'were'} recorded after the last return, so ${late === 1 ? 'it is' : 'they are'} included here.`);
  if (held) warnings.push(`${held} purchase invoice${held === 1 ? ' is' : 's are'} on hold or waiting for approval. ${held === 1 ? 'Its' : 'Their'} VAT is not reclaimed until ${held === 1 ? 'it is' : 'they are'} posted.`);
  if (end > ctx.today) warnings.push('This period has not ended yet.');
  return { start, end, box1, box2: 0, box3, box4, box5, box6: sum(sales, (d) => d.net), box7: sum(buys, (d) => d.net), box8: 0, box9: 0, docs, ledger, difference: box5 - ledger, due: addDays(addMonths(addDays(end, 1), 1), 6), warnings };
}

export interface PastReturn { id: string; start_date: Day; end_date: Day; boxes: Omit<VatReturn, 'docs'>; journal_id: string | null; journal: string | null; finalised_at: string; by: string | null }
export const pastReturns = (ctx: Ctx): Promise<PastReturn[]> => { need(ctx, 'tax.view'); return ctx.db.q<PastReturn>('select r.*, u.name as by, j.number as journal from vat_returns r left join users u on u.id = r.finalised_by left join journals j on j.id = r.journal_id where r.org_id = $1 order by r.end_date desc', [ctx.org.id]); };
/** What was on a return that has been finalised. */
export async function declared(ctx: Ctx, r: PastReturn): Promise<VatDoc[]> { need(ctx, 'tax.view'); const d = await vatDocs(ctx, r.start_date, r.end_date, r.id); return [...d.sales, ...d.buys, ...d.other]; }

/** Freezes the figures, marks every document as declared, and moves the balance to the HMRC account. It does not file anything. */
export async function finaliseVat(ctx: Ctx, start: Day, end: Day): Promise<string> {
  need(ctx, 'tax.edit');
  if (end >= ctx.today) throw new UserError('A return can be finalised once its period has ended.');
  return inTx(ctx, async (c) => {
    if (await maybe(c, 'select id from vat_returns where org_id = $1 and end_date >= $2', [c.org.id, end])) throw new UserError('A return for this period or a later one has already been finalised.');
    const v = await vatReturn(c, start, end);
    if (v.difference !== 0) throw new UserError(`The return and the VAT accounts differ by ${money(Math.abs(v.difference))}. Find the difference before finalising.`);
    const vo = await control(c, 'vat_out'), vi = await control(c, 'vat_in'), hm = await control(c, 'vat_hmrc');
    const dc = (accountId: string, amount: number) => (amount >= 0 ? { accountId, debit: amount } : { accountId, credit: -amount });
    const j = v.box1 || v.box4 ? await post(c, { date: await postingDate(c, end), description: `VAT return ${showDate(start)} to ${showDate(end)}`, source: 'vat_return', lines: [dc(vo.id, v.box1), dc(vi.id, -v.box4), dc(hm.id, -v.box5)] }) : null;
    const { docs, ...boxes } = v;
    const [r] = await c.db.q('insert into vat_returns (org_id, start_date, end_date, boxes, journal_id, finalised_by) values ($1,$2,$3,$4,$5,$6) returning id', [c.org.id, start, end, JSON.stringify(boxes), j?.id ?? null, c.userId]);
    const ids = (t: string) => docs.filter((d) => d.type === t).map((d) => d.id);
    await c.db.q('update ar_invoices set vat_return_id = $2 where org_id = $1 and id = any($3::uuid[])', [c.org.id, r.id, ids('sale')]);
    await c.db.q('update ap_invoices set vat_return_id = $2 where org_id = $1 and id = any($3::uuid[])', [c.org.id, r.id, ids('purchase')]);
    for (const id of ids('entry')) await c.db.q('insert into vat_return_lines (journal_line_id, org_id, vat_return_id) values ($1,$2,$3)', [id, c.org.id, r.id]);
    await audit(c, 'vat_return', r.id, 'finalised', `VAT return to ${showDate(end)} finalised: ${money(Math.abs(v.box5))} ${v.box5 >= 0 ? 'to pay' : 'to reclaim'}. Not filed with HMRC by NewBooks.`);
    return r.id as string;
  });
}

// Corporation tax --------------------------------------------------------------------------------

/**
 * Rates by HMRC financial year, which starts on 1 April. Checked on GOV.UK on 25 December 2026.
 * Sources are listed in docs/uk-rules.md. Add a row when a Finance Act changes them.
 */
export const CT_RATES = [
  { from: '2023-04-01', main: 2500, small: 1900, lower: 5_000_000, upper: 25_000_000, fraction: [3, 200] as const },
];
export const CT_CHECKED_TO = '2027-03-31';
const AIA_LIMIT = 100_000_000;
const WDA_CHANGE = '2026-04-01';

/** Main pool writing-down rate in hundredths of a percent: 18%, 14%, or HMRC's hybrid rounded up to two decimals. */
export function wdaRate(start: Day, end: Day): number {
  if (end < WDA_CHANGE) return 1800;
  if (start >= WDA_CHANGE) return 1400;
  const total = daysBetween(start, end) + 1, before = daysBetween(start, WDA_CHANGE);
  return Math.ceil((before * 1800 + (total - before) * 1400) / total);
}
export interface CtInputs { associated: number; losses: number; pool: number; adjustments: { label: string; amount: number }[] }
export interface CtStep { label: string; amount: number; note?: string; href?: string; total?: boolean; items?: { text: string; amount: number; href?: string }[] }
export interface CtResult { fy: number; start: Day; end: Day; complete: boolean; toDate: number; projected: number; steps: CtStep[]; taxable: number; tax: number; relief: number; rate: string; effective: number | null; alreadyProvided: number; payBy: Day; fileBy: Day; assumptions: string[]; inputs: CtInputs }

/** Tax on a twelve-month period. Between the limits: main rate, less 3/200 of the distance to the upper limit. */
export function ctOn(profit: number, associated = 0, months = 12): { tax: number; relief: number; rate: string } {
  const r = CT_RATES[CT_RATES.length - 1];
  if (profit <= 0) return { tax: 0, relief: 0, rate: 'No taxable profit' };
  const lower = mulDiv(r.lower, months, 12 * (associated + 1)), upper = mulDiv(r.upper, months, 12 * (associated + 1));
  if (profit <= lower) return { tax: mulDiv(profit, r.small, 10000), relief: 0, rate: 'Small profits rate, 19%' };
  const full = mulDiv(profit, r.main, 10000);
  if (profit > upper) return { tax: full, relief: 0, rate: 'Main rate, 25%' };
  const relief = mulDiv(upper - profit, r.fraction[0], r.fraction[1]);
  return { tax: full - relief, relief, rate: 'Main rate of 25% less marginal relief' };
}

/** Actual results for finished months plus the budget for the rest of the year. */
export async function projectYear(ctx: Ctx, fy: number): Promise<{ actual: Map<string, number>; projected: Map<string, number>; through: Day | null }> {
  const start = fyStart(fy, ctx.org.year_start_month), end = addDays(addMonths(start, 12), -1);
  // A month counts as finished when it is closed, or when it has ended and has been open to posting since.
  const done = await maybe<{ end_date: Day; number: number }>(ctx, 'select end_date, number from periods where org_id = $1 and fy = $2 and end_date < $3 order by number desc limit 1', [ctx.org.id, fy, ctx.today]);
  const acts = done ? await activity(ctx, start, done.end_date) : [];
  const actual = new Map(acts.map((a) => [a.id, a.amount]));
  const rest = await ctx.db.q<{ account_id: string; amount: number }>('select account_id, sum(amount) as amount from budgets where org_id = $1 and fy = $2 and period_no > $3 group by account_id', [ctx.org.id, fy, done?.number ?? 0]);
  const projected = new Map(actual);
  for (const r of rest) projected.set(r.account_id, (projected.get(r.account_id) ?? 0) + r.amount);
  return { actual, projected, through: done ? (done.end_date < end ? done.end_date : end) : null };
}

export async function ctEstimate(ctx: Ctx, fy: number): Promise<CtResult> {
  const start = fyStart(fy, ctx.org.year_start_month), end = addDays(addMonths(start, 12), -1);
  const saved = ctx.org.settings?.ct?.[fy] ?? {};
  const inputs: CtInputs = { associated: saved.associated ?? 0, losses: saved.losses ?? 0, pool: saved.pool ?? 0, adjustments: saved.adjustments ?? [] };
  const accs = await activity(ctx, start, end);
  const { actual, projected, through } = await projectYear(ctx, fy);
  const profit = (m: Map<string, number>) => profitAndLoss(accs.map((a) => ({ ...a, amount: m.get(a.id) ?? 0 }))).beforeTax;
  const before = profit(projected), complete = end < ctx.today;
  const steps: CtStep[] = [{ label: 'Profit before tax', amount: before, note: complete ? 'From the ledger for the full year' : `Actual to ${through ? showDate(through) : 'date'} plus budget for the rest of the year`, href: '/reports/profit-and-loss' }];

  const back = async (treatment: string, label: string, note: string) => {
    const rows = accs.filter((a) => a.ct_treatment === treatment).map((a) => ({ a, amount: (a.type === 'income' ? -1 : 1) * (projected.get(a.id) ?? 0) })).filter((x) => x.amount !== 0);
    if (rows.length) steps.push({ label, amount: sum(rows, (r) => r.amount), note, items: rows.map((r) => ({ text: `${r.a.code} ${r.a.name}`, amount: r.amount, href: `/ledger/accounts/${r.a.id}` })) });
    return sum(rows, (r) => r.amount);
  };
  let taxable = before;
  taxable += await back('depreciation', 'Add back depreciation and disposals', 'Accounting depreciation is not deductible. Capital allowances replace it.');
  taxable += await back('disallowable', 'Add back costs that are not deductible', 'Client entertaining, including the VAT on it, and fines');

  const adds = await ctx.db.q<{ code: string; name: string; id: string; allowance: boolean; amount: number }>("select a.code, a.name, a.id, a.allowance, sum(l.amount) as amount from ledger_lines l join accounts a on a.id = l.account_id where l.org_id = $1 and a.ct_treatment = 'capital' and l.source not in ('opening','disposal') and l.date between $2 and $3 group by a.id having sum(l.amount) <> 0 order by a.code", [ctx.org.id, start, end]);
  const plant = adds.filter((a) => a.allowance), others = adds.filter((a) => !a.allowance);
  const aia = Math.min(Math.max(0, sum(plant, (a) => a.amount)), AIA_LIMIT);
  if (aia) { steps.push({ label: 'Annual investment allowance', amount: -aia, note: 'Full cost of equipment and furniture bought in the year, up to £1 million', items: plant.map((a) => ({ text: `${a.code} ${a.name}`, amount: -a.amount, href: `/ledger/accounts/${a.id}` })) }); taxable -= aia; }
  const [{ proceeds }] = await ctx.db.q<{ proceeds: number }>('select coalesce(sum(proceeds),0) as proceeds from assets where org_id = $1 and disposed_on between $2 and $3', [ctx.org.id, start, end]);
  const pool = inputs.pool - proceeds, rate = wdaRate(start, end);
  if (pool > 0) { const w = mulDiv(pool, rate, 10000); steps.push({ label: 'Writing-down allowance', amount: -w, note: `${(rate / 100).toFixed(2)}% of a ${money(pool, { round: true })} main pool${rate !== 1400 && rate !== 1800 ? '. This is HMRC\'s hybrid rate, because the year includes the change from 18% to 14% on 1 April 2026' : ''}` }); taxable -= w; }
  if (pool < 0) { steps.push({ label: 'Balancing charge', amount: -pool, note: 'Sale proceeds were more than the main pool' }); taxable += -pool; }
  for (const a of inputs.adjustments) { steps.push({ label: a.label, amount: a.amount, note: 'Entered by your team' }); taxable += a.amount; }
  if (inputs.losses > 0 && taxable > 0) { const use = Math.min(inputs.losses, taxable); steps.push({ label: 'Losses brought forward', amount: -use }); taxable -= use; }
  steps.push({ label: 'Taxable profit', amount: taxable, total: true });
  const t = ctOn(taxable, inputs.associated);
  steps.push({ label: 'Corporation tax', amount: t.tax, total: true, note: t.relief ? `25% of ${money(taxable)} is ${money(mulDiv(taxable, 2500, 10000))}, less ${money(t.relief)} marginal relief` : t.rate });
  const [{ already }] = await ctx.db.q<{ already: number }>("select coalesce(sum(amount),0) as already from ledger_totals where org_id = $1 and control = 'ct_charge' and date between $2 and $3", [ctx.org.id, start, end]);
  // A year that has ended can still have months to close, and depreciation and accruals arrive with each one.
  const open = complete ? await ctx.db.q<{ start_date: Day; number: number }>("select start_date, number from periods where org_id = $1 and fy = $2 and status = 'open' order by number", [ctx.org.id, fy]) : [], last = open.at(-1);
  const assumptions = [
    'This is an estimate for planning. It is not a tax computation to file.',
    ...(last ? [`${open.length === 1 ? `${showMonth(last.start_date)} is` : last.number - open[0].number === open.length - 1 ? `${showMonth(open[0].start_date)} to ${showMonth(last.start_date)} are` : `${open.length} months of the year are`} still open, so the profit can change.`] : []),
    `Rates were checked on GOV.UK for periods up to ${showDate(CT_CHECKED_TO)}.${end > CT_CHECKED_TO ? ' This year runs past that date, so check whether the rates have changed.' : ''}`,
    'There are no dividends received from other companies, which would affect marginal relief.',
    inputs.associated ? `${inputs.associated} associated compan${inputs.associated === 1 ? 'y' : 'ies'}, so the limits are divided by ${inputs.associated + 1}.` : 'There are no associated companies.',
    ...(others.length ? [`${money(sum(others, (p) => p.amount))} spent on ${others.map((p) => p.name.replace(/: cost$/, '').toLowerCase()).join(' and ')} is left out of capital allowances. Some of it may qualify, so ask your adviser.`] : []),
    ...(plant.length ? ['None of the equipment bought is a car, and all of it is owned by the company.'] : []),
    ...(inputs.pool ? [] : ['No main pool has been entered, so there is no writing-down allowance.']),
  ];
  return { fy, start, end, complete, toDate: profit(actual), projected: before, steps, taxable, tax: t.tax, relief: t.relief, rate: t.rate, effective: taxable > 0 ? (t.tax / taxable) * 100 : null, alreadyProvided: already, payBy: addDays(addMonths(addDays(end, 1), 9), 0), fileBy: endOfMonth(addMonths(end, 12)), assumptions, inputs };
}

export async function saveCtInputs(ctx: Ctx, fy: number, i: CtInputs): Promise<void> {
  need(ctx, 'tax.edit');
  if (!Number.isInteger(i.associated) || i.associated < 0 || i.associated > 999) throw new UserError('Enter the number of associated companies.');
  if (!(i.losses >= 0) || !(i.pool >= 0)) throw new UserError('Losses and the main pool must be zero or more.');
  await inTx(ctx, async (c) => {
    const o = await one(c, 'select settings from organisations where id = $1 for update', [c.org.id]);
    const settings = { ...o.settings, ct: { ...(o.settings.ct ?? {}), [fy]: i } };
    await c.db.q('update organisations set settings = $2 where id = $1', [c.org.id, JSON.stringify(settings)]);
    await audit(c, 'tax', null, 'ct_inputs', `Corporation tax inputs changed for the year ending ${fy}`, i);
  });
}
/** Posts the difference between the estimate and what is already in the ledger. */
export async function provideTax(ctx: Ctx, fy: number, date: Day): Promise<{ number: string; amount: number }> {
  need(ctx, 'journal.approve');
  return inTx(ctx, async (c) => {
    const r = await ctEstimate(c, fy);
    if (!r.complete) throw new UserError('The year has not finished. Post the charge once the final month is complete.');
    const diff = r.tax - r.alreadyProvided;
    if (!diff) throw new UserError('The ledger already holds this amount.');
    if (date < r.start || date > r.end) throw new UserError(`Use a date in the year, up to ${showDate(r.end)}.`);
    const ch = await control(c, 'ct_charge'), li = await control(c, 'ct_liability');
    const j = await post(c, { date, description: `Corporation tax estimate for the year to ${showDate(r.end)}`, source: 'manual', lines: diff > 0 ? [{ accountId: ch.id, debit: diff }, { accountId: li.id, credit: diff }] : [{ accountId: li.id, debit: -diff }, { accountId: ch.id, credit: -diff }] });
    await audit(c, 'tax', j.id, 'ct_provided', `Corporation tax of ${money(diff)} posted by ${j.number}`);
    return { number: j.number, amount: diff };
  });
}
