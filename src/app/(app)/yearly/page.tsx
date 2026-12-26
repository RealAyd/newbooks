import Link from 'next/link';
import { begin } from './do';
import { Form, Send } from '@/components/form';
import { Table } from '@/components/table';
import { Facts, Go, Note, Page, Sect } from '@/components/ui';
import { Stage } from '@/components/yearly';
import { allowed } from '@/server/context';
import { housed } from '@/server/domain/accounts-filing';
import { returnsGone } from '@/server/domain/ct-filing';
import { company, inOffice, missing, officers, registeredIn } from '@/server/domain/company';
import { type Year, years } from '@/server/domain/yearly';
import { screen } from '@/server/session';
import { longDate, showDate } from '@/lib/dates';
import { listed } from '@/lib/words';

const stage = (y: Year, at: Map<string, 'filed' | 'with'>) => (y.elsewhere ? 'elsewhere' : !y.accounts ? 'none' : (y.accounts.status === 'approved' && at.get(y.accounts.id)) || y.accounts.status);
export default async function Yearly() {
  const c = await screen('tax.view', 'tax');
  if (c.org.sector !== 'business') return <Page title="Yearly accounts"><Note>NewBooks makes the yearly accounts and the tax return of a small limited company. Academy trusts and charities follow other rules, so theirs aren&apos;t made here.</Note></Page>;
  const [co, people, all, at, gone] = await Promise.all([company(c), officers(c), years(c), housed(c), returnsGone(c)]), lacks = missing(co), edit = allowed(c, 'tax.edit'), ready = all.filter((y) => y.over && !y.accounts && !y.elsewhere).reverse();
  const now = people.filter((o) => inOffice(o, c.today)), directors = now.filter((o) => o.role === 'director');
  return <Page title="Yearly accounts" lead="Each year that has ended needs accounts for the shareholders and Companies House, and a tax return for HMRC. NewBooks prepares both from the ledger and asks only what the ledger can't know.">
    {lacks.length > 0 && <Note tone="hold">{`Before any accounts can be started, the company's details need ${listed(lacks)}. `}<Link href="/yearly/company">Fill them in</Link></Note>}
    {edit && !lacks.length && ready.map((y) => <Sect key={y.to} title={`The year to ${longDate(y.to)} has ended`} lead={`Companies House needs its accounts by ${showDate(y.due.accounts)}. The corporation tax is due by ${showDate(y.due.tax[0])}, and the tax return by ${showDate(y.due.returns)}.`}>
      <Form act={begin} label={`Start the accounts to ${showDate(y.to)}`}><input type="hidden" name="to" value={y.to} /><div className="buttons"><Send>{`Start the accounts to ${showDate(y.to)}`}</Send></div></Form></Sect>)}
    <Sect title="Every year">
      <Table caption="The company's years" rows={all} keyOf={(y) => y.to} href={(y) => (y.accounts ? `/yearly/${y.accounts.id}` : null)} empty="Nothing has been posted yet, so there is no year to show." cols={[
        { key: 'to', label: 'Year', cell: (y: Year) => `${showDate(y.from)} to ${showDate(y.to)}` },
        { key: 'state', label: 'Accounts', cell: (y: Year) => (y.over ? <Stage is={stage(y, at)} /> : 'Hasn\'t ended yet') },
        { key: 'kind', label: 'Kind', cell: (y: Year) => (y.accounts ? (y.accounts.framework === 'micro' ? 'Micro-entity' : 'Small company') : '') },
        { key: 'ch', label: 'Companies House by', cell: (y: Year) => showDate(y.due.accounts) }, { key: 'tax', label: 'Tax to pay by', cell: (y: Year) => y.due.tax.map((d) => showDate(d)).join(' and ') },
        { key: 'ret', label: 'Tax return by', cell: (y: Year) => showDate(y.due.returns) },
        { key: 'returns', label: 'Tax return', cell: (y: Year) => (y.returns.length ? y.returns.map((r) => <div key={r.id}><Link href={`/yearly/tax/${r.id}`}>{`To ${showDate(r.to)}`}</Link>{gone.get(r.id) === 'has' ? ', which HMRC has' : gone.get(r.id) === 'with' ? ', sent to HMRC' : r.status === 'final' ? ', declared' : ''}</div>) : '') }]} />
    </Sect>
    <Sect title="The company" aside={<Go plain href="/yearly/company">{edit ? 'Change its details' : 'Its details'}</Go>}>
      <Facts items={[['Name', co.name], ['Company number', co.number || 'Not given yet'], !!co.number && ['Registered in', registeredIn(co)], ['Formed on', co.formed_on ? longDate(co.formed_on) : 'Not given yet'], ['What it does', co.activity || 'Not given yet'],
        ['HMRC\'s reference', co.utr ?? 'Not given yet'], ['Directors', directors.length ? listed(directors.map((o) => o.name)) : 'Nobody is down as a director']]} />
      <p className="sub below">NewBooks makes the accounts of a company that is small enough to need no audit: a micro-entity or a small company. It doesn&apos;t make accounts for a group, a partnership, a charity, or a medium-sized, large or public company.</p>
    </Sect>
  </Page>;
}
