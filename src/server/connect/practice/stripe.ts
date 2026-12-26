import type { Ctx } from '../../context';
import type { State } from './agree';
import type { StandIn } from './index';
import { addDays } from '@/lib/dates';

/**
 * A practice copy of Stripe's balance, made from its API documentation: what is in the balance, and the list of everything that changed
 * it, newest first, a page at a time. It takes a key the way Stripe does and refuses one that isn't allowed to read.
 */
export interface StripeMove {
  id: string; type: string; /** In pence: the whole of a payment, with the fee taken apart from it. */ amount: number; fee: number;
  /** Seconds since 1970, as Stripe counts time. */ created: number; description?: string | null; currency?: string;
  /** The payment, refund or payout this belongs to, which Stripe gives in full when asked to. */
  source?: { id: string; object: string; description?: string | null; billing_details?: { name?: string | null }; receipt_email?: string | null; metadata?: Record<string, string> } | null;
}
export interface PracticeStripe extends State {
  /** The key it knows. "any" takes whatever looks like a key that can only read, for the demonstration. */
  key: string; moves: StripeMove[];
  /** What the key hasn't been allowed to read. */
  lacks?: ('balance' | 'changes' | 'payments')[];
  faults?: ('down' | 'slow')[]; /** How many at a time, when a test wants to see pages. */ page?: number; asked?: number;
}
const fail = (status: number, type: string, message: string, code?: string): Response => new Response(JSON.stringify({ error: { type, message, ...(code ? { code } : {}), doc_url: 'https://docs.stripe.com/error-codes' } }), { status, headers: { 'content-type': 'application/json', 'request-id': `req_${Math.random().toString(36).slice(2, 16)}` } });
const ok = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json', 'request-id': `req_${Math.random().toString(36).slice(2, 16)}` } });
const seconds = (at: Date | string): number => Math.floor(new Date(at).getTime() / 1000);

