import { assess } from '../../do';
import { AmountRows } from '@/components/amount-rows';
import { Field, Form, Send } from '@/components/form';
import { Options } from '@/components/lines';
import { Note, Page, Sect } from '@/components/ui';
import { VULNERABLE_CAP, academicYear, costsOf, fundPositions } from '@/server/domain/education';
import { ACCEPT } from '@/server/domain/documents';
import { Query, isId, query, screen } from '@/server/session';
import { money } from '@/lib/money';
import { full } from '@/lib/words';

const GUIDE = 'https://www.gov.uk/government/publications/16-to-19-bursary-fund-provider-guide/16-to-19-bursary-fund-guide-2026-to-2027';
export default async function Assess({ searchParams }: { searchParams: Query }) {
  const c = await screen('education.edit', 'education'), q = await query(searchParams), funds = (await fundPositions(c, '1900-01-01', c.today)).filter((f) => f.balance > 0), usual = funds.find((f) => /bursar/i.test(f.name));
  // Assessing again starts from the last assessment. One that is still waiting can only be changed by whoever made it.
  const [old] = isId(q.again) ? await c.db.q("select b.* from bursary_awards b where b.org_id = $1 and b.id = $2 and (b.status in ('rejected','withdrawn') or (b.status = 'assessed' and b.assessed_by = $3)) and not exists (select 1 from bursary_awards n where n.replaces = b.id)", [c.org.id, q.again, c.userId]) : [], was = old ? costsOf(old.assessment) : null;
  return <Page title={old ? `Assess student ${old.student_ref} again` : 'Assess a student for a bursary'} back={{ href: '/education/bursaries', label: 'Bursaries' }} lead="Start from what the student will actually have to pay. Someone else approves the award.">
    <div className="main-side">
      <Form act={assess} keep className="form wide-form">
        {old && <div className="wide"><Note tone={old.declined_why ? 'bad' : 'plain'}>{old.declined_why && <p>{`It was turned down: ${full(old.declined_why)}`}</p>}<p>{`This replaces ${old.number}${old.status === 'assessed' ? ', which is withdrawn when you send this' : ''}. Any evidence attached to it comes too.`}</p></Note><input type="hidden" name="replaces" value={old.id} /></div>}
        <Field label="Student reference" hint="Use the reference from your student records, not a name."><input name="student" required maxLength={40} autoComplete="off" defaultValue={old?.student_ref} /></Field>
        <Field label="Academic year"><input name="year" required pattern="\d{4}/\d{2}" defaultValue={old?.academic_year ?? academicYear(c.today)} /></Field>
        <Field label="Kind of bursary" wide><select name="category" required defaultValue={old?.category ?? ''}><option value="" disabled>Choose one</option><option value="vulnerable">Defined vulnerable group</option><option value="discretionary">Discretionary</option></select></Field>
        <fieldset className="wide"><legend>What the student will have to pay for</legend><AmountRows name="needs" start={was?.costs.map((k) => ({ label: k.what, amount: k.amount }))} what="Cost" add="Add another cost" total="Assessed need" placeholder="Bus pass, September to July" /></fieldset>
        <Field label="How the need was assessed" hint="Say what evidence you saw, and which group applies if there is one." wide><textarea name="assessment" rows={4} required minLength={20} maxLength={4000} defaultValue={was?.why} /></Field>
        <Field label="Copies of the evidence" hint="Up to ten files. Keep them with the award for the auditors." wide><input type="file" name="files" multiple accept={ACCEPT} /></Field>
        <Field label="Award"><input name="award" required inputMode="decimal" className="n" placeholder="0.00" defaultValue={old && money(old.award, { symbol: false })} /></Field>
        <Field label="Paid from"><select name="fund" required defaultValue={funds.some((f) => f.id === old?.fund_id) ? old!.fund_id : usual?.id ?? ''}><Options list={funds.map((f) => ({ id: f.id, label: `${f.name}, ${money(f.balance)} held` }))} none="Choose a fund" /></select></Field>
        <div className="buttons"><Send>Send for approval</Send></div>
      </Form>
      <Sect title="What the guide says">
        <ul className="prose">
          <li>The defined vulnerable groups are students in care, care leavers, students who get Income Support or Universal Credit because they support themselves, and students who get Disability Living Allowance or Personal Independence Payment as well as Employment and Support Allowance or Universal Credit.</li>
          <li>{`A student in one of those groups can have up to ${money(VULNERABLE_CAP, { round: true })} a year on a programme of 30 weeks or more, if they have costs to that amount. It is a limit, not an entitlement. A shorter programme usually needs less.`}</li>
          <li>Anything above that comes from the discretionary fund or your own money.</li>
          <li>Every student is assessed individually. Blanket, flat or fixed-rate payments aren&apos;t allowed.</li>
          <li>Keep copies of the evidence for audit.</li>
        </ul>
        <p className="more"><a href={GUIDE} target="_blank" rel="noreferrer">16 to 19 Bursary Fund guide, 2026 to 2027, on GOV.UK</a></p>
      </Sect>
    </div>
  </Page>;
}
