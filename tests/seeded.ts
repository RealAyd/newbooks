import { expect } from 'vitest';
import { freshDb, openItemsOff, totalsOff } from './world';
import { seed } from '@/server/seed';
import { ctxFor, departments, members } from '@/server/org';
import type { Ctx } from '@/server/context';
import type { Db } from '@/server/db/client';
import { allowed } from '@/server/context';
import { byRules, suggestions } from '@/server/assistant';
import { everyMonth, oftenEntered } from '@/server/domain/again';
import { auditRequests } from '@/server/domain/auditing';
import { bankAccounts, cashForecast, reconcile } from '@/server/domain/banking';
import { budgetLines, byAccount, position } from '@/server/domain/budgets';
import { controlChecks, closeChecks, suggestAccruals } from '@/server/domain/close';
import { contracts } from '@/server/domain/contracts';
import { search } from '@/server/domain/documents';
import { balanceSheet, periodFor, trialBalance } from '@/server/domain/ledger';
import { moveState, projects } from '@/server/domain/migration';
import { portal, theirOrders } from '@/server/domain/portal';
import { openPurchases, openSales } from '@/server/domain/receivables';
import { vatReturn } from '@/server/domain/tax';
import { trail } from '@/server/domain/trail';
import { available, asExcel, params, run } from '@/server/reports';
import { decisions, pack, packPeriods } from '@/server/reports/pack';
import { explainAccount, explainMovement, explainSpending, againstBudget, lastMonth } from '@/server/reports/variance';
import { outlook, scenarios } from '@/server/domain/scenarios';
import { shown } from '@/server/reports/types';
import { addDays, addMonths, Day, startOfMonth } from '@/lib/dates';
import { sum } from '@/lib/money';

/** The demonstration is loaded relative to today, so it has to obey every accounting rule whichever day that is. One date is also read twice, with its records stored in another order. */
export async function checkSeed(day: Day, twice = false): Promise<void> {
  const db = await freshDb();
  try {
    await seed(db, day);
    const orgs = await db.q('select id, name from organisations order by name');
    expect(orgs.map((o) => o.name)).toEqual(['Beacon Learning Trust', 'Calder & Finch Ltd', 'Fernhill Joinery Ltd', 'Hollin Bakery Ltd']);
    const [{ id: rowan }] = await db.q("select id from users where name = 'Rowan Pike'");
    for (const o of orgs) {
      const c = (await ctxFor(db, o.id, rowan, day))!;
      expect((await controlChecks(c, day)).filter((k) => k.difference), o.name).toEqual([]);
      expect(sum(await trialBalance(c, day), (a) => a.balance), o.name).toBe(0);
      expect((await balanceSheet(c, day)).balances, o.name).toBe(true);
      for (const b of await bankAccounts(c)) expect((await reconcile(c, b.id, day)).difference, `${o.name} ${b.name}`).toBe(0);
      await checkReports(c, o.name);
      expect(await openItemsOff(c, Array.from({ length: 30 }, (_, n) => addDays(day, -n * 17))), o.name).toEqual([]);
      // The accounts of each department have to add up to what its budget holder is told is left.
      const rows = await byAccount(c, day);
      for (const d of new Set(rows.map((r) => r.department_id))) {
        const own = rows.filter((r) => r.department_id === d), p = await position(c, null, d, day);
        for (const k of ['budget', 'actual', 'reserved'] as const) expect(sum(own, (r) => r[k]), `${o.name} ${own[0].department} ${k}`).toBe(p[k]);
      }
    }
    expect(await totalsOff(db)).toEqual([]);
    const one = await db.q('select po_line_id, received, invoiced, not_billed from po_line_position order by 1'); expect(one.length).toBeGreaterThan(40);
    expect(await db.q('select po_line_id, received, invoiced, not_billed from po_line_positions order by 1')).toEqual(one);
    const late = await db.q("select summary from audit_log where at >= $1::date", [day]);
    expect(late, 'nothing is recorded as happening today or later').toEqual([]);
    expect((await db.q("select count(*) as n from messages where direction = 'out' and status in ('queued','failed')"))[0].n).toBe(0);

    const calder = orgs.find((o) => o.name.startsWith('Calder'))!;
    const [held] = await db.q("select i.hold_reason from ap_invoices i join suppliers s on s.id = i.supplier_id where i.org_id = $1 and i.status = 'on_hold' and s.name like 'Northlight%'", [calder.id]);
    expect(held.hold_reason).toBe('Invoiced for 10 x 27 inch monitor, 8 received.');
    const [reply] = await db.q("select body from messages where org_id = $1 and kind = 'enquiry_reply' and status = 'draft'", [calder.id]);
    expect(reply.body).toContain('8 received out of the 10 you have invoiced');
    // One month is left open and close to ready, so that there is a month end to finish.
    const c = (await ctxFor(db, calder.id, rowan, day))!, last = await periodFor(c, addMonths(day, -1)), before = await periodFor(c, addMonths(day, -2));
    expect([before.status, last.status]).toEqual(['closed', 'open']);
    expect((await closeChecks(c, last)).filter((k) => k.key.startsWith('control') || k.key === 'balance').every((k) => k.state === 'done')).toBe(true);
    const [bakery] = await db.q("select m.last_report->>'passed' as passed from migrations_in m join organisations o on o.id = m.org_id where o.name like 'Hollin%'");
    expect(bakery.passed).toBe('false');
    // The joiner's move from Xero is waiting for somebody to connect it, with the books closed at the end of last month.
    const [joiner] = await db.q<{ source_system: string; cutover: Day; status: string; source_link: string | null; files: number; started: Day }>("select m.source_system, m.cutover, m.status, m.source_link, (select count(*)::int from migration_files f where f.migration_id = m.id) as files, (select min(a.at)::date::text from audit_log a where a.entity_id = m.id) as started from migrations_in m join organisations o on o.id = m.org_id where o.name like 'Fernhill%'");
    expect(joiner).toMatchObject({ source_system: 'Xero', status: 'preparing', source_link: null, files: 0, cutover: addDays(startOfMonth(joiner.started), -1) });
    expect(joiner.started < day).toBe(true);

    if (!twice) return;
    const first = await everything(db, day);
    await shuffle(db);
    const again = await everything(db, day);
    expect(first.size).toBeGreaterThan(300);
    expect([...first.keys()].filter((k) => first.get(k) !== again.get(k)), 'the same records always come out in the same order').toEqual([]);
  } finally { await db.close(); }
}

