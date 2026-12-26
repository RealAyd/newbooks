import type { Ctx } from '../context';
import { UserError } from '../context';
import { type Link, call, ours, sealed } from './links';
import { pause } from './reach';
import { type Day, isDay } from '@/lib/dates';

/**
 * Xero's Accounting API, as far as moving in needs it: the organisations a person let NewBooks read, and for one of them its accounts,
 * trial balance, contacts, invoices, credit notes and payments on account. Nothing is ever written there.
 * From Xero's developer documentation, read on 26 December 2026.
 */
export type Trouble = 'reports' | 'gone' | 'day' | 'busy' | 'other';
export class XeroTrouble extends UserError { constructor(readonly kind: Trouble, message: string) { super(message); } }
const API = '/api.xro/2.0';
/** Xero gives 100 of anything at a time unless asked for more, and at most a thousand. */
const PAGE = 1000;

interface Query { tenant?: string; query?: Record<string, string> }
/** One question. Xero allows sixty a minute for an organisation and says how long to wait when that is used up, so the wait is kept and the question asked again. */
async function ask(ctx: Ctx, link: string, what: string, path: string, o: Query = {}): Promise<any> {
  const q = o.query && Object.keys(o.query).length ? `?${new URLSearchParams(o.query)}` : '';
  for (let n = 0; ; n++) {
    const a = await call(ctx, link, { what, path: `${path}${q}`, patient: false, headers: o.tenant ? { 'xero-tenant-id': o.tenant } : {} });
    if (a.ok) return a.body;
    const wait = Number(a.headers.get('retry-after'));
    if (a.status === 429) {
      if (/day/i.test(a.headers.get('x-rate-limit-problem') ?? '')) throw new XeroTrouble('day', `Xero only lets an organisation's records be read so many times a day, and today's turns are used up. ${Number.isFinite(wait) && wait > 0 ? `It can be asked again in ${wait >= 5400 ? `${Math.round(wait / 3600)} hours` : `${Math.max(1, Math.round(wait / 60))} minutes`}.` : 'Try again tomorrow.'}`);
      if (n >= 5) throw new XeroTrouble('busy', 'Xero keeps asking NewBooks to slow down. Try again in a few minutes.');
      await pause((Number.isFinite(wait) && wait > 0 ? Math.min(wait, 65) : 5) * 1000);
      continue;
    }
    if (a.status === 403) throw new XeroTrouble(/\/Reports\//.test(path) ? 'reports' : 'gone', /\/Reports\//.test(path)
      ? 'Whoever connected Xero isn\'t allowed to see its reports there, so NewBooks can\'t read the trial balance. Somebody who can see reports in Xero has to connect it instead.'
      : 'Xero no longer lets NewBooks read this organisation. Connect it again.');
    if (a.status >= 500) throw new XeroTrouble('busy', 'Xero isn\'t answering just now. Try again in a few minutes.');
    const said = typeof a.body?.Message === 'string' ? a.body.Message : typeof a.body?.Detail === 'string' ? a.body.Detail : '';
    throw new XeroTrouble('other', `Xero wouldn't answer when NewBooks asked for ${what}${said ? `. It said: ${said.slice(0, 200)}` : '.'}`);
  }
}
/** Everything a list holds, a thousand at a time. A record that shows up on two pages, because something changed in between, is taken once. */
async function all(ctx: Ctx, link: string, tenant: string, what: string, name: string, id: string, query: Record<string, string>, each?: (n: number) => Promise<void>): Promise<any[]> {
  const out = new Map<string, any>();
  for (let page = 1; ; page++) {
    if (page > 400) throw new XeroTrouble('other', `Xero has more ${what} than NewBooks reads in one go.`);
    const b = await ask(ctx, link, what, `${API}/${name}`, { tenant, query: { ...query, page: String(page), pageSize: String(PAGE) } }), rows: any[] = Array.isArray(b?.[name]) ? b[name] : [], pages = Number(b?.pagination?.pageCount);
    for (const r of rows) if (typeof r?.[id] === 'string') out.set(r[id], r);
    await each?.(out.size);
    // Xero says how many pages there are. Where it doesn't, an empty page is the end.
    if (!rows.length || (Number.isFinite(pages) && pages > 0 && page >= pages)) break;
  }
  return [...out.values()];
}

