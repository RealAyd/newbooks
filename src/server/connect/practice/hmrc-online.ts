import { randomBytes } from 'node:crypto';
import type { State } from './agree';
import type { StandIn } from './index';
import { ENVELOPE, type Kid, type Node, at, base32, el, every, inner, markOf, opt, readXml, words, wordsAt } from '../xml';

interface Fault { number: number; type: 'fatal' | 'business'; text: string; where?: string }
interface Taken { correlation: string; transaction: string; cls: string; at: string; mark: string; /** The employer's PAYE reference. */ ref?: string; /** How many more times it says that it isn't ready. */ wait: number; faults: Fault[] }
/** `next` is set by a test: what happens to the next submission instead. */
interface Online extends State { taken: Taken[]; next?: 'lost' | 'away' | 'never' | 'slow' | 'refused' | 'odd' }

const xml = (x: Kid): Response => new Response(`<?xml version="1.0" encoding="UTF-8"?>\n${el('x', x).text.slice(3, -4)}`, { status: 200, headers: { 'content-type': 'text/xml; charset=utf-8' } });
const CLASSES = /^HMRC-PAYE-RTI-(FPS|EPS)(-TIL)?$/;

/** HMRC's Transaction Engine, from its Document Submission Protocol 2.0, with the checks on a payroll report that don't need HMRC's own records. */
export const hmrcOnline: StandIn = {
  async start(): Promise<Online> { return { taken: [] }; },
  async answer(req, path, state, now) {
    const s = state as Online, stamp = now.toISOString().replace('Z', ''), poll = `${new URL(req.url).origin}/hmrc_online/api/poll`;
    const reply = (q: string, fn: string, m: { cls?: string | null; transaction?: string | null; correlation?: string; every?: number }, rest: Kid, body: Kid = null) => xml(el('GovTalkMessage', { xmlns: ENVELOPE }, el('EnvelopeVersion', '2.0'),
      el('Header', el('MessageDetails', el('Class', m.cls ?? 'UndefinedClass'), el('Qualifier', q), el('Function', fn), opt('TransactionID', m.transaction), el('CorrelationID', m.correlation ?? ''), el('ResponseEndPoint', { PollInterval: String(m.every ?? 0) }, poll), el('GatewayTimestamp', stamp)), el('SenderDetails')), el('GovTalkDetails', el('Keys'), rest), el('Body', body)));
    const no = (number: number, text: string, m: Parameters<typeof reply>[2] = {}) => reply('error', 'submit', m, el('GovTalkErrors', el('Error', el('RaisedBy', 'Gateway'), el('Number', number), el('Type', 'fatal'), el('Text', text), el('Location'))));
    if (req.method !== 'POST' || !['/api', '/api/poll'].includes(path)) return new Response('Not found', { status: 404 });
    let m: Node; try { m = readXml(await req.text()); } catch { return no(1001, 'The submitted XML document either failed to validate against the GovTalk schema for this class of document or its body was badly formed.'); }
    const d = at(m, 'Header/MessageDetails'), cls = wordsAt(d, 'Class'), qualifier = wordsAt(d, 'Qualifier'), fn = wordsAt(d, 'Function'), transaction = wordsAt(d, 'TransactionID'), correlation = wordsAt(d, 'CorrelationID'), body = at(m, 'Body'), who = at(m, 'Header/SenderDetails/IDAuthentication'), about = { cls, transaction };
    const known = who && wordsAt(who, 'SenderID') && wordsAt(who, 'Authentication/Value') && wordsAt(who, 'Authentication/Value') !== 'wrong';
    if (m.attrs.xmlns !== ENVELOPE || !d || !cls || (transaction && !/^[0-9A-F]{1,32}$/.test(transaction))) return no(1001, 'The submitted XML document either failed to validate against the GovTalk schema for this class of document or its body was badly formed.', about);

    if (qualifier === 'poll' || fn === 'delete') {
      const t = s.taken.find((x) => x.correlation === correlation && x.cls === cls);
      if (!t) return no(2000, 'The Gateway was unable to locate a record matching the supplied correlation ID, possibly due to timing out, or a delete request has already been received.', about);
      const of = { cls, transaction: t.transaction, correlation: t.correlation };
      if (fn === 'delete') { s.taken = s.taken.filter((x) => x !== t); return reply('response', 'delete', of, null); }
      if (t.wait > 0) { t.wait--; return reply('acknowledgement', 'submit', of, null); }
      if (t.faults.length) return reply('error', 'submit', of, el('GovTalkErrors', el('Error', el('RaisedBy', 'Department'), el('Number', 3001), el('Type', 'business'), el('Text', 'The submission of this document has failed due to departmental specific business logic in the Body tag.'), el('Location'))),
        el('ErrorResponse', { xmlns: 'http://www.govtalk.gov.uk/CM/errorresponse', SchemaVersion: '2.0' }, el('Application', el('MessageCount', t.faults.length)), t.faults.map((f) => el('Error', el('RaisedBy', 'ChRIS'), el('Number', f.number), el('Type', f.type), el('Text', f.text), opt('Location', f.where)))));
      return reply('response', 'submit', of, null, el('SuccessResponse', { xmlns: 'http://www.inlandrevenue.gov.uk/SuccessResponse' }, el('IRmarkReceipt', el('dsig:Signature', { 'xmlns:dsig': 'http://www.w3.org/2000/09/xmldsig#' }, el('dsig:SignedInfo', el('dsig:Reference', el('dsig:DigestValue', t.mark)))), el('Message', { code: '0000' }, `HMRC has received the ${cls} document ref: ${t.ref ?? ''} at ${stamp.slice(11, 16)} on ${stamp.slice(8, 10)}/${stamp.slice(5, 7)}/${stamp.slice(0, 4)}. The associated IRmark was: ${base32(Buffer.from(t.mark, 'base64'))}. We strongly recommend that you keep this receipt electronically, and we advise that you also keep your submission electronically for your records. They are evidence of the information that you submitted to HMRC.`)), el('AcceptedTime', stamp)));
    }
    if (qualifier !== 'request' || !['submit', 'list'].includes(fn ?? '')) return no(1001, 'The submitted XML document failed to validate.', about);
    if (!known) return no(1046, 'Authentication Failure. The supplied user credentials failed validation for the requested service.', about);
    if (fn === 'list') return reply('response', 'list', { cls }, null, el('StatusReport', el('SenderID', '0000000000000000'), el('StartTimeStamp', stamp), el('EndTimeStamp', stamp), s.taken.filter((t) => t.cls === cls).map((t) => el('StatusRecord', el('TimeStamp', t.at), el('CorrelationID', t.correlation), el('TransactionID', t.transaction), el('Status', t.wait > 0 ? 'SUBMISSION_ACKNOWLEDGE' : t.faults.length ? 'SUBMISSION_ERROR' : 'SUBMISSION_RESPONSE')))));

    if (correlation) return no(1020, 'The CorrelationID element must be empty.', about);
    if (!body?.kids.length) return no(1042, 'The Body element is missing.', about);
    if (!CLASSES.test(cls)) return no(1001, 'The class isn\'t one this service takes.', about);
    const next = s.next; delete s.next;
    if (next === 'away') return new Response('Service unavailable', { status: 503 });
    // It never got there, though nobody can tell.
    if (next === 'never') throw new Error('lost');
    if (next === 'odd') return new Response('<html><body>Sorry</body></html>', { status: 200, headers: { 'content-type': 'text/html' } });

    const env = at(body, 'IRenvelope'), head = at(env, 'IRheader'), top = inner(env, '*').find((x) => x.name !== 'IRheader') ?? null, mark = wordsAt(head, 'IRmark'), faults: Fault[] = [], keys = (n: Node | null) => new Map(inner(at(n, 'Keys'), 'Key').map((k) => [k.attrs.Type, words(k)])), outer = keys(at(m, 'GovTalkDetails')), mine = keys(head);
    const bad = (number: number, text: string, where?: string) => faults.push({ number, type: 'business', text, where });
    if (mark !== markOf(body)) bad(2021, 'The supplied IRmark is incorrect.', '/hd:GovTalkMessage[1]/hd:Body[1]/IRenvelope[1]/IRheader[1]/IRmark[1]');
    for (const [k, v] of mine) if (outer.get(k) !== v) bad(5005, 'Keys in the GovTalkDetails do not match those in the IRheader.');
    if (mine.get('TaxOfficeNumber') !== wordsAt(top, 'EmpRefs/OfficeNo') || mine.get('TaxOfficeReference') !== wordsAt(top, 'EmpRefs/PayeRef')) bad(7756, 'The employer\'s references do not match the keys.');
    if (top?.name === 'FullPaymentSubmission') {
      const people = inner(top, 'Employee');
      if (!people.length && !at(top, 'FinalSubmission')) bad(7800, 'At least one Employee or a FinalSubmission must be submitted.');
      people.forEach((p, i) => {
        const where = `/hd:GovTalkMessage[1]/hd:Body[1]/fps:IRenvelope[1]/fps:FullPaymentSubmission[1]/fps:Employee[${i + 1}]`;
        if (!at(p, 'EmployeeDetails/NINO') && inner(at(p, 'EmployeeDetails/Address'), 'Line').length < 2) bad(7785, 'At least two [ADDRESSLINE] should be present if not ( [NINO] is present )', `${where}/fps:EmployeeDetails[1]`);
        if (every(p, 'PmtAfterLeaving').length && !every(p, 'LeavingDate').length) bad(7827, 'If [PAYMENTAFTERLEAVINGDATEINDICATOR] is present the following should be true: [LEAVINGDATE] is present', `${where}/fps:Employment[1]/fps:Payment[1]/fps:PmtAfterLeaving[1]`);
        if (next === 'refused' && !i) bad(7848, 'The National Insurance number does not match the name and date of birth.', `${where}/fps:EmployeeDetails[1]/fps:NINO[1]`);
      });
    } else if (next === 'refused') bad(7900, 'The Employer Payment Summary was refused for a test.');
    const t: Taken = { correlation: randomBytes(16).toString('hex').toUpperCase(), transaction: transaction ?? '', cls, at: stamp, mark: mark ?? '', ref: [...mine.values()].join('/'), wait: next === 'slow' ? 40 : 0, faults };
    s.taken = [...s.taken, t].slice(-200);
    // Taken, but the answer never gets back.
    if (next === 'lost') throw new Error('lost');
    return reply('acknowledgement', 'submit', { cls, transaction, correlation: t.correlation }, null);
  },
};
