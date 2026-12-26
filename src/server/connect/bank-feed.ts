import type { Ctx } from '../context';
import { UserError } from '../context';
import { type Link, call, ours, rekey, starting } from './links';
import type { Answer } from './reach';
import { addDays, type Day, isDay } from '@/lib/dates';

/**
 * TrueLayer's Data API, version 1. A bank only lets a firm the FCA has authorised read an account, and TrueLayer is one: a person agrees on
 * its page and at their bank, and NewBooks then reads through it for 90 days at a time. From TrueLayer's documentation, read on 26 December 2026.
 */
export const PROVIDER = 'TrueLayer';
/** What the person has to be able to read before they agree, or agree again. */
export const TERMS = 'https://truelayer.com/enduser_tos', PRIVACY = 'https://truelayer.com/privacy';

/** Why a bank's answer was no, as far as it changes what NewBooks does next. */
export type Trouble = 'gone' | 'limit' | 'old' | 'range' | 'busy' | 'unsupported' | 'other';
const KINDS: Record<string, Trouble> = {
  access_denied: 'gone', invalid_grant: 'gone', sca_exceeded: 'old', invalid_date_range: 'range', endpoint_not_supported: 'unsupported',
  provider_too_many_requests: 'limit', provider_request_limit_exceeded: 'limit',
  provider_error: 'busy', connector_overload: 'busy', temporarily_unavailable: 'busy', provider_timeout: 'busy', connector_timeout: 'busy', internal_server_error: 'busy',
};
const SAYS: Record<Trouble, string> = {
  gone: 'The bank no longer lets NewBooks read this account. Somebody has to connect it again.',
  limit: 'The bank only lets an account be read a few times a day when nobody is there, and today\'s turns are used up. NewBooks tries again tomorrow.',
  old: 'The bank only gives lines from that far back in the first few minutes after somebody has signed in to it.',
  range: 'The bank doesn\'t give lines for those days.',
  busy: 'The bank isn\'t answering just now. NewBooks tries again later.',
  unsupported: 'This bank doesn\'t offer that.',
  other: 'The bank didn\'t answer in a way NewBooks understands.',
};
export class FeedTrouble extends UserError { constructor(readonly kind: Trouble, readonly code: string | null) { super(SAYS[kind]); } }
/** What is wrong with an answer, for the list of calls and for whoever asked. */
const code = (a: Answer): string | null => (typeof a.body?.error === 'string' ? a.body.error : typeof a.body?.title === 'string' ? a.body.title : null);
const wrong = (a: Answer): string | null => (a.ok ? null : code(a));
function check(a: Answer): Answer {
  if (a.ok) return a;
  const c = code(a);
  throw new FeedTrouble((c && KINDS[c]) || (a.status === 403 ? 'gone' : a.status === 429 ? 'limit' : a.status >= 500 ? 'busy' : 'other'), c);
}
/** Whoever is asking is at their screen, which a bank counts differently from NewBooks asking by itself. It wants their address. */
export interface Asker { ip: string | null }
const get = async (ctx: Ctx, link: string, what: string, path: string, by?: Asker): Promise<any[]> => {
  const a = check(await call(ctx, link, { what, path, patient: false, wrong, headers: by?.ip ? { 'x-psu-ip': by.ip } : {} }));
  return Array.isArray(a.body?.results) ? a.body.results : [];
};

export interface TheirAccount { id: string; name: string; kind: string; currency: string; sort_code: string | null; number: string | null }
/** Every current and savings account the person chose to share. */
export async function accountsAt(ctx: Ctx, link: string, by?: Asker): Promise<TheirAccount[]> {
  return (await get(ctx, link, 'the accounts at the bank', '/data/v1/accounts', by)).filter((x) => typeof x?.account_id === 'string').map((x) => ({
    id: x.account_id, name: String(x.display_name ?? 'Account'), kind: String(x.account_type ?? ''), currency: String(x.currency ?? ''),
    sort_code: digits(x.account_number?.sort_code, 6), number: digits(x.account_number?.number, 8) }));
}
const digits = (v: unknown, n: number): string | null => { const d = typeof v === 'string' ? v.replace(/\D/g, '') : ''; return d.length === n ? d : null; };
const pence = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 100) : null);

/** What the bank says is in an account now, in pence, without what is still pending. */
export async function balanceOf(ctx: Ctx, link: string, account: string, by?: Asker): Promise<{ amount: number; at: string | null } | null> {
  const [b] = await get(ctx, link, 'a balance at the bank', `/data/v1/accounts/${encodeURIComponent(account)}/balance`, by), amount = pence(b?.current);
  return amount === null ? null : { amount, at: typeof b.update_timestamp === 'string' ? b.update_timestamp : null };
}

