import { randomBytes } from 'node:crypto';
import { afterAll, onTestFinished } from 'vitest';
import { Db, migrate, openPglite, openPostgres } from '@/server/db/client';
import { Ctx, Org, Role } from '@/server/context';
import { addMember, createOrganisation, ctxFor, departments, saveDepartment, systemCtx } from '@/server/org';
import { saveSupplier, verifyBank } from '@/server/domain/payables';
import { openPurchases, openSales, saveCustomer } from '@/server/domain/receivables';
import { controlChecks } from '@/server/domain/close';
import { balanceSheet, trialBalance } from '@/server/domain/ledger';
import { setBudget } from '@/server/domain/budgets';
import { vatReturn } from '@/server/domain/tax';
import { owedOf, wagesOwed } from '@/server/domain/pay-owed';
import { payLedger } from '@/server/reports/pay';
import { sum } from '@/lib/money';
import { type Day, addDays } from '@/lib/dates';

export const T: Day = '2026-10-14';
// A mail server that takes everything and passes nothing on. Tests about having no email take it away.
process.env.SMTP_URL = 'smtp://localhost?jsonTransport=true'; process.env.MAIL_FROM = 'NewBooks <post@newbooks.example>';
// Whatever a test leaves open is closed when its file ends, so nothing is left behind on a real server.
const open = new Set<Db>();
afterAll(async () => { for (const d of open) await d.close(); });
/**
 * Every suite gets its own empty database: in memory by default, or on a real server when TEST_POSTGRES is set.
 * One made inside a test is closed when that test ends, because an in-memory one holds a couple of hundred megabytes and a file can
 * make dozens. One made before the tests begin is shared by them, and stays until the file ends. So does one that a test says it keeps
 * for the tests after it.
 */
export async function freshDb(keep = false): Promise<Db> {
  const d = await make(), close = d.close;
  const own: Db = { ...d, close: async () => { if (open.delete(own)) await close(); } };
  open.add(own);
  if (!keep) try { onTestFinished(() => own.close()); } catch { /* not inside a test */ }
  return own;
}
async function make(): Promise<Db> {
  const server = process.env.TEST_POSTGRES;
  if (!server) { const d = await openPglite(); await migrate(d); return d; }
  const name = `nb_test_${randomBytes(6).toString('hex')}`;
  // A file can open dozens of databases, and a server takes about a hundred connections. Ones that aren't in use are closed at once.
  const admin = await openPostgres(server, 100);
  await admin.exec(`create database ${name}`);
  const url = new URL(server); url.pathname = `/${name}`;
  const d = await openPostgres(url.toString(), 100);
  await migrate(d);
  return { ...d, close: async () => { await d.close(); await admin.exec(`drop database ${name}`); await admin.close(); } };
}