/** A day as Xero writes it: "2026-05-27T00:00:00", or milliseconds inside "/Date(1518685950940+0000)/". Its days are midnight in UTC. */
export function dayOf(v: unknown): Day | null {
  if (typeof v !== 'string') return null;
  const plain = /^(\d{4}-\d{2}-\d{2})(T|$)/.exec(v);
  if (plain) return isDay(plain[1]) ? plain[1] : null;
  const ms = /\/Date\((-?\d+)(?:[+-]\d{4})?\)\//.exec(v), d = ms ? new Date(Number(ms[1])) : null;
  return d && Number.isFinite(d.getTime()) ? d.toISOString().slice(0, 10) : null;
}
const when = (r: any, k: string): Day | null => dayOf(r?.[`${k}String`]) ?? dayOf(r?.[k]);
/** An amount in pence. Xero writes some as "100.00" and some as 100.00. Null when it is neither. */
export function penceOf(v: unknown): number | null {
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v.trim()) ? Number(v) : NaN;
  return Number.isFinite(n) ? Math.round(n * 100) : null;
}
const text = (v: unknown): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');
/** How Xero wants a day inside a filter. */
const upTo = (d: Day): string => `Date<=DateTime(${d.slice(0, 4)}, ${d.slice(5, 7)}, ${d.slice(8, 10)})`;

export interface Tenant { id: string; name: string; /** What Xero calls this agreement with this organisation. */ link: string }
/** The organisations the person chose to let NewBooks read. A practice's own account isn't one. */
export async function tenants(ctx: Ctx, link: string): Promise<Tenant[]> {
  const b = await ask(ctx, link, 'the organisations in Xero', '/connections');
  return (Array.isArray(b) ? b : []).filter((t) => t?.tenantType === 'ORGANISATION' && typeof t.tenantId === 'string').map((t) => ({ id: t.tenantId, name: text(t.tenantName) || 'An organisation with no name', link: String(t.id ?? '') }));
}

export interface TheirOrg { name: string; currency: string; country: string; demo: boolean; vat: string | null; number: string | null }
export async function organisation(ctx: Ctx, link: string, tenant: string): Promise<TheirOrg> {
  const o = (await ask(ctx, link, 'the organisation\'s details', `${API}/Organisation`, { tenant }))?.Organisations?.[0];
  if (!o) throw new XeroTrouble('other', 'Xero didn\'t say which organisation this is.');
  return { name: text(o.LegalName) || text(o.Name), currency: text(o.BaseCurrency), country: text(o.CountryCode), demo: o.IsDemoCompany === true, vat: text(o.TaxNumber) || null, number: text(o.RegistrationNumber) || null };
}

export interface TheirAccount { id: string; code: string | null; name: string; /** BANK, CURRENT, FIXED, REVENUE and so on. */ type: string; /** Xero's own accounts say what they are for: DEBTORS, CREDITORS, GST and so on. */ system: string | null }
export async function accountsOf(ctx: Ctx, link: string, tenant: string): Promise<TheirAccount[]> {
  const b = await ask(ctx, link, 'the chart of accounts', `${API}/Accounts`, { tenant });
  return (Array.isArray(b?.Accounts) ? b.Accounts : []).filter((a: any) => typeof a?.AccountID === 'string').map((a: any) => ({ id: a.AccountID, code: text(a.Code) || null, name: text(a.Name), type: text(a.Type), system: text(a.SystemAccount) || null }));
}

export interface Balance { /** Xero's name for the account, where the report gives it. */ account: string | null; /** As the report words it, usually "Name (code)". */ label: string; debit: number; credit: number }
/**
 * The trial balance at the end of a day. Xero's report has two pairs of columns: the month so far, and the year to date. The second pair
 * is the one that balances: what each balance sheet account holds, and what each income and cost account has taken since the year began.
 */
export async function trialBalance(ctx: Ctx, link: string, tenant: string, on: Day): Promise<Balance[]> {
  const r = (await ask(ctx, link, 'the trial balance', `${API}/Reports/TrialBalance`, { tenant, query: { date: on } }))?.Reports?.[0];
  if (!r || !Array.isArray(r.Rows)) throw new XeroTrouble('other', 'Xero didn\'t give a trial balance.');
  const head: string[] = (r.Rows.find((x: any) => x?.RowType === 'Header')?.Cells ?? []).map((c: any) => text(c?.Value).toLowerCase()), dr = head.indexOf('ytd debit'), cr = head.indexOf('ytd credit');
  if (dr < 0 || cr < 0) throw new XeroTrouble('other', 'Xero\'s trial balance isn\'t laid out as NewBooks expects, so it wasn\'t read.');
  const out: Balance[] = [];
  for (const sect of r.Rows) for (const row of Array.isArray(sect?.Rows) ? sect.Rows : []) {
    if (row?.RowType !== 'Row' || !Array.isArray(row.Cells)) continue;
    const cell = (i: number) => text(row.Cells[i]?.Value), debit = cell(dr) ? penceOf(cell(dr)) : 0, credit = cell(cr) ? penceOf(cell(cr)) : 0;
    // A figure that can't be read is a fault. Left out, the balances would still be loaded and would be wrong.
    if (debit === null || credit === null) throw new XeroTrouble('other', `Xero's trial balance has an amount NewBooks can't read, beside ${cell(0) || 'an account with no name'}.`);
    const id = (row.Cells[0]?.Attributes ?? []).find((a: any) => a?.Id === 'account')?.Value;
    out.push({ account: typeof id === 'string' ? id : null, label: cell(0), debit, credit });
  }
  return out;
}

