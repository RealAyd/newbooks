import type { Ctx } from '../context';
import { bankAccounts } from './banking';
import { formPaper, payslipPaper } from './pay-papers';
import { one } from '../core';
import { TAX, TaxCode, registered } from './tax-codes';
import { paper } from '@/lib/pdf';
import { Day, showDate } from '@/lib/dates';
import { lineTotal, money, qtyText, sum } from '@/lib/money';
import { linesOf } from '@/lib/words';
import { HOME, cash, inOwn, rateText } from '@/lib/currency';

const vatText = (c: string) => (c === 'S' ? '20%' : c === 'R' ? '5%' : c === 'Z' ? '0%' : TAX[c as TaxCode]?.label ?? c);
const us = (ctx: Ctx, on: Day = ctx.today) => ({ name: ctx.org.name, lines: linesOf(ctx.org.address, ctx.org.email, ctx.org.company_number && `Company number ${ctx.org.company_number}`, registered(ctx.org, on) && `VAT number ${ctx.org.vat_number}`) });

export interface File { name: string; data: Buffer }
/** The documents NewBooks sends out, drawn from the live record each time. */
export async function document(ctx: Ctx, type: 'ar_invoice' | 'po' | 'payment', id: string): Promise<File> {
  if (type === 'ar_invoice') {
    const i = await one(ctx, 'select i.*, c.name as customer, c.address, x.number as against from ar_invoices i join customers c on c.id = i.customer_id left join ar_invoices x on x.id = i.credits_invoice_id where i.org_id = $1 and i.id = $2', [ctx.org.id, id]);
    const ls = await ctx.db.q('select * from ar_invoice_lines where invoice_id = $1 order by line_no', [id]);
    const say = (n: number) => cash(n, i.currency), away = i.currency !== HOME, bank = (await bankAccounts(ctx)).find((b) => b.currency === i.currency && (b.iban || (b.sort_code && b.account_number))), credit = i.kind === 'credit_note', vat = !!i.vat || registered(ctx.org, i.invoice_date);
    // HMRC asks for the VAT at each rate, not just one total.
    const rates = [...new Set(ls.map((l) => l.tax_code as string))].map((c) => ({ c, net: sum(ls.filter((l) => l.tax_code === c), (l) => inOwn(l, 'net')), vat: sum(ls.filter((l) => l.tax_code === c), (l) => inOwn(l, 'vat')) }));
    const total = say(inOwn(i, 'gross')), where = !bank ? '' : bank.iban ? `IBAN ${bank.iban}${bank.bic ? `, BIC ${bank.bic}` : ''}` : `sort code ${bank.sort_code!.replace(/(\d\d)(?=\d)/g, '$1-')}, account ${bank.account_number}`;
    return { name: `${i.number}.pdf`, data: paper({
      title: credit ? 'Credit note' : vat ? 'VAT invoice' : 'Invoice', from: us(ctx, i.invoice_date), to: { name: i.customer, lines: linesOf(i.address) },
      meta: [[credit ? 'Credit note number' : 'Invoice number', i.number], ['Invoice date', showDate(i.invoice_date)], ...(credit ? [['Against invoice', i.against ?? ''] as [string, string]] : [['Due date', showDate(i.due_date)] as [string, string]]), ...(i.reference ? [['Your reference', i.reference] as [string, string]] : [])],
      columns: [{ label: 'Description', w: vat ? 245 : 295 }, { label: 'Quantity', w: 55, right: true }, { label: 'Unit price', w: 75, right: true }, ...(vat ? [{ label: 'VAT', w: 50, right: true }] : []), { label: vat ? 'Net' : 'Amount', w: 74, right: true }],
      rows: ls.map((l) => [l.description, qtyText(l.qty), say(inOwn(l, 'unit_price')), ...(vat ? [vatText(l.tax_code)] : []), say(inOwn(l, 'net'))]),
      totals: !vat ? [[credit ? 'Total credit' : 'Total due', total]] : [['Net total', say(inOwn(i, 'net'))], ...rates.filter((r) => r.vat).map((r): [string, string] => [`VAT at ${vatText(r.c)} on ${say(r.net)}`, say(r.vat)]), ...(i.vat ? [] : [['VAT', say(0)] as [string, string]]), [credit ? 'Total credit' : 'Total due', total],
        // HMRC wants the VAT in pounds on an invoice in another currency.
        ...(away && i.vat ? [[`VAT in pounds, at ${rateText(i.rate)} to £1`, money(i.vat)] as [string, string]] : [])],
      notes: [...(ls.some((l) => l.tax_code === 'F') ? ['Reverse charge: VAT on these services is accounted for by the customer.'] : []), ...(credit ? [] : [bank ? `Please pay ${bank.name === ctx.org.name ? '' : `${ctx.org.name}, `}${where}, and quote ${i.number}.` : `Please quote ${i.number} when you pay.`])],
    }) };
  }
  if (type === 'po') {
    const p = await one(ctx, 'select p.*, s.name as supplier, s.address, u.name as receiver from purchase_orders p join suppliers s on s.id = p.supplier_id left join users u on u.id = p.receiver_id where p.org_id = $1 and p.id = $2', [ctx.org.id, id]);
    const ls = await ctx.db.q('select * from po_lines where po_id = $1 order by line_no', [id]);
    return { name: `${p.number}.pdf`, data: paper({
      title: 'Purchase order', from: us(ctx), to: { name: p.supplier, lines: linesOf(p.address) }, meta: [['Order number', p.number], ['Order date', showDate(p.date)], ...(p.needed_by ? [['Needed by', showDate(p.needed_by)] as [string, string]] : [])],
      columns: [{ label: 'Description', w: 295 }, { label: 'Quantity', w: 55, right: true }, { label: 'Unit price', w: 75, right: true }, { label: 'Net', w: 74, right: true }],
      rows: ls.map((l) => [l.description, qtyText(l.qty), cash(inOwn(l, 'unit_price'), p.currency), cash(lineTotal(l.qty, inOwn(l, 'unit_price')), p.currency)]), totals: [['Total excluding VAT', cash(sum(ls, (l) => lineTotal(l.qty, inOwn(l, 'unit_price'))), p.currency)]],
      notes: [...(p.currency === HOME ? [] : [`Please invoice in ${p.currency}.`]), `Quote ${p.number} on your delivery note and invoice. Invoices without an order number take longer to pay.`, ...(p.receiver ? [`Deliver for the attention of ${p.receiver}.`] : [])],
    }) };
  }
  const p = await one(ctx, 'select p.*, s.name as supplier, s.address from payments p join suppliers s on s.id = p.supplier_id where p.org_id = $1 and p.id = $2', [ctx.org.id, id]);
  const its = await ctx.db.q('select a.amount, a.fx_amount, i.supplier_ref, i.invoice_date, i.kind from payment_allocations a join ap_invoices i on i.id = a.invoice_id where a.org_id = $1 and a.payment_id = $2 order by i.invoice_date, i.number', [ctx.org.id, id]);
  return { name: `Remittance ${p.number}.pdf`, data: paper({
    title: 'Remittance advice', from: us(ctx), to: { name: p.supplier, lines: linesOf(p.address) }, tint: [0.827, 0.922, 0.816],
    meta: [['Payment reference', p.number], ['Payment date', showDate(p.date)], ...(p.to_account ? [['To account ending', p.to_account.slice(-4)] as [string, string]] : [])],
    columns: [{ label: 'Your reference', w: 225 }, { label: 'Type', w: 100 }, { label: 'Date', w: 90 }, { label: 'Amount', w: 84, right: true }],
    rows: its.map((i) => [i.supplier_ref, i.kind === 'credit_note' ? 'Credit note' : 'Invoice', showDate(i.invoice_date), cash(inOwn(i, 'amount'), p.currency)]), totals: [['Total paid', cash(inOwn(p, 'amount'), p.currency)]],
  }) };
}
/** The file that goes with an outgoing message, if it has one. */
export async function attachmentFor(ctx: Ctx, m: { kind: string; entity_id: string | null }): Promise<File | null> {
  if (!m.entity_id) return null;
  if (m.kind === 'payslip_file') return payslipPaper(ctx, m.entity_id);
  if (m.kind === 'pay_form_file') return formPaper(ctx, m.entity_id);
  const type = ({ sales_invoice: 'ar_invoice', credit_note: 'ar_invoice', purchase_order: 'po', remittance: 'payment' } as const)[m.kind as 'remittance'];
  return type ? document(ctx, type, m.entity_id) : null;
}
