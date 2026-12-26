import { notFound } from 'next/navigation';
import { line } from './do';
import { Field, Form, Send } from '@/components/form';
import { Table } from '@/components/table';
import { Go, Note, Page, Sect } from '@/components/ui';
import { STAND_INS, remembered } from '@/server/connect/practice';
import type { PracticeBank } from '@/server/connect/practice/bank-feed';
import { practises } from '@/server/connect/services';
import { screen } from '@/server/session';
import { money } from '@/lib/money';

/** The practice bank's own side, for a demonstration: what is on each statement there, and a way to make something happen. */
export default async function Bank() {
  const c = await screen('bank.view', 'banking');
  if (!practises(c.org)) notFound();
  const s = (await remembered<PracticeBank>(c, 'bank_feed')) ?? (await STAND_INS.bank_feed.start(c) as PracticeBank);
  return <Page narrow title="The practice bank" back={{ href: '/banking/feeds', label: 'Bank feeds' }} lead={`${c.org.name} ${c.org.settings.trial ? 'is a trial copy' : 'is a demonstration'}, so its bank is a practice copy that is part of NewBooks. This page is the bank's side of it. Nothing here is real, and nothing leaves.`}>
    <Note>With real records, this is where the bank itself would be: customers pay in, direct debits go out, and each morning NewBooks reads what happened.</Note>
    <Sect title="Make something happen at the bank" lead="Put a line on a statement, then fetch the latest lines from Bank accounts to see NewBooks read and match it.">
      <Form act={line} label="A line on the statement">
        <div className="row"><Field label="Account"><select name="account">{s.accounts.map((a) => <option key={a.id} value={a.id}>{`${a.name}, ${a.number}`}</option>)}</select></Field><Field label="On"><input type="date" name="on" defaultValue={c.today} max={c.today} required /></Field></div>
        <div className="row"><Field label="What the statement says" wide><input name="text" maxLength={80} required placeholder="FASTER PAYMENT INV-0042" /></Field></div>
        <div className="row"><Field label="Amount"><input name="amount" className="n" inputMode="decimal" required /></Field><label className="field"><span>It was</span><select name="way"><option value="in">Paid in</option><option value="out">Paid out</option></select></label></div>
        <div className="buttons"><Send>Put it on the statement</Send><Go plain href="/banking">Bank accounts</Go></div></Form>
    </Sect>
    {s.accounts.map((a) => { const total = a.opening + a.lines.reduce((t, l) => t + l.amount, 0), last = a.lines.slice(-8).reverse();
      return <Sect key={a.id} title={a.name} lead={`Sort code ${a.sort_code.replace(/(\d\d)(\d\d)(\d\d)/, '$1-$2-$3')}, account ${a.number}. ${money(total)} is in it.`}>
        <Table caption={`The last lines of ${a.name}`} rows={last} keyOf={(_, i) => String(i)} empty="Nothing has happened on this account." cols={[{ key: 'date', label: 'Date', kind: 'date' }, { key: 'text', label: 'On the statement', wide: true }, { key: 'amount', label: 'Amount', kind: 'money' }]} /></Sect>; })}
  </Page>;
}
