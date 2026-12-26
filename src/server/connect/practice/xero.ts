import { randomUUID } from 'node:crypto';
import type { Ctx } from '../../context';
import { type State, agreeing, allowed, json, known, revoke } from './agree';
import type { StandIn } from './index';
import { type Day, addDays, addMonths, endOfMonth, isDay, startOfMonth } from '@/lib/dates';

/**
 * A practice copy of Xero, made from its developer documentation: the page where somebody agrees, the organisations they let be read,
 * and the accounts, trial balance, contacts, invoices, credit notes and payments on account of each. Its trial balance is worked out
 * from the same invoices and payments it lists, as a real ledger's is, so what it says about one day agrees with itself.
 */
export interface ThereAccount { id: string; code?: string; name: string; type: string; cls: 'ASSET' | 'LIABILITY' | 'EQUITY' | 'REVENUE' | 'EXPENSE'; system?: string }
export interface ThereContact { id: string; name: string; email?: string; vat?: string; bank?: string; address?: string[]; supplier?: boolean; customer?: boolean; bills?: { Day: number; Type: string }; sales?: { Day: number; Type: string }; archived?: boolean }
/** Amounts are pence in the document's own currency. A rate is how much of that currency one pound buys. */
export type ThereDoc =
  | { kind: 'invoice'; id: string; side: 'ap' | 'ar'; number: string; contact: string; date: Day; due?: Day; net: number; vat: number; account: string; state?: 'DRAFT' | 'SUBMITTED' | 'VOIDED' | 'DELETED'; currency?: string; rate?: number }
  | { kind: 'credit'; id: string; side: 'ap' | 'ar'; number: string; contact: string; date: Day; net: number; vat: number; account: string; currency?: string; rate?: number }
  /** Money paid or received before there was an invoice for it: paid twice, or a deposit. */
  | { kind: 'onaccount'; id: string; pre?: boolean; side: 'ap' | 'ar'; contact: string; date: Day; amount: number; bank: string; reference?: string }
  /** Pays an invoice, or pays back a credit or money on account. */
  | { kind: 'payment'; id: string; date: Day; of: string; amount: number; bank: string }
  /** Sets a credit or money on account against an invoice. */
  | { kind: 'use'; id: string; date: Day; from: string; invoice: string; amount: number };
export interface ThereOrg {
  id: string; link: string; name: string; type?: 'ORGANISATION' | 'PRACTICEMANAGER'; currency: string; country: string; yearEnd: { day: number; month: number }; vat?: string; number?: string;
  accounts: ThereAccount[]; contacts: ThereContact[]; docs: ThereDoc[];
  /** Anything else in the ledger: what the business began with, wages, depreciation. A debit is more than nothing. */
  journals: { date: Day; lines: [code: string, amount: number][] }[];
}
export interface PracticeXero extends State {
  orgs: ThereOrg[];
  /** What goes wrong with the next questions, in order. "no reports" waits for a question about a report. */
  faults?: ('slow' | 'day' | 'down' | 'no reports' | 'gone' | 'odd')[];
  /** How many of anything come at a time, when a test wants to see pages. */
  page?: number;
  asked?: number;
}

const stamp = (d: Day): string => `/Date(${Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10))}+0000)/`;
const pounds = (pence: number): string => (pence / 100).toFixed(2);
const system = (o: ThereOrg, s: string): string => { const a = o.accounts.find((x) => x.system === s); if (!a) throw new Error(`The practice organisation has no ${s} account`); return a.code ?? a.name; };
const codeOf = (a: ThereAccount): string => a.code ?? a.name;
const inPounds = (amount: number, rate?: number): number => Math.round(amount / (rate ?? 1));

