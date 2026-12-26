import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { World, codes, invariants, world } from './world';
import { age, allocate, chaseOverdue, createSale, openSales, recordReceipt, setSaleDispute, writeOff } from '@/server/domain/receivables';
import { cashForecast, codeLine, importStatement, matchTo, readStatement, receiveLine, reconcile } from '@/server/domain/banking';
import { trail } from '@/server/domain/trail';
import { asSystem } from '@/server/context';
import { sum } from '@/lib/money';

describe('receivables and banking', () => {
  let w: World;
  beforeAll(async () => { w = await world(); });
  afterAll(() => w.db.close());
  const ok = async () => expect(await invariants(w)).toEqual({ ok: true, why: [] });
  const sell = (customer: string, date: string, price: number, tax = 'S') => createSale(w.as('assistant'), { customerId: w.customer[customer], date, lines: [{ description: 'Fit-out stage', qty: 1, unitPrice: price, taxCode: tax, accountId: w.acc('4000') }] });
  const get = async (id: string) => (await w.db.q('select * from ar_invoices where id = $1', [id]))[0];
  let a: string, b: string, c: string;

  it('posts a sale and prepares the email', async () => {
    a = (await sell('harbour', '2026-08-20', 100_000)).id; b = (await sell('harbour', '2026-09-01', 250_000)).id; c = (await sell('council', '2026-10-01', 80_000)).id;
    expect(await codes(w, (await get(a)).journal_id)).toEqual({ 1100: 120_000, 2200: -20_000, 4000: -100_000 });
    expect((await w.db.q("select count(*) as n from messages where kind = 'sales_invoice' and status = 'queued'"))[0].n).toBe(3); await ok();
  });
  it('limits credit notes to the invoice they are for', async () => {
    const cr = (p: number) => createSale(w.as('assistant'), { kind: 'credit_note', creditsInvoiceId: b, customerId: w.customer.harbour, date: '2026-10-10', lines: [{ description: 'Allowance', qty: 1, unitPrice: p, taxCode: 'S', accountId: w.acc('4000') }] });
    await cr(50_000); expect((await get(b)).paid).toBe(60_000);
    await expect(cr(250_000)).rejects.toThrow(/can't come to more/); await ok();
  });
  it('recognises who paid from the statement, and asks when it is not sure', async () => {
    const r = await importStatement(w.as('assistant'), w.bank, [
      { date: '2026-10-12', description: 'HARBOUR HOTELS INV-00001', amount: 120_000 },
      { date: '2026-10-13', description: 'FASTER PAYMENT 88213', amount: 96_000 },
      { date: '2026-10-13', description: 'HARBOUR HOTELS', amount: 100_000 },
    ]);
    expect(r).toEqual({ added: 3, skipped: 0, matched: 1, fed: 0, since: null });
    expect((await get(a)).status).toBe('paid');
    const s = await w.db.q('select description, suggestion from bank_transactions where journal_id is null order by description');
    expect(s.map((x) => x.suggestion.kind)).toEqual(['customer', 'customer']);
    expect(s[0].suggestion.text).toContain('INV-00003'); expect(s[1].suggestion.text).toContain('Harbour'); await ok();
  });
  it('allocates what it can and leaves the rest visible', async () => {
    const [t] = await w.db.q("select id from bank_transactions where description = 'HARBOUR HOTELS'");
    await receiveLine(w.as('assistant'), t.id, w.customer.harbour);
    const [r] = await w.db.q('select * from receipts order by number desc limit 1');
    expect(r).toMatchObject({ amount: 100_000, allocated: 0 });
    await expect(allocate(w.as('assistant'), r.id, [{ invoiceId: c, amount: 100 }])).rejects.toThrow(/different customer/);
    await allocate(w.as('assistant'), r.id, [{ invoiceId: b, amount: 100_000 }]);
    expect((await get(b)).paid).toBe(160_000); await ok();
  });
  it('ages by due date and agrees to the ledger at any earlier date', async () => {
    const items = await openSales(w.as('manager'), w.as('manager').today), aged = age(items, w.as('manager').today);
    expect(aged.find((x) => x.party === 'Harbour Hotels Ltd')).toMatchObject({ total: 140_000, buckets: [0, 140_000, 0, 0, 0] });
    for (const d of ['2026-08-31', '2026-09-30', '2026-10-11', '2026-10-12']) { const [{ l }] = await w.db.q("select coalesce(sum(amount),0) as l from ledger_lines where org_id = $1 and control = 'ar' and date <= $2", [w.org.id, d]); expect(sum(await openSales(w.as('manager'), d), (x) => x.outstanding)).toBe(l); }
  });
  it('chases in order and a week apart, and never while disputed', async () => {
    const chase = () => chaseOverdue(asSystem(w.as('manager'))), stages = async () => [(await get(b)).chase_stage, (await get(c)).chase_stage];
    expect(await chase()).toBe(1); expect(await chase()).toBe(0);
    // Two weeks late by now, but they heard from us two days ago.
    w.at('2026-10-16'); expect(await chase()).toBe(0); expect(await stages()).toEqual([1, 0]);
    w.at('2026-10-21'); expect(await chase()).toBe(1); expect(await stages()).toEqual([2, 0]);
    w.at('2026-11-20'); await setSaleDispute(w.as('assistant'), b, true, 'Snagging list open');
    expect(await chase()).toBe(1); // Eastmere only
    // However late it is, the first thing a customer hears is polite.
    expect(await stages()).toEqual([2, 1]); expect((await w.db.q("select body from messages where kind = 'chase' and customer_id = $1", [w.customer.council]))[0].body).toContain('If you have paid in the last few days');
    await setSaleDispute(w.as('assistant'), b, false); expect(await chase()).toBe(1); expect(await stages()).toEqual([3, 1]);
    expect((await w.db.q("select count(*) as n from tasks where kind = 'call_customer' and status = 'open'"))[0].n).toBe(1);
  });
  it('reads both statement layouts and refuses a bad row', () => {
    expect(readStatement('Date,Description,Paid out,Paid in\n01/10/2026,Rent,"1,200.00",\n02/10/2026,Refund,,35.50')).toEqual([{ date: '2026-10-01', description: 'Rent', amount: -120_000 }, { date: '2026-10-02', description: 'Refund', amount: 3_550 }]);
    expect(readStatement('Transaction Date,Details,Amount\n2026-10-01,Fee,-4.20')).toEqual([{ date: '2026-10-01', description: 'Fee', amount: -420 }]);
    expect(() => readStatement('Date,Description,Amount\n13/14/2026,x,1')).toThrow(/Row 2/);
    expect(() => readStatement('When,What\n1,2')).toThrow(/date column/);
  });
  it('codes a line with VAT, remembers a rule, and uses it next time', async () => {
    await importStatement(w.as('assistant'), w.bank, [{ date: '2026-11-03', description: 'CARD TRAINLINE', amount: -6_000 }, { date: '2026-11-04', description: 'MONTHLY ACCOUNT FEE', amount: -850 }]);
    const id = async (d: string) => (await w.db.q('select id from bank_transactions where description = $1 and journal_id is null', [d]))[0].id;
    await codeLine(w.as('assistant'), await id('CARD TRAINLINE'), { accountId: w.acc('7100'), taxCode: 'S' });
    const [j] = await w.db.q("select journal_id from bank_transactions where description = 'CARD TRAINLINE'");
    expect(await codes(w, j.journal_id)).toEqual({ 1200: -6_000, 2201: 1_000, 7100: 5_000 });
    await expect(codeLine(w.as('assistant'), await id('MONTHLY ACCOUNT FEE'), { accountId: w.acc('2100') })).rejects.toThrow(/payables/);
    await codeLine(w.as('assistant'), await id('MONTHLY ACCOUNT FEE'), { accountId: w.acc('7500'), remember: 'ACCOUNT FEE' });
    w.at('2026-12-05');
    expect((await importStatement(w.as('assistant'), w.bank, [{ date: '2026-12-04', description: 'MONTHLY ACCOUNT FEE', amount: -850 }])).matched).toBe(1);
  });
  it('explains every difference between bank and ledger', async () => {
    await recordReceipt(w.as('assistant'), { customerId: w.customer.harbour, date: '2026-12-05', amount: 10_000, bankAccountId: w.bank, reference: 'cheque' });
    const r = await reconcile(w.as('manager'), w.bank, '2026-12-05');
    expect(r.difference).toBe(0); expect(r.notInLedger.map((x) => x.amount)).toEqual([96_000]); expect(r.notAtBank.map((x) => x.amount)).toEqual([10_000]);
    const past = await reconcile(w.as('manager'), w.bank, '2026-10-31'); expect(past.difference).toBe(0);
  });
  it('matches by hand only when the amount is right', async () => {
    const [t] = await w.db.q('select id from bank_transactions where amount = 96000');
    const [wrong] = await w.db.q("select journal_id as id from receipts order by number desc limit 1");
    await expect(matchTo(w.as('assistant'), t.id, wrong.id)).rejects.toThrow(/different amount/);
    await receiveLine(w.as('assistant'), t.id, w.customer.council); expect((await get(c)).status).toBe('paid');
    expect((await reconcile(w.as('manager'), w.bank, '2026-12-05')).notInLedger).toEqual([]); await ok();
  });
  it('matches a transfer between two of our own accounts on both statements, whichever arrives first', async () => {
    const reserve = (await w.db.q("select b.id from bank_accounts b join accounts a on a.id = b.account_id where a.code = '1210'"))[0].id;
    const line = async (text: string) => (await w.db.q('select * from bank_transactions where description = $1', [text]))[0];
    await importStatement(w.as('assistant'), w.bank, [{ date: '2026-10-06', description: 'TO RESERVE ONE', amount: -40_000 }]);
    await codeLine(w.as('assistant'), (await line('TO RESERVE ONE')).id, { accountId: w.acc('1210') });
    await importStatement(w.as('assistant'), reserve, [{ date: '2026-10-07', description: 'FROM CURRENT ONE', amount: 40_000 }, { date: '2026-10-08', description: 'FROM CURRENT TWO', amount: 25_000 }]);
    expect((await line('FROM CURRENT ONE')).journal_id).toBe((await line('TO RESERVE ONE')).journal_id);
    expect((await line('FROM CURRENT TWO')).journal_id).toBeNull();
    await importStatement(w.as('assistant'), w.bank, [{ date: '2026-10-08', description: 'TO RESERVE TWO', amount: -25_000 }]);
    await codeLine(w.as('assistant'), (await line('TO RESERVE TWO')).id, { accountId: w.acc('1210') });
    expect((await line('FROM CURRENT TWO')).journal_id).toBe((await line('TO RESERVE TWO')).journal_id);
    const r = await reconcile(w.as('assistant'), reserve, '2026-10-14');
    expect({ statement: r.statement, ledger: r.ledger, difference: r.difference, waiting: r.notAtBank.length }).toEqual({ statement: 65_000, ledger: 65_000, difference: 0, waiting: 0 });
    expect((await reconcile(w.as('assistant'), w.bank, '2026-10-14')).difference).toBe(0); await ok();
  });
  it('writes off with approval and keeps the ledger in step', async () => {
    await expect(writeOff(w.as('assistant'), b, 'Gone')).rejects.toThrow(/role/);
    await writeOff(w.as('manager'), b, 'Settled for less'); expect((await get(b)).status).toBe('written_off'); await ok();
    const last = (await trail(w.as('auditor'), 'ar_invoice', b)).slips.at(-1)!;
    expect(last).toMatchObject({ stage: 'journal', state: 'done', title: 'Written off', who: 'manager', lines: ['Settled for less'], href: expect.stringMatching(/^\/ledger\/journals\//) }); expect(last.amount).toBe(300_000 - 60_000 - (await w.db.q("select coalesce(sum(amount), 0)::bigint as n from ar_allocations where invoice_id = $1 and receipt_id is not null", [b]))[0].n);
  });
  it('says how much of a payment belongs to each invoice it covers', async () => {
    const at = w.as('assistant').today, one = (await sell('council', at, 10_000)).id, two = (await sell('council', at, 20_000)).id;
    const r = await recordReceipt(w.as('assistant'), { customerId: w.customer.council, date: at, amount: 36_000, bankAccountId: w.bank, reference: 'both', allocate: [{ invoiceId: one, amount: 12_000 }, { invoiceId: two, amount: 24_000 }] });
    const paid = (await trail(w.as('auditor'), 'ar_invoice', one)).slips.find((s) => s.stage === 'payment')!;
    expect(paid).toMatchObject({ amount: 36_000, lines: ['£120.00 of it was for this invoice', 'both'], href: `/receivables/receipts/${r.id}` });
  });
  it('tells entries for the same amount apart by the number quoted, then by name, and never matches somebody else\'s', async () => {
    const o = await world({ name: 'Same Again Ltd' }), a = o.as('assistant'), day = '2026-10-10';
    const sale = async (who: string) => (await createSale(a, { customerId: o.customer[who], date: '2026-10-01', lines: [{ description: 'Retainer', qty: 1, unitPrice: 100_000, taxCode: 'S', accountId: o.acc('4000') }] })).number;
    const one = await sale('harbour'), two = await sale('harbour'), three = await sale('council');
    for (const [who, reference] of [['harbour', one], ['harbour', two], ['council', three]]) await recordReceipt(a, { customerId: o.customer[who], date: day, amount: 120_000, bankAccountId: o.bank, reference });
    const lines = (...text: string[]) => importStatement(a, o.bank, text.map((description) => ({ date: day, description, amount: 120_000 })));
    const got = async () => Object.fromEntries((await o.db.q("select t.description as d, coalesce(j.description, t.suggestion ->> 'text') as said from bank_transactions t left join journals j on j.id = t.journal_id where t.org_id = $1", [o.org.id])).map((r) => [r.d, r.said]));
    // The second of Harbour's two payments, and Eastmere's only one. A line that fits both of Harbour's waits for a person.
    expect((await lines(`BGC RETAINER ${two}`, 'EASTMERE COUNCI REF 88', 'HARBOUR HOTELS')).matched).toBe(3);
    expect(await got()).toEqual({ [`BGC RETAINER ${two}`]: 'Receipt REC-00002 from Harbour Hotels Ltd', 'EASTMERE COUNCI REF 88': 'Receipt REC-00003 from Eastmere Council', 'HARBOUR HOTELS': 'Receipt REC-00001 from Harbour Hotels Ltd' });
    // One entry has the right amount, but it is Harbour's and the bank names Eastmere.
    await recordReceipt(a, { customerId: o.customer.harbour, date: day, amount: 50_000, bankAccountId: o.bank });
    expect((await importStatement(a, o.bank, [{ date: day, description: 'EASTMERE COUNCIL', amount: 50_000 }])).matched).toBe(0);
    expect((await got())['EASTMERE COUNCIL']).toBe('JNL-00007, Receipt REC-00004 from Harbour Hotels Ltd, is for this amount, but the bank names someone else.');
    expect((await importStatement(a, o.bank, [{ date: day, description: 'HARBOUR HOTELS LTD BGC', amount: 50_000 }])).matched).toBe(1);
  });
  it('takes a number for what it is, and leaves evidence that disagrees to a person', async () => {
    const o = await world({ name: 'Old Numbers Ltd' }), a = o.as('assistant'), day = '2026-10-10';
    // Invoices brought from another system keep its numbers, which can be short or start like each other.
    const sale = async (who: string, number: string, price: number) => { const s = await createSale(a, { customerId: o.customer[who], date: '2026-10-01', lines: [{ description: 'Retainer', qty: 1, unitPrice: price, taxCode: 'Z', accountId: o.acc('4000') }] }); await o.db.q('update ar_invoices set number = $2 where id = $1', [s.id, number]); };
    for (const [who, number, price] of [['council', '104', 90_000], ['harbour', 'VSI-1045', 70_000], ['council', 'VSI-104', 60_000], ['council', 'VSI-1049', 60_000]] as const) await sale(who, number, price);
    const paid = async () => Object.fromEntries((await o.db.q("select number, paid from ar_invoices where org_id = $1 order by number", [o.org.id])).map((r) => [r.number, r.paid]));
    const said = async (d: string) => (await o.db.q("select coalesce(match_note, suggestion ->> 'text') as t from bank_transactions where org_id = $1 and description = $2", [o.org.id, d]))[0].t;
    const line = async (description: string, amount: number) => (await importStatement(a, o.bank, [{ date: day, description, amount }])).matched;
    expect(await line('BACS VSI-1045', 70_000)).toBe(1);
    expect(await paid()).toEqual({ 104: 0, 'VSI-104': 0, 'VSI-1045': 70_000, 'VSI-1049': 0 });
    // 104 is also a house number. The amount or the name has to agree before money is put against it.
    expect(await line('BGC 104 HIGH STREET', 5_000)).toBe(0); expect((await paid())[104]).toBe(0);
    expect(await line('BGC 104', 90_000)).toBe(1); expect((await paid())[104]).toBe(90_000);
    // The customer's own money goes to the invoice they quote, not to an older one with a similar number.
    expect(await line('EASTMERE VSI1049', 60_000)).toBe(1); expect(await paid()).toMatchObject({ 'VSI-104': 0, 'VSI-1049': 60_000 });
    expect(await line('HARBOUR HOTELS VSI-104', 60_000)).toBe(0);
    expect(await said('HARBOUR HOTELS VSI-104')).toBe('The bank names Harbour Hotels Ltd but quotes VSI-104, which belongs to Eastmere Council.');
    expect(await paid()).toMatchObject({ 'VSI-104': 0 });
    expect(await line('HARBOUR HOTELS DEPOSIT', 1_234)).toBe(0); expect(await said('HARBOUR HOTELS DEPOSIT')).toBe('This looks like Harbour Hotels Ltd, who owes nothing at the moment.');
    await o.db.close();
  });
  it('forecasts cash from what is already known', async () => {
    const f = await cashForecast(w.as('manager'), '2026-12-05');
    expect(f.weeks).toHaveLength(13);
    expect(f.weeks[12].close).toBe(f.opening + sum(f.weeks, (x) => x.in + x.out));
  });
});
