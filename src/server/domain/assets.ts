import { Ctx, UserError, asSystem, inTx, need } from '../context';
import { audit, automated, finishTasks, maybe, nextNumber, one, raiseTask } from '../core';
import { type Account, type Line, control, periodFor, post, postingDate, Period } from './ledger';
import { TAX, type Position, accruedOn, isTaxCode, registered } from './tax-codes';
import { Day, addDays, isDay, monthsBetween, showDate, startOfMonth } from '@/lib/dates';
import { money, mulDiv, spread, sum } from '@/lib/money';
import { full } from '@/lib/words';

export interface Asset { id: string; number: string; name: string; serial: string | null; location: string | null; department_id: string | null; cost_account_id: string; dep_account_id: string; acquired: Day; cost: number; residual: number; life_months: number; accumulated: number; last_verified: Day | null; disposed_on: Day | null; proceeds: number | null; invoice_id: string | null }
export interface AssetIn { name: string; serial?: string; location?: string; departmentId?: string | null; costAccountId: string; acquired: Day; cost: number; residual?: number; lifeMonths: number; invoiceId?: string | null; accumulated?: number }

/** What a record on the register has to say. Something that never loses value, such as land, is worth its whole cost at the end. */
function checked(ctx: Ctx, a: AssetIn): { residual: number; before: number } {
  if (!a.name.trim()) throw new UserError('Name the asset.');
  if (!isDay(a.acquired) || a.acquired > ctx.today) throw new UserError('Enter the date it was acquired, today or earlier.');
  if (!(a.cost > 0)) throw new UserError('Enter what it cost.');
  if (!(a.lifeMonths > 0) || !Number.isInteger(a.lifeMonths)) throw new UserError('Enter its useful life in whole months.');
  const residual = a.residual ?? 0, before = a.accumulated ?? 0;
  if (residual < 0 || residual > a.cost) throw new UserError('What it is worth at the end of its life can\'t be more than it cost.');
  if (before < 0 || before > a.cost - residual) throw new UserError('Depreciation so far can\'t be more than the amount being depreciated.');
  return { residual, before };
}
/** The account that holds what a kind of thing cost, and the one beside it for how much of that is used up. */
async function places(c: Ctx, costAccountId: string): Promise<{ cost: Account; dep: Account }> {
  const cost = await one<Account>(c, "select * from accounts where org_id = $1 and id = $2 and ct_treatment = 'capital'", [c.org.id, costAccountId], 'Choose a fixed asset cost account.');
  return { cost, dep: await one<Account>(c, 'select * from accounts where org_id = $1 and code = $2', [c.org.id, String(Number(cost.code) + 1).padStart(4, '0')], `There is no depreciation account next to ${cost.code} ${cost.name}.`) };
}

export async function addAsset(ctx: Ctx, a: AssetIn): Promise<string> {
  need(ctx, 'assets.edit');
  const { residual, before } = checked(ctx, a);
  return inTx(ctx, async (c) => {
    const { dep } = await places(c, a.costAccountId);
    const number = await nextNumber(c, 'asset');
    const [r] = await c.db.q('insert into assets (org_id, number, name, serial, location, department_id, cost_account_id, dep_account_id, acquired, cost, residual, life_months, accumulated, last_verified, invoice_id) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) returning id',
      [c.org.id, number, a.name.trim(), a.serial || null, a.location || null, a.departmentId || null, a.costAccountId, dep.id, a.acquired, a.cost, residual, a.lifeMonths, before, a.acquired, a.invoiceId ?? null]);
    await audit(c, 'asset', r.id, 'added', `${number} ${a.name} added at ${money(a.cost)}`);
    if (a.invoiceId) await askFor(c, a.invoiceId);
    return r.id as string;
  });
}

/** What a bill put in fixed assets, line by line, as the ledger has it: with the VAT that couldn't be reclaimed. */
const billed = (ctx: Ctx, invoiceId: string) => ctx.db.q<{ description: string; account_id: string; net: number; cost: number; supplier: string }>(
  `select l.description, l.account_id, l.net, l.net + l.cost_vat + l.reverse_kept as cost, s.name as supplier from ap_invoice_lines l join ap_invoices i on i.id = l.invoice_id join suppliers s on s.id = i.supplier_id join accounts a on a.id = l.account_id
   where l.org_id = $1 and l.invoice_id = $2 and i.kind = 'invoice' and i.status in ('posted','paid') and a.ct_treatment = 'capital' order by l.line_no`, [ctx.org.id, invoiceId]);
