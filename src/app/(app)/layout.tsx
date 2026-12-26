import { cookies } from 'next/headers';
import type { ReactNode } from 'react';
import { Notices } from '@/components/form';
import { NavGroup, Side } from '@/components/nav';
import { Ctx, Module, Permission, ROLES, allowed, hasModule, usesCurrencies } from '@/server/context';
import { mayRead, rolesOf } from '@/server/core';
import { SAID, me } from '@/server/session';
import { decoded } from '@/lib/pick';

type Item = [string, string, Permission | Permission[] | null, Module?, number?];
function groups(c: Ctx, work: number, drafts: number, paid: boolean): NavGroup[] {
  const all: [string, Item[]][] = [
    ['', [['/', 'Home', null], ['/work', 'My work', null, undefined, work], ['/ask', 'Ask', 'assistant.use'], ['/messages', 'Messages', 'messages.manage', undefined, drafts], ['/documents', 'Search records', 'documents.view'], ...(paid ? [['/payslips', 'My payslips', null] as Item] : [])]],
    ['Buying', [['/purchasing/requisitions', 'Requests', 'purchasing.view', 'purchasing'], ['/purchasing/orders', 'Orders and deliveries', 'purchasing.view', 'purchasing'], ['/stock', 'Stock', 'stock.view', 'stock']]],
    ['Paying', [['/payables', 'Invoices', 'ap.view', 'payables'], ['/payables/runs', 'Payment runs', 'ap.view', 'payables'], ['/payables/suppliers', 'Suppliers', 'ap.view', 'payables']]],
    ['Getting paid', [['/receivables', 'Sales invoices', 'ar.view', 'receivables'], ['/receivables/customers', 'Customers', 'ar.view', 'receivables']]],
    ['Payroll', [['/payroll', 'Pay runs', 'payroll.view', 'payroll'], ['/payroll/people', 'People', 'payroll.view', 'payroll'], ['/payroll/hmrc', 'Reports to HMRC', 'payroll.view', 'payroll'], ['/payroll/owed', 'HMRC and pensions', 'payroll.view', 'payroll'], ['/payroll/settings', 'Payroll settings', 'payroll.run', 'payroll']]],
    ['Bank', [['/banking', 'Bank accounts', 'bank.view', 'banking'], ['/banking/forecast', 'Cash forecast', 'bank.view', 'banking']]],
    ['Planning', [['/budgets', 'Budgets', ['budget.view', 'budget.own'], 'budgeting'], ['/budgets/scenarios', 'What if', 'budget.view', 'budgeting'], ['/contracts', 'Contracts', 'contracts.view', 'contracts']]],
    ['Books', [['/ledger', 'Accounts', 'ledger.view'], ['/ledger/journals', 'Journals', 'ledger.view'], ['/assets', 'Assets', 'assets.view', 'assets'], ['/advance', 'Paid in advance', 'ledger.view'], ...(usesCurrencies(c.org) ? [['/rates', 'Exchange rates', 'ledger.view'] as Item] : []), ['/close', 'Month end', 'ledger.view']]],
    ['Reporting', [['/reports', 'Reports', 'reports.view'], ['/pack', 'Management accounts', 'reports.view'], ['/tax/vat', 'VAT', 'tax.view', 'tax'], ...(c.org.sector === 'business' ? [['/tax/corporation', 'Corporation tax', 'tax.view', 'tax'] as Item, ['/yearly', 'Yearly accounts', 'tax.view', 'tax'] as Item] : [])]],
    ['Education', [['/education', 'Funds', 'education.view', 'education'], ['/education/bursaries', 'Bursaries', 'education.view', 'education']]],
    ['Audit', [['/audit', 'Requests', 'audit.view', 'audit'], ['/audit/samples', 'Samples', 'audit.view', 'audit']]],
    ['Set up', [['/migration', 'Move records in', 'migration.run', 'migration'], ['/settings', 'Settings', 'settings.manage']]],
  ];
  return all.map(([name, items]) => ({ name, links: items.filter(([, , p, m]) => (!p || [p].flat().some((x) => allowed(c, x))) && (!m || hasModule(c.org, m))).map(([href, label, , , count]) => ({ href, label, count })) })).filter((g) => g.links.length);
}
export default async function Shell({ children }: { children: ReactNode }) {
  const c = await me({ first: true }), said = (await cookies()).get(SAID)?.value;
  const [[n], orgs] = await Promise.all([
    c.db.q<{ work: number; drafts: number; paid: boolean }>(`select (select count(*) from tasks where org_id = $1 and status = 'open' and (assignee_id = $2 or (assignee_id is null and assignee_role = any($3::text[])))) as work, (select count(*) from messages m where org_id = $1 and direction = 'out' and status in ('draft','failed') and ${mayRead(c)}) as drafts, exists (select 1 from employees where org_id = $1 and user_id = $2) as paid`, [c.org.id, c.userId, await rolesOf(c)]),
    c.db.q<{ id: string; name: string }>('select o.id, o.name from memberships m join organisations o on o.id = m.org_id where m.user_id = $1 and m.active order by o.name, o.id', [c.userId]),
  ]);
  const nav: NavGroup[] = c.temporary ? [] : c.role === 'supplier' ? [{ name: '', links: [{ href: '/portal', label: 'Your invoices' }, { href: '/portal/orders', label: 'Your orders' }] }] : groups(c, n.work, n.drafts, n.paid);
  return <div className="shell">
    <a className="skip" href="#main">Skip to the page</a>
    <Side groups={nav} orgs={orgs} org={{ id: c.org.id, name: c.org.name }} name={c.userName} role={ROLES[c.role]} note={c.org.settings.trial ? 'Trial copy. No email leaves it.' : c.org.settings.demo ? 'Invented records. No email leaves it.' : undefined} />
    <main id="main" className="sheet" tabIndex={-1}>{children}</main>
    <Notices first={said ? decoded(said) : undefined} />
  </div>;
}
