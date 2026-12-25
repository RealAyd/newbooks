import { Ctx, UserError, allowed, asSystem, hasModule, inTx, need, still } from '../context';
import { EFFORT, audit, automated, maybe, one } from '../core';
import { FsLine, Period, balanceSheet, lineLabel, yearOf } from '../domain/ledger';
import { byAccount } from '../domain/budgets';
import { cashForecast } from '../domain/banking';
import { closeChecks } from '../domain/close';
import { worthReviewing } from '../domain/contracts';
import { fundPositions } from '../domain/education';
import { BUCKETS, age, openPurchases, openSales } from '../domain/receivables';
import { outlook, scenarios } from '../domain/scenarios';
import { capital, resultWords, statements } from './accounts';
import { priceChanges } from './trading';
import { Result, Row, col, make } from './types';
import { explainResult, lastMonth, reasonsTable } from './variance';
import { addDays, daysBetween, showDate, showDay, showMon } from '@/lib/dates';
import { money, sum } from '@/lib/money';
import { full } from '@/lib/words';

export interface Point { /** The subject, shown in bold before the sentence. */ lead?: string; text: string; href?: string; tone?: 'good' | 'bad' }
/** Drawn by the screen and by PowerPoint from the same numbers, in pence. */
export interface ChartData { kind: 'columns' | 'bars' | 'line'; title: string; labels: string[]; series: { name: string; values: number[]; muted?: boolean }[]; /** Colour each bar by whether it helped or hurt. */ signed?: boolean }
export interface Section { id: string; title: string; headline: string; points: Point[]; chart?: ChartData; table?: Result; more?: { label: string; href: string }; sources: string[]; /** The sources are things taken for granted rather than records. */ assumed?: boolean; note: string; noteBy: string | null }
export const basis = (s: Section): string => `${s.assumed ? 'This assumes' : 'Worked out from'}: ${s.sources.map(full).join(' ')}`;
export interface Figure { label: string; value: number; says: string; tone: 'good' | 'bad' | null; href: string }
export interface Pack { period: Period; name: string; organisation: string; draft: string | null; latest: boolean; figures: Figure[]; sections: Section[] }

const whole = (p: number) => money(p, { round: true });
const list = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);
const than = (v: number, more: string, less: string) => (v === 0 ? 'the same as' : `${whole(Math.abs(v))} ${v > 0 ? more : less}`);

/** Finished months with anything in them, newest first. */
export const packPeriods = (ctx: Ctx): Promise<Period[]> => ctx.db.q<Period>("select * from periods p where org_id = $1 and end_date < $2 and exists (select 1 from journals j where j.period_id = p.id and j.status = 'posted' and j.source not in ('opening','opening_item')) order by start_date desc", [ctx.org.id, ctx.today]);

/**
 * The monthly management pack. Every figure comes from the same calculations as the reports, and the commentary
 * is drafted from those figures by rules, so the words can never disagree with the numbers. People then add
 * their own notes, which are kept separately and never overwritten.
 */
