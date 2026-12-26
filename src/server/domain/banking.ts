import { Ctx, UserError, allowed, asSystem, inTx, need } from '../context';
import { audit, automated, finishTasks, maybe, one } from '../core';
import { control, post, postingDate, reverse } from './ledger';
import { Bill, Contract, alike, chargedAs, contractFor, regular } from './contracts';
import { rateFor, rateOn } from './currencies';
import { type DueRun, releaseRun, runsToPay, tookInstead } from './payables';
import { recordReceipt, openSales, openPurchases, undoReceipt } from './receivables';
import { type OwedBack, type Side, owedBack, refund, undoRefund } from './refunds';
import { recordPaid, undoPaid } from './payroll';
import type { Layout } from '../paying/files';
import { Expected, OWED_ON, expected, payCash, payOwed, undoOwed } from './pay-owed';
import { buyOnly, isTaxCode, reclaims, registered, reverseVat, sellOnly, vatOn, TAX, TaxCode } from './tax-codes';
import { HOME, amountIn, cash, nameOf, toPounds } from '@/lib/currency';
import { addDays, addMonths, Day, daysBetween, endOfMonth, parseDate, showDate, startOfMonth } from '@/lib/dates';
import { parseCsv } from '@/lib/csv';
import { lineTotal, money, mulDiv, spread, sum } from '@/lib/money';
import { bare, distinctive, listed, naming, quoting } from '@/lib/words';

/** The opening balance and every line of the statement are in the account's own currency. */
export interface BankAccount { id: string; name: string; sort_code: string | null; account_number: string | null; account_id: string; opening_balance: number; currency: string; iban: string | null; bic: string | null; /** Which file it takes for many payments at once. */ pay_file: Layout; /** A run leaves it as one amount. */ pay_as_one: boolean; service_user: string | null }
/** What an entry did to the account in its own currency. Bringing its value in pounds up to date moves none of it. */
const moved = (b: Pick<BankAccount, 'currency'>, line = 'l'): string => (b.currency === HOME ? `(${line}.debit - ${line}.credit)` : `coalesce(${line}.fx_amount, 0)`);
export const bankAccounts = (ctx: Ctx): Promise<BankAccount[]> => ctx.db.q<BankAccount>('select b.* from bank_accounts b join accounts a on a.id = b.account_id where b.org_id = $1 order by a.code', [ctx.org.id]);
const getBank = (ctx: Ctx, id: string) => one<BankAccount>(ctx, 'select * from bank_accounts where org_id = $1 and id = $2', [ctx.org.id, id], 'Choose a bank account.');

export interface StatementLine { date: Day; description: string; amount: number }
/** Reads the CSV layouts UK banks export: one signed amount column, or separate paid-in and paid-out columns. */
export function readStatement(csv: string, currency: string = HOME): StatementLine[] {
  const rows = parseCsv(csv);
  if (!rows.length) throw new UserError('That file has no transactions in it.');
  const keys = Object.keys(rows[0]);
  const find = (...names: string[]) => keys.find((k) => names.includes(k));
  const read = (s: string) => amountIn(s, currency);
  const dk = find('date', 'transaction_date', 'posted_date', 'value_date'), tk = find('description', 'details', 'transaction_description', 'narrative', 'reference', 'memo', 'payee');
  const ak = find('amount', 'value', 'transaction_amount'), ik = find('paid_in', 'money_in', 'credit', 'credit_amount', 'in'), ok = find('paid_out', 'money_out', 'debit', 'debit_amount', 'out');
  if (!dk || !tk || !(ak || (ik && ok))) throw new UserError('The file needs a date column, a description column, and either an amount column or paid in and paid out columns.');
  return rows.map((r, i) => {
    const date = parseDate(r[dk]);
    if (!date) throw new UserError(`Row ${i + 2}: "${r[dk]}" is not a date NewBooks can read. Use day/month/year.`);
    const amount = ak ? read(r[ak]) : (read(r[ik!] || '0') ?? NaN) - Math.abs(read(r[ok!] || '0') ?? NaN);
    if (amount === null || Number.isNaN(amount)) throw new UserError(`Row ${i + 2}: the amount could not be read.`);
    return { date, description: r[tk].replace(/\s+/g, ' ').trim() || 'No description', amount };
  }).filter((l) => l.amount !== 0);
}

/** Adds statement lines once each. Importing an overlapping file again is safe. */
export async function importStatement(ctx: Ctx, bankId: string, all: StatementLine[]): Promise<{ added: number; skipped: number; matched: number; /** Lines left out because the bank brings those days itself, and the first of those days. */ fed: number; since: Day | null }> {
  need(ctx, 'bank.process');
  return inTx(ctx, async (c) => {
    const b = await getBank(c, bankId);
    // Each day's lines come one way only. A bank words a line differently in a file than in a feed, and the same line would be taken twice.
    const feed = await maybe<{ id: string; from_day: Day }>(c, 'select f.id, f.from_day from bank_feeds f join connections k on k.org_id = f.org_id and k.id = f.connection_id where f.org_id = $1 and f.bank_account_id = $2 and k.status <> \'off\'', [c.org.id, bankId]);
    const lines = feed ? all.filter((l) => l.date < feed.from_day) : all, fed = all.length - lines.length;
    const seen = new Map<string, number>();
    let added = 0;
    for (const l of lines) {
      if (l.date > addDays(c.today, 1)) throw new UserError(`${showDate(l.date)} is in the future. Check the date format in the file.`);
      const key = `${l.date}|${l.description.toUpperCase()}|${l.amount}`;
      const n = (seen.get(key) ?? 0) + 1; seen.set(key, n);
      const r = await c.db.q('insert into bank_transactions (org_id, bank_account_id, date, description, amount, fingerprint) values ($1,$2,$3,$4,$5,$6) on conflict (org_id, bank_account_id, fingerprint) do nothing returning id', [c.org.id, bankId, l.date, l.description, l.amount, `${key}|${n}`]);
      added += r.length;
    }
    await audit(c, 'bank_account', bankId, 'imported', `${added} statement line${added === 1 ? '' : 's'} imported to ${b.name}${added < lines.length ? `, ${lines.length - added} already there` : ''}${fed ? `, ${fed} left out because the bank brings those days itself` : ''}`);
    const matched = await autoMatch(c, bankId);
    // Days the feed couldn't reach have been filled in by hand.
    if (feed && added) await finishTasks(asSystem(c), 'feed_gap', feed.id);
    return { added, skipped: lines.length - added, matched, fed, since: feed?.from_day ?? null };
  });
}

export interface Tx { id: string; bank_account_id: string; date: Day; description: string; /** In the currency of its account. */ amount: number; currency: string; journal_id: string | null; suggestion: { kind: 'journal' | 'customer' | 'pay' | 'abroad' | /** Its id is who, and the currency they are owed it in. */ 'refund'; id: string; text: string } | null; by_hand: boolean }
const openTx = (ctx: Ctx, bankId: string) => ctx.db.q<Tx>('select t.*, b.currency from bank_transactions t join bank_accounts b on b.id = t.bank_account_id where t.org_id = $1 and t.bank_account_id = $2 and t.journal_id is null order by t.date, t.id', [ctx.org.id, bankId]);

/** An entry that was undone, and the entry that undid it, only belong to a statement if the money really moved. */
const PAIRED = 'exists (select 1 from journals k where k.org_id = j.org_id and (k.id = j.reversed_by or k.id = j.reversal_of) and not exists (select 1 from bank_transactions t where t.org_id = k.org_id and t.bank_account_id = $5 and t.journal_id = k.id))';
interface Entry { id: string; number: string; date: Day; description: string; amount: number; source: string; source_id: string | null }
/** Entries for these amounts that no statement line has reached. */
const unreached = (ctx: Ctx, bank: BankAccount, from: Day, to: Day, amounts: number[], all = false) => ctx.db.q<Entry>(
  `select j.id, j.number, j.date, j.description, j.source, j.source_id, sum(${moved(bank)}) as amount from journals j join journal_lines l on l.journal_id = j.id
   where j.org_id = $1 and j.status = 'posted' and j.source <> 'opening' and l.account_id = $2 and j.date between $3 and $4
     and not exists (select 1 from bank_transactions t where t.org_id = j.org_id and t.bank_account_id = $5 and t.journal_id = j.id) and ($6 or not ${PAIRED})
   group by j.id having sum(${moved(bank)}) = any($7::bigint[]) order by j.date, j.number`, [ctx.org.id, bank.account_id, from, to, bank.id, all, amounts]);
async function link(ctx: Ctx, tx: Tx, journalId: string, note: string): Promise<void> {
  await ctx.db.q('update bank_transactions set journal_id = $2, match_note = $3, matched_at = nb_now(), suggestion = null where id = $1', [tx.id, journalId, note]);
  await audit(ctx, 'bank_transaction', tx.id, 'matched', `${showDate(tx.date)} ${tx.description} ${cash(tx.amount, tx.currency)}: ${note}`, { journalId });
}

