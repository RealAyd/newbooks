import { createPrivateKey, sign as signWith } from 'node:crypto';
import type { Ctx } from '../context';
import { UserError } from '../context';
import { ours } from './links';
import { type Answer, Outside, reach } from './reach';
import { isTest, placeOf, returnTo } from './services';
import { type Day, dayOf } from '@/lib/dates';

/**
 * A payment that a person agrees at their own bank, through TrueLayer's Payments API, version 3. NewBooks says who is to be paid, how
 * much and with what reference, and is given a page to send the person to. Nothing leaves until they agree it at the bank.
 * From TrueLayer's documentation, and its own signing library for the signature, read on 26 December 2026.
 */
export type There = 'waiting' | 'agreed' | 'sent' | 'failed';
export interface Seen { status: There; reason: string | null; /** The day the bank made it. */ on: Day | null; from: { sort: string; account: string } | null }

/** The letters TrueLayer takes for a reference and a name. Brackets are left out of both, because some banks refuse them. */
const plain = (s: string, most: number): string => s.normalize('NFKD').replace(/\p{M}/gu, '').replace(/[‘’`]/g, '\'').replace(/&/g, ' and ').replace(/[^a-zA-Z0-9\-:.,'+?/ ]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, most).trim();

/** What is asked for, exactly as it is sent. It is kept, because asking a second time has to use the same words. */
export function asking(by: { name: string; email: string }, p: { name: string; sort: string; account: string; amount: number; reference: string }, practice: boolean): object {
  const name = plain(p.name, 40), who = plain(by.name, 100);
  if (!name) throw new UserError(`The bank only takes plain letters and numbers, and nothing in the name ${p.name} is one. Pay this one from the list instead.`);
  if (!by.email || !who) throw new UserError('Your name and email address have to be on your account before you can pay from here.');
  return {
    amount_in_minor: p.amount, currency: 'GBP',
    payment_method: {
      type: 'bank_transfer',
      provider_selection: { type: 'user_selected', filter: { countries: ['GB'], release_channel: 'general_availability', customer_segments: ['business', 'corporate', 'retail'] }, scheme_selection: { type: 'instant_only', allow_remitter_fee: false } },
      beneficiary: { type: 'external_account', account_holder_name: name, account_identifier: { type: 'sort_code_account_number', sort_code: p.sort, account_number: p.account }, reference: plain(p.reference, 18) },
    },
    user: { name: who, email: by.email },
    hosted_page: { return_uri: returnTo(practice), country_code: 'GB', language_code: 'en', max_wait_for_result: 30 },
  };
}

/** TrueLayer wants every request that changes something signed with a key only this server has: a JWS with the body left out of it, over the method, the path, the key that makes it safe to repeat, and the body. */
export function signature(pem: string, kid: string, method: string, path: string, key: string, body: string): string {
  const b64 = (s: string | Buffer) => Buffer.from(s).toString('base64url'), head = b64(JSON.stringify({ alg: 'ES512', kid, tl_version: '2', tl_headers: 'Idempotency-Key' }));
  const said = `${head}.${b64(`${method} ${path}\nIdempotency-Key: ${key}\n${body}`)}`;
  return `${head}..${b64(signWith('sha512', Buffer.from(said), { key: createPrivateKey(pem), dsaEncoding: 'ieee-p1363' }))}`;
}
function sealOf(practice: boolean, path: string, key: string, body: string): string {
  if (practice) return 'practice';
  // A setting often can't hold a line break, so one written as \n is taken too.
  const pem = (process.env.TRUELAYER_SIGNING_KEY ?? '').replace(/\\n/g, '\n');
  try { return signature(pem, process.env.TRUELAYER_SIGNING_KID ?? '', 'POST', path, key, body); } catch { throw new UserError('The key this server signs payments with can\'t be read. Whoever runs it has to check TRUELAYER_SIGNING_KEY.'); }
}

const said = (a: Answer): string => { const b = a.body, each = b?.errors && typeof b.errors === 'object' ? Object.values(b.errors).flat().filter((x) => typeof x === 'string').join(' ') : ''; return String(each || b?.detail || b?.title || '').slice(0, 300); };
function refuse(a: Answer): never {
  if (a.status === 401 || a.status === 403) throw new Outside('The payment service doesn\'t accept this server. Whoever runs it has to check its TrueLayer settings, and that payments are switched on there.', a.status);
  if (a.status === 429 || a.status >= 500) throw new Outside('The payment service isn\'t answering just now. Try again in a few minutes.', a.status, null, a.status >= 500);
  throw new Outside(`The payment service wouldn't take this${said(a) ? `. It said: ${said(a)}` : '.'}`, a.status);
}
async function pass(ctx: Ctx, practice: boolean): Promise<string> {
  const us = ours('bank_pay', practice), r = await reach(ctx, 'bank_pay', { what: 'permission to set up payments', url: placeOf('bank_pay', practice).token!, method: 'POST', practice, again: true, form: { grant_type: 'client_credentials', client_id: us.id, client_secret: us.secret, scope: 'payments' } });
  if (!r.ok || typeof r.body?.access_token !== 'string') return refuse(r.ok ? { ...r, status: 502 } : r.status === 400 ? { ...r, status: 401 } : r);
  return r.body.access_token;
}
const post = async (ctx: Ctx, practice: boolean, what: string, path: string, key: string, body: string): Promise<Answer> => {
  const token = await pass(ctx, practice);
  // Asking again with the same key and the same words gives the same payment back, so a lost answer is safe to ask for twice.
  return reach(ctx, 'bank_pay', { what, url: `${placeOf('bank_pay', practice).api}${path}`, method: 'POST', practice, again: true, text: body, type: 'application/json; charset=utf-8', headers: { authorization: `Bearer ${token}`, 'idempotency-key': key, 'tl-signature': sealOf(practice, path, key, body) } });
};

/** Sets a payment up, and says where the person goes to agree it. That address opens the payment, so it is never kept. */
export async function setUp(ctx: Ctx, o: { key: string; body: string; practice: boolean }): Promise<{ id: string; page: string }> {
  const r = await post(ctx, o.practice, 'a payment to agree at your bank', '/v3/payments', o.key, o.body);
  if (!r.ok) refuse(r);
  const id = r.body?.id, page = r.body?.hosted_page?.uri;
  if (typeof id !== 'string' || typeof page !== 'string' || !fits(page, o.practice)) throw new Outside('The payment service\'s answer made no sense, so nothing has been started. Try again in a few minutes.', r.status, null, true);
  return { id, page };
}
/** Only TrueLayer's own page is ever opened, whatever an answer says. */
function fits(page: string, practice: boolean): boolean {
  if (practice) return page.startsWith('/connect/practice/pay?');
  try { const u = new URL(page); return u.host === new URL(placeOf('bank_pay', false).api).host || (u.protocol === 'https:' && u.host === (isTest('bank_pay') ? 'payment.truelayer-sandbox.com' : 'payment.truelayer.com')); } catch { return false; }
}

const STATUS: Record<string, There> = { authorization_required: 'waiting', authorizing: 'waiting', authorized: 'agreed', executed: 'sent', settled: 'sent', failed: 'failed' };
/** What has become of a payment. */
export async function look(ctx: Ctx, id: string, practice: boolean): Promise<Seen> {
  const token = await pass(ctx, practice), r = await reach(ctx, 'bank_pay', { what: 'what became of a payment', url: `${placeOf('bank_pay', practice).api}/v3/payments/${encodeURIComponent(id)}`, practice, headers: { authorization: `Bearer ${token}` } });
  if (!r.ok) refuse(r);
  const b = r.body ?? {}, status = STATUS[b.status], ids = Array.isArray(b.payment_source?.account_identifiers) ? b.payment_source.account_identifiers : [], from = ids.find((x: any) => x?.type === 'sort_code_account_number');
  if (!status) throw new Outside('The payment service\'s answer made no sense. Try again in a few minutes.', r.status);
  return { status, reason: typeof b.failure_reason === 'string' ? b.failure_reason : null, on: b.executed_at ? dayOf(b.executed_at) : null, from: from ? { sort: String(from.sort_code).replace(/\D/g, ''), account: String(from.account_number).replace(/\D/g, '') } : null };
}
/** Calls off a payment that nobody has agreed. One that has been can't be, and the answer is no. */
export async function callOff(ctx: Ctx, id: string, key: string, practice: boolean): Promise<boolean> {
  const r = await post(ctx, practice, 'calling off a payment', `/v3/payments/${encodeURIComponent(id)}/actions/cancel`, key, '');
  if (r.ok) return true;
  if ([400, 404, 409, 422].includes(r.status)) return false;
  return refuse(r);
}
