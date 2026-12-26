import Link from 'next/link';
import { notFound } from 'next/navigation';
import { answer, finish, send } from '../do';
import { Field, Form, Open, Send } from '@/components/form';
import { Papers } from '@/components/papers';
import { Facts, Get, Note, Page, Sect, Status, billState, messageState } from '@/components/ui';
import { Settle } from '@/components/unsent';
import { canEmail, mayRead, noEmail } from '@/server/core';
import { PAPERS } from '@/server/domain/mail';
import { recordLink } from '@/server/reports/control';
import { idOf, screen } from '@/server/session';
import { showDate } from '@/lib/dates';
import { refusal } from '@/lib/unsent';

const Letter = ({ m, who }: { m: any; who: string }) => <article className="letter"><header><b>{who}</b><time dateTime={m.on_date}>{showDate(m.on_date)}</time></header><p>{m.body}</p></article>;
export default async function Message({ params }: { params: Promise<{ id: string }> }) {
  const c = await screen('messages.manage'), id = await idOf(params);
  const [m] = await c.db.q(`select m.*, s.name as supplier, k.name as customer from messages m left join suppliers s on s.id = m.supplier_id left join customers k on k.id = m.customer_id where m.org_id = $1 and m.id = $2 and ${mayRead(c)}`, [c.org.id, id]);
  if (!m) notFound();
  const incoming = m.direction === 'in', party = m.supplier ?? m.customer;
  const [before, replies, invoices, tasks, files] = await Promise.all([
    m.in_reply_to ? c.db.q('select * from messages where org_id = $1 and id = $2', [c.org.id, m.in_reply_to]) : [],
    c.db.q("select * from messages where org_id = $1 and in_reply_to = $2 and status <> 'discarded' order by created_at, subject, id", [c.org.id, id]),
    incoming ? c.db.q("select distinct i.id, i.supplier_ref, i.status, i.kind, i.disputed from document_links a join document_links b on b.document_id = a.document_id and b.entity_type = 'ap_invoice' join ap_invoices i on i.id = b.entity_id where a.org_id = $1 and a.entity_type = 'message' and a.entity_id = $2 order by i.supplier_ref, i.id", [c.org.id, id]) : [],
    c.db.q("select id from tasks where org_id = $1 and entity_id = $2 and kind = 'read_message' and status = 'open'", [c.org.id, id]),
    c.db.q("select 1 from document_links where org_id = $1 and entity_type = 'message' and entity_id = $2 limit 1", [c.org.id, id])]);
  const still = !incoming && ['draft', 'failed'].includes(m.status), not = still ? noEmail(c, party ?? 'This person', m.to_addr) : null, form = m.entity_type === 'pay_form' && (await c.db.q('select employee_id from pay_forms where org_id = $1 and id = $2', [c.org.id, m.entity_id]))[0], about = form ? recordLink('employee', form.employee_id) : recordLink(m.entity_type, m.entity_id), holder = m.supplier_id ? `/payables/suppliers/${m.supplier_id}` : m.customer_id && `/receivables/customers/${m.customer_id}`;
  return <Page title={m.subject} back={{ href: '/messages', label: 'Messages' }}>
    <div className="main-side">
      <div>
        {m.status === 'queued' && m.error && <Note tone="hold"><p>{refusal(m.error) ? `This hasn't gone yet, and NewBooks keeps trying. ${refusal(m.error)}` : m.error}</p></Note>}
        {m.status === 'failed' && <Note tone="bad"><p>{refusal(m.error) ? `This couldn't be sent. ${refusal(m.error)}` : 'This waited for more than a week without being sent, so check that it is still right.'}</p></Note>}
        {not && <Note tone="hold"><p>{not}, so this can't be sent from here. Copy it and send it yourself{canEmail(c.org) ? holder && <>, or <Link href={holder}>add an address</Link></> : ', or ask whoever runs this server to add the mail settings'}.</p></Note>}
        {before.map((b) => <Letter key={b.id} m={b} who={party ?? b.from_addr} />)}
        {still && !not ? <Form act={send} className="form letter-form"><input type="hidden" name="id" value={id} /><Field label={`Your ${m.kind === 'enquiry_reply' ? 'reply' : 'message'} to ${party ?? m.to_addr}`} hint={m.prepared_by === 'system' ? 'NewBooks wrote this from the records as they stood then. Change anything you like.' : undefined}><textarea name="body" rows={16} required defaultValue={m.body} /></Field><div className="buttons"><Send name="do" value="send">Send</Send><Send kind="stop" name="do" value="discard">Discard it</Send></div></Form>
          : <Letter m={m} who={incoming ? party ?? m.from_addr : c.org.name} />}
        {still && <div className="buttons below"><Settle ids={[id]} />{not && <Form act={send} className="plain-form"><input type="hidden" name="id" value={id} /><Send kind="stop" name="do" value="discard">Discard it</Send></Form>}</div>}
        {replies.map((r) => (r.status === 'draft' || r.status === 'failed' ? <Note key={r.id} tone="hold"><p>NewBooks has written a reply. <Link href={`/messages/${r.id}`}>Read it and send it</Link></p></Note> : <Letter key={r.id} m={r} who={c.org.name} />))}
        {incoming && !replies.length && <Sect title="Reply"><Form act={answer} className="form letter-form"><input type="hidden" name="id" value={id} /><Field label={`To ${party ?? m.from_addr}`}><textarea name="body" rows={8} required /></Field><div className="buttons"><Send>Send the reply</Send></div></Form>{tasks.length > 0 && <Form act={finish} className="below"><input type="hidden" name="id" value={id} /><Send kind="plain">It needs no reply</Send></Form>}</Sect>}
        {incoming && replies.length > 0 && <Open label="Write another reply"><Form act={answer}><input type="hidden" name="id" value={id} /><Field label="Reply"><textarea name="body" rows={6} required /></Field><div className="buttons"><Send>Send the reply</Send></div></Form></Open>}
      </div>
      <div>
        <Sect title="Details"><Facts items={[['Status', <Status key="s" of="message" is={messageState(m)} />], [incoming ? 'From' : 'To', incoming ? m.from_addr : m.to_addr ?? 'No address held'], m.supplier && ['Supplier', <Link key="p" href={`/payables/suppliers/${m.supplier_id}`}>{m.supplier}</Link>], m.customer && ['Customer', <Link key="k" href={`/receivables/customers/${m.customer_id}`}>{m.customer}</Link>], ['Date', showDate(m.on_date)], about && ['About', <Link key="a" href={about}>Open the record</Link>], !incoming && PAPERS.includes(m.kind) && m.entity_id && ['Goes with it', <Get key="g" plain href={`/api/papers/${m.entity_type}/${m.entity_id}`}>{({ purchase_order: 'The order', credit_note: 'The credit note', remittance: 'The remittance advice' } as Record<string, string>)[m.kind] ?? 'The invoice'}</Get>], m.kind.endsWith('_file') && m.entity_id && ['Goes with it', <Get key="p" plain href={`/api/papers/${m.entity_type.replace('_', '-')}/${m.entity_id}`}>{m.kind === 'payslip_file' ? 'The payslip' : 'The form or letter'}</Get>], ['Written by', !incoming && (m.prepared_by === 'system' ? 'NewBooks' : 'A colleague')]]} /></Sect>
        {incoming && (m.kind === 'documents' || files.length > 0) && <Sect title="Attached"><Papers c={c} type="message" id={id} none="The attachments were not kept." /></Sect>}
        {invoices.length > 0 && <Sect title="Entered as"><ul className="papers">{invoices.map((i) => <li key={i.id}><Link href={`/payables/${i.id}`}>{i.supplier_ref}</Link><small><Status of="ap_invoice" is={billState(i as { kind: string; status: string; disputed: boolean })} /></small></li>)}</ul></Sect>}
      </div>
    </div>
  </Page>;
}
