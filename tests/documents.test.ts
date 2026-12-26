import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { fakeClaude, reply, say, withAi } from './claude';
import { World, invariants, mail, world } from './world';
import { createRequisition, decideRequisition, recordReceipt } from '@/server/domain/purchasing';
import { pdfText, search, store } from '@/server/domain/documents';
import { readByRules, readInvoice } from '@/server/domain/extract';
import { deliver, enterChecked, reading, receive, sendDraft, setAside, upload } from '@/server/domain/mail';
import { document } from '@/server/domain/papers';
import { createSale } from '@/server/domain/receivables';
import { evidencePack, createRequest, answerRequest, closeRequest, auditRequests, sample } from '@/server/domain/auditing';
import { trail } from '@/server/domain/trail';
import { paper } from '@/lib/pdf';
import { money } from '@/lib/money';

/** A supplier's PDF as it would arrive, with its own layout and wording. */
export const bill = (o: { ref: string; po?: string; date?: string; qty?: number; unit?: number; title?: string; wrong?: boolean; credits?: string }) => {
  const q = o.qty ?? 10, u = o.unit ?? 18_500, net = q * u, vat = net / 5;
  return paper({ title: o.title ?? 'Invoice', from: { name: 'Northlight Displays Ltd', lines: ['4 Canal Street, Leeds LS1 4AB', 'VAT number GB 987 6543 21'] }, to: { name: 'Test Ltd', lines: ['1 High Street, York'] },
    meta: [[o.credits ? 'Credit note number' : 'Invoice number', o.ref], ['Invoice date', o.date ?? '9 October 2026'], ...(o.po ? [['Your order', o.po] as [string, string]] : []), ...(o.credits ? [['Relates to invoice', o.credits] as [string, string]] : [])],
    columns: [{ label: 'Description', w: 245 }, { label: 'Quantity', w: 55, right: true }, { label: 'Unit price', w: 75, right: true }, { label: 'VAT', w: 50, right: true }, { label: 'Net', w: 74, right: true }],
    rows: [['27 inch monitor', String(q), money(u), '20%', money(net)]], totals: [['Net total', money(net)], ['VAT', money(vat)], ['Total due', money(net + vat + (o.wrong ? 100 : 0))]] });
};

