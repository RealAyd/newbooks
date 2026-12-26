import { createHash, randomInt } from 'node:crypto';
import type { Ctx } from '../context';
import { type Keys, call } from './links';
import { type Answer, Outside, reach } from './reach';
import { isTest, placeOf, standIn } from './services';
import { ENVELOPE, type Node, type Xml, at, el, inner, opt, readXml, words, wordsAt } from './xml';
import type { Day } from '@/lib/dates';

/**
 * Companies House's XML Gateway, which takes a company's accounts from software. Accounts are taken at once or refused at once, and
 * then examined, so their outcome is asked for afterwards. From the Technical Interface Specification 5.3, the schemas it names and
 * Companies House's own example of an accounts filing, read on 25 December 2026.
 */
const FORMS = 'http://xmlgw.companieshouse.gov.uk/Header', STATUS = 'http://xmlgw.companieshouse.gov.uk';
/** The reference Companies House gives to software it has tested. Everything sent to its test service has this one instead. */
export const TEST_PACKAGE = '0012';
const md5 = (s: string): string => createHash('md5').update(s, 'utf8').digest('hex');
let last = 0;
/** Each message has a number greater than the one before, as Companies House asks. Only digits, so it is greater however it is compared. */
export const nextTransaction = (): string => { last = Math.max(Date.now(), last + 1); return String(last); };
/** A number for one filing, which a presenter may never use twice: six letters and digits drawn by chance, so that two servers don't draw the same. */
export const newSubmission = (): string => Array.from({ length: 6 }, () => '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ'[randomInt(36)]).join('');
/** Companies House reads an email address only in this shape, and writes to it when something waits to be collected. */
export const emailFits = (s: string): boolean => /^[A-Za-z0-9._-]{1,64}@[A-Za-z0-9._-]{1,64}$/.test(s);

type Who = Pick<Keys, 'user' | 'password'>;
interface Sent { cls: string; body: Xml; test: boolean; email?: string | null }
/** The envelope round a message. The presenter's ID and code go as MD5 hashes, which is how Companies House wants them. */
export const envelope = (m: Sent, transaction: string, k: Who): string => `<?xml version="1.0" encoding="UTF-8"?>\n${el('GovTalkMessage', { xmlns: ENVELOPE }, el('EnvelopeVersion', '1.0'),
  el('Header', el('MessageDetails', el('Class', m.cls), el('Qualifier', 'request'), el('TransactionID', transaction), m.test && el('GatewayTest', '1')),
    el('SenderDetails', el('IDAuthentication', el('SenderID', md5(k.user ?? '')), el('Authentication', el('Method', 'clear'), el('Value', md5(k.password ?? '')))), opt('EmailAddress', m.email && emailFits(m.email) && m.email))),
  el('GovTalkDetails', el('Keys')), el('Body', m.body)).text}`;

