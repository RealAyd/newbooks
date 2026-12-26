import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type World, invariants, world } from './world';
import { settings, standIns } from './stand-in';
import { saveBank } from '@/server/org';
import { closingRate, linesInPounds, ratesFrom, readRatesFile, rateFor, revaluationDue, revalue, saveCurrencies, saveRate, tendRates } from '@/server/domain/currencies';
import { monthlyRates, publishedOn, readRates } from '@/server/connect/hmrc-rates';
import { practiceRate, ratesFile } from '@/server/connect/practice/hmrc-rates';
import { allocate, createSale, openPurchases, openSales, recordReceipt, saveCustomer, undoReceipt } from '@/server/domain/receivables';
import { approveRun, captureInvoice, decideInvoice, eligibility, payList, proposeRun, releaseRun, saveSupplier, tookInstead, verifyBank } from '@/server/domain/payables';
import { codeLine, importStatement, readStatement, receiveAbroad, reconcile, unmatch } from '@/server/domain/banking';
import { closeChecks, closePeriod } from '@/server/domain/close';
import type { Period } from '@/server/domain/ledger';
import { enterImportVat, vatReturn } from '@/server/domain/tax';
import { amountIn, cash, fromPounds, partOf, rateFrom, rateText, shares, signIs, toPounds, totals } from '@/lib/currency';
import { sum } from '@/lib/money';

/** Switches currencies on for everybody, with rates that are easy to check by hand: $1.25 and €1.20 to the pound. */
export async function abroad(w: World, rates: Record<string, number> = { USD: 1.25, EUR: 1.2 }, months = ['2026-10-01']): Promise<void> {
  await saveCurrencies(w.as('manager'), Object.keys(rates));
  for (const who of ['assistant', 'accountant', 'manager', 'director', 'ceo', 'holder', 'staff', 'auditor', 'practice', 'system']) w.as(who).org.settings.currencies = Object.keys(rates).sort();
  for (const day of months) for (const [currency, rate] of Object.entries(rates)) await saveRate(w.as('assistant'), { currency, day, rate });
}
/** What an entry did to each account, in the order it was written. */
const entry = async (w: World, journal: string | null): Promise<[string, number][]> => (await w.db.q('select a.code, l.debit - l.credit as n from journal_lines l join accounts a on a.id = l.account_id where l.journal_id = $1 order by l.line_no', [journal])).map((l) => [l.code, l.n]);
const row = async (w: World, table: string, id: string) => (await w.db.q(`select * from ${table} where id = $1`, [id]))[0];
const fine = async (w: World) => expect(await invariants(w)).toEqual({ ok: true, why: [] });
const line = (qty: number, unitPrice: number, taxCode: string, accountId: string, description = 'Design work') => ({ description, qty, unitPrice, taxCode, accountId });

describe('amounts in another currency', () => {
  it('writes and reads them with their own sign or code', () => {
    expect([cash(123_456, 'USD'), cash(-5, 'EUR'), cash(1_200_00, 'JPY'), cash(99_900, 'AED'), cash(5_00), cash(123_456, 'USD', { symbol: false })]).toEqual(['US$1,234.56', '-€0.05', '¥1,200', 'AED 999.00', '£5.00', '1,234.56']);
    expect([amountIn('US$1,234.56', 'USD'), amountIn('$12', 'USD'), amountIn('EUR 12.50', 'EUR'), amountIn('12.5', 'EUR'), amountIn('£12.50', 'EUR'), amountIn('$12', 'EUR')]).toEqual([123_456, 1_200, 1_250, 1_250, null, null]);
    expect(['$', 'US$', '€', 'aud', 'AU$'].map(signIs)).toEqual(['$', 'USD', 'EUR', 'AUD', 'AUD']);
    expect(totals([{ currency: 'USD', n: 5_00 }, { currency: 'GBP', n: 1_00 }, { currency: 'EUR', n: 2_00 }, { currency: 'USD', n: 1 }], (x) => x.n)).toBe('£1.00, €2.00 and US$5.01');
  });
  it('turns them into pounds to the penny, and back', () => {
    expect([toPounds(100_00, 1.25), toPounds(1, 1.25), toPounds(-100_01, 1.2), fromPounds(80_00, 1.25)]).toEqual([80_00, 1, -83_34, 100_00]);
    expect([rateFrom(125_00, 100_00), rateText(1.2), rateText(1.234567), rateText(205)]).toEqual([1.25, '1.20', '1.234567', '205.00']);
    expect(shares([1, 1, 1], 100)).toEqual([33, 34, 33]);
    // Three thirds of a document worth a penny less than divides equally. The last part takes what is left.
    const d = { total: 100, inOwn: 300 }; let paid = 0; const parts = [100, 100, 100].map((n, i) => { const p = partOf({ ...d, paid, paidInOwn: i * 100 }, n); paid += p; return p; });
    expect([parts, paid]).toEqual([[33, 34, 33], 100]);
  });
  it('shares what a document is worth over its lines so that they add up', () => {
    const got = linesInPounds([{ net: 33_33, vat: 6_67 }, { net: 33_33, vat: 6_67 }, { net: 33_34, vat: 6_66 }], 1.25);
    expect([sum(got, (l) => l.net), sum(got, (l) => l.vat)]).toEqual([80_00, 16_00]);
    // A UK supplier who bills in dollars says what the VAT is in pounds, and that is the figure they told HMRC.
    expect(sum(linesInPounds([{ net: 100_00, vat: 20_00 }], 1.25, 15_87), (l) => l.vat)).toBe(15_87);
  });
});

