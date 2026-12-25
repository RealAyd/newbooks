import Link from 'next/link';
import { redirect } from 'next/navigation';
import { journal } from '../../do';
import { Field, Form, Send } from '@/components/form';
import { JournalLines } from '@/components/lines';
import { Go, Note, Page, Sect } from '@/components/ui';
import { accountsFor, departmentList, fundList } from '@/server/choices';
import { byOnePerson } from '@/server/context';
import { again, oftenEntered } from '@/server/domain/again';
import { Query, found, isId, query, screen } from '@/server/session';
import { isDay, showDate } from '@/lib/dates';
import { full, listed } from '@/lib/words';

export default async function NewJournal({ searchParams }: { searchParams: Query }) {
  const c = await screen('journal.draft'), q = await query(searchParams), [accounts, departments, funds] = await Promise.all([accountsFor(c, 'coding'), departmentList(c), fundList(c)]);
  const instead = isId(q.instead), id = instead ? q.instead : isId(q.from) ? q.from : null;
  const old = id ? await found(again(c, id, { accounts, departments, funds }, { instead, into: isDay(q.month) ? q.month : undefined })) : null, often = id ? [] : await oftenEntered(c);
  // Its own page says what became of one that can't be used.
  if (id && !old) redirect(`/ledger/journals/${id}`);
  const was = old && `${old.from.number}, dated ${showDate(old.from.date)}`;
  return <Page title={old?.correction ? `Correct ${old.from.number}` : 'Enter a journal'} back={{ href: '/ledger/journals', label: 'Journals' }} lead={`${byOnePerson(c.org) ? 'It counts once it has been approved.' : 'Someone else has to approve it before it counts.'} Customer and supplier balances can't be changed here: enter an invoice or a credit note for those.`}>
    {old && <Note tone={old.why ? 'bad' : 'plain'}>
      {old.why && <p>{`It was turned down: ${full(old.why)}`}</p>}
      <p>{old.correction ? `This replaces ${old.from.number}${old.waiting ? ', which is withdrawn when you send this' : ''}. Any papers attached to it come too.` : `Filled in from ${was}. Check the date and every amount before you send it.`}</p>
      {old.gone.length > 0 && <p>{`${listed(old.gone)} can't be chosen any more, so choose something else where the gap is.`}</p>}
      {old.later && <><p>{`There is a more recent one: ${old.later.number}, dated ${showDate(old.later.date)}, ${old.later.description}.`}</p><div className="buttons"><Go plain href={`/ledger/journals/new?from=${old.later.id}${isDay(q.month) ? `&month=${q.month}` : ''}`}>Start from that one instead</Go></div></>}
    </Note>}
    {often.length > 0 && <Sect title="Start from one entered before" lead="The accounts, departments and amounts are filled in for you to check."><ul className="papers starts">{often.map((o) => <li key={o.last.id}><Link href={`/ledger/journals/new?from=${o.last.id}`}>{o.what}</Link><small>{`${o.last.number}, dated ${showDate(o.last.date)}`}</small></li>)}</ul></Sect>}
    <Form key={old?.from.id} act={journal} className="form wide-form">
      {old && <input type="hidden" name={old.correction ? 'replaces' : 'startedFrom'} value={old.from.id} />}
      <div className="row"><Field label="Date"><input type="date" name="date" required defaultValue={old?.date ?? c.today} /></Field><Field label="What it is for" wide><input name="description" required maxLength={300} placeholder="Move the training course to the right department" defaultValue={old?.description} /></Field></div>
      <JournalLines accounts={accounts} departments={departments} funds={funds} start={old?.lines} />
      <label className="tick"><input type="checkbox" name="reverse" defaultChecked={old?.reverse} /><span>Reverse it on the first day of the next month<small>For costs that belong to this month but will be billed later.</small></span></label>
      <div className="buttons"><Send>Send for approval</Send></div>
    </Form>
  </Page>;
}
