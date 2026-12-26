import Link from 'next/link';
import { Table } from '@/components/table';
import { Checks, History, Slips } from '@/components/trail';
import { Get, Page, Sect, Status, messageState } from '@/components/ui';
import { allowed } from '@/server/context';
import { trail } from '@/server/domain/trail';
import { found, isId, screen } from '@/server/session';
import { notFound } from 'next/navigation';

const TYPES = ['requisition', 'po', 'grn', 'ap_invoice', 'payment', 'journal', 'bank_transaction', 'ar_invoice', 'receipt', 'refund', 'pay_run', 'payslip'];
/** Everything connected to one record, whichever document it was opened from. */
export default async function TrailPage({ params }: { params: Promise<{ type: string; id: string }> }) {
  const c = await screen('documents.view'), { type, id } = await params;
  if (!TYPES.includes(type) || !isId(id)) notFound();
  const t = await found(trail(c, type, id)), papers = [...new Map(t.slips.flatMap((s) => s.docs.map((d) => [d.id, { ...d, stage: s.title }] as const))).values()], bad = t.evidence.filter((e) => !e.ok).length;
  return <Page title={t.title} lead={t.party} back={{ href: '/documents', label: 'Search records' }} actions={allowed(c, 'audit.view') && <Get href={`/api/evidence/${type}/${id}`}>Download the evidence</Get>}>
    <Slips slips={t.slips} on={id} />
    <div className="main-side sect">
      <div>
        <Sect title="What happened"><History events={t.events} limit={200} /></Sect>
        {t.messages.length > 0 && <Sect title="Messages"><Table caption="Messages" rows={t.messages} href={(m) => (allowed(c, 'messages.manage') ? `/messages/${m.id}` : null)} cols={[{ key: 'subject', label: 'Subject', wide: true }, { key: 'direction', label: 'Status', cell: (m) => <Status of="message" is={messageState(m)} /> }, { key: 'on_date', label: 'Date', kind: 'date' }]} /></Sect>}
      </div>
      <div>
        {t.evidence.length > 0 && <Sect title="Checks" aside={bad > 0 && `${bad} to look at`}><Checks evidence={t.evidence} /></Sect>}
        {papers.length > 0 && <Sect title="Files"><ul className="papers">{papers.map((d) => <li key={d.id}><Link href={`/documents/${d.id}`}>{d.filename}</Link><small>{d.stage}</small></li>)}</ul></Sect>}
      </div>
    </div>
  </Page>;
}