export const pack = (ctx: Ctx, periodId?: string): Promise<Pack> => still(ctx, (c) => build(c, periodId));
async function build(ctx: Ctx, periodId?: string): Promise<Pack> {
  need(ctx, 'reports.view'); need(ctx, 'ledger.view');
  const m = lastMonth(ctx);
  const period = await maybe<Period>(ctx, periodId ? 'select * from periods where org_id = $1 and id = $2' : 'select * from periods where org_id = $1 and start_date = $2', [ctx.org.id, periodId ?? m.from]);
  if (!period) throw new UserError('There is no finished month to report on yet.');
  if (period.end_date >= ctx.today) throw new UserError(`${period.name} hasn't finished yet. The pack covers whole months.`);
  const { start_date: from, end_date: to } = period, latest = period.start_date === m.from, business = ctx.org.sector === 'business', y = yearOf(ctx, to), mon = period.name.split(' ')[0];
  const range = `from=${from}&to=${to}`, on = (k: Parameters<typeof hasModule>[1]) => hasModule(ctx.org, k);
  const sections: Omit<Section, 'note' | 'noteBy'>[] = [], figures: Figure[] = [];

  const now = await statements(ctx, from, to), ytd = await statements(ctx, y.start, to), why = await explainResult(ctx, from, to);
  const result = now.actual.operating, plan = now.budget.operating, gap = result - plan, year = ytd.actual.operating, yearGap = year - ytd.budget.operating;
  const headline = `${mon} made ${business ? 'an' : 'a'} ${resultWords(ctx, result, true)}, against a budgeted ${resultWords(ctx, plan, true).replace('operating ', '')}`;
  const spoken = (c: (typeof why.causes)[number]) => `${c.account.name.replace(/^([A-Z])(?![A-Z])/, (l) => l.toLowerCase())} (${whole(Math.abs(c.variance))} ${c.variance > 0 ? 'over' : 'under'})`;
  const worse = why.causes.filter((c) => c.effect < 0).slice(0, 3), better = why.causes.filter((c) => c.effect > 0).slice(0, 2);

  // Cash, now and ahead.
  const bs = await balanceSheet(ctx, to), before = await balanceSheet(ctx, addDays(from, -1)), opened = await balanceSheet(ctx, addDays(y.start, -1));
  const line = (b: typeof bs, k: FsLine) => b.rows.find((r) => r.line === k)!.amount, cash = line(bs, 'cash'), moved = cash - line(before, 'cash');
  const ahead = latest && on('banking') ? await cashForecast(ctx, ctx.today) : null;
  const sales = on('receivables') ? await openSales(ctx, to) : [], bills = on('payables') ? await openPurchases(ctx, to) : [];
  const late = (xs: typeof sales, days = 0) => sum(xs.filter((x) => x.kind === 'invoice' && daysBetween(x.due, to) > days), (x) => x.outstanding);

  const income = now.actual.turnover + sum(now.actual.rows.filter((r) => r.line === 'other_income'), (r) => r.amount), incomePlan = now.budget.turnover + sum(now.budget.rows.filter((r) => r.line === 'other_income'), (r) => r.amount);
  const against = (v: number, p: number): Pick<Figure, 'says' | 'tone'> => ({ says: !p ? 'No budget set' : v === p ? 'In line with budget' : `${than(v - p, 'above', 'below')} budget`, tone: !p || v === p ? null : v > p ? 'good' : 'bad' });
  figures.push(business ? { label: 'Turnover', value: now.actual.turnover, ...against(now.actual.turnover, now.budget.turnover), href: `/reports/profit-and-loss?${range}` } : { label: 'Income', value: income, ...against(income, incomePlan), href: `/reports/profit-and-loss?${range}` });
  figures.push({ label: capital(resultWords(ctx, result).split(' of ')[0]), value: Math.abs(result), ...against(result, plan), href: `/reports/profit-and-loss?${range}` });
  figures.push({ label: 'Cash at the month end', value: cash, says: `${than(moved, 'more than', 'less than')} a month earlier`, tone: null, href: `/reports/cash-movement?${range}` });
  if (sales.length) figures.push({ label: 'Overdue from customers', value: late(sales), says: `Of ${whole(sum(sales, (s) => s.outstanding))} owed in total`, tone: null, href: `/reports/aged-debtors?at=${to}` });
  else figures.push({ label: 'Owed to suppliers', value: sum(bills, (s) => s.outstanding), says: late(bills) ? `${whole(late(bills))} of it is overdue` : 'None of it is overdue', tone: late(bills) ? 'bad' : null, href: `/reports/aged-creditors?at=${to}` });

  const summary: Point[] = [
    { text: `The year so far shows ${business ? 'an' : 'a'} ${resultWords(ctx, year, true)}, ${yearGap === 0 ? 'in line with' : `${whole(Math.abs(yearGap))} ${yearGap > 0 ? 'better' : 'worse'} than`} budget.`, href: `/reports/profit-and-loss?from=${y.start}&to=${to}`, tone: yearGap < 0 ? 'bad' : yearGap > 0 ? 'good' : undefined },
    ...(worse.length ? [{ text: `What cost most against budget: ${list(worse.map(spoken))}.`, href: '#reasons', tone: 'bad' as const }] : []),
    ...(better.length ? [{ text: `What helped: ${list(better.map(spoken))}.`, href: '#reasons', tone: 'good' as const }] : []),
    { text: `There was ${whole(cash)} in the bank at the end of the month, ${than(moved, 'more than', 'less than')} a month earlier.`, href: `/reports/cash-movement?${range}` },
    ...(ahead ? [{ text: `Counting only what is already known, cash is lowest at ${whole(ahead.lowest.amount)} in the week of ${showDay(ahead.lowest.week)}.`, href: '/banking/forecast', tone: ahead.lowest.amount < 0 ? 'bad' as const : undefined }] : []),
    ...(late(sales) ? [{ text: `Customers were late with ${whole(late(sales))}${late(sales, 60) ? `, and ${whole(late(sales, 60))} of that is more than 60 days late` : ''}.`, href: `/reports/aged-debtors?at=${to}`, tone: late(sales, 60) ? 'bad' as const : undefined }] : []),
  ];
  sections.push({ id: 'summary', title: 'Summary', headline, points: summary, sources: ['Profit and loss, balance sheet, aged debtors and the cash forecast in NewBooks'] });

  // Profit and loss, one row a line, with the full report a click away.
  const rows: Row[] = [], sets = [now.actual, now.budget, ytd.actual, ytd.budget];
  const cells = (name: string, v: number[]) => ({ name, actual: v[0], budget: v[1], diff: v[0] - v[1], ytd: v[2], ytdBudget: v[3], ytdDiff: v[2] - v[3] });
  now.actual.rows.forEach((r, i) => {
    const v = sets.map((s) => s.rows[i].amount);
    if (v.some(Boolean)) rows.push({ cells: cells(lineLabel(ctx, r.line), v), href: `/reports/profit-and-loss?${range}` });
    if (r.line === 'cost_of_sales' && business) rows.push({ cells: cells('Gross profit', sets.map((s) => s.gross)), style: 'sub' });
    if (r.line === 'depreciation') rows.push({ cells: cells(business ? 'Operating profit' : 'Surplus', sets.map((s) => s.operating)), style: 'total' });
    if (r.line === 'tax' && v.some(Boolean)) rows.push({ cells: cells('Profit after tax', sets.map((s) => s.afterTax)), style: 'total' });
  });
  const months = await ctx.db.q<{ start_date: string; actual: number; budget: number }>(
    `select p.start_date, coalesce((select -sum(l.amount) from ledger_totals l where l.org_id = $1 and l.date between p.start_date and p.end_date and l.account_type in ('income','expense') and l.fs_line <> 'tax'),0) as actual,
       coalesce((select sum(case when a.type = 'income' then b.amount else -b.amount end) from budgets b join accounts a on a.id = b.account_id where b.org_id = $1 and b.fy = p.fy and b.period_no = p.number and a.fs_line <> 'tax'),0) as budget
     from periods p where p.org_id = $1 and p.fy = $2 and p.number <= $3 order by p.number`, [ctx.org.id, period.fy, period.number]);
  const margin = (s: typeof now.actual) => (s.turnover ? (s.gross / s.turnover) * 100 : null), mg = margin(now.actual), mgY = margin(ytd.actual);
  sections.push({
    id: 'profit', title: business ? 'Profit and loss' : 'Income and expenditure', headline: `${mon} was ${than(gap, 'better than', 'worse than').replace('the same as', 'in line with')} budget, and the year so far is ${than(yearGap, 'better than', 'worse than').replace('the same as', 'in line with')} budget`,
    points: business && mg !== null && mgY !== null ? [{ text: `Gross profit was ${mg.toFixed(1)}% of turnover, compared with ${mgY.toFixed(1)}% for the year so far.`, tone: mg < mgY - 1 ? 'bad' : mg > mgY + 1 ? 'good' : undefined }] : [],
    chart: { kind: 'columns', title: `${business ? 'Operating profit' : 'Surplus or deficit'} by month`, labels: months.map((x) => showMon(x.start_date)), series: [{ name: 'Actual', values: months.map((x) => x.actual) }, { name: 'Budget', values: months.map((x) => x.budget), muted: true }] },
    table: { cols: [col('name', ''), col('actual', mon, 'money'), col('budget', 'Budget', 'money'), col('diff', 'Difference', 'money'), col('ytd', 'Year to date', 'money'), col('ytdBudget', 'Budget', 'money'), col('ytdDiff', 'Difference', 'money')], rows, notes: ['Costs are negative. A negative difference is worse for the result.'] },
    more: { label: 'Every account', href: `/reports/profit-and-loss?${range}` }, sources: ['Posted journals and the approved budget'],
  });

  sections.push({
    id: 'reasons', title: 'Why the result differs from budget', headline: why.causes.length ? `${capital(list(why.causes.slice(0, 2).map((c) => c.account.name.replace(/^([A-Z])(?![A-Z])/, (l) => l.toLowerCase()))))} explain most of the difference` : 'Nothing differed from budget',
    points: why.causes.slice(0, 4).flatMap((c): Point[] => { const r = c.reasons.find((x) => x.links.length) ?? c.reasons[0]; return r ? [{ lead: c.account.name, text: `${r.text}.`, href: r.links[0]?.href ?? `/ledger/accounts/${c.account.id}?${range}`, tone: c.effect < 0 ? 'bad' : 'good' }] : []; }),
    chart: why.causes.length ? { kind: 'bars', title: `Effect on the result, ${period.name}`, signed: true, labels: [...why.causes.map((c) => c.account.name), ...(why.rest.effect ? [`${why.rest.count} other accounts`] : [])], series: [{ name: 'Effect on the result', values: [...why.causes.map((c) => c.effect), ...(why.rest.effect ? [why.rest.effect] : [])] }] } : undefined,
    table: reasonsTable(why, from, to),
    more: { label: 'Why the result differs from budget', href: `/reports/result-variance?${range}` }, sources: ['Transactions on each account, compared with earlier months'],
  });

  const net = bs.netAssets - opened.netAssets;
  sections.push({
    id: 'balance', title: 'Balance sheet', headline: `Net assets were ${whole(bs.netAssets)}, ${than(net, 'more than', 'less than')} at the start of the year`, points: [],
    table: {
      cols: [col('name', ''), col('now', showDate(to), 'money'), col('then', showDate(addDays(y.start, -1)), 'money'), col('change', 'Change', 'money')],
      rows: [...bs.rows.map((r, i) => ({ r, was: opened.rows[i].amount })).filter((x) => x.r.line !== 'equity' && (x.r.amount || x.was)).map(({ r, was }): Row => ({ cells: { name: r.label, now: r.amount, then: was, change: r.amount - was }, href: `/reports/balance-sheet?at=${to}` })),
        { cells: { name: 'Net assets', now: bs.netAssets, then: opened.netAssets, change: net }, style: 'total' }],
      notes: ['Amounts owed are negative.'],
    },
    more: { label: 'Every account', href: `/reports/balance-sheet?at=${to}` }, sources: ['Posted journals. The balance sheet was checked and balances.'],
  });

  if (ahead) sections.push({
    id: 'cash', title: 'Cash', headline: ahead.lowest.amount < 0 ? `Cash runs out in the week of ${showDay(ahead.lowest.week)} unless something changes` : `On what is already known, cash falls no lower than ${whole(ahead.lowest.amount)} in the next 13 weeks`,
    points: [
      { text: `The bank accounts hold ${whole(ahead.opening)} today.`, href: '/banking' },
      { text: `${whole(sum(ahead.weeks, (w) => w.in))} is expected in and ${whole(-sum(ahead.weeks, (w) => w.out))} is due out over the 13 weeks.`, href: '/banking/forecast' },
      { text: `Adding the sales and costs still in the budget, the lowest point is ${whole(ahead.lowestPlanned.amount)} in the week of ${showDay(ahead.lowestPlanned.week)}.`, href: '/banking/forecast', tone: ahead.lowestPlanned.amount < 0 ? 'bad' : undefined },
    ],
    chart: { kind: 'line', title: 'Cash at the end of each week', labels: ahead.weeks.map((w) => showDay(w.end)), series: [{ name: 'Known so far', values: ahead.weeks.map((w) => w.close) }, { name: 'With the rest of the budget', values: ahead.weeks.map((w) => w.planned), muted: true }] },
    more: { label: 'Every expected payment and receipt', href: '/banking/forecast' }, sources: ahead.assumptions, assumed: true,
  });

  if (sales.length || bills.length) {
    const s = age(sales, to), b = age(bills, to), col5 = (xs: typeof s) => BUCKETS.map((_, i) => sum(xs, (x) => x.buckets[i])), slow = s.filter((x) => x.buckets[3] + x.buckets[4] > 0).sort((a, z) => z.buckets[3] + z.buckets[4] - a.buckets[3] - a.buckets[4]);
    sections.push({
      id: 'owed', title: 'Customers and suppliers', headline: sales.length ? `Customers owed ${whole(sum(s, (x) => x.total))} at the month end, and ${late(sales) ? whole(late(sales)) : 'none'} of it was late` : `Suppliers were owed ${whole(sum(b, (x) => x.total))} at the month end`,
      points: [...slow.slice(0, 3).map((x): Point => ({ text: `${x.party} owed ${whole(x.buckets[3] + x.buckets[4])} that was more than 60 days late.`, href: `/receivables/customers/${x.party_id}`, tone: 'bad' })), ...(bills.length ? [{ text: late(bills) ? `${whole(late(bills))} owed to suppliers was past its due date.` : 'Nothing owed to suppliers was past its due date.', href: `/reports/aged-creditors?at=${to}`, tone: late(bills) ? 'bad' as const : 'good' as const }] : [])],
      // One bar on its own says nothing the headline doesn't.
      chart: [...col5(s), ...col5(b)].filter(Boolean).length < 2 ? undefined : { kind: 'columns', title: `Owed at ${showDate(to)}, by days late`, labels: BUCKETS.map((x) => x), series: [...(sales.length ? [{ name: 'Owed by customers', values: col5(s) }] : []), ...(bills.length ? [{ name: 'Owed to suppliers', values: col5(b) }] : [])] },
      more: sales.length ? { label: 'Every customer', href: `/reports/aged-debtors?at=${to}` } : { label: 'Every supplier', href: `/reports/aged-creditors?at=${to}` }, sources: ['Unpaid invoices, agreed to the control accounts'],
    });
  }

  if (on('education') && allowed(ctx, 'education.view')) {
    const f = await fundPositions(ctx, y.start, to);
    if (f.length) sections.push({
      id: 'funds', title: 'Funds', headline: `${whole(sum(f.filter((x) => x.restricted), (x) => x.balance))} was held for restricted purposes at the month end`, points: [],
      table: make(f.map((x) => ({ ...x, kind: x.restricted ? 'Restricted' : 'General' })), [col('name', 'Fund'), col('kind', 'Type'), col('opening', 'Brought forward', 'money'), col('income', 'Received', 'money'), col('spent', 'Spent', 'money'), col('balance', 'Held', 'money')], { total: ['opening', 'income', 'spent', 'balance'], href: () => '/education' }),
      more: { label: 'Fund statement', href: `/reports/fund-statement?from=${y.start}&to=${to}` }, sources: ['Transactions recorded against each fund'],
    });
  }

  if (latest && on('budgeting')) {
    const o = await outlook(ctx), plans = await scenarios(ctx, o.fy), others = [];
    for (const p of plans.slice(0, 4)) others.push({ name: p.name, value: (await outlook(ctx, p.base, p.changes)).statement.operating });
    const diff = o.statement.operating - o.budget.operating;
    sections.push({
      id: 'outlook', title: 'Year-end outlook', headline: `The year is heading for ${business ? 'an' : 'a'} ${resultWords(ctx, o.statement.operating, true)}, ${diff === 0 ? 'in line with' : `${whole(Math.abs(diff))} ${diff > 0 ? 'better' : 'worse'} than`} budget`,
      points: others.map((x): Point => ({ lead: x.name, text: `${capital(resultWords(ctx, x.value, true))}, ${than(x.value - o.statement.operating, 'better than', 'worse than')} the outlook.`, href: '/budgets/scenarios', tone: x.value < o.statement.operating ? 'bad' : 'good' })),
      chart: { kind: 'bars', title: `${business ? 'Operating profit' : 'Result'} for ${o.label}`, labels: ['Budget', 'Outlook', ...others.map((x) => x.name)], series: [{ name: business ? 'Operating profit' : 'Result', values: [o.budget.operating, o.statement.operating, ...others.map((x) => x.value)] }] },
      more: { label: 'Outlook and scenarios', href: '/budgets/scenarios' }, sources: o.notes, assumed: true,
    });
  }

  if (latest) {
    const d = await decisions(ctx, ahead);
    sections.push({
      id: 'decisions', title: 'Decisions and risks', headline: d.length ? `${d.length} ${d.length === 1 ? 'thing needs' : 'things need'} a decision or a watchful eye` : 'Nothing needs a decision this month', points: [],
      table: { cols: [col('what', 'What'), col('why', 'Why'), col('by', 'By', 'date'), col('worth', 'Worth', 'money')], rows: d.map((x) => ({ cells: { what: x.what, why: x.why, by: x.by, worth: x.worth }, href: x.href })) }, sources: ['Contracts, budgets, invoices and customers as they stand today'],
    });
  }

  const done = await ctx.db.q<{ kind: string; n: number; seconds: number }>("select kind, count(*) as n, sum(seconds_saved) as seconds from automation_log where org_id = $1 and on_date between $2 and $3 group by kind order by seconds desc", [ctx.org.id, from, to]), secs = sum(done, (x) => x.seconds), hourly = Number(ctx.org.settings?.hourlyCost) || 0;
  if (done.length) sections.push({
    id: 'time', title: 'Work removed', headline: `NewBooks did about ${(secs / 3600).toFixed(1)} hours of finance work in ${mon}${hourly ? `, worth ${whole(Math.round((secs / 3600) * hourly))}` : ''}`,
    points: done.slice(0, 5).map((x) => ({ text: `${EFFORT[x.kind]?.label ?? x.kind}: ${x.n} ${x.n === 1 ? 'time' : 'times'}, about ${(x.seconds / 3600).toFixed(1)} hours.`, href: `/reports/work-removed?${range}` })),
    more: { label: 'Every kind of task', href: `/reports/work-removed?${range}` }, sources: ['The minutes each task would take by hand, which can be changed in Settings'],
  });

  const notes = await ctx.db.q<{ section: string; body: string; name: string | null }>('select n.section, n.body, u.name from pack_notes n left join users u on u.id = n.updated_by where n.org_id = $1 and n.period_id = $2', [ctx.org.id, period.id]);
  const todo = period.status === 'open' ? (await closeChecks(ctx, period)).filter((k) => k.state === 'todo').length : 0;
  return {
    period, name: `Management accounts, ${period.name}`, organisation: ctx.org.name, latest, figures,
    draft: period.status === 'open' ? `Draft. ${period.name} is still open${todo ? ` and ${todo} month-end check${todo === 1 ? ' is' : 's are'} not finished` : ''}, so these figures can change.` : null,
    sections: sections.map((s) => { const n = notes.find((x) => x.section === s.id); return { ...s, note: n?.body ?? '', noteBy: n?.name ?? null }; }),
  };
}

