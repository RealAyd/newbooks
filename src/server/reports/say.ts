import type { Ctx } from '../context';
import { MOST, type Params, type Report, type Result, type Value } from './types';
import { MONTHS, showDate } from '@/lib/dates';
import { money, sum } from '@/lib/money';

const n = (v: Value | undefined) => Number(v ?? 0), m = (v: Value | undefined) => money(n(v));
const count = (k: number, one: string, many = `${one}s`) => `${k.toLocaleString('en-GB')} ${k === 1 ? one : many}`;
/** The same for a list that may have been cut off. */
const least = (k: number, one: string, many?: string) => `${k >= MOST ? 'At least ' : ''}${count(k, one, many)}`;
const are = (k: number) => (k === 1 ? 'is' : 'are'), were = (k: number) => (k === 1 ? 'was' : 'were');
/** How many there are, and how many of them still need somebody. */
const still = (all: string, k: number, w: number, what: string) => `${all}, ${!w ? `${k === 1 ? 'not' : 'none'} ${what}` : w === k ? `${k === 1 ? '' : 'all '}${what}` : `of which ${w} ${are(w)} ${what}`}`;

/**
 * One sentence that answers the question behind a report, for the reports that don't write their own. Nobody
 * should have to read a table to learn that it is empty, or which row matters.
 */
