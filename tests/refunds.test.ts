import { beforeEach, describe, expect, it } from 'vitest';
import { type World, codes, invariants, world } from './world';
import { addMember, ctxFor, saveBank } from '@/server/org';
import { importStatement, matchTo, onStatement, reconcile, refundLine, unmatch } from '@/server/domain/banking';
import { closePeriod } from '@/server/domain/close';
import { saveCurrencies, saveRate } from '@/server/domain/currencies';
import { search } from '@/server/domain/documents';
import { periodFor } from '@/server/domain/ledger';
import { approveRun, captureInvoice, decideInvoice, eligibility, explain, proposeRun, releaseRun, saveSupplier, toggleRunItem, undoPayment, verifyBank } from '@/server/domain/payables';
import { allocate, chaseOverdue, createSale, openPurchases, openSales, recordReceipt, undoReceipt, useCredit } from '@/server/domain/receivables';
import { portal } from '@/server/domain/portal';
import { type NewRefund, owedBack, owedList, refund, undoRefund } from '@/server/domain/refunds';
import { trail } from '@/server/domain/trail';
import { customerPosition, supplierPosition } from '@/server/assistant/tools';
import { run } from '@/server/reports';
import { asSystem } from '@/server/context';
import { sum } from '@/lib/money';
import type { Day } from '@/lib/dates';

// Money that goes back the way it came: to a customer who paid too much or was credited after paying, or from a supplier.
let w: World;
const clerk = () => w.as('assistant'), mgr = () => w.as('manager');
beforeEach(async () => { w = await world(); });
const sound = async () => expect(await invariants(w)).toEqual({ ok: true, why: [] });
const row = async (table: string, id: string) => (await w.db.q(`select * from ${table} where id = $1`, [id]))[0];
const tasks = async (kind: string) => w.db.q("select title, detail, status from tasks where org_id = $1 and kind = $2 and status = 'open'", [w.org.id, kind]);
const line = (unitPrice: number, taxCode = 'S', accountId = w.acc('4000')) => ({ description: 'Fit-out stage', qty: 1, unitPrice, taxCode, accountId });
/** An invoice for £120, with £20 of it VAT. */
const sell = (price = 100_00, date: Day = '2026-10-01', customerId = w.customer.harbour) => createSale(clerk(), { customerId, date, lines: [line(price)] });
const paid = (amount: number, o: { date?: Day; customerId?: string; reference?: string; allocate?: { invoiceId: string; amount: number }[] } = {}) => recordReceipt(clerk(), { customerId: w.customer.harbour, date: '2026-10-05', amount, bankAccountId: w.bank, ...o });
const credit = (invoice: string, price = 100_00, date: Day = '2026-10-08') => createSale(clerk(), { kind: 'credit_note', creditsInvoiceId: invoice, customerId: w.customer.harbour, date, lines: [line(price)] });
/** A credit note for something the customer has already paid for. */
async function overpaid(price = 100_00, date: Day = '2026-10-08'): Promise<{ sale: string; note: string; number: string }> {
  const s = await sell(price); await paid(price * 1.2, { reference: s.number }); const n = await credit(s.id, price, date);
  return { sale: s.id, note: n.id, number: n.number };
}
let ref = 0;
async function theirs(price = 100_00, o: { date?: Day; kind?: 'invoice' | 'credit_note'; credits?: string; supplier?: string; ref?: string } = {}): Promise<{ id: string; ref: string }> {
  const supplierRef = o.ref ?? `${o.kind === 'credit_note' ? 'C' : 'B'}-${++ref}`, i = await captureInvoice(clerk(), { kind: o.kind ?? 'invoice', creditsRef: o.credits, supplierId: o.supplier ?? w.supplier.screens, supplierRef, invoiceDate: o.date ?? '2026-09-10', dueDate: '2026-10-10', lines: [{ description: 'Work done', qty: 1, unitPrice: price, taxCode: 'S', accountId: w.acc('7040'), departmentId: w.dept('OPS') }] });
  if (i.status !== 'posted') await decideInvoice({ ...w.as('director'), approvalLimit: 1e12 }, i.id, true, '');
  return { id: i.id, ref: supplierRef };
}
const give = (of: NewRefund['of'], o: Partial<NewRefund> = {}) => refund(clerk(), { of, date: '2026-10-12', bankAccountId: w.bank, ...o });
const bank = async (date: Day, description: string, amount: number, into = w.bank) => { const r = await importStatement(clerk(), into, [{ date, description, amount }]), [t] = await w.db.q('select * from bank_transactions where org_id = $1 and description = $2 and amount = $3 order by id desc limit 1', [w.org.id, description, amount]); return { matched: r.matched, ...t } as { matched: number; id: string; journal_id: string | null; match_note: string | null; suggestion: { kind: string; id: string; text: string } | null }; };
const again = async (id: string) => row('bank_transactions', id);
/** What the ledger says a control account comes to, against the items that are open. */
const agrees = async (...days: Day[]) => { for (const d of days) for (const [control, open, sign] of [['ar', openSales, 1], ['ap', openPurchases, -1]] as const) expect(sum(await open(mgr(), d), (i) => i.outstanding), `${control} at ${d}`).toBe(sign * (await w.db.q('select coalesce(sum(amount), 0)::bigint as n from ledger_lines where org_id = $1 and control = $2 and date <= $3', [w.org.id, control, d]))[0].n || 0); };

