import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { World, freshDb, invariants, world } from './world';
import { createOrganisation, ctxFor, addMember, systemCtx } from '@/server/org';
import { addFile, attachEvidence, commitMigration, createProject, dropRows, getProject, headings, moveState, recognise, rehearsalBook, rehearse, saveMapping, searchArchive, suggestMapping, trialCopy } from '@/server/domain/migration';
import { deliver, keepsMail } from '@/server/domain/mail';
import { sendMessage } from '@/server/core';
import { unzip } from './unzip';
import { decideJournal, submitJournal, trialBalance } from '@/server/domain/ledger';
import { controlChecks } from '@/server/domain/close';
import { items, openStock, saveItem, stockAgrees } from '@/server/domain/stock';
import { captureInvoice } from '@/server/domain/payables';
import { recordReceipt as receiveGoods } from '@/server/domain/purchasing';
import { importStatement, reconcile } from '@/server/domain/banking';
import { recordReceipt } from '@/server/domain/receivables';
import { movesDue, offSchedule, schedule } from '@/server/domain/advance';
import { addAsset, depreciationDue } from '@/server/domain/assets';
import { periodFor } from '@/server/domain/ledger';
import { search } from '@/server/domain/documents';
import { trail } from '@/server/domain/trail';
import { Ctx } from '@/server/context';

const TB = `Account code,Account name,Debit,Credit
20,Computer Equipment,3600.00,
21,Computer Equipment Depreciation,,1200.00
1100,Debtors Control Account,1800.00,
1200,Business Current Account,"25,400.00",
2100,Creditors Control Account,,2700.00
2109,Goods Received Not Invoiced,,800.00
1500,Prepaid expenses,300.00,
2400,Deferred revenue,,300.00
2200,VAT Liability,,1500.00
3000,Ordinary Share Capital,,100.00
3200,Profit and Loss Account,,"21,000.00"
4000,Sales,,"18,500.00"
5555,Workshop consumables,"15,000.00",
`;
const FILES: [Parameters<typeof addFile>[2], string][] = [
  ['trial_balance', TB],
  ['suppliers', 'Name,Email,VAT number,Payment terms,Sort code,Account number\nNorthlight Displays Ltd,accounts@northlight.example,GB987654321,30,20-00-00,12345678\nOld Mill Timber,sales@oldmill.example,,14,,'],
  ['customers', 'Name,Email,Payment terms\nHarbour Hotels Ltd,pay@harbour.example,30'],
  ['open_ap', 'Supplier,Reference,Date,Due date,Amount,Type\nNorthlight Displays Ltd,ND-880,01/09/2026,01/10/2026,1500.00,invoice\nOld Mill Timber,OM-12,15/09/2026,,1440.00,invoice\nOld Mill Timber,OM-12C,20/09/2026,,240.00,credit'],
  ['open_ar', 'Customer,Reference,Date,Due date,Amount,Type\nHarbour Hotels Ltd,S-1001,01/08/2026,31/08/2026,2400.00,invoice\nHarbour Hotels Ltd,CHQ 88,28/09/2026,,600.00,receipt'],
  ['open_orders', 'Order,Date,Supplier,Department,Description,Ordered,Received,Invoiced,Unit price,Account,VAT rate\nP-77,10/09/2026,Northlight Displays Ltd,IT,27 inch monitor,10,8,4,200.00,5555,20%\nP-78,12/09/2026,Old Mill Timber,Workshop,Oak board,5,0,0,30.00,5555,20'],
  ['uncleared', 'Account,Date,Reference,Amount\n1200,29/09/2026,Cheque 10044,-350.00'],
  ['assets', 'Name,Account,Acquired,Cost,Depreciation,Life months\nServer,20,01/10/2025,3600.00,1200.00,36'],
  ['advance', 'Description,Party,Account,End,Amount\nPolishing machine cover,Old Mill Timber,5555,31/12/2026,300.00\nWorkshop visits,Harbour Hotels Ltd,4000,30/11/2026,300.00'],
  ['contracts', 'Title,Supplier,Start,End,Notice days,Annual value,Auto renews,Licences bought,Licences used\nDisplay support,Northlight Displays Ltd,01/01/2026,31/12/2026,60,1200.00,yes,40,25'],
  ['history', 'Date,Reference,Account,Party,Description,Amount\n14/02/2025,ND-101,5555 Workshop consumables,Northlight Displays Ltd,Boiler room repair,450.00\n03/03/2025,JV-9,7030 Repairs,,Roof repair accrual,120.00'],
];
const MAP = { '20': '0020', '21': '0021', '2109': '2110', '3200': '3100', '5555': 'new:cost_of_sales' };