/** When a contact is asked to pay: so many days after the invoice, or a rule about the month that NewBooks keeps as words. */
export interface Terms { days: number | null; words: string | null }
export interface TheirContact { id: string; name: string; email: string | null; address: string | null; vat: string | null; bank: string | null; supplier: boolean; customer: boolean; bills: Terms | null; sales: Terms | null }
const terms = (t: any): Terms | null => {
  const day = Number(t?.Day);
  if (!t || !Number.isFinite(day)) return null;
  return t.Type === 'DAYSAFTERBILLDATE' ? { days: day, words: null } : { days: null, words: t.Type === 'DAYSAFTERBILLMONTH' ? `${day} days after the end of the invoice's month` : t.Type === 'OFCURRENTMONTH' ? `day ${day} of the invoice's month` : t.Type === 'OFFOLLOWINGMONTH' ? `day ${day} of the month after` : String(t.Type ?? '') };
};
const addressOf = (c: any): string | null => {
  const all: any[] = Array.isArray(c?.Addresses) ? c.Addresses : [], lines = (a: any) => [a?.AddressLine1, a?.AddressLine2, a?.AddressLine3, a?.AddressLine4, a?.City, a?.Region, a?.PostalCode, a?.Country].map(text).filter(Boolean);
  // The postal address is where invoices and remittances go. The street address is used when there is no other.
  const best = [all.find((a) => a?.AddressType === 'POBOX'), all.find((a) => a?.AddressType === 'STREET'), ...all].map((a) => (a ? lines(a) : [])).find((l) => l.length);
  return best ? best.join(', ') : null;
};
/** Every contact that isn't archived, with what moving in uses of each. */
export async function contactsOf(ctx: Ctx, link: string, tenant: string, each?: (n: number) => Promise<void>): Promise<TheirContact[]> {
  return (await all(ctx, link, tenant, 'contacts', 'Contacts', 'ContactID', { order: 'ContactID' }, each)).filter((c) => text(c.Name) && (c.ContactStatus ?? 'ACTIVE') === 'ACTIVE').map((c) => ({
    id: c.ContactID, name: text(c.Name), email: text(c.EmailAddress) || null, address: addressOf(c), vat: text(c.TaxNumber) || null, bank: text(c.BankAccountDetails) || null,
    supplier: c.IsSupplier === true, customer: c.IsCustomer === true, bills: terms(c.PaymentTerms?.Bills), sales: terms(c.PaymentTerms?.Sales) }));
}

/** Money that settled part of something, and the day it did. */
export interface Settled { on: Day; amount: number }
export interface TheirInvoice {
  id: string; side: 'ap' | 'ar'; status: string; number: string; contact: string; date: Day; due: Day | null;
  /** In the invoice's own currency, in pence. `owed` is what Xero says is still to pay today. */
  total: number; owed: number; currency: string; rate: number; paidOn: Day | null;
  /** Null when Xero was asked for the short form, which leaves payments out. */
  payments: Settled[] | null;
}
const settled = (xs: unknown, what: string): Settled[] => (Array.isArray(xs) ? xs : []).map((p) => {
  const on = when(p, 'Date'), amount = penceOf(p?.Amount ?? p?.AppliedAmount);
  if (!on || amount === null) throw new XeroTrouble('other', `Xero gave ${what} with a date or an amount NewBooks can't read.`);
  return { on, amount };
});
const rateOf = (r: any): number => { const n = Number(r?.CurrencyRate); return Number.isFinite(n) && n > 0 ? n : 1; };
function invoice(i: any, full: boolean): TheirInvoice {
  const date = when(i, 'Date'), total = penceOf(i.Total), owed = penceOf(i.AmountDue), side = i.Type === 'ACCPAY' ? 'ap' as const : i.Type === 'ACCREC' ? 'ar' as const : null;
  if (!date || total === null || owed === null || !side) throw new XeroTrouble('other', `Xero gave an invoice NewBooks can't read${text(i.InvoiceNumber) ? `, ${text(i.InvoiceNumber)}` : ''}.`);
  return { id: i.InvoiceID, side, status: text(i.Status), number: text(i.InvoiceNumber), contact: text(i.Contact?.Name), date, due: when(i, 'DueDate'), total, owed, currency: text(i.CurrencyCode), rate: rateOf(i), paidOn: dayOf(i.FullyPaidOnDate), payments: full ? settled(i.Payments, 'a payment') : null };
}
/**
 * Approved invoices of one kind dated on or before a day, either still owed or paid in full. The short form leaves out lines and payments,
 * and is asked for where only a few of many are wanted.
 */
