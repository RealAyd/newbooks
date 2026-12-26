import { beforeEach, describe, expect, it } from 'vitest';
import { fakeClaude, say, withAi } from './claude';
import { type World, freshDb, invariants, world } from './world';
import { type Ctx } from '@/server/context';
import { addMember, createOrganisation, ctxFor, saveBank, saveOrg, systemCtx } from '@/server/org';
import { saveCurrencies, saveRate } from '@/server/domain/currencies';
import { createRequisition, decideRequisition, recordReceipt as goodsIn } from '@/server/domain/purchasing';
import { approveRun, captureInvoice, decideInvoice, proposeRun, releaseRun, saveSupplier, verifyBank } from '@/server/domain/payables';
import { createSale, recordReceipt, saveCustomer } from '@/server/domain/receivables';
import { saveContract } from '@/server/domain/contracts';
import { readByRules } from '@/server/domain/extract';
import { upload } from '@/server/domain/mail';
import { portal } from '@/server/domain/portal';
import { trail } from '@/server/domain/trail';
import { addFile, commitMigration, createProject, headings, rehearse, saveMapping } from '@/server/domain/migration';
import { reconcile } from '@/server/domain/banking';
import { vatReturn } from '@/server/domain/tax';
import { customerPosition, supplierPosition } from '@/server/assistant/tools';
import { run } from '@/server/reports';
import { paper } from '@/lib/pdf';
import { cash } from '@/lib/currency';

const PEOPLE = ['assistant', 'accountant', 'manager', 'director', 'ceo', 'holder', 'staff', 'auditor', 'practice', 'system'];
async function abroad(w: World, rates: Record<string, number> = { USD: 1.25, EUR: 1.2 }): Promise<void> {
  await saveCurrencies(w.as('manager'), Object.keys(rates));
  for (const who of PEOPLE) w.as(who).org.settings.currencies = Object.keys(rates).sort();
  for (const [currency, rate] of Object.entries(rates)) await saveRate(w.as('assistant'), { currency, day: '2026-10-01', rate });
}
const pixel = async (w: World, more = {}) => { const id = await saveSupplier(w.as('assistant'), { name: 'Pixel Forge GmbH', email: 'billing@pixel.example', termsDays: 7, currency: 'EUR', abroad: 'services', iban: 'DE89370400440532013000', bic: 'COBADEFF', defaultAccountId: w.acc('7100'), ...more }); await verifyBank(w.as('manager'), id, 'Called'); return id; };
const row = async (w: Pick<World, 'db'>, table: string, id: string) => (await w.db.q(`select * from ${table} where id = $1`, [id]))[0];
const fine = async (w: World) => expect(await invariants(w)).toEqual({ ok: true, why: [] });
/** A bill as a supplier abroad would send it. */
const theirs = (ref: string, o: { currency?: string; net?: number; note?: string } = {}) => { const cur = o.currency ?? 'EUR', net = o.net ?? 600_00; return paper({ title: 'Invoice', from: { name: 'Pixel Forge GmbH', lines: ['Hafenstrasse 4, Hamburg'] }, to: { name: 'Test Ltd', lines: ['1 High Street, York'] }, meta: [['Invoice number', ref], ['Invoice date', '9 October 2026']],
  columns: [{ label: 'Description', w: 245 }, { label: 'Quantity', w: 55, right: true }, { label: 'Unit price', w: 75, right: true }, { label: 'VAT', w: 50, right: true }, { label: 'Net', w: 74, right: true }], rows: [['Design work', '1', cash(net, cur), '0%', cash(net, cur)]], totals: [['Net total', cash(net, cur)], ['VAT', cash(0, cur)], ['Total due', cash(net, cur)]], ...(o.note ? { notes: [o.note] } : {}) } as Parameters<typeof paper>[0]); };

