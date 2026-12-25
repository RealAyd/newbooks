'use server';
import { act, linesFrom, type Said } from '@/server/act';
import { UserError } from '@/server/context';
import { allocate, createSale, discardSale, issueSale, recordReceipt, saveCustomer, setSaleDispute, writeOff } from '@/server/domain/receivables';
import { isId } from '@/server/session';
import { money, parseMoney } from '@/lib/money';

export async function sell(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    const credit = v.text('kind') === 'credit_note', send = v.text('do') !== 'draft';
    const r = await createSale(c, { kind: credit ? 'credit_note' : 'invoice', customerId: v.id('customer', 'a customer'), date: v.day('date', 'The date'), dueDate: v.dayOr('due'), reference: v.text('reference'), creditsInvoiceId: credit ? v.id('credits', 'the invoice this credits') : null, lines: linesFrom(v.rows()) }, send);
    return { go: `/receivables/${r.id}`, said: send ? `${r.number} posted and sent.` : `${r.number} saved as a draft.` };
  });
}
export async function issue(f: FormData): Promise<Said> {
  return act(f, async (c, v) => { if (v.text('do') === 'discard') { await discardSale(c, v.id()); return { go: '/receivables', said: 'Draft discarded.' }; } await issueSale(c, v.id()); return 'Posted and sent.'; });
}
export async function received(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    const amount = v.money('amount', 'The amount'), invoice = v.idOrNone('invoice');
    const r = await recordReceipt(c, { customerId: v.id('customer', 'a customer'), date: v.day('date', 'The date it arrived'), amount, bankAccountId: v.id('bank', 'the bank account'), reference: v.text('reference'), allocate: invoice ? [{ invoiceId: invoice, amount: Math.min(amount, v.money('left', 'The balance')) }] : 'auto' });
    if (r.allocated < amount) return { go: `/receivables/receipts/${r.id}`, said: `${r.number} recorded. ${money(amount - r.allocated)} still needs matching to an invoice.` };
    return `${r.number} recorded and matched.`;
  });
}
export async function match(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    const parts = v.all('invoice').filter(isId).map((id) => { const t = v.text(`amount:${id}`), n = t ? parseMoney(t) : 0; if (n === null || n < 0) throw new UserError('Each amount should look like 1,250.00.'); return { invoiceId: id, amount: n }; });
    await allocate(c, v.id(), parts);
    return 'Matched. The invoices are up to date.';
  });
}
export async function dispute(f: FormData): Promise<Said> { return act(f, async (c, v) => { const on = v.text('on') === 'yes'; await setSaleDispute(c, v.id(), on, v.text('reason')); return on ? 'Marked as in dispute. Reminders have stopped.' : 'Settled. Reminders will start again if it stays unpaid.'; }); }
export async function lose(f: FormData): Promise<Said> { return act(f, async (c, v) => { await writeOff(c, v.id(), v.text('reason')); return 'Written off to bad debts.'; }); }
export async function customer(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    const old = v.idOrNone('id'), id = await saveCustomer(c, { name: v.text('name'), email: v.text('email'), address: v.text('address'), termsDays: v.number('terms', 'Payment terms'), chase: v.yes('chase') }, old ?? undefined);
    return old ? 'Customer saved.' : { go: `/receivables/customers/${id}`, said: 'Customer added.' };
  });
}