export interface World { db: Db; org: Org; as(who: string): Ctx; acc(code: string): string; dept(code: string): string; supplier: Record<string, string>; customer: Record<string, string>; bank: string; at(d: Day): World }
/** Does something with no mail server set up at all, or with one that doesn't answer. */
export async function mail<T>(how: 'off' | 'away', fn: () => Promise<T>): Promise<T> {
  const url = process.env.SMTP_URL;
  if (how === 'off') delete process.env.SMTP_URL; else process.env.SMTP_URL = 'smtp://127.0.0.1:9';
  try { return await fn(); } finally { process.env.SMTP_URL = url; }
}
const PEOPLE: [string, Role, string | null, number][] = [
  ['assistant', 'finance_assistant', null, 0], ['accountant', 'management_accountant', null, 0], ['manager', 'finance_manager', null, 5_000_000], ['director', 'finance_director', null, 50_000_000],
  ['ceo', 'ceo', null, 100_000_000], ['holder', 'budget_holder', 'IT', 500_000], ['staff', 'staff', 'IT', 0], ['auditor', 'auditor', null, 0], ['practice', 'practice_accountant', null, 0],
];
export async function world(o: { sector?: Org['sector']; today?: Day; yearStart?: number; db?: Db; name?: string; vat?: string | null; /** The tests after this one carry on in it. */ keep?: boolean } = {}): Promise<World> {
  const db = o.db ?? (await freshDb(o.keep));
  let today = o.today ?? T;
  const org = await createOrganisation(db, { name: o.name ?? 'Test Ltd', sector: o.sector ?? 'business', yearStartMonth: o.yearStart ?? 4, vatNumber: o.vat === undefined ? 'GB123456789' : o.vat }, today);
  const sys = systemCtx(db, org, today);
  await saveDepartment(sys, { code: 'IT', name: 'IT' }); await saveDepartment(sys, { code: 'OPS', name: 'Operations' });
  const depts = await departments(sys);
  const ids = new Map<string, string>();
  const tag = randomBytes(3).toString('hex');
  // Hashing real passwords for nine people would dominate the run, so tests insert users directly.
  for (const [name, role, dept, limit] of PEOPLE) {
    const [u] = await db.q("insert into users (email, name, password_hash) values ($1,$2,'none') returning id", [`${name}.${tag}@test.example`, name]);
    await addMember(sys, { name, email: `${name}.${tag}@test.example`, role, departmentId: dept ? depts.find((d) => d.code === dept)!.id : null, approvalLimit: limit });
    ids.set(name, u.id);
  }
  const accs = new Map((await db.q('select id, code from accounts where org_id = $1', [org.id])).map((a) => [a.code, a.id]));
  const ctxs = new Map<string, Ctx>();
  for (const [name] of PEOPLE) ctxs.set(name, (await ctxFor(db, org.id, ids.get(name)!, today))!);
  const w: World = {
    db, org, supplier: {}, customer: {}, bank: (await db.q("select b.id from bank_accounts b join accounts a on a.id = b.account_id where b.org_id = $1 and a.code = '1200'", [org.id]))[0].id,
    as: (who) => ({ ...(who === 'system' ? sys : ctxs.get(who)!), today }),
    acc: (code) => { const a = accs.get(code); if (!a) throw new Error(`No account ${code}`); return a; },
    dept: (code) => depts.find((d) => d.code === code)!.id,
    at: (d) => { today = d; return w; },
  };
  for (const [key, name, vat] of [['screens', 'Northlight Displays Ltd', 'GB987654321'], ['clean', 'Brightway Cleaning Ltd', 'GB111222333'], ['small', 'Fern Sole Trader', '']] as const) {
    const id = await saveSupplier(w.as('assistant'), { name, email: `accounts@${key}.example`, vatNumber: vat, termsDays: 30, sortCode: '20-00-00', accountNumber: '12345678' });
    await verifyBank(w.as('manager'), id, 'Called the number on file');
    w.supplier[key] = id;
  }
  for (const [key, name] of [['harbour', 'Harbour Hotels Ltd'], ['council', 'Eastmere Council']] as const) w.customer[key] = await saveCustomer(w.as('assistant'), { name, email: `pay@${key}.example`, termsDays: 30, chase: true });
  for (const [code, dept, monthly] of [['7100', 'IT', 200_000], ['7110', 'IT', 150_000], ['7040', 'OPS', 80_000]] as const) await setBudget(w.as('accountant'), today >= '2027-04-01' ? 2028 : 2027, w.acc(code), w.dept(dept), Array(12).fill(monthly));
  return w;
}

/** The accounting identities that must hold after anything at all has happened. */
export async function invariants(w: World): Promise<{ ok: boolean; why: string[] }> {
  const c = w.as('manager'), why: string[] = [];
  for (const k of await controlChecks(c, c.today)) if (k.difference) why.push(`${k.name}: ledger ${k.ledger}, detail ${k.detail}`);
  const tb = await trialBalance(c, c.today);
  if (sum(tb, (a) => a.balance) !== 0) why.push(`Trial balance is out by ${sum(tb, (a) => a.balance)}`);
  if (!(await balanceSheet(c, c.today)).balances) why.push('Balance sheet does not balance');
  const vat = await vatReturn(c, '2000-01-01', c.today);
  if (vat.difference) why.push(`The VAT return is ${vat.difference} away from the VAT accounts`);
  // What the schedule of amounts paid in advance says it holds has to be what its own journals put there.
  const [d] = await c.db.q("select (select coalesce(sum(case when d.kind = 'cost' then 1 else -1 end * e.amount), 0) from deferral_entries e join deferrals d on d.id = e.deferral_id where e.org_id = $1) as held, (select coalesce(sum(amount), 0) from ledger_lines where org_id = $1 and source = 'prepayment' and control in ('prepayments','deferred')) as posted", [c.org.id]);
  if (Number(d.held) !== Number(d.posted)) why.push(`Paid in advance: the schedule holds ${d.held} and its journals ${d.posted}`);
  // Everything payroll says it owes has to be on the ledger, and everything on the ledger has to be owed to somebody.
  for (const k of ['paye', 'pensions', 'pay_other'] as const) { const s = await owedOf(c, k); if (s.ours !== s.detail || s.left !== s.ledger) why.push(`${k}: payslips ${s.detail}, ledger ${s.ours}, listed ${s.left} of ${s.ledger}`); }
  const net = await wagesOwed(c, c.today);
  if (net.ours !== net.detail) why.push(`Net pay: payslips ${net.detail}, ledger ${net.ours}`);
  for (const a of await payLedger(c, '2000-01-01', c.today)) if (a.off) why.push(`${a.code} ${a.name} is ${a.off} away from the payslips`);
  why.push(...(await totalsOff(c.db)), ...(await openItemsOff(c, [0, 1, 7, 20, 45].map((n) => addDays(c.today, -n)))));
  return { ok: !why.length, why };
}