describe('asking and ordering in another currency', () => {
  let w: World, away: string;
  beforeEach(async () => { w = await world(); await abroad(w); away = await pixel(w); });

  it('budgets in pounds, orders in euros, and matches the bill in euros even after the rate has moved', async () => {
    const r = await createRequisition(w.as('staff'), { title: 'Icons', departmentId: w.dept('IT'), supplierId: away, currency: 'EUR', lines: [{ description: 'Icon set', qty: 10, unitPrice: 60_00, taxCode: 'V', accountId: w.acc('7100') }] });
    expect(await row(w, 'requisitions', r.id)).toMatchObject({ currency: 'EUR', rate: 1.2 });
    const d = await decideRequisition(w.as('holder'), r.id, true), [l] = await w.db.q('select * from po_lines where po_id = $1', [d.poId]);
    expect(l).toMatchObject({ unit_price: 50_00, fx_unit_price: 60_00 });
    const [m] = await w.db.q("select body from messages where kind = 'purchase_order' and entity_id = $1", [d.poId]); expect(m.body).toContain('10 x Icon set at €60.00 each'); expect(m.body).toContain('Total €600.00 excluding VAT.');
    await goodsIn(w.as('staff'), d.poId!, [{ poLineId: l.id, qty: 10 }]);
    expect((await w.db.q("select sum(l.credit - l.debit) as n from journal_lines l join accounts a on a.id = l.account_id where a.control = 'grni'"))[0].n).toBe(500_00); await fine(w);
    await saveRate(w.as('assistant'), { currency: 'EUR', day: '2026-10-08', rate: 1.15 });
    const b = await captureInvoice(w.as('assistant'), { supplierId: away, supplierRef: 'PF-1', invoiceDate: '2026-10-09', currency: 'EUR', poNumber: d.poNumber, lines: [{ description: 'Icon set', qty: 10, unitPrice: 60_00, taxCode: 'V' }] });
    // €600 was £500 when it was ordered and £521.74 when it was billed. The price agreed is the one in euros, so nothing is in the way.
    expect(await row(w, 'ap_invoices', b.id)).toMatchObject({ status: 'posted', fx_gross: 600_00, gross: 521_74 });
    expect((await w.db.q("select coalesce(sum(l.credit - l.debit),0) as n from journal_lines l join accounts a on a.id = l.account_id where a.control = 'grni'"))[0].n).toBe(0); await fine(w);
  });
  it('answers what is owed abroad in its own currency, with the pounds beside it', async () => {
    await captureInvoice(w.as('assistant'), { supplierId: away, supplierRef: 'PF-9', invoiceDate: '2026-10-09', currency: 'EUR', lines: [{ description: 'Icon set', qty: 1, unitPrice: 600_00, taxCode: 'V', accountId: w.acc('7100') }] });
    const owe = await supplierPosition(w.as('manager'), { supplier: 'Pixel Forge GmbH' });
    expect(owe.said).toContain('£500.00 in all'); expect(owe.said).toContain('- PF-9, €600.00 (£500.00), due'); expect(owe.result!.cols.map((x) => x.label)).toContain('In its own currency');
    const shop = await saveCustomer(w.as('assistant'), { name: 'Birch Hotels Inc', termsDays: 30, chase: true, currency: 'USD', abroad: 'services' } as Parameters<typeof saveCustomer>[1]);
    await createSale(w.as('assistant'), { customerId: shop, date: '2026-10-09', currency: 'USD', lines: [{ description: 'Design', qty: 1, unitPrice: 1_000_00, taxCode: 'F', accountId: w.acc('4000') }] });
    const due = await customerPosition(w.as('manager'), { customer: 'Birch Hotels Inc' }); expect(due.said).toContain('owes £800.00'); expect(due.said).toMatch(/US\$1,000\.00 \(£800\.00\)/);
    // Somebody who is only billed in pounds sees nothing new.
    await captureInvoice(w.as('assistant'), { supplierId: w.supplier.clean, supplierRef: 'CL-9', invoiceDate: '2026-10-09', lines: [{ description: 'Cleaning', qty: 1, unitPrice: 100_00, taxCode: 'S', accountId: w.acc('7100') }] });
    const home = await supplierPosition(w.as('manager'), { supplier: (await row(w, 'suppliers', w.supplier.clean)).name }); expect(home.said).toContain('- CL-9, £120.00, due'); expect(home.result!.cols.map((x) => x.label)).not.toContain('In its own currency');
  });
  it('holds a bill that charges more euros than were agreed, and says so in euros', async () => {
    const r = await createRequisition(w.as('staff'), { title: 'Icons', departmentId: w.dept('IT'), supplierId: away, currency: 'EUR', lines: [{ description: 'Icon set', qty: 10, unitPrice: 60_00, taxCode: 'V', accountId: w.acc('7100') }] }), d = await decideRequisition(w.as('holder'), r.id, true), [l] = await w.db.q('select id from po_lines where po_id = $1', [d.poId]);
    await goodsIn(w.as('staff'), d.poId!, [{ poLineId: l.id, qty: 10 }]);
    const b = await captureInvoice(w.as('assistant'), { supplierId: away, supplierRef: 'PF-2', invoiceDate: '2026-10-09', currency: 'EUR', poNumber: d.poNumber, lines: [{ description: 'Icon set', qty: 10, unitPrice: 75_00, taxCode: 'V' }] }), i = await row(w, 'ap_invoices', b.id);
    expect(i.status).toBe('on_hold'); expect(i.hold_reason).toMatch(/€75\.00/); expect(i.hold_reason).toMatch(/€60\.00/); expect(i.hold_reason).not.toContain('£'); await fine(w);
  });
  it('knows an agreed charge in the contract\'s own currency, whatever the rate does', async () => {
    const id = await saveContract(w.as('accountant'), { title: 'Icon service', supplierId: away, departmentId: w.dept('IT'), start: '2026-04-01', end: '2027-03-31', noticeDays: 30, autoRenews: true, currency: 'EUR', annualValue: 1_200_00 });
    expect(await row(w, 'contracts', id)).toMatchObject({ currency: 'EUR', annual_value: 1_000_00, fx_annual_value: 1_200_00 });
    await saveRate(w.as('assistant'), { currency: 'EUR', day: '2026-10-08', rate: 1.05 });
    const b = await captureInvoice(w.as('assistant'), { supplierId: away, supplierRef: 'PF-3', invoiceDate: '2026-10-09', currency: 'EUR', departmentId: w.dept('IT'), lines: [{ description: 'Icon service, October', qty: 1, unitPrice: 100_00, taxCode: 'V', accountId: w.acc('7100') }] });
    expect(await row(w, 'ap_invoices', b.id)).toMatchObject({ status: 'posted', gross: 95_24 }); await fine(w);
  });
});

