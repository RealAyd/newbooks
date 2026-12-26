import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type World, invariants, world } from './world';
import { addMember, ctxFor } from '@/server/org';
import { saveCurrencies, saveRate } from '@/server/domain/currencies';
import { enterChecked, reading, receive, upload } from '@/server/domain/mail';
import { captureInvoice, decideInvoice } from '@/server/domain/payables';
import { sendInvoices } from '@/server/domain/portal';
import { createRequisition, decideRequisition, recordReceipt } from '@/server/domain/purchasing';
import { money } from '@/lib/money';
import { paper } from '@/lib/pdf';

const CLEAN = { name: 'Brightway Cleaning Ltd', vat: 'GB 111 2223 33' }, SCREENS = { name: 'Northlight Displays Ltd', vat: 'GB 987 6543 21' };
/** A supplier's paper, as anybody could make one from an invoice they have seen. */
const made = (o: { from: { name: string; vat?: string }; ref: string; credits?: string; po?: string; item?: string; qty?: number; unit: number; title?: string }) => {
  const net = (o.qty ?? 1) * o.unit, credit = !!o.credits || o.title === 'Credit note';
  return { name: `${o.ref}.pdf`, bytes: paper({ title: o.title ?? (credit ? 'Credit note' : 'Invoice'), from: { name: o.from.name, lines: ['4 Canal Street, Leeds LS1 4AB', ...(o.from.vat ? [`VAT number ${o.from.vat}`] : [])] }, to: { name: 'Test Ltd', lines: ['1 High Street, York'] },
    meta: [[credit ? 'Credit note number' : 'Invoice number', o.ref], ['Date', '9 October 2026'], ...(o.po ? [['Your order', o.po] as [string, string]] : []), ...(o.credits ? [['Relates to invoice', o.credits] as [string, string]] : [])],
    columns: [{ label: 'Description', w: 245 }, { label: 'Quantity', w: 55, right: true }, { label: 'Unit price', w: 75, right: true }, { label: 'VAT', w: 50, right: true }, { label: 'Net', w: 74, right: true }],
    rows: [[o.item ?? 'Cleaning in September', String(o.qty ?? 1), money(o.unit), '20%', money(net)]], totals: [['Net total', money(net)], ['VAT', money(net / 5)], ['Total due', money(net * 1.2)]] }) };
};
const cn = (w: World, ref: string) => w.db.q('select status, source from ap_invoices where supplier_ref = $1', [ref]);
const job = async (w: World, ref: string) => (await w.db.q<{ title: string; detail: string; entity_id: string }>("select t.title, t.detail, t.entity_id from tasks t join documents d on d.id = t.entity_id where t.kind = 'review_document' and t.status = 'open' and d.filename = $1", [`${ref}.pdf`]))[0]!;
const email = (w: World, from: string, file: { name: string; bytes: Uint8Array }) => receive(w.as('system'), { from, subject: 'From us', body: '', attachments: [file] });

