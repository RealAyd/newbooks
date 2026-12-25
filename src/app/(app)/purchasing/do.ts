'use server';
import { act, linesFrom, type Said } from '@/server/act';
import { UserError, need } from '@/server/context';
import { BudgetCheck, checkBudget, closeOrder, createRequisition, decideRequisition, recordReceipt, withdraw } from '@/server/domain/purchasing';
import { suggestAccount } from '@/server/domain/coding';
import { unsent } from '@/server/domain/mail';
import { isId, me } from '@/server/session';
import { parseMoney } from '@/lib/money';

/** While someone types, so they know before they ask whether there is money for it. */
export async function budgetFor(departmentId: string, lines: { accountId: string; qty: string; unitPrice: string; taxCode: string }[]): Promise<BudgetCheck[]> {
  const c = await me();
  need(c, 'req.create');
  const real = lines.slice(0, 60).map((l) => ({ accountId: l.accountId, qty: Number(String(l.qty).replace(/,/g, '')), unitPrice: parseMoney(String(l.unitPrice)) ?? 0, taxCode: String(l.taxCode) })).filter((l) => isId(l.accountId) && l.qty > 0 && l.unitPrice > 0);
  return isId(departmentId) && real.length ? checkBudget(c, departmentId, real) : [];
}
export async function suggest(description: string, supplierId: string | null): Promise<{ accountId: string; why: string } | null> {
  const c = await me();
  if (c.role === 'supplier') return null;
  return suggestAccount(c, String(description).slice(0, 300), isId(supplierId) ? supplierId : null);
}
export async function ask(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    const r = await createRequisition(c, { title: v.need('title', 'What you need'), justification: v.text('justification'), neededBy: v.dayOr('needed'), departmentId: v.id('department', 'a department'), supplierId: v.id('supplier', 'a supplier'), receiverId: v.idOrNone('receiver'), lines: linesFrom(v.rows()) });
    return { go: `/purchasing/requisitions/${r.id}`, said: `${r.number} sent for approval.` };
  });
}
export async function decide(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    const yes = v.text('decision') === 'approve', r = await decideRequisition(c, v.id(), yes, v.text('comment'));
    if (!yes) return 'Declined. Your reason is on their list of work.';
    if (!r.poId) return 'Approved. It now needs one more approval.';
    const not = await unsent(c, 'purchase_order', [r.poId]);
    return `Approved. ${r.poNumber} has been raised${not ? `, but it hasn't been sent to the supplier. ${not.why}.` : ' and is on its way to the supplier.'}`;
  });
}
export async function takeBack(f: FormData): Promise<Said> {
  return act(f, async (c, v) => { await withdraw(c, v.id()); return 'Withdrawn. The budget it held is free again.'; });
}
export async function confirm(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    const lines = v.all('line').filter(isId).map((id) => { const t = v.text(`qty:${id}`), qty = t ? Number(t.replace(/,/g, '')) : 0; if (!Number.isFinite(qty) || qty < 0) throw new UserError('Enter how many arrived as a number.'); return { poLineId: id, qty }; });
    const r = await recordReceipt(c, v.id(), lines, v.day('date', 'The day it arrived'), v.text('note'));
    return `${r.number} recorded.${r.released.length ? ` ${r.released.length === 1 ? 'An invoice that was' : `${r.released.length} invoices that were`} on hold now ${r.released.length === 1 ? 'matches' : 'match'} and can be paid.` : ' The cost has been accrued.'}`;
  });
}
export async function close(f: FormData): Promise<Said> {
  return act(f, async (c, v) => { await closeOrder(c, v.id(), v.text('reason')); return 'Order closed. Any budget it still held is free again.'; });
}