/** Every line of the ledger, in pounds, worked out from what happened. */
function ledger(o: ThereOrg): { date: Day; code: string; amount: number }[] {
  const out: { date: Day; code: string; amount: number }[] = [], put = (date: Day, code: string, amount: number) => { if (amount) out.push({ date, code, amount }); };
  const control = (side: 'ap' | 'ar') => system(o, side === 'ar' ? 'DEBTORS' : 'CREDITORS'), by = new Map(o.docs.map((d) => [d.id, d]));
  for (const d of o.docs) {
    if (d.kind === 'invoice' || d.kind === 'credit') {
      // Drafts, and invoices that were voided or deleted, never reach the ledger.
      if (d.kind === 'invoice' && d.state) continue;
      const sign = (d.side === 'ar' ? 1 : -1) * (d.kind === 'credit' ? -1 : 1), net = inPounds(d.net, d.rate), tax = inPounds(d.net + d.vat, d.rate) - net;
      put(d.date, control(d.side), sign * (net + tax)); put(d.date, d.account, -sign * net); put(d.date, system(o, 'GST'), -sign * tax);
    } else if (d.kind === 'onaccount') {
      const sign = d.side === 'ar' ? 1 : -1;
      put(d.date, d.bank, sign * d.amount); put(d.date, control(d.side), -sign * d.amount);
    } else if (d.kind === 'payment') {
      const of = by.get(d.of);
      if (!of || of.kind === 'payment' || of.kind === 'use') continue;
      const sign = (of.side === 'ar' ? 1 : -1) * (of.kind === 'invoice' ? 1 : -1), worth = inPounds(d.amount, 'rate' in of ? of.rate : undefined);
      put(d.date, d.bank, sign * worth); put(d.date, control(of.side), -sign * worth);
    }
  }
  for (const j of o.journals) for (const [code, amount] of j.lines) put(j.date, code, amount);
  return out;
}
/** The first day of the financial year that a day falls in. */
function yearStart(o: ThereOrg, on: Day): Day {
  const end = (y: number): Day => { const first = `${y}-${String(o.yearEnd.month).padStart(2, '0')}-01` as Day, last = endOfMonth(first); return o.yearEnd.day >= +last.slice(8) ? last : `${first.slice(0, 8)}${String(o.yearEnd.day).padStart(2, '0')}` as Day; };
  const y = +on.slice(0, 4);
  return addDays(on > end(y) ? end(y) : end(y - 1), 1);
}
/**
 * What each account holds at the end of a day, and what it did in that day's month. As in Xero, an income or cost account starts each
 * financial year at nothing, and what it had made before then is in retained earnings.
 */
export function balancesAt(o: ThereOrg, on: Day): { account: ThereAccount; ytd: number; month: number }[] {
  const from = yearStart(o, on), month = startOfMonth(on), by = new Map(o.accounts.map((a) => [codeOf(a), { account: a, ytd: 0, month: 0 }])), kept = by.get(system(o, 'RETAINEDEARNINGS'))!;
  for (const e of ledger(o)) {
    const a = by.get(e.code);
    if (!a) throw new Error(`The practice organisation has no account ${e.code}`);
    if (e.date > on) continue;
    const earlier = (a.account.cls === 'REVENUE' || a.account.cls === 'EXPENSE') && e.date < from;
    (earlier ? kept : a).ytd += e.amount;
    if (e.date >= month) a.month += e.amount;
  }
  return [...by.values()].filter((b) => b.ytd || b.month);
}

