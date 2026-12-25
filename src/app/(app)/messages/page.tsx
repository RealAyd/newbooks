import { More, limitOf, linkTo } from '@/components/list';
import { Table } from '@/components/table';
import { Note, Page, Status, Tabs } from '@/components/ui';
import { keepsMail, mailReady } from '@/server/domain/mail';
import { Query, query, screen } from '@/server/session';

const PATH = '/messages';
const VIEWS: Record<string, [string, string]> = {
  check: ['To check', "((m.direction = 'out' and m.status in ('draft','failed')) or (m.direction = 'in' and exists (select 1 from tasks t where t.org_id = m.org_id and t.entity_id = m.id and t.kind = 'read_message' and t.status = 'open')))"],
  received: ['Received', "m.direction = 'in'"], waiting: ['Waiting to send', "m.direction = 'out' and m.status = 'queued'"], sent: ['Sent', "m.direction = 'out' and m.status = 'sent'"],
};
const KIND: Record<string, string> = { documents: 'Invoices attached', enquiry: 'Supplier question', customer: 'Customer', other: 'Someone new', purchase_order: 'Order', remittance: 'Remittance advice', enquiry_reply: 'Reply', sales_invoice: 'Sales invoice', credit_note: 'Credit note', chase: 'Payment reminder', reminder: 'Reminder to a colleague' };
export default async function Messages({ searchParams }: { searchParams: Query }) {
  const c = await screen('messages.manage'), q = await query(searchParams), n = limitOf(q);
  const [t] = await c.db.q(`select ${Object.entries(VIEWS).map(([k, [, w]]) => `count(*) filter (where ${w}) as ${k}`).join(', ')} from messages m where m.org_id = $1`, [c.org.id]);
  const view = VIEWS[q.view] ? q.view : t.check ? 'check' : 'received';
  const rows = await c.db.q(`select m.id, m.direction, m.kind, m.subject, m.status, m.on_date, coalesce(s.name, k.name, case when m.direction = 'in' then m.from_addr else m.to_addr end) as who from messages m left join suppliers s on s.id = m.supplier_id left join customers k on k.id = m.customer_id where m.org_id = $1 and ${VIEWS[view][1]} order by m.created_at desc limit ${n + 1}`, [c.org.id]);
  return <Page title="Messages" lead="NewBooks enters invoices that arrive by email and drafts answers to suppliers who ask about payment. Replies wait here until you have read them.">
    {!mailReady() && !keepsMail(c.org) && t.waiting > 0 && <Note tone="hold">Email isn't connected, so messages are waiting. They go as soon as whoever runs this server adds the mail settings.</Note>}
    <Tabs label="Views" on={view} items={Object.entries(VIEWS).map(([key, [label]]) => ({ key, label, href: linkTo(PATH, { view: key }), count: t[key] }))} />
    <Table caption={VIEWS[view][0]} rows={rows.slice(0, n)} href={(r) => `${PATH}/${r.id}`} empty={view === 'check' ? 'Nothing is waiting for you.' : 'There are no messages here.'}
      cols={[{ key: 'subject', label: 'Subject', wide: true }, { key: 'who', label: view === 'received' ? 'From' : view === 'check' ? 'With' : 'To' }, { key: 'kind', label: 'About', cell: (r) => KIND[r.kind] ?? r.kind }, { key: 'on_date', label: 'Date', kind: 'date' }, { key: 'status', label: 'Status', cell: (r) => <Status of="message" is={r.status} /> }]} />
    <More rows={rows} n={n} q={{ ...q, view }} path={PATH} />
  </Page>;
}
