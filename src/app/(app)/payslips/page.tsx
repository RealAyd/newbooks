import { notFound } from 'next/navigation';
import { Table } from '@/components/table';
import { Get, Page, Sect } from '@/components/ui';
import { FORMS, mine } from '@/server/domain/pay-papers';
import { taxYearName } from '@/server/payroll/calendar';
import { screen } from '@/server/session';
import { showDate } from '@/lib/dates';
import { money } from '@/lib/money';

/** What somebody has been paid and given, for them alone. */
export default async function MyPayslips() {
  const c = await screen(), me = await mine(c);
  if (!me) notFound();
  const last = me.slips[0];
  return <Page title="My payslips" lead={last ? `${last.what}: ${money(last.net)} ${last.paid ? 'paid to you' : 'to be paid to you'} on ${showDate(last.paid_on)}.` : 'Your first payslip will be here once your pay has been approved.'} actions={last && <Get href={`/api/papers/payslip/${last.id}`}>Download the latest</Get>}>
    {me.slips.length > 0 && <Sect title="Every payslip"><Table caption="Every payslip" rows={me.slips} cols={[{ key: 'what', label: 'For' }, { key: 'paid_on', label: 'Paid', kind: 'date' }, { key: 'gross', label: 'Before deductions', kind: 'money' }, { key: 'net', label: 'Paid to you', kind: 'money' }, { key: 'do', label: '', cell: (s) => <Get plain href={`/api/papers/payslip/${s.id}`}>Download</Get> }]} /></Sect>}
    {me.forms.length > 0 && <Sect title="Forms and letters" lead="Keep your P45 and P60s. You need them for a tax return, a loan or a new job."><Table caption="Forms and letters" rows={me.forms} cols={[{ key: 'kind', label: 'What', cell: (f) => `${FORMS[f.kind]}${f.kind === 'p60' ? ` for ${taxYearName(f.year)}` : ''}${f.replaces ? ', replacing the one before' : ''}` }, { key: 'made_on', label: 'Dated', kind: 'date' }, { key: 'do', label: '', cell: (f) => <Get plain href={`/api/papers/pay-form/${f.id}`}>Download</Get> }]} /></Sect>}
    <p className="more">{`Your payroll number is ${me.number}. If something looks wrong, tell whoever runs payroll. Only you and the people who look after payroll can see these.`}</p>
  </Page>;
}