/** Asks for whatever a bill put in fixed assets to be added to the register. It is done once there is a record for every line, or for all of the cost. */
export async function askFor(c: Ctx, invoiceId: string): Promise<void> {
  const lines = (await billed(c, invoiceId)).filter((l) => l.net > 0), on = await c.db.q<{ name: string; cost: number }>('select name, cost from assets where org_id = $1 and invoice_id = $2', [c.org.id, invoiceId]);
  const total = sum(await billed(c, invoiceId), (l) => l.cost), left = total - sum(on, (a) => a.cost);
  if (!lines.length || on.length >= lines.length || left <= 0) { await finishTasks(c, 'register_asset', invoiceId, lines.length ? 'done' : 'cancelled'); return; }
  const next = lines.find((l) => !on.some((a) => a.name === l.description)) ?? lines[0];
  await raiseTask(c, { kind: 'register_asset', title: `Add ${next.description} to the asset register`, detail: `${money(left)} from ${next.supplier} was posted to fixed assets.`, entity: 'ap_invoice', entityId: invoiceId, role: 'management_accountant', due: addDays(c.today, 14) });
}
/** A bill's things don't need a new record: one was made before the bill came, or they aren't something to keep a record of. */
export async function notOnRegister(ctx: Ctx, invoiceId: string, o: { assetId?: string | null; why?: string }): Promise<void> {
  need(ctx, 'assets.edit');
  await inTx(ctx, async (c) => {
    if (!(await maybe(c, "select 1 from tasks where org_id = $1 and kind = 'register_asset' and entity_id = $2 and status = 'open'", [c.org.id, invoiceId]))) throw new UserError('Nothing has to be done: nothing on that bill is waiting to be added to the register.');
    if (o.assetId) {
      const a = await one<Asset>(c, 'select * from assets where org_id = $1 and id = $2 for update', [c.org.id, o.assetId]);
      if (a.invoice_id) throw new UserError(`${a.number} already has a bill.`);
      await c.db.q('update assets set invoice_id = $2 where id = $1', [a.id, invoiceId]);
      await audit(c, 'asset', a.id, 'billed', `The bill for ${a.number} has come`);
      await askFor(c, invoiceId);
      return;
    }
    if (!o.why?.trim()) throw new UserError('Say why it isn\'t going on the register.');
    await finishTasks(c, 'register_asset', invoiceId, 'cancelled');
    await audit(c, 'ap_invoice', invoiceId, 'not_registered', `Not added to the asset register: ${o.why.trim()}`);
  });
}

/**
 * Puts right what the register says about something. The ledger only changes where depreciation was charged here to the wrong account, or
 * for more than there was to lose. Otherwise what has been charged stays, and the next month's charge makes up the difference.
 */
