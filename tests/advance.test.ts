import { beforeAll, describe, expect, it } from 'vitest';
import { World, codes, invariants, world } from './world';
import { addAdvance, advanceMovement, changeAdvance, coversFor, finished, getAdvance, keepWhole, leaveAdvance, monthsOf, movesDue, offSchedule, postAdvance, resumeAdvance, schedule, shareOut, shareOutNow, stopAdvance, suggestAdvance, toCheck, unusedAt } from '@/server/domain/advance';
import { closeChecks, closePeriod, suggestAccruals } from '@/server/domain/close';
import { balanceOf, decideJournal, periodFor, submitJournal } from '@/server/domain/ledger';
import { captureInvoice, decideInvoice } from '@/server/domain/payables';
import { createRequisition, decideRequisition, recordReceipt } from '@/server/domain/purchasing';
import { createSale } from '@/server/domain/receivables';
import { ctxFor, saveOrg, saveSettings } from '@/server/org';
import { vatReturn } from '@/server/domain/tax';
import { trail } from '@/server/domain/trail';
import { ask } from '@/server/assistant';
import { run } from '@/server/reports';
import { type Day, addDays, addMonths, endOfMonth, startOfMonth } from '@/lib/dates';
import { sum } from '@/lib/money';

const month = (w: World, day: Day) => periodFor(w.as('manager'), day);
/** A bill for IT with no order, approved by whoever holds the budget. Gives back the key of its one line. */
async function bill(w: World, ref: string, date: Day, description: string, amount: number, o: { code?: string; tax?: string; credits?: string; approve?: boolean } = {}): Promise<{ id: string; key: string }> {
  const r = await captureInvoice(w.as('assistant'), { kind: o.credits ? 'credit_note' : 'invoice', creditsRef: o.credits, supplierId: w.supplier.screens, supplierRef: ref, invoiceDate: date, departmentId: w.dept('IT'), lines: [{ description, qty: 1, unitPrice: amount, taxCode: o.tax ?? 'Z', accountId: w.acc(o.code ?? '7110') }] });
  if (o.approve !== false && r.status === 'approval') await decideInvoice(w.as('holder'), r.id, true);
  return { id: r.id, key: `bill:${(await w.db.q('select id from ap_invoice_lines where invoice_id = $1', [r.id]))[0].id}` };
}
const at = async (w: World, code: string, day: Day) => balanceOf(w.as('manager'), w.acc(code), day);
const ok = async (w: World) => expect(await invariants(w)).toEqual({ ok: true, why: [] });