describe('moving from another system', () => {
  let c: Ctx, id: string, db: Awaited<ReturnType<typeof freshDb>>;
  beforeAll(async () => {
    db = await freshDb();
    const org = await createOrganisation(db, { name: 'Mover Ltd', sector: 'business', yearStartMonth: 4 }, '2026-10-05');
    const [u] = await db.q("insert into users (email, name, password_hash) values ('m@mover.example','Morgan','none') returning id");
    await addMember(systemCtx(db, org, '2026-10-05'), { name: 'Morgan', email: 'm@mover.example', role: 'finance_manager', approvalLimit: 1_000_000 });
    c = (await ctxFor(db, org.id, u.id, '2026-10-05'))!;
    id = await createProject(c, { name: '', source: 'LedgerPro', cutover: '2026-09-30' });
  });
  afterAll(() => db.close());
  const counts = async () => (await db.q('select (select count(*) from journals where org_id = $1) as j, (select count(*) from suppliers where org_id = $1) as s, (select count(*) from ap_invoices where org_id = $1) as i, (select count(*) from archive_lines where org_id = $1) as a', [c.org.id]))[0];

  it('recognises each file, by its columns when its name says nothing', () => {
    for (const [kind, csv] of FILES) expect([kind, recognise(`${kind.replace('open_ap', 'unpaid supplier invoices').replace('open_ar', 'unpaid customer invoices')}.csv`, csv)]).toEqual([kind, kind]);
    const by = (kind: string) => recognise('export (3).csv', FILES.find(([k]) => k === kind)![1]);
    expect(['trial_balance', 'open_ap', 'open_orders', 'assets', 'advance', 'contracts', 'suppliers'].map(by)).toEqual(['trial_balance', 'open_ap', 'open_orders', 'assets', 'advance', 'contracts', 'suppliers']);
    expect(recognise('notes.csv', 'Colour,Size\nRed,4')).toBeNull(); expect(recognise('empty.csv', '')).toBeNull();
    for (const [kind] of FILES) expect(recognise(`${kind.replaceAll('_', ' ')}.csv`, `${headings(kind).join(',')}\n${headings(kind).map(() => '1').join(',')}`), kind).not.toBeNull();
  });
  it('says exactly which column is missing', async () => {
    await expect(addFile(c, id, 'open_ap', 'ap.csv', 'Supplier,Date\nx,01/01/2026')).rejects.toThrow(/column called reference, amount/);
  });
  it('suggests a home for the accounts it recognises', async () => {
    await addFile(c, id, 'trial_balance', 'tb.csv', TB);
    expect((await getProject(c, id)).mapping).toMatchObject({ '1100': '1100', '1200': '1200', '2100': '2100', '2109': '2110', '2200': '2202', '3000': '3000', '3200': '3100', '4000': '4000', '5555': '' });
  });
  it('knows the usual names, and leaves the rest for a person', async () => {
    // Name, balance (credits negative), and the account it should suggest. Nothing means a person has to choose.
    const names: [string, number, string][] = [
      ['Debtors Ledger Control', 100, '1100'], ['Accounts Receivable', 100, '1100'], ['Other debtors', 100, ''], ['Accounts Payable', -100, '2100'], ['Sundry creditors', -100, ''], ['VAT payable', -100, '2202'], ['Sales Tax Control Account', -100, '2200'], ['Purchase Tax Control Account', 100, '2201'],
      ['P.A.Y.E.', -100, '2210'], ['PAYE Payable', -100, '2210'], ['National Insurance', -100, '2210'], ['National Insurance', 100, '6010'], ['Employers National Insurance', 100, '6010'], ['Employers N.I.', 100, '6010'], ['Pensions Costs', 100, '6020'], ['Pensions payable', -100, '2220'], ['Pension contributions', 100, '6020'],
      ['Gross Wages', 100, '6000'], ['Wages control', -100, '2230'], ['Direct wages', 100, ''], ['Directors\' remuneration', 100, '6000'], ['Directors loan account', -100, '2250'], ['Director\'s current account', 100, '2250'], ['Loan from director', -100, '2250'], ['Business loan', -100, '2300'], ['Loan interest', 100, '7510'], ['Interest payable', 100, '7510'], ['Bank interest', 100, '7510'], ['Bank interest received', -100, '4910'],
      ['Bank current account', 100, '1200'], ['Bank deposit account', 100, '1210'], ['Corporation tax', -100, '2240'], ['Corporation tax', 100, '9000'], ['Deferred taxation', -100, '2400'], ['Deferred tax', 100, '9010'], ['Ordinary shares', -100, '3000'], ['Dividends', 100, '3050'], ['Dividends received', -100, ''], ['Dividends payable', -100, ''], ['Charitable donations', 100, '7720'], ['Donations received', -100, ''], ['Political donations', 100, ''], ['Profit and Loss b/fwd, brought forward', -100, '3100'], ['Sales North', -100, '4000'], ['Sales commission', 100, ''], ['Sundry income', -100, '4900'],
      ['Purchases', 100, '5000'], ['Subcontractors\' costs', 100, '5010'], ['Plant hire', 100, '5020'], ['Van hire', 100, ''], ['Rent', 100, '7000'], ['Rent received', -100, ''], ['General Rates', 100, '7010'], ['Water rates', 100, ''], ['Electricity', 100, '7020'], ['Light, Power, Heating', 100, '7020'], ['Repairs & Maintenance', 100, '7030'], ['Computer repairs', 100, ''],
      ['IT Software and Consumables', 100, '7110'], ['Telephone & Fax', 100, '7120'], ['Travel and entertainment', 100, ''], ['Client entertainment', 100, '7210'], ['Staff entertaining', 100, ''], ['Professional indemnity insurance', 100, '7320'], ['Audit & Accountancy fees', 100, '7310'], ['Legal Fees', 100, '7300'], ['Advertising', 100, '7400'], ['Bank Fees', 100, '7500'], ['Postage and Carriage', 100, '7600'],
      ['Office Equipment Depreciation', 100, '8000'], ['Office Equipment Depreciation', -100, ''], ['Plant and Machinery', 100, '0040'], ['Plant/Machinery Depreciation', -100, '0041'], ['Computers', 100, '0020'], ['Furniture and Fixtures', 100, '0030'], ['Motor Vehicles', 100, ''], ['Petty cash', 100, ''], ['Company credit card', -100, ''],
    ];
    const got = await suggestMapping(c, names.map(([name, v], i) => ({ code: `X${i}`, name, debit: v > 0 ? String(v) : '', credit: v < 0 ? String(-v) : '' })));
    expect(names.map(([name, v], i) => [name, v, got[`X${i}`]])).toEqual(names);
    // Two old bank accounts never end up in one, because neither could be reconciled afterwards.
    expect(await suggestMapping(c, [{ code: '1', name: 'Bank current account', balance: '10' }, { code: '2', name: 'Bank euro account', balance: '10' }])).toEqual({ 1: '1200', 2: '' });
  });
  it('refuses to load anything until the detail agrees', async () => {
    const r = await rehearse(c, id);
    expect(r.passed).toBe(false);
    expect(r.checks.filter((k) => k.state === 'fail').map((k) => k.key)).toEqual(['mapped', 'ap', 'ar', 'grni']);
    await expect(commitMigration(c, id)).rejects.toThrow(/rehearse again/);
    for (const [kind, csv] of FILES) await addFile(c, id, kind, `${kind}.csv`, csv);
    await saveMapping(c, id, MAP);
  });
  it('rehearses the whole move and keeps nothing', async () => {
    const before = await counts(), r = await rehearse(c, id);
    expect(r.checks.filter((k) => k.state === 'fail')).toEqual([]);
    expect(r.passed).toBe(true);
    expect(r.compared.every((x) => x.source === x.result)).toBe(true); expect(r.compared).toHaveLength(13);
    expect(r.checks.find((k) => k.key === 'profit')!.detail).toContain('a profit of £3,500.00 and net assets of £24,600.00');
    expect(await counts()).toEqual(before); expect(before).toEqual({ j: 0, s: 0, i: 0, a: 0 });
    expect(r.at.slice(0, 4)).toMatch(/^\d{4}$/);
    const s = await moveState(c, id); expect([s.current, s.taken, s.accounts.length, s.files.open_ap]).toEqual([true, false, 13, { filename: 'open_ap.csv', rows: 3 }]);
    const book = await rehearsalBook(c, id), sheets = [...unzip(book.data).get('xl/workbook.xml')!.toString('utf8').matchAll(/<sheet name="([^"]+)"/g)].map((m) => m[1]);
    expect(book.name).toBe('Move from LedgerPro 2026-09-30.xlsx'); expect(sheets).toEqual(['Checks', 'Accounts compared', 'What was loaded']);
  });
  it('rejects a trial balance that is a penny out', async () => {
    await addFile(c, id, 'trial_balance', 'tb.csv', TB.replace('18,500.00', '18,500.01'));
    const r = await rehearse(c, id);
    expect(r.checks.find((k) => k.key === 'tb')).toMatchObject({ state: 'fail', detail: 'Debits and credits differ by £0.01.' });
    // Putting the file right leaves the old result behind, so the screen has to say it no longer counts.
    await addFile(c, id, 'trial_balance', 'tb.csv', TB); expect((await moveState(c, id)).current).toBe(false);
    await addFile(c, id, 'trial_balance', 'tb.csv', TB); await rehearse(c, id);
  });
  it('lets a trial copy be explored without touching the real organisation', async () => {
    const t = (await ctxFor(db, await trialCopy(c, id), c.userId!, c.today))!;
    expect(t.org.name).toBe('Mover Ltd trial'); expect((await trialBalance(t, '2026-09-30')).find((a) => a.code === '1200')!.balance).toBe(2_540_000);
    expect((await counts()).j).toBe(0);
    // It holds real customers' addresses, so nothing may leave it even when the server can send.
    expect([keepsMail(t.org), keepsMail(c.org)]).toEqual([true, false]);
    const out: string[] = [], transport = { sendMail: async (m: { to: string }) => { out.push(m.to); } }, mail = { kind: 'chase', to: 'pay@harbour.example', subject: 'Overdue', body: 'Please pay', status: 'queued' as const };
    await sendMessage(t, mail); await deliver(t, undefined, transport as never); expect(out).toEqual([]);
    await sendMessage(c, mail); await deliver(c, undefined, transport as never); expect(out).toEqual(['pay@harbour.example']);
  });
  it('commits only what was rehearsed, once', async () => {
    await saveMapping(c, id, { '4000': '4010' });
    await expect(commitMigration(c, id)).rejects.toThrow(/rehearse again/);
    await saveMapping(c, id, { '4000': '4000' }); await rehearse(c, id);
    expect((await commitMigration(c, id)).passed).toBe(true);
    await expect(commitMigration(c, id)).rejects.toThrow(/finished/);
    expect(await invariants({ as: () => c } as unknown as World)).toEqual({ ok: true, why: [] });
    expect((await periodFor(c, '2026-09-30')).status).toBe('closed'); expect((await periodFor(c, '2026-10-01')).status).toBe('open');
  });
  it('carries on with the part-delivered order where the old system stopped', async () => {
    const [po] = await db.q("select id, status from purchase_orders where org_id = $1 and number = 'P-77'", [c.org.id]);
    expect(await db.q('select qty, received, invoiced from po_line_position where po_id = $1', [po.id])).toEqual([{ qty: 6, received: 4, invoiced: 0 }]);
    const [s] = await db.q("select id from suppliers where org_id = $1 and name like 'Northlight%'", [c.org.id]);
    const bill = (supplierRef: string, qty: number) => captureInvoice(c, { supplierId: s.id, supplierRef, invoiceDate: '2026-10-02', poNumber: 'P-77', lines: [{ description: '27 inch monitor', qty, unitPrice: 20_000, taxCode: 'S' }] });
    await expect(bill('ND-880', 4)).rejects.toThrow(/already recorded/);
    expect((await bill('ND-901', 6)).status).toBe('on_hold');
    const [l] = await db.q('select po_line_id from po_line_position where po_id = $1', [po.id]);
    expect((await receiveGoods(c, po.id, [{ poLineId: l.po_line_id, qty: 2 }])).released).toEqual(['ND-901']);
    expect(await invariants({ as: () => c } as unknown as World)).toEqual({ ok: true, why: [] });
    expect((await trail(c, 'po', po.id)).slips.map((x) => x.stage)).toEqual(['order', 'receipt', 'receipt', 'invoice', 'payment']);
  });
  it('clears the old cheque when it reaches the bank, and still reconciles', async () => {
    const [b] = await db.q("select b.id, b.opening_balance from bank_accounts b join accounts a on a.id = b.account_id where b.org_id = $1 and a.code = '1200'", [c.org.id]);
    expect(b.opening_balance).toBe(2_575_000);
    expect((await reconcile(c, b.id, '2026-10-01')).difference).toBe(0);
    expect((await importStatement(c, b.id, [{ date: '2026-10-03', description: 'CHEQUE 010044', amount: -35_000 }])).matched).toBe(1);
    const r = await reconcile(c, b.id, '2026-10-05'); expect([r.difference, r.notAtBank.length, r.statement]).toEqual([0, 0, 2_540_000]);
  });
  it('lets brought-forward money and invoices settle each other', async () => {
    const [k] = await db.q('select id from customers where org_id = $1', [c.org.id]);
    const [b] = await db.q("select b.id from bank_accounts b join accounts a on a.id = b.account_id where b.org_id = $1 and a.code = '1200'", [c.org.id]);
    const { allocate } = await import('@/server/domain/receivables');
    const [i] = await db.q("select id from ar_invoices where org_id = $1 and number = 'S-1001'", [c.org.id]);
    await allocate(c, (await db.q("select id from receipts where org_id = $1 and reference = 'CHQ 88'", [c.org.id]))[0].id, [{ invoiceId: i.id, amount: 60_000 }]);
    await recordReceipt(c, { customerId: k.id, date: '2026-10-05', amount: 180_000, bankAccountId: b.id, reference: 'S-1001' });
    expect((await db.q('select status from ar_invoices where id = $1', [i.id]))[0].status).toBe('paid');
  });
  it('depreciates the server from where it left off', async () => {
    expect((await depreciationDue(c, await periodFor(c, '2026-10-31')))[0].amount).toBe(10_000);
  });
  it('shares out what was paid in advance from where it left off', async () => {
    expect((await schedule(c, '2026-09-30')).map((d) => [d.kind, d.description, d.party, d.held, d.unused])).toEqual([['cost', 'Polishing machine cover', 'Old Mill Timber', 300_00, 300_00], ['income', 'Workshop visits', 'Harbour Hotels Ltd', 300_00, 300_00]]);
    // Three months of cover and two of visits are left, so October takes a third of one and half of the other.
    expect((await movesDue(c, await periodFor(c, '2026-10-31'))).map((d) => d.move)).toEqual([-100_00, -150_00]);
    expect((await offSchedule(c, c.today)).map((o) => o.difference)).toEqual([0, 0]);
  });
  it('says what is wrong with a list of what was paid in advance', async () => {
    const org = await createOrganisation(db, { name: 'Late Ltd', sector: 'business', yearStartMonth: 4 }, '2026-10-05'), n = { ...c, org } as Ctx;
    const x = await createProject(n, { name: '', source: 'LedgerPro', cutover: '2026-09-30' }); await addFile(n, x, 'trial_balance', 'tb.csv', TB); await saveMapping(n, x, MAP);
    const check = async () => (await moveState(n, x)).checks.find((k) => k.key === 'advance')!;
    expect(await check()).toMatchObject({ state: 'note', detail: 'The ledger has £300.00 of prepayments and £300.00 of deferred income, and no file of what it is for, so NewBooks can\'t share it over the months it covers.' });
    await addFile(n, x, 'advance', 'a.csv', 'Description,Account,Last day,Amount\nCover,5555,31/12/2026,250.00\nOld,5555,31/08/2026,10.00\nTill,1200,31/12/2026,5.00\nVisits,4000,30/11/2026,300.00');
    expect(await check()).toMatchObject({ state: 'fail', rows: ['Old: it ended on 31 Aug 2026, so nothing should be left', 'Till: 1200 isn\'t a cost or an income account', '1150: the trial balance has £300.00 and the costs in the file come to £260.00'] });
  });
  it('keeps the old transactions searchable and links scanned evidence', async () => {
    expect((await searchArchive(c, 'boiler repair')).map((a) => a.reference)).toEqual(['ND-101']);
    expect((await searchArchive(c, 'repair', 10, { from: '2025-03-01' })).map((a) => a.reference)).toEqual(['JV-9']); expect((await searchArchive(c, '', 10, { to: '2025-02-28' })).map((a) => a.reference)).toEqual(['ND-101']);
    const text = (s: string) => new TextEncoder().encode(s);
    expect(await attachEvidence(c, id, [{ name: 'OM-12.txt', bytes: text('Old Mill Timber invoice') }, { name: 'scan0007.txt', bytes: text('Unknown page') }])).toEqual({ linked: 1, loose: ['scan0007.txt'] });
    expect((await search(c, 'old mill timber')).some((f) => f.type === 'Document')).toBe(true);
  });
});