// The application answers from daily totals and from a short list of items that could be open. These work the same
// answers out the long way, from every journal and every settlement there has ever been, and compare them.
/** Accounts whose daily totals differ from the journals behind them. */
export async function totalsOff(db: Db): Promise<string[]> {
  const key = 'org_id, date, period_id, account_id, department_id, fund_id';
  const rows = await db.q(`with long as (select ${key}, sum(debit)::bigint as debit, sum(credit)::bigint as credit from ledger_lines group by ${key}), kept as (select ${key}, debit, credit from ledger_days)
    (select 'missing' as what, x.* from (select * from long except select * from kept) x) union all (select 'extra', y.* from (select * from kept except select * from long) y) limit 20`);
  return rows.map((r) => `Daily total ${r.what} on ${r.date} for account ${r.account_id}: ${r.debit} and ${r.credit}`);
}
/** What refunds had settled of something by a day, and what they had given back before there was anything to settle. */
const gone = (what: string): string => `coalesce((select sum(l.amount) from refund_lines l join refunds f on f.id = l.refund_id where ${what} and l.date <= $2 and (f.cancelled_on is null or f.cancelled_on > $2)), 0)`;
const EARLY = (side: string): string => `select f.id, (select sum(l.amount) from refund_lines l where l.refund_id = f.id and l.date > $2) from refunds f join journals j on j.id = f.journal_id where f.org_id = $1 and f.${side}_id is not null and j.date <= $2 and (f.cancelled_on is null or f.cancelled_on > $2)`;
const LONG_SALES = `select * from (
  select i.id, (case when i.kind = 'credit_note' then -1 else 1 end) * (i.gross - coalesce((select sum(case when a.invoice_id = i.id then a.amount else a.from_amount end) from ar_allocations a left join receipts x on x.id = a.receipt_id where (a.invoice_id = i.id or a.credit_id = i.id) and a.date <= $2 and (x.cancelled_on is null or x.cancelled_on > $2)), 0) - ${gone('l.sale_id = i.id')}) as left
  from ar_invoices i join journals j on j.id = i.journal_id where i.org_id = $1 and j.date <= $2
  union all select r.id, -(r.amount - coalesce((select sum(a.from_amount) from ar_allocations a where a.receipt_id = r.id and a.date <= $2), 0) - ${gone('l.receipt_id = r.id')})
  from receipts r join journals j on j.id = r.journal_id where r.org_id = $1 and j.date <= $2 and (r.cancelled_on is null or r.cancelled_on > $2)
  union all ${EARLY('customer')}) x where x.left <> 0`;
const LONG_BILLS = `select * from (
  select i.id, (case when i.kind = 'credit_note' then -1 else 1 end) * i.gross - coalesce((select sum(a.amount) from payment_allocations a join payments p on p.id = a.payment_id join journals pj on pj.id = p.journal_id where a.invoice_id = i.id and pj.date <= $2 and (p.cancelled_on is null or p.cancelled_on > $2)), 0) + ${gone('l.bill_id = i.id')} as left
  from ap_invoices i join journals j on j.id = i.journal_id where i.org_id = $1 and j.date <= $2
  union all ${EARLY('supplier')}) x where x.left <> 0`;
/** Items owed on any of these days that the short list misses, adds or gets wrong. */
export async function openItemsOff(ctx: Ctx, days: Day[]): Promise<string[]> {
  const out: string[] = [];
  for (const at of days) for (const [what, short, long] of [['sales', openSales, LONG_SALES], ['purchases', openPurchases, LONG_BILLS]] as const) {
    const quick = new Map((await short(ctx, at)).map((i) => [i.id, i.outstanding])), full = new Map((await ctx.db.q<{ id: string; left: number }>(long, [ctx.org.id, at])).map((i) => [i.id, i.left]));
    for (const id of new Set([...quick.keys(), ...full.keys()])) if (quick.get(id) !== full.get(id)) out.push(`Open ${what} at ${at}, ${id}: ${quick.get(id) ?? 'left out'}, should be ${full.get(id) ?? 'left out'}`);
  }
  return out;
}
export const codes = async (w: World, journalId: string) => Object.fromEntries((await w.db.q('select a.code, sum(l.debit - l.credit) as v from journal_lines l join accounts a on a.id = l.account_id where l.journal_id = $1 group by a.code order by a.code', [journalId])).map((r) => [r.code, r.v]));
