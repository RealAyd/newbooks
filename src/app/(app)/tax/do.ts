'use server';
import { act, type Said } from '@/server/act';
import { webHeaders } from '@/server/connect/hmrc';
import { UserError } from '@/server/context';
import { DECLARATION, FOR_CLIENT, askAfter, askHmrc, connectVat, fileVat, vatLink } from '@/server/domain/vat-filing';
import { visitor } from '@/server/visitor';
import { BEFORE_BOXES, type VatBefore, byClaim, enterImportVat, finaliseVat, noNeedToRegister, provideTax, saveBefore, saveCtInputs } from '@/server/domain/tax';
import { isDay, showDate } from '@/lib/dates';
import { money, parseMoney } from '@/lib/money';

export async function finalise(f: FormData): Promise<Said> {
  return act(f, async (c, v) => { const end = v.day('end', 'End date'), id = await finaliseVat(c, v.day('start', 'Start date'), end), on = (await vatLink(c))?.status === 'on'; return { go: `/tax/vat?return=${id}`, said: byClaim(c.org, end) ? `Claim to ${showDate(end)} finalised. Put the invoices below on form VAT126 to send it to HMRC.` : `Return to ${showDate(end)} finalised. ${on ? 'It still has to be sent to HMRC.' : 'Enter the nine figures in your Making Tax Digital software to send it to HMRC.'}` }; });
}
export async function before(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    await saveBefore(c, v.day('start', 'Start date'), v.day('end', 'End date'), Object.fromEntries(BEFORE_BOXES.map((k) => [k, v.moneyOr(k, `Box ${k.slice(3)}`, 0)])) as VatBefore['boxes']);
    return 'Added to the return.';
  });
}
export async function imported(f: FormData): Promise<Said> {
  return act(f, async (c, v) => { const m = `${v.text('month')}-01`; if (!isDay(m)) throw new UserError('Choose the month of the statement.'); const n = await enterImportVat(c, { month: m, vat: v.money('vat', 'The import VAT') }); return `Entered as ${n}. It counts in boxes 1 and 4.`; });
}
export async function connect(f: FormData): Promise<Said> { return act(f, async (c) => ({ leave: await connectVat(c) })); }
export async function ask(f: FormData): Promise<Said> {
  return act(f, async (c, v) => { const a = await askHmrc(c, webHeaders(c, await visitor(c, v.text('device')))), next = a.periods.find((x) => x.status === 'O'); return next ? `HMRC's next return is for ${showDate(next.start)} to ${showDate(next.end)}, due by ${showDate(next.due)}.` : 'HMRC isn\'t waiting for any return.'; });
}
export async function sendReturn(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    const words = c.role === 'practice_accountant' ? FOR_CLIENT : DECLARATION, r = await fileVat(c, v.id('return'), { headers: webHeaders(c, await visitor(c, v.text('device'))), confirmed: v.text('declared') === words });
    if (r.status === 'refused') throw new UserError(`${r.problem} Nothing has been filed.`);
    return r.status === 'accepted' ? 'HMRC has accepted the return.' : 'It was sent, but HMRC\'s answer isn\'t known yet.';
  });
}
export async function chase(f: FormData): Promise<Said> {
  return act(f, async (c, v) => { const r = await askAfter(c, v.id('return'), webHeaders(c, await visitor(c, v.text('device')))); return r.status === 'accepted' ? 'HMRC has the return.' : r.status === 'refused' ? r.problem! : 'HMRC doesn\'t show it yet. Ask again in a while.'; });
}
export async function excepted(f: FormData): Promise<Said> {
  return act(f, async (c, v) => { await noNeedToRegister(c, v.text('why')); return 'Recorded. NewBooks won\'t ask again while your sales stay above the limit.'; });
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
