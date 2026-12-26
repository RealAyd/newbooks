'use server';
import { act, type Said } from '@/server/act';
import { inTx, UserError } from '@/server/context';
import { type Key, keepWhole, postAdvance, shareOutNow } from '@/server/domain/advance';
import { runDepreciation } from '@/server/domain/assets';
import { closePeriod, postAccrual, reopenPeriod } from '@/server/domain/close';
import { revalue } from '@/server/domain/currencies';
import { money } from '@/lib/money';

export async function depreciate(f: FormData): Promise<Said> { return act(f, async (c, v) => { const r = await runDepreciation(c, v.id()); return `${money(r.total)} of depreciation posted on ${r.count} asset${r.count === 1 ? '' : 's'}.`; }); }
export async function rates(f: FormData): Promise<Said> { return act(f, async (c, v) => { const r = await revalue(c, v.id()); return `${r.change === 0 ? 'Gains and losses that cancel out' : `${r.change > 0 ? 'A gain' : 'A loss'} of ${money(Math.abs(r.change))}`} posted. What it does to bills and invoices comes out again the next day.`; }); }
export async function accrue(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    const id = v.id(), chosen = v.all('use');
    if (!chosen.length) throw new UserError('Tick at least one cost to accrue.');
    // All of them or none, so a wrong amount in one doesn't leave the others half done.
    await inTx(c, async (t) => { for (const k of chosen) await postAccrual(t, id, v.text(`key:${k}`), v.money(`amount:${k}`, 'Each cost you ticked')); });
    return `${chosen.length} accrual${chosen.length === 1 ? '' : 's'} posted. ${chosen.length === 1 ? 'It reverses' : 'They reverse'} on the first day of the next month.`;
  });
}
/** Moves what is due between months, or shares out the bills and sales somebody has ticked. */
export async function advance(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    const id = v.id(), what = v.text('do');
    if (what === 'post') { const r = await postAdvance(c, id); return `${money(r.aside + r.used)} moved between months, on ${r.count} item${r.count === 1 ? '' : 's'}.`; }
    const chosen = v.all('use'), one = chosen.length === 1;
    if (!chosen.length) throw new UserError('Tick at least one.');
    if (what === 'whole') { await inTx(c, async (t) => { for (const k of chosen) await keepWhole(t, v.text(`key:${k}`)); }); return one ? 'Left in the month it was billed. It can still be shared out from its own page.' : 'Left in the month they were billed. Each can still be shared out from its own page.'; }
    const r = await shareOutNow(c, id, chosen.map((k) => ({ key: v.text(`key:${k}`) as Key, from: v.day(`from:${k}`, 'The first day covered by each one you ticked'), to: v.day(`to:${k}`, 'The last day covered by each one you ticked') })));
    return `${money(r.aside)} put aside for later months. Each month's share comes back at its own month end.`;
  });
}
export async function close(f: FormData): Promise<Said> { return act(f, async (c, v) => { const id = v.id(); await closePeriod(c, id); return { go: `/close?period=${id}`, said: 'Closed. Nothing more can be posted to this month.' }; }); }
export async function reopen(f: FormData): Promise<Said> { return act(f, async (c, v) => { const id = v.id(); await reopenPeriod(c, id, v.text('reason')); return { go: `/close?period=${id}`, said: 'Open again. Remember to close it when you have finished.' }; }); }