describe('bills that arrive in another currency', () => {
  let w: World;
  beforeEach(async () => { w = await world(); });

  it('reads a bill in euros and enters it with the reverse charge', async () => {
    await abroad(w); await pixel(w);
    const [r] = await upload(w.as('assistant'), [{ name: 'PF-10.pdf', bytes: theirs('PF-10') }]); expect(r.said).toContain('read and entered as PIN-');
    expect(await row(w, 'ap_invoices', r.invoiceId!)).toMatchObject({ currency: 'EUR', rate: 1.2, fx_gross: 600_00, gross: 500_00 });
    expect((await w.db.q('select tax_code from ap_invoice_lines where invoice_id = $1', [r.invoiceId]))[0].tax_code).toBe('V');
  });
  it('sees which currency a paper is in, and that a plain dollar sign isn\'t enough by itself', () => {
    const read = (text: string) => readByRules(text).currency;
    expect(read('Invoice\nTotal due  €600.00')).toBe('EUR'); expect(read('Invoice\nTotal due  US$600.00')).toBe('USD'); expect(read('Invoice\nTotal due  $600.00')).toBe('$');
    expect(read('Invoice\nAll amounts are in CHF\nTotal due  600.00')).toBe('CHF'); expect(read('Invoice\nTotal due  £600.00')).toBe('GBP');
  });
  it('waits for the currency or its rate, then enters the bill by itself', async () => {
    await pixel(w, { currency: 'GBP' });
    const [r] = await upload(w.as('assistant'), [{ name: 'PF-11.pdf', bytes: theirs('PF-11') }]); expect(r.invoiceId).toBeNull(); expect(r.said).toContain('It is in euros, which aren\'t switched on. Add them under Exchange rates first.');
    const waiting = () => w.db.q("select 1 from tasks where kind = 'review_document' and status = 'open'"); expect(await waiting()).toHaveLength(1);
    await saveCurrencies(w.as('manager'), ['EUR']); for (const who of PEOPLE) w.as(who).org.settings.currencies = ['EUR'];
    expect(await waiting()).toHaveLength(1); expect(await w.db.q('select 1 from ap_invoices')).toHaveLength(0);
    // Nobody has to go back to it. Typing the rate is enough.
    expect(await saveRate(w.as('assistant'), { currency: 'EUR', day: '2026-10-01', rate: 1.2 })).toBe(1);
    expect(await waiting()).toHaveLength(0); expect((await w.db.q('select supplier_ref, currency, gross from ap_invoices'))).toEqual([{ supplier_ref: 'PF-11', currency: 'EUR', gross: 500_00 }]); await fine(w);
  });
  it('takes the currency Claude read from a photo, and the VAT in pounds that has to be printed with it', async () => {
    await abroad(w); const f = await fakeClaude();
    try {
      f.script = [say(JSON.stringify({ kind: 'invoice', supplierName: 'Northlight Displays Ltd', vatNumber: 'GB 987 6543 21', ref: 'ND-90', date: '2026-10-09', due: null, poNumber: null, creditsRef: null, lines: [{ description: '27 inch monitor', quantity: '1', unitPrice: '1000.00', net: '1000.00', vatPercent: '20' }], net: '1000.00', vat: '200.00', gross: '1200.00', currency: 'USD', vatInPounds: '158.73' }))];
      const [r] = await upload(withAi(w.as('assistant')), [{ name: 'photo.png', bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 9]) }]);
      expect(await row(w, 'ap_invoices', r.invoiceId!)).toMatchObject({ currency: 'USD', fx_gross: 1_200_00, net: 800_00, vat: 158_73 });
    } finally { await f.stop(); }
  });
});