export interface Decision { what: string; why: string; by: string | null; worth: number | null; href: string }
/** The largest few on their own and the rest in one line, so that a long list never hides what matters. The order is kept. */
function few<T>(all: T[], most: number, worth: (x: T) => number, line: (x: T) => Decision, rest: (n: number, worth: number) => Decision): Decision[] {
  if (all.length <= most + 1) return all.map(line);
  const top = new Set([...all].sort((a, b) => worth(b) - worth(a)).slice(0, most)), others = all.filter((x) => !top.has(x));
  return [...all.filter((x) => top.has(x)).map(line), rest(others.length, sum(others, worth))];
}
/** What someone senior has to decide or keep an eye on, taken from the records rather than from memory. */
export async function decisions(ctx: Ctx, ahead?: Awaited<ReturnType<typeof cashForecast>> | null): Promise<Decision[]> {
  const out: Decision[] = [], on = (k: Parameters<typeof hasModule>[1]) => hasModule(ctx.org, k);
  const cashLow = ahead && Math.min(ahead.lowest.amount, ahead.lowestPlanned.amount);
  if (ahead && cashLow !== null && (cashLow as number) < 0) { const w = ahead.lowest.amount < 0 ? ahead.lowest : ahead.lowestPlanned; out.push({ what: 'Plan for a cash shortfall', why: `The forecast falls to ${whole(w.amount)}.`, by: w.week, worth: Math.abs(w.amount), href: '/banking/forecast' }); }
  if (on('contracts')) out.push(...few(await worthReviewing(ctx), 10, (r) => r.saving ?? 0, (r) => ({ what: `Decide about ${r.contract.title}`, why: `${capital(r.reasons.join('. ').replace(/(\. )([a-z])/g, (_, a, b) => a + b.toUpperCase()))}.`, by: r.days >= 0 ? r.notice : null, worth: r.saving || null, href: `/contracts/${r.contract.id}` }),
    (n, worth) => ({ what: `Decide about ${n} more contracts`, why: 'Each has a reason to look at it before it renews.', by: null, worth: worth || null, href: '/contracts' })));
  if (on('receivables')) {
    const old = (await openSales(ctx, ctx.today)).filter((x) => x.kind === 'invoice' && (x.disputed || daysBetween(x.due, ctx.today) > 60)), late = (d: string) => daysBetween(d, ctx.today);
    out.push(...few(old.filter((s) => s.disputed), 5, (s) => s.outstanding, (s) => ({ what: `Settle the dispute with ${s.party}`, why: `${s.number} is ${late(s.due) > 0 ? `${late(s.due)} days past its due date and the customer disputes it` : 'disputed by the customer'}.`, by: null, worth: s.outstanding, href: `/receivables/${s.id}` }),
      (n, worth) => ({ what: `Settle ${n} smaller disputes`, why: 'Customers dispute these invoices, so reminders have stopped.', by: null, worth, href: '/receivables?view=disputed' })));
    // One line for each customer, however many of their invoices are late.
    const owing = [...Map.groupBy(old.filter((s) => !s.disputed), (s) => s.party_id).values()].map((xs) => ({ party: xs[0].party, id: xs[0].party_id, xs, oldest: Math.max(...xs.map((x) => late(x.due))), worth: sum(xs, (x) => x.outstanding) }));
    out.push(...few(owing, 5, (o) => o.worth, (o) => ({ what: `Collect what ${o.party} owes`, why: o.xs.length === 1 ? `${o.xs[0].number} is ${o.oldest} days late.` : `${o.xs.length} invoices are over 60 days late, the oldest by ${o.oldest} days.`, by: null, worth: o.worth, href: o.xs.length === 1 ? `/receivables/${o.xs[0].id}` : `/receivables/customers/${o.id}` }),
      (n, worth) => ({ what: `Collect from ${n} more customers`, why: 'Each has an invoice over 60 days late.', by: null, worth, href: '/receivables?view=late' })));
  }
  if (on('budgeting')) {
    out.push(...few((await byAccount(ctx, ctx.today)).filter((x) => x.budget > 0 && x.available < 0 && -x.available > Math.max(50_000, x.budget * 0.05)).sort((a, b) => a.available - b.available), 5, (b) => -b.available, (b) => ({ what: `Bring ${b.name} back within budget, ${b.department}`, why: `Spending, orders and requests come to ${whole(b.budget - b.available)} against ${whole(b.budget)} for the year.`, by: null, worth: -b.available, href: `/reports/budget-position?department=${b.department_id}` }),
      (n, worth) => ({ what: `Bring ${n} more budgets back within their limits`, why: 'Spending, orders and requests come to more than the budget for the year.', by: null, worth, href: '/reports/budget-position' })));
    const [t] = await ctx.db.q<{ n: number; total: number }>("select count(*) as n, coalesce(sum(amount),0) as total from budget_transfers where org_id = $1 and status = 'requested'", [ctx.org.id]);
    if (t.n) out.push({ what: `Decide ${t.n === 1 ? 'a budget transfer' : `${t.n} budget transfers`}`, why: 'Someone has asked to move budget between accounts.', by: null, worth: t.total, href: '/budgets/transfers' });
  }
  if (on('payables')) {
    const up = (await priceChanges(ctx, yearOf(ctx, ctx.today).start, ctx.today)).filter((p) => p.extra >= 100_000);
    out.push(...few(up, 5, (p) => p.extra, (p) => ({ what: `Ask ${p.supplier} about their prices`, why: `${p.item} went from ${money(p.first)} to ${money(p.latest)}.`, by: null, worth: p.extra, href: '/reports/price-changes' }),
      (n, worth) => ({ what: `Look at ${n} more price rises`, why: 'Each has cost at least £1,000 more this year.', by: null, worth, href: '/reports/price-changes' })));
    const [h] = await ctx.db.q<{ n: number; total: number }>("select count(*) as n, coalesce(sum(gross),0) as total from ap_invoices where org_id = $1 and status = 'on_hold' and received_date < $2::date - 14", [ctx.org.id, ctx.today]);
    if (h.n) out.push({ what: `Clear ${h.n === 1 ? 'an invoice' : `${h.n} invoices`} held for over two weeks`, why: 'The supplier will not be paid until the difference is settled.', by: null, worth: h.total, href: '/reports/invoices-on-hold' });
  }
  return out;
}

