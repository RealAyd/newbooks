import Link from 'next/link';
import { redirect } from 'next/navigation';
import { Lacks, Says, aboutAll } from '@/components/hmrc';
import { Facts, Get, Go, Note, Page, Sect } from '@/components/ui';
import { allowed } from '@/server/context';
import { asSent, monthAsSent, saysWhy, toTell } from '@/server/domain/paye-filing';
import { readReport } from '@/server/payroll/rti-read';
import { screen } from '@/server/session';
import { showDate } from '@/lib/dates';
import { listed, upper } from '@/lib/words';
import { decoded } from '@/lib/pick';

/** A report that HMRC still needs, as it would go now. */
export default async function NextReport({ params }: { params: Promise<{ key: string }> }) {
  const c = await screen('payroll.view', 'payroll'), { key } = await params, t = await toTell(c), k = decoded(key), r = t?.reports.find((x) => x.key === k), m = t?.months.find((x) => x.job.id === k);
  // Once it has gone there is nothing here, and the list says what became of it.
  if (!t || (!r && !m)) redirect('/payroll/hmrc');
  const body = r ? asSent(c, t.employer, r) : monthAsSent(c, t.employer, m!), told = body ? readReport(body) : null, lacks = (r ?? m!).lacks, cannot = (r ?? m!).cannot, runs = r ? [r.job.run, ...r.job.back] : [];
  const slips = new Map(r && r.job.way === 1 ? (await c.db.q<{ id: string; employee_id: string }>('select id, employee_id from payslips where org_id = $1 and run_id = $2', [c.org.id, r.job.run.id])).map((s) => [s.employee_id, s.id]) : []);
  return <Page title={upper(r ? r.title : m!.title)} back={{ href: '/payroll/hmrc', label: 'Reports to HMRC' }} lead="This is what it says if it goes now. It is worked out afresh from the payslips and from what HMRC has been told already." actions={<><Get href={`/api/payroll/hmrc/${encodeURIComponent(k)}`}>Download it</Get>{allowed(c, 'payroll.run') && !t.closed && !lacks.length && !cannot && <Go href="/payroll/hmrc">Send it</Go>}</>}>
    {cannot && <Note tone="hold">{cannot}</Note>}
    {lacks.length > 0 && <Sect title="Put these right first"><Lacks list={lacks} /></Sect>}
    <Sect title="About it">{r ? <><Facts items={[['Pay run', <>{runs.map((x, i) => <span key={x.id}>{i > 0 && ', '}<Link href={`/payroll/runs/${x.id}`}>{x.number}</Link></span>)}</>], r.job.way === 1 && ['Pay day', showDate(r.job.run.pay_day)], ...(told ? aboutAll(told) : [])]} />{(r.job.back.length > 0 || r.job.way === -1) && <p className="sub">{`HMRC was told about ${listed((r.job.way === -1 ? [r.job.run] : r.job.back).map((x) => x.number))}, which was cancelled since. The figures here are the difference, and the totals since 6 April are the right ones.`}</p>}{r.notes.length > 0 && <Note tone="hold">{r.notes.join(' ')}</Note>}</>
      : <><Facts items={[['HMRC wants it by', showDate(m!.job.due)], ['Tax month', `${showDate(m!.job.start)} to ${showDate(m!.job.end)}`]]} /><p className="sub">{saysWhy(m!.job)}</p></>}</Sect>
    {told ? <Sect title="What it says"><Says told={told} to={(place) => { const s = r && slips.get(r.people[place - 1]?.id); return s ? `/payroll/slips/${s}` : null; }} /></Sect> : <p>NewBooks can&apos;t write it out until it has HMRC&apos;s layout for that tax year.</p>}
  </Page>;
}
