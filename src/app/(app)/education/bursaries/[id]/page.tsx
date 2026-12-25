import Link from 'next/link';
import { decide } from '../../do';
import { Form, Send } from '@/components/form';
import { Papers } from '@/components/papers';
import { History } from '@/components/trail';
import { Facts, Note, Page, Sect, Status } from '@/components/ui';
import { allowed } from '@/server/context';
import { one } from '@/server/core';
import { eventsFor } from '@/server/domain/trail';
import { found, idOf, screen } from '@/server/session';
import { showDate } from '@/lib/dates';
import { money } from '@/lib/money';

export default async function Award({ params }: { params: Promise<{ id: string }> }) {
  const c = await screen('education.view', 'education'), id = await idOf(params);
  const b = await found(one(c, 'select b.*, f.name as fund, u.name as assessor, a.name as approver, j.number as journal from bursary_awards b join funds f on f.id = b.fund_id join users u on u.id = b.assessed_by left join users a on a.id = b.approved_by left join journals j on j.id = b.journal_id where b.org_id = $1 and b.id = $2', [c.org.id, id]));
  const events = await eventsFor(c, [id]), waiting = b.status === 'assessed', mine = b.assessed_by === c.userId, [why, costs] = String(b.assessment).split(/\n\nAssessed costs: /), list = [...(costs ?? '').replace(/\.$/, '').matchAll(/(.+?) (£[\d,]+\.\d{2})(?:, |$)/g)];
  return <Page title={`Bursary ${b.number}`} back={{ href: '/education/bursaries', label: 'Bursaries' }} lead={<>{`${money(b.award)} for student ${b.student_ref}, ${b.academic_year}. `}<Status of="bursary" is={b.status} /></>}>
    <div className="main-side">
      <div>
        {waiting && allowed(c, 'education.approve') && (mine ? <Note tone="plain">You assessed this award, so someone else needs to approve it.</Note> : <Note tone="hold"><p>{`${b.assessor} assessed a need of ${money(b.assessed_need)} and proposes ${money(b.award)}. Check the evidence before you approve it.`}</p><Form act={decide} keep><input type="hidden" name="id" value={id} /><div className="buttons"><Send name="decision" value="approve">Approve the award</Send><Send kind="stop" name="decision" value="decline">Decline</Send></div></Form></Note>)}
        <Sect title="How the need was assessed"><p className="says">{why}</p>{list.length > 0 && <ul className="steps">{list.map((m, i) => <li key={i}><div>{m[1]}</div><span className="n">{m[2]}</span></li>)}<li className="total"><div><b>Assessed need</b></div><span className="n">{money(b.assessed_need)}</span></li></ul>}</Sect>
        <Sect title="What happened"><History events={events} /></Sect>
      </div>
      <div>
        <Sect title="Details"><Facts items={[['Kind', b.category === 'vulnerable' ? 'Defined vulnerable group' : 'Discretionary'], ['Paid from', <Link key="f" href={`/education?fund=${b.fund_id}`}>{b.fund}</Link>], ['Assessed by', `${b.assessor}, ${showDate(b.date)}`], [b.status === 'rejected' ? 'Declined by' : 'Approved by', b.approver], ['Ledger entry', b.journal && <Link key="j" href={`/ledger/journals/${b.journal_id}`}>{b.journal}</Link>]]} /></Sect>
        <Sect title="Evidence"><Papers c={c} type="bursary" id={id} add={allowed(c, 'documents.add')} none="No evidence is attached yet. Add copies of what was seen, because the auditors will ask for them." /></Sect>
      </div>
    </div>
  </Page>;
}