export const stripe: StandIn = {
  /** Two customers have paid by card for the two newest invoices that are waiting here, and one of the payments has been paid out to the bank. */
  async start(ctx: Ctx): Promise<PracticeStripe> {
    const open = await ctx.db.q<{ number: string; owed: number; name: string; email: string | null }>("select i.number, (i.gross - i.paid)::int as owed, c.name, c.email from ar_invoices i join customers c on c.id = i.customer_id where i.org_id = $1 and i.kind = 'invoice' and i.status = 'issued' and not i.disputed and i.gross - i.paid between 5000 and 500000 order by i.invoice_date desc, i.number desc limit 2", [ctx.org.id]);
    const paid = open.length ? open : [{ number: 'ORDER 1041', owed: 240_00, name: 'A customer', email: null }, { number: 'ORDER 1042', owed: 96_00, name: 'Another customer', email: null }];
    const moves: StripeMove[] = [], at = (back: number, hour: number) => seconds(`${addDays(ctx.today, -back)}T${String(hour).padStart(2, '0')}:15:00Z`);
    for (const [i, p] of paid.entries()) moves.push({ id: `txn_practice${i + 1}`, type: 'charge', amount: p.owed, fee: Math.round(p.owed * 0.015) + 20, created: at(2 - i, 10 + i), description: `Invoice ${p.number}`, source: { id: `ch_practice${i + 1}`, object: 'charge', description: `Invoice ${p.number}`, billing_details: { name: p.name }, receipt_email: p.email, metadata: {} } });
    // The first payment, less its fee, went to the bank the day after it was made.
    moves.push({ id: 'txn_practice9', type: 'payout', amount: -(moves[0].amount - moves[0].fee), fee: 0, created: at(1, 6), description: 'STRIPE PAYOUT', source: { id: 'po_practice1', object: 'payout' } });
    return { key: 'any', moves };
  },
  async answer(req, path, state, now) {
    const s = state as PracticeStripe, u = new URL(req.url), q = u.searchParams;
    if (!path.startsWith('/api/v1/')) return fail(404, 'invalid_request_error', `Unrecognized request URL (${req.method}: ${path}).`);
    s.asked = (s.asked ?? 0) + 1;
    const fault = s.faults?.shift();
    if (fault === 'down') return fail(503, 'api_error', 'An unknown error occurred');
    if (fault === 'slow') return fail(429, 'invalid_request_error', 'Request rate limit exceeded.', 'rate_limit');
    const key = Buffer.from(/^Basic (.+)$/.exec(req.headers.get('authorization') ?? '')?.[1] ?? '', 'base64').toString().replace(/:$/, '') || (/^Bearer (.+)$/.exec(req.headers.get('authorization') ?? '')?.[1] ?? '');
    if (!key || (s.key === 'any' ? !/^rk_(test|live)_\w+$/.test(key) : key !== s.key)) return fail(401, 'invalid_request_error', `Invalid API Key provided: ${key.slice(0, 8)}${'*'.repeat(Math.max(0, key.length - 12))}${key.slice(-4)}`);
    if (req.method !== 'GET') return fail(403, 'invalid_request_error', `The provided key '${key.slice(0, 8)}***' does not have the required permissions for this endpoint. Having the 'rak_write' permission would allow this request to continue.`);
    const denied = (what: string, permission: string) => (s.lacks?.includes(what as never) ? fail(403, 'invalid_request_error', `The provided key '${key.slice(0, 8)}***' does not have the required permissions for this endpoint on account 'acct_practice'. Having the '${permission}' permission would allow this request to continue.`) : null);
    const net = (m: StripeMove) => m.amount - m.fee, mine = s.moves.filter((m) => (m.currency ?? 'gbp') === 'gbp' && m.created <= seconds(now));
    if (path === '/api/v1/balance') {
      // What came in during the last two days isn't free to pay out yet.
      const fresh = seconds(now) - 2 * 86_400, pending = mine.filter((m) => m.created > fresh && m.amount > 0).reduce((t, m) => t + net(m), 0), all = mine.reduce((t, m) => t + net(m), 0);
      return denied('balance', 'rak_balance_read') ?? ok({ object: 'balance', available: [{ amount: all - pending, currency: 'gbp', source_types: { card: all - pending } }], connect_reserved: [{ amount: 0, currency: 'gbp' }], livemode: false, pending: [{ amount: pending, currency: 'gbp', source_types: { card: pending } }] });
    }
    if (path === '/api/v1/balance_transactions') {
      const full = q.getAll('expand[]').includes('data.source'), no = denied('changes', 'rak_balance_transaction_source_read') ?? (full ? denied('payments', 'rak_charge_read') : null);
      if (no) return no;
      const n = (k: string) => (q.get(k) === null ? null : Number(q.get(k))), from = n('created[gte]'), gt = n('created[gt]'), lt = n('created[lt]'), lte = n('created[lte]'), size = Math.min(Math.max(Number(q.get('limit')) || 10, 1), s.page ?? 100);
      if ([from, gt, lt, lte].some((x) => x !== null && !Number.isFinite(x))) return fail(400, 'invalid_request_error', 'Invalid timestamp: must be an integer Unix timestamp');
      const rows = s.moves.filter((m) => (!q.get('currency') || (m.currency ?? 'gbp') === q.get('currency')) && m.created <= seconds(now) && (from === null || m.created >= from) && (gt === null || m.created > gt) && (lt === null || m.created < lt) && (lte === null || m.created <= lte))
        .sort((a, b) => b.created - a.created || b.id.localeCompare(a.id)), after = q.get('starting_after'), start = after ? rows.findIndex((m) => m.id === after) + 1 : 0;
      if (after && !start) return fail(400, 'invalid_request_error', `No such balance transaction: '${after}'`, 'resource_missing');
      const data = rows.slice(start, start + size).map((m) => ({ id: m.id, object: 'balance_transaction', amount: m.amount, available_on: m.created + 2 * 86_400, balance_type: 'payments', created: m.created, currency: m.currency ?? 'gbp', description: m.description ?? null, exchange_rate: null, fee: m.fee,
        fee_details: m.fee ? [{ amount: m.fee, application: null, currency: m.currency ?? 'gbp', description: 'Stripe processing fees', type: 'stripe_fee' }] : [], net: net(m), reporting_category: m.type, source: full ? m.source ?? null : m.source?.id ?? null, status: 'available', type: m.type }));
      return ok({ object: 'list', url: '/v1/balance_transactions', has_more: start + size < rows.length, data });
    }
    return fail(404, 'invalid_request_error', `Unrecognized request URL (${req.method}: ${path.slice(4)}).`);
  },
};
