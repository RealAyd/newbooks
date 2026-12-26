'use server';
import { act, linesFrom, type Fields, type Said } from '@/server/act';
import { LookAgain, UserError, need } from '@/server/context';
import { heard } from '@/server/core';
import { BudgetCheck, checkBudget, closeOrder, correctReceipt, createRequisition, decideRequisition, moreToCome, noMoreToCome, recordReceipt, withdraw } from '@/server/domain/purchasing';
import { suggestAccount } from '@/server/domain/coding';
import { addQuote, askForQuotes, goWithout, noQuote, removeQuote } from '@/server/domain/quotes';
import { unsent } from '@/server/domain/mail';
import { isId, me } from '@/server/session';
import { rateFor } from '@/server/domain/currencies';
import { HOME, amountIn, toPounds } from '@/lib/currency';
import { money } from '@/lib/money';
import { listed } from '@/lib/words';

const inPounds = (n: number, rate: number | undefined) => (rate ? toPounds(n, rate) : n);
/** While someone types, so they know before they ask whether there is money for it. */
export async function budgetFor(departmentId: string, lines: { accountId: string; qty: string; unitPrice: string; taxCode: string }[], currency: string = HOME): Promise<BudgetCheck[]> {
  const c = await me();
  need(c, 'req.create');
  const r = currency === HOME ? null : await rateFor(c, String(currency), c.today);
  if (currency !== HOME && !r) return [];
  const real = lines.slice(0, 60).map((l) => ({ accountId: l.accountId, qty: Number(String(l.qty).replace(/,/g, '')), unitPrice: inPounds(amountIn(String(l.unitPrice), currency) ?? 0, r?.rate), taxCode: String(l.taxCode) })).filter((l) => isId(l.accountId) && l.qty > 0 && l.unitPrice > 0);
  return isId(departmentId) && real.length ? checkBudget(c, departmentId, real) : [];
}
export async function suggest(description: string, supplierId: string | null): Promise<{ accountId: string; why: string } | null> {
  const c = await me();
  if (c.role === 'supplier') return null;
  return suggestAccount(c, String(description).slice(0, 300), isId(supplierId) ? supplierId : null);
}
export async function ask(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    const r = await createRequisition(c, { title: v.need('title', 'What you need'), justification: v.text('justification'), neededBy: v.dayOr('needed'), departmentId: v.id('department', 'a department'), supplierId: v.id('supplier', 'a supplier'), receiverId: v.idOrNone('receiver'), currency: v.text('currency') || HOME, lines: linesFrom(v.rows(), true, v.text('currency') || HOME), replaces: v.idOrNone('replaces') });
    return { go: `/purchasing/requisitions/${r.id}${r.short ? '#quotes' : ''}`, said: r.short ? `${r.number} saved. It needs ${toGo(r.short)} before it goes for approval.` : `${r.number} sent for approval.` };
  });
}
const toGo = (n: number): string => (n === 1 ? 'one more quote' : `${n} more quotes`);
export async function addAQuote(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    const [file] = await v.files(), r = await addQuote(c, v.id(), { company: v.text('company'), net: v.text('net') ? v.money('net', 'Their price') : null, taxCode: v.text('tax') || undefined, note: v.text('note'), file });
    return `${r.company}'s price of ${money(r.price)} added.${r.ready ? ' It has gone for approval.' : r.quotes.short && !r.quotes.reason ? ` It needs ${toGo(r.quotes.short)}.` : ''}`;
  });
}
export async function askSuppliers(f: FormData): Promise<Said> {
  return act(f, async (c, v) => `Asked ${listed(await askForQuotes(c, v.id(), v.all('who').filter(isId), v.dayOr('by'), v.text('extra')))}.`);
}
export async function noPrice(f: FormData): Promise<Said> {
  return act(f, async (c, v) => `Noted that ${await noQuote(c, v.id())} won't be giving a price.`);
}
export async function dropQuote(f: FormData): Promise<Said> {
  return act(f, async (c, v) => `${await removeQuote(c, v.id())} removed.`);
}
export async function goAhead(f: FormData): Promise<Said> {
  return act(f, async (c, v) => { await goWithout(c, v.id(), v.text('reason')); return 'Sent for approval, with your reason.'; });
}
export async function decide(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    const yes = v.text('decision') === 'approve', r = await decideRequisition(c, v.id(), yes, v.text('comment'));
    if (!yes) return `Declined. ${await heard(c, v.id())}`;
    if (!r.poId) return 'Approved. It now needs one more approval.';
    const not = await unsent(c, 'purchase_order', [r.poId]);
    return `Approved. ${r.poNumber} has been raised${not ? `, but it hasn't been sent to the supplier. ${not.why}.` : ' and is on its way to the supplier.'}`;
  });
}
export async function takeBack(f: FormData): Promise<Said> {
  return act(f, async (c, v) => { await withdraw(c, v.id()); return 'Withdrawn. The budget it held is free again.'; });
}
const counted = (v: Fields, what: string) => v.all('line').filter(isId).map((id) => { const t = v.text(`qty:${id}`), qty = t ? Number(t.replace(/,/g, '')) : 0; if (!Number.isFinite(qty) || qty < 0) throw new UserError(`Enter how many ${what} as a number.`); return { poLineId: id, qty }; });
export async function confirm(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    const r = await recordReceipt(c, v.id(), counted(v, 'arrived'), v.day('date', 'The day it arrived'), v.text('note'));
    return `${r.number} recorded.${r.released.length ? ` ${r.released.length === 1 ? 'An invoice that was' : `${r.released.length} invoices that were`} on hold now ${r.released.length === 1 ? 'matches' : 'match'} and can be paid.` : ' The cost has been accrued.'}`;
  });
}
export async function correct(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    const what = v.text('what');
    if (what !== 'count' && what !== 'back') throw new UserError('Say whether they were never here or went back.');
    const r = await correctReceipt(c, v.id(), counted(v, 'to take off'), { why: v.text('why'), sentBack: what === 'back' ? v.day('went', 'The day they went back') : null }), held = r.stopped;
    return `${r.number} recorded: ${r.said}.${held.length ? ` ${listed(held)} can't be paid until the supplier sends a credit note or the rest.` : ''}`;
  });
}
export async function close(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    const id = v.id(), coming = v.text('coming');
    // The question is only on the page when something is waiting, and something can have come since it was opened.
    if (coming !== 'yes' && coming !== 'no' && (await moreToCome(c, id)).length) throw new LookAgain('Something on this order is waiting for a bill or a credit note. Say whether one is still to come.');
    await closeOrder(c, id, v.text('reason'), { noMore: coming === 'no' });
    return `Order closed. Any budget it still held is free again.${coming === 'yes' ? ' What came stays in the accounts until the bill is here.' : ''}`;
  });
}
export async function noMore(f: FormData): Promise<Said> {
  return act(f, async (c, v) => { await noMoreToCome(c, v.id(), v.text('how')); return 'Noted. Nothing is kept in the accounts for it any more.'; });
}
