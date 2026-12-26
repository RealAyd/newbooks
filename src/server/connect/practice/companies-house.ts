import { createHash } from 'node:crypto';
import type { State } from './agree';
import type { StandIn } from './index';
import { ENVELOPE, type Kid, type Node, at, el, inner, readXml, words, wordsAt } from '../xml';

interface Filed { submission: string; sender: string; company: string; at: string; code: 'ACCEPT' | 'REJECT' | 'PENDING' | 'PARKED' | 'INTERNAL_FAILURE'; /** How many more times it says that it is still being examined. */ wait: number; why: string | null }
/** `next` is set by a test: what happens to the next filing instead. */
interface House extends State { filed: Filed[]; last: Record<string, string>; next?: 'lost' | 'never' | 'away' | 'reject' | 'pending' | 'parked' | 'failure'; /** Set by a test: it can't say what became of anything just now. */ silent?: boolean }

const xml = (x: Kid): Response => new Response(`<?xml version="1.0" encoding="UTF-8"?>\n${el('x', x).text.slice(3, -4)}`, { status: 200, headers: { 'content-type': 'text/xml; charset=utf-8' } });
const md5 = (s: string): string => createHash('md5').update(s, 'utf8').digest('hex');
/** The numbers and words of Companies House's own errors, from appendix B of its specification. */
const ERRORS: Record<number, string> = { 501: 'Invalid Gateway Target (Class) supplied', 502: 'Authorisation Failure', 503: 'Repeat/non-incremental Transaction ID sent with request - Rejecting', 604: 'Invalid Request - Request XML contains missing fields or invalid data' };

/**
 * Companies House's XML Gateway as its Technical Interface Specification 5.3 describes it, for accounts: a filing is checked and taken
 * or refused at once, and its outcome is given when it is asked for. Like the real test service, it wants the test flag and package 0012.
 */
