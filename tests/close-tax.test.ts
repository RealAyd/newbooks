import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { World, codes, invariants, world } from './world';
import { activity, decideJournal, periodFor, reverseManual, submitJournal, trialBalance } from '@/server/domain/ledger';
import { showMonth } from '@/lib/dates';
import { closeChecks, closePeriod, postAccrual, reopenPeriod, suggestAccruals } from '@/server/domain/close';
import { addAsset, chargeFor, disposeAsset, runDepreciation } from '@/server/domain/assets';
import { ctEstimate, ctFor, ctOn, declared, finaliseVat, pastReturns, provideTax, saveCtInputs, vatReturn } from '@/server/domain/tax';
import { CT_RATES, wdaRate, wdaWhy } from '@/server/filing/rates';
import { captureInvoice, decideInvoice } from '@/server/domain/payables';
import { createSale } from '@/server/domain/receivables';
import { saveContract } from '@/server/domain/contracts';
import { importStatement } from '@/server/domain/banking';
import { Asset } from '@/server/domain/assets';

describe('corporation tax rates', () => {
  it('uses the small profits rate up to £50,000 and the main rate above £250,000', () => {
    expect(ctOn(5_000_000).tax).toBe(950_000); expect(ctOn(25_000_000).tax).toBe(6_250_000); expect(ctOn(40_000_000).tax).toBe(10_000_000); expect(ctOn(-1).tax).toBe(0);
  });
  it('gives marginal relief of 3/200 of the distance to the upper limit', () => {
    // £100,000: 25% is £25,000, less 3/200 x £150,000 = £2,250.
    expect(ctOn(10_000_000)).toMatchObject({ tax: 2_275_000, relief: 225_000 });
    // It meets both rates at the limits, so there is no cliff edge.
    expect(ctOn(5_000_001).tax - ctOn(5_000_000).tax).toBeLessThanOrEqual(1); expect(ctOn(25_000_000).relief).toBe(0);
  });
  it('shares the limits between associated companies and reduces them for short periods', () => {
    expect(ctOn(5_000_000, 1)).toMatchObject({ relief: 112_500 }); expect(ctOn(3_000_000, 0, 6)).toMatchObject({ relief: 142_500 });
  });
  it('uses the rates in force on the dates, and shares out a year in which they change', () => {
    // Rates invented for this test: from 1 April 2027 the main rate is 30%, with no marginal relief left at £250,000 or more.
    const later = [...CT_RATES, { ...CT_RATES[0], from: '2027-04-01', main: 3000, small: 2000 }], on = (profit: number, start: string, end: string) => ctFor(profit, 0, start, end, later);
    expect(on(40_000_000, '2026-04-01', '2027-03-31')).toEqual({ tax: 10_000_000, relief: 0, how: 'Main rate, 25%' });
    expect(on(40_000_000, '2027-04-01', '2028-03-31')).toEqual({ tax: 12_000_000, relief: 0, how: 'Main rate, 30%' });
    // 90 of the 365 days of 2027 come before the change: £98,630.14 at 25% and £301,369.86 at 30%.
    expect(on(40_000_000, '2027-01-01', '2027-12-31')).toEqual({ tax: 2_465_754 + 9_041_096, relief: 0, how: '£98,630.14 from 1 Jan 2027 to 31 Mar 2027: Main rate, 25%. £301,369.86 from 1 Apr 2027 to 31 Dec 2027: Main rate, 30%' });
    // The limits are shared out too, so £40,000 is small on both sides of the change.
    expect(on(4_000_000, '2027-01-01', '2027-12-31').tax).toBe(Math.round(986_301 * 0.19) + Math.round(3_013_699 * 0.2));
    expect(on(-5, '2027-01-01', '2027-12-31')).toMatchObject({ tax: 0 });
    // Splitting a year at the same rates changes nothing but the pennies.
    const same = [...CT_RATES, { ...CT_RATES[0], from: '2027-04-01' }];
    for (const p of [3_000_000, 5_000_001, 10_000_000, 24_999_999, 60_000_000]) expect(Math.abs(ctFor(p, 0, '2027-01-01', '2027-12-31', same).tax - ctOn(p).tax)).toBeLessThanOrEqual(2);
  });
  it('uses HMRC\'s hybrid writing-down rate for a year that straddles 1 April 2026', () => {
    expect(wdaRate('2025-04-01', '2026-03-31')).toBe(1800); expect(wdaRate('2026-04-01', '2027-03-31')).toBe(1400);
    expect(wdaRate('2026-01-01', '2026-12-31')).toBe(1499);
    expect([wdaWhy('2025-04-01', '2026-03-31'), wdaWhy('2026-04-01', '2027-03-31')]).toEqual(['', '']);
    expect(wdaWhy('2026-01-01', '2026-12-31')).toBe('This is HMRC\'s hybrid rate, because the year includes the change from 18% to 14% on 1 April 2026.');
    // The next cut has only been announced.
    expect(wdaWhy('2027-01-01', '2027-12-31')).toBe('This is HMRC\'s hybrid rate, because the year includes the change from 14% to 12% on 1 April 2027. The cut to 12% was announced in the Budget of autumn 2026 and wasn\'t law when this was checked.');
    expect(wdaWhy('2027-04-01', '2028-03-31')).toBe('The cut to 12% was announced in the Budget of autumn 2026 and wasn\'t law when this was checked.');
  });
});