export async function correctAsset(ctx: Ctx, id: string, a: AssetIn, why: string): Promise<void> {
  need(ctx, 'assets.edit');
  if (!why.trim()) throw new UserError('Say what was wrong, so that anybody can follow the change.');
  const { residual, before } = checked(ctx, a);
  await inTx(ctx, async (c) => {
    const was = await one<Asset>(c, 'select * from assets where org_id = $1 and id = $2 for update', [c.org.id, id]);
    if (was.disposed_on) throw new UserError(`${was.number} has gone, so its record can't change.`);
    const { cost, dep } = await places(c, a.costAccountId), here = await chargedHere(c, id), accumulated = before + here;
    const now: Asset = { ...was, name: a.name.trim(), serial: a.serial?.trim() || null, department_id: a.departmentId || null, cost_account_id: cost.id, dep_account_id: dep.id, acquired: a.acquired, cost: a.cost, residual, life_months: a.lifeMonths, accumulated };
    await c.db.q('update assets set name = $2, serial = $3, department_id = $4, cost_account_id = $5, dep_account_id = $6, acquired = $7, cost = $8, residual = $9, life_months = $10, accumulated = $11 where id = $1', [id, now.name, now.serial, now.department_id, cost.id, dep.id, now.acquired, now.cost, residual, now.life_months, accumulated]);
    const label = `${was.number} ${now.name}`;
    if (dep.id !== was.dep_account_id && here) await post(asSystem(c), { date: await postingDate(c, c.today), description: `Depreciation of ${was.number} moved, because it was under the wrong kind of asset`, source: 'depreciation', lines: [{ accountId: was.dep_account_id, debit: here, description: label }, { accountId: dep.id, credit: here, description: label }] });
    const said = ([['name', was.name, now.name], ['serial number', was.serial ?? 'none', now.serial ?? 'none'], ['account', was.cost_account_id === cost.id ? cost.code : (await one<Account>(c, 'select code from accounts where org_id = $1 and id = $2', [c.org.id, was.cost_account_id])).code, cost.code], ['date bought', showDate(was.acquired), showDate(now.acquired)], ['cost', money(was.cost), money(now.cost)], ['worth at the end', money(was.residual), money(residual)], ['useful life', `${was.life_months} months`, `${now.life_months} months`], ['depreciation before it came here', money(was.accumulated - here), money(before)]] as const).filter(([, x, y]) => x !== y);
    await audit(c, 'asset', id, 'corrected', `${was.number} put right: ${said.length ? said.map(([k, x, y]) => `${k} ${y} instead of ${x}`).join(', ') : 'department'}. ${full(why)}`);
    await notTooMuch(c, now, 'it was put right');
  });
}
/** What NewBooks has charged for something itself. The rest of its depreciation came with it. */
const chargedHere = async (c: Ctx, id: string): Promise<number> => (await c.db.q<{ n: number }>('select coalesce(sum(amount), 0) as n from asset_depreciation where org_id = $1 and asset_id = $2', [c.org.id, id]))[0].n;
/** Gives back depreciation charged here that is more than there is to lose, once something turns out to have cost less. */
async function notTooMuch(c: Ctx, a: Asset, why: string): Promise<void> {
  const over = Math.min(a.accumulated - (a.cost - a.residual), await chargedHere(c, a.id));
  if (over > 0) await charge(c, await periodFor(c, c.today), [{ asset: a, amount: 0 - over }], `Depreciation of ${a.number} given back, because ${why}`, c.today);
}
/**
 * What something cost has gone down in the ledger, because the supplier credited part of it or its VAT can be reclaimed after all. The
 * register follows, shared between whatever came on that bill. When all of it was credited the thing has been sent back, and nothing was
 * ever lost on it. Something that has gone since cost that much less when it went.
 */
export async function costLess(c: Ctx, b: { invoiceId: string; accountId: string; amount: number; date: Day; why: string }): Promise<void> {
  const all = await c.db.q<Asset>('select * from assets where org_id = $1 and invoice_id = $2 and cost_account_id = $3 and cost > 0 order by number for update', [c.org.id, b.invoiceId, b.accountId]), whole = sum(all, (a) => a.cost);
  let left = Math.min(b.amount, whole), over = whole;
  for (const a of all) {
    const less = over ? mulDiv(left, a.cost, over) : 0;
    left -= less; over -= a.cost;
    if (!less) continue;
    const label = `${a.number} ${a.name}`;
    if (a.disposed_on) {
      const gain = await control(c, 'disposal');
      await post(asSystem(c), { date: b.date, description: `${label} cost less than when it went, because ${b.why}`, source: 'disposal', sourceId: a.id, lines: less > 0 ? [{ accountId: a.cost_account_id, debit: less, description: label }, { accountId: gain.id, credit: less, departmentId: a.department_id, description: label }] : [{ accountId: gain.id, debit: -less, departmentId: a.department_id, description: label }, { accountId: a.cost_account_id, credit: -less, description: label }] });
    }
    const now = { ...a, cost: a.cost - less, residual: Math.min(a.residual, a.cost - less) }, back = !now.cost && !a.disposed_on;
    await c.db.q('update assets set cost = $2, residual = $3, disposed_on = case when $4 then $5::date else disposed_on end, proceeds = case when $4 then 0 else proceeds end where id = $1', [a.id, now.cost, now.residual, back, b.date]);
    await audit(asSystem(c), 'asset', a.id, back ? 'sent_back' : 'recosted', `${a.number} ${back ? `sent back, because ${b.why}` : `cost ${money(now.cost)} instead of ${money(a.cost)}, because ${b.why}`}`);
    if (!a.disposed_on) await notTooMuch(c, now, b.why);
  }
}

