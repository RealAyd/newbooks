import { randomBytes } from 'node:crypto';
import type { Ctx } from '../context';
import { PRODUCT, VERSION } from './hmrc';
import { type Answer, Outside, reach } from './reach';
import { isTest, placeOf, service } from './services';
import { ENVELOPE, type Node, Xml, at, el, every, inner, opt, readXml, words, wordsAt } from './xml';

/**
 * HMRC's Transaction Engine, which takes payroll reports and company tax returns. A message is taken first and answered later, so it is
 * followed up until the answer comes, and then cleared away there. From HMRC's Document Submission Protocol 2.0, read on 25 December 2026.
 */
/** Which service a kind of document belongs to. Payroll and corporation tax share the engine, and are listed and permitted apart. */
const keyOf = (cls: string): 'hmrc_online' | 'hmrc_ct' => (cls.startsWith('HMRC-CT-') ? 'hmrc_ct' : 'hmrc_online');
/** What somebody signs in to HMRC with. It is asked for each time, used once, and never kept or logged. */
export interface SignIn { user: string; password: string }
export interface Message { /** HMRC's name for this kind of document. */ cls: string; keys: [type: string, value: string][]; /** What goes in the body, already marked. */ xml: string }
/** Where the answer will be. */
export interface Follow { cls: string; transaction: string; correlation: string | null; url: string | null; /** Not to be asked before this. */ after: string | null; /** Answered, and still to be cleared away at HMRC. */ clear?: boolean }
export interface Fault { by: string; number: number | null; text: string; where: string | null }
export type Heard =
  | { state: 'waiting'; follow: Follow }
  | { state: 'done'; follow: Follow; /** The mark on HMRC's receipt. */ mark: string | null; at: string | null; said: string[] }
  | { state: 'refused'; follow: Follow; /** Who somebody signed in as, and not the message, was the trouble. */ signIn: boolean; /** The engine knows nothing of it. */ gone: boolean; faults: Fault[] };

export const newTransaction = (): string => randomBytes(16).toString('hex').toUpperCase();

interface Envelope { cls: string; qualifier: 'request' | 'poll'; fn: 'submit' | 'delete' | 'list'; transaction?: string; correlation?: string | null; signIn?: SignIn; keys?: [string, string][]; body?: Xml | Xml[] }
export function envelope(m: Envelope): string {
  const key = keyOf(m.cls), sends = m.fn === 'submit' && m.qualifier === 'request', vendor = sends ? process.env[service(key).id!] || '0000' : null;
  return `<?xml version="1.0" encoding="UTF-8"?>\n${el('GovTalkMessage', { xmlns: ENVELOPE },
    el('EnvelopeVersion', '2.0'),
    el('Header',
      el('MessageDetails', el('Class', m.cls), el('Qualifier', m.qualifier), el('Function', m.fn), opt('TransactionID', m.transaction), el('CorrelationID', m.correlation ?? ''), el('Transformation', 'XML'), m.qualifier === 'request' && el('GatewayTest', isTest(key) ? '1' : '0')),
      m.signIn && el('SenderDetails', el('IDAuthentication', el('SenderID', m.signIn.user), el('Authentication', el('Method', 'clear'), el('Role', 'principal'), el('Value', m.signIn.password))))),
    el('GovTalkDetails', el('Keys', (m.keys ?? []).map(([type, v]) => el('Key', { Type: type }, v))), vendor && el('ChannelRouting', el('Channel', el('URI', vendor), el('Product', PRODUCT), el('Version', VERSION)))),
    m.body && el('Body', m.body)).text}`;
}

const faultsIn = (n: Node | null): Fault[] => inner(n, 'Error').map((e) => ({ by: wordsAt(e, 'RaisedBy') ?? '', number: Number(wordsAt(e, 'Number')) || null, text: inner(e, 'Text').map((t) => words(t).trim()).filter(Boolean).join(' '), where: wordsAt(e, 'Location') }));
/** What is wrong, when the answer came back as if all was well. It goes in the log of calls. */
const wrong = (a: Answer): string | null => { try { const r = readXml(a.text), e = faultsIn(at(r, 'GovTalkDetails/GovTalkErrors'))[0]; return wordsAt(r, 'Header/MessageDetails/Qualifier') === 'error' ? `${e?.text || 'Refused'}${e?.number ? ` (${e.number})` : ''}`.slice(0, 300) : null; } catch { return 'The answer couldn\'t be read'; } };

