import { RequestForm } from '@/components/request-form';
import { Note, Page } from '@/components/ui';
import { hasModule } from '@/server/context';
import { accountsFor, departmentList, fundList, people, stockList, supplierList, trade } from '@/server/choices';
import { rateFor } from '@/server/domain/currencies';
import { mayOpen } from '@/server/domain/purchasing';
import { quoteRule, quotesFor } from '@/server/domain/quotes';
import { reclaims } from '@/server/domain/tax-codes';
import { toAsk } from '@/server/domain/stock';
import { Query, isId, query, screen } from '@/server/session';
import { HOME, fromPounds, inOwn } from '@/lib/currency';
import { money } from '@/lib/money';
import { full } from '@/lib/words';

export default async function NewRequest({ searchParams }: { searchParams: Query }) {
  const c = await screen('req.create', 'purchasing'), q = await query(searchParams), again = isId(q.again) && await mayOpen(c, 'requisition', q.again) ? q.again : null;
  const [abroad, departments, suppliers, colleagues, accounts, funds, items] = await Promise.all([trade(c, 'buying'), departmentList(c), supplierList(c), people(c), accountsFor(c, 'buying'), fundList(c), stockList(c, 'buying')]);
  const [old] = again ? await c.db.q("select number, title, status, justification, needed_by, supplier_id, department_id, receiver_id, requester_id, currency, (select a.comment from approvals a where a.org_id = r.org_id and a.entity_type = 'requisition' and a.entity_id = r.id and a.status = 'rejected' limit 1) as declined from requisitions r where org_id = $1 and id = $2", [c.org.id, again]) : [], lines = again ? await c.db.q('select * from requisition_lines where org_id = $1 and requisition_id = $2 order by line_no', [c.org.id, again]) : [];
  // Coming from the stock page, the request starts with every item of one supplier's that has run low.
  const low = !again && q.stock && items.length ? (await toAsk(c)).find((g) => (g.supplierId ?? 'none') === q.stock) : undefined;
  // An item's price is kept in pounds. A supplier who charges in another currency is asked in theirs, and the price is left empty when there is no rate.
  const theirs = (low?.supplierId && abroad?.usual[low.supplierId]?.currency) || HOME, at = theirs === HOME ? null : await rateFor(c, theirs, c.today), asks = (p: number) => (theirs === HOME ? price(p) : at ? price(fromPounds(p, at.rate)) : '');
  // Buying from one of the others means asking again, so whoever approves it sees who it is really for. A price for several lines is theirs to share out.
  const mine = old?.requester_id === c.userId, quote = mine && isId(q.quote) ? (await quotesFor(c, again!)).rows.find((x) => x.id === q.quote && x.price !== null && x.supplierId && !x.chosen) : undefined, [row] = quote ? await c.db.q('select net from quotes where org_id = $1 and id = $2', [c.org.id, quote.id]) : [];
  const each = row && lines.length === 1 && Number.isInteger(row.net / lines[0].qty) ? row.net / lines[0].qty : null, price = (p: number) => (p / 100).toFixed(2);
  return <Page title={quote ? `Buy from ${quote.company}` : 'Ask for something'} back={{ href: '/purchasing/requisitions', label: 'Requests' }} lead="Say what you need. NewBooks suggests the account, checks the budget and sends it to the right person.">
    {mine && ['submitted', 'rejected', 'cancelled'].includes(old.status) && <Note tone={old.status === 'rejected' ? 'bad' : 'plain'}>{old.declined && <p>{`It was turned down: ${full(old.declined)}`}</p>}<p>{`This replaces ${old.number}${old.status === 'submitted' ? ', which is withdrawn when you send this' : ''}. Any quotes and papers for it come too.${quote && each === null ? ` ${quote.company} asked for ${money(row.net)} before VAT, so enter their price on the lines.` : ''}`}</p></Note>}
    {suppliers.length ? <RequestForm trade={abroad} today={c.today} departments={departments} suppliers={suppliers} people={colleagues} accounts={accounts} funds={funds} department={old?.department_id ?? c.departmentId ?? (departments.length === 1 ? departments[0].id : '')} me={c.userId!} budgets={hasModule(c.org, 'budgeting')} kept={!reclaims(c.org, c.today)} rule={quoteRule(c.org)} items={items}
      start={low ? { title: `More stock${low.supplier ? ` from ${low.supplier}` : ''}`, supplier: low.supplierId ?? '', justification: `Running low: ${low.lines.map((l) => l.description).join(', ')}.`, needed: null, receiver: null, quotes: 1, lines: low.lines.map((l) => ({ description: l.description, qty: String(l.qty), unitPrice: asks(l.unitPrice), taxCode: l.taxCode, accountId: '', fundId: '', itemId: l.itemId })) } : old && { title: old.title, supplier: quote?.supplierId ?? old.supplier_id, justification: old.justification, needed: old.needed_by, receiver: old.receiver_id, replaces: mine ? again! : undefined, currency: quote ? undefined : old.currency, quotes: mine ? (await quotesFor(c, again!)).has : 1, lines: lines.map((l) => ({ description: l.description, qty: String(l.qty), unitPrice: quote ? (each === null ? '' : price(each)) : price(inOwn(l, 'unit_price')), taxCode: l.tax_code, accountId: l.item_id ? '' : l.account_id, fundId: l.fund_id ?? '', itemId: l.item_id ?? '' })) }} /> : <p className="empty">There are no suppliers to buy from yet. Finance can add them under Suppliers.</p>}
  </Page>;
}
