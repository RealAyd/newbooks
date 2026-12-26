import Link from 'next/link';
import { decideOne, takeBack, undo } from '../../do';
import { Declined, InPlaceOf } from '@/components/declined';
import { Field, Form, Open, Send } from '@/components/form';
import { Papers } from '@/components/papers';
import { Table } from '@/components/table';
import { History, Slips } from '@/components/trail';
import { Facts, Go, Head, Note, Sect, Status } from '@/components/ui';
import { allowed, UserError } from '@/server/context';
import { one, second, whose } from '@/server/core';
import { background } from '@/server/domain/again';
import { FATE, OUT_BY, correctable } from '@/server/domain/ledger';
import { eventsFor, trail } from '@/server/domain/trail';
import { SOURCES } from '@/server/reports/accounts';
import { found, idOf, screen } from '@/server/session';
import { showDate } from '@/lib/dates';
import { money, sum } from '@/lib/money';

export default async function JournalPage({ params }: { params: Promise<{ id: string }> }) {
  const c = await screen('ledger.view'), id = await idOf(params);
  const j = await found(one(c, `select j.*, p.name as period, p.status as period_status, u.name as prepared, w.name as posted, d.name as declined, o.number as reverses, r.number as undone, r.date as undone_on, k.number as older, s.number as started, ${FATE}, ${OUT_BY} from journals j join periods p on p.id = j.period_id left join users u on u.id = j.created_by left join users w on w.id = j.posted_by left join users d on d.id = j.declined_by left join journals o on o.id = j.reversal_of left join journals r on r.id = j.reversed_by left join journals k on k.id = j.replaces left join journals s on s.id = j.started_from where j.org_id = $1 and j.id = $2`, [c.org.id, id]));
  const [lines, events, from, [next], about] = await Promise.all([
    c.db.q('select l.*, a.code, a.name as account, a.type, d.name as department, f.name as fund, coalesce(s.name, u.name) as party from journal_lines l join accounts a on a.id = l.account_id left join departments d on d.id = l.department_id left join funds f on f.id = l.fund_id left join suppliers s on s.id = l.supplier_id left join customers u on u.id = l.customer_id where l.org_id = $1 and l.journal_id = $2 order by l.line_no', [c.org.id, id]),
    eventsFor(c, [id]),
    // Entries that stand alone have no document to show.
    trail(c, 'journal', id).catch((e) => { if (e instanceof UserError) return null; throw e; }),
    c.db.q<{ id: string; number: string }>("select id, number from journals where org_id = $1 and started_from = $2 and status in ('pending','posted') order by date desc, number desc limit 1", [c.org.id, id]),
    j.status === 'pending' ? background(c, id) : null,
  ]);
  // A cost straight from the bank, or from a journal, can cover later months too.
  const draft = allowed(c, 'journal.draft'), spread = ['manual', 'bank'].includes(j.source) && j.status === 'posted' && !j.reversed_by && draft && lines.some((l) => (l.type === 'expense' && l.debit) || (l.type === 'income' && l.credit));
  const manual = j.source === 'manual', total = sum(lines, (l) => l.debit), can = j.status === 'pending' && allowed(c, 'journal.approve'), may = can && (await second(c, 'journal.approve', j.created_by, 'You prepared this, so someone else needs to approve it.'));
  // It ends itself when the entry that cancels it was posted because it was asked to, and not to put something right.
  const ends = j.undone && !j.taken_out, own = j.status === 'pending' && j.created_by === c.userId, fix = draft && correctable(c, j as never), correct = `/ledger/journals/new?instead=${id}`, closed = j.period_status === 'closed';
  const Correct = () => (fix ? <div className="buttons"><Go href={correct}>Correct it and send it again</Go></div> : null);
  return <div className="page">
    <Head part="journal" kind={manual ? 'Journal' : `Journal, ${(SOURCES[j.source] ?? j.source).toLowerCase()}`} number={j.number} title={j.description} back={{ href: '/ledger/journals', label: 'Journals' }} status={<Status of="journal" is={j.status} />} lead={`${money(total)} on ${showDate(j.date)}.`}
      actions={<>{own && fix && <><Go plain href={correct}>Correct it</Go><Form act={takeBack} className="plain-form" sure={`Withdraw ${j.number}?`}><input type="hidden" name="id" value={id} /><Send kind="plain">Withdraw</Send></Form></>}{manual && draft && j.status === 'posted' && !j.taken_out && <Go plain href={`/ledger/journals/new?from=${id}`}>Use this journal again</Go>}</>} />
    {from && <Slips slips={from.slips} />}
    <div className="main-side sect">
      <div>
        {j.status === 'rejected' && <Declined c={c} entity="journal" id={id} by={j.declined} why={j.declined_why} newer={j.corrected_by && { href: `/ledger/journals/${j.corrected_by}`, number: j.corrected_number, says: 'It was corrected and sent again, as' }}>{fix && <Go href={correct}>Correct it and send it again</Go>}</Declined>}
        {j.status === 'withdrawn' && <Note><p>{`${j.number} was withdrawn before anybody approved it, so it never counted.`}{j.corrected_by && <> <Link href={`/ledger/journals/${j.corrected_by}`}>{j.corrected_number}</Link> takes its place.</>}</p><Correct /></Note>}
        {may && may.why && <Note tone="hold"><p>{may.why}</p></Note>}
        {about && <InPlaceOf before={about.before} href={(x) => `/ledger/journals/${x}`}>{about.unchanged && ' None of the amounts or accounts have changed.'}</InPlaceOf>}
        {about?.from && <Note><p>Filled in from <Link href={`/ledger/journals/${about.from.id}`}>{about.from.number}</Link>{`, dated ${showDate(about.from.date)}, which came to ${money(about.from.total)}.${about.from.same ? ' Every amount is the same.' : ''}`}</p></Note>}
        {!!about?.like.length && <Note tone="hold"><p>{about.like.slice(0, 3).map((x, i) => <span key={x.id}>{i > 0 && ', and '}<Link href={`/ledger/journals/${x.id}`}>{x.number}</Link>{`, dated ${showDate(x.date)}`}</span>)}{`, ${about.like.length === 1 ? 'looks' : 'look'} like the same entry. Check that this isn't being entered twice.`}</p></Note>}
        {may && may.ok && <Sect title="Your decision"><Form act={decideOne}><input type="hidden" name="id" value={id} /><Field label="Comment" hint="Needed only if you decline it."><textarea name="comment" maxLength={600} /></Field><div className="buttons"><Send name="do" value="approve">Approve and post</Send><Send kind="stop" name="do" value="decline">Decline</Send></div></Form></Sect>}
        {j.status === 'pending' && !can && <Note tone="hold"><p>{`It has no effect on the accounts until ${await whose(c, 'finance_manager', 'journal.approve')} approves it.`}</p></Note>}
        {(j.undone || j.out_id) && <Note><p>{ends ? <>It comes out again on {showDate(j.undone_on)}, in <Link href={`/ledger/journals/${j.reversed_by}`}>{j.undone}</Link>.</> : <>This was reversed by <Link href={`/ledger/journals/${j.out_id}`}>{j.out_number}</Link>, so it no longer counts.</>}{j.corrected_by && <> <Link href={`/ledger/journals/${j.corrected_by}`}>{j.corrected_number}</Link> takes its place.</>}</p>{!ends && <Correct />}</Note>}
        <Sect title="Entries"><Table caption="Entries" rows={lines} cols={[{ key: 'account', label: 'Account', cell: (l) => <><Link href={`/ledger/accounts/${l.account_id}`}>{`${l.code} ${l.account}`}</Link><span className="sub">{[l.department, l.fund, l.party].filter(Boolean).join(', ')}</span></> }, { key: 'description', label: 'Details', wide: true }, { key: 'debit', label: 'Debit', kind: 'money', cell: (l) => (l.debit ? money(l.debit, { symbol: false }) : '') }, { key: 'credit', label: 'Credit', kind: 'money', cell: (l) => (l.credit ? money(l.credit, { symbol: false }) : '') }]} total={{ account: 'Total', debit: money(total, { symbol: false }), credit: money(sum(lines, (l) => l.credit), { symbol: false }) }} />{j.source === 'prepayment' ? <p className="more"><Link href="/advance">What each amount is for, and what is still waiting</Link></p> : spread && <p className="more"><Link href={`/advance/new?journal=${id}`}>Share it over several months</Link></p>}</Sect>
        {j.status === 'posted' && !j.taken_out && !(ends && closed) && ['manual', 'accrual', 'import_vat'].includes(j.source) && allowed(c, 'journal.approve') && <Sect title="Put it right" lead={ends ? `A posted journal can't be edited. Reversing it takes out both this and ${j.undone}, and all of them stay on the record.` : 'A posted journal can\'t be edited. Reversing it posts the opposite entries, and both stay on the record.'}><Open label="Reverse this journal"><Form act={undo}><input type="hidden" name="id" value={id} />{ends ? <input type="hidden" name="date" value={j.date} /> : <Field label="Date" hint={closed ? `${j.period} is closed, so use a date in an open month.` : undefined}><input type="date" name="date" required defaultValue={closed ? c.today : j.date} /></Field>}<Field label="Why"><input name="reason" required maxLength={300} /></Field><div className="buttons"><Send>Post the reversal</Send></div></Form></Open></Sect>}
        {events.length > 0 && <Sect title="What happened"><History events={events} /></Sect>}
      </div>
      <div>
        <Sect title="Details"><Facts items={[['Month', `${j.period}, ${j.period_status}`], ['Prepared by', manual ? j.prepared : events.find((e) => e.action === 'posted')?.actor_name ?? 'NewBooks'], ['Approved by', manual && j.status === 'posted' && j.posted], ['Reverses itself on', !j.reversed_by && ['draft', 'pending', 'posted'].includes(j.status) && j.auto_reverse_on && showDate(j.auto_reverse_on)], ['Takes the place of', j.older && <Link key="o" href={`/ledger/journals/${j.replaces}`}>{j.older}</Link>], ['Filled in from', j.started && <Link key="s" href={`/ledger/journals/${j.started_from}`}>{j.started}</Link>], ['Used again for', next && <Link key="n" href={`/ledger/journals/${next.id}`}>{next.number}</Link>], ['Reverses', j.reverses && <Link key="r" href={`/ledger/journals/${j.reversal_of}`}>{j.reverses}</Link>], ['Comes out again in', ends && <Link key="e" href={`/ledger/journals/${j.reversed_by}`}>{j.undone}</Link>], ['Reversed by', j.out_id && <Link key="u" href={`/ledger/journals/${j.out_id}`}>{j.out_number}</Link>]]} /></Sect>
        <Sect title="Papers"><Papers c={c} type="journal" id={id} add={allowed(c, 'documents.add')} none={manual ? 'Add whatever shows why this was needed. An auditor will ask.' : 'The papers are with the document this came from.'} /></Sect>
        {j.source === 'pay_payment' && !from && allowed(c, 'payroll.view') && <p className="more"><Link href="/payroll/owed">What payroll owes, and what has been paid</Link></p>}
        {allowed(c, 'audit.view') && from && <p className="more"><a href={`/api/evidence/journal/${id}`} download>Download the evidence</a></p>}
      </div>
    </div>
  </div>;
}