export interface Filing {
  company: { /** As Companies House writes it, such as 01234567 or SC123456. */ number: string; name: string };
  /** The company's own code for filing, which stands for its signature. */
  code: string; package: string; submission: string; /** The day the directors approved the accounts. */ signed: Day;
  /** The accounts as a page that people and computers both read. Its first line has to be <?xml version="1.0"?>. */
  accounts: string;
}
/** Everything that isn't one of the characters Companies House's layout takes in a company's name: plain letters, digits, some punctuation and accented capitals. */
const NOT_IN_NAME = /[^A-Za-z0-9 !"#$%&'()*+,\-./:;<=>?@[\\\]{}\u00A3\u00A5\u00AB\u00BB\u00C0-\u00D6\u00D8-\u00DE\u0100\u0102\u0104\u0106\u0108\u010A\u010C\u010E\u0112\u0114\u0116\u0118\u011A\u011C\u011E\u0120\u0122\u0124\u0126\u0128\u012A\u012C\u012E\u0130\u0134\u0136\u0139\u013B\u013D\u013F\u0141\u0143\u0145\u0147\u014A\u014C\u014E\u0150\u0152\u0154\u0156\u0158\u015A\u015C\u015E\u0160\u0162\u0164\u0166\u0168\u016A\u016C\u016E\u0170\u0172\u0174\u0176\u0178\u0179\u017B\u017D\u017F\u0192\u01FA\u01FC\u01FE\u01FF\u1E80\u1E82\u1E84\u1E85\u1EF2\u1EF3\u2018\u2019\u201C\u201D\u20AC]/g;
/**
 * A company's name as Companies House takes it. It goes in capitals, which is how the register holds names and the only way the layout
 * takes most accented letters. Whatever still doesn't fit is left out.
 */
export const nameFor = (name: string): string => name.toUpperCase().replace(/[–—]/g, '-').replace(NOT_IN_NAME, ' ').replace(/\s+/g, ' ').trim().slice(0, 160);
const kind = (number: string): string => (/^SC/i.test(number) ? 'SC' : /^NI/i.test(number) ? 'NI' : /^R/i.test(number) ? 'R' : 'EW');
/** A set of accounts in Companies House's form for filing anything: who it is for, when it was signed, and the document. */
export const accountsForm = (x: Filing): Xml => el('FormSubmission', { xmlns: FORMS },
  el('FormHeader', el('CompanyNumber', x.company.number.replace(/\D/g, '')), el('CompanyType', kind(x.company.number)), el('CompanyName', nameFor(x.company.name)),
    el('CompanyAuthenticationCode', x.code), el('PackageReference', x.package), el('Language', 'EN'), el('FormIdentifier', 'Accounts'), el('SubmissionNumber', x.submission)),
  el('DateSigned', x.signed), el('Form'),
  el('Document', el('Data', Buffer.from(x.accounts, 'utf8').toString('base64')), el('Date', x.signed), el('Filename', `accounts-${x.submission}.html`), el('ContentType', 'application/xml'), el('Category', 'ACCOUNTS')));

export interface Fault { number: number | null; text: string }
const faultsIn = (m: Node): Fault[] => inner(at(m, 'GovTalkDetails/GovTalkErrors'), 'Error').map((e) => ({ number: Number(wordsAt(e, 'Number')) || null, text: (wordsAt(e, 'Text') ?? '').replace(/\s+/g, ' ') }));
const wrong = (a: { text: string }): string | null => { try { const e = faultsIn(readXml(a.text))[0]; return e ? `${e.text || 'Refused'}${e.number ? ` (${e.number})` : ''}`.slice(0, 300) : null; } catch { return 'The answer couldn\'t be read'; } };
const post = { path: '', method: 'POST' as const, type: 'text/xml; charset=utf-8', headers: { accept: 'text/xml, application/xml' }, wrong };
/** Companies House's numbers for a presenter's ID or code it doesn't know, and for a message numbered below one it already has. */
const NOT_KNOWN = 502, OUT_OF_ORDER = 503;
const testing = (practice: boolean): boolean => practice || isTest('companies_house');

const BUSY = 'Companies House isn\'t answering just now.';
const pause = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, standIn() ? ms / 100 : ms));
/**
 * Asks something that changes nothing there. Each try is a new message with a new number, because Companies House takes a number once
 * and turns away a message that repeats one. So the same message is never sent twice, as it would be for most services.
 */
async function asking(send: (transaction: string) => Promise<Answer>, later: string): Promise<Node> {
  for (let n = 1; ; n++) {
    let a: Answer | null = null;
    try { a = await send(nextTransaction()); } catch (e) { if (!(e instanceof Outside)) throw e; if (n >= 3) throw new Outside(`${BUSY} ${later}`, e.status); }
    if (a?.ok) {
      let m: Node;
      try { m = readXml(a.text); } catch { throw new Outside(`Companies House's answer couldn't be read. ${later}`, a.status); }
      // Another message of this presenter's got there first with a later number, so this one is asked again with a new one.
      if (n >= 3 || !faultsIn(m).some((f) => f.number === OUT_OF_ORDER)) return m;
    } else if (n >= 3) throw new Outside(`${BUSY} ${later}`, a?.status ?? null);
    await pause(n * 1500);
  }
}
const statusBody = (submission: string, k: Who): Xml => el('GetSubmissionStatus', { xmlns: STATUS }, el('SubmissionNumber', submission), el('PresenterID', k.user ?? ''));

/** Whether Companies House knows a presenter's ID and code, found out by asking about a filing that doesn't exist. Nothing is kept. */
export async function knows(ctx: Ctx, k: Who, practice: boolean): Promise<boolean> {
  const m = await asking((transaction) => reach(ctx, 'companies_house', { what: 'a check of the presenter\'s ID and code', url: placeOf('companies_house', practice).api, method: 'POST', type: post.type, headers: post.headers, wrong, practice,
    text: envelope({ cls: 'GetSubmissionStatus', body: statusBody('000000', k), test: testing(practice) }, transaction, k) }), 'Try again in a few minutes.');
  return !faultsIn(m).some((f) => f.number === NOT_KNOWN);
}

