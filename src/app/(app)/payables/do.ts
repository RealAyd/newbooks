'use server';
import type { Taken } from '@/components/drop';
import { act, Fields, inWords, linesFrom, type Said } from '@/server/act';
import { UserError, need } from '@/server/context';
import { heard } from '@/server/core';
import type { InvoiceIn } from '@/server/domain/payables';
import { acceptDifference, approveRun, cancelRun, captureInvoice, decideInvoice, declineRun, finishRun, proposeRun, recodeInvoice, refuseBank, rejectInvoice, releaseRun, saveSupplier, setDispute, toggleRunItem, verifyBank } from '@/server/domain/payables';
import { enterChecked, setAside, unsent, upload } from '@/server/domain/mail';
import { followPayments, payAtBank, runFile, stopAtBank } from '@/server/domain/paying';
import { isId, me } from '@/server/session';
import { HOME, cash } from '@/lib/currency';
import { money } from '@/lib/money';

const landed = (r: { number: string; status: string }, credit = false) => `${r.number} entered. ${r.status === 'posted' && credit ? 'It comes off what they are paid next.' : r.status === 'posted' ? 'It matched its order and is ready to pay.' : r.status === 'on_hold' ? 'It is on hold until it matches its order.' : r.status === 'approval' ? 'It has gone to be approved, because there is no order.' : ''}`.trim();
export async function readFiles(f: FormData): Promise<{ error?: string; read?: Taken[] }> {
  const c = await me();
  try { return { read: (await upload(c, await new Fields(f).files())).map((r) => ({ name: r.name, said: r.said, tone: r.had ? 'quiet' : r.invoiceId ? 'good' : r.documentId ? 'hold' : 'bad', href: r.invoiceId ? `/payables/${r.invoiceId}` : r.documentId && `/documents/${r.documentId}` })) }; } catch (e) { return { error: inWords(e) }; }
}
const typed = (v: Fields, cur = v.text('currency') || HOME): Omit<InvoiceIn, 'documentId' | 'source'> => ({
  currency: cur, rate: v.numberOr('rate', 'The exchange rate'), vatInPounds: v.text('vatgbp') ? v.money('vatgbp', 'The VAT in pounds') : null,
  kind: v.text('kind') === 'credit_note' ? 'credit_note' : 'invoice', supplierId: v.id('supplier', 'a supplier'), supplierRef: v.text('ref'), invoiceDate: v.day('date', 'The invoice date'), dueDate: v.dayOr('due'),
  poNumber: v.maybe('po'), creditsRef: v.maybe('credits'), departmentId: v.idOrNone('department'), lines: linesFrom(v.rows(), false, cur).map((l) => ({ ...l, accountId: l.accountId || null })),
  vat: v.text('vat') ? v.money('vat', 'The VAT', cur) : null, gross: v.text('gross') ? v.money('gross', 'The total', cur) : null,
});
export async function enter(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    const doc = v.idOrNone('document'), r = doc ? await enterChecked(c, doc, typed(v)) : await captureInvoice(c, { ...typed(v), source: 'manual' });
    return { go: `/payables/${r.id}`, said: landed(r, v.text('kind') === 'credit_note') };
  });
}
export async function putAside(f: FormData): Promise<Said> { return act(f, async (c, v) => { await setAside(c, v.id(), v.text('why')); return { go: '/work', said: 'Set aside. The file is still on record.' }; }); }
export async function decide(f: FormData): Promise<Said> {
  return act(f, async (c, v) => { const yes = v.text('decision') === 'approve'; await decideInvoice(c, v.id(), yes, v.text('comment')); return yes ? 'Approved.' : 'Rejected. It won\'t be paid, and finance has a message ready to tell the supplier why.'; });
}
export async function accept(f: FormData): Promise<Said> {
  return act(f, async (c, v) => { await acceptDifference(c, v.id(), v.text('reason'), Object.fromEntries(v.all('extra').filter(isId).map((id) => [id, v.id(`account:${id}`, 'an account for the unordered item')]))); return 'Accepted. The invoice is ready to pay, and your reason is on record.'; });
}
const WRITTEN = ' A message to the supplier is ready for you to check.';
export async function dispute(f: FormData): Promise<Said> {
  return act(f, async (c, v) => { const on = v.text('on') === 'yes', tell = on && v.yes('tell'), left = await setDispute(c, v.id(), on, v.text('reason'), tell); return on ? `Marked as in dispute. ${left || 'It won\'t be paid until the dispute is settled.'}${tell ? WRITTEN : ''}` : 'The dispute is settled, and the invoice has been checked again.'; });
}
export async function reject(f: FormData): Promise<Said> { return act(f, async (c, v) => { const tell = v.yes('tell'); await rejectInvoice(c, v.id(), v.text('reason'), tell); return `Rejected. It won't be paid.${tell ? WRITTEN : ''}`; }); }
export async function recode(f: FormData): Promise<Said> {
  return act(f, async (c, v) => { await recodeInvoice(c, v.id(), v.all('line').filter(isId).map((id) => ({ id, accountId: v.id(`account:${id}`, 'an account'), departmentId: v.idOrNone(`department:${id}`), fundId: v.idOrNone(`fund:${id}`) }))); return 'Coding changed.'; });
}
export async function propose(f: FormData): Promise<Said> {
  return act(f, async (c, v) => { const r = await proposeRun(c, v.day('on', 'The payment date'), v.id('bank', 'the account to pay from'), v.dayOr('upto') ?? undefined, v.text('currency') || undefined); return { go: `/payables/runs/${r.id}`, said: `${r.number} proposes ${cash(r.total, r.currency)} across ${r.count} item${r.count === 1 ? '' : 's'}.` }; });
}
export async function toggle(f: FormData): Promise<Said> { return act(f, (c, v) => toggleRunItem(c, v.id('run'), v.id('item'), v.text('on') === 'yes', v.count('seen'))); }
export async function decideRun(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    if (v.text('do') === 'approve') { await approveRun(c, v.id()); return 'Approved. It can now be paid.'; }
    await declineRun(c, v.id(), v.text('comment'));
    return `Declined. The invoices can go into another run. ${await heard(c, v.id())}`;
  });
}
export async function release(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    const took = Object.fromEntries(v.all('payee').filter(isId).map((id) => [id, v.money(`took:${id}`, 'What the bank took')]));
    const some = v.text('some') === 'yes', r = await releaseRun(c, v.id(), took, { date: v.dayOr('date') ?? undefined, asOne: v.text('one') ? v.text('one') === 'yes' : undefined, went: v.yes('went'), suppliers: some ? v.all('supplier').filter(isId) : undefined }), n = r.payments.length, not = await unsent(c, 'remittance', r.payments);
    return `${cash(r.total, r.currency)} recorded as paid to ${n} supplier${n === 1 ? '' : 's'}${r.left ? `, with ${r.left} still to pay` : ''}. ${not ? `${not.ids.length < n ? 'Some remittance advice' : 'Remittance advice'} hasn't been sent. ${not.why}.` : 'Remittance advice is on its way.'}`;
  });
}
/** Sets one payment up at the bank, and takes the person there to agree it. */
export async function bankPay(f: FormData): Promise<Said> { return act(f, async (c, v) => ({ leave: await payAtBank(c, v.id(), v.id('supplier', 'a supplier'), v.count('seen')) })); }
export async function bankFile(f: FormData): Promise<Said> {
  return act(f, async (c, v) => { const { name, type, text, upload } = await runFile(c, v.id(), v.count('seen')); return { save: { name, type, text }, said: upload ? 'The file is in your downloads. Upload it at your bank once.' : 'The list is in your downloads.' }; });
}
export async function stopBank(f: FormData): Promise<Said> { return act(f, async (c, v) => (await stopAtBank(c, v.id())).said); }
export async function checkBank(f: FormData): Promise<Said> { return act(f, async (c, v) => { need(c, 'pay.prepare'); return (await followPayments(c, v.id())).join(' ') || 'Nothing is waiting at the bank.'; }); }
export async function finish(f: FormData): Promise<Said> { return act(f, async (c, v) => { const n = await finishRun(c, v.id(), v.count('seen')); return `Finished. ${n === 1 ? 'The supplier who wasn\'t paid' : `The ${n} suppliers who weren't paid`} can go into another run.`; }); }
export async function cancel(f: FormData): Promise<Said> { return act(f, async (c, v) => { await cancelRun(c, v.id(), v.count('seen')); return 'Cancelled. The invoices can go into another run.'; }); }
export async function supplier(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    const old = v.idOrNone('id'), terms = v.number('terms', 'Payment terms');
    const id = await saveSupplier(c, { name: v.text('name'), email: v.text('email'), address: v.text('address'), vatNumber: v.text('vat'), termsDays: terms, sortCode: v.text('sort'), accountNumber: v.text('account'), defaultAccountId: v.idOrNone('usual'), currency: v.text('currency') || HOME, abroad: v.maybe('abroad'), iban: v.text('iban'), bic: v.text('bic') }, old ?? undefined);
    if (old) return 'Supplier saved.';
    const back = v.idOrNone('document');
    return { go: back ? `/documents/${back}` : `/payables/suppliers/${id}`, said: 'Supplier added.' };
  });
}
export async function verify(f: FormData): Promise<Said> { return act(f, async (c, v) => { if (!v.yes('called')) throw new UserError('Tick the box once you have called the supplier on a number you already hold.'); await verifyBank(c, v.id(), v.text('how')); return 'Verified. This supplier can be paid.'; }); }
export async function refuse(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    const unchanged = v.text('kind') === 'unchanged';
    await refuseBank(c, v.id(), v.text('how'), unchanged);
    return unchanged ? 'Refused. Payments go to the details that were checked before. Whoever asked for the change may not be the supplier, so don\'t reply to them.' : 'Refused, and removed. Nothing can be paid until the right details are entered and checked.';
  });
}
