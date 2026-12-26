import { randomUUID } from 'node:crypto';
import { type State, agreeing, allowed, json } from './agree';
import type { StandIn } from './index';

/** A payment as the practice bank remembers it. */
export interface PracticePayment { id: string; key: string; body: string; status: 'authorization_required' | 'authorizing' | 'authorized' | 'executed' | 'failed'; reason?: string; amount: number; name: string; sort: string; account: string; reference: string; back: string; made: string; done?: string; from?: { sort: string; account: string } }
/** `next` is set by a test: what the next request is answered with instead. "lost" takes the payment and loses the answer. */
export interface PracticePay extends State { payments: PracticePayment[]; next?: 'busy' | 'lost' | 'refused'; /** Set by a test: a payment that is agreed waits before the bank makes it. */ slow?: boolean; /** Set by a test: the bank doesn't say which account it was paid from. */ quiet?: boolean; /** Set by a test: what happens elsewhere while the next payment is being set up. */ during?: () => Promise<unknown> }

const no = (status: number, title: string, detail: string, errors?: Record<string, string[]>): Response => new Response(JSON.stringify({ type: `https://docs.truelayer.com/docs/error-types#${title.toLowerCase().replace(/ /g, '-')}`, title, status, trace_id: randomUUID().replace(/-/g, ''), detail, ...(errors ? { errors } : {}) }), { status, headers: { 'content-type': 'application/problem+json' } });
const LASTS = 15 * 60_000;
/** What is wrong with a payment, as TrueLayer's reference describes one. */
function wrong(b: any): Record<string, string[]> {
  const out: Record<string, string[]> = {}, m = b?.payment_method, to = m?.beneficiary, id = to?.account_identifier, must = (ok: unknown, k: string, why: string) => { if (!ok) out[k] = [why]; };
  must(Number.isSafeInteger(b?.amount_in_minor) && b.amount_in_minor > 0, 'amount_in_minor', 'Must be a whole number above 0');
  must(b?.currency === 'GBP', 'currency', 'Must be GBP');
  must(m?.type === 'bank_transfer' && m?.provider_selection?.type === 'user_selected', 'payment_method', 'Is not supported');
  must(to?.type === 'external_account', 'beneficiary.type', 'Is not supported');
  must(typeof to?.account_holder_name === 'string' && /^[^()]{1,40}$/.test(to.account_holder_name), 'beneficiary.account_holder_name', 'Is invalid');
  must(typeof to?.reference === 'string' && /^[a-zA-Z0-9\-:().,'+ ?/]{1,18}$/.test(to.reference), 'beneficiary.reference', 'Is invalid');
  must(id?.type === 'sort_code_account_number' && /^\d{6}$/.test(id.sort_code) && /^\d{8}$/.test(id.account_number), 'beneficiary.account_identifier', 'Is invalid');
  must(b?.user?.id || (b?.user?.name && (b.user.email || b.user.phone)), 'user', 'A name and an email address or a phone number must be provided');
  must(typeof b?.hosted_page?.return_uri === 'string', 'hosted_page.return_uri', 'Must be provided');
  return out;
}
const expire = (s: PracticePay, now: Date) => { for (const p of s.payments) if ((p.status === 'authorization_required' || p.status === 'authorizing') && now.getTime() - Date.parse(p.made) > LASTS) Object.assign(p, { status: 'failed', reason: 'expired', done: now.toISOString() }); };
/** What the person answers on the practice bank's page. Gives where they go next. */
export function decide(s: PracticePay, id: string, answer: string, from: { sort: string; account: string } | undefined, now: Date): { to: string; paid: PracticePayment | null } {
  expire(s, now);
  const p = s.payments.find((x) => x.id === id);
  if (!p) throw new Error('The practice bank has no such payment.');
  const back = `${p.back}?payment_id=${p.id}`;
  if (p.status !== 'authorization_required' && p.status !== 'authorizing') return { to: back, paid: null };
  if (answer === 'yes') { Object.assign(p, { status: s.slow ? 'authorized' : 'executed', from, ...(s.slow ? {} : { done: now.toISOString() }) }); return { to: back, paid: s.slow ? null : p }; }
  Object.assign(p, { status: 'failed', reason: answer === 'funds' ? 'insufficient_funds' : 'canceled', done: now.toISOString() });
  return { to: answer === 'funds' ? back : `${back}&error=tl_hpp_abandoned`, paid: null };
}
/**
 * Payments as TrueLayer's Payments API, version 3, makes them: set up with a key, agreed by a person on a page of its own, and then
 * looked up until the bank has made them. Written from its documentation. No money exists here.
 */
export const bankPay: StandIn = {
  async start(): Promise<PracticePay> { return { payments: [] }; },
  async answer(req, path, state, now) {
    const s = state as PracticePay, u = new URL(req.url), first = path === '/token' ? await agreeing(req, path, s, now, { seconds: 3600 }) : null;
    if (first) return first;
    if (path === '/page') {
      const r = decide(s, u.searchParams.get('payment') ?? '', u.searchParams.get('answer') ?? 'no', u.searchParams.get('sort') ? { sort: u.searchParams.get('sort')!, account: u.searchParams.get('account') ?? '' } : undefined, now);
      return new Response(null, { status: 302, headers: { location: r.to } });
    }
    if (!path.startsWith('/api/v3/payments')) return no(404, 'Not Found', 'Nothing is here.');
    const next = s.next; if (next !== 'lost') delete s.next;
    if (next === 'busy') return no(503, 'Provider Error', 'The provider service is unavailable.');
    if (next === 'refused') return no(403, 'Forbidden', 'This client may not make payments to external accounts.');
    if (!allowed(req, s, now)) return no(401, 'Unauthenticated', 'The access token is missing or has expired.');
    expire(s, now);
    const [, , , , id, , act] = path.split('/'), key = req.headers.get('idempotency-key') ?? '';
    if (req.method === 'POST' && (!req.headers.get('tl-signature') || !/^[0-9a-f-]{36}$/.test(key))) return no(400, 'Invalid Parameters', 'A signature and an idempotency key are needed.');
    if (req.method === 'POST' && !id) {
      const body = await req.text(), same = s.payments.find((p) => p.key === key);
      if (same && same.body !== body) return no(422, 'Idempotency Key Reuse', 'The idempotency key has been used for a different request.');
      let p = same;
      if (!p) {
        let b: any = null; try { b = JSON.parse(body); } catch { /* answered below */ }
        const bad = wrong(b);
        if (Object.keys(bad).length) return no(400, 'Invalid Parameters', 'Some parameters are invalid.', bad);
        const to = b.payment_method.beneficiary;
        p = { id: randomUUID(), key, body, status: 'authorization_required', amount: b.amount_in_minor, name: to.account_holder_name, sort: to.account_identifier.sort_code, account: to.account_identifier.account_number, reference: to.reference, back: b.hosted_page.return_uri, made: now.toISOString() };
        s.payments.push(p);
      }
      if (next === 'lost') { delete s.next; throw new Error('lost'); }
      const { during } = s; if (during) { delete s.during; await during(); }
      const page = u.host === 'practice.invalid' ? `/connect/practice/pay?payment=${p.id}` : `${u.origin}/bank_pay/page?payment=${p.id}`;
      return json(201, { id: p.id, user: { id: randomUUID() }, resource_token: randomUUID(), status: 'authorization_required', hosted_page: { uri: page } });
    }
    const p = s.payments.find((x) => x.id === id);
    if (!p) return no(404, 'Not Found', 'Payment could not be found.');
    if (req.method === 'POST' && act === 'cancel') {
      if (p.status !== 'authorization_required' && p.status !== 'authorizing') return no(400, 'Invalid State', 'Status of the payment does not allow this action to be executed.');
      Object.assign(p, { status: 'failed', reason: 'canceled', done: now.toISOString() });
      return new Response(null, { status: 202 });
    }
    if (req.method !== 'GET' || act) return no(404, 'Not Found', 'Nothing is here.');
    const source = p.from && !s.quiet ? { payment_source: { account_identifiers: [{ type: 'sort_code_account_number', sort_code: p.from.sort, account_number: p.from.account }], account_holder_name: 'The payer' } } : {};
    return json(200, { id: p.id, amount_in_minor: p.amount, currency: 'GBP', status: p.status, created_at: p.made, ...source, ...(p.status === 'executed' ? { executed_at: p.done } : {}), ...(p.status === 'failed' ? { failed_at: p.done, failure_reason: p.reason, failure_stage: 'authorizing' } : {}) });
  },
};