/** The entry a bank line belongs to. Several can be for the same amount: a quoted number settles it, and then a name, but only if it fits a single entry. */
async function pick(ctx: Ctx, text: string, cs: Entry[], named: boolean): Promise<Entry | null> {
  const known = await ctx.db.q<{ id: string; ref: string; name: string | null }>(
    `select p.journal_id as id, p.number as ref, s.name from payments p join suppliers s on s.id = p.supplier_id where p.org_id = $1 and p.journal_id = any($2::uuid[])
     union all select p.journal_id, r.number, null from payments p join payment_runs r on r.id = p.run_id join journals j on j.id = p.journal_id and j.source = 'payment_run' where p.org_id = $1 and p.journal_id = any($2::uuid[])
     union all select r.journal_id, r.number, u.name from receipts r join customers u on u.id = r.customer_id where r.org_id = $1 and r.journal_id = any($2::uuid[])
     union all select r.journal_id, i.number, null from receipts r join ar_allocations a on a.receipt_id = r.id join ar_invoices i on i.id = a.invoice_id where r.org_id = $1 and r.journal_id = any($2::uuid[])
     union all select f.journal_id, f.number, coalesce(u.name, s.name) from refunds f left join customers u on u.id = f.customer_id left join suppliers s on s.id = f.supplier_id where f.org_id = $1 and f.journal_id = any($2::uuid[])`, [ctx.org.id, cs.map((x) => x.id)]);
  for (const fits of [quoting(known, (k) => k.ref)(text), known.filter((k) => k.name && naming(k.name)(text))]) {
    const ids = new Set(fits.map((k) => k.id));
    if (ids.size) return ids.size === 1 ? cs.find((x) => ids.has(x.id))! : null;
  }
  // Two people paid the same from one pay run are interchangeable, so either will do.
  if (cs[0].source === 'pay_payment' && cs.every((x) => x.source === 'pay_payment' && x.source_id === cs[0].source_id && x.date === cs[0].date)) return cs[0];
  // The right amount is enough when only one entry has it, unless that entry is somebody's and the bank names somebody else.
  return cs.length === 1 && !(known.length && named) ? cs[0] : null;
}

/** Matches only when there is one possible answer. Near misses become suggestions for a person to confirm. */
export async function autoMatch(ctx: Ctx, bankId: string): Promise<number> {
  // Each match can leave one possible answer for a line that had two, so it goes round again until nothing changes.
  let n = 0;
  for (let more = await matchOnce(ctx, bankId); more; more = await matchOnce(ctx, bankId)) n += more;
  return n;
}
/** Something recorded by hand may be on the statement already, waiting to be explained. Says whether its line was found. */
export const onStatement = (ctx: Ctx, bankId: string, journalId: string): Promise<boolean> => inTx(ctx, async (c) => { await autoMatch(asSystem(c), bankId); return !!(await maybe(c, 'select 1 from bank_transactions where org_id = $1 and journal_id = $2', [c.org.id, journalId])); });
async function matchOnce(ctx: Ctx, bankId: string): Promise<number> {
  const sys = asSystem(ctx), b = await getBank(ctx, bankId), lines = (await openTx(ctx, bankId)).filter((t) => !t.by_hand);
  if (!lines.length) return 0;
  const home = b.currency === HOME;
  // Pay and what goes with it only ever leave an account in pounds.
  let pay = home && lines.some((t) => t.amount < 0) ? await expected(ctx) : null;
  const payer: Ctx = { ...sys, role: 'finance_manager' };
  // Where the bank shows a line for each person, a pay run has been paid once every one of them is there.
  for (const g of pay?.each ?? []) {
    const near = lines.filter((t) => t.amount < 0 && t.date >= g.from && t.date <= g.to), used = new Set<Tx>();
    // People can be paid the same amount, so whoever a line names comes first.
    const take = (p: (typeof g.people)[number], sure: boolean) => { const tx = near.find((t) => t.amount === -p.amount && !used.has(t) && (!sure || p.named(t.description))); if (tx) used.add(tx); return tx; };
    const said = g.people.map((p) => take(p, true)), found = g.people.map((p, i) => ({ p, tx: said[i] ?? take(p, false) }));
    if (found.some((x) => !x.tx)) continue;
    for (const [date, xs] of Map.groupBy(found, (x) => x.tx!.date)) for (const j of (await recordPaid(payer, g.runId, { date, bankAccountId: bankId, employeeIds: xs.map((x) => x.p.id) })).journals) {
      const { tx } = xs.find((x) => x.p.id === j.employeeId)!;
      await link(sys, tx!, j.id, `paid as part of ${g.text}`); await automated(sys, 'bank_match', 'bank_transaction', tx!.id);
    }
    return found.length;
  }
  // The bank has to say who a deduction went to, because small round amounts turn up for other reasons. Net pay for everybody is a single figure to the penny.
  const says = (x: Expected, tx: Tx) => (x.kind === 'paye' ? /hmrc|hm revenue|\bpaye\b/i.test(tx.description) : x.kind !== 'wages' && ((x.kind === 'pensions' && /pension/i.test(tx.description)) || naming(x.payee)(tx.description) || (!!x.quote && bare(x.quote).length > 4 && bare(tx.description).includes(bare(x.quote)))));
  const owing = (tx: Tx) => { const near = waysTo(pay, tx), sure = near.filter((x) => says(x, tx)); return sure.length ? { sure, may: [] } : everyone.some((is) => is(tx.description)) ? { sure: [], may: [] } : { sure: near.filter((x) => x.kind === 'wages' && !x.whose), may: near }; };
  // Everything the lines could belong to is read once and kept up to date here, because a statement can have hundreds of lines.
  const waiting = Map.groupBy(await unreached(ctx, b, addDays(lines[0].date, -10), addDays(lines.at(-1)!.date, 10), [...new Set(lines.map((t) => t.amount))]), (e) => e.amount);
  const rules = await ctx.db.q('select r.*, a.code, a.name, a.control from bank_rules r join accounts a on a.id = r.account_id where r.org_id = $1 order by length(r.contains) desc, r.contains, r.id', [ctx.org.id]);
  const everyone = (await ctx.db.q<{ name: string }>('select name from suppliers where org_id = $1 union select name from customers where org_id = $1', [ctx.org.id])).map((x) => naming(x.name)), who = await payers(ctx, b.currency), away = home ? await paidAway(ctx, b) : [], due = home ? await owedAbroad(ctx) : [], back = await givers(ctx, b.currency, lines);
  const matched = async (tx: Tx, journalId: string, note: string) => { await link(sys, tx, journalId, note); await automated(sys, 'bank_match', 'bank_transaction', tx.id); n++; };
  let n = 0, runs = home && lines.some((t) => t.amount < 0) ? await runsToPay(ctx) : [];
  for (const tx of lines) {
    const cs = (waiting.get(tx.amount) ?? []).filter((e) => Math.abs(daysBetween(e.date, tx.date)) <= 10), hit = cs.length ? await pick(ctx, tx.description, cs, everyone.some((is) => is(tx.description))) : null;
    if (hit) { await matched(tx, hit.id, `matched to ${hit.number}, ${hit.description}`); waiting.set(tx.amount, waiting.get(tx.amount)!.filter((e) => e !== hit)); continue; }
    if (cs.length > 1) { await suggest(ctx, tx, { kind: 'journal', id: cs[0].id, text: `${cs.length} entries for this amount. The nearest is ${cs[0].number}, ${cs[0].description}.` }); continue; }

    const { sure, may } = cs.length ? { sure: [], may: [] } : owing(tx);
    if (sure.length === 1 && may.length < 2) {
      await matched(tx, await settle(payer, sure[0], tx), `paid as ${sure[0].text}`); pay = await expected(ctx); continue;
    }
    const run = !cs.length && !sure.length ? runPaid(runs, tx, everyone) : null;
    if (run) {
      // If something has changed since it was approved, a person has to look at it before it is recorded.
      const made = await releaseRun(payer, run.id, {}, { date: tx.date, seen: true, asOne: run.whole, suppliers: run.suppliers, bankAccountId: bankId }).catch((e) => { if (e instanceof UserError) return null; throw e; });
      if (made) { await matched(tx, made.entries[0].id, `paid as ${run.text}`); runs = await runsToPay(ctx); continue; }
    }
    if (sure.length || may.length) { await suggest(ctx, tx, { kind: 'pay', id: '', text: `This is the amount owed for ${listed((sure.length ? sure : may).map((x) => x.text), 'or')}. If that is what it paid, say so and it will be recorded.` }); continue; }

    // The bank changed the money, so what it took is only close to what was expected. The payment is put right to the penny.
    const sent = tx.amount < 0 ? away.filter((p) => !p.used && Math.abs(daysBetween(p.date, tx.date)) <= 10 && close(-tx.amount, p.amount) && (quoting([p], (x) => x.number)(tx.description).length || (p.run && quoting([p], (x) => x.run!)(tx.description).length) || naming(p.name)(tx.description))) : [];
    if (sent.length === 1) {
      const [p] = sent; p.used = true;
      await matched(tx, await tookInstead(sys, p.id, -tx.amount), `matched to ${p.number}, ${cash(p.fx_amount, p.currency)} to ${p.name}`); continue;
    }
    const quoted = tx.amount > 0 ? quoting(due, (o) => o.number)(tx.description) : [], theirs = quoted.length ? quoted : tx.amount > 0 ? due.filter((o) => naming(o.name)(tx.description) && close(tx.amount, o.worth)) : [];
    if (theirs.length === 1) { const [o] = theirs; await suggest(ctx, tx, !close(tx.amount, o.worth) ? { kind: 'abroad', id: '', text: `It quotes ${o.number} to ${o.name}, which is for ${cash(o.left, o.currency)}. Record what they paid under Receivables, with ${money(tx.amount)} as what reached the bank, and this line will be matched to it.` } : { kind: 'abroad', id: o.id, text: `${o.number} to ${o.name} is for ${cash(o.left, o.currency)}, which was worth ${money(o.worth)}. If this paid all of it, say so and the difference goes to exchange gains and losses.` }); continue; }

    // Nothing in another currency can be entered until its day has a rate.
    if (!home && !(await rateFor(ctx, b.currency, tx.date))) continue;
    const found = tx.amount > 0 ? who.paid(tx) : null, gave = found?.certain ? null : back(tx, everyone.some((is) => is(tx.description)));
    // Money going back to somebody the bank names. A person always says so, because the same name can be paid for other reasons.
    if (gave?.named && !(found?.owes && found.named)) { await suggest(ctx, tx, gave.say); continue; }
    if (found?.certain) {
      const r = await recordReceipt({ ...sys, role: 'finance_manager' }, { customerId: found.customerId, date: tx.date, amount: tx.amount, bankAccountId: bankId, reference: tx.description, allocate: 'auto' });
      await matched(tx, r.journalId, `received as ${r.number}, ${found.why}`); await who.refresh(found.customerId); continue;
    }
    if (found?.owes) { await suggest(ctx, tx, { kind: 'customer', id: found.customerId, text: found.why }); continue; }
    const rule = rules.find((r) => bare(tx.description).includes(bare(r.contains)));
    // A rule from before payroll was run here would post any amount at all, and the people or months it paid would still look unpaid.
    if (rule && pay && tx.amount < 0 && tx.date >= pay.since && OWED_ON.includes(rule.control)) await suggest(ctx, tx, { kind: 'pay', id: '', text: `This goes to ${rule.code} ${rule.name}, but nothing payroll is waiting to pay is for this amount.` });
    else if (rule) {
      const worth = home ? Math.abs(tx.amount) : toPounds(Math.abs(tx.amount), (await rateOn(ctx, b.currency, tx.date))!);
      const j = await post(sys, { date: await postingDate(ctx, tx.date), description: tx.description, source: 'bank', sourceId: tx.id, lines: [bankSide(b, tx.amount, worth), { accountId: rule.account_id, departmentId: rule.department_id, fundId: rule.fund_id, ...(tx.amount > 0 ? { credit: worth } : { debit: worth }) }] });
      await matched(tx, j.id, `posted to ${rule.code} ${rule.name} by the rule "${rule.contains}"`);
    } else if (cs.length) await suggest(ctx, tx, { kind: 'journal', id: cs[0].id, text: `${cs[0].number}, ${cs[0].description}, is for this amount, but the bank names someone else.` });
    else if (gave) await suggest(ctx, tx, gave.say);
    else if (found) await suggest(ctx, tx, { kind: 'customer', id: found.customerId, text: found.why });
  }
  return n;
}
/**
 * Works out whether a line gave money back: to a customer when it left, or from a supplier when it came in. The bank has to name them or
 * quote what it was for. Without that, only the exact amount says anything, and not when the bank names somebody else.
 */