export async function saveNote(ctx: Ctx, periodId: string, section: string, body: string): Promise<void> {
  need(ctx, 'packs.edit');
  if (!/^[a-z]{3,20}$/.test(section)) throw new UserError('That part of the pack does not exist.');
  if (body.length > 5_000) throw new UserError('Keep each note under 5,000 characters.');
  await inTx(ctx, async (c) => {
    const p = await one<Period>(c, 'select * from periods where org_id = $1 and id = $2', [c.org.id, periodId], 'That month was not found.');
    if (body.trim()) await c.db.q('insert into pack_notes (org_id, period_id, section, body, updated_by) values ($1,$2,$3,$4,$5) on conflict (org_id, period_id, section) do update set body = excluded.body, updated_by = excluded.updated_by', [c.org.id, p.id, section, body.trim(), c.userId]);
    else await c.db.q('delete from pack_notes where org_id = $1 and period_id = $2 and section = $3', [c.org.id, p.id, section]);
    await audit(c, 'period', p.id, 'pack_note', `Note on the ${p.name} pack ${body.trim() ? 'saved' : 'removed'}: ${section}`);
  });
}
/** Counted once a month, however many times the pack is downloaded. */
export async function packTaken(ctx: Ctx, p: Period, as: string): Promise<void> {
  await inTx(ctx, async (c) => {
    if (!(await maybe(c, "select 1 as x from automation_log where org_id = $1 and kind = 'pack' and entity_id = $2 limit 1", [c.org.id, p.id]))) await automated(asSystem(c), 'pack', 'period', p.id);
    await audit(c, 'period', p.id, 'pack_downloaded', `Management pack for ${p.name} downloaded as ${as}`);
  });
}
