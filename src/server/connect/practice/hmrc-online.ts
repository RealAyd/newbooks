import { randomBytes } from 'node:crypto';
import type { State } from './agree';
import type { StandIn } from './index';
import { ENVELOPE, type Kid, type Node, at, base32, el, every, inner, markOf, opt, readXml, words, wordsAt } from '../xml';

interface Fault { number: number; type: 'fatal' | 'business'; text: string; where?: string }
interface Taken { correlation: string; transaction: string; cls: string; at: string; mark: string; /** The employer's PAYE reference. */ ref?: string; /** How many more times it says that it isn't ready. */ wait: number; faults: Fault[] }
/** `next` is set by a test: what happens to the next submission instead. */
interface Online extends State { taken: Taken[]; next?: 'lost' | 'away' | 'never' | 'slow' | 'refused' | 'odd'; /** Company tax returns it has taken: the company's reference and the period. */ returns?: string[] }

const xml = (x: Kid): Response => new Response(`<?xml version="1.0" encoding="UTF-8"?>\n${el('x', x).text.slice(3, -4)}`, { status: 200, headers: { 'content-type': 'text/xml; charset=utf-8' } });
const CLASSES = /^HMRC-(PAYE-RTI-(FPS|EPS)|CT-CT600)(-TIL)?$/;
/** What a page says under one of its tags. */
const tagged = (page: string, name: string): string | null => new RegExp(`name="[A-Za-z-]+:${name}"[^>]*>([^<]*)<`).exec(page)?.[1].trim() ?? null;
/** A date on a page, however it is written there. */
const dayIn = (s: string | null): string | null => { const m = /^(\d\d)\/(\d\d)\/(\d{4})$/.exec(s ?? ''), t = m ? null : Date.parse(`${s} UTC`); return m ? `${m[3]}-${m[2]}-${m[1]}` : t && !Number.isNaN(t) ? new Date(t).toISOString().slice(0, 10) : s; };

/**
 * HMRC's Transaction Engine, from its Document Submission Protocol 2.0, with the checks on a payroll report or a company tax return
 * that don't need HMRC's own records. The numbers and words of each refusal are HMRC's.
 */
export const hmrcOnline: StandIn = {
  async start(): Promise<Online> { return { taken: [] }; },
  async answer(req, path, state, now) {
    const s = state as Online, stamp = now.toISOString().replace('Z', ''), here = new URL(req.url), poll = `${here.origin}/${here.pathname.split('/')[1]}/api/poll`;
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
    let kept: string | null = null;
    if (top?.name === 'CompanyTaxReturn') {
      const info = at(top, 'CompanyInformation'), utr = wordsAt(info, 'Reference'), from = wordsAt(info, 'PeriodCovered/From'), to = wordsAt(info, 'PeriodCovered/To'), calc = at(top, 'CompanyTaxCalculation'), where = '/hd:GovTalkMessage[1]/hd:Body[1]/ct:IRenvelope[1]/ct:CompanyTaxReturn[1]';
      const pence = (n: Node | null, path: string): number => Math.round(+(wordsAt(n, path) ?? 0) * 100), file = (kind: string): string | null => { const n = at(top, `AttachedFiles/XBRLsubmission/${kind}/Instance/EncodedInlineXBRLDocument`); return n ? Buffer.from(words(n), 'base64').toString('utf8') : null; }, accounts = file('Accounts'), comp = file('Computation');
      if (mine.get('UTR') !== utr) bad(9100, 'There must be a Key element in the IRheader whose Type attribute is UTR and matches the tax reference in Box 3', `${where}/ct:CompanyInformation[1]/ct:Reference[1]`);
      if (to && to > stamp.slice(0, 10)) bad(9106, 'The return period To date cannot be later than today unless the type of company is 3 (Company in liquidation which is chargeable at the main rate following the first period after liquidation)', `${where}/ct:CompanyInformation[1]/ct:PeriodCovered[1]/ct:To[1]`);
      if (!accounts) bad(9113, 'You must provide a set of iXBRL accounts if the \'No accounts reason\' is absent', `${where}/ct:ReturnInfoSummary[1]/ct:Accounts[1]`);
      if (!comp) bad(9965, 'You must provide a Tax Computation with the return unless you provide a valid reason not to supply it', `${where}/ct:ReturnInfoSummary[1]/ct:Computations[1]`);
      if (accounts && wordsAt(info, 'RegistrationNumber') && tagged(accounts, 'UKCompaniesHouseRegisteredNumber') !== wordsAt(info, 'RegistrationNumber')) bad(1606, 'The UKCompaniesHouseRegisteredNumber in the accounts must match the RegistrationNumber in the CT600', 'Accounts');
      if (comp && (tagged(comp, 'TaxReference') !== utr || dayIn(tagged(comp, 'EndOfPeriodCoveredByReturn')) !== to)) bad(1607, 'The UTR on the Computation must match the UTR on the CT600 AND the \'date for the end of the period\' in the Computation must match the \'Period covered to\' date in the CT600.', 'Computations');
      for (const y of ['FinancialYearOne', 'FinancialYearTwo']) for (const d of inner(at(calc, `CorporationTaxChargeable/${y}`), 'Details')) if (pence(d, 'Tax') !== Math.round((pence(d, 'Profit') * +(wordsAt(d, 'TaxRate') ?? 0)) / 100)) bad(9204, 'The amount of Tax must equal the Amount of profit multiplied by the Rate of tax e.g. Box 345 must equal Box 335 multiplied by Box 340', `${where}/ct:CompanyTaxCalculation[1]/ct:CorporationTaxChargeable[1]/ct:${y}[1]/ct:Details[1]/ct:Tax[1]`);
      if (pence(calc, 'NetCorporationTaxChargeable') !== pence(calc, 'CorporationTax') - pence(calc, 'MarginalReliefForRingFenceTrades')) bad(9234, 'Box 440 must equal Box 430 minus Box 435', `${where}/ct:CompanyTaxCalculation[1]/ct:NetCorporationTaxChargeable[1]`);
      kept = `${utr} ${from} ${to}`;
      if (top.attrs.ReturnType !== 'amended' && s.returns?.includes(kept)) bad(3304, 'Original return already received for this period.');
      if (next === 'refused') bad(0, 'The company tax return was refused for a test.');
    } else if (mine.get('TaxOfficeNumber') !== wordsAt(top, 'EmpRefs/OfficeNo') || mine.get('TaxOfficeReference') !== wordsAt(top, 'EmpRefs/PayeRef')) bad(7756, 'The employer\'s references do not match the keys.');
    if (top?.name === 'CompanyTaxReturn') { if (kept && !faults.length) s.returns = [...(s.returns ?? []), kept].slice(-50); }
    else if (top?.name === 'FullPaymentSubmission') {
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
