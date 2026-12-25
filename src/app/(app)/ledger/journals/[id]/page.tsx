import Link from 'next/link';
import { decideOne, undo } from '../../do';
import { Field, Form, Open, Send } from '@/components/form';
import { Papers } from '@/components/papers';
import { Table } from '@/components/table';
import { History, Slips } from '@/components/trail';
import { Facts, Head, Note, Sect, Status } from '@/components/ui';
import { allowed, UserError } from '@/server/context';
import { one, second, whose } from '@/server/core';
import { eventsFor, trail } from '@/server/domain/trail';
import { SOURCES } from '@/server/reports/accounts';
import { found, idOf, screen } from '@/server/session';
import { showDate } from '@/lib/dates';
import { money, sum } from '@/lib/money';

export default async function JournalPage({ params }: { params: Promise<{ id: string }> }) {
  const c = await screen('ledger.view'), id = await idOf(params);
  const j = await found(one(c, 'select j.*, p.name as period, p.status as period_status, u.name as prepared, w.name as posted, o.number as reverses, r.number as undone from journals j join periods p on p.id = j.period_id left join users u on u.id = j.created_by left join users w on w.id = j.posted_by left join journals o on o.id = j.reversal_of left join journals r on r.id = j.reversed_by where j.org_id = $1 and j.id = $2', [c.org.id, id]));
  const [lines, events, from] = await Promise.all([
    c.db.q('select l.*, a.code, a.name as account, a.type, d.name as department, f.name as fund, coalesce(s.name, u.name) as party from journal_lines l join accounts a on a.id = l.account_id left join departments d on d.id = l.department_id left join funds f on f.id = l.fund_id left join suppliers s on s.id = l.supplier_id left join customers u on u.id = l.customer_id where l.org_id = $1 and l.journal_id = $2 order by l.line_no', [c.org.id, id]),
    eventsFor(c, [id]),
    // Entries that stand alone have no document to show.
    trail(c, 'journal', id).catch((e) => { if (e instanceof UserError) return null; throw e; }),
  ]);
  // A cost straight from the bank, or from a journal, can cover later months too.
  const spread = ['manual', 'bank'].includes(j.source) && j.status === 'posted' && !j.reversed_by && allowed(c, 'journal.draft') && lines.some((l) => (l.type === 'expense' && l.debit) || (l.type === 'income' && l.credit));
  const manual = j.source === 'manual', total = sum(lines, (l) => l.debit), can = j.status === 'pending' && allowed(c, 'journal.approve'), may = can && (await second(c, 'journal.approve', j.created_by, 'You prepared this, so someone else needs to approve it.'));
  return <div className="page">
    <Head part="journal" kind={manual ? 'Journal' : `Journal, ${(SOURCES[j.source] ?? j.source).toLowerCase()}`} number={j.number} title={j.description} back={{ href: '/ledger/journals', label: 'Journals' }} status={<Status of="journal" is={j.status} />} lead={`${money(total)} on ${showDate(j.date)}.`} />
    {from && <Slips slips={from.slips} />}
    <div className="main-side sect">
      <div>
        {may && may.why && <Note tone="hold"><p>{may.why}</p></Note>}
        {may && may.ok && <Sect title="Your decision"><Form act={decideOne}><input type="hidden" name="id" value={id} /><Field label="Comment" hint="Needed only if you decline it."><textarea name="comment" maxLength={600} /></Field><div className="buttons"><Send name="do" value="approve">Approve and post</Send><Send kind="stop" name="do" value="decline">Decline</Send></div></Form></Sect>}
        {j.status === 'pending' && !can && <Note tone="hold"><p>{`It has no effect on the accounts until ${await whose(c, 'finance_manager', 'journal.approve')} approves it.`}</p></Note>}
        {j.undone && <Note><p>This was reversed by <Link href={`/ledger/journals/${j.reversed_by}`}>{j.undone}</Link>, so the two cancel out.</p></Note>}
        <Sect title="Entries"><Table caption="Entries" rows={lines} cols={[{ key: 'account', label: 'Account', cell: (l) => <><Link href={`/ledger/accounts/${l.account_id}`}>{`${l.code} ${l.account}`}</Link><span className="sub">{[l.department, l.fund, l.party].filter(Boolean).join(', ')}</span></> }, { key: 'description', label: 'Details', wide: true }, { key: 'debit', label: 'Debit', kind: 'money', cell: (l) => (l.debit ? money(l.debit, { symbol: false }) : '') }, { key: 'credit', label: 'Credit', kind: 'money', cell: (l) => (l.credit ? money(l.credit, { symbol: false }) : '') }]} total={{ account: 'Total', debit: money(total, { symbol: false }), credit: money(sum(lines, (l) => l.credit), { symbol: false }) }} />{j.source === 'prepayment' ? <p className="more"><Link href="/advance">What each amount is for, and what is still waiting</Link></p> : spread && <p className="more"><Link href={`/advance/new?journal=${id}`}>Share it over several months</Link></p>}</Sect>
        {j.status === 'posted' && !j.reversed_by && ['manual', 'accrual'].includes(j.source) && allowed(c, 'journal.approve') && <Sect title="Put it right" lead="A posted journal can't be edited. Reversing it posts the opposite entries, and both stay on the record."><Open label="Reverse this journal"><Form act={undo}><input type="hidden" name="id" value={id} /><Field label="Date" hint={j.period_status === 'closed' ? `${j.period} is closed, so use a date in an open month.` : undefined}><input type="date" name="date" required defaultValue={j.period_status === 'closed' ? c.today : j.date} /></Field><Field label="Why"><input name="reason" required maxLength={300} /></Field><div className="buttons"><Send>Post the reversal</Send></div></Form></Open></Sect>}
        {events.length > 0 && <Sect title="What happened"><History events={events} /></Sect>}
      </div>
      <div>
        <Sect title="Details"><Facts items={[['Month', `${j.period}, ${j.period_status}`], ['Prepared by', manual ? j.prepared : 'NewBooks'], ['Approved by', manual && j.status === 'posted' && j.posted], ['Reverses itself on', !j.reversed_by && j.auto_reverse_on && showDate(j.auto_reverse_on)], ['Reverses', j.reverses && <Link key="r" href={`/ledger/journals/${j.reversal_of}`}>{j.reverses}</Link>], ['Reversed by', j.undone && <Link key="u" href={`/ledger/journals/${j.reversed_by}`}>{j.undone}</Link>]]} /></Sect>
        <Sect title="Papers"><Papers c={c} type="journal" id={id} add={allowed(c, 'documents.add')} none={manual ? 'Add whatever shows why this was needed. An auditor will ask.' : 'The papers are with the document this came from.'} /></Sect>
        {allowed(c, 'audit.view') && from && <p className="more"><a href={`/api/evidence/journal/${id}`} download>Download the evidence</a></p>}
      </div>
    </div>
  </div>;
}
