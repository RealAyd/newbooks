'use server';
import { act, type Said } from '@/server/act';
import type { Fields } from '@/server/act';
import { type AssetIn, addAsset, correctAsset, disposeAsset, notOnRegister, outOfStep, verifyAsset } from '@/server/domain/assets';

const entered = (v: Fields): AssetIn => ({ name: v.text('name'), serial: v.text('serial'), location: v.text('location'), departmentId: v.idOrNone('department'), costAccountId: v.id('account', 'the account its cost is in'), acquired: v.day('acquired', 'The date it was bought'), cost: v.money('cost', 'The cost'), residual: v.moneyOr('residual', 'What it is worth at the end', 0), lifeMonths: Math.round(v.number('years', 'Its useful life') * 12), invoiceId: v.idOrNone('invoice'), accumulated: v.moneyOr('accumulated', 'Depreciation so far', 0) });
export async function add(f: FormData): Promise<Said> {
  return act(f, async (c, v) => { const id = await addAsset(c, entered(v)); return { go: `/assets/${id}`, said: `Added. Depreciation starts with the month it was bought.${await outOfStep(c, id)}` }; });
}
export async function correct(f: FormData): Promise<Said> { return act(f, async (c, v) => { await correctAsset(c, v.id(), entered(v), v.text('why')); return `Put right.${await outOfStep(c, v.id())}`; }); }
export async function noNew(f: FormData): Promise<Said> {
  return act(f, async (c, v) => { const assetId = v.idOrNone('asset'); await notOnRegister(c, v.id('invoice'), assetId ? { assetId } : { why: v.text('why') }); return { go: assetId ? `/assets/${assetId}` : '/assets', said: assetId ? 'The bill is on its record now.' : 'Nothing more will be asked about that bill.' }; });
}
export async function seen(f: FormData): Promise<Said> { return act(f, async (c, v) => { await verifyAsset(c, v.id(), v.text('location')); return 'Marked as seen today.'; }); }
export async function dispose(f: FormData): Promise<Said> { return act(f, async (c, v) => { await disposeAsset(c, v.id(), v.day('date', 'The date'), v.moneyOr('proceeds', 'What it was sold for', 0), v.idOrNone('bank'), v.text('why'), v.text('tax') || 'O'); return 'Taken off the register and posted to the ledger.'; }); }
