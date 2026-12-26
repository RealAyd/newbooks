import type { Ctx } from '../context';
import { UserError } from '../context';
import type { TheirLine } from './bank-feed';
import { type Keys, call } from './links';
import { type Answer, reach } from './reach';
import { placeOf } from './services';
import { type Day, addDays, dayOf } from '@/lib/dates';

/**
 * Stripe's balance, as far as bookkeeping needs it: what is in it, and everything that changed it. A card payment adds to the balance,
 * Stripe's fee takes from it, and a payout moves what is left to the bank. Read as a statement, it explains every payout by itself.
 * Nothing is ever written there. From Stripe's API documentation, read on 26 December 2026.
 */
export const VERSION = '2026-12-16.endive';
export type Trouble = 'key' | 'permission' | 'busy' | 'other';
export class StripeTrouble extends UserError { constructor(readonly kind: Trouble, message: string) { super(message); } }
/** Stripe takes the key as the name in a name and password, with no password. */
const header = (key: string): Record<string, string> => ({ authorization: `Basic ${Buffer.from(`${key}:`).toString('base64')}`, 'stripe-version': VERSION });
const said = (a: Answer): string => (typeof a.body?.error?.message === 'string' ? a.body.error.message.slice(0, 300) : '');
function check(a: Answer): any {
  if (a.ok) return a.body;
  // Stripe names the permission that a key lacks, in words written for whoever made the key.
  if (a.status === 403) throw new StripeTrouble('permission', `The key isn't allowed to read what NewBooks needs. Give it read access to the balance, balance transactions and charges, and nothing more.${said(a) ? ` Stripe says: ${said(a)}` : ''}`);
  if (a.status === 401) throw new StripeTrouble('key', 'Stripe doesn\'t know that key. It may have been deleted there.');
  if (a.status === 429 || a.status >= 500) throw new StripeTrouble('busy', 'Stripe isn\'t answering just now. NewBooks tries again later.');
  throw new StripeTrouble('other', `Stripe wouldn't answer${said(a) ? `. It said: ${said(a)}` : '.'}`);
}
const get = async (ctx: Ctx, link: string, what: string, path: string): Promise<any> => check(await call(ctx, link, { what, path }, (k: Keys) => header(k.key ?? '')));

const pounds = (b: any): number => { const of = (xs: unknown) => (Array.isArray(xs) ? xs : []).filter((x) => x?.currency === 'gbp').reduce((t, x) => t + (Number.isInteger(x.amount) ? x.amount : 0), 0); return of(b?.available) + of(b?.pending); };
/** Asks Stripe what a key that somebody pasted can see, before anything is kept. It gives what is in the balance in pounds, counting what isn't yet free to pay out. */
export async function tryKey(ctx: Ctx, key: string, practice: boolean): Promise<number> {
  return pounds(check(await reach(ctx, 'stripe', { what: 'checking the key', url: `${placeOf('stripe', practice).api}/v1/balance`, headers: header(key), practice })));
}
/** What is in the balance now, in pence. */
export async function balanceAt(ctx: Ctx, link: string): Promise<{ amount: number; at: string | null }> {
  return { amount: pounds(await get(ctx, link, 'the balance at Stripe', '/v1/balance')), at: null };
}

/** What each kind of change is called on the statement. A fee is always worded "Stripe fee", and a payout "Paid out to your bank by Stripe", so that a rule can know them. */
export const FEE = 'Stripe fee', PAYOUT = 'Paid out to your bank by Stripe';
function wording(t: any): string {
  const src = t.source && typeof t.source === 'object' ? t.source : null, who = [src?.billing_details?.name, src?.receipt_email].find((x) => typeof x === 'string' && x.trim()) ?? '';
  // Whatever the business wrote on the payment is kept, because that is where an invoice number will be.
  const notes = [src?.description ?? t.description, ...Object.entries(src?.metadata ?? {}).filter(([k, v]) => /invoice|order|ref/i.test(k) && typeof v === 'string').map(([, v]) => v as string)].filter((x): x is string => typeof x === 'string' && !!x.trim()).map((x) => x.trim());
  const about = [...new Set(notes)].join(', '), tail = about ? `, ${about}` : '';
  switch (t.type) {
    case 'charge': case 'payment': return `Card payment${who ? ` from ${who}` : ''}${tail}`;
    case 'refund': case 'payment_refund': return `Refund${who ? ` to ${who}` : ''}${tail}`;
    case 'payout': return PAYOUT;
    case 'payout_cancel': case 'payout_failure': return 'A payout by Stripe that didn\'t reach your bank, put back';
    case 'stripe_fee': case 'stripe_fx_fee': case 'tax_fee': return `${FEE}${tail || ''}`;
    case 'adjustment': return `Adjustment by Stripe${tail}`;
    default: return about || `Stripe: ${String(t.type ?? 'a change').replace(/_/g, ' ')}`;
  }
}
/**
 * Everything that changed the balance between two days, both included, as lines of a statement. Stripe gives a payment with its fee
 * inside it. They are two lines here, the payment in full and the fee, so that the customer's invoice is paid in full and the fee is a cost.
 */
export async function movementsOf(ctx: Ctx, link: string, from: Day, to: Day): Promise<TheirLine[]> {
  const out: TheirLine[] = [], at = (d: Day) => Math.floor(Date.parse(`${d}T00:00:00Z`) / 1000);
  // Stripe counts time in seconds everywhere in the world. A day either side is asked for, and each change is placed on the day it happened here.
  const q = new URLSearchParams({ 'created[gte]': String(at(addDays(from, -1))), 'created[lt]': String(at(addDays(to, 2))), currency: 'gbp', limit: '100', 'expand[]': 'data.source' });
  for (let after = '', page = 0; ; page++) {
    if (page > 500) throw new StripeTrouble('other', 'Stripe has more for those days than NewBooks reads in one go.');
    const b = await get(ctx, link, 'what changed the balance at Stripe', `/v1/balance_transactions?${q}${after ? `&starting_after=${encodeURIComponent(after)}` : ''}`), rows: any[] = Array.isArray(b?.data) ? b.data : [];
    for (const t of rows) {
      const day = Number.isFinite(t?.created) ? dayOf(new Date(t.created * 1000).toISOString()) : null;
      // Anything that can't be read for certain is a fault, because a line left out would never be noticed.
      if (typeof t?.id !== 'string' || !day || !Number.isInteger(t.amount) || !Number.isInteger(t.fee ?? 0) || t.currency !== 'gbp') throw new StripeTrouble('other', 'Stripe gave a change to the balance that NewBooks couldn\'t read.');
      if (day < from || day > to) continue;
      if (t.amount) out.push({ ref: t.id, date: day, description: wording(t), amount: t.amount });
      if (t.fee) out.push({ ref: `${t.id}:fee`, date: day, description: `${FEE} on ${wording(t).replace(/^./, (c) => c.toLowerCase())}`.slice(0, 200), amount: -t.fee });
    }
    if (!b?.has_more || !rows.length) break;
    after = rows.at(-1).id;
  }
  // Stripe gives the newest first. A statement reads from the oldest.
  return out.reverse();
}