describe('stock that comes with a move', () => {
  const BOOKS = 'Code,Name,Debit,Credit\n1001,Stock,460.00,\n1200,Bank,540.00,\n3000,Share capital,,1000.00';
  const LIST = 'Item code,Name,Qty,Cost,Unit,Supplier,Reorder level,Reorder quantity,Selling price\noak-27,Oak board 27mm,10,400.00,board,Old Mill Timber,4,20,75.00\nGL-1,Wood glue,12,60.00,,,,,';
  const start = async (modules?: string[]) => {
    const w = await world({ today: '2026-10-05' });
    if (modules) await w.db.q('update organisations set modules = $2 where id = $1', [w.org.id, modules]);
    const c = (await ctxFor(w.db, w.org.id, w.as('manager').userId!, '2026-10-05'))!, id = await createProject(c, { name: '', source: 'LedgerPro', cutover: '2026-09-30' });
    await addFile(c, id, 'trial_balance', 'tb.csv', BOOKS); await addFile(c, id, 'suppliers', 'suppliers.csv', 'Name\nOld Mill Timber');
    return { w, c, id, check: async (k: string) => (await moveState(c, id)).checks.find((x) => x.key === k) };
  };

  it('has to say what the stock balance is made of, and then nothing more is posted', async () => {
    const { w, c, id, check } = await start();
    expect((await getProject(c, id)).mapping).toMatchObject({ '1001': '1000' });
    expect(await check('stock')).toMatchObject({ state: 'fail', detail: 'The trial balance has £460.00 here, so add the file of the items in stock.' });
    expect(recognise('stock list.csv', LIST)).toBe('stock'); expect(recognise('export.csv', LIST)).toBe('stock');
    await addFile(c, id, 'stock', 'stock.csv', LIST.replace('60.00', '55.00'));
    expect((await check('stock'))!.detail).toBe('The trial balance says £460.00 and the items in stock add up to £455.00, a difference of £5.00.');
    await addFile(c, id, 'stock', 'stock.csv', LIST);
    const r = await rehearse(c, id); expect(r.checks.filter((k) => k.state === 'fail')).toEqual([]);
    expect(r.loaded.find((x) => x.what === 'Items in stock')).toMatchObject({ count: 2, value: 460_00 });
    expect((await commitMigration(c, id)).passed).toBe(true);
    expect((await items(c)).map((i) => [i.code, i.unit, i.on_hand, i.value, i.reorder_at, i.reorder_qty, i.buy_price, i.sell_price, i.supplier])).toEqual([['GL-1', 'each', 12, 60_00, null, null, 5_00, null, null], ['OAK-27', 'board', 10, 400_00, 4, 20, 40_00, 75_00, 'Old Mill Timber']]);
    expect(await w.db.q("select 1 from journals where org_id = $1 and source = 'stock_opening'", [c.org.id])).toEqual([]);
    expect(await stockAgrees(c)).toMatchObject({ items: 460_00, ledger: 460_00 });
    await invariants(w);
  });
  it('is refused when a row makes no sense', async () => {
    const { c, id, check } = await start();
    await addFile(c, id, 'stock', 'stock.csv', 'Code,Name,Quantity,Cost,Reorder at\nA,A thing,0,60.00,\na,Another,4,400.00,3');
    expect((await check('items'))!.rows).toEqual(['A A thing cost £60.00, and none is held', 'A Another has a level to ask at and no amount to ask for']);
    expect((await check('duplicates'))!.rows).toEqual(['Item of stock A']);
  });
  it('is only a balance where stock isn\'t kept here, until somebody switches it on and says what it is', async () => {
    const { w, c, id, check } = await start(['core', 'purchasing', 'payables', 'receivables', 'banking', 'migration']);
    expect(await check('stock')).toBeUndefined();
    await addFile(c, id, 'stock', 'stock.csv', LIST); expect((await check('stock'))!.detail).toContain('Stock is switched off here.');
    await dropRows(c, id, 'stock'); expect((await rehearse(c, id)).passed).toBe(true); await commitMigration(c, id);
    // Kept by hand: a stocktake at the month end is a journal, as it always was.
    const stock = w.acc('1000'), shut = await submitJournal(c, { date: '2026-10-02', description: 'Closing stock', lines: [{ accountId: w.acc('5000'), debit: 60_00 }, { accountId: stock, credit: 60_00 }] });
    await decideJournal((await ctxFor(w.db, w.org.id, w.as('director').userId!, '2026-10-05'))!, shut.id, true);
    await w.db.q("update organisations set modules = array_append(modules, 'stock') where id = $1", [w.org.id]);
    const on = (await ctxFor(w.db, w.org.id, c.userId!, '2026-10-05'))!;
    await expect(submitJournal(on, { date: '2026-10-02', description: 'Again', lines: [{ accountId: w.acc('5000'), debit: 1_00 }, { accountId: stock, credit: 1_00 }] })).rejects.toThrow('switch Stock off in Settings while nothing is held');
    expect((await controlChecks(on, on.today)).find((k) => k.name === 'Stock')).toMatchObject({ ledger: 400_00, detail: 0 });
    const oak = await saveItem(on, { code: 'OAK', name: 'Oak board' }), glue = await saveItem(on, { code: 'GLUE', name: 'Wood glue' });
    expect(await openStock(on, { itemId: oak, qty: 10, value: 380_00, date: on.today })).toBe(0);
    // Twenty pounds of the glue was in the ledger. The other ten wasn't, so that goes in against suspense.
    expect(await openStock(on, { itemId: glue, qty: 6, value: 30_00, date: on.today })).toBe(10_00);
    expect(await stockAgrees(on)).toMatchObject({ items: 410_00, ledger: 410_00 });
  });
});