describe('month end, assets and VAT', () => {
  let w: World;
  beforeAll(async () => {
    w = await world({ today: '2026-10-14' });
    await saveContract(w.as('accountant'), { title: 'Cleaning', supplierId: w.supplier.clean, start: '2026-04-01', end: '2027-03-31', noticeDays: 30, autoRenews: false, annualValue: 960_000 });
    for (const m of ['06', '07', '08']) await captureInvoice(w.as('assistant'), { supplierId: w.supplier.clean, supplierRef: `BW-${m}`, invoiceDate: `2026-${m}-28`, departmentId: w.dept('OPS'), lines: [{ description: 'Cleaning', qty: 1, unitPrice: 80_000, taxCode: 'S', accountId: w.acc('7040') }] });
  });
  afterAll(() => w.db.close());
  const ok = async () => expect(await invariants(w)).toEqual({ ok: true, why: [] });
  const sept = () => periodFor(w.as('manager'), '2026-09-30');

  it('keeps preparing and approving a journal apart', async () => {
    const j = await submitJournal(w.as('manager'), { date: '2026-09-30', description: 'Bonus provision', lines: [{ accountId: w.acc('6000'), debit: 500_000, departmentId: w.dept('IT') }, { accountId: w.acc('2120'), credit: 500_000 }] });
    await expect(decideJournal(w.as('manager'), j.id, true)).rejects.toThrow(/You prepared/);
    expect((await closeChecks(w.as('manager'), await sept())).find((c) => c.key === 'journals')!.state).toBe('todo');
    await decideJournal(w.as('director'), j.id, true);
    await expect(submitJournal(w.as('accountant'), { date: '2026-09-30', description: 'x', lines: [{ accountId: w.acc('2100'), debit: 1 }, { accountId: w.acc('6000'), credit: 1 }] })).rejects.toThrow(/kept in step/);
    await expect(submitJournal(w.as('accountant'), { date: '2026-09-30', description: 'x', lines: [{ accountId: w.acc('6000'), debit: 100 }, { accountId: w.acc('2120'), credit: 99 }] })).rejects.toThrow(/does not balance/);
  });
  it('notices a regular bill that has not arrived, accrues it and reverses it next month', async () => {
    const [a] = await suggestAccruals(w.as('accountant'), await sept());
    expect(a).toMatchObject({ supplier: 'Brightway Cleaning Ltd', amount: 80_000 });
    await postAccrual(w.as('accountant'), (await sept()).id, a.key);
    expect(await suggestAccruals(w.as('accountant'), await sept())).toEqual([]);
    const bal = async (d: string) => (await trialBalance(w.as('manager'), d)).find((x) => x.code === '7040')!.balance;
    expect(await bal('2026-09-30')).toBe(320_000); expect(await bal('2026-10-01')).toBe(240_000); await ok();
  });
  it('still spots a missing bill after an earlier one came late, and takes the accrual out when the bill arrives', async () => {
    const v = await world({ today: '2026-10-14' }), bill = async (date: string, ref: string, amount: number, description = `Electricity, ${showMonth(ref + '-01')}`) => {
      const r = await captureInvoice(v.as('assistant'), { supplierId: v.supplier.small, supplierRef: ref, invoiceDate: date, departmentId: v.dept('IT'), lines: [{ description, qty: 1, unitPrice: amount, taxCode: 'Z', accountId: v.acc('7020') }] });
      await decideInvoice(v.as('holder'), r.id, true);
    };
    // July's bill came in August, so August holds two and July holds none.
    await bill('2026-08-03', '2026-07', 90_000); await bill('2026-08-14', '2026-08', 100_000); await bill('2026-06-12', '2026-06', 110_000);
    const p = await periodFor(v.as('manager'), '2026-09-30'), a = (await suggestAccruals(v.as('accountant'), p)).find((x) => x.accountId === v.acc('7020'))!;
    expect(a).toMatchObject({ amount: 100_000, description: expect.stringContaining('Electricity, September 2026') });
    await postAccrual(v.as('accountant'), p.id, a.key);
    const cost = async (from: string, to: string) => (await activity(v.as('manager'), from, to)).find((x) => x.code === '7020')!.amount;
    expect([await cost('2026-09-01', '2026-09-30'), await cost('2026-10-01', '2026-10-31')]).toEqual([100_000, -100_000]);
    // An unrelated bill on the same account leaves it alone. The electricity bill replaces it.
    await bill('2026-09-20', 'METER-1', 5_000, 'New meter fitted');
    expect(await cost('2026-09-01', '2026-09-30')).toBe(105_000);
    await bill('2026-09-28', '2026-09', 104_000);
    expect([await cost('2026-09-01', '2026-09-30'), await cost('2026-10-01', '2026-10-31')]).toEqual([109_000, 0]);
    expect((await trialBalance(v.as('manager'), '2026-09-30')).find((x) => x.code === '2120')?.balance ?? 0).toBe(0);
    expect(await invariants(v)).toEqual({ ok: true, why: [] });
  });
  it('depreciates in equal parts that add back to the cost', async () => {
    const a = { acquired: '2026-04-10', cost: 100_000, residual: 0, life_months: 36, accumulated: 0, disposed_on: null } as Asset;
    expect(chargeFor(a, '2026-04-30')).toBe(2_778); expect(chargeFor({ ...a, accumulated: 2_778 }, '2026-05-31')).toBe(2_778); expect(chargeFor(a, '2030-01-31')).toBe(100_000);
    const id = await addAsset(w.as('accountant'), { name: 'Plotter', costAccountId: w.acc('0020'), acquired: '2026-07-15', cost: 360_000, lifeMonths: 36, departmentId: w.dept('IT') });
    await submitJournal(w.as('accountant'), { date: '2026-07-15', description: 'Plotter bought', lines: [{ accountId: w.acc('0020'), debit: 360_000 }, { accountId: w.acc('1200'), credit: 360_000 }] }).then((j) => decideJournal(w.as('manager'), j.id, true));
    // July and August were missed, so September catches up.
    expect(await runDepreciation(w.as('accountant'), (await sept()).id)).toEqual({ count: 1, total: 30_000 });
    expect((await runDepreciation(w.as('accountant'), (await sept()).id)).count).toBe(0);
    await disposeAsset(w.as('accountant'), id, '2026-10-05', 300_000, w.bank, 'Sold to a local printer');
    const [j] = await w.db.q("select id from journals where source = 'disposal'");
    expect(await codes(w, j.id)).toEqual({ '0020': -360_000, '0021': 30_000, 1200: 300_000, 4920: 30_000 }); await ok();
  });
  it('closes only when everything is explained, and in order', async () => {
    await expect(closePeriod(w.as('assistant'), (await sept()).id)).rejects.toThrow(/role/);
    await expect(closePeriod(w.as('manager'), (await sept()).id)).rejects.toThrow(/earlier months closed/);
    for (const m of ['2026-06-30', '2026-07-31']) {
      if (m === '2026-07-31') { await expect(closePeriod(w.as('manager'), (await periodFor(w.as('manager'), m)).id)).rejects.toThrow(/reconciled/); await importStatement(w.as('assistant'), w.bank, [{ date: '2026-07-16', description: 'PLOTTER', amount: -360_000 }]); }
      await closePeriod(w.as('manager'), (await periodFor(w.as('manager'), m)).id);
    }
    for (const m of ['2026-08-31', '2026-09-30']) await closePeriod(w.as('manager'), (await periodFor(w.as('manager'), m)).id);
    await expect(submitJournal(w.as('accountant'), { date: '2026-09-30', description: 'late', lines: [{ accountId: w.acc('6000'), debit: 1 }, { accountId: w.acc('2120'), credit: 1 }] })).rejects.toThrow(/September 2026 is closed/);
  });
  it('posts a late invoice in the open month but keeps its own date for VAT', async () => {
    const i = await captureInvoice(w.as('assistant'), { supplierId: w.supplier.clean, supplierRef: 'BW-09', invoiceDate: '2026-09-28', departmentId: w.dept('OPS'), lines: [{ description: 'Cleaning', qty: 1, unitPrice: 80_000, taxCode: 'S', accountId: w.acc('7040') }] });
    const [j] = await w.db.q('select j.date from ap_invoices i join journals j on j.id = i.journal_id where i.id = $1', [i.id]);
    expect(j.date).toBe('2026-10-01');
    const v = await vatReturn(w.as('manager'), '2026-07-01', '2026-09-30');
    expect(v).toMatchObject({ box1: 0, box4: 64_000, box5: -64_000, box7: 320_000, difference: 0 });
    expect(v.warnings[0]).toMatch(/1 item dated before/);
  });
  it('finalises a return once, then carries late items into the next', async () => {
    await createSale(w.as('assistant'), { customerId: w.customer.harbour, date: '2026-09-15', lines: [{ description: 'Works', qty: 1, unitPrice: 1_000_000, taxCode: 'S', accountId: w.acc('4000') }, { description: 'Grant', qty: 1, unitPrice: 50_000, taxCode: 'O', accountId: w.acc('4900') }] });
    expect(await vatReturn(w.as('manager'), '2026-07-01', '2026-09-30')).toMatchObject({ box1: 200_000, box4: 64_000, box5: 136_000, box6: 1_000_000, difference: 0 });
    await finaliseVat(w.as('manager'), '2026-07-01', '2026-09-30');
    await expect(finaliseVat(w.as('manager'), '2026-07-01', '2026-09-30')).rejects.toThrow(/already been finalised/);
    await captureInvoice(w.as('assistant'), { supplierId: w.supplier.clean, supplierRef: 'BW-09X', invoiceDate: '2026-09-29', departmentId: w.dept('OPS'), lines: [{ description: 'Cleaning', qty: 1, unitPrice: 80_000, taxCode: 'S', accountId: w.acc('7040') }] });
    w.at('2027-01-05');
    expect(await vatReturn(w.as('manager'), '2026-10-01', '2026-12-31')).toMatchObject({ box1: 0, box4: 16_000, difference: 0 });
    // The finished return still shows what was on it, and only that.
    const [p, ...rest] = await pastReturns(w.as('manager')), on = await declared(w.as('manager'), p), add = (t: string) => on.filter((d) => d.type === t).reduce((a, d) => a + d.vat, 0);
    expect(rest).toEqual([]); expect([p.start_date, p.end_date, p.by, p.boxes.box5]).toEqual(['2026-07-01', '2026-09-30', 'manager', 136_000]);
    expect([add('sale'), add('purchase')]).toEqual([p.boxes.box1, p.boxes.box4]); expect(on.some((d) => d.number.includes('BW-09X'))).toBe(false);
    const tb = await trialBalance(w.as('manager'), '2026-12-31'); expect(tb.find((x) => x.code === '2202')!.balance).toBe(-136_000); await ok();
  });
  it('reopens in reverse order, with a reason on record', async () => {
    const aug = await periodFor(w.as('manager'), '2026-08-01');
    await expect(reopenPeriod(w.as('manager'), aug.id, 'Error')).rejects.toThrow(/Reopen September 2026 first/);
    await reopenPeriod(w.as('manager'), (await sept()).id, 'Missed invoice');
    expect((await w.db.q("select summary from audit_log where action = 'reopened'"))[0].summary).toContain('Missed invoice');
  });
  it('estimates corporation tax from the ledger with every adjustment shown', async () => {
    w.at('2027-04-20');
    await captureInvoice(w.as('assistant'), { supplierId: w.supplier.small, supplierRef: 'ENT-1', invoiceDate: '2027-02-10', lines: [{ description: 'Dinner', qty: 1, unitPrice: 20_000, taxCode: 'S', accountId: w.acc('7210') }] }).then((i) => import('@/server/domain/payables').then((m) => m.decideInvoice(w.as('manager'), i.id, true)));
    await w.db.q('delete from budgets where org_id = $1', [w.org.id]);
    await saveCtInputs(w.as('accountant'), 2027, { associated: 0, losses: 0, pool: 1_000_000, adjustments: [] });
    const fresh = { ...w.as('manager'), org: (await w.db.q('select * from organisations where id = $1', [w.org.id]))[0] };
    const r = await ctEstimate(fresh, 2027);
    const step = (l: string) => r.steps.find((s) => s.label.startsWith(l))?.amount;
    // 1,050,000 income - 500,000 bonus - 5 x 80,000 cleaning - 24,000 dinner - 30,000 depreciation - 30,000 loss.
    // The loss: cost 360,000 less 30,000 depreciation leaves 330,000, sold for 300,000.
    expect(step('Profit before tax')).toBe(66_000);
    expect(step('Add back depreciation')).toBe(60_000); expect(step('Add back costs')).toBe(24_000);
    expect(step('Annual investment')).toBe(-360_000);
    // Pool 1,000,000 less 300,000 proceeds, at 14%.
    expect(step('Writing-down')).toBe(-98_000);
    expect(r).toMatchObject({ taxable: 66_000 + 60_000 + 24_000 - 360_000 - 98_000, tax: 0, payBy: '2028-01-01', fileBy: '2028-03-31' });
  });
  it('posts the tax charge once', async () => {
    const j = await submitJournal(w.as('accountant'), { date: '2027-03-31', description: 'Extra income', lines: [{ accountId: w.acc('1200'), debit: 10_308_000 }, { accountId: w.acc('4900'), credit: 10_308_000 }] });
    await decideJournal(w.as('manager'), j.id, true);
    const fresh = { ...w.as('manager'), org: (await w.db.q('select * from organisations where id = $1', [w.org.id]))[0] };
    expect(await provideTax(fresh, 2027, '2027-03-31')).toMatchObject({ amount: 2_275_000 });
    const left = (await w.db.q("select count(*)::int as n from periods where org_id = $1 and fy = 2027 and status = 'open'", [w.org.id]))[0].n;
    expect(left).toBeGreaterThan(0); expect((await ctEstimate(fresh, 2027)).assumptions[1]).toMatch(/(2027 (is|are)|months of the year are) still open, so the profit can change\.$/);
    await expect(provideTax(fresh, 2027, '2027-03-31')).rejects.toThrow(/already holds/);
    await expect(reverseManual(w.as('manager'), (await w.db.q("select id from journals where source = 'vat_return'"))[0].id, '2027-04-01', 'x')).rejects.toThrow(/another document/); await ok();
  });
  it('says when HMRC wants the tax in instalments, at a limit that associated companies share', async () => {
    const at = async (associated: number) => { await saveCtInputs(w.as('accountant'), 2027, { associated, losses: 0, pool: 1_000_000, adjustments: [] }); return ctEstimate({ ...w.as('manager'), org: (await w.db.q('select * from organisations where id = $1', [w.org.id]))[0] }, 2027); };
    // A profit of £100,000 is nowhere near £1.5 million alone, and exactly the limit when fifteen companies share it. Sixteen take it over.
    expect(await at(0)).toMatchObject({ taxable: 10_000_000, instalments: false }); expect((await at(14)).instalments).toBe(false);
    const r = await at(15); expect(r.instalments).toBe(true); expect(r.assumptions.join(' ')).toContain('The profit is over £93,750, which is £1.5 million shared between 16 companies. HMRC normally wants the tax in instalments then, starting before the year ends.');
    expect((await at(0)).assumptions.join(' ')).not.toContain('instalments');
  });
  it('rolls last year into reserves without a closing journal', async () => {
    const before = await trialBalance(w.as('manager'), '2027-03-31'), after = await trialBalance(w.as('manager'), '2027-04-01');
    const pl = before.filter((a) => a.type === 'income' || a.type === 'expense').reduce((x, a) => x + a.balance, 0);
    expect(after.find((a) => a.code === '3100')!.balance).toBe(before.find((a) => a.code === '3100')!.balance + pl);
    expect(after.filter((a) => a.type === 'income').every((a) => a.balance === 0)).toBe(true);
  });
});
