import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { agree, settings, standIns } from './stand-in';
import { type World, world } from './world';
import { finish, linkOf, links } from '@/server/connect/links';
import { type PracticeXero, type ThereAccount, type ThereDoc, type ThereOrg, balancesAt, invent } from '@/server/connect/practice/xero';
import type { TheirContact, TheirCredit, TheirInvoice } from '@/server/connect/xero';
import { askAround } from '@/server/domain/around';
import { addFile, createProject, files, getProject, moveState, rehearse, saveMapping } from '@/server/domain/migration';
import { type Read, afterAgreeingSource, chooseSource, connectSource, endSource, fetchNow, finishMove, readable, shape, sourceOf, startFetch } from '@/server/domain/sources';

const DAY = '2026-12-25', CUT = '2026-11-30', KEY = 'a-key-for-tests-that-is-long-enough-0004';
let near: Awaited<ReturnType<typeof standIns>>, back: () => void;
beforeAll(async () => { near = await standIns({ xero: { orgs: [] } satisfies PracticeXero }, DAY); back = settings({ NEWBOOKS_STAND_IN: near.url, NEWBOOKS_KEY: KEY, NEWBOOKS_URL: 'https://books.example', XERO_CLIENT_ID: 'our-id', XERO_CLIENT_SECRET: 'our-secret' }); });
afterAll(async () => { back(); await near.close(); });
const there = (): PracticeXero => near.state.xero, asked = (part: string) => near.seen.filter((s) => decodeURIComponent(s.path).includes(part));

const A = (code: string, name: string, type: string, cls: ThereAccount['cls'], system?: string): ThereAccount => ({ id: `acc-${code}`, code, name, type, cls, ...(system ? { system } : {}) });
/** A business with one supplier and one customer, to which a test adds what it is about. */
const tiny = (docs: ThereDoc[] = [], o: Partial<ThereOrg> = {}): ThereOrg => ({ id: 'org-tiny', link: 'conn-tiny', name: 'Tiny Ltd', currency: 'GBP', country: 'GB', yearEnd: { day: 31, month: 3 },
  accounts: [A('090', 'Business Bank Account', 'BANK', 'ASSET'), A('200', 'Sales', 'REVENUE', 'REVENUE'), A('310', 'Cost of Goods Sold', 'DIRECTCOSTS', 'EXPENSE'), A('610', 'Accounts Receivable', 'CURRENT', 'ASSET', 'DEBTORS'), A('800', 'Accounts Payable', 'CURRLIAB', 'LIABILITY', 'CREDITORS'), A('820', 'VAT', 'CURRLIAB', 'LIABILITY', 'GST'), A('960', 'Retained Earnings', 'EQUITY', 'EQUITY', 'RETAINEDEARNINGS')],
  contacts: [{ id: 'oak', name: 'Oak Ltd', supplier: true }, { id: 'ash', name: 'Ash & Co', customer: true }], docs, journals: [{ date: '2026-04-01', lines: [['090', 5000_00], ['960', -5000_00]] }], ...o });
const bill = (id: string, date: string, net: number, o: Partial<Extract<ThereDoc, { kind: 'invoice' }>> = {}): ThereDoc => ({ kind: 'invoice', id, side: 'ap', number: id.toUpperCase(), contact: 'oak', date, net, vat: net / 5, account: '310', ...o });
const sale = (id: string, date: string, net: number, o: Partial<Extract<ThereDoc, { kind: 'invoice' }>> = {}): ThereDoc => ({ kind: 'invoice', id, side: 'ar', number: id.toUpperCase(), contact: 'ash', date, net, vat: net / 5, account: '200', ...o });
const paid = (of: string, date: string, amount: number): ThereDoc => ({ kind: 'payment', id: `pay-${of}-${date}`, date, of, amount, bank: '090' });

/** Somebody at a business with nothing in its books yet, who has started a move from Xero and agreed there. */
async function ready(o: { orgs?: ThereOrg[]; cutover?: string; connect?: boolean } = {}): Promise<{ w: World; id: string; link: string }> {
  near.state.xero = { orgs: o.orgs ?? [invent('Fernhill Joinery Ltd', DAY)] } satisfies PracticeXero; near.seen.length = 0;
  const w = await world({ today: DAY }), c = w.as('manager'), id = await createProject(c, { name: '', source: 'Xero', cutover: o.cutover ?? CUT });
  if (o.connect === false) return { w, id, link: '' };
  const { link } = await finish(c, await agree(await connectSource(c, id)));
  await afterAgreeingSource(c, link.id);
  return { w, id, link: link.id };
}
const rowsOf = async (w: World, id: string, kind: 'open_ap' | 'open_ar' | 'suppliers' | 'customers' | 'trial_balance') => (await files(w.as('manager'), id))[kind]?.rows ?? null;
const check = async (w: World, id: string, key: string) => { const k = (await moveState(w.as('manager'), id)).checks.find((x) => x.key === key)!; return `${k.state}: ${k.detail}`; };
const trail = async (w: World, entity: string) => (await w.db.q<{ summary: string; actor_name: string }>('select summary, actor_name from audit_log where org_id = $1 and entity_type = $2 order by at, id', [w.org.id, entity])).map((a) => `${a.actor_name}: ${a.summary}`);

