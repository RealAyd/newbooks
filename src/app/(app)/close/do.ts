'use server';
import { act, type Said } from '@/server/act';
import { inTx, UserError } from '@/server/context';
import { runDepreciation } from '@/server/domain/assets';
import { closePeriod, postAccrual, reopenPeriod } from '@/server/domain/close';
import { money } from '@/lib/money';

export async function depreciate(f: FormData): Promise<Said> { return act(f, async (c, v) => { const r = await runDepreciation(c, v.id()); return `${money(r.total)} of depreciation posted on ${r.count} asset${r.count === 1 ? '' : 's'}.`; }); }
export async function accrue(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    const id = v.id(), chosen = v.all('use');
    if (!chosen.length) throw new UserError('Tick at least one cost to accrue.');
    // All of them or none, so a wrong amount in one doesn't leave the others half done.
    await inTx(c, async (t) => { for (const k of chosen) await postAccrual(t, id, v.text(`key:${k}`), v.money(`amount:${k}`, 'Each cost you ticked')); });
    return `${chosen.length} accrual${chosen.length === 1 ? '' : 's'} posted. ${chosen.length === 1 ? 'It reverses' : 'They reverse'} on the first day of the next month.`;
  });
}
export async function close(f: FormData): Promise<Said> { return act(f, async (c, v) => { const id = v.id(); await closePeriod(c, id); return { go: `/close?period=${id}`, said: 'Closed. Nothing more can be posted to this month.' }; }); }
export async function reopen(f: FormData): Promise<Said> { return act(f, async (c, v) => { const id = v.id(); await reopenPeriod(c, id, v.text('reason')); return { go: `/close?period=${id}`, said: 'Open again. Remember to close it when you have finished.' }; }); }
