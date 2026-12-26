import { ContractForm } from '@/components/contract-form';
import { Page } from '@/components/ui';
import { currencyList, departmentList, people, supplierList } from '@/server/choices';
import { Query, isId, query, screen } from '@/server/session';

export default async function NewContract({ searchParams }: { searchParams: Query }) {
  const c = await screen('contracts.edit', 'contracts'), q = await query(searchParams), [suppliers, who, departments] = await Promise.all([supplierList(c), people(c), departmentList(c)]);
  return <Page title="Add a contract" back={{ href: '/contracts', label: 'Contracts' }} lead="The signed copy can be added once the contract is saved."><ContractForm currencies={currencyList(c)} suppliers={suppliers} people={who} departments={departments} supplier={isId(q.supplier) ? q.supplier : undefined} /></Page>;
}