describe('what was owed on the closing day', () => {
  const read = (o: Partial<Read>): Read => ({ org: { name: 'Tiny Ltd', currency: 'GBP', country: 'GB', demo: false, vat: null, number: null }, accounts: [], balances: [], contacts: [], invoices: [], credits: [], ...o });
  const inv = (id: string, o: Partial<TheirInvoice> = {}): TheirInvoice => ({ id, side: 'ap', status: 'AUTHORISED', number: id.toUpperCase(), contact: 'Oak Ltd', date: '2026-11-10', due: '2026-12-10', total: 120_00, owed: 120_00, currency: 'GBP', rate: 1, paidOn: null, payments: [], ...o });
  const cred = (id: string, o: Partial<TheirCredit> = {}): TheirCredit => ({ id, kind: 'note', side: 'ap', status: 'AUTHORISED', number: id.toUpperCase(), contact: 'Oak Ltd', date: '2026-11-12', total: 300_00, left: 300_00, currency: 'GBP', rate: 1, used: [], refunds: [], ...o });
  const person = (name: string, o: Partial<TheirContact> = {}): TheirContact => ({ id: name, name, email: null, address: null, vat: null, bank: null, supplier: false, customer: false, bills: null, sales: null, ...o });

  it('puts back what was paid or credited afterwards', () => {
    const s = shape(read({
      contacts: [person('Oak Ltd', { supplier: true }), person('Ash & Co', { customer: true })],
      invoices: [
        inv('b1'),
        // Paid in full since, so nothing is owed today and all of it was owed then.
        inv('b2', { status: 'PAID', total: 600_00, owed: 0, paidOn: '2026-12-05', payments: [{ on: '2026-12-05', amount: 600_00 }] }),
        inv('b3', { total: 1000_00, owed: 500_00, payments: [{ on: '2026-11-20', amount: 400_00 }, { on: '2026-12-03', amount: 100_00 }] }),
        inv('b4', { status: 'PAID', owed: 0, paidOn: '2026-11-15', payments: [{ on: '2026-11-15', amount: 120_00 }] }),
        inv('b5', { date: '2026-12-01' }), inv('b6', { status: 'DRAFT' }), inv('b7', { total: 500_00, owed: 400_00 }),
        inv('s1', { side: 'ar', contact: 'Ash & Co', total: 240_00, owed: 240_00 }),
      ],
      credits: [
        // £100 of it was set against a bill before the closing day, and £50 was paid back after it.
        cred('c1', { left: 150_00, used: [{ on: '2026-11-25', amount: 100_00, invoice: 'b7' }], refunds: [{ on: '2026-12-02', amount: 50_00 }] }),
        cred('o1', { kind: 'over', side: 'ar', contact: 'Ash & Co', number: 'Paid twice', total: 420_00, left: 420_00 }),
        cred('p1', { kind: 'pre', number: '', date: '2026-10-02', total: 500_00, left: 188_00, used: [{ on: '2026-10-15', amount: 312_00, invoice: 'gone' }] }),
        cred('c2', { date: '2026-12-01' }), cred('c3', { status: 'VOIDED' }),
      ],
    }), CUT);
    expect(s.files.open_ap).toEqual([
      { supplier: 'Oak Ltd', reference: 'Paid on account, 2 Oct 2026', date: '2026-10-02', due_date: '', amount: '188.00', type: 'payment' },
      { supplier: 'Oak Ltd', reference: 'B1', date: '2026-11-10', due_date: '2026-12-10', amount: '120.00', type: 'invoice' },
      { supplier: 'Oak Ltd', reference: 'B2', date: '2026-11-10', due_date: '2026-12-10', amount: '600.00', type: 'invoice' },
      { supplier: 'Oak Ltd', reference: 'B3', date: '2026-11-10', due_date: '2026-12-10', amount: '600.00', type: 'invoice' },
      { supplier: 'Oak Ltd', reference: 'B7', date: '2026-11-10', due_date: '2026-12-10', amount: '400.00', type: 'invoice' },
      { supplier: 'Oak Ltd', reference: 'C1', date: '2026-11-12', due_date: '', amount: '200.00', type: 'credit' },
    ]);
    expect(s.files.open_ar).toEqual([
      { customer: 'Ash & Co', reference: 'S1', date: '2026-11-10', due_date: '2026-12-10', amount: '240.00', type: 'invoice' },
      { customer: 'Ash & Co', reference: 'Paid twice', date: '2026-11-12', due_date: '', amount: '420.00', type: 'receipt' },
    ]);
    expect(s.notes).toEqual(['Drafts, and invoices still waiting to be approved, aren\'t in Xero\'s ledger, so they stay behind.', 'Open orders, uncleared bank items, fixed assets, items in stock, amounts paid in advance, contracts and past transactions aren\'t read from Xero. Add them as files if you want them.']);
  });

  it('gives everything a reference of its own, because a move tells items apart by them', () => {
    const s = shape(read({ invoices: [inv('b1', { number: '' }), inv('b2', { number: '' }), inv('b3', { number: 'SAME' }), inv('b4', { number: 'same' }), inv('b5', { number: 'SAME', contact: 'Elm Ltd' })],
      credits: [cred('o1', { kind: 'over', side: 'ar', contact: 'Ash & Co', number: '', date: '2026-11-16' }), cred('o2', { kind: 'over', side: 'ar', contact: 'Birch Ltd', number: '', date: '2026-11-16' }), cred('n1', { number: 'SAME' })] }), CUT);
    // A supplier's bill and its credit can share a number, and so can two suppliers. Two bills from one supplier can't.
    expect(s.files.open_ap!.map((r) => `${r.supplier} | ${r.reference} | ${r.type}`)).toEqual(['Elm Ltd | SAME | invoice', 'Oak Ltd | No number, 10 Nov 2026 | invoice', 'Oak Ltd | No number, 10 Nov 2026 (2) | invoice', 'Oak Ltd | same | invoice', 'Oak Ltd | SAME (2) | invoice', 'Oak Ltd | SAME | credit']);
    expect(s.files.open_ar!.map((r) => `${r.customer} | ${r.reference}`)).toEqual(['Ash & Co | Paid on account, 16 Nov 2026', 'Birch Ltd | Paid on account, 16 Nov 2026 (2)']);
  });

  it('keeps another currency, puts it in pounds at the invoice\'s own rate, and says so', () => {
    const s = shape(read({ invoices: [inv('e1', { currency: 'EUR', rate: 1.17, total: 117_00, owed: 117_00 }), inv('e2', { currency: 'USD', rate: 1.25, total: 1000_00, owed: 250_00, payments: [{ on: '2026-11-20', amount: 750_00 }] }), inv('b1')] }), CUT);
    expect(s.files.open_ap!.map((r) => [r.reference, r.amount, r.currency, r.amount_in_currency])).toEqual([['B1', '120.00', 'GBP', ''], ['E1', '100.00', 'EUR', '117.00'], ['E2', '200.00', 'USD', '250.00']]);
    expect(s.notes[0]).toBe('2 unpaid items are in another currency. They come across with their own amount, and in pounds at the rate on each invoice. Xero\'s own reports may value them at the closing day\'s rate instead, and then the unpaid items differ from the trial balance by that much. If they do, download the file, put in the values Xero\'s report gives, and add it again.');
  });

  it('says which items it couldn\'t be sure of, and never guesses in silence', () => {
    const s = shape(read({ invoices: [
      // Xero says £50 is owed, and the payments it lists leave £70. One came after the closing day, so that day's figure can't be known.
      inv('b1', { total: 100_00, owed: 50_00, payments: [{ on: '2026-12-04', amount: 30_00 }] }),
      // Nothing has happened to this one since, so what Xero says is owed today was owed then too.
      inv('b2', { total: 100_00, owed: 80_00, payments: [] }),
      // More was paid than the invoice came to, and part of that after the closing day.
      inv('b3', { total: 100_00, owed: 0, status: 'PAID', paidOn: '2026-12-02', payments: [{ on: '2026-11-01', amount: 130_00 }, { on: '2026-12-02', amount: 10_00 }] }),
    ] }), CUT);
    expect(s.files.open_ap!.map((r) => [r.reference, r.amount])).toEqual([['B1', '100.00'], ['B2', '80.00']]);
    expect(s.notes[0]).toBe('2 items couldn\'t be worked out for certain as they stood on 30 Nov 2026, because Xero\'s own figures for them don\'t add up. Check Oak Ltd B1 and Oak Ltd B3 against the trial balance.');
  });

  it('names each account by the chart, and by the report\'s wording where the chart doesn\'t say', () => {
    const s = shape(read({ accounts: [{ id: 'a1', code: '200', name: 'Sales', type: 'REVENUE', system: null }, { id: 'a2', code: null, name: 'Petty cash tin', type: 'BANK', system: null }],
      balances: [{ account: 'a1', label: 'Sales income (200)', debit: 0, credit: 1234_50 }, { account: 'a2', label: 'Petty cash tin', debit: 40_00, credit: 0 }, { account: 'unknown', label: 'Loan from A. Director (901)', debit: 0, credit: 300_00 }, { account: null, label: 'Suspense', debit: 1494_50, credit: 0 }, { account: 'a1', label: 'Nothing', debit: 0, credit: 0 }] }), CUT);
    expect(s.files.trial_balance).toEqual([{ code: '200', name: 'Sales', debit: '0.00', credit: '1234.50' }, { code: 'Petty cash tin', name: 'Petty cash tin', debit: '40.00', credit: '0.00' }, { code: '901', name: 'Loan from A. Director', debit: '0.00', credit: '300.00' }, { code: 'Suspense', name: 'Suspense', debit: '1494.50', credit: '0.00' }]);
  });

  it('brings the contacts a move needs, with what it could read of each', () => {
    const s = shape(read({
      contacts: [
        person('Oak Ltd', { supplier: true, email: 'ledger@oak.example', address: '1 Mill Lane, Oakham, OK1 1AA', vat: 'GB 900 0410 41', bank: '00-00-15 00041201', bills: { days: 14, words: null } }),
        person('Elm Ltd', { supplier: true, bank: 'GB29 NWBK 6016 1331 9268 19', bills: { days: null, words: 'day 20 of the month after' } }),
        person('Ash & Co', { customer: true, sales: { days: 30, words: null } }), person('Both Ways Ltd', { supplier: true, customer: true }),
        // Somebody NewBooks has never traded with is left behind. Somebody who has, by an open item alone, isn't.
        person('A lead'), person('Quiet Ltd'),
      ],
      invoices: [inv('b1', { contact: 'Quiet Ltd' }), inv('b2', { contact: 'Closed Ltd' }), inv('s1', { side: 'ar', contact: 'Closed Ltd' })],
    }), CUT);
    expect(s.files.suppliers).toEqual([
      { name: 'Both Ways Ltd', email: '', address: '', vat_number: '', terms_days: '', sort_code: '', account_number: '' }, { name: 'Closed Ltd' },
      { name: 'Elm Ltd', email: '', address: '', vat_number: '', terms_days: '', sort_code: '', account_number: '' },
      { name: 'Oak Ltd', email: 'ledger@oak.example', address: '1 Mill Lane, Oakham, OK1 1AA', vat_number: 'GB 900 0410 41', terms_days: '14', sort_code: '00-00-15', account_number: '00041201' },
      { name: 'Quiet Ltd', email: '', address: '', vat_number: '', terms_days: '', sort_code: '', account_number: '' },
    ]);
    expect(s.files.customers).toEqual([{ name: 'Ash & Co', email: '', address: '', terms_days: '30' }, { name: 'Both Ways Ltd', email: '', address: '', terms_days: '' }, { name: 'Closed Ltd' }]);
    expect(s.notes.slice(0, 3)).toEqual([
      '2 contacts are archived in Xero and still have unpaid items, so they come across by name only.',
      'One contact is asked to pay by a rule about the month, such as the 20th of the month after. NewBooks counts days from the invoice, so it comes across with 30 days. Change that afterwards if it isn\'t near enough.',
      'One supplier\'s bank details weren\'t a sort code and an account number that NewBooks could read, so they were left out.',
    ]);
  });
});

