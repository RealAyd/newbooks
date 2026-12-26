import { randomUUID } from 'node:crypto';
import type { Ctx } from '../../context';
import { type State, agreeing, allowed, another, json, renews, revoke } from './agree';
import type { StandIn } from './index';
import { type Day, addDays, isDay } from '@/lib/dates';
import { HOME } from '@/lib/currency';

export interface BankLine { /** The bank's own name for it. Some banks give none, and a line here can do without one too. */ id: string | null; date: Day; text: string; /** Pence, with money paid in as more than nothing. */ amount: number }
export interface BankAccountThere { id: string; name: string; kind: string; sort_code: string; number: string; /** What was in it before the first line, in pence. */ opening: number; lines: BankLine[] }
/** `next` is set by a test: what the next request for data is answered with instead. */
export interface PracticeBank extends State { bank: string; accounts: BankAccountThere[]; /** When somebody last agreed, which the 90 days run from. */ agreed: string | null; next?: 'gone' | 'limit' | 'busy' | 'sign in'; /** Set by a test: it answers nothing about accounts until this is taken away. */ down?: boolean; /** Lines put on a statement from now on get no name of their own, as at some banks. */ nameless?: boolean }

const DAYS = 90, no = (status: number, error: string, why: string) => json(status, { error, error_description: why, error_details: {} });
const ERRORS = { gone: [403, 'access_denied', 'Access to a specific resource has been denied.'], limit: [429, 'provider_request_limit_exceeded', 'Maximum number of requests per user allowed by provider exceeded.'], busy: [503, 'provider_error', 'The provider service is unavailable.'] } as const;
const ends = (s: PracticeBank): number => (s.agreed ? Date.parse(s.agreed) + DAYS * 86_400_000 : 0);
/** Puts lines on an account's statement, as if they had happened at the bank. */
export function happen(s: PracticeBank, account: string, lines: Omit<BankLine, 'id'>[]): void {
  const a = s.accounts.find((x) => x.id === account || `${x.sort_code}${x.number}` === account);
  if (!a) throw new Error(`The practice bank has no account ${account}.`);
  for (const l of lines) a.lines.push({ ...l, id: s.nameless ? null : `pb-${randomUUID().slice(0, 13)}` });
  a.lines.sort((x, y) => x.date.localeCompare(y.date));
}

/**
 * A bank as TrueLayer's Data API shows one: a person agrees, and for 90 days the accounts they shared can be read, with their balances
 * and settled lines. The agreement can be carried on, and ended. Written from TrueLayer's documentation of version 1.
 */