/** What is in the fixed asset accounts for a reason that is known, and not on the register yet: bills nobody has added, and deliveries whose bill hasn't come. */
export async function unlisted(ctx: Ctx): Promise<{ accountId: string; amount: number; what: string }[]> {
  const bills = await ctx.db.q<{ account_id: string; ref: string; supplier: string; cost: number; listed: number }>(`select x.*, coalesce((select sum(a.cost) from assets a where a.org_id = $1 and a.invoice_id = x.id and a.cost_account_id = x.account_id), 0) as listed from (
      select i.id, l.account_id, i.supplier_ref as ref, s.name as supplier, sum(l.net + l.cost_vat + l.reverse_kept) as cost from tasks t join ap_invoices i on i.id = t.entity_id join ap_invoice_lines l on l.invoice_id = i.id join accounts a on a.id = l.account_id join suppliers s on s.id = i.supplier_id
      where t.org_id = $1 and t.kind = 'register_asset' and t.status = 'open' and a.ct_treatment = 'capital' group by i.id, l.account_id, s.name) x order by x.ref, x.account_id`, [ctx.org.id]);
  const came = await ctx.db.q<{ account_id: string; po_number: string; supplier: string } & Position>("select p.account_id, p.po_number, s.name as supplier, p.received, p.invoiced, p.not_billed, p.unit_price, p.cost_vat_rate from po_line_positions p join accounts a on a.id = p.account_id join suppliers s on s.id = p.supplier_id where p.org_id = $1 and a.ct_treatment = 'capital' and p.received <> p.invoiced + p.not_billed order by p.po_number, p.line_no", [ctx.org.id]);
  return [...bills.map((b) => ({ accountId: b.account_id, amount: Math.max(0, b.cost - b.listed), what: `${b.ref} from ${b.supplier}` })), ...came.map((p) => ({ accountId: p.account_id, amount: accruedOn(p), what: `what came on ${p.po_number} from ${p.supplier}` }))].filter((x) => x.amount);
}
/** Says so when something the register was just told doesn't agree with the ledger, so it can be put right at once and not at month end. */
export async function outOfStep(ctx: Ctx, id: string): Promise<string> {
  const a = await one<Asset>(ctx, 'select * from assets where org_id = $1 and id = $2', [ctx.org.id, id]), bad = (await registerAgrees(ctx)).filter((x) => [a.cost_account_id, a.dep_account_id].includes(x.id) && x.ledger !== x.register);
  return bad.map((x) => ` The register now has ${money(Math.abs(Math.abs(x.register) - Math.abs(x.ledger)))} ${Math.abs(x.register) > Math.abs(x.ledger) ? 'more' : 'less'} than the ledger in ${x.code} ${x.name}, and month end will ask about it.`).join('');
}

/**
 * Straight line, a full month in the month of purchase and none in the month of disposal. Catches up any months missed. Whatever was
 * owed for something that has gone was settled when it went, so there is nothing more to charge.
 */