async function givers(ctx: Ctx, currency: string, lines: Tx[]): Promise<(tx: Tx, namesSomebody: boolean) => { named: boolean; say: NonNullable<Tx['suggestion']> } | null> {
  const of = async (side: Side, any: boolean) => { const all = any ? (await owedBack(ctx, side)).filter((o) => !o.run) : []; return { quotes: quoting(all, (o) => o.number), each: [...Map.groupBy(all, (o) => `${o.party_id} ${o.currency}`)].map(([id, xs]) => ({ id, xs, is: naming(xs[0].party), left: sum(xs, (x) => x.left), pounds: sum(xs, (x) => x.pounds) })) }; };
  const out = await of('customer', lines.some((t) => t.amount < 0)), into = await of('supplier', lines.some((t) => t.amount > 0));
  return (tx, somebody) => {
    const { quotes, each } = tx.amount < 0 ? out : into, amount = Math.abs(tx.amount), quoted = quotes(tx.description), theirs = each.filter((g) => (quoted.length ? quoted.some((q) => g.xs.includes(q)) : g.is(tx.description)));
    // Somebody can be owed money in two currencies. The account's own is the likelier.
    const g = theirs.find((x) => x.xs[0].currency === currency) ?? theirs[0] ?? null;
    if (g && new Set(theirs.map((x) => x.xs[0].party_id)).size === 1) return { named: true, say: { kind: 'refund', ...saysBack(g, tx, amount, currency) } };
    const same = somebody ? [] : each.filter((x) => x.xs[0].currency === currency && (x.left === amount || x.xs.some((o) => o.left === amount)));
    if (same.length !== 1) return null;
    const [x] = same, which = x.xs.filter((o) => o.left === amount), on = listed((which.length === 1 ? which : x.xs).map((o) => o.number)), name = x.xs[0].party;
    return { named: false, say: { kind: 'refund', id: x.id, text: `The amount is what ${name} ${tx.amount < 0 ? 'is owed' : 'owes you'} back, on ${on}. NewBooks can't tell from the bank's words whether it was them.` } };
  };
}
/** What to say about a line that may have given back what somebody is owed. It has no id when what is owed can't be settled by it as it stands. */
function saysBack(g: { id: string; xs: OwedBack[]; left: number; pounds: number }, tx: Tx, amount: number, currency: string): { id: string; text: string } {
  const [{ party, currency: cur }] = g.xs, out = tx.amount < 0, is = `${party} ${out ? 'is owed' : 'owes you'} ${cash(g.left, cur)} back, on ${listed(g.xs.map((x) => x.number))}`;
  if (cur !== currency) {
    if (currency === HOME && close(amount, g.pounds)) return { id: g.id, text: `${is}, which was worth ${money(g.pounds)}. If this paid all of it, say so.` };
    return { id: '', text: `${is}. If this paid some of it, record that on the credit note, with ${cash(amount, currency)} as what ${out ? 'left' : 'reached'} the bank, and this line will be matched to it.` };
  }
  if (amount > g.left) return { id: '', text: `${is}, which is less than this. ${out ? 'Raise a credit note' : 'Enter their credit note'} for the rest first.` };
  return { id: g.id, text: `${is}. If this ${out ? 'paid' : 'is'} ${amount === g.left ? 'it' : 'some of it'}, say so.` };
}
/** The bank's half of an entry, from what the line says and what it is worth in pounds. */
const bankSide = (b: BankAccount, amount: number, worth: number) => ({ accountId: b.account_id, ...(amount > 0 ? { debit: worth } : { credit: worth }), fxAmount: b.currency === HOME ? null : amount });
/** A bank's own rate, with its margin, against the rate a payment was worked out at. */
const close = (a: number, b: number): boolean => Math.abs(a - b) <= b * 0.05;
interface Away { id: string; number: string; run: string | null; name: string; amount: number; currency: string; fx_amount: number; date: Day; used?: boolean }
/** Payments in another currency that left this account, and that no line has reached. */
const paidAway = (ctx: Ctx, b: BankAccount) => ctx.db.q<Away>("select p.id, p.number, r.number as run, s.name, p.amount, p.currency, p.fx_amount, p.date from payments p join payment_runs r on r.id = p.run_id join suppliers s on s.id = p.supplier_id where p.org_id = $1 and r.bank_account_id = $2 and p.currency <> 'GBP' and p.cancelled_on is null and not exists (select 1 from bank_transactions t where t.org_id = p.org_id and t.journal_id = p.journal_id) order by p.date, p.number", [ctx.org.id, b.id]);
/** Invoices in another currency that are still owed, with what they are in the books at. */
const owedAbroad = (ctx: Ctx) => ctx.db.q<{ id: string; number: string; name: string; currency: string; left: number; worth: number }>("select i.id, i.number, c.name, i.currency, i.fx_gross - i.fx_paid as left, i.gross - i.paid as worth from ar_invoices i join customers c on c.id = i.customer_id where i.org_id = $1 and i.currency <> 'GBP' and i.kind = 'invoice' and i.status = 'issued' and i.gross > i.paid order by i.due_date, i.number", [ctx.org.id]);
/** Somebody says that a line in pounds paid the whole of an invoice in another currency. */
export async function receiveAbroad(ctx: Ctx, txId: string, invoiceId: string): Promise<string> {
  need(ctx, 'bank.process');
  return inTx(ctx, async (c) => {
    const t = await getTx(c, txId), i = (await owedAbroad(c)).find((x) => x.id === invoiceId);
    if (!i || t.amount <= 0 || t.currency !== HOME) throw new UserError('That invoice isn\'t waiting to be paid any more.');
    const { customer_id } = await one(c, 'select customer_id from ar_invoices where org_id = $1 and id = $2', [c.org.id, invoiceId]);
    const r = await recordReceipt(c, { customerId: customer_id, date: t.date, amount: i.left, currency: i.currency, banked: t.amount, bankAccountId: t.bank_account_id, reference: t.description, allocate: [{ invoiceId, amount: i.left }] });
    await link(c, t, r.journalId, `received as ${r.number}, all of ${i.number}`);
    return i.number;
  });
}
/** What payroll is waiting to pay that is for this amount, at about this time. One person's pay is only ever suggested. */
const waysTo = (pay: Awaited<ReturnType<typeof expected>>, tx: Pick<Tx, 'amount' | 'date' | 'description'>): Expected[] => {
  const near = (x: { from: Day; to: Day }) => tx.date >= x.from && tx.date <= x.to;
  return [...(pay?.whole ?? []).filter((x) => x.amount === -tx.amount && near(x)), ...(pay?.each ?? []).filter(near).flatMap((g): Expected[] => { const same = g.people.filter((y) => y.amount === -tx.amount), p = same.find((y) => y.named(tx.description)) ?? same[0]; return p ? [{ amount: p.amount, from: g.from, to: g.to, kind: 'wages', payee: '', quote: null, runId: g.runId, whose: p.id, text: `${g.text}, to one person` }] : []; })];
};
/** Records the payment a bank line made, and gives the entry it belongs to. */
/**
 * The approved run that a line on the statement paid. The whole of a run is one figure to the penny, so that is enough unless the bank
 * names somebody. For one supplier the bank has to name them or quote the run, because the same amount can turn up for other reasons.
 */
