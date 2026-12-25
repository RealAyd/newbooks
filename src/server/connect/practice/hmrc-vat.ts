import { randomInt, randomUUID } from 'node:crypto';
import { type State, agreeing, allowed, json } from './agree';
import type { StandIn } from './index';
import { addDays, addMonths, daysBetween, Day, endOfMonth, isDay } from '@/lib/dates';

interface Obligation { start: Day; end: Day; due: Day; status: 'O' | 'F'; periodKey: string; received?: Day }
interface Vat extends State { vrn: string; obligations: Obligation[]; returns: Record<string, any>; liabilities: any[]; payments: any[]; /** Worked out from an organisation's records, so it goes on by itself. */ live?: boolean; /** Set by a test: what the next submission does instead. */ next?: 'lost' | 'away' | 'busy' }

const dueFor = (end: Day): Day => addDays(addMonths(addDays(end, 1), 1), 6);
const bad = (status: number, code: string, message: string, errors?: { code: string; message: string; path: string }[]) => json(status, { code, message, ...(errors ? { errors } : {}) });
const HEADERS: [string, RegExp][] = [
  ['Gov-Client-Connection-Method', /^WEB_APP_VIA_SERVER$/], ['Gov-Client-Browser-JS-User-Agent', /^[\x20-\x7e]+$/], ['Gov-Client-Device-ID', /^[0-9a-f-]{36}$/],
  ['Gov-Client-Public-IP', /^([0-9.]+|[0-9a-f:]+)$/i], ['Gov-Client-Public-IP-Timestamp', /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/], ['Gov-Client-Screens', /^width=\d+&height=\d+&scaling-factor=[\d.]+&colour-depth=\d+(,width=\d+&height=\d+&scaling-factor=[\d.]+&colour-depth=\d+)*$/],
  ['Gov-Client-Timezone', /^UTC[+-]\d\d:\d\d$/], ['Gov-Client-User-IDs', /^newbooks=[^&=]+&newbooks-id=[0-9a-f-]{36}$/], ['Gov-Client-Window-Size', /^width=\d+&height=\d+$/],
  ['Gov-Vendor-Forwarded', /^by=[^&]+&for=[^&]+$/], ['Gov-Vendor-Product-Name', /^NewBooks$/], ['Gov-Vendor-Public-IP', /^([0-9.]+|[0-9a-f:]+)$/i], ['Gov-Vendor-Version', /^newbooks=[\d.]+$/],
];
const BATCH: [string, RegExp][] = [
  ['Gov-Client-Connection-Method', /^BATCH_PROCESS_DIRECT$/], ['Gov-Client-Device-ID', /^[0-9a-f-]{36}$/], ['Gov-Client-Local-IPs', /^[0-9A-Fa-f.%,]+$/], ['Gov-Client-Local-IPs-Timestamp', /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/],
  ['Gov-Client-Timezone', /^UTC[+-]\d\d:\d\d$/], ['Gov-Client-User-Agent', /^os-family=[^&]+&os-version=[^&]+&device-manufacturer=[^&]*&device-model=[^&]*$/], ['Gov-Client-User-IDs', /^os=[^&]+/], ['Gov-Vendor-Product-Name', /^NewBooks$/], ['Gov-Vendor-Version', /^newbooks=[\d.]+$/],
];
/** These can't be found out when NewBooks is used over a private network, and then have to be left out. */
const MAYBE = new Set(['Gov-Client-Public-IP', 'Gov-Client-Public-IP-Timestamp', 'Gov-Vendor-Forwarded', 'Gov-Vendor-Public-IP']);
/** What is wrong with the fraud prevention headers. HMRC itself takes the call and writes to the software's maker. Here it is refused, so that it is noticed. */
const missingHeaders = (h: Headers): string[] => (h.get('gov-client-connection-method') === 'BATCH_PROCESS_DIRECT' ? BATCH : HEADERS).filter(([k, is]) => (h.has(k) ? !is.test(h.get(k)!) : !MAYBE.has(k))).map(([k]) => k);

/** What happens by itself as the days go by: the next periods begin, and what is owed is collected by Direct Debit three working days after it is due. */
function passes(s: Vat, today: Day): void {
  for (let last = s.obligations.at(-1); last && last.end < today; last = s.obligations.at(-1)) s.obligations.push(period(addDays(last.end, 1), endOfMonth(addMonths(addDays(last.end, 1), 2))));
  for (const l of s.liabilities) if (l.outstandingAmount && addDays(l.due, 3) <= today) { s.payments.push({ amount: l.outstandingAmount, received: addDays(l.due, 3) }); l.outstandingAmount = 0; }
}
const key = (d: Day) => `${d.slice(2, 4)}${'ABCDEFGHIJKL'[Number(d.slice(5, 7)) - 1]}1`, period = (start: Day, end: Day): Obligation => ({ start, end, due: dueFor(end), status: 'O', periodKey: key(end) });

