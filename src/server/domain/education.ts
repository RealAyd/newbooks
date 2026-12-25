import { Ctx, UserError, asSystem, inTx, need } from '../context';
import { audit, finishTasks, maybe, nextNumber, one, raiseTask } from '../core';
import { post } from './ledger';
import { addDays, Day, fyLabel, fyOf } from '@/lib/dates';
import { money, sum } from '@/lib/money';

/**
 * DfE 16 to 19 Bursary Fund guide, 2026 to 2027, section 4: up to £1,200 a year for a student in a defined
 * vulnerable group on a programme of 30 weeks or more, if they have costs to that amount. It is a ceiling and
 * never automatic. Anything above it has to come from the discretionary fund or the institution's own money.
 */
export const VULNERABLE_CAP = 120_000;

/** Academic years run from September, and are written 2026/27. */
export const academicYear = (d: Day): string => fyLabel(fyOf(d, 9), 9);

export interface FundPosition { id: string; code: string; name: string; restricted: boolean; purpose: string | null; opening: number; income: number; spent: number; balance: number }
export const fundPositions = async (ctx: Ctx, from: Day, to: Day): Promise<FundPosition[]> =>
  (await ctx.db.q(
    `select f.id, f.code, f.name, f.restricted, f.purpose,
      coalesce(-sum(l.amount) filter (where l.date < $2 and l.account_type in ('income','expense','equity')),0) as opening,
      coalesce(-sum(l.amount) filter (where l.date between $2 and $3 and l.account_type in ('income','equity')),0) as income,
      coalesce(sum(l.amount) filter (where l.date between $2 and $3 and l.account_type = 'expense'),0) as spent
     from funds f left join ledger_totals l on l.org_id = f.org_id and l.fund_id = f.id where f.org_id = $1 group by f.id order by f.code`, [ctx.org.id, from, to])).map((f: any) => ({ ...f, balance: f.opening + f.income - f.spent }));

export async function saveFund(ctx: Ctx, f: { code: string; name: string; restricted: boolean; purpose?: string }, id?: string): Promise<string> {
  need(ctx, 'education.edit');
  const code = f.code.trim().toUpperCase();
  if (!/^[A-Z0-9-]{2,12}$/.test(code)) throw new UserError('Use a short code of 2 to 12 letters or numbers.');
  if (!f.name.trim()) throw new UserError('Enter the fund\'s name.');
  if (f.restricted && !f.purpose?.trim()) throw new UserError('Say what a restricted fund may be spent on.');
  return inTx(ctx, async (c) => {
    if (await maybe(c, 'select 1 from funds where org_id = $1 and code = $2 and id is distinct from $3', [c.org.id, code, id ?? null])) throw new UserError(`There is already a fund with the code ${code}.`);
    const [r] = id ? await c.db.q('update funds set code = $3, name = $4, restricted = $5, purpose = $6 where org_id = $1 and id = $2 returning id', [c.org.id, id, code, f.name.trim(), f.restricted, f.purpose?.trim() || null])
      : await c.db.q('insert into funds (org_id, code, name, restricted, purpose) values ($1,$2,$3,$4,$5) returning id', [c.org.id, code, f.name.trim(), f.restricted, f.purpose?.trim() || null]);
    if (!r) throw new UserError('That fund was not found.');
    await audit(c, 'fund', r.id, id ? 'changed' : 'added', `${f.name.trim()}${f.restricted ? ', restricted' : ''}`);
    return r.id as string;
  });
}

