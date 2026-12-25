import Link from 'next/link';
import { fund as save } from './do';
import { Field, Form, Open, Send } from '@/components/form';
import { Table } from '@/components/table';
import { Page, Sect, Tell } from '@/components/ui';
import { allowed } from '@/server/context';
import { type FundPosition, fundPositions } from '@/server/domain/education';
import { yearOf } from '@/server/domain/ledger';
import { Query, isId, query, screen } from '@/server/session';
import { isDay, showDate } from '@/lib/dates';
import { acc, money, sum } from '@/lib/money';
import { full, upper } from '@/lib/words';

function FundForm({ f }: { f?: FundPosition }) {
  return <Form act={save} className="form">{f && <input type="hidden" name="id" value={f.id} />}
    <Field label="Code"><input name="code" required maxLength={12} defaultValue={f?.code} /></Field><Field label="Name"><input name="name" required maxLength={80} defaultValue={f?.name} /></Field>
    <Field label="Can it be spent on anything?"><select name="kind" defaultValue={f && !f.restricted ? 'general' : 'restricted'}><option value="restricted">No, only on its purpose</option><option value="general">Yes, it is unrestricted</option></select></Field>
    <Field label="What it is for" hint="Needed for a restricted fund." wide><input name="purpose" maxLength={300} defaultValue={f?.purpose ?? ''} /></Field>
    <div className="buttons"><Send>{f ? 'Save changes' : 'Add the fund'}</Send></div></Form>;
}
export default async function Funds({ searchParams }: { searchParams: Query }) {
  const c = await screen('education.view', 'education'), q = await query(searchParams), y = yearOf(c, c.today), from = isDay(q.from ?? '') ? q.from! : y.start, to = isDay(q.to ?? '') ? q.to! : c.today;
  const funds = await fundPositions(c, from, to), edit = allowed(c, 'education.edit'), held = sum(funds.filter((f) => f.restricted), (f) => f.balance), over = funds.filter((f) => f.restricted && f.balance < 0), one = isId(q.fund) ? funds.find((f) => f.id === q.fund) : undefined;
  const lines = one ? await c.db.q("select l.id, l.journal_id, l.number, l.date, coalesce(l.description, l.journal_description) as what, l.account_name as account, l.account_type as type, -l.amount as amount from ledger_lines l where l.org_id = $1 and l.fund_id = $2 and l.date between $3 and $4 and l.account_type in ('income','expense','equity') order by l.date desc, l.id desc limit 60", [c.org.id, one.id, from, to]) : [];
  return <Page title={one ? one.name : 'Funds'} back={one && { href: '/education', label: 'Funds' }} lead={one ? `${one.restricted ? `Restricted. ${full(upper(one.purpose ?? 'Its purpose isn\'t recorded'))}` : 'Unrestricted, so it can be spent on anything.'} ${one.balance < 0 ? `It is overspent by ${money(-one.balance)}.` : `${money(one.balance)} is held at ${showDate(to)}.`}` : over.length ? `${over.map((f) => f.name).join(' and ')} ${over.length === 1 ? 'has' : 'have'} been overspent. Restricted money is spent only on its purpose, so the rest has to come from another fund.` : `${money(held)} of restricted money is held at ${showDate(to)}. Each pound received is followed until it is spent on what it was given for.`}>
    <form className="filters" action="/education">{one && <input type="hidden" name="fund" value={one.id} />}<label className="field"><span>From</span><input type="date" name="from" defaultValue={from} /></label><label className="field"><span>To</span><input type="date" name="to" defaultValue={to} /></label><button className="btn" type="submit">Show</button>{!one && <Link href={`/reports/fund-statement?from=${from}&to=${to}`}>Open as a report</Link>}</form>
    {one ? <>
      <dl className="strip"><div><span>Brought forward</span><b>{money(one.opening)}</b></div><div><span>Received</span><b>{money(one.income)}</b></div><div><span>Spent</span><b>{money(one.spent)}</b></div><div><span>Held</span><b>{money(one.balance)}</b></div></dl>
      <Sect title="What moved it"><Table caption={`Entries in ${one.name}`} rows={lines} href={(r) => `/ledger/journals/${r.journal_id}`} cols={[{ key: 'number', label: 'Entry' }, { key: 'date', label: 'Date', kind: 'date' }, { key: 'what', label: 'What it was', wide: true }, { key: 'account', label: 'Account' }, { key: 'amount', label: 'In, or out if negative', kind: 'money' }]} empty="Nothing went in or out between these dates." />{lines.length === 60 && <p className="more">The newest 60 are shown. Choose shorter dates to see others.</p>}</Sect>
      {edit && <Sect title="Details"><Open label="Change this fund"><FundForm f={one} /></Open></Sect>}
    </> : <>
      <Table caption="Funds" rows={funds} href={(f) => `/education?fund=${f.id}&from=${from}&to=${to}`} cols={[{ key: 'name', label: 'Fund', }, { key: 'restricted', label: 'Type', cell: (f) => (f.restricted ? f.balance < 0 ? <Tell tone="bad">Overspent</Tell> : 'Restricted' : 'Unrestricted') }, { key: 'purpose', label: 'What it is for', wide: true }, { key: 'opening', label: 'Brought forward', kind: 'money' }, { key: 'income', label: 'Received', kind: 'money' }, { key: 'spent', label: 'Spent', kind: 'money' }, { key: 'balance', label: 'Held', kind: 'money' }]} total={{ name: 'Total', opening: acc(sum(funds, (f) => f.opening)), income: acc(sum(funds, (f) => f.income)), spent: acc(sum(funds, (f) => f.spent)), balance: acc(sum(funds, (f) => f.balance)) }} empty="No funds yet. Add one for each grant that can only be spent on its purpose." />
      {edit && <div className="sect"><Open label="Add a fund"><FundForm /></Open></div>}
    </>}
  </Page>;
}
