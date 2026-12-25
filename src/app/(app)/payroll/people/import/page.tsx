import { bring } from '../../do';
import { Bring } from '@/components/bring';
import { Table } from '@/components/table';
import { Get, Go, Note, Page, Sect } from '@/components/ui';
import { COLUMNS } from '@/server/domain/pay-import';
import { employer, schedules } from '@/server/domain/pay-records';
import { taxYear, taxYearName, taxYearStart } from '@/server/payroll/calendar';
import { screen } from '@/server/session';
import { showDate } from '@/lib/dates';

const BACK = { href: '/payroll/people', label: 'People on the payroll' };
export default async function BringPeople() {
  const c = await screen('payroll.run', 'payroll'), [e, days] = await Promise.all([employer(c), schedules(c)]);
  if (!e || !days.some((d) => d.active)) return <Page narrow title="Bring people in from a file" back={BACK}><Note tone="hold"><p>{e ? 'First say when people are paid.' : 'Payroll has to be set up first.'}</p><Go href="/payroll/settings">{e ? 'Add a pay day' : 'Set up payroll'}</Go></Note></Page>;
  const y = taxYear(e.starts_on), part = e.starts_on > taxYearStart(y) && days.some((d) => d.active), about = COLUMNS.filter((x) => !x.soFar), far = COLUMNS.filter((x) => x.soFar), cols = [{ key: 'label', label: 'Column', cell: (x: (typeof COLUMNS)[number]) => <>{x.label}{x.need && <span className="sub">Needed</span>}</> }, { key: 'what', label: 'What goes in it', wide: true }, { key: 'also', label: 'Other headings it is known by', wide: true, cell: (x: (typeof COLUMNS)[number]) => x.also?.toLowerCase().split(',').slice(0, 5).join(',') }];
  return <Page title="Bring people in from a file" lead="Export your people from your old payroll system, or fill in the template." back={BACK} actions={<Get href="/api/payroll/template">Download the template</Get>}>
    <Bring send={bring} />
    <Sect title="Before you export"><ul className="prose">
      <li>In a spreadsheet, format sort codes, account numbers and payroll numbers as text before you save. Otherwise the zeros at the front are lost. NewBooks puts them back in bank details, but it can&apos;t know them in payroll numbers.</li>
      <li>Write dates with the day first, such as 05/11/1988.</li>
      {part && <li>{`NewBooks pays people from ${showDate(e.starts_on)}, which is part way through ${taxYearName(y)}. Include the columns for what each person has been paid since 6 April, because tax is worked out on the year so far.`}</li>}
      <li>Keep the payroll numbers HMRC already knows. A new number makes HMRC think that somebody has a second job.</li>
    </ul></Sect>
    <Sect title="Columns about each person" lead="They can be in any order. Leave out the ones you don't have, except those that are needed."><Table caption="Columns about each person" rows={about} cols={cols} keyOf={(x) => x.key} /></Sect>
    <Sect title="Columns for the tax year so far" lead={part ? `From 6 April ${y - 1} until payroll moves here.` : 'Only used when payroll moves here part way through a tax year.'}><Table caption="Columns for the tax year so far" rows={far} cols={cols} keyOf={(x) => x.key} /></Sect>
  </Page>;
}
