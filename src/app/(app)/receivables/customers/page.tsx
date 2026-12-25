import { More, limitOf } from '@/components/list';
import { Table } from '@/components/table';
import { Go, Page, Tell } from '@/components/ui';
import { allowed } from '@/server/context';
import { openSales } from '@/server/domain/receivables';
import { Query, query, screen } from '@/server/session';
import { addDays } from '@/lib/dates';
import { money, sum } from '@/lib/money';

const PATH = '/receivables/customers';
export default async function Customers({ searchParams }: { searchParams: Query }) {
  const c = await screen('ar.view', 'receivables'), q = await query(searchParams), n = limitOf(q), find = q.q ? `%${q.q.replace(/[%_\\]/g, '\\$&')}%` : '%';
  const rows = await c.db.q(`select u.id, u.name, u.chase, coalesce(i.sold, 0) as sold, i.last, d.days
    from customers u left join (select customer_id, sum(case when kind = 'credit_note' then -net else net end) filter (where status <> 'draft' and invoice_date > $3) as sold, max(invoice_date) as last from ar_invoices where org_id = $1 group by customer_id) i on i.customer_id = u.id
      left join (select i.customer_id, round(avg(a.date - i.invoice_date))::int as days from ar_allocations a join ar_invoices i on i.id = a.invoice_id join receipts r on r.id = a.receipt_id where a.org_id = $1 and r.cancelled_on is null and a.date > $3 group by i.customer_id) d on d.customer_id = u.id
    where u.org_id = $1 and (u.name ilike $2 or u.email ilike $2 or u.code ilike $2) order by u.name, u.id limit ${n + 1}`, [c.org.id, find, addDays(c.today, -365)]), items = await openSales(c, c.today);
  const all = rows.map((r) => { const own = items.filter((i) => i.party_id === r.id); return { ...r, id: r.id as string, chase: r.chase as boolean, owed: sum(own, (i) => i.outstanding), late: sum(own.filter((i) => i.due < c.today), (i) => i.outstanding) }; });
  return <Page title="Customers" lead="Who buys from you, what they owe, and how long they take to pay." actions={allowed(c, 'ar.process') && <Go href={`${PATH}/new`}>Add a customer</Go>}>
    <form className="filters" action={PATH}><label className="field search"><span>Find by name, code or email</span><input type="search" name="q" defaultValue={q.q} /></label><button className="btn" type="submit">Find</button></form>
    <Table caption="Customers" rows={all.slice(0, n)} href={(r) => `${PATH}/${r.id}`} empty={q.q ? 'No customer matches that.' : 'There are no customers yet.'}
      cols={[{ key: 'name', label: 'Customer' }, { key: 'owed', label: 'Owes now', kind: 'money' }, { key: 'late', label: 'Late', kind: 'money', cell: (r) => (r.late > 0 ? <span className="bad">{money(r.late, { symbol: false })}</span> : '') }, { key: 'sold', label: 'Sold in the last year', kind: 'money' }, { key: 'days', label: 'Days to pay', kind: 'count' }, { key: 'last', label: 'Last invoice', kind: 'date' }, { key: 'chase', label: 'Reminders', cell: (r) => (r.chase ? <Tell tone="good">On</Tell> : <Tell tone="quiet">Off</Tell>) }]} />
    <More rows={rows} n={n} q={q} path={PATH} />
  </Page>;
}
