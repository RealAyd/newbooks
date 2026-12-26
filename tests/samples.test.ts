import { readFileSync, readdirSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { World, freshDb, invariants } from './world';
import { signUp, ctxFor } from '@/server/org';
import { Ctx } from '@/server/context';
import { movesDue, offSchedule } from '@/server/domain/advance';
import { importStatement, readStatement, reconcile } from '@/server/domain/banking';
import { raiseNotices } from '@/server/domain/contracts';
import { periodFor } from '@/server/domain/ledger';
import { upload } from '@/server/domain/mail';
import { addFile, commitMigration, createProject, moveState, recognise, rehearse, saveMapping, searchArchive } from '@/server/domain/migration';
import { recordReceipt } from '@/server/domain/purchasing';
import { items, stockAgrees } from '@/server/domain/stock';

const TODAY = '2026-12-10', read = (name: string) => readFileSync(`samples/${name}`), csv = (name: string) => read(`move/${name}`).toString('utf8');

// The files in samples/ are there to be tried by hand. This does what samples/README.md says, so the two can't drift apart.
describe('the sample files', () => {
  let c: Ctx, id: string, db: Awaited<ReturnType<typeof freshDb>>;
  beforeAll(async () => {
    db = await freshDb();
    const who = await signUp(db, { name: 'Robin Vale', email: 'robin@juniper.example', password: 'a long and private password' }, { name: 'Juniper Catering Ltd', sector: 'business', yearStartMonth: 4 }, TODAY);
    c = (await ctxFor(db, who.orgId, who.userId, TODAY))!;
    id = await createProject(c, { name: '', source: 'Old Ledger', cutover: '2026-11-30' });
  });
  afterAll(() => db.close());
  const fails = async () => (await moveState(c, id)).checks.filter((k) => k.state === 'fail');

  it('are each recognised by what they hold', async () => {
    const names = readdirSync('samples/move').filter((n) => n !== 'unpaid-supplier-invoices-complete.csv');
    for (const n of names) { const kind = recognise(n, csv(n)); expect(kind, n).not.toBeNull(); await addFile(c, id, kind!, n, csv(n)); }
    expect(Object.keys((await moveState(c, id)).files)).toHaveLength(12);
  });
  it('leave a missing bill and some accounts for a person to put right', async () => {
    const s = await moveState(c, id);
    expect(s.accounts.filter((a) => a.balance && !a.to).map((a) => a.name)).toEqual(['Kitchen equipment', 'Kitchen equipment depreciation', 'Catering jobs', 'Café takings', 'Ingredients', 'Boxes and napkins']);
    expect((await fails()).find((k) => k.key === 'ap')!.detail).toContain('a difference of £612.00');
  });
  it('pass every check once that is done', async () => {
    await saveMapping(c, id, { '0051': '0040', '0052': '0041', '4001': '4000', '4002': 'new:turnover', '5001': '5000', '5002': 'new:cost_of_sales' });
    await addFile(c, id, 'open_ap', 'unpaid-supplier-invoices-complete.csv', csv('unpaid-supplier-invoices-complete.csv'));
    expect(await fails()).toEqual([]);
    const r = await rehearse(c, id); expect([r.passed, r.compared.length, r.compared.filter((x) => x.source !== x.result)]).toEqual([true, 34, []]);
    expect((await commitMigration(c, id)).passed).toBe(true);
    expect((await items(c)).map((i) => [i.code, i.on_hand, i.value])).toEqual([['COF-1', 15, 150_00], ['WINE-6', 8, 336_00]]); expect(await stockAgrees(c)).toMatchObject({ items: 486_00, ledger: 486_00 });
    expect(await invariants({ as: () => c } as unknown as World)).toEqual({ ok: true, why: [] });
  });
  it('let the December statement match what came across', async () => {
    const [b] = await db.q("select b.id from bank_accounts b join accounts a on a.id = b.account_id where b.org_id = $1 and a.code = '1200'", [c.org.id]);
    const r = await importStatement(c, b.id, readStatement(read('bank-statement-december.csv').toString('utf8')));
    expect([r.added, r.matched]).toEqual([5, 4]);
    expect(await db.q('select description, amount from bank_transactions where org_id = $1 and journal_id is null', [c.org.id])).toEqual([{ description: 'ACCOUNT CHARGES', amount: -42_10 }]);
    const k = await reconcile(c, b.id, TODAY); expect([k.statement, k.ledger, k.notInLedger.map((t) => t.amount), k.difference]).toEqual([22_383_55, 22_425_65, [-42_10], 0]);
  });
  it('hold the invoice for ten cases until the last two of a half-delivered order arrive', async () => {
    const [r] = await upload(c, [{ name: 'invoice-TP-219.pdf', bytes: read('invoice-TP-219.pdf') }]);
    const inv = async () => (await db.q('select status, net from ap_invoices where id = $1', [r.invoiceId]))[0];
    expect(await inv()).toEqual({ status: 'on_hold', net: 385_00 });
    const [l] = await db.q("select p.po_id, p.po_line_id from po_line_position p join purchase_orders o on o.id = p.po_id where o.org_id = $1 and o.number = 'PO-310'", [c.org.id]);
    expect((await recordReceipt(c, l.po_id, [{ poLineId: l.po_line_id, qty: 2 }])).released).toEqual(['TP-219']);
    expect((await inv()).status).toBe('posted');
    expect(await invariants({ as: () => c } as unknown as World)).toEqual({ ok: true, why: [] });
  });
  it('carry the insurance and the software on, month by month', async () => {
    const jan = (await ctxFor(db, c.org.id, c.userId!, '2027-01-04'))!;
    expect((await movesDue(jan, await periodFor(jan, '2026-12-31'))).map((d) => [d.description, d.party, d.move])).toEqual([['Rota software, to 31 January 2027', 'Rotaboard Ltd', -48_00], ['Kitchen and public liability insurance, to 31 March 2027 (Hartwell Mutual Ltd)', null, -131_00]]);
    expect(await offSchedule(jan, '2026-12-31')).toMatchObject([{ ledger: 620_00, difference: 0 }, { ledger: 0, difference: 0 }]);
  });
  it('keep the old papers findable, and the next notice date in view', async () => {
    expect((await searchArchive(c, 'cold room')).map((l) => l.reference).sort()).toEqual(['CR-071', 'CR-074', 'CR-102']);
    await raiseNotices(c);
    expect(await db.q("select title from tasks where org_id = $1 and kind = 'contract_decision' order by due_on", [c.org.id])).toEqual([{ title: 'Decide on Rota software before 1 Jan 2027' }, { title: 'Decide on Card terminals before 29 Jan 2027' }]);
  });
});
