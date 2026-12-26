import type { Ctx, Module, Permission } from '../context';
import { UserError } from '../context';

/** Where a service answers: the page where a person agrees, where keys are given out, and everything else. */
export interface Place { agree?: string; token?: string; api: string }
export interface Service {
  name: string;
  /** What NewBooks does with it, for whoever decides to connect it. */
  what: string;
  /** agree: the person agrees on the other service's own page. key: they paste a key it gave them. typed: they type what they sign in with. open: anybody may read it. */
  how: 'agree' | 'key' | 'typed' | 'open';
  may: Permission; module?: Module;
  live: Place; test?: Place;
  /** The server's settings that hold what this service gave to whoever runs NewBooks, and the one that says to use its test addresses. */
  id?: string; secret?: string; testing?: string;
  /** Anything else the server has to be given first. */
  needs?: string[];
  /** Its test service takes software that hasn't been given anything of its own yet. */
  freeTest?: boolean;
  scope?: string;
  /** How many months an agreement lasts before a person has to give it again, or how many days. */
  months?: number; days?: number;
  /** How many days before it ends somebody is asked, when a month would be too soon. */
  warn?: number;
  /** What else the page where a person agrees has to be told. */
  more?: (test: boolean) => Record<string, string>;
  /** Whose page a person agrees on, when that isn't the service's own name. */
  party?: string;
  /** It wants what NewBooks is known by in a header when keys are asked for, and not beside them. */
  basic?: boolean;
  /** False when its page for agreeing takes no proof of who started, because it relies on the secret alone. */
  proof?: boolean;
}
export const SERVICES = {
  hmrc_vat: {
    name: 'HMRC for VAT', what: 'Gets the dates your returns are due, sends each return once you confirm it, and shows what HMRC says you owe and have paid.',
    how: 'agree', may: 'tax.file', module: 'tax', id: 'HMRC_CLIENT_ID', secret: 'HMRC_CLIENT_SECRET', testing: 'HMRC_SANDBOX', scope: 'read:vat write:vat', months: 18,
    live: { agree: 'https://www.tax.service.gov.uk/oauth/authorize', token: 'https://api.service.hmrc.gov.uk/oauth/token', api: 'https://api.service.hmrc.gov.uk' },
    test: { agree: 'https://test-www.tax.service.gov.uk/oauth/authorize', token: 'https://test-api.service.hmrc.gov.uk/oauth/token', api: 'https://test-api.service.hmrc.gov.uk' },
  },
  hmrc_online: {
    name: 'HMRC for payroll', what: 'Sends HMRC the report it needs for each pay day and each tax month, and follows the answer. You type your HMRC sign-in each time you send, and NewBooks never keeps it.',
    how: 'typed', may: 'payroll.run', module: 'payroll', id: 'HMRC_VENDOR_ID', testing: 'HMRC_ONLINE_TEST',
    live: { api: 'https://transaction-engine.tax.service.gov.uk/submission' }, test: { api: 'https://test-transaction-engine.tax.service.gov.uk/submission' },
  },
  // The same engine as payroll, listed and permitted apart because different people do it.
  hmrc_ct: {
    name: 'HMRC for corporation tax', what: 'Sends a company tax return with its accounts and computation once somebody at the company has declared it, and follows the answer. You type your HMRC sign-in each time you send, and NewBooks never keeps it.',
    how: 'typed', may: 'tax.file', module: 'tax', id: 'HMRC_VENDOR_ID', testing: 'HMRC_ONLINE_TEST',
    live: { api: 'https://transaction-engine.tax.service.gov.uk/submission' }, test: { api: 'https://test-transaction-engine.tax.service.gov.uk/submission' },
  },
  // Banks only let a firm that the FCA has authorised read an account. TrueLayer is one, and NewBooks reads through it.
  bank_feed: {
    name: 'Bank feed', what: 'Brings each bank account\'s lines in every morning, so that nobody has to download a statement. The bank lets them be read for 90 days at a time, and NewBooks asks you before that ends.',
    how: 'agree', may: 'settings.manage', module: 'banking', id: 'TRUELAYER_CLIENT_ID', secret: 'TRUELAYER_CLIENT_SECRET', testing: 'TRUELAYER_SANDBOX', scope: 'accounts balance transactions offline_access', days: 90, warn: 14, party: 'Your bank',
    live: { agree: 'https://auth.truelayer.com/', token: 'https://auth.truelayer.com/connect/token', api: 'https://api.truelayer.com' },
    test: { agree: 'https://auth.truelayer-sandbox.com/', token: 'https://auth.truelayer-sandbox.com/connect/token', api: 'https://api.truelayer-sandbox.com' },
    // Which banks the person is offered. The mock bank is only there for testing.
    more: (test) => ({ providers: process.env.TRUELAYER_PROVIDERS || (test ? 'uk-cs-mock uk-ob-all' : 'uk-ob-all') }),
  },
  // Paying a supplier from here. The person is sent to their own bank to agree each payment, so there is nothing to connect and no key to keep.
  bank_pay: {
    name: 'Payments at your bank', what: 'Sets up each payment in an approved run at your bank, with the supplier\'s details already filled in. You sign in to your bank and agree it there, and NewBooks records it once the bank has made it. Your name and email address are passed on with each payment, because the payment firm has to know who asked for it.',
    how: 'typed', may: 'pay.prepare', module: 'payables', id: 'TRUELAYER_CLIENT_ID', secret: 'TRUELAYER_CLIENT_SECRET', testing: 'TRUELAYER_SANDBOX', needs: ['NEWBOOKS_URL', 'TRUELAYER_SIGNING_KEY', 'TRUELAYER_SIGNING_KID'], party: 'Your bank',
    live: { token: 'https://auth.truelayer.com/connect/token', api: 'https://api.truelayer.com' },
    test: { token: 'https://auth.truelayer-sandbox.com/connect/token', api: 'https://api.truelayer-sandbox.com' },
  },
  // Only for moving in. It reads, and the agreement is ended as soon as the balances are loaded.
  xero: {
    name: 'Xero', what: 'Reads the closing balances, suppliers, customers and unpaid invoices from Xero when you move in, so that nobody has to export files. It only reads, and NewBooks ends the connection once the balances are loaded.',
    how: 'agree', may: 'migration.run', module: 'migration', id: 'XERO_CLIENT_ID', secret: 'XERO_CLIENT_SECRET', basic: true, proof: false,
    scope: 'offline_access accounting.reports.trialbalance.read accounting.settings.read accounting.contacts.read accounting.invoices.read accounting.payments.read',
    live: { agree: 'https://login.xero.com/identity/connect/authorize', token: 'https://identity.xero.com/connect/token', api: 'https://api.xero.com' },
  },
  // Card payments. Each organisation pastes a key of its own that can only read, so whoever runs the server registers nothing.
  stripe: {
    name: 'Stripe', what: 'Brings in each card payment, fee and payout from Stripe every morning, so that a payout is explained without anybody running a report. You paste a key that can only read, and nothing here can take or move money.',
    how: 'key', may: 'settings.manage', module: 'banking', live: { api: 'https://api.stripe.com' },
  },
  // Published for everybody, so there is nothing to agree to or register.
  hmrc_rates: {
    name: 'HMRC exchange rates', what: 'Reads the exchange rates that HMRC publishes for each month, once a month, for the currencies you use. Nothing about you is sent.',
    how: 'open', may: 'journal.draft', live: { api: 'https://www.trade-tariff.service.gov.uk/api/v2/exchange_rates' },
  },
  // Companies House gives a presenter an ID and a code, which are kept sealed, and gives the software a package reference once it has been tested.
  companies_house: {
    name: 'Companies House', what: 'Sends the yearly accounts once the directors have approved them, and follows them until Companies House accepts or rejects them. You type the company\'s authentication code each time, and NewBooks never keeps it.',
    how: 'key', may: 'tax.file', module: 'tax', id: 'COMPANIES_HOUSE_PACKAGE', testing: 'COMPANIES_HOUSE_TEST', freeTest: true,
    live: { api: 'https://xmlgw.companieshouse.gov.uk/v1-0/xmlgw/Gateway' }, test: { api: 'https://xmlgw.companieshouse.gov.uk/v1-0/xmlgw/Gateway' },
  },
} as const satisfies Record<string, Service>;
export type ServiceKey = keyof typeof SERVICES;
export const service = (k: ServiceKey): Service => SERVICES[k];
/** Who a person agrees with for a service, in a few words. */
export const partyOf = (k: ServiceKey): string => service(k).party ?? service(k).name.replace(/ for .*/, '');
export const isService = (k: string): k is ServiceKey => Object.hasOwn(SERVICES, k);

