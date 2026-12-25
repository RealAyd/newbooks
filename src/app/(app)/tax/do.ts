'use server';
import { act, type Said } from '@/server/act';
import { UserError } from '@/server/context';
import { finaliseVat, provideTax, saveCtInputs } from '@/server/domain/tax';
import { showDate } from '@/lib/dates';
import { money, parseMoney } from '@/lib/money';

export async function finalise(f: FormData): Promise<Said> {
  return act(f, async (c, v) => { const end = v.day('end', 'End date'), id = await finaliseVat(c, v.day('start', 'Start date'), end); return { go: `/tax/vat?return=${id}`, said: `Return to ${showDate(end)} finalised. Enter the nine figures in your Making Tax Digital software to send it to HMRC.` }; });
}
export async function inputs(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    const adjustments = v.rows('adjustments').filter((r) => r.label || r.amount).map((r, i) => {
      const amount = parseMoney(r.amount ?? '');
      if (!r.label) throw new UserError(`Say what adjustment ${i + 1} is for.`);
      if (amount === null) throw new UserError(`Adjustment ${i + 1} needs an amount like 1,250.00, or -1,250.00 to take it off the profit.`);
      return { label: r.label.slice(0, 120), amount };
    });
    await saveCtInputs(c, v.number('year', 'Year'), { associated: v.numberOr('associated', 'Associated companies') ?? 0, losses: v.moneyOr('losses', 'Losses brought forward', 0), pool: v.moneyOr('pool', 'Main pool', 0), adjustments });
    return 'Estimate updated.';
  });
}
export async function provide(f: FormData): Promise<Said> {
  return act(f, async (c, v) => { const j = await provideTax(c, v.number('year', 'Year'), v.day('date', 'Date')); return `${j.number} posted for ${money(j.amount)}.`; });
}
