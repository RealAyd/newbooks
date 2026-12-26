'use server';
import { act, type Said } from '@/server/act';
import { adjustStock, cancelCount, enterCount, handOver, openStock, postCount, revalueStock, saveItem, startCount } from '@/server/domain/stock';
import { money } from '@/lib/money';

const item = (v: import('@/server/act').Fields) => ({
  code: v.need('code', 'A code'), name: v.need('name', 'A name'), unit: v.text('unit') || 'each', supplierId: v.idOrNone('supplier'), buyPrice: v.text('buy') ? v.money('buy', 'What it is bought for') : null, sellPrice: v.text('sell') ? v.money('sell', 'What it is sold for') : null,
  taxCode: v.text('tax') || 'S', incomeAccountId: v.idOrNone('income'), departmentId: v.idOrNone('department'), reorderAt: v.numberOr('at', 'The level to ask for more at'), reorderQty: v.numberOr('more', 'How many to ask for'),
});
export async function add(f: FormData): Promise<Said> { return act(f, async (c, v) => ({ go: `/stock/${await saveItem(c, item(v))}`, said: 'Added. Stock arrives when a delivery of it is confirmed.' })); }
export async function change(f: FormData): Promise<Said> { return act(f, async (c, v) => { await saveItem(c, { ...item(v), active: !v.yes('away') }, v.id()); return 'Saved.'; }); }
/** Fewer of an item than NewBooks thinks, or more. */
export async function adjust(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    const fewer = v.text('way') !== 'more', n = v.number('qty', 'How many');
    await adjustStock(c, { itemId: v.id(), qty: fewer ? -Math.abs(n) : Math.abs(n), reason: v.need('reason', 'Why'), unitCost: v.text('each') ? v.money('each', 'What each one cost') : null });
    return fewer ? 'Written off. The cost has gone to stock written off.' : 'Brought into stock.';
  });
}
/** What is held would now fetch less than it cost. */
export async function down(f: FormData): Promise<Said> {
  return act(f, async (c, v) => { const value = v.money('value', 'What it is worth now'); await revalueStock(c, { itemId: v.id(), value, reason: v.need('reason', 'Why') }); return `Saved. What is held is now in the books at ${money(value)}.`; });
}
export async function already(f: FormData): Promise<Said> {
  return act(f, async (c, v) => { const value = v.money('value', 'What they cost in all'); const put = await openStock(c, { itemId: v.id(), qty: v.number('qty', 'How many are held'), value, date: c.today }); return put ? `Recorded, at ${money(value)}. ${put === value ? 'The other side is' : `${money(put)} of it wasn't in the ledger, so that is`} in suspense until the opening balances explain it.` : `Recorded, at ${money(value)}. The ledger already had it, so nothing was posted.`; });
}
export async function begin(f: FormData): Promise<Said> { return act(f, async (c, v) => ({ go: `/stock/counts/${await startCount(c, { note: v.text('note') })}`, said: 'Count started. Enter what you find.' })); }
const found = (v: import('@/server/act').Fields) => v.rows('found').filter((r) => r.itemId).map((r) => ({ itemId: r.itemId, counted: r.counted === '' || r.counted === undefined ? null : Number(String(r.counted).replace(/,/g, '')) }));
export async function enter(f: FormData): Promise<Said> {
  return act(f, async (c, v) => { await enterCount(c, v.id(), found(v)); if (v.text('do') === 'hand') { await handOver(c, v.id()); return 'Saved, and somebody has been asked to look at it and accept the differences.'; } return 'Saved.'; });
}
export async function accept(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    const r = await postCount(c, v.id());
    return r.changed ? `Finished. ${r.changed === 1 ? 'One difference' : `${r.changed} differences`}, ${money(Math.abs(r.value))} ${r.value < 0 ? 'written off' : r.value > 0 ? 'brought in' : 'in all'}.${r.skipped ? ` ${r.skipped} item${r.skipped === 1 ? ' wasn\'t' : 's weren\'t'} counted, and stay as they were.` : ''}` : 'Finished. Everything was as expected.';
  });
}
export async function aside(f: FormData): Promise<Said> { return act(f, async (c, v) => { await cancelCount(c, v.id()); return { go: '/stock', said: 'The count was put aside. Nothing was changed.' }; }); }