export async function invoicesOf(ctx: Ctx, link: string, tenant: string, o: { side: 'ap' | 'ar'; status: 'AUTHORISED' | 'PAID'; upTo: Day; short?: boolean }, each?: (n: number) => Promise<void>): Promise<TheirInvoice[]> {
  const rows = await all(ctx, link, tenant, o.side === 'ap' ? 'supplier invoices' : 'customer invoices', 'Invoices', 'InvoiceID', { Statuses: o.status, where: `Type=="${o.side === 'ap' ? 'ACCPAY' : 'ACCREC'}" AND ${upTo(o.upTo)}`, order: 'InvoiceId', ...(o.short ? { summaryOnly: 'true' } : {}) }, each);
  return rows.map((i) => invoice(i, !o.short));
}
/** Particular invoices in full, forty at a time, which is as many as Xero asks to be named in one question. */
export async function invoicesById(ctx: Ctx, link: string, tenant: string, ids: string[], each?: (n: number) => Promise<void>): Promise<TheirInvoice[]> {
  const out: TheirInvoice[] = [];
  for (let i = 0; i < ids.length; i += 40) {
    out.push(...(await all(ctx, link, tenant, 'invoices paid since', 'Invoices', 'InvoiceID', { IDs: ids.slice(i, i + 40).join(','), order: 'InvoiceId' })).map((x) => invoice(x, true)));
    await each?.(out.length);
  }
  return out;
}

/** A credit note, or money paid or received before there was an invoice for it. Each can be set against invoices later, or paid back. */
export interface TheirCredit {
  id: string; kind: 'note' | 'over' | 'pre'; side: 'ap' | 'ar'; status: string; number: string; contact: string; date: Day;
  total: number; left: number; currency: string; rate: number;
  /** What was set against invoices, and what was paid back. */
  used: (Settled & { invoice: string | null })[]; refunds: Settled[];
}
function credit(c: any, kind: TheirCredit['kind'], id: string): TheirCredit {
  const date = when(c, 'Date'), total = penceOf(c.Total), left = penceOf(c.RemainingCredit), type = text(c.Type), side = /^(ACCPAY|SPEND)/.test(type) ? 'ap' as const : /^(ACCREC|RECEIVE)/.test(type) ? 'ar' as const : null;
  if (!date || total === null || left === null || !side) throw new XeroTrouble('other', `Xero gave a credit NewBooks can't read${text(c.CreditNoteNumber) ? `, ${text(c.CreditNoteNumber)}` : ''}.`);
  const used = (Array.isArray(c.Allocations) ? c.Allocations : []).map((a: any) => ({ ...settled([a], 'an allocation')[0], invoice: typeof a?.Invoice?.InvoiceID === 'string' ? a.Invoice.InvoiceID : null }));
  return { id: c[id], kind, side, status: text(c.Status), number: text(c.CreditNoteNumber) || text(c.Reference), contact: text(c.Contact?.Name), date, total, left, currency: text(c.CurrencyCode), rate: rateOf(c), used, refunds: settled(c.Payments, 'a refund') };
}
/** Credit notes, overpayments and prepayments dated on or before a day, whatever became of them since. */
export async function creditsOf(ctx: Ctx, link: string, tenant: string, to: Day, each?: (n: number) => Promise<void>): Promise<TheirCredit[]> {
  const out: TheirCredit[] = [];
  for (const [name, id, kind, what] of [['CreditNotes', 'CreditNoteID', 'note', 'credit notes'], ['Overpayments', 'OverpaymentID', 'over', 'overpayments'], ['Prepayments', 'PrepaymentID', 'pre', 'prepayments']] as const) {
    out.push(...(await all(ctx, link, tenant, what, name, id, { where: upTo(to) })).map((c) => credit(c, kind, id)));
    await each?.(out.length);
  }
  return out;
}

/** Tells Xero to forget the agreement, which takes away every key NewBooks was given. False when it couldn't be told. */
export async function forget(ctx: Ctx, link: Link): Promise<boolean> {
  try {
    return (await call(ctx, link.id, { what: 'ending the agreement', path: '', method: 'POST', again: true, patient: false, type: 'application/x-www-form-urlencoded',
      write: (k) => new URLSearchParams({ token: k.renew ?? k.access ?? '' }).toString(), at: (p) => (p.token ?? '').replace(/token$/, 'revocation') }, () => ({ authorization: sealed(ours('xero', link.practice)) }))).ok;
  } catch (e) { if (e instanceof UserError) return false; throw e; }
}