/** Stores every row again in a random order and lets the database count them, which changes how it looks things up. Nothing in the rows changes. */
async function shuffle(db: Db): Promise<void> {
  await db.tx(async (d) => {
    await d.q('set local session_replication_role = replica');
    for (const { t } of await d.q<{ t: string }>("select quote_ident(tablename) as t from pg_tables where schemaname = 'public' order by 1")) {
      const cols = (await d.q<{ c: string }>("select quote_ident(column_name) as c from information_schema.columns where table_schema = 'public' and quote_ident(table_name) = $1 and is_generated = 'NEVER' order by ordinal_position", [t])).map((x) => x.c).join(', ');
      await d.q(`create temp table kept as select ${cols} from ${t}`); await d.q(`delete from ${t}`);
      await d.q(`insert into ${t} (${cols}) overriding system value select ${cols} from kept order by random()`); await d.q('drop table kept');
    }
    await d.q('analyze');
  });
}
/** What the pages, the reports and the assistant are made from, for one person in each role. */
async function everything(db: Db, day: Day): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const m of await db.q("select distinct on (m.org_id, m.role) m.org_id, m.role, m.user_id, o.name from memberships m join organisations o on o.id = m.org_id where m.active order by m.org_id, m.role, m.user_id")) {
    const c = (await ctxFor(db, m.org_id, m.user_id, day))!, read = async (what: string, fn: () => Promise<unknown>) => out.set(`${m.name}, ${m.role}: ${what}`, JSON.stringify(await fn()));
    if (m.role === 'supplier') { await read('invoices', () => portal(c)); await read('orders', () => theirOrders(c, 40)); continue; }
    for (const q of allowed(c, 'assistant.use') ? suggestions(c) : []) await read(q, () => byRules(c, q));
    if (allowed(c, 'documents.view')) for (const q of ['a', 'invoice', '2026']) await read(`search for ${q}`, () => search(c, q, 200));
    if (!['finance_manager', 'practice_accountant'].includes(m.role)) continue;
    const some = async (table: string, n: number, where = 'true') => (await db.q(`select id from ${table} where org_id = $1 and ${where} order by id limit ${n}`, [m.org_id])).map((r) => r.id as string);
    const picks = { account: await some('accounts', 4, "code in ('1200','2100','5000','4000')"), supplier: await some('suppliers', 3), customer: await some('customers', 3), bank: await some('bank_accounts', 2) };
    for (const r of available(c)) {
      const k = (['account', 'supplier', 'customer', 'bank'] as const).find((x) => r.needs.includes(x));
      for (const id of k ? picks[k] : [undefined]) await read(`${r.id} ${id ?? ''}`, async () => (await run(c, r.id, { ...(k ? { [k]: id } : {}), ...(r.needs.includes('range') ? { from: addMonths(day, -11), to: day } : {}) })).result);
    }
    const p = await periodFor(c, addMonths(day, -1)), fy = (await periodFor(c, day)).fy;
    const lists: Record<string, () => Promise<unknown>> = {
      pack: async () => pack(c, (await packPeriods(c))[0]?.id), decisions: () => decisions(c), forecast: () => cashForecast(c, day), contracts: () => contracts(c), people: () => members(c), departments: () => departments(c), sales: () => openSales(c, day), bills: () => openPurchases(c, day),
      budget: () => budgetLines(c, fy), scenarios: () => scenarios(c, fy), 'audit requests': () => auditRequests(c), close: () => closeChecks(c, p), accruals: () => suggestAccruals(c, p), 'every month': () => everyMonth(c, p), often: () => oftenEntered(c), VAT: () => vatReturn(c, addMonths(day, -3), day),
    };
    for (const [what, fn] of Object.entries(lists)) await read(what, fn);
    for (const move of await projects(c)) await read('moving in', () => moveState(c, move.id));
    for (const [type, table] of [['ap_invoice', 'ap_invoices'], ['ar_invoice', 'ar_invoices'], ['po', 'purchase_orders']]) for (const id of await some(table, 12)) await read(`trail ${id}`, () => trail(c, type, id));
  }
  return out;
}

