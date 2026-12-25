import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { Chart } from '@/components/chart';
import { Filters } from '@/components/form';
import { Options, Pick } from '@/components/lines';
import { linkTo } from '@/components/list';
import { Print } from '@/components/print';
import { ResultTable } from '@/components/table';
import { Page } from '@/components/ui';
import { accountsFor, bankList, customerList, departmentList, supplierList } from '@/server/choices';
import { Ctx, Forbidden, UserError } from '@/server/context';
import { yearOf } from '@/server/domain/ledger';
import { covers, findReport, params as fill, run } from '@/server/reports';
import { chartFor } from '@/server/reports/charts';
import { Need, isList, narrow } from '@/server/reports/types';
import { lastMonth } from '@/server/reports/variance';
import { Query, isId, query, screen } from '@/server/session';
import { addDays, addMonths, startOfMonth } from '@/lib/dates';
import { full } from '@/lib/words';

const WHO: Partial<Record<Need, [string, string, (c: Ctx) => Promise<Pick[]>]>> = { department: ['Department', 'All departments', departmentList], account: ['Account', 'Choose an account', (c) => accountsFor(c, 'all')], supplier: ['Supplier', 'Choose a supplier', supplierList], customer: ['Customer', 'Choose a customer', customerList], bank: ['Bank account', 'Choose an account', bankList] };
const NEEDED: Need[] = ['account', 'supplier', 'customer'], NOBODY: Partial<Record<Need, string>> = { supplier: 'You have no suppliers yet, so there is nothing to show.', customer: 'You have no customers yet, so there is nothing to show.' };
/** Periods people ask for by name. Choosing one fills in both dates. */
function spans(c: Ctx): { id: string; label: string }[] {
  const y = yearOf(c, c.today), m = lastMonth(c), month = startOfMonth(c.today), into = Math.floor(((Number(month.slice(5, 7)) - Number(y.start.slice(5, 7)) + 12) % 12) / 3) * 3, quarter = addMonths(y.start, into), last = yearOf(c, addDays(y.start, -1));
  return ([['Last month', m.from, m.to], ['This month so far', month, c.today], ['This quarter so far', quarter, c.today], ['Last quarter', addMonths(quarter, -3), addDays(quarter, -1)], [`This year so far (${y.label})`, y.start, c.today], [`Last year (${last.label})`, last.start, last.end]] as const).map(([label, a, b]) => ({ id: `${a}_${b}`, label }));
}
export default async function ReportPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Query }) {
  const c = await screen('reports.view'), { id } = await params, q = await query(searchParams), here = `/reports/${id}`;
  let r; try { r = findReport(c, id); } catch (e) { if (e instanceof Forbidden) redirect('/not-allowed'); if (e instanceof UserError) notFound(); throw e; }
  const named = q.period?.match(/^(\d{4}-\d\d-\d\d)_(\d{4}-\d\d-\d\d)$/);
  if (named) redirect(linkTo(here, { ...q, period: null, from: named[1], to: named[2] }));
  const lists = await Promise.all(r.needs.filter((n) => WHO[n]).map(async (n) => ({ need: n, label: WHO[n]![0], none: WHO[n]![1], list: await WHO[n]![2](c) })));
  // A bank report starts with the first account. The others need someone to say whose they want.
  if (r.needs.includes('bank') && !isId(q.bank)) q.bank = lists.find((l) => l.need === 'bank')?.list[0]?.id ?? '';
  const missing = r.needs.find((n) => NEEDED.includes(n) && !isId(q[n]));
  let done: Awaited<ReturnType<typeof run>> | null = null, wrong: string | null = null;
  if (!missing) try { done = await run(c, id, q); } catch (e) { if (!(e instanceof UserError)) throw e; wrong = e.message; }
  let p = done?.params; if (!p) try { p = fill(c, r, q); } catch { p = fill(c, r, {}); }
  const result = done && narrow(done.result, q), n = q.all ? 5000 : 300, chart = done && !q.find ? chartFor(id, done.result) : null, list = done && isList(done.result), now = r.needs.includes('range') ? spans(c) : [], span = `${p.from}_${p.to}`;
  const keep = { from: r.needs.includes('range') ? p.from : null, to: r.needs.includes('range') ? p.to : null, at: r.needs.includes('date') ? p.at : null, ...Object.fromEntries(lists.map((l) => [l.need, q[l.need]])), find: q.find, sort: q.sort };
  return <Page title={r.title} back={{ href: '/reports', label: 'Reports' }} lead={done?.result.headline ? full(done.result.headline) : `${r.what}.`} actions={done && result!.rows.length > 0 && <><a className="btn main" href={linkTo(`/api/reports/${id}`, { ...keep, format: 'xlsx' })} download>Download for Excel</a><a className="btn" href={linkTo(`/api/reports/${id}`, { ...keep, format: 'csv' })} download>CSV</a><Print /></>}>
    <p className="print-only">{`${c.org.name}. ${covers(r, p, c.today)}.`}</p>
    {(r.needs.length > 0 || list) && <Filters action={here}>
      {lists.map((l) => <label className="field" key={l.need}><span>{l.label}</span><select name={l.need} defaultValue={q[l.need] ?? ''} key={q[l.need]}>{l.need === 'bank' ? <Options list={l.list} /> : <Options list={l.list} none={l.none} />}</select></label>)}
      {r.needs.includes('range') && <><label className="field"><span>Period</span><select name="period" defaultValue={now.some((s) => s.id === span) ? span : ''} key={span}><option value="">Between two dates</option>{now.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}</select></label><label className="field"><span>From</span><input type="date" name="from" defaultValue={p.from} key={p.from} /></label><label className="field"><span>To</span><input type="date" name="to" defaultValue={p.to} key={`t${p.to}`} /></label></>}
      {r.needs.includes('date') && <label className="field"><span>At the end of</span><input type="date" name="at" defaultValue={p.at} key={p.at} /></label>}
      {list && <label className="field search"><span>Find in this report</span><input type="search" name="find" defaultValue={q.find} /></label>}{q.sort && <input type="hidden" name="sort" value={q.sort} />}
      <button className="btn" type="submit">Show</button>
    </Filters>}
    {missing && <p className="empty">{(!lists.find((l) => l.need === missing)?.list.length && NOBODY[missing]) || `${WHO[missing]![1]} to see this report.`}</p>}{wrong && <p className="empty">{wrong}</p>}
    {chart && <Chart chart={chart} />}
    {result && <>{q.find && list && <p className="more">{`${result.rows.length} of ${done!.result.rows.length} rows match “${q.find.trim()}”.`}</p>}<div className={`sect report ${result.cols.length > 8 ? 'many' : ''}`}><ResultTable result={result} caption={r.title} limit={n} sort={list ? { by: q.sort ?? '', to: (sort) => linkTo(here, { ...keep, sort }) } : undefined} /></div></>}
    {result && result.rows.length > n && <p className="more">{`The first ${n} of ${result.rows.length} rows are shown. The downloads have them all. `}<Link href={linkTo(here, { ...keep, all: '1' })} scroll={false}>Show every row</Link></p>}
    {done?.result.notes?.map((t) => <p className="more" key={t}>{t}</p>)}
  </Page>;
}