function runPaid(runs: DueRun[], tx: Tx, everyone: ((text: string) => boolean)[]): { id: string; whole: boolean; suppliers: string[]; text: string } | null {
  if (tx.amount >= 0) return null;
  const near = runs.filter((r) => tx.date >= r.from && tx.date <= r.to), quoted = quoting(near, (r) => r.number)(tx.description), from = quoted.length ? quoted : near.filter((r) => r.bank_account_id === tx.bank_account_id), out: { id: string; whole: boolean; suppliers: string[]; text: string }[] = [];
  for (const r of from) {
    const whole = r.people.length > 1 && sum(r.people, (p) => p.amount) === -tx.amount && (quoted.length > 0 || !everyone.some((is) => is(tx.description)));
    if (whole) { out.push({ id: r.id, whole: true, suppliers: r.people.map((p) => p.id), text: r.number }); continue; }
    const same = r.people.filter((p) => p.amount === -tx.amount), named = same.filter((p) => naming(p.name)(tx.description)), them = named.length ? named : quoted.length && !everyone.some((is) => is(tx.description)) ? same : [];
    if (them.length === 1) out.push({ id: r.id, whole: false, suppliers: [them[0].id], text: `part of ${r.number}, to ${them[0].name}` });
  }
  return out.length === 1 ? out[0] : null;
}
async function settle(c: Ctx, x: Expected, tx: Pick<Tx, 'date' | 'bank_account_id'>): Promise<string> {
  if (x.kind === 'wages') return (await recordPaid(c, x.runId!, { date: tx.date, bankAccountId: tx.bank_account_id, ...(x.whose ? { employeeIds: [x.whose] } : x.people ? { employeeIds: x.people } : {}) })).journals[0].id;
  return (await payOwed(c, { kind: x.kind, whose: x.whose, amount: x.amount, date: tx.date, bankAccountId: tx.bank_account_id })).journalId;
}
const wayKey = (x: Expected): string => [x.kind, x.runId ?? '', x.whose ?? ''].join(' ');
/** The payments from payroll that each line could be, for somebody to choose from. */
export async function payWays(ctx: Ctx, txs: Pick<Tx, 'id' | 'amount' | 'date' | 'description'>[]): Promise<Record<string, { key: string; text: string }[]>> {
  const out = txs.some((t) => t.amount < 0) ? await expected(ctx) : null;
  return Object.fromEntries(txs.map((t) => [t.id, t.amount < 0 ? waysTo(out, t).map((x) => ({ key: wayKey(x), text: x.text })) : []]));
}
/** Somebody says that a line paid something payroll was waiting to pay. It is recorded as paid, and matched. */
export async function payLine(ctx: Ctx, txId: string, key: string): Promise<string> {
  need(ctx, 'bank.process');
  return inTx(ctx, async (c) => {
    const t = await getTx(c, txId), x = t.amount < 0 ? waysTo(await expected(c), t).find((y) => wayKey(y) === key) : undefined;
    if (!x) throw new UserError('Nothing payroll is waiting to pay is for this amount any more.');
    // Whoever keeps the bank account in order may not see payroll, but they can say what a line on the statement was.
    await link(c, t, await settle({ ...c, role: 'finance_manager' }, x, t), `paid as ${x.text}`);
    return x.text;
  });
}
const suggest = async (ctx: Ctx, tx: Tx, s: NonNullable<Tx['suggestion']>) => { if (tx.suggestion?.id !== s.id || tx.suggestion.text !== s.text) await ctx.db.q('update bank_transactions set suggestion = $2 where id = $1', [tx.id, JSON.stringify(s)]); };

interface Owed { id: string; number: string; left: number; customer_id: string; name: string }
interface Payer { customerId: string; certain: boolean; owes: boolean; why: string; /** The bank names them, or quotes something of theirs. */ named: boolean }
const owedBy = (ctx: Ctx, customer: string | null, currency: string) => ctx.db.q<Owed>("select i.id, i.number, coalesce(i.fx_gross - i.fx_paid, i.gross - i.paid) as left, i.customer_id, c.name from ar_invoices i join customers c on c.id = i.customer_id where i.org_id = $1 and i.kind = 'invoice' and i.status = 'issued' and i.gross > i.paid and i.currency = $3 and ($2::uuid is null or i.customer_id = $2) order by i.due_date, i.number", [ctx.org.id, customer, currency]);
/** Works out who paid. Certain means a quoted invoice, or a named customer whose open invoices equal the amount. Evidence that disagrees goes to a person. */
async function payers(ctx: Ctx, currency: string): Promise<{ paid: (tx: Tx) => Payer | null; refresh: (customer: string) => Promise<void> }> {
  const all = await owedBy(ctx, null, currency), quotes = quoting(all, (o) => o.number), each = Map.groupBy(all, (o) => o.customer_id);
  const people = (await ctx.db.q<{ id: string; name: string }>('select id, name from customers where org_id = $1 order by name, id', [ctx.org.id])).map((c) => ({ ...c, is: naming(c.name), theirs: each.get(c.id) ?? [] }));
  const paid = (tx: Tx): Payer | null => {
    const quoted = quotes(tx.description).filter((q) => q.left > 0), named = people.filter((p) => p.is(tx.description)), owing = named.filter((p) => p.theirs.some((o) => o.left > 0)), numbers = quoted.map((q) => q.number).join(', '), due = sum(quoted, (q) => q.left);
    if (quoted.length && new Set(quoted.map((q) => q.customer_id)).size === 1) {
      const id = quoted[0].customer_id, sure = named.some((p) => p.id === id) || due === tx.amount || quoted.some((q) => distinctive(q.number));
      if (named.length && !named.some((p) => p.id === id)) return { customerId: named.length === 1 ? named[0].id : id, named: true, certain: false, owes: true, why: `The bank names ${named.map((p) => p.name).join(' and ')} but quotes ${numbers}, which belongs to ${quoted[0].name}.` };
      if (sure) return { customerId: id, named: true, certain: tx.amount <= due, owes: true, why: tx.amount <= due ? `quoting ${numbers}` : `${quoted[0].name} quoted ${numbers} but paid ${cash(tx.amount - due, currency)} more than is owed` };
    }
    const only = owing.length === 1 ? owing[0] : named.length === 1 ? named[0] : null;
    if (only) {
      const { id, name } = only, theirs = only.theirs.filter((o) => o.left > 0), exact = theirs.filter((o) => o.left === tx.amount);
      if (!theirs.length) return { customerId: id, named: true, certain: false, owes: false, why: `This looks like ${name}, who owes nothing at the moment.` };
      if (exact.length === 1) return { customerId: id, named: true, certain: true, owes: true, why: `the exact amount of ${exact[0].number}` };
      if (sum(theirs, (o) => o.left) === tx.amount) return { customerId: id, named: true, certain: true, owes: true, why: `everything ${name} owes` };
      return { customerId: id, named: true, certain: false, owes: true, why: `This looks like ${name}, but the amount doesn't match an open invoice.` };
    }
    const exact = all.filter((o) => o.left === tx.amount);
    return exact.length === 1 ? { customerId: exact[0].customer_id, named: false, certain: false, owes: true, why: `The amount equals ${exact[0].number} from ${exact[0].name}, but the payer isn't named.` } : null;
  };
  const refresh = async (customer: string) => { const now = new Map((await owedBy(ctx, customer, currency)).map((o) => [o.id, o.left])); for (const o of people.find((p) => p.id === customer)!.theirs) o.left = now.get(o.id) ?? 0; };
  return { paid, refresh };
}