const MONEY = ['vatDueSales', 'vatDueAcquisitions', 'totalVatDue', 'vatReclaimedCurrPeriod', 'netVatDue'], WHOLE = ['totalValueSalesExVAT', 'totalValuePurchasesExVAT', 'totalValueGoodsSuppliedExVAT', 'totalAcquisitionsExVAT'];
const pence = (n: number) => Math.round(n * 100);

/** HMRC's VAT service, from its published specification (VAT (MTD) API 1.0), with the refusals it lists. */
export const hmrcVat: StandIn = {
  async start(ctx): Promise<Vat> {
    const past = await ctx.db.q<{ start: Day; end: Day; box5: number; at: string }>("select start_date as start, end_date as \"end\", (boxes->>'box5')::bigint as box5, finalised_at as at from vat_returns where org_id = $1 order by end_date desc limit 4", [ctx.org.id]);
    // One that is finished here and not due yet hasn't been sent. HMRC has had every earlier one.
    const obligations: Obligation[] = past.map((p): Obligation => (dueFor(p.end) < ctx.today ? { ...period(p.start, p.end), status: 'F', received: addDays(p.end, 20) } : period(p.start, p.end))).reverse();
    const { nextVatPeriod } = await import('../../domain/tax');
    const next = await nextVatPeriod(ctx); obligations.push(period(next.start, next.end));
    const charged = past.filter((p) => p.box5 > 0 && dueFor(p.end) < ctx.today).reverse();
    return {
      vrn: (ctx.org.vat_number ?? '').replace(/\D/g, ''), obligations, returns: {}, live: true,
      liabilities: charged.map((p) => ({ taxPeriod: { from: p.start, to: p.end }, type: 'VAT Return Debit Charge', originalAmount: p.box5 / 100, outstandingAmount: 0, due: dueFor(p.end) })),
      payments: charged.map((p) => ({ amount: p.box5 / 100, received: addDays(dueFor(p.end), -2) })),
    };
  },
  async answer(req, path, state, at) {
    const s = state as Vat, today = at.toISOString().slice(0, 10), oauth = await agreeing(req, path, s, at, { seconds: 14_400 });
    if (oauth) return oauth;
    if (s.live) passes(s, today);
    if (!allowed(req, s, at)) return bad(401, 'INVALID_CREDENTIALS', 'Invalid Authentication information provided');
    if (req.headers.get('accept') !== 'application/vnd.hmrc.1.0+json') return bad(406, 'ACCEPT_HEADER_INVALID', 'The accept header is missing or invalid');
    if (path === '/api/test/fraud-prevention-headers/validate') { const wrong = missingHeaders(req.headers); return json(200, wrong.length ? { specVersion: '3.3', code: 'INVALID_HEADERS', message: 'At least 1 header is invalid', errors: [{ code: 'INVALID_HEADER', message: 'Value is missing or not in the right form', headers: wrong.map((x) => x.toLowerCase()) }] } : { specVersion: '3.3', code: 'VALID_HEADERS', message: 'All headers appear to be valid' }); }
    const [, vrn, what, one] = /^\/api\/organisations\/vat\/([^/]*)\/([a-z-]+)(?:\/([^/]+))?$/.exec(path) ?? [], q = new URL(req.url).searchParams, without = missingHeaders(req.headers);
    if (without.length) return bad(400, 'INVALID_HEADERS', `Fraud prevention headers are missing or wrong: ${without.join(', ')}`);
    if (!what) return bad(404, 'MATCHING_RESOURCE_NOT_FOUND', 'A resource with the name in the request can not be found in the API');
    if (!/^\d{9}$/.test(vrn)) return bad(400, 'VRN_INVALID', 'The provided VRN is invalid');
    if (vrn !== s.vrn) return bad(403, 'CLIENT_OR_AGENT_NOT_AUTHORISED', 'The client and/or agent is not authorised');
    if (s.next === 'busy') { delete s.next; return bad(429, 'MESSAGE_THROTTLED_OUT', 'The request for the API is throttled as you have exceeded your quota.'); }
    const from = q.get('from') ?? '', to = q.get('to') ?? '', dates = () => (!isDay(from) ? bad(400, 'DATE_FROM_INVALID', 'The provided from date is invalid') : !isDay(to) ? bad(400, 'DATE_TO_INVALID', 'The provided to date is invalid') : to < from || daysBetween(from, to) > 365 ? bad(400, 'DATE_RANGE_INVALID', 'Invalid date range, must be 365 days or less') : null);
    if (what === 'obligations' && req.method === 'GET') {
      const status = q.get('status'), wrong = status === 'O' && !from && !to ? null : dates();
      if (status && !['O', 'F'].includes(status)) return bad(400, 'STATUS_INVALID', 'The provided status is invalid');
      if (wrong) return wrong;
      const some = s.obligations.filter((o) => (!status || o.status === status) && (!from || (o.end >= from && o.start <= to)));
      return some.length ? json(200, { obligations: some }) : bad(404, 'NOT_FOUND', 'The requested resource could not be found');
    }
    if (what === 'liabilities' && req.method === 'GET') { const some = s.liabilities.filter((l) => l.taxPeriod.to >= from && l.taxPeriod.from <= to); return dates() ?? (some.length ? json(200, { liabilities: some }) : bad(404, 'NOT_FOUND', 'The requested resource could not be found')); }
    if (what === 'payments' && req.method === 'GET') { const some = s.payments.filter((p) => p.received >= from && p.received <= to); return dates() ?? (some.length ? json(200, { payments: some }) : bad(404, 'NOT_FOUND', 'The requested resource could not be found')); }
    if (what === 'returns' && one && req.method === 'GET') { const key = decodeURIComponent(one); return !/^[A-Za-z0-9#]{4}$/.test(key) ? bad(400, 'PERIOD_KEY_INVALID', 'Invalid period key') : s.returns[key] ? json(200, s.returns[key]) : bad(404, 'NOT_FOUND', 'The requested resource could not be found'); }
    if (what === 'returns' && !one && req.method === 'POST') {
      let b: Record<string, any>; try { b = JSON.parse(await req.text()); } catch { return bad(400, 'INVALID_REQUEST', 'Invalid request'); }
      const errors: { code: string; message: string; path: string }[] = [], no = (code: string, message: string, p: string) => errors.push({ code, message, path: `/${p}` });
      if (typeof b.periodKey !== 'string' || b.periodKey.length !== 4) no('PERIOD_KEY_INVALID', 'period key should be a 4 character string', 'periodKey');
      for (const k of [...MONEY, ...WHOLE]) if (b[k] === undefined) no('MANDATORY_FIELD_MISSING', 'a mandatory field is missing', k); else if (typeof b[k] !== 'number') no('INVALID_NUMERIC_VALUE', 'please provide a numeric field', k); else if (WHOLE.includes(k) ? !Number.isInteger(b[k]) : Math.abs(b[k] * 100 - pence(b[k])) > 1e-4 || (k === 'netVatDue' && b[k] < 0)) no('INVALID_MONETARY_AMOUNT', 'amount should be a monetary value', k);
      if (typeof b.finalised !== 'boolean') no('MANDATORY_FIELD_MISSING', 'a mandatory field is missing', 'finalised');
      if (!errors.length && pence(b.totalVatDue) !== pence(b.vatDueSales) + pence(b.vatDueAcquisitions)) no('VAT_TOTAL_VALUE', 'totalVatDue should be equal to vatDueSales + vatDueAcquisitions', 'totalVatDue');
      if (!errors.length && pence(b.netVatDue) !== Math.abs(pence(b.totalVatDue) - pence(b.vatReclaimedCurrPeriod))) no('VAT_NET_VALUE', 'netVatDue should be the difference between the largest and the smallest values among totalVatDue and vatReclaimedCurrPeriod', 'netVatDue');
      if (errors.length) return bad(400, 'INVALID_REQUEST', 'Invalid request', errors);
      if (!b.finalised) return bad(403, 'NOT_FINALISED', 'User has not declared VAT return as final');
      if (s.next === 'away') { delete s.next; return bad(503, 'SERVER_ERROR', 'Service unavailable'); }
      const o = s.obligations.find((x) => x.periodKey === b.periodKey);
      if (!o) return bad(400, 'PERIOD_KEY_INVALID', 'Invalid period key');
      if (o.status === 'F') return bad(403, 'DUPLICATE_SUBMISSION', 'The VAT return was already submitted for the given period.');
      if (o.end >= today) return bad(403, 'TAX_PERIOD_NOT_ENDED', 'The remote endpoint has indicated that the submission is for a tax period that has not ended');
      const { finalised, ...boxes } = b, owes = b.totalVatDue - b.vatReclaimedCurrPeriod > 0;
      o.status = 'F'; o.received = today; s.returns[b.periodKey] = boxes;
      if (owes && b.netVatDue) s.liabilities.push({ taxPeriod: { from: o.start, to: o.end }, type: 'VAT Return Debit Charge', originalAmount: b.netVatDue, outstandingAmount: b.netVatDue, due: o.due });
      // Taken, but the answer never gets back.
      if (s.next === 'lost') { delete s.next; throw new Error('lost'); }
      return json(201, { processingDate: at.toISOString().replace('Z', '+0000'), formBundleNumber: String(randomInt(100_000_000_000, 999_999_999_999)), ...(owes ? { chargeRefNumber: `X${randomUUID().replaceAll('-', '').slice(0, 13).toUpperCase()}`, ...(s.live ? { paymentIndicator: 'DD' } : {}) } : { paymentIndicator: 'BANK' }) }, { 'receipt-id': randomUUID(), 'receipt-timestamp': at.toISOString() });
    }
    return bad(404, 'MATCHING_RESOURCE_NOT_FOUND', 'A resource with the name in the request can not be found in the API');
  },
};