export const companiesHouse: StandIn = {
  async start(): Promise<House> { return { filed: [], last: {} }; },
  async answer(req, path, state, now) {
    const s = state as House, stamp = now.toISOString().replace(/\.\d+Z$/, '');
    if (req.method !== 'POST' || path !== '/api') return new Response('Not found', { status: 404 });
    let m: Node | null = null; try { m = readXml(await req.text()); } catch { /* answered below */ }
    const d = at(m, 'Header/MessageDetails'), cls = wordsAt(d, 'Class') ?? '', transaction = wordsAt(d, 'TransactionID') ?? '', who = at(m, 'Header/SenderDetails/IDAuthentication'), sender = wordsAt(who, 'SenderID') ?? '', value = wordsAt(who, 'Authentication/Value') ?? '';
    const reply = (qualifier: string, rest: Kid, body: Kid = null) => xml(el('GovTalkMessage', { xmlns: ENVELOPE }, el('EnvelopeVersion', '1.0'), el('Header', el('MessageDetails', el('Class', cls || 'Unknown'), el('Qualifier', qualifier), el('TransactionID', transaction), el('GatewayTimestamp', stamp))), el('GovTalkDetails', el('Keys'), rest), el('Body', body)));
    const no = (number: number, more = '') => reply('error', el('GovTalkErrors', el('Error', el('RaisedBy', 'CompaniesHouse'), el('Number', number), el('Type', 'fatal'), el('Text', `${ERRORS[number]}${more}`), el('Location'))));
    if (!m || m.attrs.xmlns !== ENVELOPE || !d || !transaction) return no(604);
    if (!/^[0-9a-f]{32}$/.test(sender) || !/^[0-9a-f]{32}$/.test(value) || value === md5('wrong')) return no(502);
    if (!/^[0-9A-F]{1,32}$/.test(transaction) || (s.last[sender] && BigInt(`0x${transaction}`) <= BigInt(`0x${s.last[sender]}`))) return no(503);
    s.last = { ...s.last, [sender]: transaction };

    if (cls === 'GetSubmissionStatus') {
      if (s.silent) return new Response('Service unavailable', { status: 503 });
      const q = at(m, 'Body/GetSubmissionStatus'), n = wordsAt(q, 'SubmissionNumber');
      if (!q || md5(wordsAt(q, 'PresenterID') ?? '') !== sender) return no(502);
      const mine = s.filed.filter((f) => f.sender === sender && (!n || f.submission === n));
      for (const f of mine) if (f.code === 'PENDING' && f.wait > 0) f.wait--; else if (f.code === 'PENDING') f.code = 'ACCEPT';
      return reply('response', null, el('SubmissionStatus', { xmlns: 'http://xmlgw.companieshouse.gov.uk' }, mine.map((f) => el('Status', el('SubmissionNumber', f.submission), el('StatusCode', f.code), el('CompanyNumber', f.company),
        f.code === 'REJECT' && el('Rejections', el('Reject', el('RejectCode', '0'), el('Description', f.why ?? 'Rejected'), el('InstanceNumber', '1'))), el('Examiner', el('Telephone', 'The practice copy of Companies House'), el('Comment', f.code === 'ACCEPT' ? 'Accepted submission' : f.code === 'REJECT' ? 'See reject reason' : f.code === 'PARKED' ? 'Waiting to hear from the presenter' : f.code === 'INTERNAL_FAILURE' ? 'Undefined Error' : 'Being examined'))))));
    }
    if (cls !== 'Accounts') return no(501);
    const next = s.next; delete s.next;
    if (next === 'away') return new Response('Service unavailable', { status: 503 });
    // It never got there, though nobody can tell.
    if (next === 'never') throw new Error('lost');
    const form = at(m, 'Body/FormSubmission'), head = at(form, 'FormHeader'), doc = at(form, 'Document'), get = (k: string) => wordsAt(head, k) ?? '', number = get('CompanyNumber'), submission = get('SubmissionNumber');
    const page = doc ? Buffer.from(words(at(doc, 'Data')), 'base64').toString('utf8') : '', inPage = /name="[A-Za-z-]+:UKCompaniesHouseRegisteredNumber"[^>]*>([^<]*)</.exec(page)?.[1].trim() ?? '';
    const lacks = !form ? 'the form' : form.attrs.xmlns !== 'http://xmlgw.companieshouse.gov.uk/Header' ? 'the form\'s namespace' : !/^\d{1,8}$/.test(number) ? 'CompanyNumber' : get('CompanyName').length < 3 ? 'CompanyName' : !/^.{6,8}$/.test(get('CompanyAuthenticationCode')) ? 'CompanyAuthenticationCode'
      : get('PackageReference') !== '0012' || wordsAt(d, 'GatewayTest') !== '1' ? 'PackageReference 0012 with GatewayTest 1, which is what the test service takes' : get('FormIdentifier') !== 'Accounts' ? 'FormIdentifier' : !/^[A-Za-z0-9]{6}$/.test(submission) ? 'SubmissionNumber' : !/^\d{4}-\d\d-\d\d$/.test(wordsAt(form, 'DateSigned') ?? '') ? 'DateSigned'
        : !doc || wordsAt(doc, 'ContentType') !== 'application/xml' || wordsAt(doc, 'Category') !== 'ACCOUNTS' ? 'Document' : !page.startsWith('<?xml version="1.0"?>') ? 'an accounts document whose first line is <?xml version="1.0"?>'
          : inPage.replace(/\D/g, '').padStart(8, '0') !== number.padStart(8, '0') ? 'the same company number in the accounts as in the form' : s.filed.some((f) => f.sender === sender && f.submission === submission) ? 'a SubmissionNumber that this presenter has not used before' : null;
    if (lacks) return no(604, `: ${lacks}`);
    s.filed = [...s.filed, { submission, sender, company: number.padStart(8, '0'), at: stamp, code: next === 'reject' ? 'REJECT' : next === 'pending' ? 'PENDING' : next === 'parked' ? 'PARKED' : next === 'failure' ? 'INTERNAL_FAILURE' : 'ACCEPT', wait: next === 'pending' ? 2 : 0, why: next === 'reject' ? 'Rejected for a test.' : null } satisfies Filed].slice(-200);
    // Taken, but the answer never gets back.
    if (next === 'lost') throw new Error('lost');
    return reply('response', null);
  },
};
