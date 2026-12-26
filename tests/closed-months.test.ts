import { describe, expect, it } from 'vitest';
import { closeTo, joinery, book, answers, buy, taxAnswers } from './company';
import { type World, invariants, world } from './world';
import { closePeriod, grniSchedule } from '@/server/domain/close';
import { runDepreciation } from '@/server/domain/assets';
import { activity, balanceOf, periodFor, periods, submitJournal, trialBalance } from '@/server/domain/ledger';
import { captureInvoice, decideInvoice } from '@/server/domain/payables';
import { createRequisition, decideRequisition, recordReceipt } from '@/server/domain/purchasing';
import { createSale } from '@/server/domain/receivables';
import { adjustStock, movesOf, openStock, revalueStock, saveItem, stockAgrees } from '@/server/domain/stock';
import { beginAccounts, made, postTax, saveQuestions } from '@/server/domain/yearly';
import { saveTaxQuestions } from '@/server/domain/ct-return';

const ok = async (w: World) => expect(await invariants(w)).toEqual({ ok: true, why: [] });
const shut = async (w: World, day: string) => closePeriod(w.as('manager'), (await periodFor(w.as('manager'), day)).id);
const sell = (w: World, date: string, net = 100_000) => createSale(w.as('assistant'), { customerId: w.customer.harbour, date, lines: [{ description: 'Work', qty: 1, unitPrice: net, taxCode: 'S', accountId: w.acc('4000') }] });
/** A bill with no order, approved by the budget holder. Gives the day it went into the books. */
async function bill(w: World, date: string, ref: string): Promise<string> {
  const i = await captureInvoice(w.as('assistant'), { supplierId: w.supplier.clean, supplierRef: ref, invoiceDate: date, departmentId: w.dept('IT'), lines: [{ description: 'Deep clean', qty: 1, unitPrice: 50_000, taxCode: 'S', accountId: w.acc('7100') }] });
  await decideInvoice(w.as('holder'), i.id, true);
  return (await w.db.q('select j.date from journals j join ap_invoices i on i.journal_id = j.id where i.id = $1', [i.id]))[0].date;
}

describe('a date before the books begin', () => {
  it('goes into the first open month once later months are closed, so nothing changes behind them', async () => {
    const w = await world(), mgr = w.as('manager');
    await sell(w, '2026-09-10'); await shut(w, '2026-09-30');
    const months = (await periods(mgr)).length, before = await trialBalance(mgr, '2026-09-30');
    // The year was typed wrongly: it should have been 2026.
    expect(await bill(w, '2025-03-20', 'OLD-1')).toBe('2026-10-01');
    expect((await periods(mgr)).length).toBe(months);
    expect(await trialBalance(mgr, '2026-09-30')).toEqual(before);
    expect((await activity(mgr, '2026-04-01', '2026-10-14')).find((a) => a.code === '7100')!.amount).toBe(50_000);
    const s = await sell(w, '2024-12-31', 7_500);
    expect((await w.db.q('select j.date from journals j join ar_invoices i on i.journal_id = j.id where i.id = $1', [s.id]))[0].date).toBe('2026-10-01');
    expect((await periods(mgr)).length).toBe(months); await ok(w);
  });
  it('is refused for a journal, which has to be dated in an open month', async () => {
    const w = await world();
    await sell(w, '2026-09-10'); await shut(w, '2026-09-30');
    const lines = [{ accountId: w.acc('7040'), debit: 5_000 }, { accountId: w.acc('1200'), credit: 5_000 }];
    await expect(submitJournal(w.as('accountant'), { date: '2025-03-20', description: 'Old cost', lines })).rejects.toThrow('The books have no month for 20 Mar 2025, and one can\'t be added now that September 2026 is closed. Use a date in an open month.');
    await expect(submitJournal(w.as('accountant'), { date: '2026-09-20', description: 'Old cost', lines })).rejects.toThrow('September 2026 is closed. Use a date in an open period.');
  });
  it('still opens an earlier year while nothing has been closed', async () => {
    const w = await world();
    expect(await bill(w, '2025-03-20', 'OLD-1')).toBe('2025-03-20');
    expect((await periods(w.as('manager')))[0]).toMatchObject({ start_date: '2024-04-01', status: 'open' }); await ok(w);
  });
  it('doesn\'t fill a gap between two years once the later one is closed', async () => {
    const w = await world(), mgr = w.as('manager');
    await bill(w, '2022-05-20', 'OLD-1'); await sell(w, '2026-09-10');
    await shut(w, '2022-05-31'); await shut(w, '2026-09-30');
    expect(await bill(w, '2024-02-10', 'OLD-2')).toBe('2026-10-01');
    expect((await periods(mgr)).some((p) => p.fy === 2024)).toBe(false); await ok(w);
  });
});

