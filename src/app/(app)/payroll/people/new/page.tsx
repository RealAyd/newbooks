import { hire } from '../../do';
import { Ticked } from '@/components/choose';
import { Field, Form, Send } from '@/components/form';
import { BankFields, PersonFields, RateFields, TaxFields } from '@/components/pay';
import { Go, Note, Page, Sect } from '@/components/ui';
import { departmentList, fundList, people as colleagues } from '@/server/choices';
import { employer, schedules } from '@/server/domain/pay-records';
import { taxYear, taxYearStart } from '@/server/payroll/calendar';
import { screen } from '@/server/session';
import { showDate } from '@/lib/dates';

const BACK = { href: '/payroll/people', label: 'People on the payroll' };
export default async function NewPerson() {
  const c = await screen('payroll.run', 'payroll'), [e, days, team, departments, funds] = await Promise.all([employer(c), schedules(c), colleagues(c), departmentList(c), fundList(c)]);
  if (!e || !days.some((d) => d.active)) return <Page narrow title="Add somebody to the payroll" back={BACK}><Note tone="hold"><p>{e ? 'First say when people are paid.' : 'Payroll has to be set up first.'}</p><Go href="/payroll/settings">{e ? 'Add a pay day' : 'Set up payroll'}</Go></Note></Page>;
  return <Page narrow title="Add somebody to the payroll" lead="Everything here comes from their P45 or starter checklist, and from their contract." back={BACK}><Form act={hire}>
    <Sect title="About them"><div className="open-box"><PersonFields days={days} colleagues={team} /></div></Sect>
    <Sect title="Pay"><div className="open-box"><RateFields departments={departments} funds={funds} />
      <div className="row"><Field label="Payroll number" hint="NewBooks gives them one if this is empty. HMRC needs a new number for somebody who has worked here before."><input name="number" maxLength={35} autoComplete="off" /></Field><Field label="Number in your earlier software" hint="Only if payroll is moving here and theirs is changing. HMRC is told once."><input name="old_number" maxLength={35} autoComplete="off" /></Field></div>
      <Ticked name="elsewhere" label="Another payroll has paid them for this job" hint={`NewBooks pays everybody from ${showDate(e.starts_on)}, or from the day they start if that is later. Tick this if theirs moves here on another day.`}><Field label="First day that NewBooks pays them for"><input type="date" name="paid_from" required /></Field></Ticked></div></Sect>
    <Sect title="Tax and National Insurance"><div className="open-box"><TaxFields year={taxYearStart(taxYear(c.today))} today={c.today} /></div></Sect>
    <Sect title="Bank account" lead="You can leave this until you have it. Nobody is paid without it."><div className="open-box"><BankFields /></div></Sect>
    <div className="buttons"><Send>Add them</Send></div>
  </Form></Page>;
}
