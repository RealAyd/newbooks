import { RequestForm } from '@/components/request-form';
import { Page } from '@/components/ui';
import { hasModule } from '@/server/context';
import { accountsFor, departmentList, fundList, people, supplierList } from '@/server/choices';
import { mayOpen } from '@/server/domain/purchasing';
import { reclaims } from '@/server/domain/tax-codes';
import { Query, isId, query, screen } from '@/server/session';

export default async function NewRequest({ searchParams }: { searchParams: Query }) {
  const c = await screen('req.create', 'purchasing'), q = await query(searchParams), again = isId(q.again) && await mayOpen(c, 'requisition', q.again) ? q.again : null;
  const [departments, suppliers, colleagues, accounts, funds] = await Promise.all([departmentList(c), supplierList(c), people(c), accountsFor(c, 'buying'), fundList(c)]);
  const [old] = again ? await c.db.q('select title, supplier_id from requisitions where org_id = $1 and id = $2', [c.org.id, again]) : [], lines = again ? await c.db.q('select * from requisition_lines where org_id = $1 and requisition_id = $2 order by line_no', [c.org.id, again]) : [];
  return <Page title="Ask for something" back={{ href: '/purchasing/requisitions', label: 'Requests' }} lead="Say what you need. NewBooks suggests the account, checks the budget and sends it to the right person.">
    {suppliers.length ? <RequestForm departments={departments} suppliers={suppliers} people={colleagues} accounts={accounts} funds={funds} department={c.departmentId ?? (departments.length === 1 ? departments[0].id : '')} me={c.userId!} budgets={hasModule(c.org, 'budgeting')} kept={!reclaims(c.org, c.today)}
      start={old && { title: old.title, supplier: old.supplier_id, lines: lines.map((l) => ({ description: l.description, qty: String(l.qty), unitPrice: (l.unit_price / 100).toFixed(2), taxCode: l.tax_code, accountId: l.account_id, fundId: l.fund_id ?? '' })) }} /> : <p className="empty">There are no suppliers to buy from yet. Finance can add them under Suppliers.</p>}
  </Page>;
}
