import { describe, expect, it } from 'vitest';
import { invariants, world, type World } from './world';
import { UserError } from '@/server/context';
import { saveCurrencies, saveRate } from '@/server/domain/currencies';
import { acceptDifference, captureInvoice, saveSupplier, setDispute, verifyBank } from '@/server/domain/payables';
import { closeOrder, correctReceipt, createRequisition, decideRequisition, noMoreToCome, recordReceipt } from '@/server/domain/purchasing';
import { createSale } from '@/server/domain/receivables';
import { adjustStock, itemOf, revalueStock, saveItem } from '@/server/domain/stock';
import { toBill } from '@/server/domain/tax-codes';

// Deliveries, bills, credit notes, corrections and closed orders in an order nobody planned. Whatever happens, the books agree after every step.

/** The same numbers every time for the same seed. */
const numbers = (seed: number) => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const PRICES: Record<string, number> = { Monitor: 199_99, 'Oak board': 40_33, Server: 1000_01 };

async function walk(seed: number, steps: number, kind: 'vat' | 'none' | 'euros'): Promise<number> {
  const next = numbers(seed), int = (a: number, b: number) => a + Math.floor(next() * (b - a + 1)), pick = <T,>(xs: T[]): T => xs[Math.floor(next() * xs.length)];
  const w: World = await world({ today: '2026-10-05', ...(kind === 'none' ? { vat: null } : {}) }), clerk = () => w.as('assistant'), staff = () => w.as('staff'), day = '2026-10-05', abroad = kind === 'euros' ? { currency: 'EUR' } : {}, code = kind === 'euros' ? 'V' : 'S';
  let supplierId = w.supplier.screens;
  if (kind === 'euros') {
    await saveCurrencies(w.as('manager'), ['EUR']);
    for (const who of ['assistant', 'accountant', 'manager', 'director', 'holder', 'staff', 'system']) w.as(who).org.settings.currencies = ['EUR'];
    await saveRate(clerk(), { currency: 'EUR', day: '2026-10-01', rate: 1.17 });
    supplierId = await saveSupplier(clerk(), { name: 'Pixel Forge GmbH', termsDays: 7, currency: 'EUR', abroad: 'goods', iban: 'DE89370400440532013000', bic: 'COBADEFF', defaultAccountId: w.acc('7100') }); await verifyBank(w.as('manager'), supplierId, 'Called');
  }
  const oak = await saveItem(clerk(), { code: 'OAK', name: 'Oak board', unit: 'board', supplierId, buyPrice: 40_00, sellPrice: 75_00, incomeAccountId: w.acc('4000') }), orders: { po: string; number: string }[] = [], said: string[] = [];
  const some = async <T extends Record<string, any>>(sql: string, ...more: unknown[]): Promise<T | undefined> => (await w.db.q<T>(`${sql} order by md5(number || $2) limit 1`, [w.org.id, String(next()), ...more]))[0];
  const lines = (po: string) => w.db.q('select p.*, coalesce(p.fx_unit_price, p.unit_price) as price from po_line_position p where p.po_id = $1 order by p.line_no', [po]);
  const order = async () => {
    const what = pick([['Monitor'], ['Oak board'], ['Monitor', 'Oak board'], ['Oak board', 'Server']]);
    const r = await createRequisition(staff(), { title: what.join(', '), departmentId: w.dept('IT'), supplierId, ...abroad, lines: what.map((x) => ({ description: x, qty: int(2, 12), unitPrice: PRICES[x], taxCode: code, accountId: w.acc(x === 'Server' ? '0020' : '7100'), itemId: x === 'Oak board' ? oak : null })) });
    let d = await decideRequisition(w.as('holder'), r.id, true);
    for (const who of ['manager', 'director']) if (!d.poId) d = await decideRequisition(w.as(who), r.id, true);
    orders.push({ po: d.poId!, number: d.poNumber! });
  };
  for (let i = 0; i < 3; i++) await order();
  let n = 0;
  const steps_: Record<string, [number, () => Promise<unknown>]> = {
    deliver: [7, async () => { const o = pick(orders), l = pick(await lines(o.po)); return recordReceipt(staff(), o.po, [{ poLineId: l.po_line_id, qty: int(1, 6) }]); }],
    bill: [7, async () => { const o = pick(orders), ls = await lines(o.po), on = ls.length > 1 && next() < 0.5 ? [pick(ls)] : ls; return captureInvoice(clerk(), { supplierId, supplierRef: `B-${++n}`, invoiceDate: day, ...abroad, poNumber: next() < 0.85 ? o.number : undefined, lines: on.map((l) => ({ description: l.description, qty: int(1, 6), unitPrice: Math.round(l.price * pick([1, 1, 1, 1.004, 0.98, 1.3])), taxCode: code, accountId: w.acc('7100') })) }); }],
    credit: [5, async () => {
      const b = await some("select id, supplier_ref from ap_invoices where org_id = $1 and kind = 'invoice'"); if (!b) return;
      const l = pick(await w.db.q('select description, qty, coalesce(fx_unit_price, unit_price) as price from ap_invoice_lines where invoice_id = $1 order by line_no', [b.id]));
      return captureInvoice(clerk(), { kind: 'credit_note', supplierId, supplierRef: `C-${++n}`, creditsRef: next() < 0.8 ? b.supplier_ref : null, invoiceDate: day, ...abroad, lines: [{ description: l.description, qty: int(1, l.qty), unitPrice: Math.round(l.price * pick([1, 1, 1, 0.75, 0.1])), taxCode: code, accountId: w.acc('7100') }] });
    }],
    correct: [6, async () => { const g = await some('select id from grns where org_id = $1 and corrects is null'); if (!g) return; const l = pick(await w.db.q('select po_line_id, qty from grn_lines where grn_id = $1 order by po_line_id', [g.id])); return correctReceipt(staff(), g.id, [{ poLineId: l.po_line_id, qty: int(1, l.qty) }], { why: 'Miscounted', sentBack: next() < 0.5 ? day : null }); }],
    close: [2, async () => { await closeOrder(clerk(), pick(orders).po, 'Done with it', { noMore: next() < 0.5 }); await order(); }],
    noMore: [2, () => noMoreToCome(clerk(), pick(orders).po, 'They said so')],
    accept: [2, async () => { const b = await some("select id from ap_invoices where org_id = $1 and status = 'on_hold'"); return b && acceptDifference(w.as('manager'), b.id, 'Agreed'); }],
    dispute: [1, async () => { const b = await some("select id, disputed from ap_invoices where org_id = $1 and status in ('posted','on_hold') and kind = 'invoice'"); return b && setDispute(clerk(), b.id, !b.disputed, 'Wrong model'); }],
    sell: [2, () => createSale(clerk(), { customerId: w.customer.harbour, date: day, lines: [{ description: 'Oak board', qty: int(1, 5), unitPrice: 75_00, taxCode: kind === 'none' ? 'N' : 'S', accountId: w.acc('4000'), itemId: oak }] })],
    adjust: [1, () => adjustStock(w.as('accountant'), { itemId: oak, qty: pick([-2, -1, 1, 3]), reason: 'Counted' })],
    value: [1, async () => revalueStock(w.as('accountant'), { itemId: oak, value: Math.floor((await itemOf(clerk(), oak)).value * next()), reason: 'Warped' })],
  };
  const bag = Object.entries(steps_).flatMap(([k, [often]]) => Array<string>(often).fill(k));
  let did = 0;
  for (let i = 0; i < steps; i++) {
    const k = pick(bag); said.push(k);
    // A step that isn't allowed is refused in words, and changes nothing.
    try { await steps_[k][1](); did++; } catch (e) { if (!(e instanceof UserError)) throw new Error(`${said.join(', ')}: ${(e as Error).message}`); }
    const off = (await invariants(w)).why;
    for (const o of orders) {
      const ls = await lines(o.po), over = ls.some((l) => toBill(l as never) < 0), [t] = await w.db.q("select (select count(*)::int from tasks where org_id = $1 and kind = 'credit_due' and entity_id = $2 and status = 'open') as asked, (select count(*)::int from ap_invoices where org_id = $1 and po_id = $2 and short) as stopped", [w.org.id, o.po]);
      if (t.asked !== (over ? 1 : 0) || (t.stopped && !over)) off.push(`${o.number} ${over ? 'is' : 'isn\'t'} billed for more than came, with ${t.asked} asked for and ${t.stopped} stopped`);
      for (const l of ls) if (l.invoiced < 0 || l.not_billed > l.received) off.push(`${o.number}: ${l.received} came, ${l.invoiced} billed, ${l.not_billed} won't be`);
    }
    const [{ lost }] = await w.db.q("select count(*)::int as lost from ap_invoices c join ap_invoices b on b.id = c.credits_invoice_id where c.org_id = $1 and c.status in ('captured','on_hold') and b.status in ('posted','paid') and not c.disputed", [w.org.id]);
    if (lost) off.push(`${lost} credit notes wait for a bill that is in the ledger already`);
    if (off.length) throw new Error(`${off.join('\n')}\nafter ${said.join(', ')}`);
  }
  return did;
}

describe('buying things, in any order at all', () => {
  for (const [kind, seed] of [['vat', 1], ['vat', 2], ['none', 101], ['none', 102], ['euros', 201], ['euros', 202]] as const) it(`keeps the books right, ${{ vat: 'with VAT', none: 'without VAT', euros: 'in euros' }[kind]}, ${seed}`, async () => { expect(await walk(seed, 45, kind)).toBeGreaterThan(15); });
});