export function chargeFor(a: Asset, end: Day): number {
  if (a.acquired > end || a.disposed_on) return 0;
  const elapsed = Math.min(a.life_months, monthsBetween(a.acquired, end) + 1);
  const due = sum(spread(a.cost - a.residual, a.life_months).slice(0, elapsed), (x) => x);
  return Math.max(0, due - a.accumulated);
}
export async function depreciationDue(ctx: Ctx, p: Period): Promise<{ asset: Asset; amount: number }[]> {
  const rows = await ctx.db.q<Asset>('select a.* from assets a where a.org_id = $1 and not exists (select 1 from asset_depreciation d where d.asset_id = a.id and d.period_id = $2) order by a.number', [ctx.org.id, p.id]);
  return rows.map((asset) => ({ asset, amount: chargeFor(asset, p.end_date) })).filter((x) => x.amount > 0);
}
export async function runDepreciation(ctx: Ctx, periodId: string): Promise<{ count: number; total: number }> {
  need(ctx, 'assets.edit');
  return inTx(ctx, async (c) => {
    const p = await one<Period>(c, 'select * from periods where org_id = $1 and id = $2', [c.org.id, periodId]);
    if (p.end_date > c.today && p.start_date > c.today) throw new UserError(`${p.name} hasn't started yet.`);
    const due = await depreciationDue(c, p);
    if (!due.length) return { count: 0, total: 0 };
    const total = sum(due, (d) => d.amount);
    await charge(c, p, due, `Depreciation for ${p.name}`);
    for (const { asset } of due) await automated(asSystem(c), 'depreciation', 'asset', asset.id);
    await audit(c, 'period', p.id, 'depreciation', `Depreciation of ${money(total)} posted for ${p.name} on ${due.length} asset${due.length === 1 ? '' : 's'}`);
    return { count: due.length, total };
  });
}
/** Posts what things lost in one month and adds it to the register. An amount below nothing gives back what was charged too far. */
async function charge(c: Ctx, p: Period, of: { asset: Asset; amount: number }[], description: string, date = p.end_date): Promise<void> {
  const exp = await control(c, 'depreciation');
  const j = await post(asSystem(c), { date, description, source: 'depreciation', sourceId: p.id, lines: of.flatMap(({ asset: a, amount }): Line[] => {
    const label = `${a.number} ${a.name}`, n = Math.abs(amount);
    return amount > 0 ? [{ accountId: exp.id, debit: n, departmentId: a.department_id, description: label }, { accountId: a.dep_account_id, credit: n, description: label }] : [{ accountId: a.dep_account_id, debit: n, description: label }, { accountId: exp.id, credit: n, departmentId: a.department_id, description: label }];
  }) });
  for (const { asset, amount } of of) {
    await c.db.q('insert into asset_depreciation (org_id, asset_id, period_id, amount, journal_id) values ($1,$2,$3,$4,$5)', [c.org.id, asset.id, p.id, amount, j.id]);
    await c.db.q('update assets set accumulated = accumulated + $2 where id = $1', [asset.id, amount]);
  }
}
/**
 * Brings what something has lost to exactly what it should be on the day it goes: every month before that one, and nothing for that one or
 * any after. A month that was charged too far is put right in that month. One that was missed is charged in its own while it is still open.
 */
async function settled(c: Ctx, a: Asset, date: Day): Promise<Asset> {
  const first = startOfMonth(date), last = addDays(first, -1), then = { ...a };
  const add = async (p: Period, amount: number, description: string, on = p.end_date) => { if (amount) { await charge(c, p, [{ asset: then, amount }], description, on); then.accumulated += amount; } };
  const over = await c.db.q<Period & { charged: number }>('select p.*, sum(d.amount) as charged from asset_depreciation d join periods p on p.id = d.period_id where d.org_id = $1 and d.asset_id = $2 and p.start_date >= $3 group by p.id order by p.start_date', [c.org.id, a.id, first]);
  for (const p of over) await add(p, 0 - p.charged, `Depreciation given back, because ${a.number} had gone by ${p.name}`);
  const missed = await c.db.q<Period>("select * from periods where org_id = $1 and status = 'open' and end_date between $2 and $3 order by start_date", [c.org.id, a.acquired, last]);
  for (const p of missed) await add(p, chargeFor(then, p.end_date), `Depreciation of ${a.number} up to ${p.name}`);
  // What belongs to months that are closed goes in with the disposal.
  await add(await periodFor(c, date), chargeFor(then, last), `Depreciation of ${a.number} up to ${showDate(last)}`, date);
  return then;
}

/**
 * What each fixed asset account has in it, beside what the register says it should have and what is known to be waiting to go on it. Both
 * are as they stand now, whichever month is being looked at.
 */
