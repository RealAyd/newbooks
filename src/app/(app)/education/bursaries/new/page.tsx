import { assess } from '../../do';
import { AmountRows } from '@/components/amount-rows';
import { Field, Form, Send } from '@/components/form';
import { Options } from '@/components/lines';
import { Page, Sect } from '@/components/ui';
import { VULNERABLE_CAP, academicYear, fundPositions } from '@/server/domain/education';
import { ACCEPT } from '@/server/domain/documents';
import { screen } from '@/server/session';
import { money } from '@/lib/money';

const GUIDE = 'https://www.gov.uk/government/publications/16-to-19-bursary-fund-provider-guide/16-to-19-bursary-fund-guide-2026-to-2027';
export default async function Assess() {
  const c = await screen('education.edit', 'education'), funds = (await fundPositions(c, '1900-01-01', c.today)).filter((f) => f.balance > 0), usual = funds.find((f) => /bursar/i.test(f.name));
  return <Page title="Assess a student for a bursary" back={{ href: '/education/bursaries', label: 'Bursaries' }} lead="Start from what the student will actually have to pay. Someone else approves the award.">
    <div className="main-side">
      <Form act={assess} keep className="form wide-form">
        <Field label="Student reference" hint="Use the reference from your student records, not a name."><input name="student" required maxLength={40} autoComplete="off" /></Field>
        <Field label="Academic year"><input name="year" required pattern="\d{4}/\d{2}" defaultValue={academicYear(c.today)} /></Field>
        <Field label="Kind of bursary" wide><select name="category" required defaultValue=""><option value="" disabled>Choose one</option><option value="vulnerable">Defined vulnerable group</option><option value="discretionary">Discretionary</option></select></Field>
        <fieldset className="wide"><legend>What the student will have to pay for</legend><AmountRows name="needs" what="Cost" add="Add another cost" total="Assessed need" placeholder="Bus pass, September to July" /></fieldset>
        <Field label="How the need was assessed" hint="Say what evidence you saw, and which group applies if there is one." wide><textarea name="assessment" rows={4} required minLength={20} maxLength={4000} /></Field>
        <Field label="Copies of the evidence" hint="Up to ten files. Keep them with the award for the auditors." wide><input type="file" name="files" multiple accept={ACCEPT} /></Field>
        <Field label="Award"><input name="award" required inputMode="decimal" className="n" placeholder="0.00" /></Field>
        <Field label="Paid from"><select name="fund" required defaultValue={usual?.id ?? ''}><Options list={funds.map((f) => ({ id: f.id, label: `${f.name}, ${money(f.balance)} held` }))} none="Choose a fund" /></select></Field>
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
