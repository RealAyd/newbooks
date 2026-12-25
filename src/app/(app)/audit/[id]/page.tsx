import Link from 'next/link';
import { answer, close } from '../do';
import { Field, Form, Open, Send } from '@/components/form';
import { Papers } from '@/components/papers';
import { Checks, History, Slips, when } from '@/components/trail';
import { Facts, Get, Note, Page, Sect, Status } from '@/components/ui';
import { allowed, UserError } from '@/server/context';
import { one } from '@/server/core';
import { eventsFor, trail } from '@/server/domain/trail';
import { recordLink } from '@/server/reports/control';
import { found, idOf, screen } from '@/server/session';
import { showDate } from '@/lib/dates';

export default async function AuditRequest({ params }: { params: Promise<{ id: string }> }) {
  const c = await screen('audit.view', 'audit'), id = await idOf(params);
  const r = await found(one(c, 'select r.*, u.name as requester, a.name as answerer from audit_requests r left join users u on u.id = r.requested_by left join users a on a.id = r.answered_by where r.org_id = $1 and r.id = $2', [c.org.id, id]));
  const about = r.entity_type as string | null, [events, t] = await Promise.all([eventsFor(c, [id]), about ? trail(c, about, r.entity_id).catch((e) => { if (e instanceof UserError) return null; throw e; }) : null]);
  const open = r.status === 'open', answers = allowed(c, 'audit.answer'), asks = allowed(c, 'audit.request'), bad = t ? t.evidence.filter((e) => !e.ok).length : 0;
  return <Page title={r.title} back={{ href: '/audit', label: 'Audit requests' }} lead={<>{`${r.number}, asked by ${r.requester ?? 'the auditors'} on ${showDate(r.date)}. `}<Status of="audit" is={r.status} /></>} actions={about && <Get href={`/api/evidence/${about}/${r.entity_id}`}>Download the evidence</Get>}>
    {t && <Slips slips={t.slips} />}
    <div className={t ? 'main-side sect' : 'main-side'}>
      <div>
        {r.detail && <Sect title={`From ${r.requester ?? 'the auditors'}`}><p className="says">{r.detail}</p></Sect>}
        {open && answers && <Sect title="Your answer" lead={r.response ? 'This was written from the records. Check it and add anything the auditors need to know. They can\'t see it until you send it.' : 'The request isn\'t about one record, so it needs a written answer. Add any files on the right first.'}>
          <Form act={answer} keep className="letter-form"><input type="hidden" name="id" value={id} /><Field label="Answer"><textarea name="response" required maxLength={12000} defaultValue={r.response ?? ''} rows={12} /></Field><div className="buttons"><Send>Send to the auditors</Send></div></Form>
        </Sect>}
        {open && !answers && <Note tone="plain">{!asks ? 'A finance manager or director answers this.' : about ? 'Finance is checking the evidence. The record itself is already open to you.' : 'Finance has been asked. The answer will appear here.'}</Note>}
        {!open && <Sect title="The answer"><article className="letter"><header><b>{r.answerer}</b><time>{r.answered_at && when(r.answered_at)}</time></header><p>{r.response}</p></article></Sect>}
        {r.status === 'answered' && asks && <Sect title="Does this answer it?"><div className="stack"><Form act={close}><input type="hidden" name="id" value={id} /><div className="buttons"><Send>Yes, close the request</Send></div></Form><Open label="Something is missing"><Form act={close} keep><input type="hidden" name="id" value={id} /><input type="hidden" name="do" value="more" /><Field label="What is still missing"><textarea name="why" required maxLength={2000} rows={3} /></Field><div className="buttons"><Send>Send it back to finance</Send></div></Form></Open></div></Sect>}
        <Sect title="What happened"><History events={events} /></Sect>
      </div>
      <div>
        {t && t.evidence.length > 0 && <Sect title="Checks" aside={bad > 0 && `${bad} to look at`}><Checks evidence={t.evidence} /></Sect>}
        <Sect title="Details"><Facts items={[['About', about && <Link key="a" href={t ? `/trail/${about}/${r.entity_id}` : recordLink(about, r.entity_id) ?? '/documents'}>{t ? `${t.title}, ${t.party}` : 'Open the record'}</Link>], ['Answered by', !open && r.answerer]]} /></Sect>
        <Sect title="Files with this request"><Papers c={c} type="audit_request" id={id} add={r.status !== 'closed' && allowed(c, 'documents.add')} none={about ? 'The files are with the record itself, and in the download.' : 'None yet.'} /></Sect>
      </div>
    </div>
  </Page>;
}