describe('asking Xero', () => {
  it('asks for agreement, and for keys, the way Xero describes', async () => {
    const { w, id } = await ready({ connect: false }), c = w.as('manager'), to = new URL(await connectSource(c, id));
    expect(`${to.origin}${to.pathname}`).toBe(`${near.url}/xero/agree`);
    expect(Object.fromEntries(to.searchParams)).toEqual({ response_type: 'code', client_id: 'our-id', scope: 'offline_access accounting.reports.trialbalance.read accounting.settings.read accounting.contacts.read accounting.invoices.read accounting.payments.read', state: expect.any(String), redirect_uri: 'https://books.example/api/connect/back' });
    await finish(c, await agree(to.toString()));
    const [token] = asked('/xero/token'), sent = Object.fromEntries(new URLSearchParams(token.body));
    // What NewBooks is known by goes in the header, and nowhere else.
    expect(token.headers.authorization).toBe(`Basic ${Buffer.from('our-id:our-secret').toString('base64')}`);
    expect(sent).toEqual({ grant_type: 'authorization_code', code: expect.any(String), redirect_uri: 'https://books.example/api/connect/back' });
  });

  it('says which organisation it means with every question, and only ever reads', async () => {
    const { w, id } = await ready(), c = w.as('manager');
    expect((await fetchNow(c, id)).status).toBe('done');
    const data = asked('/api.xro/2.0/');
    expect(data.length).toBeGreaterThan(8);
    for (const d of data) expect([d.method, d.headers['xero-tenant-id'], d.headers.accept, /^Bearer \S+$/.test(d.headers.authorization)]).toEqual(['GET', there().orgs[0].id, 'application/json', true]);
    expect(near.seen.filter((s) => !['GET', 'POST'].includes(s.method) || (s.method === 'POST' && !s.path.startsWith('/xero/token')))).toEqual([]);
    expect(asked('Invoices?').map((s) => decodeURIComponent(s.path.replace(/\+/g, ' ')).replace(/IDs=[^&]+/, 'IDs=…').slice('/xero/api/api.xro/2.0/'.length))).toEqual([
      'Invoices?Statuses=AUTHORISED&where=Type=="ACCPAY" AND Date<=DateTime(2026, 11, 30)&order=InvoiceId&page=1&pageSize=1000',
      'Invoices?Statuses=PAID&where=Type=="ACCPAY" AND Date<=DateTime(2026, 11, 30)&order=InvoiceId&summaryOnly=true&page=1&pageSize=1000',
      'Invoices?IDs=…&order=InvoiceId&page=1&pageSize=1000',
      'Invoices?Statuses=AUTHORISED&where=Type=="ACCREC" AND Date<=DateTime(2026, 11, 30)&order=InvoiceId&page=1&pageSize=1000',
      'Invoices?Statuses=PAID&where=Type=="ACCREC" AND Date<=DateTime(2026, 11, 30)&order=InvoiceId&summaryOnly=true&page=1&pageSize=1000',
      'Invoices?IDs=…&order=InvoiceId&page=1&pageSize=1000',
    ]);
  });

  it('takes a long list a page at a time, and ends up with the same', async () => {
    const whole = await ready(), all = await fetchNow(whole.w.as('manager'), whole.id), before = { ap: await rowsOf(whole.w, whole.id, 'open_ap'), contacts: await rowsOf(whole.w, whole.id, 'suppliers') };
    const { w, id } = await ready(); there().page = 4;
    const paged = await fetchNow(w.as('manager'), id);
    expect(paged.found).toEqual(all.found);
    expect({ ap: await rowsOf(w, id, 'open_ap'), contacts: await rowsOf(w, id, 'suppliers') }).toEqual(before);
    // Sixteen contacts that aren't archived, four at a time. The invoices that are asked for by name come four at a time as well.
    expect(asked('Contacts?').map((s) => new URLSearchParams(s.path.split('?')[1]).get('page'))).toEqual(['1', '2', '3', '4']);
    expect(asked('Invoices?IDs').length).toBeGreaterThan(2);
  });

  it('waits when Xero says it is asked too fast, and asks again', async () => {
    const { w, id } = await ready(); there().faults = ['slow', 'slow'];
    expect((await fetchNow(w.as('manager'), id)).status).toBe('done');
    expect(asked('/Organisation').length).toBe(3);
  });

  it.each([
    ['day', 'Xero only lets an organisation\'s records be read so many times a day, and today\'s turns are used up. It can be asked again in 6 hours.'],
    // One that doesn't answer is asked twice more before anybody is told.
    ['down down down', 'Xero isn\'t answering just now. Try again in a few minutes.'],
    ['no reports', 'Whoever connected Xero isn\'t allowed to see its reports there, so NewBooks can\'t read the trial balance. Somebody who can see reports in Xero has to connect it instead.'],
    ['odd', 'Xero\'s trial balance isn\'t laid out as NewBooks expects, so it wasn\'t read.'],
  ] as const)('stops and says why when Xero answers "%s", and changes nothing', async (fault, why) => {
    const { w, id } = await ready(); there().faults = fault.split(' ').map((x) => (x === 'no' ? 'no reports' : x)).filter((x) => x !== 'reports') as PracticeXero['faults'];
    const f = await fetchNow(w.as('manager'), id);
    expect([f.status, f.problem, f.found]).toEqual(['failed', why, []]);
    expect(await files(w.as('manager'), id)).toEqual({});
    // Nothing is wrong with the agreement, so the next try works.
    expect((await fetchNow(w.as('manager'), id)).status).toBe('done');
  });

  it('asks somebody to connect again when Xero has taken the agreement away', async () => {
    const { w, id, link } = await ready(), c = w.as('manager'); there().faults = ['gone'];
    const f = await fetchNow(c, id);
    expect([f.status, f.problem]).toEqual(['failed', 'Xero no longer lets NewBooks in, because the agreement ended or was withdrawn. Connect to Xero again.']);
    expect(await linkOf(c, link)).toMatchObject({ status: 'lapsed' });
    const s = (await sourceOf(c, id))!;
    expect([s.link?.status, s.chosen]).toEqual(['lapsed', null]);
    await expect(startFetch(c, id)).rejects.toThrow('Connect to Xero first.');
    // Agreeing again picks up where it was, with the same organisation.
    const again = await finish(c, await agree(await connectSource(c, id)));
    expect(again.link.id).toBe(link); await afterAgreeingSource(c, link);
    expect((await fetchNow(c, id)).status).toBe('done');
  });

  it('renews its keys with a header too, and keeps the new pair', async () => {
    const { w, id, link } = await ready(), c = w.as('manager');
    await w.db.q("update connections set expires_at = now() - interval '1 minute' where id = $1", [link]);
    near.seen.length = 0;
    expect((await fetchNow(c, id)).status).toBe('done');
    const [renewal, ...more] = asked('/xero/token');
    expect(more).toEqual([]);
    expect([renewal.headers.authorization, Object.keys(Object.fromEntries(new URLSearchParams(renewal.body)))]).toEqual([`Basic ${Buffer.from('our-id:our-secret').toString('base64')}`, ['grant_type', 'refresh_token']]);
  });
});

