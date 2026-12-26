'use server';
import { act, type Said } from '@/server/act';
import { UserError } from '@/server/context';
import { bankAccounts, codeLine, forgetRule, importStatement, matchTo, readStatement, receiveAbroad, receiveLine, refundLine, unmatch, payLine } from '@/server/domain/banking';
import { undoPayment } from '@/server/domain/payables';
import { undoReceipt } from '@/server/domain/receivables';
import { isId } from '@/server/session';
import { textOf } from '@/lib/csv';
import { showDate } from '@/lib/dates';

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export async function bring(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    const bank = v.id('bank', 'the bank account'), [file] = await v.files('file');
    if (!file) throw new UserError('Choose the statement file from your bank.');
    const r = await importStatement(c, bank, readStatement(textOf(file.bytes), (await bankAccounts(c)).find((b) => b.id === bank)?.currency));
    const left = r.added - r.matched;
    // Days that the bank brings by itself aren't taken from a file as well.
    const fed = r.fed ? ` ${plural(r.fed, 'line was', 'lines were')} left out, because the bank brings ${showDate(r.since)} and later by itself.` : '';
    return { go: `/banking?account=${bank}`, said: r.added ? `${plural(r.added, 'line')} added and ${r.matched} matched.${left ? ` ${plural(left, 'line needs', 'lines need')} explaining.` : ''}${r.skipped ? ` ${r.skipped} were already here.` : ''}${fed}` : r.fed && !r.skipped ? `Nothing was added.${fed}` : `Every line in that file was already here.${fed}` };
  });
}
export async function toJournal(f: FormData): Promise<Said> { return act(f, async (c, v) => { await matchTo(c, v.id(), v.id('journal', 'an entry')); return 'Matched.'; }); }
export async function toPay(f: FormData): Promise<Said> { return act(f, async (c, v) => `Recorded as paid: ${await payLine(c, v.id(), v.need('way', 'What it paid'))}.`); }
export async function toCustomer(f: FormData): Promise<Said> { return act(f, async (c, v) => { await receiveLine(c, v.id(), v.id('customer', 'a customer')); return 'Recorded as money from this customer.'; }); }
/** Money given back. Whoever it was goes with the currency they are owed it in, because one customer can be owed two. */
export async function toRefund(f: FormData): Promise<Said> { return act(f, async (c, v) => { const [party = '', currency] = v.need('party', 'Who it was').split(' '); if (!isId(party)) throw new UserError('Choose who it was.'); return `Recorded as ${await refundLine(c, v.id(), party, currency)}.`; }); }
export async function toInvoice(f: FormData): Promise<Said> { return act(f, async (c, v) => { await receiveAbroad(c, v.id(), v.id('invoice', 'an invoice')); return 'Recorded, and the invoice is paid.'; }); }
export async function toAccount(f: FormData): Promise<Said> {
  return act(f, async (c, v) => { await codeLine(c, v.id(), { accountId: v.id('account', 'an account'), departmentId: v.idOrNone('department'), fundId: v.idOrNone('fund'), taxCode: v.text('tax') || 'O', other: v.text('other') ? v.money('other', 'What moved at the other account') : null, remember: v.yes('always') ? v.need('words', 'The words to look for') : undefined }); return 'Posted and matched.'; });
}
export async function undoMatch(f: FormData): Promise<Said> { return act(f, async (c, v) => { await unmatch(c, v.id(), v.text('reason')); return 'Undone. The line is back with the ones to explain.'; }); }
export async function dropRule(f: FormData): Promise<Said> { return act(f, async (c, v) => { await forgetRule(c, v.id()); return 'Rule removed.'; }); }
export async function undoReceived(f: FormData): Promise<Said> { return act(f, async (c, v) => { await undoReceipt(c, v.id(), { reason: v.text('reason'), returned: v.text('kind') === 'returned', date: v.dayOr('date') }); return 'Undone. The invoices it paid are owed again.'; }); }
export async function undoPaid(f: FormData): Promise<Said> {
  return act(f, async (c, v) => { const returned = v.text('kind') === 'returned'; await undoPayment(c, v.id(), { reason: v.text('reason'), returned, date: v.day('date', 'The date') }); return returned ? 'Undone. Check the supplier\'s bank details before paying again.' : 'Undone. The invoices can go into another run.'; });
}
