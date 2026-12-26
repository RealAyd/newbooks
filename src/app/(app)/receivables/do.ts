'use server';
import { type Fields, act, linesFrom, type Said } from '@/server/act';
import { type Ctx, UserError } from '@/server/context';
import { unsent } from '@/server/domain/mail';
import { onStatement } from '@/server/domain/banking';
import { allocate, chasedByHand, createSale, discardSale, issueSale, recordReceipt, saveCustomer, setSaleDispute, useCredit, writeOff } from '@/server/domain/receivables';
import { isId } from '@/server/session';
import { HOME, amountIn, cash } from '@/lib/currency';
import { upper } from '@/lib/words';

const posted = async (c: Ctx, id: string, credit: boolean): Promise<string> => { const not = await unsent(c, credit ? 'credit_note' : 'sales_invoice', [id]); return not ? `posted, but not sent. ${not.why}.` : 'posted and sent.'; };
export async function sell(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    const credit = v.text('kind') === 'credit_note', send = v.text('do') !== 'draft', currency = v.text('currency') || HOME;
    const r = await createSale(c, { kind: credit ? 'credit_note' : 'invoice', customerId: v.id('customer', 'a customer'), date: v.day('date', 'The date'), dueDate: v.dayOr('due'), reference: v.text('reference'), creditsInvoiceId: credit ? v.id('credits', 'the invoice this credits') : null, currency, rate: v.numberOr('rate', 'The exchange rate'), lines: linesFrom(v.rows(), true, currency) }, send);
    return { go: `/receivables/${r.id}`, said: send ? `${r.number} ${await posted(c, r.id, credit)}` : `${r.number} saved as a draft.` };
  });
}
export async function issue(f: FormData): Promise<Said> {
  return act(f, async (c, v) => { if (v.text('do') === 'discard') { await discardSale(c, v.id()); return { go: '/receivables', said: 'Draft discarded.' }; } await issueSale(c, v.id()); return upper(await posted(c, v.id(), v.text('kind') === 'credit_note')); });
}
export async function received(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    const currency = v.text('currency') || HOME, amount = v.money('amount', 'The amount', currency), invoice = v.idOrNone('invoice');
    const bank = v.id('bank', 'the bank account'), r = await recordReceipt(c, { customerId: v.id('customer', 'a customer'), date: v.day('date', 'The date it arrived'), amount, currency, banked: v.text('banked') ? v.money('banked', 'What reached the bank') : null, bankAccountId: bank, reference: v.text('reference'), allocate: invoice ? [{ invoiceId: invoice, amount: Math.min(amount, v.money('left', 'The balance', currency)) }] : 'auto' });
    const seen = (await onStatement(c, bank, r.journalId)) ? ' The line on the bank statement is matched to it.' : '';
    if (r.allocated < amount) return { go: `/receivables/receipts/${r.id}`, said: `${r.number} recorded. ${cash(amount - r.allocated, currency)} still needs matching to an invoice.${seen}` };
    return `${r.number} recorded and matched.${seen}`;
  });
}
const spread = (v: Fields) => v.all('invoice').filter(isId).map((id) => { const t = v.text(`amount:${id}`), n = t ? amountIn(t, v.text('currency') || HOME) : 0; if (n === null || n < 0) throw new UserError('Each amount should look like 1,250.00.'); return { invoiceId: id, amount: n }; });
export async function match(f: FormData): Promise<Said> { return act(f, async (c, v) => { await allocate(c, v.id(), spread(v)); return 'Matched. The invoices are up to date.'; }); }
export async function useNote(f: FormData): Promise<Said> { return act(f, async (c, v) => { await useCredit(c, v.id(), spread(v)); return 'Used. The invoices are up to date.'; }); }
export async function dispute(f: FormData): Promise<Said> { return act(f, async (c, v) => { const on = v.text('on') === 'yes'; await setSaleDispute(c, v.id(), on, v.text('reason')); return on ? 'Marked as in dispute. Reminders have stopped.' : 'Settled. Reminders will start again if it stays unpaid.'; }); }
export async function chased(f: FormData): Promise<Said> { return act(f, async (c, v) => { await chasedByHand(c, v.id(), v.text('how')); return 'Recorded against everything they owe that is late.'; }); }
export async function lose(f: FormData): Promise<Said> { return act(f, async (c, v) => { await writeOff(c, v.id(), v.text('reason')); return 'Written off to bad debts.'; }); }
export async function customer(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    const old = v.idOrNone('id'), id = await saveCustomer(c, { name: v.text('name'), email: v.text('email'), address: v.text('address'), termsDays: v.number('terms', 'Payment terms'), chase: v.yes('chase'), currency: v.text('currency') || HOME, abroad: v.maybe('abroad') }, old ?? undefined);
    return old ? 'Customer saved.' : { go: `/receivables/customers/${id}`, said: 'Customer added.' };
  });
}