describe('stock that moves with a date in a closed month', () => {
  /** Ten of an item held since August, with September closed. */
  async function ready(): Promise<{ w: World; id: string }> {
    const w = await world(), id = await saveItem(w.as('assistant'), { code: 'BOARD', name: 'Oak board', buyPrice: 40_00, supplierId: w.supplier.clean });
    await openStock(w.as('manager'), { itemId: id, qty: 10, value: 400_00, date: '2026-08-20' });
    await submitJournal(w.as('accountant'), { date: '2026-08-20', description: 'Where the stock came from', lines: [{ accountId: w.acc('2900'), debit: 400_00 }, { accountId: w.acc('3000'), credit: 400_00 }] });
    await w.db.q("update journals set status = 'posted', posted_at = nb_now() where status = 'pending'");
    await shut(w, '2026-08-31'); await sell(w, '2026-09-10'); await shut(w, '2026-09-30');
    return { w, id };
  }
  const agrees = async (w: World) => { for (const day of ['2026-08-31', '2026-09-30', '2026-10-14']) { const s = await stockAgrees(w.as('manager'), day); expect([day, s.items]).toEqual([day, s.ledger]); } };
  const last = async (w: World, id: string) => { const [m] = await movesOf(w.as('manager'), id, 1); return [m.kind, m.date, m.note]; };
  it('is on the stock list from the day its entry is, when it is written off or valued again', async () => {
    const { w, id } = await ready(), mgr = w.as('manager');
    await adjustStock(mgr, { itemId: id, qty: -4, date: '2026-09-20', reason: 'Broken' });
    expect(await last(w, id)).toEqual(['adjust', '2026-10-01', 'Broken, on 20 Sept 2026']); await agrees(w);
    await revalueStock(mgr, { itemId: id, value: 200_00, date: '2026-09-25', reason: 'Warped' });
    expect(await last(w, id)).toEqual(['adjust', '2026-10-01', 'Warped, on 25 Sept 2026']); await agrees(w);
    await adjustStock(mgr, { itemId: id, qty: -1, date: '2026-10-05', reason: 'Split' });
    expect(await last(w, id)).toEqual(['adjust', '2026-10-05', 'Split']); await agrees(w); await ok(w);
  });
  it('is on the stock list from the day its entry is, when it was delivered or already held', async () => {
    const { w, id } = await ready(), other = await saveItem(w.as('assistant'), { code: 'NAILS', name: 'Nails', buyPrice: 5_00 });
    await openStock(w.as('manager'), { itemId: other, qty: 2, value: 10_00, date: '2026-09-02' });
    expect(await last(w, other)).toEqual(['opening', '2026-10-01', 'Already held, on 2 Sept 2026']); await agrees(w);
    w.at('2026-09-12');
    const r = await createRequisition(w.as('staff'), { title: 'Boards', departmentId: w.dept('IT'), supplierId: w.supplier.clean, lines: [{ description: 'Oak board', qty: 5, unitPrice: 42_00, taxCode: 'S', accountId: w.acc('7100'), itemId: id }] });
    let d = await decideRequisition(w.as('holder'), r.id, true); if (!d.poId) d = await decideRequisition(w.as('manager'), r.id, true);
    w.at('2026-10-14');
    const [line] = await w.db.q('select id from po_lines where po_id = $1', [d.poId]);
    const g = await recordReceipt(w.as('staff'), d.poId!, [{ poLineId: line.id, qty: 5 }], '2026-09-28');
    expect((await w.db.q('select date from grns where id = $1', [g.id]))[0].date).toBe('2026-09-28');
    expect(await last(w, id)).toEqual(['receipt', '2026-10-01', `Delivered on ${g.number}, ${d.poNumber}`]); await agrees(w);
    expect((await grniSchedule(w.as('manager'))).map((x) => x.value)).toEqual([210_00]);
  });
});

describe('the tax put into a year that is closed', () => {
  async function year(): Promise<{ w: World; id: string }> {
    const w = await joinery('2026-06-20'), acc = w.as('accountant');
    await book(w, '2025-04-01', 'Shares issued', { 3000: -100 }); await buy(w, '2025-05-10', 'Panel saw', '0040', 12_000, 60);
    await book(w, '2025-09-30', 'The year', { 4000: -96_400, 5000: 31_200, 6000: 24_000, 7000: 9_600 });
    await runDepreciation(acc, (await periodFor(acc, '2026-03-31')).id); await closeTo(w, '2026-05-31');
    const id = await beginAccounts(acc, '2026-03-31'); await saveQuestions(acc, id, await answers(w, id, { told: { people: 2 } }));
    await saveTaxQuestions(acc, (await made(acc, id)).returns[0].id, taxAnswers());
    return { w, id };
  }
  it('is checked as closing that month would be, and says which later months it changes', async () => {
    const { w, id } = await year(), before = await balanceOf(w.as('manager'), w.acc('2240'), '2026-05-31');
    expect((await made(w.as('manager'), id)).opens).toEqual({ month: 'March 2026', later: ['April 2026', 'May 2026'] });
    const j = await postTax(w.as('manager'), id);
    expect(await balanceOf(w.as('manager'), w.acc('2240'), '2026-05-31')).toBe(before - j.amount);
    const [said] = await w.db.q("select summary from audit_log where org_id = $1 and entity_type = 'period' and action = 'reopened'", [w.org.id]);
    expect(said.summary).toBe(`March 2026 was opened to post ${j.number}, corporation tax for the year to 31 Mar 2026, and closed again. What is owed at the end of April 2026 to May 2026, which are closed as well, changes by the same amount.`);
    expect((await periods(w.as('manager'))).filter((p) => p.status === 'open' && p.start_date < '2026-06-01')).toEqual([]);
  });
  it('is refused when the month could no longer be closed with it in', async () => {
    const { w, id } = await year();
    // Somebody has set up a bank account on the tax account, so the entry would be one that no statement has.
    await w.db.q('insert into bank_accounts (org_id, name, account_id) values ($1,$2,$3)', [w.org.id, 'Tax savings', w.acc('2240')]);
    await expect(postTax(w.as('manager'), id)).rejects.toThrow('March 2026 couldn\'t be closed again with this entry in it. Tax savings reconciled: No statement has been imported for this month.');
    expect(await balanceOf(w.as('manager'), w.acc('2240'), '2026-05-31')).toBe(0);
    expect((await periods(w.as('manager'))).find((p) => p.name === 'March 2026')!.status).toBe('closed');
  });
});