export interface TheirLine { /** The bank's own name for it, which stays the same however often it is asked for. Not every bank gives one. */ ref: string | null; date: Day; description: string; /** Pence, with money paid in as more than nothing. */ amount: number }
/** The settled lines of an account between two days, both included. What is still pending isn't here, because it can change or vanish. */
export async function linesOf(ctx: Ctx, link: string, account: string, currency: string, from: Day, to: Day, by?: Asker): Promise<TheirLine[]> {
  const all = await get(ctx, link, 'lines from the bank', `/data/v1/accounts/${encodeURIComponent(account)}/transactions?from=${from}&to=${to}`, by), out: TheirLine[] = [];
  for (const t of all) {
    const day = typeof t?.timestamp === 'string' ? t.timestamp.slice(0, 10) : '', size = pence(t?.amount);
    // Anything that can't be read for certain is a fault, because a line left out would never be noticed.
    if (!isDay(day) || size === null || (t.transaction_type !== 'DEBIT' && t.transaction_type !== 'CREDIT')) throw new FeedTrouble('other', 'unreadable_line');
    if (t.currency !== currency) throw new FeedTrouble('other', 'another_currency');
    if (size === 0) continue;
    const ref = [t.normalised_provider_transaction_id, t.provider_transaction_id].find((x) => typeof x === 'string' && x) ?? null;
    out.push({ ref, date: day, description: String(t.description ?? '').replace(/\s+/g, ' ').trim() || 'No description', amount: t.transaction_type === 'DEBIT' ? -Math.abs(size) : Math.abs(size) });
  }
  return out;
}

/** What TrueLayer says about the agreement itself: which bank it is with, and the day it runs out. */
export async function agreement(ctx: Ctx, link: string, by?: Asker): Promise<{ bank: string | null; ends: Day | null }> {
  const [m] = await get(ctx, link, 'when the bank\'s permission ends', '/data/v1/me', by), ends = typeof m?.consent_expires_at === 'string' ? m.consent_expires_at.slice(0, 10) : '';
  // The permission ends during that day, so the last whole day is the one before.
  return { bank: typeof m?.provider?.display_name === 'string' ? m.provider.display_name : null, ends: isDay(ends) ? addDays(ends, -1) : null };
}

/**
 * Carries an agreement on for another 90 days, once the person has said again that the bank may share. Most banks need nothing more.
 * Some want the person to sign in again, and then this gives the address to send them to.
 */
export async function carryOn(ctx: Ctx, l: Link, who: { id: string; name: string; email: string }, back: string): Promise<{ state: 'done'; ends: Day | null } | { state: 'go'; to: string }> {
  const t = await starting(ctx, 'bank_feed', { account: l.account, name: l.name, back });
  const a = check(await call(ctx, l.id, { what: 'carrying the bank\'s permission on', path: '/connections/extend', method: 'POST', type: 'application/json', wrong, patient: false,
    write: (k, at) => JSON.stringify({ user_has_reconfirmed_consent: true, ...clientOf(at.practice), user: who, refresh_token: k.renew ?? '', redirect_uri: t.redirect, state: t.state, code_challenge: t.challenge }) }));
  const b = a.body ?? {};
  if (b.action_needed === 'no_action_needed' && typeof b.access_token === 'string') {
    await rekey(ctx, l.id, { access: b.access_token, renew: typeof b.refresh_token === 'string' ? b.refresh_token : undefined, seconds: Number(b.expires_in) || null });
    return { state: 'done', ends: (await agreement(ctx, l.id).catch(() => null))?.ends ?? null };
  }
  if ((b.action_needed === 'authentication_needed' || b.action_needed === 'reconfirmation_of_consent_needed') && typeof b.user_input_link === 'string') return { state: 'go', to: b.user_input_link };
  throw new FeedTrouble('other', 'unknown_action');
}
const clientOf = (practice: boolean): { client_id: string; client_secret: string } => { const us = ours('bank_feed', practice); return { client_id: us.id, client_secret: us.secret }; };

/** Tells TrueLayer to forget the agreement, so that it stops being able to read the bank. False when it couldn't be told. */
export async function forget(ctx: Ctx, link: string): Promise<boolean> {
  try { return (await call(ctx, link, { what: 'ending the bank\'s permission', path: '', method: 'DELETE', wrong, patient: false, again: true, at: (p) => (p.token ?? '').replace(/\/connect\/token$/, '/api/delete').replace(/\/token$/, '/delete') })).ok; }
  catch (e) { if (e instanceof UserError) return false; throw e; }
}
