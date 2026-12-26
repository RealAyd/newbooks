import { SaleForm } from '@/components/sale-form';
import { Go, Page } from '@/components/ui';
import { accountsFor, customerList, departmentList, fundList, stockList } from '@/server/choices';
import { one } from '@/server/core';
import { Query, found, isId, query, screen } from '@/server/session';
import { money } from '@/lib/money';

export default async function NewSale({ searchParams }: { searchParams: Query }) {
  const c = await screen('ar.process', 'receivables'), q = await query(searchParams), against = isId(q.credits) ? await found(one(c, "select id, number, customer_id, gross from ar_invoices where org_id = $1 and id = $2 and kind = 'invoice' and status <> 'draft'", [c.org.id, q.credits])) : null;
  const items = await stockList(c, 'selling');
  const [customers, accounts, departments, funds, terms, lines] = await Promise.all([customerList(c), accountsFor(c, 'selling'), departmentList(c), fundList(c), c.db.q<{ id: string; terms_days: number }>('select id, terms_days from customers where org_id = $1', [c.org.id]), against ? c.db.q('select * from ar_invoice_lines where org_id = $1 and invoice_id = $2 order by line_no', [c.org.id, against.id]) : []]);
  return <Page title={against ? `Credit ${against.number}` : 'New sales invoice'} back={against ? { href: `/receivables/${against.id}`, label: against.number } : { href: '/receivables', label: 'Sales invoices' }} lead={against ? `The invoice was for ${money(against.gross)}. Change the lines to what you are crediting.` : 'It is posted to the ledger and emailed to the customer when you send it.'}>
    {customers.length ? <SaleForm customers={customers} accounts={accounts} departments={departments} funds={funds} today={c.today} terms={Object.fromEntries(terms.map((t) => [t.id, t.terms_days]))} noVat={!c.org.vat_number && lines.every((l) => l.tax_code === 'O' || l.tax_code === 'E')} customer={against?.customer_id ?? (isId(q.customer) ? q.customer : '')} credits={against ? { id: against.id, number: against.number } : undefined} items={items}
      lines={against ? lines.map((l) => ({ description: l.description, qty: String(l.qty), unitPrice: money(l.unit_price, { symbol: false }), taxCode: l.tax_code, accountId: l.account_id, departmentId: l.department_id ?? '', fundId: l.fund_id ?? '', itemId: l.item_id ?? '' })) : undefined} />
      : <p className="empty">Add a customer first. <Go href="/receivables/customers/new">Add a customer</Go></p>}
  </Page>;
}
