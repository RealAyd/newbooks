import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { World, world } from './world';
import { unzip } from './unzip';
import { byRules } from '@/server/assistant';
import { createRequest, evidencePack, findRecord, findRecords, howSelected, sample, sampleChoice, samplePack } from '@/server/domain/auditing';
import { attach, search } from '@/server/domain/documents';
import { academicYear } from '@/server/domain/education';
import { decideJournal, submitJournal } from '@/server/domain/ledger';
import { captureInvoice, decideInvoice } from '@/server/domain/payables';
import { createRequisition, decideRequisition, recordReceipt as receiveGoods } from '@/server/domain/purchasing';
import { createSale, recordReceipt } from '@/server/domain/receivables';
import { chartFor } from '@/server/reports/charts';
import { REPORTS, run } from '@/server/reports';
import { runSet, sets } from '@/server/reports/sets';
import { col, make, narrow } from '@/server/reports/types';
import { textOf } from '@/lib/csv';

const RANGE = { from: '2026-10-01', to: '2026-10-31' };
describe('lists that can be searched and sorted', () => {
  const list = make([{ name: 'Oak', n: 2, net: 500, share: 50 }, { name: 'Pine', n: 10, net: 300, share: 30 }, { name: 'Oak veneer', n: 1, net: 200, share: 20 }], [col('name', 'What'), col('n', 'Number', 'count'), col('net', 'Net', 'money'), col('share', 'Share', 'pct')], { total: ['net'] });
  it('adds up only what is left after a search', () => {
    const r = narrow(list, { find: 'oak' });
    expect(r.rows.map((x) => x.cells.name)).toEqual(['Oak', 'Oak veneer']);
    expect(r.total).toEqual({ name: 'Total', net: 700 });
    expect(narrow(list, { find: 'birch' })).toMatchObject({ rows: [], total: undefined });
  });
  it('finds an amount the way it is printed, and never totals an average', () => {
    expect(narrow(list, { find: '3.00' }).rows.map((x) => x.cells.name)).toEqual(['Pine']);
    const withAverage = { ...list, total: { name: 'Total', net: 1000, share: 33.3 } };
    expect(narrow(withAverage, { find: 'oak' }).total).toEqual({ name: 'Total', net: 700 });
  });
  it('sorts numbers as numbers, both ways, and leaves blanks last', () => {
    const gaps = make([{ name: 'A', n: 10 }, { name: 'B', n: null }, { name: 'C', n: 9 }], [col('name', 'What'), col('n', 'Number', 'count')]);
    expect(narrow(gaps, { sort: 'n' }).rows.map((x) => x.cells.name)).toEqual(['C', 'A', 'B']);
    expect(narrow(gaps, { sort: '-n' }).rows.map((x) => x.cells.name)).toEqual(['A', 'C', 'B']);
  });
  it('leaves a statement in its own order', () => {
    const s = make([{ name: 'Income', net: 5 }, { name: 'Total', net: 5 }], [col('name', 'What'), col('net', 'Net', 'money')], { style: (r) => (r.name === 'Total' ? 'total' : undefined) });
    expect(narrow(s, { find: 'income', sort: '-name' })).toBe(s);
  });
});