describe('a credit note that arrives by itself', () => {
  let w: World, jo: Awaited<ReturnType<typeof ctxFor>>, po: { id: string; number: string };
  beforeAll(async () => {
    w = await world();
    const i = await captureInvoice(w.as('assistant'), { supplierId: w.supplier.clean, supplierRef: 'BC-1', invoiceDate: '2026-10-01', departmentId: w.dept('OPS'), lines: [{ description: 'Cleaning in September', qty: 1, unitPrice: 100_000, taxCode: 'S', accountId: w.acc('7040') }] }); await decideInvoice(w.as('manager'), i.id, true);
    jo = await ctxFor(w.db, w.org.id, await addMember(w.as('manager'), { name: 'Jo', email: 'jo.screens@gmail.com', role: 'supplier', supplierId: w.supplier.screens, password: 'only for the first time' }), w.as('manager').today);
    const r = await createRequisition(w.as('staff'), { title: 'Monitors', departmentId: w.dept('IT'), supplierId: w.supplier.screens, lines: [{ description: '27 inch monitor', qty: 10, unitPrice: 18_500, taxCode: 'S', accountId: w.acc('7100') }] }), d = await decideRequisition(w.as('holder'), r.id, true); po = { id: d.poId!, number: d.poNumber! };
  });
  afterAll(() => w.db.close());

  it('takes nothing off what a supplier is owed when it came from somewhere else', async () => {
    const r = await email(w, 'someone@gmail.com', made({ from: CLEAN, ref: 'CN-FAKE-1', credits: 'BC-1', unit: 90_000 })), why = 'It takes £1,080.00 off what you owe Brightway Cleaning Ltd, and someone@gmail.com isn\'t an address you have for them. Check it with them before you enter it.';
    expect(r).toMatchObject({ invoices: [], outcome: expect.stringContaining('needs checking') }); expect(await cn(w, 'CN-FAKE-1')).toEqual([]);
    const t = await job(w, 'CN-FAKE-1'); expect(t).toMatchObject({ title: 'Check a credit note from Brightway Cleaning Ltd', detail: why });
    // Whoever opens it is told the same thing, even though it reads perfectly.
    const seen = await reading(w.as('assistant'), t.entity_id); expect(seen).toMatchObject({ problems: [], caution: why });
    // Sending it again from the same place gets no further, and neither does a paper that can't be read in full.
    await email(w, 'someone@gmail.com', made({ from: CLEAN, ref: 'CN-FAKE-1', credits: 'BC-1', unit: 90_000 })); expect(await cn(w, 'CN-FAKE-1')).toEqual([]);
    await enterChecked(w.as('assistant'), t.entity_id, { kind: 'credit_note', supplierId: w.supplier.clean, supplierRef: 'CN-FAKE-1', creditsRef: 'BC-1', invoiceDate: '2026-10-09', lines: seen.lines.map((l) => ({ ...l, accountId: w.acc('7040') })) }); expect(await cn(w, 'CN-FAKE-1')).toEqual([{ status: 'posted', source: 'upload' }]);
  });
  it('asks a person about money off, even from the supplier\'s own address, because an address can be made up', async () => {
    const r = await email(w, 'Brightway <accounts@clean.example>', made({ from: CLEAN, ref: 'CN-2', credits: 'BC-1', unit: 5_000 })); expect(r.invoices).toEqual([]);
    const t = await job(w, 'CN-2'); expect(t.detail).toBe('It takes £60.00 off what you owe Brightway Cleaning Ltd, and it isn\'t for goods that were billed and recorded as missing. Check that it is right before you enter it.'); expect((await reading(w.as('assistant'), t.entity_id)).caution).toBe(t.detail);
    // The same file added by somebody in finance has been seen, so it goes straight in.
    const [u] = await upload(w.as('assistant'), [made({ from: CLEAN, ref: 'CN-2', credits: 'BC-1', unit: 5_000 })]); expect(u!.said).toContain('read and entered'); expect(await cn(w, 'CN-2')).toEqual([{ status: 'posted', source: 'upload' }]);
  });
  it('waits until somebody has said what came, and then settles goods that are missing by itself', async () => {
    const [i] = (await email(w, 'accounts@screens.example', made({ from: SCREENS, ref: 'ND-1', po: po.number, item: '27 inch monitor', qty: 10, unit: 18_500 }))).invoices; expect((await w.db.q('select status from ap_invoices where id = $1', [i]))[0].status).toBe('on_hold');
    const note = (ref: string, qty: number) => made({ from: SCREENS, ref, credits: 'ND-1', item: '27 inch monitor', qty, unit: 18_500 });
    // Nothing has been delivered yet, so it could be for goods that are on their way.
    await email(w, 'accounts@screens.example', note('CN-3', 2)); expect(await cn(w, 'CN-3')).toEqual([]);
    const [l] = await w.db.q('select id from po_lines where po_id = $1', [po.id]); await recordReceipt(w.as('staff'), po.id, [{ poLineId: l.id, qty: 8 }]);
    // More than are missing takes money off goods that came.
    await email(w, 'accounts@screens.example', note('CN-4', 3)); expect(await cn(w, 'CN-4')).toEqual([]); await email(w, 'someone@gmail.com', note('CN-5', 2)); expect(await cn(w, 'CN-5')).toEqual([]);
    const said = await sendInvoices(jo!, [note('CN-6', 2)]); expect(said).toEqual([{ name: 'CN-6.pdf', said: 'Received and entered. It is in the list above.', tone: 'good' }]); expect(await cn(w, 'CN-6')).toEqual([{ status: 'posted', source: 'email' }]);
    expect((await w.db.q('select status from ap_invoices where id = $1', [i]))[0].status).toBe('posted'); expect(await invariants(w)).toEqual({ ok: true, why: [] });
  });
  it('can\'t be used by one supplier against another, or to find out what another has sent', async () => {
    const waiting = { said: 'Received. Somebody will check it before it goes in the list.', tone: 'hold' };
    // Their own login says who they are, whatever the paper says. BC-1 is really there, for exactly this much.
    expect(await sendInvoices(jo!, [made({ from: CLEAN, ref: 'CN-FAKE-2', credits: 'BC-1', unit: 80_000 }), made({ from: CLEAN, ref: 'BC-1', unit: 100_000 }), made({ from: { name: CLEAN.name }, ref: 'BC-77', unit: 100_000 })])).toEqual([{ name: 'CN-FAKE-2.pdf', ...waiting }, { name: 'BC-1.pdf', ...waiting }, { name: 'BC-77.pdf', ...waiting }]);
    expect([await cn(w, 'CN-FAKE-2'), (await cn(w, 'BC-1')).length, await cn(w, 'BC-77')]).toEqual([[], 1, []]);
    const t = await job(w, 'BC-77'); expect(t.detail).toBe('It came from Northlight Displays Ltd, but it says it is from Brightway Cleaning Ltd. Check whose it is.');
    expect((await reading(w.as('assistant'), t.entity_id)).problems).toEqual([t.detail]);
  });
  it('knows companies that share an address by what each paper says', async () => {
    await w.db.q("update suppliers set email = 'accounts@group.example' where id = any($1)", [[w.supplier.clean, w.supplier.screens]]);
    for (const from of [CLEAN, SCREENS]) { const r = await email(w, 'accounts@group.example', made({ from, ref: `G-${from.name.length}`, unit: 7_000 })); expect(r.invoices).toHaveLength(1); expect((await w.db.q('select s.name from ap_invoices i join suppliers s on s.id = i.supplier_id where i.id = $1', [r.invoices[0]]))[0].name).toBe(from.name); }
    // And by the company's domain when no address matches exactly.
    const r = await email(w, 'someone.else@group.example', made({ from: SCREENS, ref: 'G-9', unit: 7_000 })); expect(r.invoices).toHaveLength(1);
    // Anybody can have one of these, so it says nothing about who they are.
    await w.db.q("update suppliers set email = 'brightway@virginmedia.com' where id = $1", [w.supplier.clean]); const other = await email(w, 'somebody.else@virginmedia.com', made({ from: CLEAN, ref: 'CN-7', credits: 'BC-1', unit: 1_000 })); expect(other.outcome).toContain('somebody.else@virginmedia.com isn\'t an address you have for them');
  });
  it('is still for a person after waiting for something else to be put right', async () => {
    const eu = await world({ db: w.db, name: 'Euro Ltd' }); await eu.db.q("update suppliers set currency = 'EUR' where id = $1", [eu.supplier.clean]);
    const euros = { name: 'CN-8.pdf', bytes: paper({ title: 'Credit note', from: { name: CLEAN.name, lines: [`VAT number ${CLEAN.vat}`] }, to: { name: 'Euro Ltd', lines: [] }, meta: [['Credit note number', 'CN-8'], ['Date', '9 October 2026'], ['Currency', 'EUR']], columns: [{ label: 'Description', w: 245 }, { label: 'Quantity', w: 55, right: true }, { label: 'Unit price', w: 75, right: true }, { label: 'VAT', w: 50, right: true }, { label: 'Net', w: 74, right: true }], rows: [['Cleaning in September', '1', '500.00', '0%', '500.00']], totals: [['Net total', '500.00'], ['VAT', '0.00'], ['Total due', '500.00']] }) };
    const r = await receive(eu.as('system'), { from: 'someone@gmail.com', subject: 'Credit', body: '', attachments: [euros] }); expect(r.outcome).toContain('aren\'t switched on');
    const now = async () => (await ctxFor(eu.db, eu.org.id, eu.as('manager').userId!, '2026-10-14'))!; await saveCurrencies(await now(), ['EUR']); expect(await saveRate(await now(), { currency: 'EUR', day: '2026-10-01', rate: 1.15 })).toBe(0);
    // The currency and the rate are settled, and only who sent it is left.
    expect((await job(eu, 'CN-8')).detail).toBe('It takes €500.00 off what you owe Brightway Cleaning Ltd, and someone@gmail.com isn\'t an address you have for them. Check it with them before you enter it.'); expect(await cn(eu, 'CN-8')).toEqual([]);
  });
});
