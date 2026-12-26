import { More, limitOf } from '@/components/list';
import { Table } from '@/components/table';
import { Go, Page, Tell } from '@/components/ui';
import { allowed } from '@/server/context';
import { Query, query, screen } from '@/server/session';
import { addDays } from '@/lib/dates';

const PATH = '/payables/suppliers';
export default async function Suppliers({ searchParams }: { searchParams: Query }) {
  const c = await screen('ap.view', 'payables'), q = await query(searchParams), n = limitOf(q), find = q.q ? `%${q.q.replace(/[%_\\]/g, '\\$&')}%` : '%';
  const rows = await c.db.q(`select s.id, s.name, s.email, coalesce(s.bank_iban, s.bank_account) as bank_account, s.bank_verified, s.active, coalesce(i.owed, 0) as owed, coalesce(i.late, 0) as late, coalesce(i.bought, 0) as bought, i.last
    from suppliers s left join (select supplier_id, sum(case when kind = 'credit_note' then paid - gross else gross - paid end) filter (where status not in ('paid','rejected')) as owed, sum(gross - paid) filter (where kind = 'invoice' and status not in ('paid','rejected') and due_date < $3) as late,
      sum(case when kind = 'credit_note' then -net else net end) filter (where status <> 'rejected' and invoice_date > $4) as bought, max(invoice_date) as last from ap_invoices where org_id = $1 group by supplier_id) i on i.supplier_id = s.id
    where s.org_id = $1 and (s.name ilike $2 or s.email ilike $2 or s.code ilike $2) order by s.name, s.id limit ${n + 1}`, [c.org.id, find, c.today, addDays(c.today, -365)]);
  return <Page title="Suppliers" lead="Who you buy from, what you owe them, and whether their bank details have been checked." actions={allowed(c, 'ap.process') && <Go href={`${PATH}/new`}>Add a supplier</Go>}>
    <form className="filters" action={PATH}><label className="field search"><span>Find by name, code or email</span><input type="search" name="q" defaultValue={q.q} /></label><button className="btn" type="submit">Find</button></form>
    <Table caption="Suppliers" rows={rows.slice(0, n)} href={(r) => `${PATH}/${r.id}`} tone={(r) => (r.active ? undefined : 'off')} empty={q.q ? 'No supplier matches that.' : 'There are no suppliers yet.'}
      cols={[{ key: 'name', label: 'Supplier' }, { key: 'owed', label: 'Owed now', kind: 'money' }, { key: 'late', label: 'Past due', kind: 'money', cell: (r) => (r.late ? <span className="bad">{(r.late / 100).toLocaleString('en-GB', { minimumFractionDigits: 2 })}</span> : '') }, { key: 'bought', label: 'Bought in the last year', kind: 'money' }, { key: 'last', label: 'Last invoice', kind: 'date' }, { key: 'bank', label: 'Bank details', cell: (r) => (!r.bank_account ? <Tell tone="quiet">None held</Tell> : r.bank_verified ? <Tell tone="good">Checked</Tell> : <Tell tone="hold">To be checked</Tell>) }]} />
    <More rows={rows} n={n} q={q} path={PATH} />
  </Page>;
}