/** The demonstration, and trial copies that hold real records, only ever reach the stand-ins that are part of NewBooks. */
export const practises = (org: Pick<Ctx['org'], 'settings'>): boolean => !!(org.settings?.demo || org.settings?.trial);

/** For tests: the stand-ins behind a real web server on this computer. Nowhere else is accepted, so a wrong setting can't send anything away. */
export function standIn(): string | null {
  const at = process.env.NEWBOOKS_STAND_IN;
  if (!at) return null;
  if (!/^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):\d+$/.test(at)) throw new Error('NEWBOOKS_STAND_IN has to be an address on this computer.');
  return at;
}
export const PRACTICE = 'https://practice.invalid';
export function placeOf(k: ServiceKey, practice: boolean): Place {
  const s = service(k), base = practice ? PRACTICE : standIn();
  if (base) return { agree: `${base}/${k}/agree`, token: `${base}/${k}/token`, api: `${base}/${k}/api` };
  return s.test && s.testing && process.env[s.testing] === 'on' ? s.test : s.live;
}
export const isTest = (k: ServiceKey): boolean => { const s = service(k); return !!standIn() || (!!s.testing && process.env[s.testing] === 'on'); };

/** Why a service can't be connected from this server yet, for whoever could put it right. Null when it can. */
export function missing(k: ServiceKey, org: Pick<Ctx['org'], 'settings'>): string | null {
  if (practises(org)) return null;
  const s = service(k), none = [...(s.how === 'typed' || s.how === 'open' ? [] : [['NEWBOOKS_KEY', (process.env.NEWBOOKS_KEY ?? '').length >= 32]]), ...(s.how === 'agree' ? [['NEWBOOKS_URL', !!process.env.NEWBOOKS_URL]] : []), ...[s.id, s.secret].filter((x) => x).map((x) => [x, !!standIn() || !!process.env[x!] || (!!s.freeTest && isTest(k))]), ...(s.needs ?? []).map((x) => [x, !!process.env[x]])].filter(([, ok]) => !ok).map(([n]) => n as string);
  return none.length ? `Whoever runs this server has to set ${none.length > 1 ? `${none.slice(0, -1).join(', ')} and ${none.at(-1)}` : none[0]} first.` : null;
}
/** The address people come back to after agreeing. It has to match the one registered with each service exactly. */
export const RETURN = '/api/connect/back';
export function returnTo(practice: boolean): string {
  if (practice) return RETURN;
  const base = process.env.NEWBOOKS_URL;
  if (!base) throw new UserError('Whoever runs this server has to set NEWBOOKS_URL first.');
  return `${base.replace(/\/$/, '')}${RETURN}`;
}