const getTx = async (ctx: Ctx, id: string): Promise<Tx> => {
  const t = await one<Tx>(ctx, 'select t.*, b.currency from bank_transactions t join bank_accounts b on b.id = t.bank_account_id where t.org_id = $1 and t.id = $2 for update of t', [ctx.org.id, id], 'That bank line was not found.');
  if (t.journal_id) throw new UserError('That bank line is already matched.');
  return t;
};
export async function matchTo(ctx: Ctx, txId: string, journalId: string): Promise<void> {
  need(ctx, 'bank.process');
  await inTx(ctx, async (c) => {
    const t = await getTx(c, txId), b = await getBank(c, t.bank_account_id);
    const ok = (await unreached(c, b, addDays(t.date, -366), addDays(t.date, 366), [t.amount], true)).find((x) => x.id === journalId);
    if (!ok) throw new UserError('That entry is for a different amount, or is already matched.');
    await link(c, t, journalId, `matched to ${ok.number}, ${ok.description}`);
  });
}
/**
 * What reached the other account, or left it, when money moves between two accounts in different currencies. If its own statement is
 * already here and has one line that fits, that says so. Otherwise somebody has to.
 */
async function otherEnd(c: Ctx, t: Tx, worth: number, other: BankAccount): Promise<number> {
  const rate = other.currency === HOME ? null : await rateOn(c, other.currency, t.date), rows = await c.db.q<{ amount: number }>('select amount from bank_transactions where org_id = $1 and bank_account_id = $2 and journal_id is null and date between $3::date - 5 and $3::date + 5 and sign(amount) = $4', [c.org.id, other.id, t.date, t.amount > 0 ? -1 : 1]);
  const fits = rows.map((r) => Math.abs(r.amount)).filter((n) => close(rate ? toPounds(n, rate) : n, worth));
  if (fits.length === 1) return fits[0];
  throw new UserError(`Enter how much ${t.amount > 0 ? 'left' : 'reached'} ${other.name}, in ${nameOf(other.currency)}.`);
}
/** Says what a line on the statement was. `other` is the amount at the other end of a transfer to or from an account in another currency. */
export async function codeLine(ctx: Ctx, txId: string, o: { other?: number | null; accountId: string; departmentId?: string | null; fundId?: string | null; taxCode?: string; remember?: string }): Promise<void> {
  need(ctx, 'bank.process');
  await inTx(ctx, async (c) => {
    const t = await getTx(c, txId), b = await getBank(c, t.bank_account_id);
    const a = await one(c, 'select * from accounts where org_id = $1 and id = $2', [c.org.id, o.accountId], 'Choose an account.');
    if (a.control === 'wages' && t.amount < 0 && t.date >= ((await expected(c))?.since ?? '9999')) throw new UserError('Record this on the pay run it paid, under Payroll, so that everybody it went to is shown as paid.');
    if (['ap_exchange', 'ar_exchange'].includes(a.control)) throw new UserError(`${a.code} ${a.name} is kept up to date by NewBooks at month end. Choose another account.`);
    if (['ap', 'ar', 'grni'].includes(a.control)) throw new UserError(`Record this through ${a.control === 'ar' ? 'receivables' : 'payables'}, so that the customer and supplier balances stay right.`);
    if (a.id === b.account_id) throw new UserError('Choose a different account from the bank account itself.');
    const code = o.taxCode ?? 'O';
    if (!isTaxCode(code)) throw new UserError('Choose a VAT rate.');
    const to = await maybe<BankAccount>(c, 'select * from bank_accounts where org_id = $1 and account_id = $2', [c.org.id, a.id]), apart = !!to && to.currency !== b.currency;
    const fx = await rateOn(c, b.currency, t.date), asked = Math.abs(t.amount), about = fx ? toPounds(asked, fx) : asked, far = apart ? o.other ?? (await otherEnd(c, t, about, to)) : 0;
    if (apart && !(far > 0)) throw new UserError(`Enter how much ${t.amount > 0 ? 'left' : 'reached'} ${to.name}, in ${nameOf(to.currency)}.`);
    // Between an account in pounds and one that isn't, the pounds are what it was worth. Otherwise the day's rate says.
    const gross = apart && to.currency === HOME ? far : about, rate = TAX[code as TaxCode].rate, into = t.amount > 0;
    // Money back from a supplier is less VAT to reclaim. It isn't VAT on a sale. An income or a cost account says which it is, and for any other the direction does.
    const sale = a.type === 'income' || (a.type !== 'expense' && into), back = sale !== into;
    if (sale ? buyOnly(code) : sellOnly(code)) throw new UserError(`${TAX[code].label} is for things you ${sale ? 'buy' : 'sell'}. Choose another VAT rate.`);
    if (sale && rate && !registered(c.org, t.date)) throw new UserError(`${c.org.name} wasn't registered for VAT on ${showDate(t.date)}, so there is no VAT in its sales then. Choose Outside VAT.`);
    // The bank shows the VAT-inclusive amount, so work back to the net.
    const net = rate ? mulDiv(gross, 10000, 10000 + rate) : gross, vat = !sale && (a.vat_blocked || !reclaims(c.org, t.date)) ? 0 : gross - net;
    // The VAT on a service from abroad is owed and reclaimed by whoever bought it.
    const mine = sale ? 0 : reverseVat(c.org, t.date, gross, code), stays = a.vat_blocked ? mine : 0, cost = gross - vat + stays, claimed = vat + mine - stays;
    const vatAcc = claimed ? await control(c, sale ? 'vat_out' : 'vat_in') : null, owed = mine ? await control(c, 'vat_out') : null;
    const j = await post(c, { date: await postingDate(c, t.date), description: t.description, source: 'bank', sourceId: t.id, vat: TAX[code as TaxCode].inVat ? { box: sale ? 6 : 7, code, net: back ? -net : net, vat: back ? 0 - claimed : claimed } : undefined, lines: [
      bankSide(b, t.amount, gross),
      { accountId: a.id, departmentId: o.departmentId || null, fundId: o.fundId || null, ...(into ? { credit: cost } : { debit: cost }), fxAmount: to && to.currency !== HOME ? (into ? -1 : 1) * (apart ? far : asked) : null },
      ...(vatAcc ? [{ accountId: vatAcc.id, description: `VAT on ${t.description}`, ...(into ? { credit: claimed } : { debit: claimed }) }] : []),
      ...(owed ? [{ accountId: owed.id, description: `Reverse charge owed on ${t.description}`, ...(into ? { debit: mine } : { credit: mine }) }] : [])] });
    await link(c, t, j.id, `posted to ${a.code} ${a.name}`);
    // A transfer to another of our accounts also settles the line on that account's statement, if it is already here.
    if (to) await autoMatch(c, to.id);
    if (o.remember?.trim()) {
      if (apart) throw new UserError('A rule can\'t say how much reached an account in another currency, so each transfer has to be entered.');
      if (rate || mine) throw new UserError('Rules can only be saved for lines without VAT, because the VAT needs an invoice behind it.');
      if (o.remember.trim().length < 4) throw new UserError('Use at least four letters for a rule, so it doesn\'t catch the wrong lines.');
      await c.db.q('insert into bank_rules (org_id, contains, account_id, department_id, fund_id) values ($1,$2,$3,$4,$5)', [c.org.id, o.remember.trim(), a.id, o.departmentId || null, o.fundId || null]);
      await audit(c, 'bank_account', b.id, 'rule_added', `Lines containing "${o.remember.trim()}" will be posted to ${a.code} ${a.name}`);
    }
  });
}
export async function receiveLine(ctx: Ctx, txId: string, customerId: string): Promise<void> {
  need(ctx, 'bank.process');
  await inTx(ctx, async (c) => {
    const t = await getTx(c, txId);
    if (t.amount <= 0) throw new UserError('Only money paid in can be a customer receipt.');
    const r = await recordReceipt(c, { customerId, date: t.date, amount: t.amount, bankAccountId: t.bank_account_id, reference: t.description, allocate: 'auto' });
    await link(c, t, r.journalId, `received as ${r.number}`);
  });
}
/**
 * Somebody says that a line gave money back, to a customer when it left or from a supplier when it came in. It settles what the bank
 * quotes, then whatever the amount fits, then the oldest. When the bank changed the money, it can only be all that is owed in that currency.
 */
