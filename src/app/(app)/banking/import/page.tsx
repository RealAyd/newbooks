import { bring } from '../do';
import { Field, Form, Send } from '@/components/form';
import { Options } from '@/components/lines';
import { Empty, Note, Page, Sect } from '@/components/ui';
import { bankList } from '@/server/choices';
import { bankLinks } from '@/server/domain/feeds';
import { Query, isId, query, screen } from '@/server/session';
import { showDate } from '@/lib/dates';

export default async function Import({ searchParams }: { searchParams: Query }) {
  const c = await screen('bank.process', 'banking'), q = await query(searchParams), banks = await bankList(c);
  const fed = (await bankLinks(c)).flatMap((b) => (b.link.status === 'off' ? [] : b.feeds.filter((f) => f.bank_account_id && f.from_day).map((f) => ({ name: banks.find((x) => x.id === f.bank_account_id)?.label ?? 'A bank account', from: f.from_day! }))));
  return <Page narrow title="Import a bank statement" back={{ href: isId(q.account) ? `/banking?account=${q.account}` : '/banking', label: 'Bank accounts' }} lead="Download the transactions from your bank as a CSV file and choose it here. Lines that are already in NewBooks are skipped, so the dates can overlap.">
    {fed.map((f) => <Note key={f.name}>{`Lines for ${f.name} come from the bank by themselves from ${showDate(f.from)} on. A file can only fill in the days before that.`}</Note>)}
    {banks.length ? <Form act={bring}><Field label="Bank account"><select name="bank" defaultValue={isId(q.account) ? q.account : banks[0].id}><Options list={banks} /></select></Field><Field label="Statement file"><input type="file" name="file" accept=".csv,text/csv" required /></Field><div className="buttons"><Send>Import and match</Send></div></Form> : <Empty>Add a bank account in settings first.</Empty>}
    <Sect title="What the file needs"><ul className="prose"><li>A row of headings, then one row for each transaction.</li><li>A date column, as day/month/year.</li><li>A description column.</li>{banks.some((b) => b.currency !== 'GBP') && <li>Only lines in the account&apos;s own currency.</li>}<li>One amount column with payments as minus figures, or separate columns for paid in and paid out.</li></ul></Sect>
    <Sect title="What happens next"><ul className="prose"><li>Payments and receipts are matched when only one entry fits.</li><li>A customer payment that quotes an invoice is recorded and set against it.</li><li>Regular lines with a rule are posted.</li><li>Anything uncertain is left for you, with a suggestion where there is one.</li></ul></Sect>
  </Page>;
}
