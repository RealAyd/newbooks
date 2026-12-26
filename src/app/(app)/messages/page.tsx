import { More, limitOf, linkTo } from '@/components/list';
import { Table } from '@/components/table';
import { Note, Page, Status, Tabs, messageState } from '@/components/ui';
import { Settle } from '@/components/unsent';
import { mayRead } from '@/server/core';
import { PAPERS, canEmail } from '@/server/domain/mail';
import { Query, query, screen } from '@/server/session';
import { listed } from '@/lib/words';
import { oneOf } from '@/lib/pick';

const PATH = '/messages';
const VIEWS: Record<string, [string, string]> = {
  check: ['To check', "((m.direction = 'out' and m.status in ('draft','failed')) or (m.direction = 'in' and exists (select 1 from tasks t where t.org_id = m.org_id and t.entity_id = m.id and t.kind = 'read_message' and t.status = 'open')))"],
  received: ['Received', "m.direction = 'in'"], waiting: ['Waiting to send', "m.direction = 'out' and m.status = 'queued'"], sent: ['Sent', "m.direction = 'out' and m.status = 'sent'"],
};
const KIND: Record<string, string> = { documents: 'Invoices attached', enquiry: 'Supplier question', customer: 'Customer', other: 'Someone new', quote: 'Quote', quote_request: 'Request for a quote', purchase_order: 'Order', remittance: 'Remittance advice', enquiry_reply: 'Reply', about_bill: 'Problem with an invoice', sales_invoice: 'Sales invoice', credit_note: 'Credit note', chase: 'Payment reminder', reminder: 'Reminder to a colleague', payslip: 'Payslip', payslip_file: 'Payslip attached', pay_form: 'P45 or P60', pay_form_file: 'Pay form or letter attached' };
const NAMES: Record<string, string> = { purchase_order: 'order', sales_invoice: 'invoice', credit_note: 'credit note', remittance: 'remittance' };
export default async function Messages({ searchParams }: { searchParams: Query }) {
  const c = await screen('messages.manage'), q = await query(searchParams), n = limitOf(q);
  const [t] = await c.db.q(`select ${Object.entries(VIEWS).map(([k, [, w]]) => `count(*) filter (where ${w}) as ${k}`).join(', ')} from messages m where m.org_id = $1 and ${mayRead(c)}`, [c.org.id]);
  const view = oneOf(VIEWS, q.view) ?? (t.check ? 'check' : 'received');
  const rows = await c.db.q(`select m.id, m.direction, m.kind, m.subject, m.status, m.on_date, coalesce(s.name, k.name, case when m.direction = 'in' then m.from_addr else m.to_addr end) as who from messages m left join suppliers s on s.id = m.supplier_id left join customers k on k.id = m.customer_id where m.org_id = $1 and ${mayRead(c)} and ${VIEWS[view][1]} order by m.created_at desc, m.subject, m.id limit ${n + 1}`, [c.org.id]);
  // Orders, invoices and remittances say the same however late they go, so they can be dealt with together. Anything else is read one at a time.
  const can = canEmail(c.org), wait = (await c.db.q<{ id: string; kind: string; to_addr: string | null }>("select id, kind, to_addr from messages where org_id = $1 and direction = 'out' and kind = any($2) and status in ('draft','failed') order by created_at, subject, id limit 500", [c.org.id, PAPERS])).filter((m) => !can || m.to_addr), some = `${listed(PAPERS.map((k) => [k, wait.filter((m) => m.kind === k).length] as const).filter(([, n]) => n).map(([k, n]) => `${n} ${NAMES[k]}${n === 1 ? '' : 's'}`))} ${wait.length === 1 ? 'hasn\'t' : 'haven\'t'}`;
  return <Page title="Messages" lead="NewBooks enters invoices and files quotes that arrive by email, and drafts answers to suppliers who ask about payment or whose invoice can't be accepted. Those wait here until you have read them.">
    {wait.length > 0 && <Note tone="hold"><p>{can ? `${some} been sent. ${wait.length === 1 ? 'It' : 'They'} can go now.` : `Email isn't connected, so ${some} been sent. Send ${wait.length === 1 ? 'it' : 'them'} yourself, or ask whoever runs this server to add the mail settings.`}</p><Settle ids={wait.map((m) => m.id)} send={can} /></Note>}
    <Tabs label="Views" on={view} items={Object.entries(VIEWS).map(([key, [label]]) => ({ key, label, href: linkTo(PATH, { view: key }), count: t[key] }))} />
    <Table caption={VIEWS[view][0]} rows={rows.slice(0, n)} href={(r) => `${PATH}/${r.id}`} empty={view === 'check' ? 'Nothing is waiting for you.' : 'There are no messages here.'}
      cols={[{ key: 'subject', label: 'Subject', wide: true }, { key: 'who', label: view === 'received' ? 'From' : view === 'check' ? 'With' : 'To' }, { key: 'kind', label: 'About', cell: (r) => KIND[r.kind] ?? r.kind }, { key: 'on_date', label: 'Date', kind: 'date' }, { key: 'status', label: 'Status', cell: (r) => <Status of="message" is={messageState(r)} /> }]} />
    <More rows={rows} n={n} q={{ ...q, view }} path={PATH} />
  </Page>;
}