const SECTIONS: [ThereAccount['cls'], string][] = [['REVENUE', 'Revenue'], ['EXPENSE', 'Expenses'], ['ASSET', 'Assets'], ['LIABILITY', 'Liabilities'], ['EQUITY', 'Equity']];
function trialBalance(o: ThereOrg, on: Day, odd: boolean) {
  const all = balancesAt(o, on), cell = (a: ThereAccount, v?: string) => ({ ...(v === undefined ? {} : { Value: v }), Attributes: [{ Value: a.id, Id: 'account' }] }), side = (n: number, debit: boolean) => (debit ? (n > 0 ? pounds(n) : undefined) : n < 0 ? pounds(-n) : undefined);
  const sum = (f: (b: typeof all[number]) => number) => all.reduce((t, b) => t + f(b), 0);
  return { ReportID: 'TrialBalance', ReportName: 'Trial Balance', ReportType: 'TrialBalance', ReportTitles: ['Trial Balance', o.name, `As at ${new Date(`${on}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })}`], ReportDate: new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }), UpdatedDateUTC: stamp(on),
    Rows: [
      { RowType: 'Header', Cells: ['Account', 'Debit', 'Credit', ...(odd ? ['Year to date'] : ['YTD Debit', 'YTD Credit'])].map((Value) => ({ Value })) },
      ...SECTIONS.map(([cls, Title]) => ({ RowType: 'Section', Title, Rows: all.filter((b) => b.account.cls === cls).sort((a, b) => codeOf(a.account).localeCompare(codeOf(b.account))).map((b) => ({ RowType: 'Row', Cells: [cell(b.account, b.account.code ? `${b.account.name} (${b.account.code})` : b.account.name), cell(b.account, side(b.month, true)), cell(b.account, side(b.month, false)), cell(b.account, side(b.ytd, true)), cell(b.account, side(b.ytd, false))] })) })).filter((s) => s.Rows.length),
      { RowType: 'Section', Title: '', Rows: [{ RowType: 'SummaryRow', Cells: ['Total', pounds(sum((b) => Math.max(b.month, 0))), pounds(sum((b) => Math.max(-b.month, 0))), pounds(sum((b) => Math.max(b.ytd, 0))), pounds(sum((b) => Math.max(-b.ytd, 0)))].map((Value) => ({ Value })) }] },
    ] };
}

const named = (o: ThereOrg, id: string) => ({ ContactID: id, Name: o.contacts.find((c) => c.id === id)?.name ?? '' });
const latest = (days: Day[]): Day | null => days.reduce<Day | null>((m, d) => (!m || d > m ? d : m), null);
function invoiceOf(o: ThereOrg, d: Extract<ThereDoc, { kind: 'invoice' }>, short: boolean) {
  const pays = o.docs.filter((p) => p.kind === 'payment' && p.of === d.id) as Extract<ThereDoc, { kind: 'payment' }>[], uses = o.docs.filter((u) => u.kind === 'use' && u.invoice === d.id) as Extract<ThereDoc, { kind: 'use' }>[];
  const total = d.net + d.vat, paid = pays.reduce((t, p) => t + p.amount, 0), credited = uses.reduce((t, u) => t + u.amount, 0), due = total - paid - credited, status = d.state ?? (due === 0 ? 'PAID' : 'AUTHORISED'), last = latest([...pays, ...uses].map((x) => x.date));
  return {
    Type: d.side === 'ap' ? 'ACCPAY' : 'ACCREC', InvoiceID: d.id, InvoiceNumber: d.number, Reference: '', Contact: named(o, d.contact), Date: stamp(d.date), DateString: `${d.date}T00:00:00`, ...(d.due ? { DueDate: stamp(d.due), DueDateString: `${d.due}T00:00:00` } : {}),
    Status: status, LineAmountTypes: 'Exclusive', SubTotal: pounds(d.net), TotalTax: pounds(d.vat), Total: pounds(total), AmountDue: pounds(d.state ? total : due), AmountPaid: pounds(paid), AmountCredited: pounds(credited), CurrencyCode: d.currency ?? o.currency, CurrencyRate: (d.rate ?? 1).toFixed(6),
    UpdatedDateUTC: stamp(last ?? d.date), ...(status === 'PAID' && last ? { FullyPaidOnDate: stamp(last) } : {}),
    ...(short ? {} : { Payments: pays.map((p) => ({ PaymentID: p.id, Date: stamp(p.date), Amount: pounds(p.amount) })), LineItems: [{ Description: 'As invoiced', Quantity: '1.0000', UnitAmount: pounds(d.net), LineAmount: pounds(d.net), TaxAmount: pounds(d.vat), AccountCode: d.account }], HasAttachments: false }),
  };
}
type Credit = Extract<ThereDoc, { kind: 'credit' | 'onaccount' }>;
function creditOf(o: ThereOrg, d: Credit) {
  const uses = o.docs.filter((u) => u.kind === 'use' && u.from === d.id) as Extract<ThereDoc, { kind: 'use' }>[], back = o.docs.filter((p) => p.kind === 'payment' && p.of === d.id) as Extract<ThereDoc, { kind: 'payment' }>[];
  const total = d.kind === 'credit' ? d.net + d.vat : d.amount, left = total - uses.reduce((t, u) => t + u.amount, 0) - back.reduce((t, p) => t + p.amount, 0), last = latest([...uses, ...back].map((x) => x.date));
  // Xero writes these amounts as numbers, and those on invoices in quotes.
  const common = { Contact: named(o, d.contact), Date: stamp(d.date), DateString: `${d.date}T00:00:00`, Status: left === 0 ? 'PAID' : 'AUTHORISED', Total: total / 100, RemainingCredit: left / 100, CurrencyCode: ('currency' in d && d.currency) || o.currency, CurrencyRate: ('rate' in d && d.rate) || 1, UpdatedDateUTC: stamp(last ?? d.date),
    Allocations: uses.map((u) => ({ AllocationID: u.id, Amount: u.amount / 100, Date: stamp(u.date), DateString: `${u.date}T00:00:00`, Invoice: { InvoiceID: u.invoice, InvoiceNumber: (o.docs.find((x) => x.id === u.invoice) as { number?: string } | undefined)?.number ?? '' } })),
    Payments: back.map((p) => ({ PaymentID: p.id, Date: stamp(p.date), Amount: p.amount / 100 })), HasAttachments: false };
  if (d.kind === 'credit') return { Type: d.side === 'ap' ? 'ACCPAYCREDIT' : 'ACCRECCREDIT', CreditNoteID: d.id, CreditNoteNumber: d.number, SubTotal: d.net / 100, TotalTax: d.vat / 100, ...common, ...(left === 0 && last ? { FullyPaidOnDate: stamp(last) } : {}) };
  return { Type: `${d.side === 'ap' ? 'SPEND' : 'RECEIVE'}-${d.pre ? 'PREPAYMENT' : 'OVERPAYMENT'}`, [d.pre ? 'PrepaymentID' : 'OverpaymentID']: d.id, Reference: d.reference ?? '', SubTotal: total / 100, TotalTax: 0, ...common };
}
function contactOf(o: ThereOrg, c: ThereContact) {
  const has = (side: 'ap' | 'ar') => o.docs.some((d) => d.kind === 'invoice' && !d.state && d.side === side && d.contact === c.id), [l1, l2, city, post] = c.address ?? [];
  return { ContactID: c.id, ContactStatus: c.archived ? 'ARCHIVED' : 'ACTIVE', Name: c.name, ...(c.email ? { EmailAddress: c.email } : {}), ...(c.vat ? { TaxNumber: c.vat } : {}), ...(c.bank ? { BankAccountDetails: c.bank } : {}),
    Addresses: [{ AddressType: 'STREET' }, { AddressType: 'POBOX', ...(l1 ? { AddressLine1: l1 } : {}), ...(l2 ? { AddressLine2: l2 } : {}), ...(city ? { City: city } : {}), ...(post ? { PostalCode: post } : {}) }],
    IsSupplier: c.supplier ?? has('ap'), IsCustomer: c.customer ?? has('ar'), ...(c.bills || c.sales ? { PaymentTerms: { ...(c.bills ? { Bills: c.bills } : {}), ...(c.sales ? { Sales: c.sales } : {}) } } : {}), UpdatedDateUTC: stamp('2026-01-01'), HasAttachments: false };
}

/** The filters NewBooks is known to use. Anything else is refused, as a filter Xero can't read is, so a mistake here shows up as one. */
function filter(where: string | null): { type?: 'ACCPAY' | 'ACCREC'; to?: Day } | null {
  const out: { type?: 'ACCPAY' | 'ACCREC'; to?: Day } = {};
  for (const part of (where ?? '').split(/\s+AND\s+/).filter(Boolean)) {
    const type = /^Type=="(ACCPAY|ACCREC)"$/.exec(part), to = /^Date<=DateTime\((\d{4}), ?(\d{2}), ?(\d{2})\)$/.exec(part), day = to && `${to[1]}-${to[2]}-${to[3]}`;
    if (type) out.type = type[1] as 'ACCPAY' | 'ACCREC'; else if (day && isDay(day)) out.to = day; else return null;
  }
  return out;
}
const refuse = (status: number, Detail: string): Response => json(status, { Type: null, Title: status === 401 ? 'Unauthorized' : 'Forbidden', Status: status, Detail, Instance: randomUUID() });
const LIMITS = { 'x-daylimit-remaining': '4980', 'x-minlimit-remaining': '58', 'x-appminlimit-remaining': '9998' };

export const xero: StandIn = {
  async start(ctx: Ctx): Promise<PracticeXero> { return { orgs: [invent(ctx.org.name, ctx.today)] }; },
  async answer(req, path, state, now) {
    const s = state as PracticeXero, u = new URL(req.url), q = u.searchParams;
    const first = await agreeing(req, path, s, now, { seconds: 1800, proof: false, basic: true });
    if (first) return first;
    if (path === '/revocation' && req.method === 'POST') {
      if (!known(req, new URLSearchParams(), true)) return json(401, { error: 'invalid_client' });
      revoke(s); return new Response('', { status: 200 });
    }
    if (!path.startsWith('/api/')) return json(404, { Message: 'No such address' });
    s.asked = (s.asked ?? 0) + 1;
    const report = path.includes('/Reports/'), fault = s.faults?.find((f) => f !== 'no reports' || report);
    if (fault && fault !== 'odd') {
      s.faults!.splice(s.faults!.indexOf(fault), 1);
      if (fault === 'slow') return json(429, null, { 'retry-after': '3', 'x-rate-limit-problem': 'minute' });
      if (fault === 'day') return json(429, null, { 'retry-after': '21600', 'x-rate-limit-problem': 'day' });
      if (fault === 'down') return json(503, { Message: 'The Xero API is currently offline for maintenance' });
      if (fault === 'no reports') return refuse(403, 'AuthorizationUnsuccessful');
      revoke(s);
    }
    if (!allowed(req, s, now)) return refuse(401, 'TokenExpired: token expired or was taken back');
    const orgs = s.orgs ?? [];
    if (path === '/api/connections' && req.method === 'GET') return json(200, orgs.map((o) => ({ id: o.link, authEventId: randomUUID(), tenantId: o.id, tenantType: o.type ?? 'ORGANISATION', tenantName: o.type === 'PRACTICEMANAGER' ? null : o.name, createdDateUtc: '2026-01-05T09:00:00.0000000', updatedDateUtc: '2026-01-05T09:00:00.0000000' })));
    const at = /^\/api\/api\.xro\/2\.0\/(.+)$/.exec(decodeURIComponent(path))?.[1], o = orgs.find((x) => x.id === req.headers.get('xero-tenant-id') && (x.type ?? 'ORGANISATION') === 'ORGANISATION');
    if (!at || req.method !== 'GET') return json(404, { Message: 'No such address' });
    if (!o) return refuse(403, 'AuthenticationUnsuccessful');
    const wrap = (body: object) => json(200, { Id: randomUUID(), Status: 'OK', ProviderName: 'NewBooks', DateTimeUTC: stamp(now.toISOString().slice(0, 10)), ...body }, LIMITS);
    if (at === 'Organisation') return wrap({ Organisations: [{ Name: o.name, LegalName: o.name, BaseCurrency: o.currency, CountryCode: o.country, IsDemoCompany: false, OrganisationStatus: 'ACTIVE', FinancialYearEndDay: o.yearEnd.day, FinancialYearEndMonth: o.yearEnd.month, ...(o.vat ? { TaxNumber: o.vat } : {}), ...(o.number ? { RegistrationNumber: o.number } : {}) }] });
    if (at === 'Accounts') return wrap({ Accounts: o.accounts.map((a) => ({ AccountID: a.id, ...(a.code ? { Code: a.code } : {}), Name: a.name, Type: a.type, Class: a.cls, Status: 'ACTIVE', ...(a.system ? { SystemAccount: a.system } : {}), HasAttachments: false })) });
    if (at === 'Reports/TrialBalance') {
      const on = q.get('date') ?? now.toISOString().slice(0, 10), odd = fault === 'odd';
      if (odd) s.faults!.splice(s.faults!.indexOf('odd'), 1);
      return isDay(on) ? wrap({ Reports: [trialBalance(o, on, odd)] }) : json(400, { ErrorNumber: 14, Type: 'QueryParseException', Message: 'date is not a date' });
    }
    // Everything else is a list, a page at a time. The page that is asked for has to be said, as it does to get every detail from Xero.
    const page = Number(q.get('page')), size = Math.min(Math.max(Number(q.get('pageSize')) || 100, 1), s.page ?? 1000), f = filter(q.get('where')), ids = q.get('IDs')?.split(',');
    if (!f) return json(400, { ErrorNumber: 16, Type: 'QueryParseException', Message: `No property or field in '${q.get('where')}'` });
    if (!Number.isInteger(page) || page < 1) return json(400, { ErrorNumber: 14, Type: 'QueryParseException', Message: 'A page has to be asked for' });
    const list = (name: string, rows: { id: string; body: () => object }[]) => { const sorted = rows.sort((a, b) => a.id.localeCompare(b.id)); return wrap({ pagination: { page, pageSize: size, pageCount: Math.max(1, Math.ceil(sorted.length / size)), itemCount: sorted.length }, [name]: sorted.slice((page - 1) * size, page * size).map((r) => r.body()) }); };
    if (at === 'Contacts') return list('Contacts', o.contacts.filter((c) => !c.archived || q.get('includeArchived') === 'true').map((c) => ({ id: c.id, body: () => contactOf(o, c) })));
    if (at === 'Invoices') {
      const want = q.get('Statuses')?.split(','), short = /^true$/i.test(q.get('summaryOnly') ?? '');
      const rows = (o.docs.filter((d) => d.kind === 'invoice') as Extract<ThereDoc, { kind: 'invoice' }>[]).map((d) => ({ d, body: invoiceOf(o, d, short) }))
        .filter(({ d, body }) => (!ids || ids.includes(d.id)) && (!want || want.includes(body.Status)) && (!f.type || body.Type === f.type) && (!f.to || d.date <= f.to) && (ids || want || body.Status !== 'DELETED'));
      return list('Invoices', rows.map(({ d, body }) => ({ id: d.id, body: () => body })));
    }
    const kinds: Record<string, (d: ThereDoc) => d is Credit> = { CreditNotes: (d): d is Credit => d.kind === 'credit', Overpayments: (d): d is Credit => d.kind === 'onaccount' && !d.pre, Prepayments: (d): d is Credit => d.kind === 'onaccount' && !!d.pre };
    if (kinds[at]) return list(at, o.docs.filter(kinds[at]).filter((d) => !f.to || d.date <= f.to).map((d) => ({ id: d.id, body: () => creditOf(o, d) })));
    return json(404, { Message: 'No such address' });
  },
};

const guid = (n: number): string => `0f1e2d3c-${String(n).padStart(4, '0')}-4000-8000-${String(n * 7919).padStart(12, '0')}`;
/** The chart a new organisation in Xero is given in the UK, as far as a small business uses it. */
const CHART: [code: string, name: string, type: string, cls: ThereAccount['cls'], system?: string][] = [
  ['090', 'Business Bank Account', 'BANK', 'ASSET'], ['200', 'Sales', 'REVENUE', 'REVENUE'], ['260', 'Other Revenue', 'REVENUE', 'REVENUE'],
  ['310', 'Cost of Goods Sold', 'DIRECTCOSTS', 'EXPENSE'], ['404', 'Bank Fees', 'OVERHEADS', 'EXPENSE'], ['412', 'Consulting & Accountancy', 'OVERHEADS', 'EXPENSE'], ['416', 'Depreciation', 'DEPRECIATN', 'EXPENSE'],
  ['433', 'Insurance', 'OVERHEADS', 'EXPENSE'], ['445', 'Light, Power, Heating', 'OVERHEADS', 'EXPENSE'], ['449', 'Motor Vehicle Expenses', 'OVERHEADS', 'EXPENSE'], ['461', 'Printing & Stationery', 'OVERHEADS', 'EXPENSE'],
  ['469', 'Rent', 'OVERHEADS', 'EXPENSE'], ['473', 'Repairs & Maintenance', 'OVERHEADS', 'EXPENSE'], ['477', 'Salaries', 'OVERHEADS', 'EXPENSE'], ['479', 'Employers National Insurance', 'OVERHEADS', 'EXPENSE'],
  ['610', 'Accounts Receivable', 'CURRENT', 'ASSET', 'DEBTORS'], ['710', 'Office Equipment', 'FIXED', 'ASSET'], ['711', 'Less Accumulated Depreciation on Office Equipment', 'FIXED', 'ASSET'],
  ['720', 'Computer Equipment', 'FIXED', 'ASSET'], ['721', 'Less Accumulated Depreciation on Computer Equipment', 'FIXED', 'ASSET'],
  ['800', 'Accounts Payable', 'CURRLIAB', 'LIABILITY', 'CREDITORS'], ['820', 'VAT', 'CURRLIAB', 'LIABILITY', 'GST'], ['825', 'PAYE Payable', 'CURRLIAB', 'LIABILITY'], ['826', 'NIC Payable', 'CURRLIAB', 'LIABILITY'],
  ['835', 'Directors\' Loan Account', 'CURRLIAB', 'LIABILITY'], ['860', 'Rounding', 'CURRLIAB', 'LIABILITY', 'ROUNDING'], ['900', 'Loan', 'TERMLIAB', 'LIABILITY'],
  ['950', 'Capital - 1,000 Ordinary Shares', 'EQUITY', 'EQUITY'], ['960', 'Retained Earnings', 'EQUITY', 'EQUITY', 'RETAINEDEARNINGS'],
];
const NETS = [1850, 4200, 2940, 5600, 2475, 3780, 4120, 3150, 6300, 2260, 3890, 4480];
/**
 * A small joinery business with fifteen months behind it, for whoever is shown how moving in from Xero works. It is made the same way
 * every time from the day it is asked on: customers who pay a month or so late, suppliers paid a month after their bills, wages, VAT
 * and a loan, with a credit note, a deposit and a payment made twice among them.
 */
export function invent(name: string, today: Day): ThereOrg {
  let n = 0;
  const id = () => guid(++n), docs: ThereDoc[] = [], journals: ThereOrg['journals'] = [], first = startOfMonth(addMonths(today, -15)), on = (m: number, day: number): Day => addDays(addMonths(first, m), day - 1);
  const sup = (nm: string, o: Partial<ThereContact> = {}): ThereContact => ({ id: id(), name: nm, supplier: true, ...o }), cus = (nm: string, o: Partial<ThereContact> = {}): ThereContact => ({ id: id(), name: nm, customer: true, sales: { Day: 30, Type: 'DAYSAFTERBILLDATE' }, ...o });
  const timber = sup('Harrow Timber Supplies Ltd', { email: 'ledger@harrowtimber.example', vat: 'GB 900 0410 41', bank: '00-00-15 00041201', address: ['Unit 3, Sawmill Lane', '', 'Harrow Green', 'HG4 2TB'], bills: { Day: 30, Type: 'DAYSAFTERBILLDATE' } });
  const fixings = sup('Castle Fixings & Fastenings', { email: 'accounts@castlefixings.example', vat: 'GB 900 0420 42', bank: '00-00-15 00041202', bills: { Day: 30, Type: 'DAYSAFTERBILLDATE' } });
  const hire = sup('Northgate Tool Hire', { email: 'hire@northgatetools.example', bank: '00-00-15 00041203', bills: { Day: 14, Type: 'DAYSAFTERBILLDATE' } });
  const energy = sup('Brightside Energy', { email: 'business@brightside-energy.example', vat: 'GB 900 0440 44' });
  const vans = sup('Pennine Vans Leasing Ltd', { email: 'accounts@penninevans.example', vat: 'GB 900 0450 45', bank: '00-00-15 00041205', bills: { Day: 20, Type: 'OFFOLLOWINGMONTH' } });
  const estates = sup('Linden Estates', { email: 'rents@lindenestates.example', bank: '00-00-15 00041206', address: ['14 Linden Row', '', 'Eastmere', 'EM1 6LR'] });
  const office = sup('Deskline Office Supplies', { email: 'sales@deskline.example', vat: 'GB 900 0470 47' });
  const books = sup('Marlow & Tate Accountants', { email: 'office@marlowtate.example', vat: 'GB 900 0480 48', bank: '00-00-15 00041208' });
  const cover = sup('Ridge Insurance Brokers', { email: 'renewals@ridgeinsurance.example' });
  const customers = [cus('Aldwick Homes Ltd', { email: 'payables@aldwickhomes.example', address: ['Aldwick House', '2 Station Road', 'Aldwick', 'AW1 1AH'] }), cus('Bramley Parish Council', { email: 'clerk@bramleypc.example' }), cus('The Old Mill Restaurant', { email: 'accounts@oldmill.example' }),
    cus('Kestrel Property Management', { email: 'invoices@kestrelpm.example', sales: { Day: 20, Type: 'OFFOLLOWINGMONTH' } }), cus('Mr & Mrs Whitcombe', { email: 'whitcombe@family.example', sales: { Day: 14, Type: 'DAYSAFTERBILLDATE' } }), cus('Sycamore Dental Practice', { email: 'manager@sycamoredental.example' })];
  const contacts = [timber, fixings, hire, energy, vans, estates, office, books, cover, ...customers, { id: id(), name: 'Thornbury Kitchens (closed)', supplier: true, archived: true }, { id: id(), name: 'Yew Tree Farm Shop', supplier: false, customer: false, email: 'hello@yewtreefarm.example' }];

  const vat = (net: number) => Math.round(net / 5), pay = (of: string, date: Day, amount: number) => { if (date <= today) docs.push({ kind: 'payment', id: id(), date, of, amount, bank: '090' }); };
  const bill = (c: ThereContact, number: string, date: Day, net: number, account: string, taxed = true, after = 28): string | null => {
    if (date > today) return null;
    const d: ThereDoc = { kind: 'invoice', id: id(), side: 'ap', number, contact: c.id, date, due: addDays(date, 30), net, vat: taxed ? vat(net) : 0, account };
    docs.push(d); pay(d.id, addDays(date, after), d.net + d.vat); return d.id;
  };
  const bills = new Map<string, string>();
  let sale = 0;
  for (let m = 0; m <= 15; m++) {
    for (const [k, day] of [4, 11, 19, 26].entries()) {
      const date = on(m, day), who = customers[(m * 4 + k) % customers.length], net = NETS[(m * 3 + k * 5) % NETS.length] * 100, number = `INV-${1001 + sale++}`;
      if (date > today) continue;
      const d: ThereDoc = { kind: 'invoice', id: id(), side: 'ar', number, contact: who.id, date, due: addDays(date, 30), net, vat: vat(net), account: '200' }, total = d.net + d.vat;
      docs.push(d); bills.set(number, d.id);
      // Most pay within six weeks. The property manager takes eleven, and every seventh invoice is paid in two parts.
      if (who.name.startsWith('Kestrel')) pay(d.id, addDays(date, 75), total);
      else if (sale % 7 === 0) { pay(d.id, addDays(date, 30), Math.round(total / 2)); pay(d.id, addDays(date, 80), total - Math.round(total / 2)); }
      else pay(d.id, addDays(date, 28 + ((m + k) % 3) * 9), total);
    }
    const t = bill(timber, `HT-${20431 + m * 17}`, on(m, 3), (2100 + ((m * 7) % 14) * 100) * 100, '310'); if (t) bills.set(`timber ${m}`, t);
    bill(fixings, `CF/${5120 + m * 3}`, on(m, 9), (380 + ((m * 5) % 9) * 40) * 100, '310');
    const h = bill(hire, `NTH${8800 + m}`, on(m, 15), 260_00, '473', true, 14); if (h) bills.set(`hire ${m}`, h);
    // The energy company's bills have no number of their own.
    bill(energy, '', on(m, 20), (310 + ((m * 3) % 8) * 20) * 100, '445', true, 14);
    bill(vans, `PV-${String(3300 + m * 11)}`, on(m, 1), 420_00, '449', true, 49);
    bill(estates, `RENT ${addMonths(first, m).slice(0, 7)}`, on(m, 1), 1250_00, '469', false, 6);
    if (m % 2 === 0) bill(office, `DL${70015 + m * 23}`, on(m, 22), (95 + ((m * 11) % 9) * 10) * 100, '461');
    if (m % 3 === 2) bill(books, `MT-${410 + m}`, on(m, 27), 600_00, '412');
    if (m === 2 || m === 14) bill(cover, `POL-${77120 + m}`, on(m, 6), 1860_00, '433', false, 10);
    // Wages on the 28th, with tax and National Insurance paid to HMRC on the 19th of the month after.
    if (on(m, 28) <= today) journals.push({ date: on(m, 28), lines: [['477', 6400_00], ['479', 640_00], ['090', -4950_00], ['825', -1050_00], ['826', -1040_00]] });
    if (m > 0 && on(m, 19) <= today) journals.push({ date: on(m, 19), lines: [['825', 1050_00], ['826', 1040_00], ['090', -2090_00]] });
    if (on(m, 5) <= today && m > 0) journals.push({ date: on(m, 5), lines: [['900', 400_00], ['090', -400_00]] });
    if (on(m, 10) <= today) journals.push({ date: on(m, 10), lines: [['404', 14_00], ['090', -14_00]] });
    if (endOfMonth(on(m, 1)) <= today) journals.push({ date: endOfMonth(on(m, 1)), lines: [['416', 250_00], ['721', -100_00], ['711', -150_00]] });
  }
  journals.push({ date: first, lines: [['090', 35_000_00], ['720', 4800_00], ['710', 7200_00], ['950', -1000_00], ['900', -26_000_00], ['835', -20_000_00]] });
  // Boards sent back to the timber merchant: part of the credit was set against the next bill, and the rest is still to use.
  if (on(13, 12) <= today) {
    const c: ThereDoc = { kind: 'credit', id: id(), side: 'ap', number: 'HT-CR-118', contact: timber.id, date: on(13, 12), net: 300_00, vat: 60_00, account: '310' };
    docs.push(c);
    const next = bills.get('timber 14'), used = docs.find((d) => d.id === next);
    if (used && used.kind === 'invoice' && addDays(used.date, 5) <= today) { docs.push({ kind: 'use', id: id(), date: addDays(used.date, 5), from: c.id, invoice: used.id, amount: 180_00 }); for (const p of docs) if (p.kind === 'payment' && p.of === used.id) p.amount -= 180_00; }
  }
  // A credit to the restaurant that was all set against one invoice, so nothing of it is left.
  const mill = docs.find((d) => d.kind === 'invoice' && d.side === 'ar' && d.contact === customers[2].id && d.date >= on(11, 1));
  if (mill && mill.kind === 'invoice' && addDays(mill.date, 9) <= today) {
    const c: ThereDoc = { kind: 'credit', id: id(), side: 'ar', number: 'CN-0007', contact: customers[2].id, date: addDays(mill.date, 9), net: 150_00, vat: 30_00, account: '200' };
    docs.push(c, { kind: 'use', id: id(), date: c.date, from: c.id, invoice: mill.id, amount: 180_00 });
    const [p] = docs.filter((x) => x.kind === 'payment' && x.of === mill.id) as Extract<ThereDoc, { kind: 'payment' }>[];
    if (p) p.amount -= 180_00;
  }
  // The dental practice paid an invoice twice, and hasn't said yet what to do with the second payment.
  if (on(14, 16) <= today) docs.push({ kind: 'onaccount', id: id(), side: 'ar', contact: customers[5].id, date: on(14, 16), amount: 420_00, bank: '090', reference: 'Paid twice' });
  // A deposit to the tool hire firm, part of which paid a later bill.
  if (on(11, 2) <= today) {
    const dep: ThereDoc = { kind: 'onaccount', id: id(), pre: true, side: 'ap', contact: hire.id, date: on(11, 2), amount: 500_00, bank: '090', reference: 'Deposit for the long hire' };
    docs.push(dep);
    const later = docs.find((d) => d.id === bills.get('hire 12'));
    if (later && later.kind === 'invoice' && addDays(later.date, 1) <= today) { docs.push({ kind: 'use', id: id(), date: addDays(later.date, 1), from: dep.id, invoice: later.id, amount: 312_00 }); for (const p of docs) if (p.kind === 'payment' && p.of === later.id) p.amount -= 312_00; }
  }
  const o: ThereOrg = { id: guid(9001), link: guid(9002), name, currency: 'GBP', country: 'GB', yearEnd: { day: 31, month: 3 }, vat: 'GB 900 0400 40', number: '99045678',
    accounts: CHART.map(([code, nm, type, cls, sys]) => ({ id: guid(8000 + +code), code, name: nm, type, cls, ...(sys ? { system: sys } : {}) })), contacts, docs: docs.filter((d) => d.kind !== 'payment' || d.amount > 0), journals };
  // VAT is paid, or claimed back, five weeks after each quarter ends.
  for (let m = 0; m <= 15; m++) {
    const end = endOfMonth(on(m, 1)), due = addDays(end, 37);
    if (+end.slice(5, 7) % 3 !== 0 || due > today) continue;
    const owed = -ledger(o).filter((e) => e.code === '820' && e.date <= end).reduce((t, e) => t + e.amount, 0);
    if (owed) journals.push({ date: due, lines: [['820', owed], ['090', -owed]] });
  }
  return o;
}