describe('a cost paid in advance', () => {
  let w: World, key: string, id: string;
  beforeAll(async () => { w = await world({ today: '2026-10-14' }); key = (await bill(w, 'LIC-1', '2026-07-09', 'Drawing licences, 1 July 2026 to 30 June 2027', 1_200_00, { tax: 'S' })).key; });

  it('is noticed from the words on the bill', async () => {
    const [s, ...rest] = await suggestAdvance(w.as('accountant'), await month(w, '2026-07-31'));
    expect(s).toMatchObject({ key, kind: 'cost', party: 'Northlight Displays Ltd', ref: 'LIC-1', amount: 1_200_00, from: '2026-07-01', to: '2027-06-30', later: 1_100_00 }); expect(rest).toEqual([]);
    const check = (await closeChecks(w.as('manager'), await month(w, '2026-07-31'))).find((k) => k.key === 'advance')!;
    expect(check).toMatchObject({ state: 'note', detail: '1 bill or sale covers later months, with £1,100.00 that belongs to them.' });
  });
  it('puts the later part aside, and charges a twelfth each month after that', async () => {
    const r = await shareOutNow(w.as('accountant'), (await month(w, '2026-07-31')).id, [{ key, from: '2026-07-01', to: '2027-06-30' }]);
    expect(r).toMatchObject({ count: 1, aside: 1_100_00, used: 0 });
    [{ id }] = await schedule(w.as('accountant'), '2026-07-31');
    expect([await at(w, '7110', '2026-07-31'), await at(w, '1150', '2026-07-31')]).toEqual([100_00, 1_100_00]);
    // Nothing more is due until the month changes, and posting twice does nothing.
    expect(await postAdvance(w.as('accountant'), (await month(w, '2026-07-31')).id)).toMatchObject({ count: 0 });
    expect((await closeChecks(w.as('manager'), await month(w, '2026-08-31'))).find((k) => k.key === 'advance')).toMatchObject({ state: 'todo', detail: '£100.00 to move between months, on 1 item.' });
    await postAdvance(w.as('accountant'), (await month(w, '2026-08-31')).id);
    expect([await at(w, '7110', '2026-08-31'), await at(w, '1150', '2026-08-31')]).toEqual([200_00, 1_000_00]); await ok(w);
  });
  it('keeps the department and supplier, and leaves VAT alone', async () => {
    const [l] = await w.db.q("select l.department_id, l.supplier_id, l.description, l.debit, l.source, j.created_by from ledger_lines l join journals j on j.id = l.journal_id where l.org_id = $1 and l.source = 'prepayment' and l.account_id = $2 and l.date = '2026-08-31'", [w.org.id, w.acc('7110')]);
    expect(l).toMatchObject({ department_id: w.dept('IT'), supplier_id: w.supplier.screens, description: 'Drawing licences, 1 July 2026 to 30 June 2027', debit: 100_00 });
    expect(await vatReturn(w.as('manager'), '2026-07-01', '2026-09-30')).toMatchObject({ box4: 240_00, box7: 1_200_00, difference: 0 });
  });
  it('catches up a month that was missed', async () => {
    // September was never posted. October takes both.
    expect(await movesDue(w.as('accountant'), await month(w, '2026-10-31'))).toMatchObject([{ id, move: -200_00 }]);
    await postAdvance(w.as('accountant'), (await month(w, '2026-10-31')).id);
    // If September is posted afterwards, October gives its extra back.
    await postAdvance(w.as('accountant'), (await month(w, '2026-09-30')).id);
    expect(await movesDue(w.as('accountant'), await month(w, '2026-10-31'))).toMatchObject([{ id, move: 100_00 }]);
    await postAdvance(w.as('accountant'), (await month(w, '2026-10-31')).id);
    expect([await at(w, '1150', '2026-09-30'), await at(w, '1150', '2026-10-31'), await at(w, '7110', '2026-10-31')]).toEqual([900_00, 800_00, 400_00]); await ok(w);
  });
  it('can\'t be posted to a month that hasn\'t started, or by someone who may not post', async () => {
    await expect(postAdvance(w.as('accountant'), (await month(w, '2026-11-30')).id)).rejects.toThrow(/hasn't started/);
    for (const who of ['staff', 'holder', 'auditor', 'ceo']) await expect(shareOut(w.as(who), key, '2026-07-01', '2027-06-30')).rejects.toThrow(/role|allowed|permission/i);
    await expect(shareOut(w.as('accountant'), key, '2026-07-01', '2027-06-30')).rejects.toThrow(/already shared out/);
  });
  it('takes new dates from the next month end, without touching months gone by', async () => {
    await expect(changeAdvance(w.as('accountant'), id, { from: '2026-07-01', to: '2026-12-31', amount: 1_200_00, why: '' })).rejects.toThrow(/Say why/);
    await expect(changeAdvance(w.as('accountant'), id, { from: '2026-07-01', to: '2026-12-31', amount: 1_200_01, why: 'x' })).rejects.toThrow(/can't be more than the line/);
    await changeAdvance(w.as('accountant'), id, { from: '2026-07-01', to: '2026-12-31', amount: 1_200_00, why: 'The licences end in December' });
    // Four of six months are used by the end of October, so £400 should be left and £800 is held.
    expect(await movesDue(w.as('accountant'), await month(w, '2026-10-31'))).toMatchObject([{ move: -400_00 }]);
    await postAdvance(w.as('accountant'), (await month(w, '2026-10-31')).id);
    expect(await at(w, '7110', '2026-10-31')).toBe(800_00); await ok(w);
  });
  it('charges whatever is left when it is stopped, and can start again', async () => {
    await stopAdvance(w.as('accountant'), id, '2026-10-20', 'Cancelled');
    await expect(changeAdvance(w.as('accountant'), id, { from: '2026-07-01', to: '2026-12-31', amount: 1, why: 'x' })).rejects.toThrow(/Start it again/);
    await postAdvance(w.as('accountant'), (await month(w, '2026-10-31')).id);
    expect([await at(w, '7110', '2026-10-31'), await at(w, '1150', '2026-10-31')]).toEqual([1_200_00, 0]); expect(await schedule(w.as('accountant'), '2026-10-31')).toEqual([]);
    await resumeAdvance(w.as('accountant'), id); await postAdvance(w.as('accountant'), (await month(w, '2026-10-31')).id);
    expect(await at(w, '1150', '2026-10-31')).toBe(400_00); await ok(w);
  });
  it('shows each month\'s share, and every journal that moved it', async () => {
    const m = await monthsOf(w.as('auditor'), await getAdvance(w.as('auditor'), id));
    expect(m.map((x) => [x.month.slice(0, 7), x.share, x.left])).toEqual([['2026-07', 200_00, 1_000_00], ['2026-08', 200_00, 800_00], ['2026-09', 200_00, 600_00], ['2026-10', 200_00, 400_00], ['2026-11', 200_00, 200_00], ['2026-12', 200_00, 0]]);
    expect(m.map((x) => x.posted.map((p) => p.amount))).toEqual([[1_100_00], [-100_00], [-100_00], [-200_00, 100_00, -400_00, -400_00, 400_00], [], []]);
    expect((await advanceMovement(w.as('auditor'), '2026-10-01', '2026-10-31')).map(({ start, aside, used, end }) => ({ start, aside, used, end }))).toEqual([{ start: 900_00, aside: 500_00, used: 1_000_00, end: 400_00 }]);
  });
  it('says so when somebody posts to prepayments by hand', async () => {
    expect((await offSchedule(w.as('manager'), '2026-10-31')).map((o) => o.difference)).toEqual([0, 0]);
    const j = await submitJournal(w.as('accountant'), { date: '2026-10-31', description: 'Deposit', lines: [{ accountId: w.acc('1150'), debit: 50_00 }, { accountId: w.acc('7600'), credit: 50_00 }] }); await decideJournal(w.as('manager'), j.id, true);
    expect((await closeChecks(w.as('manager'), await month(w, '2026-10-31'))).find((k) => k.key === 'advance')).toMatchObject({ state: 'note', detail: 'Prepayments has £450.00 in the ledger and £400.00 on the schedule.' });
  });
});

describe('what is suggested', () => {
  let w: World; const found = async (day: Day) => (await suggestAdvance(w.as('accountant'), await month(w, day))).map((s) => s.ref);
  beforeAll(async () => { w = await world({ today: '2026-10-14' }); });
  it('leaves out small amounts, bills for their own month, equipment, credited bills and anything not in the ledger', async () => {
    await bill(w, 'A', '2026-09-03', 'Hosting, September 2026', 900_00); await bill(w, 'B', '2026-09-03', 'Domain name, 12 months from 1 September 2026', 109_00);
    await bill(w, 'C', '2026-09-03', 'Support plan, year from 1 September 2026', 2_400_00, { approve: false }); await bill(w, 'D', '2026-09-03', 'Screen wall, warranty to 31 August 2029', 9_000_00, { code: '0020' });
    await bill(w, 'E', '2026-09-03', 'Font licences, year from 1 September 2026', 600_00); await bill(w, 'E-CR', '2026-09-20', 'Font licences, ordered in error', 600_00, { credits: 'E' });
    await bill(w, 'F', '2026-09-03', 'Backup service, year from 1 September 2026', 600_00);
    await createSale(w.as('assistant'), { customerId: w.customer.harbour, date: '2026-09-05', lines: [{ description: 'Care plan, 12 months from 1 September 2026', qty: 1, unitPrice: 1_200_00, taxCode: 'S', accountId: w.acc('4010') }] }, false);
    expect(await found('2026-09-30')).toEqual(['F']);
  });
  it('takes the smallest amount worth sharing from Settings', async () => {
    await saveSettings(w.as('manager'), { advanceFrom: 50_00 }); const c = { ...w.as('accountant'), org: { ...w.org, settings: { ...w.org.settings, advanceFrom: 50_00 } } };
    expect((await suggestAdvance(c, await month(w, '2026-09-30'))).map((s) => s.ref)).toEqual(['B', 'F']);
  });
  it('remembers a bill that was left whole, and still lets it be shared out', async () => {
    const [{ key }] = await suggestAdvance(w.as('accountant'), await month(w, '2026-09-30'));
    await keepWhole(w.as('accountant'), key); expect(await found('2026-09-30')).toEqual([]);
    await shareOut(w.as('accountant'), key, '2026-09-01', '2027-08-31'); expect(await movesDue(w.as('accountant'), await month(w, '2026-09-30'))).toMatchObject([{ ref: 'F', move: 550_00 }]);
  });
  it('refuses what can\'t be shared', async () => {
    const own = (await bill(w, 'G', '2026-09-09', 'Rent of a printer', 300_00)).key, wait = (await bill(w, 'H', '2026-09-09', 'Annual scanning plan', 300_00, { approve: false })).key, kit = (await bill(w, 'I', '2026-09-09', 'Server', 3_000_00, { code: '0020' })).key;
    const t = w.as('accountant');
    await expect(shareOut(t, own, '2026-08-01', '2026-09-30')).rejects.toThrow(/All of it falls by the end of September 2026/); await expect(shareOut(t, own, '2026-10-01', '2026-09-30')).rejects.toThrow(/on or after/);
    await expect(shareOut(t, own, '2026-10-01', '2046-09-30')).rejects.toThrow(/ten years/); await expect(shareOut(t, own, '2026-10-01', '2026-11-30', 300_01)).rejects.toThrow(/can't be more/);
    await expect(shareOut(t, wait, '2026-09-01', '2027-08-31')).rejects.toThrow(/isn't in the ledger yet/); await expect(shareOut(t, kit, '2026-09-01', '2027-08-31')).rejects.toThrow(/isn't a cost/);
    await expect(shareOut(t, 'bill:nonsense', '2026-09-01', '2027-08-31')).rejects.toThrow(/not found/);
    const other = await world({ db: w.db, name: 'Another Ltd' }); await expect(shareOut(other.as('accountant'), own, '2026-09-01', '2027-08-31')).rejects.toThrow(/not found/);
  });
  it('accrues only the part of a waiting bill that belongs to the months gone by', async () => {
    const v = await world({ today: '2026-10-14' });
    await bill(v, 'Q', '2026-09-02', 'Data service, quarter from September 2026', 900_00, { approve: false }); await bill(v, 'R', '2026-09-28', 'Data service, October 2026', 300_00, { approve: false });
    expect((await suggestAccruals(v.as('accountant'), await month(v, '2026-09-30'))).map((a) => [a.description, a.amount])).toEqual([['Northlight Displays Ltd Q: Data service, quarter from September 2026', 300_00]]);
  });
});

describe('income received in advance, orders and entries by hand', () => {
  let w: World; beforeAll(async () => { w = await world({ today: '2026-10-14' }); });
  it('keeps income back until the month it is earned', async () => {
    await createSale(w.as('assistant'), { customerId: w.customer.council, date: '2026-08-20', lines: [{ description: 'Care plan, 1 September 2026 to 30 November 2026', qty: 1, unitPrice: 3_000_00, taxCode: 'S', accountId: w.acc('4010'), departmentId: w.dept('OPS') }, { description: 'Survey, August 2026', qty: 1, unitPrice: 500_00, taxCode: 'S', accountId: w.acc('4010') }] });
    const [s, ...rest] = await suggestAdvance(w.as('accountant'), await month(w, '2026-08-31')); expect(rest).toEqual([]); expect(s).toMatchObject({ kind: 'income', party: 'Eastmere Council', later: 3_000_00 });
    await shareOutNow(w.as('accountant'), (await month(w, '2026-08-31')).id, [s]);
    expect([await at(w, '4010', '2026-08-31'), await at(w, '2130', '2026-08-31')]).toEqual([-500_00, -3_000_00]);
    await postAdvance(w.as('accountant'), (await month(w, '2026-09-30')).id);
    expect([await at(w, '4010', '2026-09-30'), await at(w, '2130', '2026-09-30')]).toEqual([-1_500_00, -2_000_00]); await ok(w);
  });
  it('starts from the delivery when the cost was in the ledger before the bill', async () => {
    w.at('2026-09-20');
    const r = await createRequisition(w.as('staff'), { title: 'Licences', departmentId: w.dept('IT'), supplierId: w.supplier.screens, receiverId: w.as('staff').userId, lines: [{ description: 'Render licences, 1 October 2026 to 30 September 2027', qty: 2, unitPrice: 600_00, taxCode: 'S', accountId: w.acc('7110') }] });
    const d = await decideRequisition(w.as('holder'), r.id, true), [l] = await w.db.q('select id from po_lines where po_id = $1', [d.poId]);
    w.at('2026-09-29'); await recordReceipt(w.as('staff'), d.poId!, [{ poLineId: l.id, qty: 2 }]); w.at('2026-10-14');
    await captureInvoice(w.as('assistant'), { supplierId: w.supplier.screens, supplierRef: 'PO-LIC', invoiceDate: '2026-10-05', poNumber: d.poNumber, lines: [{ description: 'Render licences, 1 October 2026 to 30 September 2027', qty: 2, unitPrice: 600_00, taxCode: 'S' }] });
    expect(await suggestAdvance(w.as('accountant'), await month(w, '2026-09-30'))).toEqual([]);
    const [s] = await suggestAdvance(w.as('accountant'), await month(w, '2026-10-31')), id = await shareOut(w.as('accountant'), s.key, s.from, s.to);
    // The goods-received accrual put the whole cost in September, so that is where it has to come out.
    expect((await getAdvance(w.as('accountant'), id)).posted_on).toBe('2026-09-29'); expect((await movesDue(w.as('accountant'), await month(w, '2026-09-30'))).find((m) => m.id === id)).toMatchObject({ move: 1_200_00 });
  });
  it('takes an amount added by hand, whether or not it is already in prepayments', async () => {
    const t = w.as('accountant'), base = { kind: 'cost' as const, accountId: w.acc('7110'), supplierId: w.supplier.small };
    const v = await world({ today: '2026-10-14' }), c = v.as('accountant'), mine = { ...base, accountId: v.acc('7110'), supplierId: v.supplier.small };
    const j = await submitJournal(c, { date: '2026-08-31', description: 'Prepay the web hosting', lines: [{ accountId: v.acc('1150'), debit: 300_00 }, { accountId: v.acc('7110'), credit: 300_00 }] }); await decideJournal(v.as('manager'), j.id, true);
    await addAdvance(c, { ...mine, description: 'Web hosting', amount: 300_00, from: '2026-09-01', to: '2026-11-30', postedOn: '2026-08-31', waiting: true });
    await addAdvance(c, { ...mine, description: 'Card payment for a map service', amount: 120_00, from: '2026-09-15', to: '2027-09-14', postedOn: '2026-09-15' });
    expect((await offSchedule(c, '2026-08-31')).map((o) => o.difference)).toEqual([0, 0]);
    await postAdvance(c, (await month(v, '2026-09-30')).id);
    // Sixteen of September's thirty days, and then a twelfth of the year for each whole month.
    expect((await schedule(c, '2026-09-30')).map((d) => [d.description, d.held])).toEqual([['Web hosting', 200_00], ['Card payment for a map service', 114_67]]); expect((await offSchedule(c, '2026-09-30')).map((o) => o.difference)).toEqual([0, 0]); await ok(v);
    await expect(addAdvance(t, { ...base, description: ' ', amount: 1, from: '2026-09-01', to: '2026-11-30', postedOn: '2026-08-31' })).rejects.toThrow(/what it is for/);
    await expect(addAdvance(t, { ...base, description: 'x', amount: 1, from: '2026-09-01', to: '2026-11-30', postedOn: '2026-11-30' })).rejects.toThrow(/today or earlier/);
    await expect(addAdvance(t, { ...base, kind: 'income', description: 'x', amount: 1, from: '2026-09-01', to: '2026-11-30', postedOn: '2026-08-31' })).rejects.toThrow(/isn't an income account/);
    await expect(addAdvance(v.as('holder'), { ...mine, description: 'x', amount: 1, from: '2026-09-01', to: '2026-11-30', postedOn: '2026-08-31' })).rejects.toThrow(/role|allowed|permission/i);
  });
  it('holds up the month end until it is posted', async () => {
    const v = await world({ today: '2026-10-14' }); await bill(v, 'Z', '2026-09-02', 'Licences, year from 1 September 2026', 1_200_00); const sept = await month(v, '2026-09-30');
    await shareOut(v.as('accountant'), (await suggestAdvance(v.as('accountant'), sept))[0].key, '2026-09-01', '2027-08-31');
    await expect(closePeriod(v.as('manager'), sept.id)).rejects.toThrow(/amounts paid in advance shared out/);
    await postAdvance(v.as('accountant'), sept.id);
    const j = (await v.db.q("select id from journals where org_id = $1 and source = 'prepayment'", [v.org.id]))[0].id; expect(await codes(v, j)).toEqual({ '1150': 1_100_00, '7110': -1_100_00 });
    expect((await closeChecks(v.as('manager'), sept)).filter((k) => k.state === 'todo').map((k) => k.key)).toEqual([]); await closePeriod(v.as('manager'), sept.id);
    await expect(stopAdvance(v.as('accountant'), (await schedule(v.as('accountant'), '2026-09-30'))[0].id, '2026-09-20', 'x')).rejects.toThrow(/September 2026 is closed/);
    await expect(postAdvance(v.as('accountant'), sept.id)).resolves.toMatchObject({ count: 0 });
  });
});

describe('whatever order things happen in', () => {
  // A small generator with a fixed seed, so a failure can be repeated.
  const random = (seed: number) => () => { seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648; return seed / 2_147_483_648; };
  it('ends with every penny in the month it belongs to', async () => {
    const w = await world({ today: '2027-03-20' }), c = w.as('accountant'), r = random(20_261), pick = (n: number) => Math.floor(r() * n), months: Day[] = Array.from({ length: 9 }, (_, i) => addMonths('2026-07-01', i));
    const ids: string[] = [];
    for (let i = 0; i < 14; i++) {
      const cost = r() < 0.6, on = addDays(months[pick(7)], pick(28)), from = addDays(on, pick(80) - 40), to = addDays(from, 35 + pick(500));
      if (to <= endOfMonth(on)) continue;
      ids.push(await addAdvance(c, { kind: cost ? 'cost' : 'income', description: `Item ${i}`, accountId: w.acc(cost ? '7110' : '4010'), amount: 1 + pick(5_000_00), from, to, postedOn: on }));
    }
    for (let step = 0; step < 60; step++) {
      const id = ids[pick(ids.length)], d = await getAdvance(c, id), what = r();
      if (what < 0.6) await postAdvance(c, (await month(w, months[pick(9)])).id);
      else if (what < 0.8 && !d.stopped_on) await changeAdvance(c, id, { from: d.starts, to: addDays(d.starts, 35 + pick(500)), amount: 1 + pick(5_000_00), why: 'Trying things' });
      else if (d.stopped_on) await resumeAdvance(c, id); else await stopAdvance(c, id, addDays(months[pick(9)], pick(28)), 'Trying things');
      if (step % 15 === 14) await ok(w);
    }
    for (const m of months) await postAdvance(c, (await month(w, m)).id);
    const all = await Promise.all(ids.map((id) => getAdvance(c, id)));
    for (const m of months) {
      const end = endOfMonth(m), due = (kind: string) => sum(all.filter((d) => d.kind === kind), (d) => unusedAt(d, end));
      expect([m, await at(w, '1150', end), await at(w, '2130', end) || 0]).toEqual([m, due('cost'), -due('income') || 0]);
      expect(await movesDue(c, await month(w, m))).toEqual([]);
      const mv = await advanceMovement(c, startOfMonth(m), end); expect(sum(mv.filter((x) => x.kind === 'cost'), (x) => x.end)).toBe(due('cost'));
    }
    await ok(w);
  }, 60_000);
});

describe('when a bill or a sale changes afterwards', () => {
  let w: World, id: string, b: { id: string; key: string };
  beforeAll(async () => { w = await world({ today: '2026-10-14' }); b = await bill(w, 'SUP-1', '2026-08-03', 'Support, August 2026 to July 2027', 1_200_00); id = await shareOut(w.as('accountant'), b.key, '2026-08-01', '2027-07-31'); for (const d of ['2026-08-31', '2026-09-30']) await postAdvance(w.as('accountant'), (await month(w, d)).id); });
  const waiting = async () => (await w.db.q("select title, detail, assignee_role from tasks where entity_id = $1 and status = 'open'", [id]))[0];

  it('asks somebody what is left when part of a bill is credited', async () => {
    await bill(w, 'SUP-1C', '2026-10-05', 'Credit for a seat not used', 300_00, { credits: 'SUP-1' });
    expect(await waiting()).toEqual({ title: 'Check Support, August 2026 to July 2027 after credit note SUP-1C', detail: '£300.00 of Northlight Displays Ltd SUP-1, £1,200.00, has been credited. £1,200.00 of it is still shared over August 2026 to July 2027.', assignee_role: 'management_accountant' });
    expect(await toCheck(w.as('accountant'), id)).toMatchObject({ title: expect.stringContaining('SUP-1C') });
    await changeAdvance(w.as('accountant'), id, { from: '2026-08-01', to: '2027-07-31', amount: 900_00, why: 'One seat fewer' });
    expect(await waiting()).toBeUndefined();
    // Three months of nine hundred pounds are used by the end of October. The credit and the schedule then agree.
    await postAdvance(w.as('accountant'), (await month(w, '2026-10-31')).id);
    expect([await at(w, '1150', '2026-10-31'), await at(w, '7110', '2026-10-31')]).toEqual([675_00, 225_00]); await ok(w);
  });
  it('can be left as it is, which is recorded', async () => {
    await bill(w, 'SUP-1D', '2026-10-06', 'Goodwill', 10_00, { credits: 'SUP-1' }); expect(await waiting()).toBeDefined();
    await expect(leaveAdvance(w.as('auditor'), id)).rejects.toThrow(/role/); await leaveAdvance(w.as('accountant'), id); expect(await waiting()).toBeUndefined();
    expect((await w.db.q("select summary from audit_log where entity_id = $1 order by id desc limit 1", [id]))[0].summary).toBe('Checked after a credit note, and left at £900.00');
  });
  it('stops by itself when the rest of the bill is credited', async () => {
    await bill(w, 'SUP-1E', '2026-10-12', 'Cancelled', 890_00, { credits: 'SUP-1' });
    const d = await getAdvance(w.as('accountant'), id); expect(d).toMatchObject({ stopped_on: '2026-10-12', stopped_why: 'Credit note SUP-1E cancels SUP-1' }); expect(await waiting()).toBeUndefined();
    await postAdvance(w.as('accountant'), (await month(w, '2026-10-31')).id);
    // Everything that was charged has come back, and nothing is left waiting.
    expect([await at(w, '1150', '2026-10-31'), await at(w, '7110', '2026-10-31')]).toEqual([0, 0]); await ok(w);
  });
  it('does the same for a sale', async () => {
    const s = await createSale(w.as('assistant'), { customerId: w.customer.harbour, date: '2026-10-01', lines: [{ description: 'Maintenance, 1 October 2026 to 30 September 2027', qty: 1, unitPrice: 2_400_00, taxCode: 'S', accountId: w.acc('4000') }] });
    const [l] = await w.db.q('select id from ar_invoice_lines where invoice_id = $1', [s.id]), it_ = await shareOut(w.as('accountant'), `sale:${l.id}`, '2026-10-01', '2027-09-30');
    const p = await month(w, '2026-10-31'); await postAdvance(w.as('accountant'), p.id); expect(await at(w, '2130', '2026-10-31')).toBe(-2_200_00);
    await createSale(w.as('assistant'), { customerId: w.customer.harbour, kind: 'credit_note', creditsInvoiceId: s.id, date: '2026-10-13', lines: [{ description: 'Cancelled', qty: 1, unitPrice: 2_400_00, taxCode: 'S', accountId: w.acc('4000') }] });
    expect((await getAdvance(w.as('accountant'), it_)).stopped_on).toBe('2026-10-13'); await postAdvance(w.as('accountant'), p.id);
    expect([await at(w, '2130', '2026-10-31'), await at(w, '4000', '2026-10-31')]).toEqual([0, 0]); await ok(w);
  });
  it('won\'t share out a bill that is on hold, even when its goods are in the ledger', async () => {
    const r = await createRequisition(w.as('staff'), { title: 'Licences', departmentId: w.dept('IT'), supplierId: w.supplier.screens, lines: [{ description: 'Viewer licences, October 2026 to September 2027', qty: 2, unitPrice: 600_00, taxCode: 'S', accountId: w.acc('7110') }] });
    const o = await decideRequisition(w.as('holder'), r.id, true); await recordReceipt(w.as('staff'), o.poId!, [{ poLineId: (await w.db.q('select id from po_lines where po_id = $1', [o.poId]))[0].id, qty: 2 }]);
    const i = await captureInvoice(w.as('assistant'), { supplierId: w.supplier.screens, supplierRef: 'VL-1', invoiceDate: '2026-10-13', poNumber: o.poNumber, lines: [{ description: 'Viewer licences, October 2026 to September 2027', qty: 2, unitPrice: 700_00, taxCode: 'S' }] });
    expect(i.status).toBe('on_hold');
    const [l] = await w.db.q('select id from ap_invoice_lines where invoice_id = $1', [i.id]); await expect(shareOut(w.as('accountant'), `bill:${l.id}`, '2026-10-01', '2027-09-30')).rejects.toThrow(/isn't in the ledger yet/);
  });
  it('follows VAT out of the cost when the organisation registers', async () => {
    const v = await world({ db: w.db, name: 'New Ltd', vat: null, today: '2026-10-14' });
    const y = await bill(v, 'WEB-1', '2026-10-02', 'Web hosting, October 2026 to September 2027', 1_200_00, { tax: 'S' }), x = await shareOut(v.as('accountant'), y.key, '2026-10-01', '2027-09-30');
    const p = await month(v, '2026-10-31'); await postAdvance(v.as('accountant'), p.id); expect([await at(v, '1150', '2026-10-31'), await at(v, '7110', '2026-10-31')]).toEqual([1_320_00, 120_00]);
    await saveOrg(v.as('manager'), { name: 'New Ltd', vatNumber: 'GB123456789', companyNumber: '', address: '', email: '', vatFrom: '2026-10-01' });
    const after = (await ctxFor(v.db, v.org.id, v.as('accountant').userId!, '2026-10-14'))!;
    expect((await getAdvance(after, x)).amount).toBe(1_200_00); await postAdvance(after, p.id);
    expect([await at(v, '1150', '2026-10-31'), await at(v, '7110', '2026-10-31')]).toEqual([1_100_00, 100_00]);
    expect((await w.db.q("select summary from audit_log where entity_id = $1 and action = 'changed'", [x]))[0].summary).toBe('£1,200.00 instead of £1,440.00, because the VAT in it can be reclaimed');
    // The books agree when they are read as the organisation now is.
    expect(await invariants({ ...v, as: () => ({ ...after, role: 'finance_manager' }) })).toEqual({ ok: true, why: [] });
  });
});

describe('seeing what is paid in advance', () => {
  let w: World, b: { id: string; key: string }, id: string;
  beforeAll(async () => {
    w = await world({ today: '2026-10-14' }); b = await bill(w, 'INS-1', '2026-07-06', 'Insurance, July 2026 to September 2026', 900_00); id = await shareOut(w.as('accountant'), b.key, '2026-07-01', '2026-09-30');
    const s = await createSale(w.as('assistant'), { customerId: w.customer.harbour, date: '2026-09-01', lines: [{ description: 'Support, September 2026 to November 2026', qty: 1, unitPrice: 600_00, taxCode: 'S', accountId: w.acc('4000') }] });
    await shareOut(w.as('accountant'), `sale:${(await w.db.q('select id from ar_invoice_lines where invoice_id = $1', [s.id]))[0].id}`, '2026-09-01', '2026-11-30');
    for (const d of ['2026-07-31', '2026-08-31', '2026-09-30']) await postAdvance(w.as('accountant'), (await month(w, d)).id);
  });
  it('lists what is finished apart from what is still running', async () => {
    const c = w.as('accountant');
    expect((await schedule(c, c.today)).map((d) => d.description)).toEqual(['Support, September 2026 to November 2026']);
    expect(await finished(c, c.today, 10)).toMatchObject([{ id, party: 'Northlight Displays Ltd', ref: 'INS-1' }]);
  });
  it('reports what was put aside and used, and agrees with the ledger', async () => {
    const { result: r } = await run(w.as('manager'), 'paid-in-advance', { from: '2026-08-01', to: '2026-09-30' });
    expect(r.rows.map((x) => [x.cells.what, x.cells.start, x.cells.aside, x.cells.used, x.cells.end])).toEqual([
      ['Prepayments', undefined, undefined, undefined, undefined], ['Insurance, July 2026 to September 2026', 600_00, 0, 600_00, 0], ['Total prepayments', 600_00, 0, 600_00, 0],
      ['Deferred income', undefined, undefined, undefined, undefined], ['Support, September 2026 to November 2026', 0, 400_00, 0, 400_00], ['Total deferred income', 0, 400_00, 0, 400_00]]);
    expect(r.headline).toBe('£400.00 of income was waiting for later months'); expect(r.rows[1].href).toBe(`/advance/${id}`);
  });
  it('shows a journal posted straight to the account, so the total is still the ledger', async () => {
    const j = await submitJournal(w.as('accountant'), { date: '2026-09-30', description: 'By hand', lines: [{ accountId: w.acc('1150'), debit: 50_00 }, { accountId: w.acc('7110'), credit: 50_00 }] }); await decideJournal(w.as('manager'), j.id, true);
    const { result: r } = await run(w.as('manager'), 'paid-in-advance', { from: '2026-09-01', to: '2026-09-30' });
    expect(r.rows.filter((x) => /by journal|Total prep/.test(String(x.cells.what))).map((x) => [x.cells.what, x.cells.end])).toEqual([['Posted by journal, and not listed here', 50_00], ['Total prepayments', 50_00]]);
  });
  it('answers questions about it', async () => {
    const a = await ask(w.as('manager'), 'What have we paid in advance?'); expect(JSON.stringify(a.answer)).toMatch(/Paid in advance.*waiting for later months/);
    expect((await run(w.as('manager'), 'cash-movement', { from: '2026-07-01', to: '2026-07-31' })).result.rows.map((x) => x.cells.what)).toContain('Prepayments went up, because more was paid in advance');
  });
  it('says so on the bill, and in the evidence, without every month getting in the way', async () => {
    const c = w.as('accountant'); expect(await coversFor(c, 'bill', b.id)).toMatchObject([{ key: b.key, from: '2026-07-01', to: '2026-09-30', shared: { id, from: '2026-07-01', to: '2026-09-30', stopped: null }, can: false }]);
    const said = (await trail(c, 'ap_invoice', b.id)).events.filter((e) => e.entity_id === id).map((e) => e.summary); expect(said).toEqual(['£900.00 for Insurance, July 2026 to September 2026 (Northlight Displays Ltd, INS-1) shared over July to September 2026']);
    // A bill for its own month says nothing about later ones, and one that is waiting for approval can't be shared out yet.
    const own = await bill(w, 'OCT-1', '2026-10-02', 'Support, October 2026', 90_00), wait = await bill(w, 'NEW-1', '2026-10-02', 'Licences, October 2026 to March 2027', 600_00, { approve: false });
    expect(await coversFor(c, 'bill', own.id)).toMatchObject([{ from: null, to: null, shared: null, can: true }]); expect(await coversFor(c, 'bill', wait.id)).toMatchObject([{ from: '2026-10-01', to: '2027-03-31', can: false }]);
  });
  it('refuses a customer for a cost, and a supplier for income', async () => {
    const x = { description: 'Card payment', amount: 120_00, from: '2026-10-01', to: '2027-09-30', postedOn: '2026-10-02' };
    await expect(addAdvance(w.as('accountant'), { ...x, kind: 'cost', accountId: w.acc('7110'), supplierId: w.customer.harbour })).rejects.toThrow(/That is a cost/);
    await expect(addAdvance(w.as('accountant'), { ...x, kind: 'income', accountId: w.acc('4000'), customerId: w.supplier.screens })).rejects.toThrow(/That is income/);
  });
});