export interface AwardIn { studentRef: string; category: 'discretionary' | 'vulnerable'; year: string; assessment: string; needs: { what: string; amount: number }[]; award: number; fundId: string }
export async function assessBursary(ctx: Ctx, a: AwardIn): Promise<string> {
  need(ctx, 'education.edit');
  const need_ = sum(a.needs, (n) => n.amount);
  if (!a.studentRef.trim()) throw new UserError('Enter the student reference. Use a reference, not a name.');
  if (!/^\d{4}\/\d{2}$/.test(a.year)) throw new UserError('Enter the academic year as 2026/27.');
  if (!a.needs.length || a.needs.some((n) => !n.what.trim() || !(n.amount > 0))) throw new UserError('List each cost the student faces, with an amount. Awards are based on actual need, not a flat rate.');
  if (a.assessment.trim().length < 20) throw new UserError('Describe the evidence you saw and how the need was assessed.');
  if (!(a.award > 0)) throw new UserError('Enter the award.');
  if (a.award > need_) throw new UserError(`The award can't be more than the assessed need of ${money(need_)}.`);
  return inTx(ctx, async (c) => {
    if (a.category === 'vulnerable') {
      const [{ t }] = await c.db.q<{ t: number }>("select coalesce(sum(award),0) as t from bursary_awards where org_id = $1 and student_ref = $2 and academic_year = $3 and category = 'vulnerable' and status <> 'rejected'", [c.org.id, a.studentRef.trim(), a.year]);
      if (t + a.award > VULNERABLE_CAP) throw new UserError(`Vulnerable bursaries are limited to ${money(VULNERABLE_CAP, { round: true })} a year for each student.${t ? ` ${money(t)} has already been awarded.` : ''} Anything more has to be a discretionary award.`);
    }
    const f = (await fundPositions(c, '1900-01-01', c.today)).find((x) => x.id === a.fundId);
    if (!f) throw new UserError('Choose the fund this is paid from.');
    const [{ waiting }] = await c.db.q<{ waiting: number }>("select coalesce(sum(award),0) as waiting from bursary_awards where org_id = $1 and fund_id = $2 and status = 'assessed'", [c.org.id, a.fundId]);
    if (f.balance - waiting < a.award) throw new UserError(`${f.name} has ${money(f.balance - waiting)} left once awards waiting for approval are counted.`);
    const number = await nextNumber(c, 'bursary');
    const [r] = await c.db.q('insert into bursary_awards (org_id, number, student_ref, category, academic_year, assessed_need, assessment, award, fund_id, assessed_by, date) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning id',
      [c.org.id, number, a.studentRef.trim(), a.category, a.year, need_, `${a.assessment.trim()}\n\nAssessed costs: ${a.needs.map((n) => `${n.what} ${money(n.amount)}`).join(', ')}.`, a.award, a.fundId, c.userId, c.today]);
    await audit(c, 'bursary', r.id, 'assessed', `${number}: need of ${money(need_)} assessed, ${money(a.award)} proposed`);
    await raiseTask(asSystem(c), { not: [c.userId], kind: 'approve_bursary', title: `Approve bursary ${number}`, detail: `${money(a.award)} for student ${a.studentRef.trim()}, ${a.category}. Assessed need ${money(need_)}.`, entity: 'bursary', entityId: r.id, role: 'finance_manager', due: addDays(c.today, 5) });
    return r.id as string;
  });
}
export async function decideBursary(ctx: Ctx, id: string, approve: boolean): Promise<void> {
  need(ctx, 'education.approve');
  await inTx(ctx, async (c) => {
    const b = await one(c, 'select * from bursary_awards where org_id = $1 and id = $2 for update', [c.org.id, id]);
    if (b.status !== 'assessed') throw new UserError(`${b.number} has already been decided.`);
    if (b.assessed_by === c.userId) throw new UserError('You assessed this award, so someone else needs to approve it.');
    if (approve) {
      const exp = await one(c, "select id from accounts where org_id = $1 and code = '5120'", [c.org.id], 'There is no student bursary account (5120).');
      const acc = await one(c, "select id from accounts where org_id = $1 and control = 'accruals'", [c.org.id]);
      const j = await post(c, { date: c.today, description: `Bursary ${b.number}`, source: 'bursary', sourceId: id, lines: [{ accountId: exp.id, debit: b.award, fundId: b.fund_id }, { accountId: acc.id, credit: b.award, fundId: b.fund_id }] });
      await c.db.q("update bursary_awards set status = 'approved', approved_by = $2, journal_id = $3 where id = $1", [id, c.userId, j.id]);
    } else await c.db.q("update bursary_awards set status = 'rejected', approved_by = $2 where id = $1", [id, c.userId]);
    await audit(c, 'bursary', id, approve ? 'approved' : 'rejected', `${b.number} ${approve ? 'approved' : 'not approved'}`);
    await finishTasks(c, 'approve_bursary', id);
  });
}