export async function refundLine(ctx: Ctx, txId: string, partyId: string, currency?: string): Promise<string> {
  need(ctx, 'bank.process');
  return inTx(ctx, async (c) => {
    const t = await getTx(c, txId), out = t.amount < 0, side: Side = out ? 'customer' : 'supplier', cur = currency || t.currency, amount = Math.abs(t.amount);
    const { name } = await one<{ name: string }>(c, `select name from ${side}s where org_id = $1 and id = $2`, [c.org.id, partyId], `Choose the ${side} it ${out ? 'went back to' : 'came from'}.`);
    const all = (await owedBack(c, side, partyId)).filter((o) => o.currency === cur), open = all.filter((o) => !o.run), left = sum(open, (o) => o.left), more = out ? 'Raise a credit note' : 'Enter their credit note', is = `${name} ${out ? 'is owed' : 'owes you'}`;
    if (!open.length) throw new UserError(all.length ? `${listed(all.map((o) => o.number))} ${all.length === 1 ? 'is' : 'are'} in ${listed([...new Set(all.map((o) => o.run!))])}, which takes ${all.length === 1 ? 'it' : 'them'} off what ${name} is paid. Take ${all.length === 1 ? 'it' : 'them'} out of there first.` : `${name} ${out ? 'isn\'t owed anything' : 'doesn\'t owe you anything'} back. ${more} first.`);
    let of = open.map((o) => ({ kind: o.kind, id: o.id, amount: o.left }));
    if (cur !== t.currency) {
      const pounds = sum(open, (o) => o.pounds);
      if (t.currency !== HOME || !close(amount, pounds)) throw new UserError(`${is} ${cash(left, cur)} back, which was worth ${money(pounds)}, and ${cash(amount, t.currency)} is too far from that. Record it on the credit note instead, with how much of it was given back.`);
    } else {
      if (amount > left) throw new UserError(`${is} ${cash(left, cur)} back, and this is ${cash(amount, cur)}. ${more} for the rest first.`);
      const quoted = quoting(open, (o) => o.number)(t.description), exact = open.filter((o) => o.left === amount), order = [...new Set([...quoted, ...exact, ...open])];
      let rest = amount;
      of = order.flatMap((o) => { const n = Math.min(rest, o.left); rest -= n; return n ? [{ kind: o.kind, id: o.id, amount: n }] : []; });
    }
    const r = await refund(c, { of, date: t.date, bankAccountId: t.bank_account_id, banked: amount, reference: t.description });
    await link(c, t, r.journalId, `given back as ${r.number}`);
    return r.number;
  });
}

/**
 * Undoes a match, whoever made it. Anything that was posted only because of this line is reversed as well.
 * NewBooks leaves the line to a person from then on, so it can't make the same match again.
 */
export async function unmatch(ctx: Ctx, txId: string, reason: string): Promise<void> {
  need(ctx, 'bank.process');
  if (!reason.trim()) throw new UserError('Say why the match is wrong.');
  await inTx(ctx, async (c) => {
    const t = await one(c, 'select t.*, b.currency, j.source, j.number, j.date as posted from bank_transactions t join bank_accounts b on b.id = t.bank_account_id left join journals j on j.id = t.journal_id where t.org_id = $1 and t.id = $2 for update of t', [c.org.id, txId], 'That bank line was not found.');
    if (!t.journal_id) throw new UserError('That bank line isn\'t matched to anything.');
    const made = t.source === 'receipt' && String(t.match_note).startsWith('received as') ? await maybe<{ id: string }>(c, 'select id from receipts where org_id = $1 and journal_id = $2 and cancelled_on is null', [c.org.id, t.journal_id]) : null;
    if (t.source === 'bank') await reverse(c, t.journal_id, await postingDate(c, t.posted), reason.trim());
    if (made) await undoReceipt(c, made.id, { reason });
    const gave = t.source === 'refund' && String(t.match_note).startsWith('given back as') ? await maybe<{ id: string }>(c, 'select id from refunds where org_id = $1 and journal_id = $2 and cancelled_on is null', [c.org.id, t.journal_id]) : null;
    if (gave) await undoRefund(c, gave.id, { reason });
    const pay = t.source === 'pay_payment' && String(t.match_note).startsWith('paid as') ? await maybe<{ id: string; kind: string; run_id: string | null }>(c, 'select id, kind, run_id from pay_payments where org_id = $1 and journal_id = $2 and cancelled_on is null order by id limit 1', [c.org.id, t.journal_id]) : null, able: Ctx = { ...c, role: 'finance_manager' };
    if (pay?.run_id) await undoPaid(able, pay.run_id, reason, t.journal_id); else if (pay) await undoOwed(able, pay.id, reason);
    // A transfer between two of our accounts has a line on each statement, so both are freed.
    await c.db.q("update bank_transactions set journal_id = null, match_note = null, matched_at = null, by_hand = true where org_id = $1 and (id = $2 or (journal_id = $3 and $4 = 'bank'))", [c.org.id, txId, t.journal_id, t.source]);
    await audit(c, 'bank_transaction', txId, 'unmatched', `${showDate(t.date)} ${t.description} ${cash(t.amount, t.currency)} is no longer matched to ${t.number}${t.source === 'bank' || made || gave || pay ? ', which was reversed' : ''}. ${reason.trim()}`);
  });
}
export async function forgetRule(ctx: Ctx, id: string): Promise<void> {
  need(ctx, 'bank.process');
  await inTx(ctx, async (c) => {
    const r = await one(c, 'select r.contains, a.code, a.name from bank_rules r join accounts a on a.id = r.account_id where r.org_id = $1 and r.id = $2', [c.org.id, id], 'That rule has already gone.');
    await c.db.q('delete from bank_rules where org_id = $1 and id = $2', [c.org.id, id]);
    await audit(c, 'bank_rule', id, 'rule_removed', `Lines containing "${r.contains}" are no longer posted to ${r.code} ${r.name}`);
  });
}
/** Entries in the ledger that could be behind each line, nearest first. */
export async function possible(ctx: Ctx, bankId: string, ids: string[]): Promise<Record<string, { id: string; number: string; date: Day; description: string }[]>> {
  const b = await getBank(ctx, bankId);
  const rows = ids.length ? await ctx.db.q<{ tx: string; id: string; number: string; date: Day; description: string }>(
    `select t.id as tx, x.* from bank_transactions t cross join lateral (
       select j.id, j.number, j.date, j.description from journals j join journal_lines l on l.journal_id = j.id
       where j.org_id = t.org_id and j.status = 'posted' and j.source <> 'opening' and l.account_id = $3 and j.date between t.date - 366 and t.date + 366
         and not exists (select 1 from bank_transactions o where o.org_id = j.org_id and o.bank_account_id = t.bank_account_id and o.journal_id = j.id)
       group by j.id having sum(${moved(b)}) = t.amount order by abs(j.date - t.date), j.number limit 6) x
     where t.org_id = $1 and t.id = any($2::uuid[])`, [ctx.org.id, ids, b.account_id]) : [];
  const out: Record<string, { id: string; number: string; date: Day; description: string }[]> = {};
  for (const { tx, ...r } of rows) (out[tx] ??= []).push(r);
  return out;
}