/** Only HMRC's own server is ever asked for the answer, whatever address comes back. */
function theirs(url: string | null, practice: boolean, cls: string): string | null {
  const home = new URL(placeOf(keyOf(cls), practice).api);
  try { const u = new URL(url ?? ''); return u.host === home.host && u.protocol === home.protocol ? u.href : null; } catch { return null; }
}
function hear(text: string, f: Follow, practice: boolean): Heard {
  const m = readXml(text), d = at(m, 'Header/MessageDetails'), qualifier = wordsAt(d, 'Qualifier'), correlation = wordsAt(d, 'CorrelationID') ?? f.correlation, point = at(d, 'ResponseEndPoint');
  const follow: Follow = { ...f, correlation, url: theirs(point && words(point).trim(), practice, f.cls) ?? f.url, after: new Date(Date.now() + Math.min(Math.max(Number(point?.attrs.PollInterval) || 0, 0), 3600) * 1000).toISOString() };
  if (qualifier === 'acknowledgement') { if (!correlation) throw new Error('HMRC took a message without saying how to follow it.'); return { state: 'waiting', follow }; }
  if (qualifier === 'response') {
    const r = at(m, 'Body/SuccessResponse');
    return { state: 'done', follow, mark: every(r, 'DigestValue').map((x) => words(x).trim())[0] ?? null, at: wordsAt(r, 'AcceptedTime'), said: every(r, 'Message').map((x) => words(x).trim().replace(/\s+/g, ' ')).filter(Boolean) };
  }
  if (qualifier !== 'error') throw new Error(`HMRC answered with "${qualifier}", which isn't one of its answers.`);
  // The department's own list says more than the engine's one line about it.
  const engine = faultsIn(at(m, 'GovTalkDetails/GovTalkErrors')), full = faultsIn(at(m, 'Body/ErrorResponse')), has = (...n: number[]) => engine.some((e) => n.includes(e.number ?? 0));
  return { state: 'refused', follow, signIn: has(1002, 1046), gone: has(2000), faults: full.length ? full : engine };
}

/** Sends one message. It is sent once: if no answer comes back it may still have arrived, so HMRC has to be asked before it goes again. */
export async function submit(ctx: Ctx, m: Message, o: { signIn: SignIn; transaction: string; practice: boolean; what: string }): Promise<Heard> {
  const f: Follow = { cls: m.cls, transaction: o.transaction, correlation: null, url: null, after: null };
  const a = await reach(ctx, keyOf(m.cls), { what: o.what, url: placeOf(keyOf(m.cls), o.practice).api, method: 'POST', type: 'application/xml; charset=utf-8', headers: { accept: 'application/xml, text/xml' }, seconds: 90, practice: o.practice, wrong, text: envelope({ cls: m.cls, qualifier: 'request', fn: 'submit', transaction: o.transaction, signIn: o.signIn, keys: m.keys, body: new Xml(m.xml) }) });
  if (!a.ok) throw new Outside(a.status >= 500 ? 'HMRC\'s service isn\'t working just now, and it isn\'t known whether this arrived. NewBooks will ask before anything is sent again.' : `HMRC answered with error ${a.status}. Nothing was taken.`, a.status, null, a.status >= 500);
  try { return hear(a.text, f, o.practice); } catch { throw new Outside('HMRC\'s answer couldn\'t be read, so it isn\'t known whether this arrived. NewBooks will ask before anything is sent again.', a.status, null, true); }
}
const ask = async (ctx: Ctx, f: Follow, practice: boolean, what: string, m: Envelope): Promise<string> => {
  const a = await reach(ctx, keyOf(f.cls), { what, url: theirs(f.url, practice, f.cls) ?? placeOf(keyOf(f.cls), practice).api, method: 'POST', again: true, type: 'application/xml; charset=utf-8', headers: { accept: 'application/xml, text/xml' }, practice, wrong, text: envelope(m) });
  if (!a.ok) throw new Outside('HMRC\'s service isn\'t working just now. NewBooks will ask again later.', a.status);
  return a.text;
};
/** Asks what became of a message. Nobody has to sign in for this. */
export async function poll(ctx: Ctx, f: Follow, practice: boolean, what: string): Promise<Heard> {
  const text = await ask(ctx, f, practice, what, { cls: f.cls, qualifier: 'poll', fn: 'submit', correlation: f.correlation });
  try { return hear(text, f, practice); } catch { throw new Outside('HMRC\'s answer couldn\'t be read. NewBooks will ask again later.', 200); }
}
/** Tells HMRC that its answer has been read, which it asks for. */
export async function clear(ctx: Ctx, f: Follow, practice: boolean): Promise<boolean> {
  if (!f.correlation) return true;
  const m = readXml(await ask(ctx, f, practice, 'clearing away an answer', { cls: f.cls, qualifier: 'request', fn: 'delete', correlation: f.correlation }));
  return wordsAt(m, 'Header/MessageDetails/Qualifier') === 'response' || faultsIn(at(m, 'GovTalkDetails/GovTalkErrors')).some((e) => e.number === 2000);
}
export interface Held { correlation: string; transaction: string; status: string }
/** What the engine holds for whoever signs in. It is how a message whose answer was lost is found again. */
export async function held(ctx: Ctx, cls: string, signIn: SignIn, practice: boolean): Promise<Held[] | Extract<Heard, { state: 'refused' }>> {
  const f: Follow = { cls, transaction: '', correlation: null, url: null, after: null }, text = await ask(ctx, f, practice, 'what HMRC holds from here', { cls, qualifier: 'request', fn: 'list', signIn, body: [el('IncludeIdentifiers', '1')] }), m = readXml(text);
  if (wordsAt(m, 'Header/MessageDetails/Qualifier') === 'error') return hear(text, f, practice) as Extract<Heard, { state: 'refused' }>;
  return every(m, 'StatusRecord').map((r) => ({ correlation: wordsAt(r, 'CorrelationID') ?? '', transaction: wordsAt(r, 'TransactionID') ?? '', status: wordsAt(r, 'Status') ?? '' }));
}
