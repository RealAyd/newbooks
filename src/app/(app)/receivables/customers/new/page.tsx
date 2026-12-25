import { CustomerForm } from '@/components/customer-form';
import { Page } from '@/components/ui';
import { screen } from '@/server/session';

export default async function NewCustomer() {
  await screen('ar.process', 'receivables');
  return <Page narrow title="Add a customer" back={{ href: '/receivables/customers', label: 'Customers' }}><CustomerForm /></Page>;
}
