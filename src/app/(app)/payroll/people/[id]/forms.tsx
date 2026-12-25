import { gave, p45, pensionLetter } from '../../do';
import { Field, Form, Open, Send } from '@/components/form';
import { Papers } from '@/components/papers';
import { Table } from '@/components/table';
import { Get, Note, Sect } from '@/components/ui';
import type { Ctx } from '@/server/context';
import type { Whole } from '@/server/domain/employees';
import { FORMS, type Form as Kept, type How, formsOf, hmrcLogo, p45Facts, pensionWait } from '@/server/domain/pay-papers';
import type { EmployerRow } from '@/server/domain/pay-records';
import { taxYearName } from '@/server/payroll/calendar';
import { type Day, showDate } from '@/lib/dates';

const HOW: Record<How, string> = { online: 'in NewBooks', email: 'by email', paper: 'on paper' };
const Given = ({ id, now }: { id: string; now: Day }) => <Form act={gave} className="form below"><input type="hidden" name="form" value={id} /><Field label="Day they had it"><input type="date" name="on" defaultValue={now} required /></Field><div className="buttons"><Send>I have given it to them</Send></div></Form>;

/** P45, P60s and letters about the pension. */
export async function FormsView({ c, p, us, run }: { c: Ctx; p: Whole; us: EmployerRow | null; run: boolean }) {
  const forms = await formsOf(c, p.id), left = !!p.left, live = forms.find((f) => f.kind === 'p45'), [facts, logo, letter] = await Promise.all([left && !live && us ? p45Facts(c, p.id) : null, left ? hmrcLogo() : null, us?.pension_name ? pensionWait(c, p.id) : null]);
  const what = (f: Kept): string => (f.kind === 'p60' ? `P60 for ${taxYearName(f.year)}${f.replaces ? ', replacing the one before' : ''}` : FORMS[f.kind]), told = p.pension !== 'in' ? p.row.pension_notice : p.row.pension_told && p.row.pension_told >= p.pensionFrom! ? p.row.pension_told : null;
  return <>
    {left && <Sect title="P45">
      {live ? <><p>{live.given_on ? `They were given it ${HOW[live.given_how!]} on ${showDate(live.given_on)}. HMRC doesn't allow a second one.` : 'It is ready to print. Give all three parts to them.'}</p>
        <div className="buttons below"><Get href={`/api/papers/pay-form/${live.id}`}>Download the P45</Get>{run && !live.given_on && <Form act={p45} className="plain-form" sure="Take this P45 back? You can then put their record right and make it again."><input type="hidden" name="do" value="drop" /><input type="hidden" name="form" value={live.id} /><Send kind="link">Take it back</Send></Form>}</div>
        {!live.given_on && run && <Given id={live.id} now={c.today} />}</>
        : facts && 'why' in facts ? <p>{facts.why}</p>
        : run ? <><p>Their final pay has been approved, so their P45 can be made. It can only be given once, so check their name, address and last day first.</p><Form act={p45} className="form below"><input type="hidden" name="id" value={p.id} /><div className="buttons"><Send>Make their P45</Send></div></Form></> : <p>It hasn&apos;t been made yet.</p>}
      {!logo && !p.died && !p.once && <Note><p>HMRC wants its logo on all three parts of a P45, and gives it out on request. It hasn&apos;t been added here, so the P45 leaves its place empty. The README says how to add it.</p></Note>}
    </Sect>}
    {letter && !left && <Sect title="Letter about the pension" lead="The law says that everybody has to be told in writing how the pension affects them, within six weeks.">
      {letter.why ? <p>{letter.why}</p> : <><p>{told ? `They were written to on ${showDate(told)}.` : p.paidFrom > p.started ? 'They were already working here when their pay came to NewBooks, so it hasn\'t written to them. Send this if you aren\'t sure that they were told before.' : 'They haven\'t been written to yet.'}</p>
        <div className="buttons below"><Get href={`/api/papers/pension-letter/${p.id}`}>{told ? 'Look at the letter as it would be today' : 'Look at the letter'}</Get>
          {run && letter.email && <Form act={pensionLetter} className="plain-form"><input type="hidden" name="id" value={p.id} /><input type="hidden" name="do" value="email" /><Send kind={told ? 'plain' : 'main'}>{told ? 'Email it again' : `Email it to ${letter.email}`}</Send></Form>}
          {run && !told && <Open label="I have given it to them"><Form act={pensionLetter}><input type="hidden" name="id" value={p.id} /><Field label="Day they had it"><input type="date" name="on" defaultValue={c.today} required /></Field><div className="buttons"><Send>Record it</Send></div></Form></Open>}</div></>}
    </Sect>}
    <Sect title="Everything they have been given" lead={forms.length ? undefined : 'P60s, letters and their P45 are kept here as they were given. Payslips are under Pay.'}>
      {forms.length > 0 && <Table caption="Forms and letters" rows={forms} cols={[{ key: 'kind', label: 'What', cell: what }, { key: 'made_on', label: 'Made', kind: 'date' }, { key: 'given', label: 'Given to them', cell: (f) => (f.given_on ? <>{showDate(f.given_on)}<span className="sub">{HOW[f.given_how!]}</span></> : 'Not yet') }, { key: 'do', label: '', cell: (f) => <Get plain href={`/api/papers/pay-form/${f.id}`}>Download</Get> }]} />}
      {run && forms.some((f) => f.kind === 'p60' && !f.given_on) && <Given id={forms.filter((f) => f.kind === 'p60' && !f.given_on).map((f) => f.id).join(',')} now={c.today} />}
    </Sect>
    <Sect title="Files about them"><Papers c={c} type="employee" id={p.id} add={run} none="Keep their contract, starter checklist, old P45 and any court orders here. Only people who look after payroll can open these. HMRC says to keep what a new starter gave you for the rest of the tax year and three more." /></Sect>
  </>;
}