describe('exchange rates', () => {
  let w: World, near: Awaited<ReturnType<typeof standIns>>, back: () => void;
  beforeAll(async () => { near = await standIns({ hmrc_rates: {} as any }, '2026-10-14'); back = settings({ NEWBOOKS_STAND_IN: near.url }); });
  afterAll(async () => { back(); await near.close(); });
  beforeEach(async () => { w = await world(); });

  it('reads HMRC\'s file, whichever way round its days are written', () => {
    const got = readRates(ratesFile('2026-10-01', ['EUR', 'USD']));
    expect(got).toEqual([{ currency: 'EUR', from: '2026-10-01', to: '2026-10-31', rate: practiceRate('EUR', '2026-10-01') }, { currency: 'USD', from: '2026-10-01', to: '2026-10-31', rate: practiceRate('USD', '2026-10-01') }]);
    expect(() => readRates('Colour,Size\nRed,4')).toThrow(/HMRC/);
  });
  it('knows when each month is published: the Thursday before the last one of the month before', () => {
    // October 2026 has Thursdays on 1, 8, 15, 22 and 29. November's are 5, 12, 19 and 26.
    expect([publishedOn('2026-11-01'), publishedOn('2026-12-01')]).toEqual(['2026-10-22', '2026-11-19']);
  });
  it('asks HMRC every month without anybody having to', async () => {
    await saveCurrencies(w.as('manager'), ['USD', 'EUR']);
    const task = () => w.db.q("select title, status from tasks where kind = 'need_rates'");
    expect(await task()).toEqual([{ title: 'Add October 2026\'s exchange rates for euros and US dollars', status: 'open' }]);
    await tendRates({ ...w.as('system'), org: w.as('manager').org });
    // Nothing but the month is asked for, and nothing says who is asking.
    expect(near.seen.map((s) => `${s.method} ${s.path}`)).toEqual(['2026-10', '2026-9', '2026-8'].map((m) => `GET /hmrc_rates/api/files/monthly_csv_${m}.csv`));
    expect((await task())[0].status).toBe('done');
    expect((await ratesFrom(w.as('manager'), '2026-08-01')).map((r) => [r.currency, r.from_day, r.source])).toEqual([['EUR', '2026-10-01', 'hmrc'], ['USD', '2026-10-01', 'hmrc'], ['EUR', '2026-09-01', 'hmrc'], ['USD', '2026-09-01', 'hmrc'], ['EUR', '2026-08-01', 'hmrc'], ['USD', '2026-08-01', 'hmrc']]);
    expect((await rateFor(w.as('manager'), 'USD', '2026-10-31'))!.rate).toBe(practiceRate('USD', '2026-10-01'));
    expect(await monthlyRates(w.as('manager'), '2026-11-01')).toBeNull();
  });
  it('lets somebody type one, but not one that looks upside down', async () => {
    await abroad(w); const c = w.as('assistant');
    await expect(saveRate(c, { currency: 'USD', day: '2026-10-20', rate: 0.8 })).rejects.toThrow('0.80 is a long way from 1.25, the nearest rate for US dollars. Enter how many of them £1 buys.');
    await expect(saveRate(c, { currency: 'CHF', day: '2026-10-20', rate: 1.1 })).rejects.toThrow(/doesn't use Swiss francs yet/);
    await expect(saveRate(w.as('staff'), { currency: 'USD', day: '2026-10-20', rate: 1.3 })).rejects.toThrow(/role/);
    await saveRate(c, { currency: 'USD', day: '2026-10-20', rate: 1.3 });
    expect([(await rateFor(c, 'USD', '2026-10-19'))!.rate, (await rateFor(c, 'USD', '2026-10-20'))!.rate, (await rateFor(c, 'USD', '2026-10-31'))!.rate, await rateFor(c, 'USD', '2026-11-01')]).toEqual([1.25, 1.3, 1.3, null]);
    expect((await w.db.q("select summary from audit_log where action = 'rate' order by id desc limit 1"))[0].summary).toBe('£1 = 1.30 USD from 20 Oct 2026');
  });
  it('never puts HMRC\'s rate in place of one that somebody typed for the same day', async () => {
    await abroad(w); const got = await readRatesFile(w.as('assistant'), ratesFile('2026-10-01', ['EUR', 'USD', 'CHF']));
    expect([got.months, got.added]).toEqual([['October 2026'], 1]);
    expect(await rateFor(w.as('assistant'), 'USD', '2026-10-05')).toMatchObject({ rate: 1.25, source: 'typed' });
    expect((await readRatesFile(w.as('assistant'), ratesFile('2026-11-01', ['USD']))).months).toEqual(['November 2026']);
  });
  it('keeps a currency on while something is owed or held in it', async () => {
    await abroad(w); const c = w.as('manager');
    await createSale(c, { customerId: w.customer.harbour, date: '2026-10-05', currency: 'USD', lines: [line(1, 100_00, 'O', w.acc('4000'))] });
    await expect(saveCurrencies(c, ['EUR'])).rejects.toThrow('There are still invoices to collect in US dollars, so it has to stay on.');
    expect(await saveCurrencies(c, ['USD'])).toEqual(['USD']);
    await expect(saveCurrencies(w.as('assistant'), [])).rejects.toThrow(/role/); await expect(saveCurrencies(c, ['XXX'])).rejects.toThrow(/from the list/);
  });
});

describe('selling in another currency', () => {
  let w: World;
  beforeEach(async () => { w = await world(); await abroad(w); });
  const sell = (o: Partial<Parameters<typeof createSale>[1]> = {}) => createSale(w.as('assistant'), { customerId: w.customer.harbour, date: '2026-10-05', currency: 'USD', lines: [line(1, 1_000_00, 'S', w.acc('4000'))], ...o });

  it('keeps the invoice in dollars and the books in pounds', async () => {
    const s = await sell(), i = await row(w, 'ar_invoices', s.id);
    expect(i).toMatchObject({ currency: 'USD', rate: 1.25, fx_net: 1_000_00, fx_vat: 200_00, fx_gross: 1_200_00, fx_paid: 0, net: 800_00, vat: 160_00, gross: 960_00 });
    expect(await entry(w, i.journal_id)).toEqual(expect.arrayContaining([['1100', 960_00], ['4000', -800_00], ['2200', -160_00]]));
    expect((await w.db.q("select summary from audit_log where entity_id = $1 and action = 'created'", [s.id]))[0].summary).toBe(`${s.number} created for Harbour Hotels Ltd, US$1,200.00, worth £960.00 at 1.25 to the pound`);
    // VAT is always in pounds.
    expect(await vatReturn(w.as('manager'), '2026-10-01', '2026-10-14')).toMatchObject({ box1: 160_00, box6: 800_00, difference: 0 });
    expect(await openSales(w.as('manager'), '2026-10-14')).toMatchObject([{ currency: 'USD', left: 1_200_00, outstanding: 960_00 }]);
    await fine(w);
  });
  it('refuses a currency that is off, a month with no rate, and money in another currency', async () => {
    await expect(sell({ currency: 'CHF' })).rejects.toThrow(/doesn't use Swiss francs yet/);
    await expect(sell({ date: '2026-09-30' })).rejects.toThrow('There is no exchange rate for US dollars in September 2026 yet. Add it under Exchange rates, or enter one here.');
    expect((await row(w, 'ar_invoices', (await sell({ date: '2026-09-30', rate: 1.3 })).id)).rate).toBe(1.3);
    const s = await sell(), r = await recordReceipt(w.as('assistant'), { customerId: w.customer.harbour, date: '2026-10-10', amount: 960_00, bankAccountId: w.bank, allocate: [] });
    await expect(allocate(w.as('assistant'), r.id, [{ invoiceId: s.id, amount: 960_00 }])).rejects.toThrow(`${s.number} is in USD and ${r.number} is in GBP, so one can't settle the other.`);
  });
  it('posts what the rate cost or gained when the customer pays into an account in pounds', async () => {
    const s = await sell();
    // US$1,200 was worth £960 on the invoice's day, and the bank paid in £980 for it.
    const r = await recordReceipt(w.as('assistant'), { customerId: w.customer.harbour, date: '2026-10-12', amount: 1_200_00, currency: 'USD', banked: 980_00, bankAccountId: w.bank, reference: s.number });
    expect(r.allocated).toBe(1_200_00);
    expect(await row(w, 'ar_invoices', s.id)).toMatchObject({ status: 'paid', paid: 960_00, fx_paid: 1_200_00 });
    expect(await entry(w, r.journalId)).toEqual([['1200', 980_00], ['1100', -980_00]]);
    const [x] = await w.db.q("select id from journals where source = 'exchange'"); expect(await entry(w, x.id)).toEqual(expect.arrayContaining([['1100', 20_00], ['7520', -20_00]]));
    await fine(w);
    // Undoing the receipt takes the gain back out as well.
    await undoReceipt(w.as('assistant'), r.id, { reason: 'The bank returned it' });
    expect(await row(w, 'ar_invoices', s.id)).toMatchObject({ status: 'issued', paid: 0, fx_paid: 0 });
    expect((await w.db.q("select coalesce(sum(l.debit - l.credit),0) as n from journal_lines l join journals j on j.id = l.journal_id join accounts a on a.id = l.account_id where a.code = '7520' and j.status = 'posted'"))[0].n).toBe(0);
    await fine(w);
  });
  it('settles an invoice in parts without leaving a penny behind', async () => {
    const s = await sell({ lines: [line(1, 100_00, 'O', w.acc('4000'))], date: '2026-10-05', rate: 1.23 });
    for (const [amount, banked] of [[33_33, 27_00], [33_33, 27_10], [33_34, 27_05]]) await recordReceipt(w.as('assistant'), { customerId: w.customer.harbour, date: '2026-10-12', amount, currency: 'USD', banked, bankAccountId: w.bank, reference: s.number });
    const i = await row(w, 'ar_invoices', s.id); expect(i).toMatchObject({ status: 'paid', fx_paid: 100_00 }); expect(i.paid).toBe(i.gross);
    await fine(w);
  });
  it('takes a credit note back at the invoice\'s own rate', async () => {
    const s = await sell(); await saveRate(w.as('assistant'), { currency: 'USD', day: '2026-10-08', rate: 1.35 });
    const cn = await sell({ kind: 'credit_note', creditsInvoiceId: s.id, date: '2026-10-10' });
    expect(await row(w, 'ar_invoices', cn.id)).toMatchObject({ rate: 1.25, gross: 960_00, fx_gross: 1_200_00 });
    await expect(sell({ kind: 'credit_note', creditsInvoiceId: s.id, date: '2026-10-10', currency: 'EUR' })).rejects.toThrow(/is in USD, so its credit note has to be too/);
    await expect(sell({ kind: 'credit_note', creditsInvoiceId: s.id, date: '2026-10-10' })).rejects.toThrow('Credit notes can\'t come to more than the invoice, which was US$1,200.00 with US$1,200.00 already credited.');
    expect(await openSales(w.as('manager'), '2026-10-14')).toEqual([]); await fine(w);
  });
  it('gives a customer abroad their own currency, and services to a business abroad no UK VAT', async () => {
    const id = await saveCustomer(w.as('assistant'), { name: 'Lakeside Inc', email: 'pay@lakeside.example', termsDays: 30, chase: true, currency: 'USD', abroad: 'services' });
    expect(await row(w, 'customers', id)).toMatchObject({ currency: 'USD', abroad: 'services' });
    await sell({ customerId: id, lines: [line(1, 500_00, 'F', w.acc('4000'))] });
    expect(await vatReturn(w.as('manager'), '2026-10-01', '2026-10-14')).toMatchObject({ box1: 0, box6: 400_00 });
    await expect(sell({ customerId: id, lines: [line(1, 500_00, 'V', w.acc('4000'))] })).rejects.toThrow(/for things you buy/);
  });
});

describe('buying in another currency', () => {
  let w: World, away: string;
  beforeEach(async () => {
    w = await world(); await abroad(w);
    away = await saveSupplier(w.as('assistant'), { name: 'Pixel Forge GmbH', email: 'billing@pixel.example', termsDays: 7, currency: 'EUR', abroad: 'services', iban: 'DE89 3704 0044 0532 0130 00', bic: 'COBADEFF' });
    await verifyBank(w.as('manager'), away, 'Called the number on their contract');
  });
  const buy = (o: Partial<Parameters<typeof captureInvoice>[1]> = {}) => captureInvoice(w.as('assistant'), { supplierId: away, supplierRef: 'PF-1', invoiceDate: '2026-10-05', currency: 'EUR', departmentId: w.dept('IT'), lines: [line(1, 600_00, 'V', w.acc('7100'))], ...o });
  /** Approves whatever is waiting, so that a bill is posted. */
  const posted = async (o: Partial<Parameters<typeof captureInvoice>[1]> = {}) => { const b = await buy(o); if ((await row(w, 'ap_invoices', b.id)).status === 'approval') await decideInvoice(w.as('manager'), b.id, true); expect((await row(w, 'ap_invoices', b.id)).status).toBe('posted'); return b; };

  it('accounts for the VAT on a service from abroad on both sides of the return', async () => {
    const b = await posted(), i = await row(w, 'ap_invoices', b.id);
    expect(i).toMatchObject({ currency: 'EUR', rate: 1.2, fx_gross: 600_00, net: 500_00, vat: 0, gross: 500_00 });
    // £500 of service, with £100 owed to HMRC and £100 reclaimed from it.
    const lines = await entry(w, i.journal_id); expect(sum(lines, ([, n]) => n)).toBe(0);
    expect(lines).toEqual(expect.arrayContaining([['7100', 500_00], ['2100', -500_00], ['2200', -100_00], ['2201', 100_00]]));
    expect(await vatReturn(w.as('manager'), '2026-10-01', '2026-10-14')).toMatchObject({ box1: 100_00, box4: 100_00, box5: 0, box6: 500_00, box7: 500_00, difference: 0 });
    await fine(w);
  });
  it('adds that VAT to the cost where it can\'t be reclaimed, and leaves it out when nobody is registered', async () => {
    const u = await world({ vat: null }); await abroad(u);
    const id = await saveSupplier(u.as('assistant'), { name: 'Pixel Forge GmbH', termsDays: 7, currency: 'EUR', abroad: 'services' });
    const b = await captureInvoice(u.as('assistant'), { supplierId: id, supplierRef: 'PF-1', invoiceDate: '2026-10-05', currency: 'EUR', departmentId: u.dept('IT'), lines: [line(1, 600_00, 'V', u.acc('7100'))] });
    expect((await u.db.q('select sum(reverse_vat) as v, sum(reverse_kept) as k from ap_invoice_lines where invoice_id = $1', [b.id]))[0]).toEqual({ v: 0, k: 0 });
    expect(await invariants(u)).toEqual({ ok: true, why: [] });
  });
  it('uses the VAT in pounds that a UK supplier prints on a bill in dollars', async () => {
    const usd = { supplierId: w.supplier.screens, currency: 'USD', supplierRef: 'ND-1', lines: [line(1, 1_000_00, 'S', w.acc('7100'))] };
    await expect(buy({ ...usd, vatInPounds: 16_00 })).rejects.toThrow('VAT of US$200.00 is about £160.00 at 1.25 to the pound, but £16.00 was entered as the VAT in pounds. Check both.');
    expect(await row(w, 'ap_invoices', (await buy({ ...usd, vatInPounds: 158_73 })).id)).toMatchObject({ net: 800_00, vat: 158_73, gross: 958_73, fx_vat: 200_00, fx_gross: 1_200_00 });
  });
  it('spots a bill entered twice, and explains sums that don\'t work in its own currency', async () => {
    await buy();
    await expect(buy({ supplierRef: 'pf 1' })).rejects.toThrow(/already recorded/);
    await expect(buy({ supplierRef: 'PF-2', gross: 700_00 })).rejects.toThrow('The lines and VAT add up to €600.00, but the invoice total is €700.00. Check the amounts.');
    await expect(buy({ supplierRef: 'PF-3', lines: [line(1, 600_00, 'F', w.acc('7100'))] })).rejects.toThrow(/for things you sell/);
  });
  it('pays them in a run of their own, to an IBAN, and posts what the rate did', async () => {
    const b = await posted(), c = w.as('assistant'); await posted({ supplierId: w.supplier.clean, currency: 'GBP', supplierRef: 'BC-9', invoiceDate: '2026-09-01', lines: [line(1, 50_00, 'S', w.acc('7100'))] });
    expect((await eligibility(c, '2026-10-14')).filter((e) => !e.reason).map((e) => [e.supplier_ref, e.currency, e.left])).toEqual(expect.arrayContaining([['PF-1', 'EUR', 600_00], ['BC-9', 'GBP', 60_00]]));
    const run = await proposeRun(c, '2026-10-14', w.bank, '2026-10-14', 'EUR'); expect(run).toMatchObject({ count: 1, total: 600_00, currency: 'EUR' });
    expect((await w.db.q("select detail from tasks where kind = 'approve_run' and entity_id = $1", [run.id]))[0].detail).toContain('1 item, €600.00 (£500.00), to pay on 14 Oct 2026');
    await approveRun(w.as('manager'), run.id);
    expect((await payList(c, run.id)).lines).toEqual([{ supplier_id: away, name: 'Pixel Forge GmbH', sort_code: '', account: '', iban: 'DE89370400440532013000', bic: 'COBADEFF', amount: 600_00, reference: run.number }]);
    // The bank took £510 for the €600 that had been worth £500.
    const out = await releaseRun(c, run.id, { [away]: 510_00 }); expect(out).toMatchObject({ total: 600_00, currency: 'EUR' });
    const p = await row(w, 'payments', out.payments[0]); expect(p).toMatchObject({ amount: 510_00, currency: 'EUR', fx_amount: 600_00 });
    expect(await entry(w, p.journal_id)).toEqual([['2100', 500_00], ['1200', -510_00], ['7520', 10_00]]);
    expect(await row(w, 'ap_invoices', b.id)).toMatchObject({ status: 'paid', paid: 500_00, fx_paid: 600_00 });
    expect((await w.db.q("select body from messages where kind = 'remittance'"))[0].body).toContain('We have paid €600.00 to your account on 14 Oct 2026.');
    await fine(w);
    // The statement says £512.34, so the payment is put right to that.
    await tookInstead(c, p.id, 512_34); const now = await row(w, 'payments', p.id);
    expect(now.amount).toBe(512_34); expect(await entry(w, now.journal_id)).toEqual([['2100', 500_00], ['1200', -512_34], ['7520', 12_34]]); await fine(w);
  });
  it('needs a run for each currency, and an account that can pay it', async () => {
    await posted(); const usd = await saveBank(w.as('manager'), null, { name: 'Dollar account', sortCode: '', accountNumber: '', currency: 'USD' });
    await expect(proposeRun(w.as('assistant'), '2026-10-14', usd, '2026-10-14', 'EUR')).rejects.toThrow('Dollar account holds US dollars, so it can only pay bills in them. Choose another account for euros.');
    await expect(proposeRun(w.as('assistant'), '2026-10-14', w.bank)).rejects.toThrow(/Nothing can be paid by then/);
  });
  it('puts off import VAT from HMRC\'s monthly statement, once', async () => {
    await buy({ supplierRef: 'PF-G', lines: [line(1, 1_200_00, 'I', w.acc('7100'))] });
    const number = await enterImportVat(w.as('accountant'), { month: '2026-10-01', vat: 200_00 });
    expect(await vatReturn(w.as('manager'), '2026-10-01', '2026-10-31')).toMatchObject({ box1: 200_00, box4: 200_00, difference: 0 });
    await expect(enterImportVat(w.as('accountant'), { month: '2026-10-01', vat: 200_00 })).rejects.toThrow(`Import VAT for October 2026 is already in ${number}. Reverse that entry first if it was wrong.`);
    await expect(enterImportVat(w.as('assistant'), { month: '2026-10-01', vat: 200_00 })).rejects.toThrow(/role/); await fine(w);
  });
});

describe('a bank account in another currency', () => {
  let w: World, usd: string, gl: string;
  beforeEach(async () => { w = await world(); await abroad(w); usd = await saveBank(w.as('manager'), null, { name: 'Dollar account', sortCode: '', accountNumber: '', currency: 'USD', iban: 'GB33BUKB20201555555555' }); gl = (await row(w, 'bank_accounts', usd)).account_id; });
  const add = async (bank: string, ...ls: [string, string, number][]) => importStatement(w.as('assistant'), bank, ls.map(([date, description, amount]) => ({ date, description, amount })));
  const txs = () => w.db.q('select * from bank_transactions order by date, amount desc');

  it('reads its statement in its own currency', () => {
    expect(readStatement('Date,Description,Amount\n05/10/2026,Lakeside,"US$1,200.00"\n06/10/2026,Fee,-15.00', 'USD')).toEqual([{ date: '2026-10-05', description: 'Lakeside', amount: 1_200_00 }, { date: '2026-10-06', description: 'Fee', amount: -15_00 }]);
  });
  it('matches money in dollars to an invoice in dollars, and keeps both amounts', async () => {
    const s = await createSale(w.as('assistant'), { customerId: w.customer.harbour, date: '2026-10-01', currency: 'USD', lines: [line(1, 1_000_00, 'O', w.acc('4000'))] });
    await saveRate(w.as('assistant'), { currency: 'USD', day: '2026-10-08', rate: 1.28 });
    expect((await add(usd, ['2026-10-09', `HARBOUR HOTELS ${s.number}`, 1_000_00])).matched).toBe(1);
    // $1,000 was £800 on the invoice and £781.25 when it came.
    const [t] = await txs(); expect(await entry(w, t.journal_id)).toEqual([[expect.any(String), 781_25], ['1100', -781_25]]);
    expect((await w.db.q('select fx_amount from journal_lines where journal_id = $1 and account_id = $2', [t.journal_id, gl]))[0].fx_amount).toBe(1_000_00);
    expect((await w.db.q("select sum(l.debit - l.credit) as n from journal_lines l join accounts a on a.id = l.account_id where a.code = '7520'"))[0].n).toBe(18_75);
    expect(await reconcile(w.as('accountant'), usd, '2026-10-14')).toMatchObject({ ledger: 1_000_00, difference: 0 }); await fine(w);
    await unmatch(w.as('assistant'), t.id, 'Wrong invoice'); expect(await row(w, 'ar_invoices', s.id)).toMatchObject({ status: 'issued', fx_paid: 0, paid: 0 }); await fine(w);
  });
  it('moves money between accounts in different currencies at what each bank says', async () => {
    await add(w.bank, ['2026-10-06', 'TO DOLLAR ACCOUNT', -1_000_00]); await add(usd, ['2026-10-06', 'FROM CURRENT', 1_240_00]);
    const [out] = await w.db.q('select * from bank_transactions where bank_account_id = $1', [w.bank]);
    await codeLine(w.as('assistant'), out.id, { accountId: gl, other: 1_240_00 });
    // The other bank's line needed nobody.
    expect((await txs()).map((t) => t.journal_id)).toEqual([expect.any(String), expect.any(String)]); expect(new Set((await txs()).map((t) => t.journal_id)).size).toBe(1);
    expect(await reconcile(w.as('accountant'), usd, '2026-10-14')).toMatchObject({ ledger: 1_240_00, difference: 0 }); await fine(w);
  });
  it('works out the other end by itself when only one line could be it, and asks when it can\'t', async () => {
    await add(w.bank, ['2026-10-06', 'TO DOLLAR ACCOUNT', -1_000_00]); const [out] = await txs();
    await expect(codeLine(w.as('assistant'), out.id, { accountId: gl })).rejects.toThrow('Enter how much reached Dollar account, in US dollars.');
    await expect(codeLine(w.as('assistant'), out.id, { accountId: gl, other: 1_240_00, remember: 'dollar account' })).rejects.toThrow(/rule/);
    await add(usd, ['2026-10-07', 'FROM CURRENT', 1_240_00]); await codeLine(w.as('assistant'), out.id, { accountId: gl });
    expect((await w.db.q('select sum(fx_amount) as n from journal_lines where account_id = $1', [gl]))[0].n).toBe(1_240_00); await fine(w);
  });
  it('suggests which dollar invoice a payment in pounds settled, and records all of it when somebody says so', async () => {
    const s = await createSale(w.as('assistant'), { customerId: w.customer.harbour, date: '2026-10-01', currency: 'USD', lines: [line(1, 1_000_00, 'O', w.acc('4000'))] });
    await add(w.bank, ['2026-10-09', 'HARBOUR HOTELS', 792_10]); const [t] = await txs();
    expect(t.journal_id).toBeNull(); expect(t.suggestion).toMatchObject({ kind: 'abroad', id: s.id, text: `${s.number} to Harbour Hotels Ltd is for US$1,000.00, which was worth £800.00. If this paid all of it, say so and the difference goes to exchange gains and losses.` });
    expect(await receiveAbroad(w.as('assistant'), t.id, s.id)).toBe(s.number);
    expect(await row(w, 'ar_invoices', s.id)).toMatchObject({ status: 'paid', paid: 800_00 }); await fine(w);
    await expect(receiveAbroad(w.as('assistant'), t.id, s.id)).rejects.toThrow();
  });
  it('puts a foreign payment right by itself when the bank\'s line comes in close to it', async () => {
    const id = await saveSupplier(w.as('assistant'), { name: 'Pixel Forge GmbH', termsDays: 7, currency: 'EUR', abroad: 'services', iban: 'DE89370400440532013000', bic: 'COBADEFF' }); await verifyBank(w.as('manager'), id, 'Called');
    const b = await captureInvoice(w.as('assistant'), { supplierId: id, supplierRef: 'PF-1', invoiceDate: '2026-10-01', currency: 'EUR', departmentId: w.dept('IT'), lines: [line(1, 600_00, 'V', w.acc('7100'))] });
    if ((await row(w, 'ap_invoices', b.id)).status === 'approval') await decideInvoice(w.as('manager'), b.id, true);
    const run = await proposeRun(w.as('assistant'), '2026-10-14', w.bank, '2026-10-14', 'EUR'); await approveRun(w.as('manager'), run.id); const { payments: [p] } = await releaseRun(w.as('assistant'), run.id);
    expect((await row(w, 'payments', p)).amount).toBe(500_00);
    expect((await add(w.bank, ['2026-10-14', 'PIXEL FORGE GMBH', -507_80])).matched).toBe(1);
    const now = await row(w, 'payments', p); expect(now.amount).toBe(507_80); expect(await entry(w, now.journal_id)).toEqual([['2100', 500_00], ['1200', -507_80], ['7520', 7_80]]); await fine(w);
  });
});

describe('month end in other currencies', () => {
  let w: World, period: string, month: Period;
  beforeEach(async () => { w = await world(); await abroad(w); [month] = await w.db.q<Period>("select * from periods where start_date = '2026-10-01'"); period = month.id; });

  it('brings what is owed to the closing rate, and takes it out again the next day', async () => {
    const usd = await saveBank(w.as('manager'), null, { name: 'Dollar account', sortCode: '', accountNumber: '', currency: 'USD' });
    await createSale(w.as('assistant'), { customerId: w.customer.harbour, date: '2026-10-05', currency: 'USD', lines: [line(1, 1_000_00, 'O', w.acc('4000'))] });
    await recordReceipt(w.as('assistant'), { customerId: w.customer.harbour, date: '2026-10-06', amount: 500_00, bankAccountId: usd, allocate: [] });
    w.at('2026-11-03'); const c = w.as('accountant');
    // Until somebody enters a rate for the day, October's own is all there is, and nothing has changed at that.
    expect(await closingRate(c, 'USD', '2026-10-31')).toEqual({ rate: 1.25, how: 'month', from: '2026-10-01' });
    await readRatesFile(c, ratesFile('2026-11-01', ['USD', 'EUR'])); expect(await closingRate(c, 'USD', '2026-10-31')).toMatchObject({ how: 'next', from: '2026-11-01' });
    await saveRate(c, { currency: 'USD', day: '2026-10-31', rate: 1.6, close: true }).catch((e) => expect(e.message).toMatch(/long way/));
    await saveRate(c, { currency: 'USD', day: '2026-10-31', rate: 1.28, close: true }); expect(await closingRate(c, 'USD', '2026-10-31')).toEqual({ rate: 1.28, how: 'day', from: '2026-10-31' });
    // Still owed: $1,000 less the $500 that hasn't been matched to it, so £400 becomes £390.63. The bank's $500 does the same.
    const due = await revaluationDue(c, '2026-10-31'); expect(due.missing).toEqual([]); expect(sum(due.due, (d) => d.amount)).toBe(sum(due.held, (h) => h.change)); expect(sum(due.held, (h) => h.change)).toBeLessThan(0);
    const got = await revalue(c, period); expect(got.numbers).toHaveLength(2); expect(got.change).toBe(sum(due.due, (d) => d.amount));
    expect((await revaluationDue(c, '2026-10-31')).due).toEqual([]); await expect(revalue(c, period)).rejects.toThrow(/already in the books at what it is worth/);
    const on = async (code: string, day: string) => (await w.db.q("select coalesce(sum(l.debit - l.credit),0) as n from journal_lines l join journals j on j.id = l.journal_id join accounts a on a.id = l.account_id where a.code = $1 and j.date <= $2 and j.status = 'posted'", [code, day]))[0].n;
    expect(await on('1101', '2026-10-31')).toBeLessThan(0); expect(await on('1101', '2026-11-01')).toBe(0);
    await fine(w);
  });
  it('is on the list of things to do before a month closes, and in the way of closing it', async () => {
    await createSale(w.as('assistant'), { customerId: w.customer.harbour, date: '2026-10-05', currency: 'USD', lines: [line(1, 1_000_00, 'O', w.acc('4000'))] });
    w.at('2026-11-03'); await saveRate(w.as('accountant'), { currency: 'USD', day: '2026-10-31', rate: 1.2, close: true });
    const said = async () => (await closeChecks(w.as('manager'), month)).find((k) => k.key === 'rates');
    expect(await said()).toMatchObject({ state: 'todo', action: 'revalue', detail: 'A gain of £33.33 has still to be posted, because the rates have moved.' });
    await expect(closePeriod(w.as('manager'), period)).rejects.toThrow(/other currencies at the month end rate/);
    await revalue(w.as('accountant'), period); expect((await said())!.state).toBe('done');
  });
  it('shows nothing about currencies to somebody who has none', async () => {
    const plain = await world(); expect((await closeChecks(plain.as('manager'), (await plain.db.q("select * from periods where start_date = '2026-10-01'"))[0])).some((k) => k.key === 'rates')).toBe(false);
  });
});
