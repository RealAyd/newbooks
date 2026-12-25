import { journal } from '../../do';
import { Field, Form, Send } from '@/components/form';
import { JournalLines } from '@/components/lines';
import { Page } from '@/components/ui';
import { accountsFor, departmentList, fundList } from '@/server/choices';
import { screen } from '@/server/session';

export default async function NewJournal() {
  const c = await screen('journal.draft'), [accounts, departments, funds] = await Promise.all([accountsFor(c, 'coding'), departmentList(c), fundList(c)]);
  return <Page title="Enter a journal" back={{ href: '/ledger/journals', label: 'Journals' }} lead="Someone else has to approve it before it counts. Customer and supplier balances can't be changed here: enter an invoice or a credit note for those.">
    <Form act={journal} className="form wide-form">
      <div className="row"><Field label="Date"><input type="date" name="date" required defaultValue={c.today} /></Field><Field label="What it is for" wide><input name="description" required maxLength={300} placeholder="Move the training course to the right department" /></Field></div>
      <JournalLines accounts={accounts} departments={departments} funds={funds} />
      <label className="tick"><input type="checkbox" name="reverse" /><span>Reverse it on the first day of the next month<small>For costs that belong to this month but will be billed later.</small></span></label>
      <div className="buttons"><Send>Send for approval</Send></div>
    </Form>
  </Page>;
}
