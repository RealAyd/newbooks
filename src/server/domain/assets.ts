import { Ctx, UserError, asSystem, inTx, need } from '../context';
import { audit, automated, finishTasks, nextNumber, one } from '../core';
import { control, post, Period } from './ledger';
import { TAX, isTaxCode, registered } from './tax-codes';
import { Day, isDay, showDate } from '@/lib/dates';
import { money, mulDiv, spread, sum } from '@/lib/money';

export interface Asset { id: string; number: string; name: string; serial: string | null; location: string | null; department_id: string | null; cost_account_id: string; dep_account_id: string; acquired: Day; cost: number; residual: number; life_months: number; accumulated: number; last_verified: Day | null; disposed_on: Day | null; proceeds: number | null; invoice_id: string | null }
export interface AssetIn { name: string; serial?: string; location?: string; departmentId?: string | null; costAccountId: string; acquired: Day; cost: number; residual?: number; lifeMonths: number; invoiceId?: string | null; accumulated?: number }

export async function addAsset(ctx: Ctx, a: AssetIn): Promise<string> {
  need(ctx, 'assets.edit');
  if (!a.name.trim()) throw new UserError('Name the asset.');
  if (!isDay(a.acquired) || a.acquired > ctx.today) throw new UserError('Enter the date it was acquired, today or earlier.');
  if (!(a.cost > 0)) throw new UserError('Enter what it cost.');
  if (!(a.lifeMonths > 0) || !Number.isInteger(a.lifeMonths)) throw new UserError('Enter its useful life in whole months.');
  const residual = a.residual ?? 0;
  if (residual < 0 || residual >= a.cost) throw new UserError('The value at the end of its life must be less than the cost.');
  if ((a.accumulated ?? 0) > a.cost - residual) throw new UserError('Depreciation so far can\'t be more than the amount being depreciated.');
  return inTx(ctx, async (c) => {
    const acc = await one(c, "select * from accounts where org_id = $1 and id = $2 and ct_treatment = 'capital'", [c.org.id, a.costAccountId], 'Choose a fixed asset cost account.');
    const dep = await one(c, 'select id from accounts where org_id = $1 and code = $2', [c.org.id, String(Number(acc.code) + 1).padStart(4, '0')], `There is no depreciation account next to ${acc.code} ${acc.name}.`);
    const number = await nextNumber(c, 'asset');
    const [r] = await c.db.q('insert into assets (org_id, number, name, serial, location, department_id, cost_account_id, dep_account_id, acquired, cost, residual, life_months, accumulated, last_verified, invoice_id) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) returning id',
      [c.org.id, number, a.name.trim(), a.serial || null, a.location || null, a.departmentId || null, a.costAccountId, dep.id, a.acquired, a.cost, residual, a.lifeMonths, a.accumulated ?? 0, a.acquired, a.invoiceId ?? null]);
    await audit(c, 'asset', r.id, 'added', `${number} ${a.name} added at ${money(a.cost)}`);
    if (a.invoiceId) await finishTasks(c, 'register_asset', a.invoiceId);
    return r.id as string;
  });
}

const monthsBetween = (a: Day, b: Day) => (+b.slice(0, 4) - +a.slice(0, 4)) * 12 + (+b.slice(5, 7) - +a.slice(5, 7));
/** Straight line, a full month in the month of purchase and none in the month of disposal. Catches up any months missed. */
export function chargeFor(a: Asset, end: Day): number {
  if (a.acquired > end || (a.disposed_on && a.disposed_on <= end)) return 0;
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
    const exp = await control(c, 'depreciation');
    const sys = asSystem(c);
    const total = sum(due, (d) => d.amount);
    const j = await post(sys, { date: p.end_date, description: `Depreciation for ${p.name}`, source: 'depreciation', sourceId: p.id, lines: due.flatMap(({ asset, amount }) => [{ accountId: exp.id, debit: amount, departmentId: asset.department_id, description: `${asset.number} ${asset.name}` }, { accountId: asset.dep_account_id, credit: amount, description: `${asset.number} ${asset.name}` }]) });
    for (const { asset, amount } of due) {
      await c.db.q('insert into asset_depreciation (org_id, asset_id, period_id, amount, journal_id) values ($1,$2,$3,$4,$5)', [c.org.id, asset.id, p.id, amount, j.id]);
      await c.db.q('update assets set accumulated = accumulated + $2 where id = $1', [asset.id, amount]);
      await automated(sys, 'depreciation', 'asset', asset.id);
    }
    await audit(c, 'period', p.id, 'depreciation', `Depreciation of ${money(total)} posted for ${p.name} on ${due.length} asset${due.length === 1 ? '' : 's'}`);
    return { count: due.length, total };
  });
}

/** What it was sold for includes any VAT. A registered business normally has to charge it on its own equipment too. */
export async function disposeAsset(ctx: Ctx, id: string, date: Day, soldFor: number, bankAccountId: string | null, why: string, taxCode = 'O'): Promise<void> {
  need(ctx, 'assets.edit');
  if (!isDay(date) || date > ctx.today) throw new UserError('Enter the disposal date, today or earlier.');
  if (!why.trim()) throw new UserError('Record what happened to it.');
  if (!(soldFor >= 0)) throw new UserError('Enter what it was sold for, or 0.');
  if (!isTaxCode(taxCode)) throw new UserError('Choose a VAT rate.');
  await inTx(ctx, async (c) => {
    const a = await one<Asset>(c, 'select * from assets where org_id = $1 and id = $2 for update', [c.org.id, id]);
    if (a.disposed_on) throw new UserError(`${a.number} has already been disposed of.`);
    if (date < a.acquired) throw new UserError('It can\'t be disposed of before it was acquired.');
    const { rate, inVat } = TAX[taxCode], proceeds = rate ? mulDiv(soldFor, 10000, 10000 + rate) : soldFor, vat = soldFor - proceeds;
    if (vat && !registered(c.org, date)) throw new UserError(`${c.org.name} wasn't registered for VAT on ${showDate(date)}, so there is none in the price. Choose Outside VAT.`);
    const bank = soldFor ? await one(c, 'select account_id from bank_accounts where org_id = $1 and id = $2', [c.org.id, bankAccountId], 'Choose the bank account the money went into.') : null;
    const gain = await control(c, 'disposal'), out = vat ? await control(c, 'vat_out') : null;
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
