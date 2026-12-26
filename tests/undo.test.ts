import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { World, invariants, world } from './world';
import { autoMatch, codeLine, forgetRule, importStatement, matchTo, possible, reconcile, unmatch } from '@/server/domain/banking';
import { approveRun, captureInvoice, decideInvoice, eligibility, explain, proposeRun, releaseRun, undoPayment, verifyBank } from '@/server/domain/payables';
import { createSale, discardSale, openPurchases, openSales, undoReceipt } from '@/server/domain/receivables';
import { closePeriod } from '@/server/domain/close';
import { periodFor } from '@/server/domain/ledger';
import { trail } from '@/server/domain/trail';
import { sum } from '@/lib/money';
import type { Day } from '@/lib/dates';

/** What the ledger says about a control account on a date, to hold the lists of open items against. */
const ledger = async (w: World, control: string, at: Day): Promise<number> => (await w.db.q("select coalesce(sum(amount),0) as n from ledger_lines where org_id = $1 and control = $2 and date <= $3", [w.org.id, control, at]))[0].n;
describe('undoing money', () => {
  let w: World, a: string, b: string;
  beforeAll(async () => { w = await world(); });
  afterAll(() => w.db.close());
  const ok = async () => expect(await invariants(w)).toEqual({ ok: true, why: [] });
  const sell = async (customer: string, date: string, price: number, issue = true) => (await createSale(w.as('assistant'), { customerId: w.customer[customer], date, lines: [{ description: 'Fit-out stage', qty: 1, unitPrice: price, taxCode: 'S', accountId: w.acc('4000') }] }, issue)).id;
  const sale = async (id: string) => (await w.db.q('select paid, status from ar_invoices where id = $1', [id]))[0];
  const line = async (text: string) => (await w.db.q('select * from bank_transactions where org_id = $1 and description = $2', [w.org.id, text]))[0];
  const agrees = async (...days: Day[]) => {
    for (const d of days) {
      expect(sum(await openSales(w.as('manager'), d), (i) => i.outstanding), `customers at ${d}`).toBe(await ledger(w, 'ar', d));
      expect(sum(await openPurchases(w.as('manager'), d), (i) => i.outstanding) + (await ledger(w, 'ap', d)), `suppliers at ${d}`).toBe(0);
      expect((await reconcile(w.as('manager'), w.bank, d)).difference, `bank at ${d}`).toBe(0);
    }
  };

  it('discards a draft sale, but not one the customer has seen', async () => {
    const d = await sell('council', '2026-10-01', 5_000, false);
    await discardSale(w.as('assistant'), d);
    expect(await w.db.q('select 1 from ar_invoices where id = $1', [d])).toHaveLength(0);
    a = await sell('harbour', '2026-09-01', 100_000); b = await sell('council', '2026-09-10', 100_000);
    await expect(discardSale(w.as('assistant'), a)).rejects.toThrow(/credit note/);
  });
  it('takes a receipt back from the wrong customer and frees the bank line for the right one', async () => {
    const number = (await w.db.q('select number from ar_invoices where id = $1', [a]))[0].number;
    expect((await importStatement(w.as('assistant'), w.bank, [{ date: '2026-10-05', description: `BGC ${number}`, amount: 120_000 }])).matched).toBe(1);
    expect(await sale(a)).toEqual({ paid: 120_000, status: 'paid' });
    const t = await line(`BGC ${number}`);
    await expect(unmatch(w.as('assistant'), t.id, ' ')).rejects.toThrow(/Say why/);
    await expect(unmatch(w.as('auditor'), t.id, 'x')).rejects.toThrow(/role/);
    await unmatch(w.as('assistant'), t.id, 'The council quoted the wrong number.');
    expect(await sale(a)).toEqual({ paid: 0, status: 'issued' });
    expect(await line(`BGC ${number}`)).toMatchObject({ journal_id: null, match_note: null, by_hand: true });
    // It must not make the same mistake again, and the pair of entries that cancel out must not clutter the reconciliation.
    expect(await autoMatch(w.as('assistant'), w.bank)).toBe(0);
    const r = await reconcile(w.as('manager'), w.bank, w.as('manager').today);
    expect(r.notAtBank).toEqual([]); expect(r.notInLedger).toHaveLength(1); expect(r.difference).toBe(0);
    await agrees('2026-10-04', '2026-10-05', w.as('manager').today); await ok();
    expect((await trail(w.as('manager'), 'ar_invoice', a)).slips.filter((s) => s.stage === 'payment').map((s) => s.state)).toEqual(['held']);
    await expect(undoReceipt(w.as('assistant'), (await w.db.q('select id from receipts where org_id = $1', [w.org.id]))[0].id, { reason: 'again' })).rejects.toThrow(/already been undone/);
  });
  it('reverses what a rule or a person posted from a bank line, and forgets the rule', async () => {
    await importStatement(w.as('assistant'), w.bank, [{ date: '2026-10-06', description: 'CARD 1 STATIONERY SHOP', amount: -2_400 }]);
    const t = await line('CARD 1 STATIONERY SHOP');
    await codeLine(w.as('assistant'), t.id, { accountId: w.acc('7100'), departmentId: w.dept('OPS'), remember: 'STATIONERY SHOP' });
    const cost = async () => (await w.db.q("select coalesce(sum(amount),0) as n from ledger_lines where org_id = $1 and account_code = '7100'", [w.org.id]))[0].n;
    expect(await cost()).toBe(2_400);
    await unmatch(w.as('assistant'), t.id, 'That was a personal purchase');
    expect(await cost()).toBe(0);
    await agrees('2026-10-06', w.as('manager').today); await ok();
    const [rule] = await w.db.q('select id from bank_rules where org_id = $1', [w.org.id]);
    await expect(forgetRule(w.as('staff'), rule.id)).rejects.toThrow(/role/);
    await forgetRule(w.as('assistant'), rule.id); await expect(forgetRule(w.as('assistant'), rule.id)).rejects.toThrow(/already gone/);
    expect((await importStatement(w.as('assistant'), w.bank, [{ date: '2026-10-07', description: 'CARD 2 STATIONERY SHOP', amount: -900 }])).matched).toBe(0);
  });
  it('records a payment the bank returned: the invoice is owed again and the account details are checked before it is paid twice', async () => {
    const i = await captureInvoice(w.as('assistant'), { supplierId: w.supplier.clean, supplierRef: 'BC-77', invoiceDate: '2026-09-01', departmentId: w.dept('IT'), lines: [{ description: 'Deep clean', qty: 1, unitPrice: 50_000, taxCode: 'S', accountId: w.acc('7100') }] });
    await decideInvoice(w.as('holder'), i.id, true);
    const run = await proposeRun(w.as('assistant'), '2026-10-14', w.bank); await approveRun(w.as('manager'), run.id); await releaseRun(w.as('assistant'), run.id);
    const [p] = await w.db.q('select * from payments where org_id = $1', [w.org.id]);
    w.at('2026-10-16');
    expect((await importStatement(w.as('assistant'), w.bank, [{ date: '2026-10-15', description: `FP ${p.number}`, amount: -60_000 }])).matched).toBe(1);
    await expect(undoPayment(w.as('assistant'), p.id, { reason: 'Returned', date: '2026-10-16', returned: true })).rejects.toThrow(/role/);
    await expect(undoPayment(w.as('manager'), p.id, { reason: 'Never sent', date: '2026-10-16', returned: false })).rejects.toThrow(/did leave the bank/);
    await expect(undoPayment(w.as('manager'), p.id, { reason: 'Returned', date: '2026-10-01', returned: true })).rejects.toThrow(/between/);
    await undoPayment(w.as('manager'), p.id, { reason: 'Account closed.', date: '2026-10-16', returned: true });
    expect((await w.db.q('select paid, status from ap_invoices where id = $1', [i.id]))[0]).toEqual({ paid: 0, status: 'posted' });
    // The money going out stays matched. The money coming back matches the entry that undid the payment.
    expect((await importStatement(w.as('assistant'), w.bank, [{ date: '2026-10-16', description: `UNPAID ${p.number}`, amount: 60_000 }])).matched).toBe(1);
    expect((await line(`FP ${p.number}`)).journal_id).toBe(p.journal_id);
    await agrees('2026-10-13', '2026-10-14', '2026-10-15', '2026-10-16'); await ok();
    expect(await explain(w.as('assistant'), i.id)).toMatchObject({ stage: 'Approved', internal: expect.stringContaining('Account closed.'), external: expect.stringContaining('came back to us') });
    expect((await eligibility(w.as('assistant'), '2026-10-16')).find((e) => e.id === i.id)?.reason).toMatch(/not been verified/);
    expect(await w.db.q("select 1 from tasks where org_id = $1 and kind = 'verify_bank' and entity_id = $2 and status = 'open'", [w.org.id, w.supplier.clean])).toHaveLength(1);
    await verifyBank(w.as('manager'), w.supplier.clean, 'Spoke to their accounts team on the number we hold');
    const again = await proposeRun(w.as('assistant'), '2026-10-16', w.bank); await approveRun(w.as('manager'), again.id); expect(await releaseRun(w.as('assistant'), again.id)).toMatchObject({ left: 0, payments: [expect.any(String)], total: 60_000, currency: 'GBP' });
    expect((await explain(w.as('assistant'), i.id)).stage).toBe('Paid');
    const slips = (await trail(w.as('manager'), 'ap_invoice', i.id)).slips.filter((s) => s.stage === 'payment');
    expect(slips).toHaveLength(1); expect(slips[0].number).not.toBe(p.number);
    await ok();
  });
  it('leaves earlier months alone when a receipt from a closed month is undone', async () => {
    const [bank] = await w.db.q("select id, account_id from bank_accounts where org_id = $1 and id = $2", [w.org.id, w.bank]);
    const number = (await w.db.q('select number from ar_invoices where id = $1', [b]))[0].number;
    await importStatement(w.as('assistant'), w.bank, [{ date: '2026-10-08', description: `BGC ${number} CHQ`, amount: 120_000 }]);
    const [r] = await w.db.q("select * from receipts where org_id = $1 and cancelled_on is null", [w.org.id]);
    for (const t of await w.db.q('select id, amount from bank_transactions where org_id = $1 and journal_id is null', [w.org.id])) await codeLine(w.as('assistant'), t.id, { accountId: w.acc('7100'), departmentId: w.dept('OPS') });
    const before = { ar: await ledger(w, 'ar', '2026-10-31'), bank: await ledger(w, 'bank', '2026-10-31') };
    w.at('2026-11-12');
    const oct = (await periodFor(w.as('manager'), '2026-10-31'))!;
    for (const m of await w.db.q("select id from periods where org_id = $1 and end_date < $2 and status = 'open' order by start_date", [w.org.id, oct.start_date])) await closePeriod(w.as('manager'), m.id);
    await closePeriod(w.as('manager'), oct.id);
    await undoReceipt(w.as('assistant'), r.id, { reason: 'The cheque was returned unpaid.', returned: true, date: '2026-10-20' });
    const [u] = await w.db.q('select cancelled_on, cancel_reason from receipts where id = $1', [r.id]);
    expect(u).toEqual({ cancelled_on: '2026-11-01', cancel_reason: 'The cheque was returned unpaid.' });
    expect(await ledger(w, 'ar', '2026-10-31')).toBe(before.ar); expect(await ledger(w, 'bank', '2026-10-31')).toBe(before.bank);
    expect(await sale(b)).toEqual({ paid: 0, status: 'issued' });
    await agrees('2026-10-31', '2026-11-01', '2026-11-12'); await ok();
    // The line for the money that went back out can be found and matched by hand.
    await importStatement(w.as('assistant'), bank.id, [{ date: '2026-11-12', description: 'UNPAID CHEQUE', amount: -120_000 }]);
    const t = await line('UNPAID CHEQUE');
    if (!t.journal_id) { const c = await possible(w.as('assistant'), w.bank, [t.id]); await matchTo(w.as('assistant'), t.id, c[t.id][0].id); }
    expect((await line('UNPAID CHEQUE')).journal_id).toBeTruthy();
    await agrees('2026-11-12'); await ok();
  });
});