export type Taken = ({ state: 'taken'; /** When Companies House received them, which is the time that counts in law. */ at: string | null } | { state: 'refused'; faults: Fault[] }) & { /** The number of the message that carried them. */ transaction: string };
/**
 * Sends accounts once. Companies House either takes them and says when, or refuses them there and then, and what it refuses was never
 * delivered. If no answer comes back they may still have arrived, so the outcome has to be asked for before anything goes again.
 */
export async function fileAccounts(ctx: Ctx, link: string, x: Omit<Filing, 'package'>, o: { practice: boolean; email?: string | null }): Promise<Taken> {
  const test = testing(o.practice), pack = test ? TEST_PACKAGE : process.env.COMPANIES_HOUSE_PACKAGE ?? '', body = accountsForm({ ...x, package: pack });
  for (let n = 1; ; n++) {
    const transaction = nextTransaction();
    const a = await call(ctx, link, { ...post, what: 'the accounts', seconds: 90, write: (k) => envelope({ cls: 'Accounts', body, test, email: o.email }, transaction, k) });
    if (!a.ok) throw new Outside(a.status >= 500 ? 'Companies House isn\'t answering just now, and it isn\'t known whether the accounts arrived. NewBooks will find out before anything is sent again.' : `Companies House answered with error ${a.status}. Nothing was taken.`, a.status, null, a.status >= 500);
    let m: Node;
    try { m = readXml(a.text); } catch { throw new Outside('Companies House\'s answer couldn\'t be read, so it isn\'t known whether the accounts arrived. NewBooks will find out before anything is sent again.', a.status, null, true); }
    const faults = faultsIn(m);
    // Another message of this presenter's got there first with a later number. Nothing was delivered, so it goes once more with a new one.
    if (n === 1 && faults.some((f) => f.number === OUT_OF_ORDER)) continue;
    return faults.length || wordsAt(m, 'Header/MessageDetails/Qualifier') === 'error' ? { state: 'refused', faults, transaction } : { state: 'taken', at: wordsAt(m, 'Header/MessageDetails/GatewayTimestamp'), transaction };
  }
}

export interface Status { code: 'ACCEPT' | 'REJECT' | 'PENDING' | 'PARKED' | 'INTERNAL_FAILURE'; rejects: { code: string; text: string }[]; /** What whoever examined them wrote. */ comment: string | null }
const NONE = /no transactions? found/i;
/** Reads what Companies House says became of one filing. Null means it has no filing with that number from this presenter. */
export function readStatus(m: Node, submission: string): Status | null {
  const s = inner(at(m, 'Body/SubmissionStatus'), 'Status').filter((x) => wordsAt(x, 'SubmissionNumber') === submission).at(-1);
  if (!s) return null;
  const rejects = inner(at(s, 'Rejections'), 'Reject').map((r) => ({ code: wordsAt(r, 'RejectCode') ?? '', text: words(at(r, 'Description')).replace(/\s+/g, ' ').trim() })), code = wordsAt(s, 'StatusCode');
  if (rejects.some((r) => NONE.test(r.text))) return null;
  if (!code || !['ACCEPT', 'REJECT', 'PENDING', 'PARKED', 'INTERNAL_FAILURE'].includes(code)) throw new Outside('Companies House\'s answer about the accounts couldn\'t be read. NewBooks will ask again later.', null);
  return { code: code as Status['code'], rejects, comment: wordsAt(s, 'Examiner/Comment') };
}
/** What became of one filing. Null means it never arrived. Companies House remembers an outcome for 90 days. */
export async function statusOf(ctx: Ctx, link: string, submission: string, o: { practice: boolean }): Promise<Status | null> {
  const later = 'NewBooks will ask again later.';
  const m = await asking((transaction) => call(ctx, link, { ...post, what: 'what became of the accounts', write: (k) => envelope({ cls: 'GetSubmissionStatus', body: statusBody(submission, k), test: testing(o.practice) }, transaction, k) }), later), faults = faultsIn(m);
  if (faults.some((f) => NONE.test(f.text))) return null;
  if (faults.some((f) => f.number === NOT_KNOWN)) throw new Outside('Companies House no longer knows the presenter\'s ID and code that are kept here. Connect to Companies House again with the right ones.', null);
  if (faults.length) throw new Outside(`Companies House couldn't say what became of the accounts. ${faults[0].text}`, null);
  return readStatus(m, submission);
}
