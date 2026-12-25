import Link from 'next/link';
import { add } from '../do';
import { Field, Form, Send } from '@/components/form';
import { Options } from '@/components/lines';
import { Note, Page } from '@/components/ui';
import { accountsFor, customerList, departmentList, fundList, supplierList } from '@/server/choices';
import { coverOf, schoolYear } from '@/server/domain/cover';
import { Query, isId, query, screen } from '@/server/session';
import { showDate } from '@/lib/dates';
import { money } from '@/lib/money';

export default async function NewAdvance({ searchParams }: { searchParams: Query }) {
  const c = await screen('journal.draft'), q = await query(searchParams);
  const [accounts, departments, funds, suppliers, customers, lines] = await Promise.all([accountsFor(c, 'all'), departmentList(c), fundList(c), supplierList(c), customerList(c),
    isId(q.journal) ? c.db.q("select l.id, l.account_id, l.department_id, l.fund_id, coalesce(l.supplier_id, l.customer_id) as party, l.debit + l.credit as amount, coalesce(l.description, j.description) as description, j.id as journal_id, j.number, j.date from journal_lines l join journals j on j.id = l.journal_id join accounts a on a.id = l.account_id where l.org_id = $1 and l.journal_id = $2 and j.status = 'posted' and j.reversed_by is null and ((a.type = 'expense' and l.debit > 0) or (a.type = 'income' and l.credit > 0)) order by l.line_no", [c.org.id, q.journal]) : []]);
  const l = lines.find((x) => x.id === q.line) ?? lines[0], covers = l && coverOf(l.description, l.date, schoolYear(c));
  return <Page narrow title="Add something paid in advance" back={{ href: '/advance', label: 'Paid in advance' }} lead="For a cost or income that isn't on a bill or a sales invoice in NewBooks, such as a card payment. Those are shared out from their own pages.">
    {l && <Note><p>{`From journal ${l.number}, ${showDate(l.date)}. `}<Link href={`/ledger/journals/${l.journal_id}`}>Open the journal</Link></p>{lines.length > 1 && <p>{'It has more than one line like this: '}{lines.filter((x) => x !== l).map((x) => <Link key={x.id} href={`/advance/new?journal=${x.journal_id}&line=${x.id}`}>{`${x.description}, ${money(x.amount)} `}</Link>)}</p>}</Note>}
    <Form key={l?.id ?? 'new'} act={add} className="form sect">
      <div className="row"><Field label="What it is for" wide><input name="description" required maxLength={200} defaultValue={l?.description} /></Field>
        <Field label="Account" hint="Where the cost or the income belongs."><select name="account" required defaultValue={l?.account_id ?? ''}><Options list={accounts.filter((a) => a.group === 'Costs' || a.group === 'Income')} none="Choose" /></select></Field>
        <Field label="Supplier or customer"><select name="party" defaultValue={l?.party ?? ''}><Options list={[...suppliers.map((s) => ({ ...s, group: 'Suppliers' })), ...customers.map((s) => ({ ...s, group: 'Customers' }))]} none="Nobody in particular" /></select></Field>
        <Field label="Department"><select name="department" defaultValue={l?.department_id ?? ''}><Options list={departments} none="None" /></select></Field>
        {funds.length > 0 && <Field label="Fund"><select name="fund" defaultValue={l?.fund_id ?? ''}><Options list={funds} none="No fund" /></select></Field>}
        <Field label="Amount"><input name="amount" className="n" inputMode="decimal" required placeholder="0.00" defaultValue={l ? money(l.amount, { symbol: false }) : undefined} /></Field>
        <Field label="First day it covers"><input type="date" name="from" required defaultValue={covers?.from} /></Field><Field label="Last day it covers"><input type="date" name="to" required defaultValue={covers?.to} /></Field>
        <Field label="Day it went into the ledger" hint="The date of the payment or the journal."><input type="date" name="posted" required max={c.today} defaultValue={l?.date ?? c.today} /></Field></div>
      {!l && <label className="tick"><input type="checkbox" name="waiting" value="yes" /><span>It is already in prepayments or deferred income<small>For a balance from another system, or one posted by journal. Enter only what is left, and the days still to come.</small></span></label>}
      <div className="buttons"><Send>Add it</Send></div>
    </Form>
  </Page>;
}