export function sentence(ctx: Ctx, r: Report, p: Params, x: Result): string | undefined {
  const rows = x.rows.map((w) => w.cells), k = rows.length, t = x.total ?? {}, none = !k, [a] = rows;
  switch (r.id) {
    case 'trial-balance': return `Debits and credits are both ${m(t.debit)}`;
    case 'department-costs': { const over = rows.filter((c) => n(c.diff) < 0); return none ? 'Nothing was spent' : over.length === 1 ? `${over[0].name} spent more than budgeted` : over.length ? `${count(over.length, 'department')} spent more than budgeted, most of all ${[...over].sort((c, d) => n(c.diff) - n(d.diff))[0].name}` : 'Every department kept to its budget'; }
    case 'control-accounts': { const off = rows.filter((c) => n(c.difference)); return off.length ? `${count(off.length, 'balance')} ${off.length === 1 ? 'does' : 'do'} not agree with the detail behind ${off.length === 1 ? 'it' : 'them'}` : 'Every balance agrees with the detail behind it'; }
    case 'journals': return none ? 'No entries were posted' : `${least(k, 'entry', 'entries')} ${were(k)} posted`;
    case 'requests-waiting': return none ? 'No requests are waiting for a decision' : `${count(k, 'request')} worth ${m(t.value)} ${are(k)} waiting for a decision`;
    case 'open-orders': return none ? 'No orders are open' : `${count(k, 'order')} ${are(k)} open, with ${m(t.left)} still to arrive`;
    case 'receipts-outstanding': return none ? 'No deliveries are waiting to be confirmed' : `${count(k, 'delivery', 'deliveries')} ${are(k)} waiting to be confirmed, holding up ${m(t.held)} of invoices`;
    case 'waiting-for-receipt': return none ? 'No invoice is held up by an unconfirmed delivery' : k === 1 ? `${a.supplier_ref} from ${a.supplier}, for ${m(a.gross)}, is waiting for ${a.receiver ?? 'someone'} to confirm the delivery` : `${count(k, 'invoice')} worth ${m(t.gross)} ${are(k)} waiting for a delivery to be confirmed`;
    case 'grni': return none ? 'Everything received has been invoiced' : `${m(t.value)} of goods and services have arrived without an invoice being matched`;
    case 'spend-by-supplier': return none ? 'Nothing was bought' : k === 1 ? `Everything came from ${a.name}, for ${m(t.net)}` : `${count(k, 'supplier')} billed ${m(t.net)}. The largest was ${a.name}, with ${n(a.share).toFixed(0)}%`;
    case 'spend-without-order': return none ? 'Every invoice had an order or a contract behind it' : `${count(k, 'invoice')} worth ${m(t.net)} had no order or contract`;
    case 'aged-creditors': case 'aged-debtors': { const late = n(t.b1) + n(t.b2) + n(t.b3) + n(t.b4), who = r.id === 'aged-debtors' ? 'Customers owe' : 'Suppliers are owed'; return none ? (r.id === 'aged-debtors' ? 'No customer owes anything' : 'Nothing is owed to suppliers') : `${who} ${m(t.total)}, and ${late ? `${money(late)} of it is late` : 'none of it is late'}`; }
    case 'supplier-account': case 'customer-account': return undefined;
    case 'invoices-on-hold': return none ? 'No invoices are being held' : `${count(k, 'invoice')} worth ${m(t.amount)} ${are(k)} waiting for someone. ${a.supplier_ref} from ${a.supplier} has waited longest, ${count(n(a.days), 'day')}`;
    case 'payments-made': return none ? 'No suppliers were paid' : `${count(k, 'payment')} came to ${m(t.amount)}`;
    case 'possible-duplicates': return none ? 'Nothing looks like a duplicate' : `${count(k, 'pair')} of invoices ${k === 1 ? 'looks' : 'look'} alike`;
    case 'bank-detail-changes': { const open = [...new Set(rows.filter((c) => c.now === 'Payments stopped').map((c) => c.supplier))]; return none ? 'No bank details were added or changed' : open.length ? `Payments to ${open[0]}${open.length > 1 ? ` and ${count(open.length - 1, 'other')}` : ''} are stopped until ${open.length > 1 ? 'their' : 'its'} bank details are verified` : 'All the bank details in use have been checked with the supplier'; }
    case 'sales-by-customer': return none ? 'Nothing was invoiced' : k === 1 ? `Everything was invoiced to ${a.name}, for ${m(t.net)}` : `${count(k, 'customer')} were invoiced ${m(t.net)}. The largest was ${a.name}, with ${n(a.share).toFixed(0)}%`;
    case 'customer-payment-days': { const s = rows.filter((c) => n(c.over) > 0).sort((c, d) => n(d.over) - n(c.over)); return none ? 'No invoices were paid in these dates' : s.length === 1 ? `${s[0].name} usually pays late, by ${count(n(s[0].over), 'day')}` : s.length ? `${count(s.length, 'customer')} usually pay late. The slowest is ${s[0].name}, ${count(n(s[0].over), 'day')} over terms` : 'Customers usually pay on time'; }
    case 'chasing': return none ? 'No invoices need chasing' : `${count(k, 'invoice')} worth ${m(t.left)} ${are(k)} late. The oldest is ${a.number} from ${a.customer}, ${count(n(a.late), 'day')} late`;
    case 'disputed-sales': return none ? 'No customer is disputing an invoice' : `${count(k, 'invoice')} worth ${m(t.left)} ${are(k)} in dispute`;
    case 'bank-reconciliation': return undefined;
    case 'unmatched-bank': return none ? 'Every bank line is matched' : `${count(k, 'bank line')} ${are(k)} waiting to be matched`;
    case 'budget-position': { const over = rows.filter((c) => n(c.available) < 0); return none ? 'No budget has been set' : `${m(t.available)} is left to spend this year${over.length ? `. ${count(over.length, 'budget')} ${are(over.length)} overspent${over.length === 1 ? ':' : ', most of all'} ${[...over].sort((c, d) => n(c.available) - n(d.available)).map((c) => `${c.name} in ${c.department}, by ${money(-n(c.available))}`)[0]}` : ' and no budget is overspent'}`; }
    case 'budget-transfers': return none ? 'No budget has been moved' : still(count(k, 'transfer'), k, rows.filter((c) => c.status === 'Waiting').length, 'waiting for a decision');
    case 'contract-register': { const next = rows.filter((c) => c.notice && String(c.notice) >= ctx.today).sort((c, d) => String(c.notice).localeCompare(String(d.notice)))[0]; return none ? 'No contracts are running' : `${count(k, 'contract')} ${k === 1 ? 'costs' : 'cost'} ${m(t.annual_value)} a year${next ? `. The next notice date is ${showDate(String(next.notice))}, for ${next.title}` : ''}`; }
    case 'unused-licences': return none ? 'No unused licences were found' : `Licences nobody uses cost ${m(t.cost)} a year`;
    case 'asset-register': return none ? 'No assets are recorded' : `${count(k, 'asset')} with a book value of ${m(t.book)}`;
    case 'assets-to-verify': return none ? 'Every asset has been seen in the last year' : `${count(k, 'asset')} ${k === 1 ? 'hasn\'t' : 'haven\'t'} been seen in the last year`;
    case 'fund-statement': { const held = sum(rows.filter((c) => c.kind === 'Restricted'), (c) => n(c.balance)); return none ? 'No funds are recorded' : `${money(held)} is held for restricted purposes`; }
    case 'bursaries': return none ? 'No bursaries have been assessed' : `${n(t.given) ? `${m(t.given)} has` : 'Nothing has'} been awarded. ${still(count(k, 'assessment'), k, rows.filter((c) => c.status === 'Waiting for approval').length, 'waiting for approval')}`;
    case 'manual-journals': return none ? 'No journals were entered by hand' : still(`${count(k, 'journal')} entered by hand`, k, rows.filter((c) => c.status === 'Waiting for approval').length, 'waiting for approval');
    case 'audit-requests': { const w = rows.filter((c) => c.status === 'Open').length; return none ? 'The auditors haven\'t asked for anything' : w ? `${count(w, 'request')} ${are(w)} waiting for an answer` : 'Every request has been answered'; }
    case 'access': return `${count(rows.filter((c) => c.access === 'Active').length, 'person', 'people')} can sign in`;
    case 'approvals': return none ? 'Nothing was approved in these dates' : `${least(k, 'approval')} ${were(k)} recorded`;
    case 'audit-trail': return none ? 'Nothing was recorded in these dates' : `${least(k, 'action')} ${were(k)} recorded`;
    case 'vat-transactions': return none ? 'No VAT was recorded in these dates' : `${count(k, 'entry', 'entries')} ${k === 1 ? 'makes' : 'make'} up the return`;
    case 'profit-by-month': {
      const full = (m: string) => MONTHS.find((x) => x.startsWith(m)) ?? m;
      const last = x.rows.filter((w) => w.style === 'total').at(-1)?.cells, months = x.cols.filter((c) => c.key !== 'name' && c.key !== 'total').map((c) => ({ month: c.label, v: n(last?.[c.key]) })).sort((c, d) => d.v - c.v);
      return !last || months.length < 2 ? undefined : `${full(months[0].month)} was the best month, at ${money(months[0].v)}, and ${full(months.at(-1)!.month)} the weakest, at ${money(months.at(-1)!.v)}`;
    }
    default: return none ? 'There is nothing to show for these dates' : undefined;
  }
}
