import Link from 'next/link';
import { notFound } from 'next/navigation';
import { gave, p60s } from '../../do';
import { Field, Form, Open, Send } from '@/components/form';
import { More, limitOf } from '@/components/list';
import { Table } from '@/components/table';
import { Get, Head, Note, Sect } from '@/components/ui';
import { Who } from '@/components/who';
import { allowed } from '@/server/context';
import { type P60Line, p60List, p60Wait } from '@/server/domain/pay-papers';
import { employer } from '@/server/domain/pay-records';
import { taxYear, taxYearEnd, taxYearName } from '@/server/payroll/calendar';
import { YEARS } from '@/server/payroll/years';
import { Query, query, screen } from '@/server/session';
import { showDate } from '@/lib/dates';
import { money, sum } from '@/lib/money';

const count = (n: number, one: string, more = `${one}s`): string => `${n} ${n === 1 ? one : more}`, plain = (n: number): string => money(n, { symbol: false }), HOW = { online: 'in NewBooks', email: 'by email', paper: 'on paper' } as const;
const stands = (x: P60Line): string => (!x.form ? 'Not made yet' : x.changed ? 'The figures have changed since' : x.form.given_on ? `Given ${HOW[x.form.given_how!]} on ${showDate(x.form.given_on)}` : 'Made, to be given on paper');

/** P60s for one tax year, which is named after the calendar year it ends in. */
export default async function Year({ params, searchParams }: { params: Promise<{ year: string }>; searchParams: Query }) {
  const c = await screen('payroll.view', 'payroll'), { year: said } = await params, q = await query(searchParams), n = limitOf(q), e = await employer(c), year = +said;
  if (!e || !/^20\d\d$/.test(said) || !YEARS[year] || taxYearEnd(year) < e.starts_on) notFound();
  const run = allowed(c, 'payroll.run'), wait = await p60Wait(c, year), list = await p60List(c, year), end = taxYearEnd(year), years = Object.keys(YEARS).map(Number).filter((y) => taxYearEnd(y) >= e.starts_on && y <= taxYear(c.today) && y !== year);
  const todo = wait ? [] : list.filter((x) => !x.form || x.changed), made = list.filter((x) => x.form), paper = made.filter((x) => !x.form!.given_on && !x.changed), again = todo.filter((x) => x.form?.given_on).length;
  return <div className="page">
    <Head part="payment" kind="P60s" title={`P60s for ${taxYearName(year)}`} back={{ href: '/payroll', label: 'Pay runs' }} lead={`Everybody who works for you on ${showDate(end)} has to be given one by 31 May ${year}. It shows what they were paid in the tax year and what was taken from it.`} />
    {wait && <Note><p>{`They can't be made yet. ${wait}`}</p></Note>}
    {run && todo.length > 0 && <Sect title={again && again === todo.length ? 'Replace the ones that have changed' : 'Make them'} lead={`${again ? `The figures have changed since ${again === 1 ? 'one of them was given out, so it' : `${again} of them were given out, so they`} will be marked "Replacement", as HMRC asks. ` : ''}People who use NewBooks or have an email address get theirs at once. The rest are for you to print.`}><Form act={p60s}><input type="hidden" name="year" value={year} /><div className="buttons"><Send>{`Make ${count(todo.length, 'P60')}`}</Send></div></Form></Sect>}
    {made.length > 0 && <Sect title="Give them out" lead={paper.length ? `${count(paper.length, 'person gets', 'people get')} theirs on paper.` : 'Everybody has theirs.'}>
      <div className="buttons">{paper.length > 0 && <Get href={`/api/papers/p60s/${year}?paper=1`}>{`Print the ${paper.length === 1 ? 'one' : paper.length} on paper`}</Get>}<Get plain href={`/api/papers/p60s/${year}`}>Every P60 in one file</Get></div>
      {run && paper.length > 0 && <div className="below"><Open label="I have given them out"><Form act={gave}><Who name="form" label="Who has theirs" list={paper.map((x) => ({ id: x.form!.id, name: x.name, what: x.number }))} /><Field label="Day they had them"><input type="date" name="on" defaultValue={c.today} max={c.today} required /></Field><div className="buttons"><Send>Record it</Send></div></Form></Open></div>}</Sect>}
    <Sect title={wait && c.today <= end ? 'What they would say so far' : 'What they say'}><Table caption={`P60 figures for ${taxYearName(year)}`} rows={list.slice(0, n)} keyOf={(x) => x.employeeId} href={(x) => `/payroll/people/${x.employeeId}?view=forms`} empty="Nobody has been paid in this tax year yet." total={list.length ? { name: 'In all', pay: plain(sum(list, (x) => x.facts.here.pay)), tax: plain(sum(list, (x) => x.facts.here.tax)), ni: plain(sum(list, (x) => sum(x.facts.ni, (k) => k.employee))) } : undefined} cols={[
      { key: 'name', label: 'Name' }, { key: 'pay', label: 'Taxable pay', kind: 'money', cell: (x) => plain(x.facts.here.pay) }, { key: 'tax', label: 'Tax', kind: 'money', cell: (x) => plain(x.facts.here.tax) }, { key: 'ni', label: 'National Insurance', kind: 'money', cell: (x) => plain(sum(x.facts.ni, (k) => k.employee)) },
      ...(wait && !made.length ? [] : [{ key: 'form', label: 'P60', cell: (x: P60Line) => <>{x.form && <a href={`/api/papers/pay-form/${x.form.id}`}>Download</a>}<span className={x.form ? 'sub' : undefined}>{stands(x)}</span></> }])]} />
      <More rows={list} n={n} q={q} path={`/payroll/years/${year}`} /></Sect>
    {years.length > 0 && <p className="more">Other tax years: {years.map((y, i) => <span key={y}>{i > 0 && ', '}<Link href={`/payroll/years/${y}`}>{taxYearName(y)}</Link></span>)}</p>}
  </div>;
}