export interface Reconciliation { bank: BankAccount; at: Day; statement: number; ledger: number; notInLedger: Tx[]; notAtBank: { id: string; number: string; date: Day; description: string; amount: number }[]; difference: number; lastLine: Day | null }
/** In the account's own currency throughout. Statement balance to ledger balance, with every reconciling item listed. A difference other than zero is an error. */
export async function reconcile(ctx: Ctx, bankId: string, at: Day): Promise<Reconciliation> {
  const bank = await getBank(ctx, bankId);
  const [s] = await ctx.db.q<{ total: number; last: Day | null }>('select coalesce(sum(amount),0) as total, max(date) as last from bank_transactions where org_id = $1 and bank_account_id = $2 and date <= $3', [ctx.org.id, bankId, at]);
  const [{ ledger }] = await ctx.db.q<{ ledger: number }>(bank.currency === HOME ? 'select coalesce(sum(amount),0) as ledger from ledger_totals where org_id = $1 and account_id = $2 and date <= $3' : 'select coalesce(sum(fx_amount),0) as ledger from ledger_lines where org_id = $1 and account_id = $2 and date <= $3', [ctx.org.id, bank.account_id, at]);
  const notInLedger = await ctx.db.q<Tx>('select t.*, b.currency from bank_transactions t join bank_accounts b on b.id = t.bank_account_id left join journals j on j.id = t.journal_id where t.org_id = $1 and t.bank_account_id = $2 and t.date <= $3 and (t.journal_id is null or j.date > $3) order by t.date, t.description, t.amount, t.id', [ctx.org.id, bankId, at]);
  const notAtBank = await ctx.db.q(
    `select j.id, j.number, j.date, j.description, sum(${moved(bank)}) as amount from ledger_lines l join journals j on j.id = l.journal_id
     where l.org_id = $1 and l.account_id = $2 and l.date <= $3 and l.source <> 'opening' and not exists (select 1 from bank_transactions t where t.org_id = l.org_id and t.bank_account_id = $4 and t.journal_id = j.id and t.date <= $3)
       and not exists (select 1 from journals k where k.org_id = j.org_id and (k.id = j.reversed_by or k.id = j.reversal_of) and k.date <= $3 and not exists (select 1 from bank_transactions t where t.org_id = k.org_id and t.bank_account_id = $4 and t.journal_id = k.id and t.date <= $3))
     group by j.id having sum(${moved(bank)}) <> 0 order by j.date, j.number`, [ctx.org.id, bank.account_id, at, bankId]);
  const statement = bank.opening_balance + s.total;
  return { bank, at, statement, ledger, notInLedger, notAtBank, lastLine: s.last, difference: statement - sum(notInLedger, (t) => t.amount) + sum(notAtBank, (l) => l.amount) - ledger };
}

// Cash forecast ----------------------------------------------------------------------------------

export interface CashItem { date: Day; what: string; amount: number; kind: 'Customers' | 'Regular receipts' | 'Suppliers' | 'Orders' | 'Payroll and PAYE' | 'Regular payments' | 'VAT' | 'Corporation tax' | 'Contracts' | 'Budgeted'; href?: string }
const bySize = (a: CashItem, b: CashItem): number => a.amount - b.amount || a.what.localeCompare(b.what) || a.date.localeCompare(b.date);
/** "close" counts only what is already known. "planned" adds the sales and costs still in the budget that nobody has invoiced or ordered. */
export interface Forecast { opening: number; weeks: { start: Day; end: Day; in: number; out: number; close: number; items: CashItem[]; planned: number; budgeted: CashItem[] }[]; assumptions: string[]; lowest: { amount: number; week: Day }; lowestPlanned: { amount: number; week: Day } }
export async function cashForecast(ctx: Ctx, from: Day, weeks = 13): Promise<Forecast> {
  const end = addDays(from, weeks * 7 - 1);
  const items: CashItem[] = [];
  const [{ opening }] = await ctx.db.q<{ opening: number }>("select coalesce(sum(amount),0) as opening from ledger_totals where org_id = $1 and control = 'bank' and date <= $2", [ctx.org.id, from]);
  const late = await ctx.db.q<{ customer_id: string; days: number }>("select i.customer_id, round(avg(greatest(a.date - i.due_date, 0))) as days from ar_allocations a join ar_invoices i on i.id = a.invoice_id join receipts r on r.id = a.receipt_id where a.org_id = $1 and r.cancelled_on is null group by i.customer_id", [ctx.org.id]);
  const soon = (d: Day) => (d <= from ? addDays(from, 7) : d);
  for (const s of await openSales(ctx, from)) {
    const lag = s.kind === 'invoice' ? late.find((l) => l.customer_id === s.party_id)?.days ?? 0 : 0;
    // What was given back before its credit note is settled by the credit note, not by any more money.
    if (s.disputed || s.kind === 'refund') continue;
    items.push({ date: soon(addDays(s.due, lag)), what: `${s.party}, ${s.number}`, amount: s.outstanding, kind: 'Customers', href: s.kind === 'receipt' ? `/receivables/receipts/${s.id}` : `/receivables/${s.id}` });
  }
  for (const p of (await openPurchases(ctx, from)).filter((x) => x.kind !== 'refund')) items.push({ date: soon(p.due), what: `${p.party}, ${p.ref}`, amount: -p.outstanding, kind: 'Suppliers', href: `/payables/${p.id}` });
  const orders = await ctx.db.q<any>("select p.*, o.needed_by, o.number, s.name, s.terms_days from po_line_positions p join purchase_orders o on o.id = p.po_id join suppliers s on s.id = p.supplier_id where p.org_id = $1 and (p.po_status in ('open','part_received','received') and p.qty > p.invoiced or p.po_status = 'closed' and p.received > p.invoiced + p.not_billed)", [ctx.org.id]);
  for (const o of orders) {
    // Nothing more is coming on an order that is closed, but what came can still be billed.
    const net = o.po_status === 'closed' ? lineTotal(o.received, o.unit_price) - lineTotal(o.invoiced + o.not_billed, o.unit_price) : lineTotal(o.qty, o.unit_price) - lineTotal(o.invoiced, o.unit_price);
    items.push({ date: soon(addDays(o.needed_by && o.needed_by > from ? o.needed_by : addDays(from, 14), o.terms_days)), what: `${o.name}, ${o.number} ${o.description}`, amount: -(net + vatOn(net, o.tax_code)), kind: 'Orders', href: `/purchasing/orders/${o.po_id}` });
  }
  // Payroll repeats: take each net pay and PAYE payment made last month and expect it on the same day of each coming month.
  // So do rates, loans and other direct debits, once the same account has been paid from the bank two months running.
  const lastMonth = addMonths(startOfMonth(from), -1);
  const pay = await ctx.db.q<{ date: Day; code: string; name: string; amount: number }>("select l.date, l.account_code as code, l.account_name as name, sum(l.amount) as amount from ledger_lines l where l.org_id = $1 and l.debit > 0 and l.date between $2 and $3 and (l.account_code in ('2210','2220','2230') or (l.source = 'bank' and l.account_code not in ('2202','2240') and l.control is distinct from 'bank' and exists (select 1 from ledger_lines e where e.org_id = l.org_id and e.account_id = l.account_id and e.source = 'bank' and e.debit > 0 and e.date between $4 and $2::date - 1))) and exists (select 1 from ledger_lines b where b.org_id = $1 and b.date between $2 and $3 and b.journal_id = l.journal_id and b.control = 'bank' and b.credit > 0) group by l.date, l.account_code, l.account_name", [ctx.org.id, lastMonth, endOfMonth(lastMonth), addMonths(lastMonth, -1)]);
  // Where pay is run here, what has been worked out says more than last month's payments do.
  const worked = await payCash(ctx, from, end), view = allowed(ctx, 'payroll.view');
  for (const p of worked ?? []) items.push({ ...p, href: view ? p.href : undefined, kind: 'Payroll and PAYE' });
  for (const p of pay) if (!worked || !['2210', '2220', '2230'].includes(p.code)) for (let m = 1; m <= 5; m++) { const d = addMonths(p.date, m); if (d > from && d <= end) items.push({ date: d, what: p.name, amount: -p.amount, kind: ['2210', '2220', '2230'].includes(p.code) ? 'Payroll and PAYE' : 'Regular payments' }); }
  // Grants and other income that arrive the same way every month, once they have come two months running.
  const come = await ctx.db.q<{ date: Day; code: string; name: string; amount: number }>("select l.date, l.account_code as code, l.account_name as name, sum(l.credit) as amount from ledger_lines l where l.org_id = $1 and l.credit > 0 and l.source = 'bank' and l.account_type = 'income' and l.date between $2 and $3 and exists (select 1 from ledger_lines e where e.org_id = l.org_id and e.account_id = l.account_id and e.source = 'bank' and e.credit > 0 and e.date between $4 and $2::date - 1) group by l.date, l.account_code, l.account_name", [ctx.org.id, lastMonth, endOfMonth(lastMonth), addMonths(lastMonth, -1)]);
  for (const p of come) for (let m = 1; m <= 5; m++) { const d = addMonths(p.date, m); if (d > from && d <= end) items.push({ date: d, what: p.name, amount: p.amount, kind: 'Regular receipts' }); }
  const vat = await ctx.db.q<{ control: string; amount: number }>("select control, sum(amount) as amount from ledger_totals where org_id = $1 and control in ('vat_out','vat_in','vat_hmrc') and date <= $2 group by control", [ctx.org.id, from]);
  const v = (c: string) => vat.find((x) => x.control === c)?.amount ?? 0;
  const lastReturn = await maybe<{ end_date: Day }>(ctx, 'select end_date from vat_returns where org_id = $1 order by end_date desc limit 1', [ctx.org.id]);
  const dueAfter = (e: Day) => addDays(addMonths(addDays(e, 1), 1), 6);
  if (v('vat_hmrc') && lastReturn) items.push({ date: soon(dueAfter(lastReturn.end_date)), what: `VAT return to ${showDate(lastReturn.end_date)}`, amount: v('vat_hmrc'), kind: 'VAT' });
  if (v('vat_out') + v('vat_in')) { const e = endOfMonth(addMonths(lastReturn?.end_date ?? addMonths(from, -1), 3)); items.push({ date: soon(dueAfter(e)), what: `VAT recorded so far for the return to ${showDate(e)}`, amount: v('vat_out') + v('vat_in'), kind: 'VAT' }); }
  // Corporation tax already provided for a finished year, due nine months and a day after it ended.
  const [year] = await ctx.db.q<{ end: Day | null }>('select max(year_end) as end from (select max(end_date) as year_end from periods where org_id = $1 group by fy) y where year_end < $2', [ctx.org.id, from]);
  if (year?.end) {
    const [t] = await ctx.db.q<{ then: number; now: number }>("select coalesce(sum(-amount) filter (where date <= $2),0) as then, coalesce(sum(-amount) filter (where date <= $3),0) as now from ledger_totals where org_id = $1 and account_code = '2240'", [ctx.org.id, year.end, from]);
    const owed = Math.max(0, Math.min(t.then, t.now));
    if (owed) items.push({ date: soon(addMonths(addDays(year.end, 1), 9)), what: `Corporation tax for the year to ${showDate(year.end)}`, amount: -owed, kind: 'Corporation tax' });
  }
  // Contract charges not billed yet. A contract's last bill says how much it is and how often it comes. One that starts
  // after that bill has no bill of its own, so it is expected as often as the one before it, at its own agreed amount.
  const all = await ctx.db.q<Contract & { terms_days: number }>('select c.*, s.name as supplier, s.terms_days from contracts c join suppliers s on s.id = c.supplier_id where c.org_id = $1 order by c.number', [ctx.org.id]), live = all.filter((k) => k.end_date >= from && k.annual_value > 0);
  const bills = await ctx.db.q<Bill>("select supplier_id, department_id, invoice_date as date, net, gross, currency, fx_net from ap_invoices where org_id = $1 and supplier_id = any($2::uuid[]) and kind = 'invoice' and po_id is null and status <> 'rejected' and invoice_date > $3 order by invoice_date desc, number desc", [ctx.org.id, live.map((k) => k.supplier_id), addDays(from, -400)]);
  const unbilled: string[] = [];
  for (const k of live) {
    const last = bills.find((b) => b.supplier_id === k.supplier_id && regular(alike(b, k).net, alike(b, k)) && (b.date < k.start_date || contractFor(b, all)?.id === k.id));
    if (!last) { unbilled.push(k.title); continue; }
    const { times } = chargedAs(last, k)!, gap = 12 / times, amount = last.date < k.start_date ? mulDiv(last.gross, k.annual_value, last.net * times) : last.gross;
    for (let n = 1, on = addMonths(last.date, gap); on <= end && on <= k.end_date; on = addMonths(last.date, gap * ++n)) {
      // A bill that should have come by now is late, not cancelled.
      const date = soon(addDays(on, k.terms_days));
      if (on >= k.start_date && on > addMonths(from, -gap) && date <= end) items.push({ date, what: `${k.supplier}, ${k.title}`, amount: -amount, kind: 'Contracts', href: `/contracts/${k.id}` });
    }
  }
  const budgeted = await stillInBudget(ctx, from, end, [...pay, ...come].map((p) => p.code));
  let run = opening, plan = opening;
  const out = Array.from({ length: weeks }, (_, i) => {
    const start = addDays(from, i * 7), stop = addDays(start, 6);
    const xs = items.filter((x) => (i === 0 ? x.date <= stop : x.date >= start && x.date <= stop)).sort(bySize);
    const inn = sum(xs.filter((x) => x.amount > 0), (x) => x.amount), o = sum(xs.filter((x) => x.amount < 0), (x) => x.amount);
    run += inn + o;
    const more = budgeted.filter((x) => (i === 0 ? x.date <= stop : x.date >= start && x.date <= stop)).sort(bySize);
    plan += inn + o + sum(more, (x) => x.amount);
    return { start, end: stop, in: inn, out: o, close: run, items: xs, planned: plan, budgeted: more };
  });
  const low = out.reduce((a, b) => (b.close < a.close ? b : a)), lowPlan = out.reduce((a, b) => (b.planned < a.planned ? b : a));
  return {
    opening, weeks: out, lowest: { amount: low.close, week: low.start }, lowestPlanned: { amount: lowPlan.planned, week: lowPlan.start },
    assumptions: ['Customers pay as late as they usually do. Disputed invoices are left out.', 'Suppliers are paid on their due dates. Anything already due is paid within a week.', 'Open orders are invoiced on delivery and paid on the supplier\'s terms.', worked ? 'Net pay, PAYE and pensions follow the pay that has been worked out, and later pay days repeat the latest one.' : 'Net pay, PAYE and pensions repeat last month\'s payments.', 'Loan repayments and regular direct debits repeat last month\'s payments.', 'Corporation tax already set aside for finished years is paid on its due date. Tax on this year\'s profit falls after this forecast.', `Contract charges continue at their latest invoiced amount until the contract ends. A renewal is expected at its new amount.${unbilled.length ? ` Nothing is included for ${listed(unbilled.length > 4 ? [...unbilled.slice(0, 3), `${unbilled.length - 3} other contracts`] : unbilled)}, because no bill shows when ${unbilled.length === 1 ? 'it is' : 'they are'} paid.` : ''}`, 'Grants and other income that come every month continue at last month\'s amount.', 'The known line stops there. The second line adds sales and costs still in the budget: both are spread evenly over the rest of their month, sales are paid as slowly as usual, and costs are paid after 30 days.'],
  };
}
/**
 * What the budget still expects in each month and nothing above covers: sales not invoiced yet, and costs not
 * ordered yet. Kept apart from the known figures, because a budget is a hope and an invoice is a fact.
 */