describe('moving what is kept for years', () => {
  const OWNED = `Account code,Account name,Debit,Credit
10,Leasehold Improvements,"20,000.00",
11,Leasehold Improvements Depreciation,,5000.00
20,Computer Equipment,3600.00,
21,Computer Equipment Depreciation,,1200.00
1200,Business Current Account,"1,000.00",
3000,Ordinary Share Capital,,100.00
3200,Profit and Loss Account,,"18,300.00"
`;
  it('goes on when the file leaves something out, says what, and month end asks until it is on the register', async () => {
    const w = await world({ today: '2026-10-05' }), c = (await ctxFor(w.db, w.org.id, w.as('manager').userId!, '2026-10-05'))!, id = await createProject(c, { name: '', source: 'LedgerPro', cutover: '2026-09-30' });
    await addFile(c, id, 'trial_balance', 'tb.csv', OWNED); await addFile(c, id, 'assets', 'assets.csv', 'Name,Account,Acquired,Cost,Depreciation,Life months\nServer,20,01/10/2025,3600.00,1200.00,36');
    await saveMapping(c, id, { ...(await getProject(c, id)).mapping, '10': '0010', '11': '0011', '20': '0020', '21': '0021', '3200': '3100' });
    const r = await rehearse(c, id); expect(r.checks.filter((k) => k.state === 'fail')).toEqual([]);
    expect(r.checks.find((k) => k.key === 'assets')).toMatchObject({ state: 'pass', detail: '1 asset agrees to the ledger.' });
    expect(r.checks.find((k) => k.key === 'unregistered')).toMatchObject({ state: 'note', rows: ['0010 Leasehold improvements: cost: £20,000.00', '0011 Leasehold improvements: depreciation: £5,000.00'] });
    // Depreciation can't be worked out for what isn't on the register, so nobody is told that everything agrees.
    expect(r.checks.find((k) => k.key === 'controls')!.detail).not.toContain('Fixed assets');
    expect((await commitMigration(c, id)).passed).toBe(true);
    const off = async () => (await controlChecks(c, c.today)).filter((k) => k.difference).map((k) => [k.name, k.ledger, k.detail]);
    expect(await off()).toEqual([['0010 Leasehold improvements: cost', 20_000_00, 0], ['0011 Leasehold improvements: depreciation', -5_000_00, 0]]);
    await addAsset(c, { name: 'Workshop floor', costAccountId: w.acc('0010'), acquired: '2024-10-01', cost: 20_000_00, lifeMonths: 96, accumulated: 5_000_00 }); expect(await off()).toEqual([]);
  });
});