describe('what other people see', () => {
  it('shows a supplier their own currency, and an auditor both', async () => {
    const w = await world(); await abroad(w); const away = await pixel(w);
    const b = await captureInvoice(w.as('assistant'), { supplierId: away, supplierRef: 'PF-1', invoiceDate: '2026-10-05', currency: 'EUR', departmentId: w.dept('IT'), lines: [{ description: 'Design work', qty: 1, unitPrice: 600_00, taxCode: 'V', accountId: w.acc('7100') }] });
    if ((await row(w, 'ap_invoices', b.id)).status === 'approval') await decideInvoice(w.as('manager'), b.id, true);
    const them: Ctx = { ...w.as('assistant'), role: 'supplier', supplierId: away }, before = await portal(them);
    expect(before.open).toMatchObject([{ ref: 'PF-1', gross: 600_00, currency: 'EUR' }]); expect(before.due).toBe('€600.00');
    const run = await proposeRun(w.as('assistant'), '2026-10-14', w.bank, '2026-10-14', 'EUR'); await approveRun(w.as('manager'), run.id); await releaseRun(w.as('assistant'), run.id, { [away]: 510_00 });
    const t = await trail(w.as('auditor'), 'ap_invoice', b.id);
    expect(t.slips.filter((s) => s.amount !== null).map((s) => [s.stage, s.amount, s.own])).toEqual(expect.arrayContaining([['invoice', 500_00, '€600.00'], ['payment', 510_00, '€600.00']]));
    expect(JSON.stringify(t.slips)).toContain('£10.00 lost because the exchange rate moved');
  });
  it('lists what is owed and held in other currencies, and what the rates gained and lost', async () => {
    const w = await world(); await abroad(w); const id = await saveCustomer(w.as('assistant'), { name: 'Lakeside Inc', termsDays: 30, chase: false, currency: 'USD', abroad: 'services' });
    const sell = (n: number) => createSale(w.as('assistant'), { customerId: id, date: '2026-10-05', currency: 'USD', lines: [{ description: 'Design work', qty: 1, unitPrice: n, taxCode: 'F', accountId: w.acc('4000') }] });
    const s = await sell(1_000_00); await sell(500_00); await recordReceipt(w.as('assistant'), { customerId: id, date: '2026-10-09', amount: 1_000_00, currency: 'USD', banked: 812_00, bankAccountId: w.bank, reference: s.number });
    const { result: held } = await run(w.as('manager'), 'other-currencies', { at: '2026-10-14' }); expect(held.rows.map((r) => r.cells)).toMatchObject([{ what: 'Owed by customers, on 1 document', own: 'US$500.00', pounds: 400_00, worth: 400_00, change: 0 }]);
    const { result: gains } = await run(w.as('manager'), 'exchange-gains', { from: '2026-10-01', to: '2026-10-31' }); expect(gains.rows.map((r) => r.cells)).toMatchObject([{ who: 'Lakeside Inc', why: 'Paid', gain: 12_00 }]); expect(gains.headline).toBe('£12.00 was gained because exchange rates moved');
  });
});