async function stillInBudget(ctx: Ctx, from: Day, end: Day, covered: string[]): Promise<CashItem[]> {
  const [{ days }] = await ctx.db.q<{ days: number | null }>("select round(avg(r.date - i.invoice_date)) as days from ar_allocations a join receipts r on r.id = a.receipt_id join ar_invoices i on i.id = a.invoice_id where a.org_id = $1 and r.cancelled_on is null", [ctx.org.id]);
  const rows = await ctx.db.q<{ name: string; type: string; month: string; start_date: Day; end_date: Day; budget: number; actual: number; ordered: number; blocked: boolean }>(
    `with spent as (select account_id, period_id, sum(amount) as net from ledger_totals where org_id = $1 and date >= date_trunc('month', $2::date)::date and date <= $3::date + 31 group by 1, 2),
       ordered as (select account_id, sum(nb_cost(qty - received, unit_price, cost_vat_rate)) as value from po_line_position where org_id = $1 and po_status in ('open','part_received') group by 1),
       contracted as (select distinct l.account_id from contracts c join ledger_lines l on l.org_id = c.org_id and l.supplier_id = c.supplier_id where c.org_id = $1 and c.end_date >= $2 and l.source = 'ap_invoice' and l.date > $2::date - 100)
     select a.name, a.type, p.name as month, p.start_date, p.end_date, a.vat_blocked as blocked, sum(b.amount) as budget,
       coalesce(max(case when a.type = 'income' then -s.net else s.net end), 0) as actual, case when p.start_date <= $2 then coalesce(max(o.value), 0) else 0 end as ordered
     from budgets b join accounts a on a.id = b.account_id join periods p on p.org_id = b.org_id and p.fy = b.fy and p.number = b.period_no
       left join spent s on s.account_id = a.id and s.period_id = p.id left join ordered o on o.account_id = a.id
     where b.org_id = $1 and p.end_date >= $2 and p.start_date <= $3 and a.fs_line not in ('staff_costs','depreciation','tax') and not (a.code = any($4::text[])) and a.id not in (select account_id from contracted)
     group by a.id, p.id order by p.end_date, a.code`, [ctx.org.id, from, end, covered]);
  const vat = registered(ctx.org, from) && ctx.org.sector === 'business';
  return rows.flatMap((r): CashItem[] => {
    const left = r.budget - r.actual - r.ordered;
    if (left <= 0) return [];
    // Four equal parts through what is left of the month. Putting it all on one day would draw a cliff that nobody planned.
    const first = r.start_date > from ? r.start_date : from, step = daysBetween(first, r.end_date) / 4;
    return spread(left + (vat && !r.blocked ? vatOn(left, 'S') : 0), 4).map((part, i): CashItem => ({ date: addDays(first, Math.round(step * (i + 1)) + (r.type === 'income' ? days ?? 30 : 30)), what: `${r.name} budgeted for ${r.month}`, amount: r.type === 'income' ? part : -part, kind: 'Budgeted', href: '/budgets' })).filter((x) => x.date <= end);
  });
}
export const overdueDays = (due: Day, at: Day): number => Math.max(0, daysBetween(due, at));