describe('finding and proving', () => {
  let w: World, grn: string, receipt: string, lone: string;
  /** Without an order, somebody has to approve it before it reaches the ledger. */
  const bill = async (supplierRef: string, supplierId: string, net: number, description: string, invoiceDate: string) => {
    const i = await captureInvoice(w.as('assistant'), { supplierId, supplierRef, invoiceDate, departmentId: w.dept('OPS'), lines: [{ description, qty: 1, unitPrice: net, taxCode: 'S', accountId: w.acc('7040') }] });
    if (i.status === 'approval') await decideInvoice(w.as('manager'), i.id, true);
  };
  beforeAll(async () => {
    w = await world({ today: '2026-10-14' });
    const r = await createRequisition(w.as('staff'), { title: 'Bench for the studio', departmentId: w.dept('IT'), supplierId: w.supplier.screens, lines: [{ description: 'Workbench', qty: 1, unitPrice: 20_000, taxCode: 'S', accountId: w.acc('7100') }] });
    const { poId } = await decideRequisition(w.as('holder'), r.id, true), [l] = await w.db.q('select id from po_lines where po_id = $1', [poId]);
    grn = (await receiveGoods(w.as('staff'), poId!, [{ poLineId: l.id, qty: 1 }])).number;
    await bill('BW-1', w.supplier.clean, 10_000, 'Cleaning in September', '2026-09-20'); await bill('BW-2', w.supplier.clean, 20_000, 'Cleaning in October', '2026-10-05'); await bill('FS-1', w.supplier.small, 90_000, 'Deep clean, café', '2026-10-06');
    await createSale(w.as('assistant'), { customerId: w.customer.harbour, date: '2026-10-07', lines: [{ description: 'Reception fit-out', qty: 1, unitPrice: 50_000, taxCode: 'S', accountId: w.acc('4000') }] });
    const got = await recordReceipt(w.as('assistant'), { customerId: w.customer.harbour, date: '2026-10-10', amount: 60_000, bankAccountId: w.bank, reference: 'HARBOUR OCT' });
    receipt = (await w.db.q('select number from receipts where id = $1', [got.id]))[0].number;
    const j = await submitJournal(w.as('accountant'), { date: '2026-10-08', description: 'Move the phone bill', lines: [{ accountId: w.acc('7100'), debit: 5_000 }, { accountId: w.acc('7040'), credit: 5_000 }] });
    await decideJournal(w.as('manager'), j.id, true); lone = j.id;
    await attach(w.as('accountant'), 'journal', lone, [{ name: 'Phone bill.txt', bytes: new TextEncoder().encode('Split of the October phone bill') }]);
  });
  afterAll(() => w.db.close());

  it('searches one kind of record, between two dates', async () => {
    const c = w.as('auditor'), titles = async (...a: [string, Parameters<typeof search>[3]?]) => (await search(c, a[0], 60, a[1])).map((f) => `${f.type}: ${f.title}`);
    expect(await titles('cleaning')).toEqual(expect.arrayContaining(['Supplier: Brightway Cleaning Ltd', 'Purchase invoice: Brightway Cleaning Ltd BW-1', 'Purchase invoice: Brightway Cleaning Ltd BW-2']));
    // The account it was charged to counts as well as the words on the invoice.
    expect(await titles('cleaning', { kind: 'Purchase invoice', ...RANGE })).toEqual(['Purchase invoice: Fern Sole Trader FS-1', 'Purchase invoice: Brightway Cleaning Ltd BW-2']);
    expect(await titles('cleaning brightway', { kind: 'Purchase invoice', ...RANGE })).toEqual(['Purchase invoice: Brightway Cleaning Ltd BW-2']);
    expect(await titles('workbench', { kind: 'Request' })).toHaveLength(1);
    expect(await titles('october phone bill', { kind: 'Document' })).toEqual(['Document: Phone bill.txt']);
    expect(await titles('100%')).toEqual([]);
  });
  it('knows a delivery and a receipt by their numbers', async () => {
    const c = w.as('auditor');
    expect(await findRecord(c, grn)).toMatchObject({ type: 'grn', label: grn });
    expect(await findRecord(c, receipt.toLowerCase().replace('-', ' '))).toMatchObject({ type: 'receipt', label: receipt });
    expect(await findRecord(c, 'bw 2')).toMatchObject({ type: 'ap_invoice' });
    expect(await findRecord(c, 'nothing like this')).toBeNull();
  });
  it('asks which record is meant when a reference fits more than one, and takes a name in front of it', async () => {
    const o = await world({ db: w.db, name: 'Shared Numbers Ltd' }), c = o.as('auditor'), enter = (supplier: string, supplierRef: string) => captureInvoice(o.as('assistant'), { supplierId: o.supplier[supplier], supplierRef, invoiceDate: '2026-10-05', lines: [{ description: 'Repairs', qty: 1, unitPrice: 10_000, taxCode: 'S', accountId: o.acc('7040') }] });
    const [mine, fern] = [await enter('clean', 'INV-104'), await enter('small', 'INV/104')], which = '"inv 104" could be more than one record: Brightway Cleaning Ltd INV-104 (PIN-00001) and Fern Sole Trader INV/104 (PIN-00002). Put the name in front of the number to say which.';
    expect((await findRecords(c, 'INV104')).map((h) => h.id)).toEqual([mine.id, fern.id]); await expect(findRecord(c, 'inv 104')).rejects.toThrow(which);
    for (const [ref, id] of [['Fern INV-104', fern.id], ['brightway cleaning inv 104', mine.id], ['PIN-00002', fern.id]] as const) expect((await findRecord(c, ref))?.id, ref).toBe(id);
    expect(await findRecord(c, 'Northlight INV-104')).toBeNull();
    // An auditor who is handed the wrong supplier's papers may not notice.
    await expect(createRequest(c, { title: 'Support for a repair', reference: 'INV-104' })).rejects.toThrow(/could be more than one record/);
    const id = await createRequest(c, { title: 'Support for a repair', reference: 'Fern INV-104' }); expect((await o.db.q('select entity_id from audit_requests where id = $1', [id]))[0].entity_id).toBe(fern.id);
    expect((await byRules(c, 'What happened to INV-104?')).text).toContain('could be more than one record'); expect((await byRules(c, 'What happened to INV-104 from Fern?')).found[0].title).toContain('Fern Sole Trader');
    // A supplier can number its invoices the way we number ours.
    await createSale(o.as('assistant'), { customerId: o.customer.harbour, date: '2026-10-07', lines: [{ description: 'Fit-out', qty: 1, unitPrice: 50_000, taxCode: 'S', accountId: o.acc('4000') }] });
    const ours = (await o.db.q('select id, number from ar_invoices where org_id = $1', [o.org.id]))[0]; await enter('screens', ours.number);
    await expect(findRecord(c, ours.number)).rejects.toThrow(`Northlight Displays Ltd ${ours.number} (PIN-00003) and Harbour Hotels Ltd ${ours.number}.`); expect((await findRecord(c, `Harbour ${ours.number}`))?.id).toBe(ours.id);
  });
  it('downloads the evidence for a whole sample, a folder for each item', async () => {
    const c = w.as('auditor'), choice = sampleChoice(c, { of: 'purchases', size: '2' });
    expect(choice).toMatchObject({ method: 'largest', from: '2026-04-01', to: '2026-10-14', seed: 20261014 });
    const pack = await samplePack(c, choice), files = unzip(pack.data), text = (n: string) => files.get(n)!.toString('utf8');
    expect(pack.name).toBe('Sample of purchase invoices 2026-04-01 to 2026-10-14.zip');
    expect(new Set([...files.keys()].filter((k) => k.includes('/')).map((k) => k.split('/')[0]))).toEqual(new Set(['001 FS-1 Fern Sole Trader', '002 BW-2 Brightway Cleaning Ltd']));
    expect(text('Sample.csv')).toContain('1,FS-1,Fern Sole Trader,2026-10-06,1080');
    expect(text('How it was selected.txt')).toContain('2 of 3 purchase invoices dated 1 Apr 2026 to 14 Oct 2026');
    expect((await w.db.q("select count(*) as n from audit_log where action = 'evidence_pack' and summary like '%as part of a sample'"))[0].n).toBe(2);
    await expect(samplePack(c, { ...choice, from: '2026-04-01', to: '2026-04-02' })).rejects.toThrow(/Nothing was recorded between these dates/);
    await expect(samplePack(w.as('assistant'), choice)).rejects.toThrow();
  });
  it('draws the same random sample again from the same number', async () => {
    const c = w.as('auditor'), choice = sampleChoice(c, { by: 'random', size: '2', seed: '7' });
    const ids = async (seed: number) => (await sample(c, { ...choice, seed })).items.map((i) => i.id);
    expect(await ids(7)).toEqual(await ids(7));
    expect(howSelected(await sample(c, choice))).toContain('chosen at random from the number 7');
    await expect(sample(c, { ...choice, seed: 1.5 })).rejects.toThrow(/whole number/);
  });
  it('gives a journal that stands alone its own entries as evidence', async () => {
    const files = unzip((await evidencePack(w.as('auditor'), 'journal', lone)).data);
    expect([...files.keys()]).toEqual(['Summary.txt', 'Entries.csv', 'History.csv', 'Documents/Phone bill.txt']);
    expect(files.get('Entries.csv')!.toString('utf8')).toMatch(/7100,.*,50,0\r?\n/);
    expect(files.get('Summary.txt')!.toString('utf8')).toMatch(/Prepared by accountant\nApproved by manager/);
  });
  it('puts a set of reports in one workbook, with only what the person may see', async () => {
    const c = w.as('manager'), ids = REPORTS.map((r) => r.id);
    for (const s of sets(c)) for (const r of s.reports) expect(ids).toContain(r.id);
    expect(sets(c).map((s) => s.id)).not.toContain('funds');
    expect(sets(w.as('staff'))).toEqual([]);
    const book = unzip((await runSet(c, 'month-end', { start: RANGE.from, end: RANGE.to })).data), names = [...book.get('xl/workbook.xml')!.toString('utf8').matchAll(/<sheet name="([^"]+)"/g)].map((m) => m[1]);
    expect(names).toHaveLength(12); expect(names).toEqual(expect.arrayContaining(['Profit and loss', 'Current account', 'Reserve account', 'Paid in advance']));
    await expect(runSet(c, 'funds', { start: RANGE.from, end: RANGE.to })).rejects.toThrow(/not found/);
  });
  it('draws a chart from the rows of the report itself', async () => {
    const c = w.as('manager'), r = await run(c, 'department-costs', RANGE), chart = chartFor('department-costs', r.result)!;
    expect(chart.labels).toEqual(r.result.rows.map((x) => x.cells.name));
    expect(chart.series[1].values).toEqual(r.result.rows.map((x) => x.cells.actual));
    expect(chartFor('trial-balance', (await run(c, 'trial-balance', { at: RANGE.to })).result)).toBeNull();
  });
});

describe('small readings', () => {
  it('keeps the pound sign in a file from an older system', () => {
    expect(textOf(new Uint8Array([0xa3, 0x35]))).toBe('£5');
    expect(textOf(new TextEncoder().encode('£5 café'))).toBe('£5 café');
    expect(textOf(new Uint8Array([0xff, 0xfe, 0xa3, 0x00, 0x35, 0x00]))).toBe('£5');
  });
  it('starts the academic year in September', () => { expect(['2026-08-31', '2026-09-01', '2027-08-31'].map(academicYear)).toEqual(['2025/26', '2026/27', '2026/27']); });
});