describe('reading an invoice with Claude', () => {
  let w: World, f: Awaited<ReturnType<typeof fakeClaude>>;
  const read = { kind: 'invoice', supplierName: 'Northlight Displays Ltd', vatNumber: 'GB 987 6543 21', ref: 'ND-77', date: '2026-10-09', due: null, poNumber: null, creditsRef: null, lines: [{ description: '27 inch monitor', quantity: '2', unitPrice: '185.00', net: '370.00', vatPercent: '20' }], net: '370.00', vat: '74.00', gross: '444.00', currency: 'GBP', vatInPounds: null };
  const photo = (n: number) => ({ name: `photo ${n}.png`, bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, n]) });
  beforeAll(async () => { w = await world(); f = await fakeClaude(); });
  afterAll(async () => { await f.stop(); await w.db.close(); });

  it('reads a photo, which layout rules can\'t, and enters it once the arithmetic agrees', async () => {
    f.script = [say(JSON.stringify(read))];
    const [r] = await upload(withAi(w.as('assistant')), [photo(1)]);
    expect(r).toMatchObject({ invoiceId: expect.any(String), said: expect.stringContaining('read and entered as PIN-') });
    const [b] = f.sent; expect(b).toMatchObject({ model: 'claude-opus-5-6', fallbacks: 'default', output_config: { effort: 'low', format: { type: 'json_schema' } } }); expect(b.messages[0].content[0]).toMatchObject({ type: 'image', source: { type: 'base64', media_type: 'image/png' } });
    for (const k of ['thread', 'temperature', 'thinking', 'tools']) expect(b).not.toHaveProperty(k);
    expect((await w.db.q('select extraction from ap_invoices where id = $1', [r.invoiceId]))[0].extraction).toEqual({ readBy: 'claude' });
  });
  it('doesn\'t trust a reading whose figures disagree, and never pays to read the same file twice', async () => {
    f.script = [say(JSON.stringify({ ...read, ref: 'ND-78', gross: '484.00' }))]; f.sent = [];
    const [r] = await upload(withAi(w.as('assistant')), [photo(2)]); expect(r.invoiceId).toBeNull(); expect(r.said).toContain('do not add up');
    expect((await reading(withAi(w.as('assistant')), r.documentId!)).problems).toHaveLength(1); await upload(withAi(w.as('assistant')), [photo(2)]); expect(f.sent).toHaveLength(1);
    const done = await enterChecked(w.as('assistant'), r.documentId!, { supplierId: w.supplier.screens, supplierRef: 'ND-78', invoiceDate: '2026-10-09', departmentId: w.dept('IT'), lines: [{ description: '27 inch monitor', qty: 2, unitPrice: 18_500, taxCode: 'S', accountId: w.acc('7100') }] });
    expect(done.number).toMatch(/^PIN-/); expect(await w.db.q("select 1 from tasks where kind = 'review_document' and status = 'open'")).toHaveLength(0);
  });
  it('falls back to layout rules when Claude\'s reply can\'t be used', async () => {
    const pdf = { name: 'ND-79.pdf', bytes: bill({ ref: 'ND-79' }) };
    f.script = [() => reply([{ type: 'text', text: '{"kind":' }], 'schema_enforcement_failed')];
    const [r] = await upload(withAi(w.as('assistant')), [pdf]);
    expect((await w.db.q('select reading from documents where id = $1', [r.documentId]))[0].reading.readBy).toBe('rules'); expect(r.said).toContain('read and entered');
  });
  it('sets aside a file that isn\'t an invoice, with the reason', async () => {
    const [r] = await upload(w.as('assistant'), [photo(3)]); expect(r.invoiceId).toBeNull();
    await expect(setAside(w.as('assistant'), r.documentId!, '')).rejects.toThrow(/Say why/); await setAside(w.as('assistant'), r.documentId!, 'A photo of the shop front');
    expect(await w.db.q("select 1 from tasks where kind = 'review_document' and status = 'open'")).toHaveLength(0);
    await expect(upload(w.as('ceo'), [photo(4)])).rejects.toThrow(/role/);
  });
});