describe('a move read from Xero', () => {
  it('is only offered for a move that leaves Xero, by somebody who may run one, on a server that is registered', async () => {
    const { w, id } = await ready({ connect: false }), c = w.as('manager'), other = await createProject(c, { name: '', source: 'Sage 50', cutover: CUT });
    expect([readable({ source_system: 'Xero' }), readable({ source_system: 'xero (standard)' }), readable({ source_system: 'Xerox ledger' }), readable({ source_system: 'Sage 50' })]).toEqual([true, true, false, false]);
    expect(await sourceOf(c, other)).toBeNull();
    await expect(connectSource(c, other)).rejects.toThrow('NewBooks reads from Xero itself. For any other system, add its files.');
    await expect(connectSource(w.as('holder'), id)).rejects.toThrow('Your role (Budget holder) doesn\'t allow this');
    expect(await sourceOf(c, id)).toMatchObject({ closed: null, practice: false, link: null, orgs: [], chosen: null, fetch: null });
    const put = settings({ XERO_CLIENT_ID: '', XERO_CLIENT_SECRET: '', NEWBOOKS_STAND_IN: '' });
    try { expect((await sourceOf(c, id))!.closed).toBe('Whoever runs this server has to set XERO_CLIENT_ID and XERO_CLIENT_SECRET first.'); await expect(connectSource(c, id)).rejects.toThrow(/XERO_CLIENT_ID/); } finally { put(); }
  });

  it('brings the balances, the contacts and each unpaid item, and they agree with each other', async () => {
    const { w, id } = await ready(), c = w.as('manager'), f = await fetchNow(c, id);
    expect([f.status, f.by, f.found]).toEqual(['done', 'manager', [{ kind: 'trial_balance', rows: 27 }, { kind: 'suppliers', rows: 9 }, { kind: 'customers', rows: 6 }, { kind: 'open_ap', rows: 8 }, { kind: 'open_ar', rows: 7 }]]);
    expect(f.notes).toEqual([
      '2 contacts are asked to pay by a rule about the month, such as the 20th of the month after. NewBooks counts days from the invoice, so they come across with 30 days. Change that afterwards if it isn\'t near enough.',
      'Drafts, and invoices still waiting to be approved, aren\'t in Xero\'s ledger, so they stay behind.',
      'Open orders, uncleared bank items, fixed assets, items in stock, amounts paid in advance, contracts and past transactions aren\'t read from Xero. Add them as files if you want them.',
    ]);
    expect(Object.values(await files(c, id)).map((x) => x!.filename)).toEqual(Array(5).fill('Xero, read 25 Dec 2026'));
    // The energy company's bills have no number, a credit is part used, and a deposit is part used.
    expect((await rowsOf(w, id, 'open_ap'))!.filter((r) => r.type !== 'invoice' || r.reference.startsWith('No number')).map((r) => [r.supplier, r.reference, r.amount, r.type])).toEqual([
      ['Brightside Energy', 'No number, 20 Nov 2026', '420.00', 'invoice'], ['Harrow Timber Supplies Ltd', 'HT-CR-118', '180.00', 'credit'], ['Northgate Tool Hire', 'Deposit for the long hire', '188.00', 'payment']]);
    expect((await rowsOf(w, id, 'open_ar'))!.filter((r) => r.type !== 'invoice').map((r) => [r.customer, r.reference, r.amount, r.type])).toEqual([['Sycamore Dental Practice', 'Paid twice', '420.00', 'receipt']]);
    expect((await rowsOf(w, id, 'suppliers'))!.find((r) => r.name === 'Harrow Timber Supplies Ltd')).toEqual({ name: 'Harrow Timber Supplies Ltd', email: 'ledger@harrowtimber.example', address: 'Unit 3, Sawmill Lane, Harrow Green, HG4 2TB', vat_number: 'GB 900 0410 41', terms_days: '30', sort_code: '00-00-15', account_number: '00041201' });
    expect((await rowsOf(w, id, 'customers'))!.map((r) => r.name)).toEqual(['Aldwick Homes Ltd', 'Bramley Parish Council', 'Kestrel Property Management', 'Mr & Mrs Whitcombe', 'Sycamore Dental Practice', 'The Old Mill Restaurant']);
    // What was unpaid on 30 November is what the trial balance of that day says, though much of it has been paid since.
    expect([await check(w, id, 'tb'), await check(w, id, 'ap'), await check(w, id, 'ar')]).toEqual(['pass: Debits and credits are both £190,640.00.', 'pass: Both are £4,534.00.', 'pass: Both are £24,774.00.']);
    // NewBooks finds a home for the accounts it recognises by name, and asks about the rest.
    const m = await getProject(c, id);
    expect(Object.entries(m.mapping).filter(([, to]) => !to).map(([code]) => code)).toEqual(['449', '710', '711']);
    expect(m.mapping).toMatchObject({ '090': '1200', '200': '4000', '610': '1100', '800': '2100', '820': '2202', '960': '3100', '950': '3000', '900': '2300', '477': '6000' });
    await saveMapping(c, id, { '449': '7200', '710': '0030', '711': '0031' });
    const r = await rehearse(c, id);
    expect([r.passed, r.checks.filter((k) => k.state === 'fail')]).toEqual([true, []]);
    expect((await trail(w, 'migration')).slice(1, 3)).toEqual(['manager: Set to read from Fernhill Joinery Ltd in Xero', 'manager: Trial balance: 27 rows from Xero, read 25 Dec 2026']);
    expect((await trail(w, 'migration')).find((t) => t.includes('Read from'))).toBe('manager: Read from Fernhill Joinery Ltd in Xero: 27 rows of trial balance, 9 rows of suppliers, 6 rows of customers, 8 rows of unpaid supplier items and 7 rows of unpaid customer items');
  });

  it.each(['2026-03-31', '2026-06-30', '2026-09-30', '2026-12-24'])('agrees with Xero\'s own ledger when the books are closed on %s', async (cutover) => {
    const { w, id } = await ready({ cutover }), o = there().orgs[0], at = (code: string) => balancesAt(o, cutover as never).find((b) => b.account.code === code)?.ytd ?? 0, gbp = (p: number) => `£${(p / 100).toLocaleString('en-GB', { minimumFractionDigits: 2 })}`;
    expect((await fetchNow(w.as('manager'), id)).status).toBe('done');
    expect([await check(w, id, 'ap'), await check(w, id, 'ar')]).toEqual([`pass: Both are ${gbp(-at('800'))}.`, `pass: Both are ${gbp(at('610'))}.`]);
  });

  it('leaves alone a file that somebody added themselves, which may be this one put right', async () => {
    const { w, id } = await ready(), c = w.as('manager');
    await addFile(c, id, 'open_ap', 'Unpaid bills, corrected.csv', 'Supplier,Reference,Date,Amount\nHarrow Timber Supplies Ltd,HT-1,01/11/2026,4534.00');
    const f = await fetchNow(c, id);
    expect(f.found.map((x) => x.kind)).toEqual(['trial_balance', 'suppliers', 'customers', 'open_ar']);
    expect(f.notes[0]).toBe('Unpaid supplier items was left as you added it, and not replaced by what Xero has.');
    expect([(await files(c, id)).open_ap!.filename, (await rowsOf(w, id, 'open_ap'))!.length]).toEqual(['Unpaid bills, corrected.csv', 1]);
  });

  it('reads again in place of what it read before, and takes away a kind that Xero no longer has', async () => {
    const { w, id } = await ready({ orgs: [tiny([sale('s1', '2026-11-10', 1000_00), bill('b1', '2026-11-12', 200_00)])] }), c = w.as('manager');
    expect((await fetchNow(c, id)).found).toEqual([{ kind: 'trial_balance', rows: 7 }, { kind: 'suppliers', rows: 1 }, { kind: 'customers', rows: 1 }, { kind: 'open_ap', rows: 1 }, { kind: 'open_ar', rows: 1 }]);
    // Somebody finds in Xero that the customer had paid before the closing day, and records it there.
    there().orgs[0].docs.push(paid('s1', '2026-11-28', 1200_00));
    expect((await fetchNow(c, id)).found).toEqual([{ kind: 'trial_balance', rows: 6 }, { kind: 'suppliers', rows: 1 }, { kind: 'customers', rows: 1 }, { kind: 'open_ap', rows: 1 }]);
    expect(await rowsOf(w, id, 'open_ar')).toBeNull();
    expect((await trail(w, 'migration')).filter((t) => /taken away/.test(t))).toEqual(['manager: Unpaid customer items: taken away, because there are none']);
    expect([await check(w, id, 'ap'), await check(w, id, 'ar')]).toEqual(['pass: Both are £240.00.', 'pass: Both are £0.00.']);
  });

  it('keeps a rehearsal that passed when reading again finds the same figures, and asks for another when it doesn\'t', async () => {
    const { w, id } = await ready({ orgs: [tiny([sale('s1', '2026-11-10', 1000_00), bill('b1', '2026-11-12', 200_00)])] }), c = w.as('manager');
    await fetchNow(c, id);
    expect([(await rehearse(c, id)).passed, (await getProject(c, id)).status]).toEqual([true, 'rehearsed']);
    const before = (await trail(w, 'migration')).length;
    // The next day, with nothing changed in Xero: the rows stay as they are, under the day they were first read.
    w.at('2026-12-26');
    expect((await fetchNow(w.as('manager'), id)).found.map((x) => x.rows)).toEqual([7, 1, 1, 1, 1]);
    expect([(await getProject(c, id)).status, (await moveState(c, id)).current, Object.values(await files(c, id)).map((x) => x!.filename)]).toEqual(['rehearsed', true, Array(5).fill('Xero, read 25 Dec 2026')]);
    expect((await trail(w, 'migration')).slice(before)).toEqual(['manager: Read from Tiny Ltd in Xero: 7 rows of trial balance, one row of suppliers, one row of customers, one row of unpaid supplier items and one row of unpaid customer items']);
    // A bill that had been missed is put into Xero. Only what it changes is replaced, and the rehearsal no longer stands.
    there().orgs[0].docs.push(bill('b2', '2026-11-20', 100_00));
    await fetchNow(w.as('manager'), id);
    expect([(await getProject(c, id)).status, (await moveState(c, id)).current, Object.fromEntries(Object.entries(await files(c, id)).map(([k, x]) => [k, x!.filename.slice(-11)]))]).toEqual(['preparing', false, { trial_balance: '26 Dec 2026', suppliers: '25 Dec 2026', customers: '25 Dec 2026', open_ap: '26 Dec 2026', open_ar: '25 Dec 2026' }]);
    await expect(finishMove(w.as('manager'), id)).rejects.toThrow('Something has changed since the last rehearsal, so rehearse again first.');
  });

  it('asks which organisation to read when Xero shares more than one', async () => {
    const second = tiny([bill('b1', '2026-11-12', 50_00)], { id: 'org-second', link: 'conn-second', name: 'Second Ltd' }), firm = tiny([], { id: 'org-firm', link: 'conn-firm', name: 'The practice', type: 'PRACTICEMANAGER' });
    near.state.xero = { orgs: [tiny([bill('b1', '2026-11-12', 200_00)]), second, firm] } satisfies PracticeXero;
    const w = await world({ today: DAY }), c = w.as('manager'), id = await createProject(c, { name: '', source: 'Xero', cutover: CUT }), { link } = await finish(c, await agree(await connectSource(c, id)));
    expect(await afterAgreeingSource(c, link.id)).toBe('Connected to Xero. It shares 2 organisations, so say which one to read.');
    expect((await sourceOf(c, id))!).toMatchObject({ orgs: [{ id: 'org-tiny', name: 'Tiny Ltd' }, { id: 'org-second', name: 'Second Ltd' }], chosen: null });
    await expect(startFetch(c, id)).rejects.toThrow('Connect to Xero first.');
    await expect(chooseSource(c, id, 'org-firm')).rejects.toThrow('Choose one of the organisations that Xero shares.');
    expect(await chooseSource(c, id, 'org-second')).toBe('NewBooks will read Second Ltd.');
    expect((await sourceOf(c, id))!.chosen).toEqual({ id: 'org-second', name: 'Second Ltd' });
    await fetchNow(c, id);
    expect((await rowsOf(w, id, 'open_ap'))!.map((r) => r.amount)).toEqual(['60.00']);
  });

  it('says plainly when there is nothing it can read', async () => {
    const euros = await ready({ orgs: [tiny([], { currency: 'EUR' })] });
    expect((await fetchNow(euros.w.as('manager'), euros.id)).problem).toBe('Tiny Ltd keeps its books in EUR. NewBooks keeps them in pounds, so it can\'t read this organisation.');
    const early = await ready({ orgs: [tiny()], cutover: '2026-03-31' });
    expect((await fetchNow(early.w.as('manager'), early.id)).problem).toBe('Tiny Ltd has no balances in Xero at 31 Mar 2026. Check the date of the closing balances.');
    near.state.xero = { orgs: [] } satisfies PracticeXero;
    const w = await world({ today: DAY }), c = w.as('manager'), id = await createProject(c, { name: '', source: 'Xero', cutover: CUT }), { link } = await finish(c, await agree(await connectSource(c, id)));
    expect(await afterAgreeingSource(c, link.id)).toBe('Connected to Xero, but no organisation was chosen there. Connect again, and choose the organisation to read.');
  });

  it('reads once at a time, and notices a reading that stopped with the server', async () => {
    const { w, id } = await ready(), c = w.as('manager'), first = await startFetch(c, id);
    await expect(startFetch(c, id)).rejects.toThrow('NewBooks is already reading from Xero. This page changes when it has finished.');
    expect((await sourceOf(c, id))!.fetch).toMatchObject({ id: first, status: 'running', step: 'Starting' });
    await w.db.q("update migration_fetches set beat_at = now() - interval '5 minutes' where id = $1", [first]);
    expect((await sourceOf(c, id))!.fetch).toMatchObject({ status: 'failed', problem: 'The reading stopped part-way, probably because the server was restarted. Start it again.' });
    expect((await fetchNow(c, id)).status).toBe('done');
    expect((await w.db.q('select status from migration_fetches where org_id = $1 order by started_at, id', [w.org.id])).map((r) => r.status).sort()).toEqual(['done', 'failed']);
  });

  it('lets go of Xero once the balances are loaded, and tells Xero to forget the agreement', async () => {
    const { w, id, link } = await ready({ orgs: [tiny([sale('s1', '2026-11-10', 1000_00), bill('b1', '2026-11-12', 200_00)])] }), c = w.as('manager');
    await fetchNow(c, id);
    expect((await rehearse(c, id)).passed).toBe(true);
    near.seen.length = 0;
    const r = await finishMove(c, id);
    expect(r.passed).toBe(true);
    const [told] = asked('/xero/revocation');
    expect([told.method, told.headers.authorization, [...new URLSearchParams(told.body).keys()]]).toEqual(['POST', `Basic ${Buffer.from('our-id:our-secret').toString('base64')}`, ['token']]);
    expect([(await linkOf(c, link))!.status, await links(c, 'xero'), there().grants?.renew]).toEqual(['off', [], []]);
    expect([(await trail(w, 'connection')).at(-1), (await trail(w, 'migration')).slice(-2)]).toEqual(['manager: Disconnected from Xero', ['manager: Opening balances from Xero loaded at 30 Nov 2026', 'manager: Disconnected from Xero, which was told to forget the agreement']]);
    // What was read is what was loaded: the supplier's bill is there to pay.
    expect((await w.db.q('select supplier_ref, gross::int as gross from ap_invoices where org_id = $1', [w.org.id]))).toEqual([{ supplier_ref: 'B1', gross: 240_00 }]);
  });

  it('can be let go of at any time, and what was read stays', async () => {
    const { w, id, link } = await ready(), c = w.as('manager');
    await fetchNow(c, id);
    expect(await endSource(c, id)).toBe(true);
    expect([(await linkOf(c, link))!.status, (await sourceOf(c, id))!.link, (await rowsOf(w, id, 'trial_balance'))!.length]).toEqual(['off', null, 27]);
    await expect(startFetch(c, id)).rejects.toThrow('Connect to Xero first.');
  });

  it('ends an agreement that nothing has been read through for a month', async () => {
    const { w, id, link } = await ready(), c = w.as('manager');
    await fetchNow(c, id);
    await askAround(w.as('system'));
    expect((await linkOf(c, link))!.status).toBe('on');
    await w.db.q("update connections set used_at = now() - interval '31 days', started_at = now() - interval '40 days' where id = $1", [link]);
    await askAround(w.as('system'));
    expect((await linkOf(c, link))!.status).toBe('off');
    expect((await trail(w, 'connection')).at(-1)).toBe('NewBooks: Disconnected from Xero, because nothing had been read from it for a month');
    expect(asked('/xero/revocation').length).toBe(1);
  });
});