export async function registerAgrees(ctx: Ctx): Promise<{ id: string; code: string; name: string; ledger: number; register: number }[]> {
  const waiting = await unlisted(ctx), rows = await ctx.db.q<{ id: string; code: string; name: string; ledger: number; register: number }>(`select x.id, x.code, x.name, coalesce((select sum(t.amount) from ledger_totals t where t.org_id = $1 and t.account_id = x.id), 0) as ledger,
      coalesce((select sum(a.cost) from assets a where a.org_id = $1 and a.cost_account_id = x.id and a.disposed_on is null), 0) - coalesce((select sum(a.accumulated) from assets a where a.org_id = $1 and a.dep_account_id = x.id and a.disposed_on is null), 0) as register
    from accounts x where x.org_id = $1 and x.fs_line = 'fixed_assets' order by x.code`, [ctx.org.id]);
  return rows.map((r) => ({ ...r, register: r.register + sum(waiting.filter((w) => w.accountId === r.id), (w) => w.amount) }));
}

/** What it was sold for includes any VAT. A registered business normally has to charge it on its own equipment too. */
export async function disposeAsset(ctx: Ctx, id: string, date: Day, soldFor: number, bankAccountId: string | null, why: string, taxCode = 'O'): Promise<void> {
  need(ctx, 'assets.edit');
  if (!isDay(date) || date > ctx.today) throw new UserError('Enter the disposal date, today or earlier.');
  if (!why.trim()) throw new UserError('Record what happened to it.');
  if (!(soldFor >= 0)) throw new UserError('Enter what it was sold for, or 0.');
  if (!isTaxCode(taxCode)) throw new UserError('Choose a VAT rate.');
  await inTx(ctx, async (c) => {
    let a = await one<Asset>(c, 'select * from assets where org_id = $1 and id = $2 for update', [c.org.id, id]);
    if (a.disposed_on) throw new UserError(`${a.number} has already been disposed of.`);
    if (date < a.acquired) throw new UserError('It can\'t be disposed of before it was acquired.');
    const { rate, inVat } = TAX[taxCode], proceeds = rate ? mulDiv(soldFor, 10000, 10000 + rate) : soldFor, vat = soldFor - proceeds;
    if (vat && !registered(c.org, date)) throw new UserError(`${c.org.name} wasn't registered for VAT on ${showDate(date)}, so there is none in the price. Choose Outside VAT.`);
    const bank = soldFor ? await one(c, 'select account_id from bank_accounts where org_id = $1 and id = $2', [c.org.id, bankAccountId], 'Choose the bank account the money went into.') : null;
    const gain = await control(c, 'disposal'), out = vat ? await control(c, 'vat_out') : null;
    a = await settled(c, a, date);
    const result = proceeds - (a.cost - a.accumulated);
    await post(c, { date, description: `Disposal of ${a.number} ${a.name}`, source: 'disposal', sourceId: id, vat: soldFor && inVat ? { box: 6, code: taxCode, net: proceeds, vat } : undefined, lines: [
      { accountId: a.cost_account_id, credit: a.cost }, { accountId: a.dep_account_id, debit: a.accumulated },
      ...(bank ? [{ accountId: bank.account_id, debit: soldFor }] : []), ...(out ? [{ accountId: out.id, credit: vat, description: `VAT on the sale of ${a.name}` }] : []),
      result >= 0 ? { accountId: gain.id, credit: result, departmentId: a.department_id } : { accountId: gain.id, debit: -result, departmentId: a.department_id }] });
    await c.db.q('update assets set disposed_on = $2, proceeds = $3 where id = $1', [id, date, proceeds]);
    await audit(c, 'asset', id, 'disposed', `${a.number} disposed of for ${money(proceeds)}${vat ? ` and ${money(vat)} of VAT` : ''}, a ${result >= 0 ? 'profit' : 'loss'} of ${money(Math.abs(result))}. ${why}`);
  });
}
export async function verifyAsset(ctx: Ctx, id: string, location: string): Promise<void> {
  need(ctx, 'assets.edit');
  await inTx(ctx, async (c) => {
    const a = await one<Asset>(c, 'select * from assets where org_id = $1 and id = $2 for update', [c.org.id, id]);
    await c.db.q('update assets set last_verified = $2, location = coalesce(nullif($3, \'\'), location) where id = $1', [id, c.today, location]);
    await audit(c, 'asset', id, 'verified', `${a.number} seen${location ? ` at ${location}` : ''}`);
  });
}