/** Every report has to run on real-looking data, and every explanation has to add up to the figure it explains. */
async function checkReports(c: Ctx, name: string): Promise<void> {
  const first = async (table: string, where = 'true') => (await c.db.q(`select id from ${table} where org_id = $1 and ${where} order by name limit 1`, [c.org.id]))[0]?.id;
  const pick = { account: await first('accounts', "code = '2100'"), supplier: await first('suppliers'), customer: await first('customers'), bank: await first('bank_accounts') };
  for (const r of available(c)) {
    // An organisation that is still moving in has no suppliers yet, and an academy may have no customers.
    if ((['customer', 'supplier'] as const).some((k) => r.needs.includes(k) && !pick[k])) continue;
    const { result, params: p } = await run(c, r.id, pick).catch((e) => { throw new Error(`${name}, ${r.id}: ${e.message}`); });
    const keys = result.cols.map((k) => k.key);
    expect(new Set(keys).size, `${r.id} columns`).toBe(keys.length);
    for (const row of result.rows) for (const k of result.cols) if (k.kind && k.kind !== 'text' && k.kind !== 'date') expect(['number', 'object'], `${r.id} ${k.key}`).toContain(typeof (row.cells[k.key] ?? null));
    // Printing is part of the report: every cell and every total has to come out as words.
    for (const cells of [...result.rows.map((x) => x.cells), result.total ?? {}]) for (const k of result.cols) expect(typeof shown(cells[k.key], k.kind), `${r.id} ${k.key}`).toBe('string');
    expect(asExcel(c, r, params(c, r, {}), result).length, `${r.id} for ${p.from}`).toBeGreaterThan(1000);
  }
  const m = lastMonth(c);
  const lines = await againstBudget(c, m.from, m.to);
  for (const v of lines) {
    const e = await explainAccount(c, v.accountId, m.from, m.to);
    expect([e.actual, e.budget, sum(e.reasons, (x) => x.amount)], `${name} ${v.code}`).toEqual([v.actual, v.budget, v.variance]);
  }
  const s = await explainSpending(c, m.from, m.to);
  expect(sum(s.accounts, (a) => a.variance) + s.rest.variance).toBe(s.variance);
  for (const code of ['2100', '2120', '1200']) {
    const [{ id }] = await c.db.q('select id from accounts where org_id = $1 and code = $2', [c.org.id, code]), mv = await explainMovement(c, id, m.from, m.to);
    const [{ v }] = await c.db.q("select coalesce(sum(case when account_type = 'asset' then amount else -amount end),0) as v from ledger_lines where org_id = $1 and account_id = $2 and date <= $3", [c.org.id, id, m.to]);
    expect(mv.closing, `${name} ${code}`).toBe(v);
  }
  const y = await outlook(c);
  expect(sum(y.months, (x) => x.profit)).toBe(y.statement.operating);
  for (const x of await scenarios(c, y.fy)) expect((await outlook(c, x.base, x.changes)).statement.operating).not.toBe(y.statement.operating);
}