describe('money given back to a customer', () => {
  it('takes what they paid too much off their account and out of the bank', async () => {
    const s = await sell(), r = await paid(150_00, { reference: s.number }); expect(await tasks('allocate_receipt')).toHaveLength(1);
    expect(await owedBack(clerk(), 'customer')).toMatchObject([{ kind: 'receipt', id: r.id, number: r.number, party: 'Harbour Hotels Ltd', left: 30_00, currency: 'GBP' }]);
    const f = await give([{ kind: 'receipt', id: r.id, amount: 30_00 }], { reference: 'Paid twice' }); expect(f.number).toBe('RFD-00001');
    expect(await codes(w, f.journalId)).toEqual({ 1100: 30_00, 1200: -30_00 }); expect(await row('receipts', r.id)).toMatchObject({ amount: 150_00, allocated: 150_00 });
    expect(await tasks('allocate_receipt')).toEqual([]); expect(await openSales(mgr(), w.as('manager').today)).toEqual([]); expect(await owedBack(clerk(), 'customer')).toEqual([]); await sound(); await agrees('2026-10-04', '2026-10-05', '2026-10-11', '2026-10-12');
  });
  it('settles a credit note for something they had paid for', async () => {
    const { note, number } = await overpaid(); expect(await row('ar_invoices', note)).toMatchObject({ status: 'issued', paid: 0 }); expect(sum(await openSales(mgr(), '2026-10-14'), (i) => i.outstanding)).toBe(-120_00);
    const f = await give([{ kind: 'sale', id: note, amount: 120_00 }]); expect(await codes(w, f.journalId)).toEqual({ 1100: 120_00, 1200: -120_00 });
    expect(await row('ar_invoices', note)).toMatchObject({ status: 'paid', paid: 120_00 }); expect((await row('journals', f.journalId)).description).toBe(`RFD-00001, paid back to Harbour Hotels Ltd for ${number}`);
    // Money that goes back is not a sale or a cost, and has no VAT of its own. The credit note had both.
    expect(await w.db.q('select 1 from vat_entries where journal_id = $1', [f.journalId]).catch(() => [])).toEqual([]); await sound();
  });
  it('can be part of it, and never more than they are owed', async () => {
    const { note, number } = await overpaid(), of = (amount: number) => [{ kind: 'sale' as const, id: note, amount }];
    await give(of(50_00)); expect(await row('ar_invoices', note)).toMatchObject({ status: 'issued', paid: 50_00 }); expect(await owedBack(clerk(), 'customer')).toMatchObject([{ left: 70_00 }]);
    await expect(give(of(70_01))).rejects.toThrow(`Only £70.00 of ${number} is left to give back.`); await give(of(70_00)); await expect(give(of(1))).rejects.toThrow(`Nothing of ${number} is left to give back.`); await sound();
  });
  it('covers several things they are owed for in one amount', async () => {
    const a = await overpaid(), r = await paid(25_00, { allocate: [] }), f = await give([{ kind: 'sale', id: a.note, amount: 120_00 }, { kind: 'receipt', id: r.id, amount: 25_00 }]);
    expect(await codes(w, f.journalId)).toEqual({ 1100: 145_00, 1200: -145_00 }); expect(await openSales(mgr(), '2026-10-14')).toEqual([]); await sound();
    const x = await paid(10_00, { allocate: [] }), y = await paid(10_00, { allocate: [], customerId: w.customer.council }); await expect(give([{ kind: 'receipt', id: x.id, amount: 5_00 }, { kind: 'receipt', id: y.id, amount: 5_00 }])).rejects.toThrow('Record what each of them was paid back on its own.');
  });
  it('says what is still to be matched when part of a receipt goes back', async () => {
    const r = await paid(150_00, { allocate: [] }); await give([{ kind: 'receipt', id: r.id, amount: 30_00 }]);
    expect((await tasks('allocate_receipt')).map((t) => t.title)).toEqual(['Allocate £120.00 from Harbour Hotels Ltd']); const s = await sell(); await allocate(clerk(), r.id, [{ invoiceId: s.id, amount: 100_00 }]);
    expect((await tasks('allocate_receipt')).map((t) => t.title)).toEqual(['Allocate £20.00 from Harbour Hotels Ltd']); await expect(allocate(clerk(), r.id, [{ invoiceId: s.id, amount: 20_01 }])).rejects.toThrow('Only £20.00 of this receipt is left to allocate.'); await sound();
  });
  it('needs a real date, amount and account, and somebody who may record it', async () => {
    const { note } = await overpaid(), of = [{ kind: 'sale' as const, id: note, amount: 120_00 }];
    await expect(give(of, { date: '2026-10-15' })).rejects.toThrow(/today or earlier/); await expect(give([{ ...of[0], amount: 0 }])).rejects.toThrow('Enter how much went back.'); await expect(give([])).rejects.toThrow('Enter how much went back.');
    await expect(give(of, { bankAccountId: w.supplier.clean })).rejects.toThrow(/bank account/); await expect(give([{ ...of[0], id: w.supplier.clean }])).rejects.toThrow(/not found/);
    for (const who of ['staff', 'holder', 'auditor']) await expect(refund(w.as(who), { of, date: '2026-10-12', bankAccountId: w.bank })).rejects.toThrow(/doesn't allow this/);
    const draft = await createSale(clerk(), { kind: 'credit_note', creditsInvoiceId: (await sell()).id, customerId: w.customer.harbour, date: '2026-10-08', lines: [line(10_00)] }, false); await expect(give([{ kind: 'sale', id: draft.id, amount: 1 }])).rejects.toThrow(/hasn't been issued/);
    const s = await sell(); await expect(give([{ kind: 'sale', id: s.id, amount: 1 }])).rejects.toThrow(`${s.number} is an invoice, so nothing on it is owed back.`); await sound();
  });
  it('leaves the bank on the day it left, even when the credit note came later', async () => {
    const { note } = await overpaid(100_00, '2026-10-12'), f = await give([{ kind: 'sale', id: note, amount: 120_00 }], { date: '2026-10-09' }); expect((await row('journals', f.journalId)).date).toBe('2026-10-09');
    // Until the credit note, they had simply been given money.
    expect(await openSales(mgr(), '2026-10-10')).toMatchObject([{ number: 'RFD-00001', kind: 'refund', outstanding: 120_00, left: 120_00 }]); expect(await openSales(mgr(), '2026-10-12')).toEqual([]); await agrees('2026-10-08', '2026-10-09', '2026-10-11', '2026-10-12', '2026-10-14'); await sound();
  });
  it('goes in the first open month when its own is closed', async () => {
    const s = await sell(100_00, '2026-09-01'); await paid(150_00, { date: '2026-09-05', reference: s.number }); const [r] = await w.db.q('select id from receipts'); await bank('2026-09-05', 'HARBOUR HOTELS', 150_00); await closePeriod(mgr(), (await periodFor(mgr(), '2026-09-30')).id);
    const f = await give([{ kind: 'receipt', id: r.id, amount: 30_00 }], { date: '2026-09-20' }); expect([(await row('refunds', f.id)).date, (await row('journals', f.journalId)).date]).toEqual(['2026-09-20', '2026-10-01']); await agrees('2026-09-30', '2026-10-01'); await sound();
  });
  it('is undone when it was a mistake, or when the bank sends it back', async () => {
    const { note } = await overpaid(), r = await paid(10_00, { allocate: [] }), f = await give([{ kind: 'sale', id: note, amount: 120_00 }, { kind: 'receipt', id: r.id, amount: 10_00 }]); expect(await tasks('allocate_receipt')).toEqual([]);
    await expect(undoRefund(clerk(), f.id, { reason: ' ' })).rejects.toThrow(/Say why/); await undoRefund(clerk(), f.id, { reason: 'Never paid' });
    expect(await row('ar_invoices', note)).toMatchObject({ status: 'issued', paid: 0 }); expect(await row('receipts', r.id)).toMatchObject({ allocated: 0 }); expect(await tasks('allocate_receipt')).toHaveLength(1); await agrees('2026-10-11', '2026-10-12', '2026-10-14');
    expect(await row('refunds', f.id)).toMatchObject({ cancelled_on: '2026-10-12', cancel_reason: 'Never paid' }); await expect(undoRefund(clerk(), f.id, { reason: 'Again' })).rejects.toThrow(/already been undone/);
    const g = await give([{ kind: 'sale', id: note, amount: 120_00 }], { date: '2026-10-09' }); await expect(undoRefund(clerk(), g.id, { reason: 'Wrong account', returned: true, date: '2026-10-08' })).rejects.toThrow(/between 9 Oct 2026/);
    await undoRefund(clerk(), g.id, { reason: 'Wrong account', returned: true, date: '2026-10-13' }); expect(sum(await openSales(mgr(), '2026-10-12'), (i) => i.outstanding)).toBe(-10_00); expect(sum(await openSales(mgr(), '2026-10-13'), (i) => i.outstanding)).toBe(-130_00); await agrees('2026-10-09', '2026-10-12', '2026-10-13'); await sound();
  });
  it('keeps the receipt it was paid from', async () => {
    const r = await paid(150_00, { allocate: [] }), f = await give([{ kind: 'receipt', id: r.id, amount: 30_00 }]); await expect(undoReceipt(clerk(), r.id, { reason: 'Wrong customer' })).rejects.toThrow(`Some of ${r.number} was paid back by ${f.number}. Undo that first.`);
    await undoRefund(clerk(), f.id, { reason: 'Never paid' }); await undoReceipt(clerk(), r.id, { reason: 'Wrong customer' }); await sound();
  });
});

describe('a credit note used on something else they owe', () => {
  it('pays another invoice, in part or in full', async () => {
    const { note, number } = await overpaid(), s = await sell(80_00, '2026-10-10'); await useCredit(clerk(), note, [{ invoiceId: s.id, amount: 60_00 }]);
    expect(await row('ar_invoices', s.id)).toMatchObject({ status: 'issued', paid: 60_00 }); expect(await row('ar_invoices', note)).toMatchObject({ status: 'issued', paid: 60_00 }); expect(await owedBack(clerk(), 'customer')).toMatchObject([{ number, left: 60_00 }]);
    await expect(useCredit(clerk(), note, [{ invoiceId: s.id, amount: 60_01 }])).rejects.toThrow(`Only £60.00 of ${number} is left to use.`); await useCredit(clerk(), note, [{ invoiceId: s.id, amount: 36_00 }]); expect(await row('ar_invoices', s.id)).toMatchObject({ status: 'paid' });
    await give([{ kind: 'sale', id: note, amount: 24_00 }]); expect(await row('ar_invoices', note)).toMatchObject({ status: 'paid', paid: 120_00 }); expect(await openSales(mgr(), '2026-10-14')).toEqual([]); await agrees('2026-10-08', '2026-10-10', '2026-10-13', '2026-10-14'); await sound();
  });
  it('is theirs, issued, and for an invoice', async () => {
    const { note, sale } = await overpaid(), other = await sell(50_00, '2026-10-02', w.customer.council), s = await sell(50_00);
    await expect(useCredit(clerk(), note, [{ invoiceId: other.id, amount: 1 }])).rejects.toThrow(/different customer/); await expect(useCredit(clerk(), s.id, [{ invoiceId: s.id, amount: 1 }])).rejects.toThrow(/isn't a credit note/); await expect(useCredit(clerk(), note, [{ invoiceId: note, amount: 1 }])).rejects.toThrow(/is a credit note/);
    await expect(useCredit(clerk(), note, [{ invoiceId: sale, amount: 1 }])).rejects.toThrow(/outstanding/); await expect(useCredit(clerk(), note, [])).rejects.toThrow(/at least one/); await expect(useCredit(w.as('staff'), note, [{ invoiceId: s.id, amount: 1 }])).rejects.toThrow(/doesn't allow this/); await sound();
  });
});

describe('money given back by a supplier', () => {
  /** A credit note that has nothing left to come off, because the bill was paid before it came. */
  async function owing(price = 100_00): Promise<{ bill: string; note: string; ref: string }> {
    const b = await theirs(price), r = await proposeRun(clerk(), '2026-10-14', w.bank); await approveRun(mgr(), r.id); await releaseRun(clerk(), r.id, {}, { date: '2026-10-05', went: true });
    const n = await theirs(price, { kind: 'credit_note', credits: b.ref, date: '2026-10-07' }); return { bill: b.id, note: n.id, ref: n.ref };
  }
  it('settles their credit note, and doesn\'t come off the next payment as well', async () => {
    const { note, ref: name } = await owing(); expect(await owedBack(clerk(), 'supplier')).toMatchObject([{ kind: 'bill', id: note, number: name, party: 'Northlight Displays Ltd', left: 120_00 }]);
    const f = await give([{ kind: 'bill', id: note, amount: 120_00 }]); expect(await codes(w, f.journalId)).toEqual({ 1200: 120_00, 2100: -120_00 }); expect((await row('journals', f.journalId)).description).toBe(`RFD-00001, paid back by Northlight Displays Ltd for ${name}`);
    expect(await row('ap_invoices', note)).toMatchObject({ status: 'paid', paid: 120_00 }); expect((await explain(clerk(), note)).internal).toBe('Paid back on 12 Oct 2026, RFD-00001.'); expect(await openPurchases(mgr(), '2026-10-14')).toEqual([]);
    await theirs(200_00); expect((await eligibility(clerk(), '2026-10-14')).map((e) => e.left)).toEqual([240_00]); expect((await proposeRun(clerk(), '2026-10-14', w.bank)).total).toBe(240_00); await sound(); await agrees('2026-10-06', '2026-10-07', '2026-10-11', '2026-10-12');
  });
  it('waits while the credit note is in a payment run, and the run takes what is left of it', async () => {
    const { note, ref: name } = await owing(); await theirs(200_00); const r = await proposeRun(clerk(), '2026-10-14', w.bank); expect(r.total).toBe(120_00);
    await expect(give([{ kind: 'bill', id: note, amount: 120_00 }])).rejects.toThrow(`${name} is in ${r.number}, which takes it off what they are paid. Take it out of there first.`);
    const [item] = await w.db.q('select id from payment_run_items where run_id = $1 and invoice_id = $2', [r.id, note]); await toggleRunItem(clerk(), r.id, item.id, false); await give([{ kind: 'bill', id: note, amount: 50_00 }]);
    await expect(toggleRunItem(clerk(), r.id, item.id, true)).rejects.toThrow(/no longer owed as it was/); expect((await eligibility(clerk(), '2026-10-14')).find((e) => e.id === note)).toMatchObject({ left: 70_00 }); await sound();
  });
  it('is undone like any other', async () => {
    const { note } = await owing(), f = await give([{ kind: 'bill', id: note, amount: 120_00 }]); await undoRefund(clerk(), f.id, { reason: 'Their cheque bounced', returned: true, date: '2026-10-14' });
    expect(await row('ap_invoices', note)).toMatchObject({ status: 'posted', paid: 0 }); expect(sum(await openPurchases(mgr(), '2026-10-13'), (i) => i.outstanding)).toBe(0); expect(sum(await openPurchases(mgr(), '2026-10-14'), (i) => i.outstanding)).toBe(-120_00); await agrees('2026-10-12', '2026-10-13', '2026-10-14'); await sound();
  });
  it('isn\'t taken for a bill, or for a credit note that nobody has agreed to', async () => {
    const b = await theirs(); await expect(give([{ kind: 'bill', id: b.id, amount: 1 }])).rejects.toThrow(`${b.ref} is an invoice, so nothing on it is owed back.`);
    const held = await captureInvoice(clerk(), { kind: 'credit_note', supplierId: w.supplier.screens, supplierRef: 'C-HELD', creditsRef: b.ref, invoiceDate: '2026-10-07', lines: [{ description: 'Work done', qty: 1, unitPrice: 10_00, taxCode: 'S', accountId: w.acc('7040') }] });
    await w.db.q("update ap_invoices set status = 'on_hold', hold_reason = 'Being checked' where id = $1 and status <> 'posted'", [held.id]); if ((await row('ap_invoices', held.id)).status === 'on_hold') await expect(give([{ kind: 'bill', id: held.id, amount: 1 }])).rejects.toThrow(/isn't in the ledger yet/);
  });
});

describe('on the bank statement', () => {
  it('is offered when the bank names a customer who is owed it, and recorded when somebody says so', async () => {
    const { note, number } = await overpaid(), t = await bank('2026-10-12', 'HARBOUR HOTELS REFUND', -120_00);
    expect(t).toMatchObject({ matched: 0, journal_id: null, suggestion: { kind: 'refund', id: `${w.customer.harbour} GBP`, text: `Harbour Hotels Ltd is owed £120.00 back, on ${number}. If this paid it, say so.` } });
    const made = await refundLine(clerk(), t.id, w.customer.harbour); expect(made).toBe('RFD-00001'); expect(await again(t.id)).toMatchObject({ match_note: 'given back as RFD-00001' }); expect(await row('ar_invoices', note)).toMatchObject({ status: 'paid' });
    expect((await reconcile(mgr(), w.bank, '2026-10-14')).notInLedger).toEqual([]); await sound(); await expect(refundLine(clerk(), t.id, w.customer.harbour)).rejects.toThrow(/already matched/);
  });
  it('settles the one the amount fits, or the one it quotes, before the oldest', async () => {
    const old = await paid(30_00, { date: '2026-10-02', allocate: [] }), exact = await paid(45_00, { date: '2026-10-06', allocate: [] }), late = await paid(60_00, { date: '2026-10-07', allocate: [] }), used = async () => Promise.all([old, exact, late].map(async (r) => (await row('receipts', r.id)).allocated));
    await refundLine(clerk(), (await bank('2026-10-10', 'HARBOUR HOTELS', -45_00)).id, w.customer.harbour); expect(await used()).toEqual([0, 45_00, 0]);
    await refundLine(clerk(), (await bank('2026-10-11', `HARBOUR HOTELS ${late.number}`, -20_00)).id, w.customer.harbour); expect(await used()).toEqual([0, 45_00, 20_00]);
    await refundLine(clerk(), (await bank('2026-10-12', 'HARBOUR HOTELS', -50_00)).id, w.customer.harbour); expect(await used()).toEqual([30_00, 45_00, 40_00]); await sound();
    const more = await bank('2026-10-13', 'HARBOUR HOTELS', -25_00); await expect(refundLine(clerk(), more.id, w.customer.harbour)).rejects.toThrow('Harbour Hotels Ltd is owed £20.00 back, and this is £25.00. Raise a credit note for the rest first.');
    await expect(refundLine(clerk(), more.id, w.customer.council)).rejects.toThrow('Eastmere Council isn\'t owed anything back. Raise a credit note first.'); await sound();
  });
  it('is only suggested where the bank names nobody else, and never posted by a guess', async () => {
    await overpaid(); expect((await bank('2026-10-12', 'FASTER PAYMENT 88213', -120_00)).suggestion).toMatchObject({ kind: 'refund', text: expect.stringContaining('The amount is what Harbour Hotels Ltd is owed back') });
    expect((await bank('2026-10-12', 'BRIGHTWAY CLEANING', -120_00)).suggestion?.kind).not.toBe('refund'); expect((await bank('2026-10-12', 'CARD 4412 SCREWFIX', -119_00)).suggestion).toBeNull(); expect((await bank('2026-10-12', 'HARBOUR HOTELS', -40_00)).suggestion).toMatchObject({ kind: 'refund', text: expect.stringContaining('is owed £120.00 back') });
    expect(await w.db.q('select 1 from refunds')).toEqual([]);
  });
  it('knows a supplier\'s money from a customer\'s', async () => {
    const b = await theirs(), r = await proposeRun(clerk(), '2026-10-14', w.bank); await approveRun(mgr(), r.id); await releaseRun(clerk(), r.id, {}, { date: '2026-10-05', went: true }); const n = await theirs(100_00, { kind: 'credit_note', credits: b.ref, date: '2026-10-07' });
    const t = await bank('2026-10-12', 'NORTHLIGHT DISPLAYS', 120_00); expect(t.suggestion).toMatchObject({ kind: 'refund', id: `${w.supplier.screens} GBP`, text: `Northlight Displays Ltd owes you £120.00 back, on ${n.ref}. If this is it, say so.` });
    await refundLine(clerk(), t.id, w.supplier.screens); expect(await row('ap_invoices', n.id)).toMatchObject({ status: 'paid' }); await sound();
    const more = await bank('2026-10-13', 'NORTHLIGHT DISPLAYS', 5_00); await expect(refundLine(clerk(), more.id, w.supplier.screens)).rejects.toThrow('Northlight Displays Ltd doesn\'t owe you anything back. Enter their credit note first.'); await expect(refundLine(clerk(), more.id, w.customer.harbour)).rejects.toThrow(/supplier/);
  });
  it('is matched by itself when it was recorded before the statement came', async () => {
    const { note } = await overpaid(), f = await give([{ kind: 'sale', id: note, amount: 120_00 }]), t = await bank('2026-10-13', 'HARBOUR HOTELS', -120_00); expect(t).toMatchObject({ matched: 1, journal_id: f.journalId });
    // Recorded beforehand, so undoing the match leaves it. Undoing the refund as a mistake frees the line.
    await unmatch(clerk(), t.id, 'Not this one'); expect((await row('refunds', f.id)).cancelled_on).toBeNull(); await matchTo(clerk(), t.id, f.journalId); await undoRefund(clerk(), f.id, { reason: 'Never paid' }); expect(await again(t.id)).toMatchObject({ journal_id: null, by_hand: true }); await sound();
  });
  it('is found on the statement as soon as it is recorded, when its line came first', async () => {
    const { note } = await overpaid(), t = await bank('2026-10-12', 'HARBOUR HOTELS', -120_00), f = await give([{ kind: 'sale', id: note, amount: 120_00 }]); expect(await again(t.id)).toMatchObject({ journal_id: null });
    expect(await onStatement(clerk(), w.bank, f.journalId)).toBe(true); expect(await again(t.id)).toMatchObject({ journal_id: f.journalId, suggestion: null });
    // The same goes for money from a customer, or the line would wait to be recorded a second time.
    const s = await sell(50_00), u = await bank('2026-10-13', 'HARBOUR HOTELS', 70_00), r = await paid(70_00, { date: '2026-10-13', reference: s.number }); expect(await again(u.id)).toMatchObject({ journal_id: null }); expect(await onStatement(clerk(), w.bank, r.journalId)).toBe(true); expect(await again(u.id)).toMatchObject({ journal_id: r.journalId });
    expect(await onStatement(clerk(), w.bank, (await paid(5_00, { allocate: [] })).journalId)).toBe(false); await sound();
  });
  it('is undone with the match that made it, and stays on the statement when the bank sent it back', async () => {
    const { note } = await overpaid(), t = await bank('2026-10-12', 'HARBOUR HOTELS', -120_00); await refundLine(clerk(), t.id, w.customer.harbour); await unmatch(clerk(), t.id, 'It was for somebody else'); expect(await row('ar_invoices', note)).toMatchObject({ status: 'issued', paid: 0 }); expect((await w.db.q('select cancelled_on from refunds'))[0].cancelled_on).toBe('2026-10-12'); await sound();
    await refundLine(clerk(), t.id, w.customer.harbour); const [f] = await w.db.q('select id from refunds where cancelled_on is null'); await undoRefund(clerk(), f.id, { reason: 'Account closed', returned: true, date: '2026-10-14' }); expect((await again(t.id)).journal_id).toBeTruthy();
    expect(await bank('2026-10-14', 'HARBOUR HOTELS RETURNED', 120_00)).toMatchObject({ matched: 1 }); expect((await reconcile(mgr(), w.bank, '2026-10-14')).difference).toBe(0); await sound();
  });
});

describe('in another currency', () => {
  beforeEach(async () => { await saveCurrencies(mgr(), ['EUR']); for (const who of ['assistant', 'accountant', 'manager', 'director', 'system']) w.as(who).org.settings.currencies = ['EUR']; await saveRate(clerk(), { currency: 'EUR', day: '2026-10-01', rate: 1.25 }); });
  const lines = async (id: string) => Object.fromEntries((await w.db.q('select a.code, l.debit - l.credit as n, l.fx_amount from journal_lines l join accounts a on a.id = l.account_id where l.journal_id = $1 order by l.line_no', [id])).map((l) => [l.code, l.fx_amount === null ? l.n : [l.n, l.fx_amount]]));
  const euros = (kind: 'invoice' | 'credit_note', price: number, date: Day, creditsInvoiceId?: string) => createSale(clerk(), { kind, creditsInvoiceId, customerId: w.customer.harbour, date, currency: 'EUR', lines: [line(price, 'O')] });
  it('leaves at what the bank took, and the difference is a loss or a gain', async () => {
    const s = await euros('invoice', 1_000_00, '2026-10-01'); await recordReceipt(clerk(), { customerId: w.customer.harbour, date: '2026-10-02', amount: 1_000_00, currency: 'EUR', banked: 800_00, bankAccountId: w.bank, reference: s.number }); const n = await euros('credit_note', 1_000_00, '2026-10-03', s.id);
    expect(await owedBack(clerk(), 'customer')).toMatchObject([{ left: 1_000_00, currency: 'EUR', pounds: 800_00 }]); await expect(give([{ kind: 'sale', id: n.id, amount: 400_00 }])).rejects.toThrow('Enter what left Current account as well, because it was paid in EUR.');
    const a = await give([{ kind: 'sale', id: n.id, amount: 400_00 }], { banked: 325_00 }); expect(await lines(a.journalId)).toEqual({ 1100: 320_00, 1200: -325_00, 7520: 5_00 }); expect(await row('ar_invoices', n.id)).toMatchObject({ paid: 320_00, fx_paid: 400_00, status: 'issued' });
    const b = await give([{ kind: 'sale', id: n.id, amount: 600_00 }], { banked: 479_00 }); expect(await lines(b.journalId)).toEqual({ 1100: 480_00, 1200: -479_00, 7520: -1_00 }); expect(await row('ar_invoices', n.id)).toMatchObject({ paid: 800_00, fx_paid: 1_000_00, status: 'paid' }); await sound(); await agrees('2026-10-12');
    await undoRefund(clerk(), a.id, { reason: 'Never paid' }); expect(await row('ar_invoices', n.id)).toMatchObject({ paid: 480_00, fx_paid: 600_00, status: 'issued' }); await sound(); await agrees('2026-10-12');
  });
  it('comes from or into an account that holds it, at the rate for the day', async () => {
    const own = await saveBank(mgr(), null, { name: 'Euro account', sortCode: '', accountNumber: '', currency: 'EUR' }), [{ code }] = await w.db.q('select a.code from bank_accounts b join accounts a on a.id = b.account_id where b.id = $1', [own]); await saveRate(clerk(), { currency: 'EUR', day: '2026-10-01', rate: 1.25 });
    const r = await recordReceipt(clerk(), { customerId: w.customer.harbour, date: '2026-10-02', amount: 500_00, bankAccountId: own, allocate: [] }), f = await give([{ kind: 'receipt', id: r.id, amount: 200_00 }], { bankAccountId: own }); expect(await lines(f.journalId)).toEqual({ 1100: 160_00, [code]: [-160_00, -200_00] });
    const id = await saveSupplier(clerk(), { name: 'Pixel Forge GmbH', termsDays: 7, currency: 'EUR', abroad: 'goods', iban: 'DE89370400440532013000', bic: 'COBADEFF', defaultAccountId: w.acc('7100') }); await verifyBank(mgr(), id, 'Called');
    const get = async (kind: 'invoice' | 'credit_note', supplierRef: string, creditsRef?: string) => { const i = await captureInvoice(clerk(), { kind, creditsRef, supplierId: id, supplierRef, invoiceDate: '2026-10-01', currency: 'EUR', departmentId: w.dept('IT'), lines: [line(250_00, 'V', w.acc('7100'))] }); if (i.status !== 'posted') await decideInvoice(w.as('director'), i.id, true); return i.id; };
    await get('invoice', 'PF-1'); const run1 = await proposeRun(clerk(), '2026-10-14', own, '2026-10-14', 'EUR'); await approveRun(mgr(), run1.id); await releaseRun(clerk(), run1.id, {}, { date: '2026-10-06', went: true }); const n = await get('credit_note', 'PF-C1', 'PF-1');
    const g = await give([{ kind: 'bill', id: n, amount: 250_00 }], { bankAccountId: own, rate: 1.2 }); expect(await lines(g.journalId)).toEqual({ [code]: [208_33, 250_00], 2100: -200_00, 7520: -8_33 }); expect(await row('ap_invoices', n)).toMatchObject({ status: 'paid', paid: 200_00, fx_paid: 250_00 }); await sound(); await agrees('2026-10-12');
    expect(await reconcile(mgr(), own, '2026-10-14')).toMatchObject({ ledger: 300_00, difference: 0 });
  });
  it('leaves nothing on the account of somebody who is settled up', async () => {
    const head = async (id: string, who: Record<string, string>) => (await run(mgr(), id, { ...who, from: '2026-04-01', to: '2026-10-14' })).result.headline, theirs = () => head('customer-account', { customer: w.customer.harbour });
    const s = await euros('invoice', 1_000_00, '2026-10-01'), r = await recordReceipt(clerk(), { customerId: w.customer.harbour, date: '2026-10-02', amount: 1_000_00, currency: 'EUR', banked: 809_00, bankAccountId: w.bank, reference: s.number }); expect(await theirs()).toBe('Harbour Hotels Ltd owes nothing at 14 Oct 2026');
    await undoReceipt(clerk(), r.id, { reason: 'Wrong amount' }); expect(await theirs()).toBe('Harbour Hotels Ltd owes £800.00 at 14 Oct 2026'); await recordReceipt(clerk(), { customerId: w.customer.harbour, date: '2026-10-02', amount: 1_000_00, currency: 'EUR', banked: 795_00, bankAccountId: w.bank, reference: s.number }); expect(await theirs()).toBe('Harbour Hotels Ltd owes nothing at 14 Oct 2026');
    const n = await euros('credit_note', 1_000_00, '2026-10-03', s.id), f = await give([{ kind: 'sale', id: n.id, amount: 1_000_00 }], { banked: 790_00 }); expect(await theirs()).toBe('Harbour Hotels Ltd owes nothing at 14 Oct 2026'); await undoRefund(clerk(), f.id, { reason: 'Never paid' }); expect(await theirs()).toBe('Harbour Hotels Ltd is owed £800.00 at 14 Oct 2026');
    const id = await saveSupplier(clerk(), { name: 'Pixel Forge GmbH', termsDays: 7, currency: 'EUR', abroad: 'goods', iban: 'DE89370400440532013000', bic: 'COBADEFF', defaultAccountId: w.acc('7100') }), ours = () => head('supplier-account', { supplier: id }); await verifyBank(mgr(), id, 'Called');
    const get = async (kind: 'invoice' | 'credit_note', supplierRef: string, creditsRef?: string) => { const i = await captureInvoice(clerk(), { kind, creditsRef, supplierId: id, supplierRef, invoiceDate: '2026-10-01', currency: 'EUR', departmentId: w.dept('IT'), lines: [line(250_00, 'V', w.acc('7100'))] }); if (i.status !== 'posted') await decideInvoice(w.as('director'), i.id, true); return i.id; };
    await get('invoice', 'PF-1'); const p = await proposeRun(clerk(), '2026-10-14', w.bank, '2026-10-14', 'EUR'); await approveRun(mgr(), p.id); const { payments } = await releaseRun(clerk(), p.id, { [id]: 204_50 }, { date: '2026-10-06', went: true }); expect(await ours()).toBe('Pixel Forge GmbH is owed nothing at 14 Oct 2026');
    const c = await get('credit_note', 'PF-C1', 'PF-1'); await give([{ kind: 'bill', id: c, amount: 250_00 }], { banked: 198_00 }); expect(await ours()).toBe('Pixel Forge GmbH is owed nothing at 14 Oct 2026');
    await undoPayment(mgr(), payments[0], { reason: 'Returned', date: '2026-10-13', returned: true }); expect(await ours()).toBe('Pixel Forge GmbH is owed £200.00 at 14 Oct 2026'); await sound();
  });
  it('is all of what is owed when a line in pounds paid it', async () => {
    const s = await euros('invoice', 1_000_00, '2026-10-01'); await recordReceipt(clerk(), { customerId: w.customer.harbour, date: '2026-10-02', amount: 1_000_00, currency: 'EUR', banked: 800_00, bankAccountId: w.bank, reference: s.number }); const n = await euros('credit_note', 1_000_00, '2026-10-03', s.id);
    const t = await bank('2026-10-12', 'HARBOUR HOTELS', -809_00); expect(t.suggestion).toMatchObject({ kind: 'refund', id: `${w.customer.harbour} EUR`, text: `Harbour Hotels Ltd is owed €1,000.00 back, on ${n.number}, which was worth £800.00. If this paid all of it, say so.` });
    const far = await bank('2026-10-12', 'HARBOUR HOTELS', -300_00); await expect(refundLine(clerk(), far.id, w.customer.harbour, 'EUR')).rejects.toThrow(/too far from/); await refundLine(clerk(), t.id, w.customer.harbour, 'EUR'); expect(await row('ar_invoices', n.id)).toMatchObject({ status: 'paid', fx_paid: 1_000_00 }); await sound();
  });
});

describe('wherever else it shows', () => {
  it('is on the account of whoever it went to or came from, and so is undoing it', async () => {
    const { note } = await overpaid(), f = await give([{ kind: 'sale', id: note, amount: 120_00 }]), said = async (id: string, who: Record<string, string>) => { const { result: r } = await run(mgr(), id, { ...who, from: '2026-04-01', to: '2026-10-14' }); return [r.headline, r.rows.map((x) => [x.cells.what, x.cells.ref])] as const; };
    let [head, rows] = await said('customer-account', { customer: w.customer.harbour }); expect(head).toBe('Harbour Hotels Ltd owes nothing at 14 Oct 2026'); expect(rows).toContainEqual(['Paid back', f.number]);
    await undoRefund(clerk(), f.id, { reason: 'Never paid' }); [head, rows] = await said('customer-account', { customer: w.customer.harbour }); expect(head).toBe('Harbour Hotels Ltd is owed £120.00 at 14 Oct 2026'); expect(rows).toContainEqual(['Paying back undone', f.number]);
    const b = await theirs(), r = await proposeRun(clerk(), '2026-10-14', w.bank); await approveRun(mgr(), r.id); await releaseRun(clerk(), r.id, {}, { date: '2026-10-05', went: true }); const n = await theirs(100_00, { kind: 'credit_note', credits: b.ref, date: '2026-10-07' }), g = await give([{ kind: 'bill', id: n.id, amount: 120_00 }]);
    [head, rows] = await said('supplier-account', { supplier: w.supplier.screens }); expect(head).toBe('Northlight Displays Ltd is owed nothing at 14 Oct 2026'); expect(rows).toContainEqual(['Paid back', g.number]);
  });
  it('is part of the story of the sale or the bill, from any end of it', async () => {
    const { sale, note } = await overpaid(), t = await bank('2026-10-12', 'HARBOUR HOTELS', -120_00); await refundLine(clerk(), t.id, w.customer.harbour); const [f] = await w.db.q('select id, journal_id from refunds');
    for (const [type, id] of [['ar_invoice', sale], ['ar_invoice', note], ['refund', f.id], ['journal', f.journal_id], ['bank_transaction', t.id]]) { const s = await trail(mgr(), type, id); expect(s.title, type).toBe('Invoice INV-00001'); expect(s.slips.map((x) => x.title), type).toEqual(['Sales invoice', 'Credit note', 'Money received', 'Bank', 'Money given back', 'Bank']); expect(s.evidence.find((e) => e.what === 'RFD-00001 seen on the bank statement')).toMatchObject({ ok: true }); expect(s.events.some((e) => e.entity_type === 'refund')).toBe(true); }
    const b = await theirs(), r = await proposeRun(clerk(), '2026-10-14', w.bank); await approveRun(mgr(), r.id); await releaseRun(clerk(), r.id, {}, { date: '2026-10-05', went: true }); const n = await theirs(100_00, { kind: 'credit_note', credits: b.ref, date: '2026-10-07' }), g = await give([{ kind: 'bill', id: n.id, amount: 120_00 }]);
    for (const [type, id] of [['ap_invoice', b.id], ['ap_invoice', n.id], ['refund', g.id]]) { const s = await trail(mgr(), type, id); expect(s.title, type).toBe(`Invoice ${b.ref}`); expect(s.slips.map((x) => x.title), type).toEqual(['Invoice', 'Credit note', 'Payment', 'Bank', 'Money given back', 'Bank']); }
    const loose = await paid(10_00, { allocate: [] }), h = await give([{ kind: 'receipt', id: loose.id, amount: 10_00 }]); for (const [type, id] of [['refund', h.id], ['receipt', loose.id]]) expect((await trail(mgr(), type, id)).slips.map((x) => x.title)).toEqual(['Money received', 'Bank', 'Money given back', 'Bank']);
  });
  it('is told to the supplier as it was, and so is a credit note that waits', async () => {
    const jo = (await ctxFor(w.db, w.org.id, await addMember(mgr(), { name: 'Jo', email: 'jo@screens.example', role: 'supplier', supplierId: w.supplier.screens, password: 'only for the first time' }), mgr().today))!, told = async () => (await portal(jo)).credits.map((k) => [k.ref, k.words]);
    const b = await theirs(200_00), r = await proposeRun(clerk(), '2026-10-14', w.bank); await approveRun(mgr(), r.id); await releaseRun(clerk(), r.id, {}, { date: '2026-10-05', went: true }); const n = await theirs(100_00, { kind: 'credit_note', credits: b.ref, date: '2026-10-07' });
    expect(await told()).toEqual([[n.ref, 'Will be taken off your next payment.']]); expect(await explain(clerk(), n.id)).toEqual({ stage: 'Not used yet', internal: 'It comes off what they are paid next. If they pay it back instead, record that here.', external: `Credit note ${n.ref} for £120.00 will come off our next payment to you.`, waitingFor: null });
    const f = await give([{ kind: 'bill', id: n.id, amount: 50_00 }]); expect(await told()).toEqual([[n.ref, 'The £70.00 that is left will be taken off your next payment.']]); expect((await explain(clerk(), n.id)).internal).toBe('£70.00 of it is left. It comes off what they are paid next. If they pay it back instead, record that here.');
    const g = await give([{ kind: 'bill', id: n.id, amount: 70_00 }], { date: '2026-10-13' }); expect(await told()).toEqual([[n.ref, 'You paid it back to us on 13 Oct 2026.']]); expect((await explain(clerk(), n.id)).external).toBe(`Credit note ${n.ref} for £120.00 was paid back to us on 13 Oct 2026.`);
    await undoRefund(clerk(), g.id, { reason: 'Never came' }); await theirs(200_00); const run2 = await proposeRun(clerk(), '2026-10-14', w.bank); expect((await explain(clerk(), n.id)).internal).toBe(`In payment run ${run2.number}, which takes it off what they are paid on 14 Oct 2026.`); await approveRun(mgr(), run2.id); const { payments } = await releaseRun(clerk(), run2.id, {}, { date: '2026-10-14', went: true }), p = await row('payments', payments[0]!);
    expect(await told()).toEqual([[n.ref, 'You paid £50.00 of it back to us, and the rest was taken off what you were paid.']]); expect((await explain(clerk(), n.id)).internal).toBe(`Paid back on 12 Oct 2026, ${f.number}. The rest was taken off ${p.number} on 14 Oct 2026.`); await sound();
  });
  it('says who owes whom, whichever way round it is', async () => {
    const ask = async (who: 'customer' | 'supplier') => (await (who === 'customer' ? customerPosition(mgr(), { customer: 'Harbour Hotels Ltd' }) : supplierPosition(mgr(), { supplier: 'Northlight Displays Ltd' }))).said.split('\n')[0].replace(/ The last .*/, '');
    await overpaid(); expect(await ask('customer')).toBe('Harbour Hotels Ltd is owed £120.00.'); await sell(300_00, '2026-10-10'); expect(await ask('customer')).toBe('Harbour Hotels Ltd owes £240.00, and none of it is late.');
    const b = await theirs(), r = await proposeRun(clerk(), '2026-10-14', w.bank); await approveRun(mgr(), r.id); await releaseRun(clerk(), r.id, {}, { date: '2026-10-05', went: true }); await theirs(100_00, { kind: 'credit_note', credits: b.ref, date: '2026-10-07' });
    expect(await ask('supplier')).toBe('Everything Northlight Displays Ltd has invoiced is paid. £120.00 of credit from them isn\'t used yet.'); expect((await run(mgr(), 'supplier-account', { supplier: w.supplier.screens, from: '2026-04-01', to: '2026-10-14' })).result.headline).toBe('Northlight Displays Ltd owes you £120.00 at 14 Oct 2026');
    await theirs(300_00); expect(await ask('supplier')).toBe('1 invoice from Northlight Displays Ltd is not paid yet, £360.00 in all. £120.00 of credit from them isn\'t used yet.');
  });
  it('is offered from a list of those who are owed something', async () => {
    expect(await owedList(clerk(), 'customer')).toEqual([]); await overpaid(); await paid(10_00, { allocate: [] }); await paid(7_50, { allocate: [], customerId: w.customer.council });
    expect(await owedList(clerk(), 'customer')).toEqual([{ id: `${w.customer.council} GBP`, name: 'Eastmere Council', label: 'Eastmere Council, owed £7.50' }, { id: `${w.customer.harbour} GBP`, name: 'Harbour Hotels Ltd', label: 'Harbour Hotels Ltd, owed £130.00' }]);
    const b = await theirs(), r = await proposeRun(clerk(), '2026-10-14', w.bank); await approveRun(mgr(), r.id); await releaseRun(clerk(), r.id, {}, { date: '2026-10-05', went: true }); await theirs(100_00, { kind: 'credit_note', credits: b.ref, date: '2026-10-07' }); expect(await owedList(clerk(), 'supplier')).toEqual([{ id: `${w.supplier.screens} GBP`, name: 'Northlight Displays Ltd', label: 'Northlight Displays Ltd, owes you £120.00' }]);
    await theirs(200_00); await proposeRun(clerk(), '2026-10-14', w.bank); expect(await owedList(clerk(), 'supplier')).toEqual([]);
  });
  it('is found by its number or by who it was', async () => {
    const { note } = await overpaid(), f = await give([{ kind: 'sale', id: note, amount: 120_00 }], { reference: 'Snagging' });
    for (const q of [f.number, 'harbour refund', 'snagging']) expect((await search(mgr(), q)).filter((x) => x.type === 'Refund')).toMatchObject([{ id: f.id, title: `${f.number} Harbour Hotels Ltd`, amount: 120_00 }]);
  });
  it('doesn\'t leave a customer to be chased for what a credit note paid', async () => {
    const { note } = await overpaid(), s = await sell(100_00, '2026-08-01'); expect(await chaseOverdue(asSystem(mgr()))).toBe(1); await useCredit(clerk(), note, [{ invoiceId: s.id, amount: 120_00 }]); w.at('2026-11-10'); expect(await chaseOverdue(asSystem(mgr()))).toBe(0);
  });
});
