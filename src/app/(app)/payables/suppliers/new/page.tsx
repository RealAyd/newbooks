import { SupplierForm } from '@/components/supplier-form';
import { Page } from '@/components/ui';
import { accountsFor, currencyList } from '@/server/choices';
import { Query, isId, query, screen } from '@/server/session';

export default async function NewSupplier({ searchParams }: { searchParams: Query }) {
  const c = await screen('ap.process', 'payables'), q = await query(searchParams);
  return <Page narrow title="Add a supplier" back={isId(q.document) ? { href: `/documents/${q.document}`, label: 'The invoice' } : { href: '/payables/suppliers', label: 'Suppliers' }}><SupplierForm currencies={currencyList(c)} accounts={await accountsFor(c, 'buying')} start={{ name: q.name, vat: q.vat }} documentId={isId(q.document) ? q.document : undefined} /></Page>;
}