describe('documents, email and evidence', () => {
  let w: World, po: { id: string; number: string; line: string };
  beforeAll(async () => {
    w = await world();
    const r = await createRequisition(w.as('staff'), { title: 'Monitors for the studio', departmentId: w.dept('IT'), supplierId: w.supplier.screens, lines: [{ description: '27 inch monitor', qty: 10, unitPrice: 18_500, taxCode: 'S', accountId: w.acc('7100') }] });
    const d = await decideRequisition(w.as('holder'), r.id, true);
    po = { id: d.poId!, number: d.poNumber!, line: (await w.db.q('select id from po_lines where po_id = $1', [d.poId]))[0].id };
  });
  afterAll(() => w.db.close());

  it('reads a PDF back into rows', async () => {
    const t = await pdfText(bill({ ref: 'ND-2041', po: po.number }));
    expect(t).toMatch(/27 inch monitor {2}10 {2}£185\.00 {2}20% {2}£1,850\.00/);
    expect(readByRules(t)).toMatchObject({ kind: 'invoice', ref: 'ND-2041', date: '9 October 2026', poNumber: po.number, net: '1,850.00', vat: '370.00', gross: '2,220.00' });
  });
  it('identifies the supplier, the order and the VAT without being told', async () => {
    const bytes = bill({ ref: 'ND-9', po: po.number }), r = await readInvoice(w.as('assistant'), { bytes, mime: 'application/pdf', text: await pdfText(bytes) });
    expect(r).toMatchObject({ supplierId: w.supplier.screens, poNumber: po.number, net: 185_000, vat: 37_000, gross: 222_000, problems: [], readBy: 'rules' });
  });
  it('says why it doubts a document', async () => {
    const bytes = bill({ ref: 'ND-9', wrong: true }), r = await readInvoice(w.as('assistant'), { bytes, mime: 'application/pdf', text: await pdfText(bytes) });
    expect(r.problems).toEqual(['Net £1,850.00 and VAT £370.00 do not add up to £2,221.00.']);
    const blank = await readInvoice(w.as('assistant'), { bytes: new Uint8Array(), mime: 'image/png', text: '' });
    expect(blank.problems).toContain('The supplier could not be identified.');
  });
  it('turns an emailed invoice into a held invoice with one job for one person', async () => {
    await recordReceipt(w.as('staff'), po.id, [{ poLineId: po.line, qty: 8 }]);
    const r = await receive(w.as('system'), { from: 'Northlight <billing@screens.example>', subject: 'Invoice ND-2041', body: 'Attached.', attachments: [{ name: 'ND-2041.pdf', bytes: bill({ ref: 'ND-2041', po: po.number }) }] });
    expect(r.invoices).toHaveLength(1); expect(r.outcome).toContain('on hold');
    const [i] = await w.db.q('select * from ap_invoices where id = $1', [r.invoices[0]]);
    expect(i).toMatchObject({ source: 'email', status: 'on_hold', hold_reason: 'Invoiced for 10 x 27 inch monitor, 8 received.' });
    expect((await trail(w.as('auditor'), 'ap_invoice', i.id)).evidence.filter((e) => !e.ok)).toEqual([{ what: 'Everything invoiced was delivered', ok: false, detail: '8 of 10 x 27 inch monitor' }, expect.objectContaining({ what: 'ND-2041 matched and posted' })]);
    const again = await receive(w.as('system'), { from: 'billing@screens.example', subject: 'Invoice ND-2041', body: '', attachments: [{ name: 'ND-2041.pdf', bytes: bill({ ref: 'ND-2041', po: po.number }) }] });
    expect(again.outcome).toContain('already recorded');
  });
  it('settles the shortage from an emailed credit note', async () => {
    const r = await receive(w.as('system'), { from: 'billing@screens.example', subject: 'Credit note', body: '', attachments: [{ name: 'ND-2041C.pdf', bytes: bill({ ref: 'ND-2041C', title: 'Credit note', qty: 2, credits: 'ND-2041' }) }] });
    expect(r.outcome).toContain('matched and posted');
    expect((await w.db.q("select status from ap_invoices where supplier_ref = 'ND-2041'"))[0].status).toBe('posted');
    expect(await invariants(w)).toEqual({ ok: true, why: [] });
  });
  it('asks a person about anything it can\'t read, and never guesses who a stranger is', async () => {
    const r = await receive(w.as('system'), { from: 'someone@gmail.com', subject: 'Hello', body: 'Bill attached', attachments: [{ name: 'photo.png', bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2]) }] });
    expect(r.invoices).toEqual([]);
    expect((await w.db.q("select title from tasks where kind = 'review_document' and status = 'open'")).length).toBe(1);
    expect((await receive(w.as('system'), { from: 'boss@gmail.com', subject: 'Urgent payment', body: 'Pay this now', attachments: [] })).outcome).toContain('not a known supplier');
  });
  it('refuses files that are not what they claim to be', async () => {
    const a = w.as('assistant');
    await expect(store(a, { name: 'x.pdf', bytes: new TextEncoder().encode('<script>') })).rejects.toThrow(/doesn't look like/);
    await expect(store(a, { name: 'run.exe', bytes: new Uint8Array([1]) })).rejects.toThrow(/Use a PDF/);
    const one = await store(a, { name: 'note.txt', bytes: new TextEncoder().encode('boiler certificate') }), two = await store(a, { name: 'copy.txt', bytes: new TextEncoder().encode('boiler certificate') });
    expect([two.id, two.duplicate]).toEqual([one.id, true]);
  });
  it('finds a document by the words inside it', async () => {
    expect((await search(w.as('auditor'), 'canal street 987')).map((f) => f.title)).toContain('ND-2041.pdf');
    expect(await search(w.as('auditor'), '100%_')).toEqual([]);
  });
  it('sends each message once, with the document attached', async () => {
    const s = await createSale(w.as('assistant'), { customerId: w.customer.harbour, date: '2026-10-14', lines: [{ description: 'Reception desk (oak)', qty: 1, unitPrice: 420_000, taxCode: 'S', accountId: w.acc('4000') }, { description: 'Exempt fee', qty: 1, unitPrice: 5_000, taxCode: 'E', accountId: w.acc('4900') }] });
    const sent: any[] = [], t = { sendMail: async (m: any) => { sent.push(m); } };
    expect(await deliver(w.as('system'), undefined, t)).toBe(2);
    expect(await deliver(w.as('system'), undefined, t)).toBe(0);
    expect(sent.map((m) => m.attachments[0].filename).sort()).toEqual([`${s.number}.pdf`, `${po.number}.pdf`].sort());
    const text = await pdfText((await document(w.as('assistant'), 'ar_invoice', s.id)).data);
    for (const x of ['VAT invoice', 'GB123456789', s.number, 'Reception desk (oak)', 'VAT at 20% on £4,200.00', '£840.00', '£5,090.00']) expect(text).toContain(x);
  });
  it('keeps a failed message and says why', async () => {
    const { replyId } = await receive(w.as('system'), { from: 'accounts@screens.example', subject: 'Payment?', body: 'When will ND-2041 be paid?', attachments: [] });
    const [m] = await w.db.q('select * from messages where id = $1', [replyId]);
    expect(m.status).toBe('draft'); expect(m.body).toContain('ND-2041 for £2,220.00 is approved');
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await mail('away', () => sendDraft(w.as('assistant'), replyId!, m.body))).toBe(false); quiet.mockRestore();
    await deliver(w.as('system'), undefined, { sendMail: async () => { throw new Error('Mailbox full'); } });
    expect((await w.db.q('select status, error from messages where id = $1', [replyId]))[0]).toEqual({ status: 'failed', error: 'Mailbox full' });
  });
  it('gathers the evidence as soon as an auditor asks', async () => {
    const id = await createRequest(w.as('auditor'), { title: 'Support for ND-2041', reference: 'nd 2041' });
    const [r] = await auditRequests(w.as('auditor'));
    expect(r.response).toContain('Goods received GRN-00001'); expect(r.response).toContain('Every document and approval is present.');
    await expect(answerRequest(w.as('auditor'), id, 'x')).rejects.toThrow(/role/);
    await answerRequest(w.as('manager'), id, r.response!); await closeRequest(w.as('auditor'), id, false, 'Delivery note, please');
    expect((await auditRequests(w.as('auditor')))[0].status).toBe('open');
    await expect(createRequest(w.as('auditor'), { title: 'x', reference: 'ZZ-999' })).rejects.toThrow(/Nothing has the reference/);
  });
  it('packs the whole trail into one file', async () => {
    const [i] = await w.db.q("select id from ap_invoices where supplier_ref = 'ND-2041'");
    const z = await evidencePack(w.as('auditor'), 'ap_invoice', i.id), names = [...z.data.toString('latin1').matchAll(/PK\x01\x02.{42}([\w ./()-]+?\.(?:txt|csv|pdf))/gs)].map((m) => m[1]);
    expect(names).toEqual(['Summary.txt', 'Records.csv', 'History.csv', 'Documents/Invoice ND-2041.pdf', 'Documents/Credit note ND-2041C.pdf']);
    const t = await trail(w.as('auditor'), 'ap_invoice', i.id);
    expect(t.events.length).toBeGreaterThan(8); expect(t.messages.some((m) => m.kind === 'enquiry_reply')).toBe(true);
  });
  it('draws the same random sample from the same seed', async () => {
    const s = { population: 'purchases' as const, from: '2026-04-01', to: '2026-12-31', method: 'random' as const, size: 5, seed: 42 };
    expect((await sample(w.as('auditor'), s)).items.map((x) => x.id)).toEqual((await sample(w.as('auditor'), s)).items.map((x) => x.id));
    expect((await sample(w.as('auditor'), s)).items[0]).toMatchObject({ number: 'ND-2041', complete: true, gaps: [] });
    await expect(sample(w.as('staff'), s)).rejects.toThrow(/role/);
  });
});
