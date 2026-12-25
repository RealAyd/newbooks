import Link from 'next/link';
import { decide, takeBack } from '../../do';
import { Declined, InPlaceOf } from '@/components/declined';
import { Field, Form, Send } from '@/components/form';
import { Papers } from '@/components/papers';
import { History } from '@/components/trail';
import { Facts, Go, Note, Page, Sect, Status } from '@/components/ui';
import { allowed } from '@/server/context';
import { one } from '@/server/core';
import { earlier } from '@/server/domain/again';
import { costsOf } from '@/server/domain/education';
import { eventsFor } from '@/server/domain/trail';
import { found, idOf, screen } from '@/server/session';
import { showDate } from '@/lib/dates';
import { money } from '@/lib/money';

export default async function Award({ params }: { params: Promise<{ id: string }> }) {
  const c = await screen('education.view', 'education'), id = await idOf(params);
  const b = await found(one(c, 'select b.*, f.name as fund, u.name as assessor, a.name as approver, j.number as journal, n.id as newer_id, n.number as newer, o.number as older from bursary_awards b left join bursary_awards n on n.replaces = b.id left join bursary_awards o on o.id = b.replaces join funds f on f.id = b.fund_id join users u on u.id = b.assessed_by left join users a on a.id = b.approved_by left join journals j on j.id = b.journal_id where b.org_id = $1 and b.id = $2', [c.org.id, id]));
  const events = await eventsFor(c, [id]), waiting = b.status === 'assessed', mine = b.assessed_by === c.userId, { why, costs } = costsOf(b.assessment), edit = allowed(c, 'education.edit'), again = `/education/bursaries/new?again=${id}`;
  return <Page title={`Bursary ${b.number}`} back={{ href: '/education/bursaries', label: 'Bursaries' }} lead={<>{`${money(b.award)} for student ${b.student_ref}, ${b.academic_year}. `}<Status of="bursary" is={b.status} /></>} actions={waiting && mine && edit && <><Go plain href={again}>Change it</Go><Form act={takeBack} className="plain-form" sure={`Withdraw ${b.number}?`}><input type="hidden" name="id" value={id} /><Send kind="plain">Withdraw</Send></Form></>}>
    <div className="main-side">
      <div>
        {b.status === 'rejected' && <Declined c={c} entity="bursary" id={id} by={b.approver} why={b.declined_why} newer={b.newer && { href: `/education/bursaries/${b.newer_id}`, number: b.newer, says: 'It has been assessed again, as' }}>{edit && <Go href={again}>Assess it again</Go>}</Declined>}
        {b.status === 'withdrawn' && <Note><p>{`${b.number} was withdrawn before anybody decided on it.`}{b.newer && <> <Link href={`/education/bursaries/${b.newer_id}`}>{b.newer}</Link> takes its place.</>}</p>{!b.newer && edit && <div className="buttons"><Go plain href={again}>Assess it again</Go></div>}</Note>}
        {waiting && <InPlaceOf before={await earlier(c, 'bursary', id)} href={(x) => `/education/bursaries/${x}`} />}
        {waiting && allowed(c, 'education.approve') && (mine ? <Note tone="plain">You assessed this award, so someone else needs to approve it.</Note> : <Note tone="hold"><p>{`${b.assessor} assessed a need of ${money(b.assessed_need)} and proposes ${money(b.award)}. Check the evidence before you approve it.`}</p><Form act={decide} keep><input type="hidden" name="id" value={id} /><Field label="Comment" hint="Needed only if you decline it."><textarea name="comment" maxLength={1000} /></Field><div className="buttons"><Send name="decision" value="approve">Approve the award</Send><Send kind="stop" name="decision" value="decline">Decline</Send></div></Form></Note>)}
        <Sect title="How the need was assessed"><p className="says">{why}</p>{costs.length > 0 && <ul className="steps">{costs.map((k, i) => <li key={i}><div>{k.what}</div><span className="n">{money(k.amount)}</span></li>)}<li className="total"><div><b>Assessed need</b></div><span className="n">{money(b.assessed_need)}</span></li></ul>}</Sect>
        <Sect title="What happened"><History events={events} /></Sect>
      </div>
      <div>
        <Sect title="Details"><Facts items={[['Kind', b.category === 'vulnerable' ? 'Defined vulnerable group' : 'Discretionary'], ['Paid from', <Link key="f" href={`/education?fund=${b.fund_id}`}>{b.fund}</Link>], ['Assessed by', `${b.assessor}, ${showDate(b.date)}`], [b.status === 'rejected' ? 'Declined by' : 'Approved by', b.approver], ['Takes the place of', b.older && <Link key="o" href={`/education/bursaries/${b.replaces}`}>{b.older}</Link>], ['Ledger entry', b.journal && <Link key="j" href={`/ledger/journals/${b.journal_id}`}>{b.journal}</Link>]]} /></Sect>
        <Sect title="Evidence"><Papers c={c} type="bursary" id={id} add={allowed(c, 'documents.add')} none="No evidence is attached yet. Add copies of what was seen, because the auditors will ask for them." /></Sect>
      </div>
    </div>
  </Page>;
}