export const bankFeed: StandIn = {
  async start(ctx: Ctx): Promise<PracticeBank> {
    // It holds pounds alone. An account in another currency is somewhere else.
    const ours = await ctx.db.q<{ id: string; name: string; sort_code: string | null; account_number: string | null; opening_balance: number }>('select b.id, b.name, b.sort_code, b.account_number, b.opening_balance from bank_accounts b join accounts a on a.id = b.account_id where b.org_id = $1 and b.currency = $2 order by a.code, b.id', [ctx.org.id, HOME]);
    const accounts: BankAccountThere[] = [];
    for (const [i, b] of ours.entries()) {
      // The practice bank has had every line that is on the statement here, however it came.
      const lines = await ctx.db.q<{ date: Day; description: string; amount: number }>('select date, description, amount from bank_transactions where org_id = $1 and bank_account_id = $2 order by date, id', [ctx.org.id, b.id]);
      accounts.push({ id: `pa-${b.id.slice(0, 8)}`, name: b.name, kind: /sav|reserve|deposit/i.test(b.name) ? 'BUSINESS_SAVINGS' : 'BUSINESS_TRANSACTION', sort_code: (b.sort_code ?? '').replace(/\D/g, '').padStart(6, '0').slice(-6) || '040004', number: (b.account_number ?? '').replace(/\D/g, '').padStart(8, '0').slice(-8) || String(10_000_001 + i),
        opening: Number(b.opening_balance), lines: lines.map((l, n) => ({ id: `pb-old-${i}-${n}`, date: l.date, text: l.description, amount: Number(l.amount) })) });
    }
    // An account the organisation has at the bank and doesn't keep here, so that somebody is asked about it.
    if (accounts.length < 3) accounts.push({ id: 'pa-saver', name: 'Instant Saver', kind: 'BUSINESS_SAVINGS', sort_code: accounts[0]?.sort_code ?? '040004', number: '90000017', opening: 0, lines: [] });
    return { bank: 'Practice Bank', accounts, agreed: null };
  },
  async answer(req, path, state, now) {
    const s = state as PracticeBank, u = new URL(req.url), stamp = now.toISOString();
    if (path === '/agree' && u.searchParams.get('answer') === 'yes') s.agreed = stamp;
    const first = await agreeing(req, path, s, now, { seconds: 3600, reusable: true, over: () => now.getTime() > ends(s) });
    if (first) return first;
    if (path === '/delete' && req.method === 'DELETE' && s.down) return no(500, 'internal_server_error', 'Sorry, we are experiencing technical difficulties. Please try again later.');
    if (path === '/delete' && req.method === 'DELETE') { if (!allowed(req, s, now)) return no(401, 'invalid_token', 'The token is not valid.'); revoke(s); s.agreed = null; return json(200, {}); }
    if (path === '/api/connections/extend' && req.method === 'POST') {
      let b: any = null; try { b = await req.json(); } catch { /* answered below */ }
      const problem = (errors: Record<string, string[]>) => new Response(JSON.stringify({ type: 'https://docs.truelayer.com/docs/error-types#invalid-parameters', title: 'Invalid Parameters', status: 400, trace_id: randomUUID().replace(/-/g, ''), instance: '/connections/extend', errors }), { status: 400, headers: { 'content-type': 'application/problem+json' } });
      if (!b || typeof b !== 'object') return problem({ body: ['Must be JSON'] });
      const lacks = Object.fromEntries(['client_id', 'client_secret', 'refresh_token', 'redirect_uri'].filter((k) => typeof b[k] !== 'string' || !b[k]).map((k) => [k, ['Must be provided']]));
      // Software that isn't itself authorised has to say who reconfirmed, and that they did.
      if (b.user_has_reconfirmed_consent !== true) lacks.user_has_reconfirmed_consent = ['Must be true'];
      if (!b.user || typeof b.user.name !== 'string' || !b.user.name || !(b.user.email || b.user.phone)) lacks.user = ['A name and an email address or a phone number must be provided'];
      if (Object.keys(lacks).length) return problem(lacks);
      if (!renews(s, b.refresh_token) || !s.agreed) return new Response(JSON.stringify({ type: 'https://docs.truelayer.com/docs/error-types#unauthorised', title: 'Unauthorised', status: 401, trace_id: randomUUID().replace(/-/g, '') }), { status: 401, headers: { 'content-type': 'application/problem+json' } });
      if (s.next === 'sign in') {
        delete s.next;
        const q = new URLSearchParams({ response_type: 'code', client_id: b.client_id, redirect_uri: b.redirect_uri, state: String(b.state ?? ''), code_challenge: String(b.code_challenge ?? ''), code_challenge_method: 'S256' });
        return json(200, { action_needed: 'authentication_needed', user_input_link: `${u.origin}${u.pathname.replace(/\/api\/connections\/extend$/, '/agree')}?${q}` });
      }
      s.agreed = stamp;
      return json(200, { action_needed: 'no_action_needed', access_token: another(s, now, 3600), expires_in: 3600, token_type: 'Bearer', refresh_token: b.refresh_token });
    }
    if (!path.startsWith('/api/data/v1/') || req.method !== 'GET') return new Response('Not found', { status: 404 });
    if (s.down) return no(503, 'provider_error', 'The provider service is unavailable.');
    if (!allowed(req, s, now)) return no(401, 'invalid_token', `The token expired at '${stamp}'`);
    const fail = (e: readonly [number, string, string]) => no(e[0], e[1], e[2]);
    if (!s.agreed || now.getTime() > ends(s)) return fail(ERRORS.gone);
    if (s.next && s.next !== 'sign in') { const e = ERRORS[s.next]; delete s.next; return fail(e); }
    const [, , , , what, id, more] = path.split('/'), results = (r: unknown[]) => json(200, { results: r, status: 'Succeeded' });
    if (what === 'me') return results([{ client_id: 'newbooks', credentials_id: 'practice', consent_status: 'Authorised', consent_status_updated_at: s.agreed, consent_created_at: s.agreed, consent_expires_at: new Date(ends(s)).toISOString(), provider: { display_name: s.bank, provider_id: 'practice' }, scopes: ['info', 'accounts', 'balance', 'transactions', 'offline_access'] }]);
    const shown = (a: BankAccountThere) => ({ update_timestamp: stamp, account_id: a.id, account_type: a.kind, display_name: a.name, currency: 'GBP', account_number: { number: a.number, sort_code: a.sort_code.replace(/(\d\d)(\d\d)(\d\d)/, '$1-$2-$3'), swift_bic: 'PRACGB2L' }, provider: { provider_id: 'practice' } });
    if (what !== 'accounts') return new Response('Not found', { status: 404 });
    if (!id) return results(s.accounts.map(shown));
    const a = s.accounts.find((x) => x.id === decodeURIComponent(id)), today = stamp.slice(0, 10);
    if (!a) return no(404, 'account_not_found', 'The requested account cannot be found.');
    const total = (to: Day) => a.opening + a.lines.filter((l) => l.date <= to).reduce((t, l) => t + l.amount, 0);
    if (!more) return results([shown(a)]);
    if (more === 'balance') return results([{ currency: 'GBP', available: total(today) / 100, current: total(today) / 100, overdraft: 0, update_timestamp: stamp }]);
    if (more !== 'transactions') return new Response('Not found', { status: 404 });
    const from = u.searchParams.get('from') ?? addDays(today, -88), to = u.searchParams.get('to') ?? today;
    if (!isDay(from) || !isDay(to) || from > to) return no(400, 'invalid_date_range', 'Invalid date range provided.');
    // A bank only gives lines from more than 90 days back in the few minutes after somebody has signed in to it.
    if (from < addDays(today, -DAYS) && now.getTime() - Date.parse(s.agreed) > 5 * 60_000) return no(403, 'sca_exceeded', 'SCA exemption has expired. This resource is protected and should be accessed shortly after PSU Authentication. In order to access this resource, please have the PSU re-authenticate.');
    let running = total(addDays(from, -1));
    return results(a.lines.filter((l) => l.date >= from && l.date <= to && l.date <= today).map((l) => {
      running += l.amount;
      // The first name changes every time it is asked for, as TrueLayer says its own can. Only the second is one to keep.
      return { transaction_id: randomUUID().replace(/-/g, ''), ...(l.id ? { normalised_provider_transaction_id: l.id, provider_transaction_id: l.id } : {}), timestamp: `${l.date}T00:00:00Z`, description: l.text, amount: l.amount / 100, currency: 'GBP',
        transaction_type: l.amount < 0 ? 'DEBIT' : 'CREDIT', transaction_category: 'OTHER', transaction_classification: [], running_balance: { amount: running / 100, currency: 'GBP' }, meta: {} };
    }));
  },
};