describe('registering for VAT later', () => {
  it('accounts for services from abroad that were billed since the registration began', async () => {
    const w = await world({ vat: null }); await abroad(w); const away = await pixel(w);
    const b = await captureInvoice(w.as('assistant'), { supplierId: away, supplierRef: 'PF-1', invoiceDate: '2026-10-05', currency: 'EUR', departmentId: w.dept('IT'), lines: [{ description: 'Design work', qty: 1, unitPrice: 600_00, taxCode: 'V', accountId: w.acc('7100') }] });
    if ((await row(w, 'ap_invoices', b.id)).status === 'approval') await decideInvoice(w.as('manager'), b.id, true);
    await saveOrg(w.as('manager'), { name: 'Test Ltd', vatNumber: 'GB123456789', companyNumber: '', address: '', email: '', vatFrom: '2026-10-01' });
    const c = { ...w.as('manager'), org: await row(w, 'organisations', w.org.id) } as Ctx;
    expect(await vatReturn(c, '2026-10-01', '2026-12-31')).toMatchObject({ box1: 100_00, box4: 100_00, box6: 500_00, box7: 500_00, difference: 0 });
  });
});

describe('moving in with other currencies', () => {
  const TB = 'Code,Name,Debit,Credit,Currency,Balance in currency\n1100,Debtors,800.00,,,\n1200,Current account,5000.00,,,\n1210,Dollar account,1600.00,,USD,2000.00\n2100,Creditors,,500.00,,\n3000,Share capital,,100.00,,\n3200,Reserves,,6800.00,,\n';
  async function mover() {
    const db = await freshDb(), org = await createOrganisation(db, { name: 'Mover Ltd', sector: 'business', yearStartMonth: 4 }, '2026-10-05'), [u] = await db.q("insert into users (email, name, password_hash) values ('m@mover.example','Morgan','none') returning id");
    await addMember(systemCtx(db, org, '2026-10-05'), { name: 'Morgan', email: 'm@mover.example', role: 'finance_manager', approvalLimit: 1_000_000 });
    const c = (await ctxFor(db, org.id, u.id, '2026-10-05'))!, id = await createProject(c, { name: '', source: 'LedgerPro', cutover: '2026-09-30' });
    // A bank account is added first, as it is for one in pounds, and the balance in the old books is matched to it.
    await saveCurrencies(c, ['USD']); const bank = await saveBank(c, null, { name: 'Dollar account', sortCode: '', accountNumber: '', currency: 'USD' }), [{ code }] = await db.q('select a.code from bank_accounts b join accounts a on a.id = b.account_id where b.id = $1', [bank]);
    await addFile(c, id, 'trial_balance', 'tb.csv', TB); await addFile(c, id, 'suppliers', 'suppliers.csv', 'Name,Currency,Abroad,IBAN,BIC\nPixel Forge GmbH,EUR,services,DE89370400440532013000,COBADEFF');
    await addFile(c, id, 'customers', 'customers.csv', 'Name\nLakeside Inc');
    await addFile(c, id, 'open_ap', 'ap.csv', 'Supplier,Reference,Date,Amount,Type,Currency,Amount in currency\nPixel Forge GmbH,PF-1,01/09/2026,500.00,invoice,EUR,600.00');
    await addFile(c, id, 'open_ar', 'ar.csv', 'Customer,Reference,Date,Amount,Type,Currency,Amount in currency\nLakeside Inc,S-9,01/09/2026,800.00,invoice,USD,1000.00');
    await saveMapping(c, id, { '3200': '3100', '1210': code });
    return { db, c, id, again: async () => (await ctxFor(db, org.id, u.id, '2026-10-05'))! };
  }
  it('brings each document with its own amount, and opens a dollar account in dollars', async () => {
    const { db, c, id, again } = await mover(), known = await rehearse(c, id);
    expect(known.checks.filter((k) => k.state === 'fail')).toEqual([]); expect(known.checks.find((k) => k.key === 'currencies')?.state).not.toBe('fail');
    expect((await commitMigration(c, id)).passed).toBe(true); const now = await again(); expect(now.org.settings.currencies).toEqual(['EUR', 'USD']);
    expect((await db.q('select supplier_ref, currency, rate, gross, fx_gross from ap_invoices'))).toEqual([{ supplier_ref: 'PF-1', currency: 'EUR', rate: 1.2, gross: 500_00, fx_gross: 600_00 }]);
    expect((await db.q('select currency, rate, gross, fx_gross from ar_invoices'))).toEqual([{ currency: 'USD', rate: 1.25, gross: 800_00, fx_gross: 1_000_00 }]);
    expect((await db.q('select currency, abroad, bank_iban from suppliers'))).toEqual([{ currency: 'EUR', abroad: 'services', bank_iban: 'DE89370400440532013000' }]); expect((await db.q('select currency from customers'))[0].currency).toBe('USD');
    const [b] = await db.q("select id, currency, opening_balance from bank_accounts where currency <> 'GBP'"); expect(b).toMatchObject({ currency: 'USD', opening_balance: 2_000_00 });
    expect(await reconcile(now, b.id, '2026-10-05')).toMatchObject({ ledger: 2_000_00, difference: 0 });
    expect(await invariants({ as: () => now } as unknown as World)).toEqual({ ok: true, why: [] });
    // Paid at October's rate, it settles all of what came across.
    await saveRate(now, { currency: 'USD', day: '2026-10-01', rate: 1.28 }); const [k] = await db.q('select id from customers');
    await recordReceipt(now, { customerId: k.id, date: '2026-10-05', amount: 1_000_00, bankAccountId: b.id }); expect((await db.q('select status from ar_invoices'))[0].status).toBe('paid');
    expect(await invariants({ as: () => now } as unknown as World)).toEqual({ ok: true, why: [] });
  });
  it('says what is missing when an amount in its own currency was left out', async () => {
    const { c, id } = await mover();
    await addFile(c, id, 'open_ap', 'ap.csv', 'Supplier,Reference,Date,Amount,Type,Currency\nPixel Forge GmbH,PF-1,01/09/2026,500.00,invoice,EUR');
    const r = await rehearse(c, id); expect(r.passed).toBe(false); expect(JSON.stringify(r.checks)).toContain('is not an amount in euros');
  });
  it('offers the extra columns only to somebody who uses other currencies', () => {
    expect(headings('open_ap')).toEqual(['supplier', 'reference', 'date', 'due_date', 'amount', 'type']); expect(headings('open_ap', true)).toEqual(['supplier', 'reference', 'date', 'due_date', 'amount', 'type', 'currency', 'amount_in_currency']);
    expect(headings('trial_balance', true)).toEqual(['code', 'name', 'debit', 'credit', 'currency', 'balance_in_currency']);
  });
});
