import { redirect } from 'next/navigation';
import { Go, Page } from '@/components/ui';
import { packPeriods } from '@/server/reports/pack';
import { screen } from '@/server/session';

export default async function Latest() {
  const c = await screen(['reports.view', 'ledger.view']), [p] = await packPeriods(c);
  if (p) redirect(`/pack/${p.id}`);
  return <Page title="Management accounts" lead="Once a month has finished and has something in it, its management accounts are drafted here: results against budget, the reasons, cash, and what needs deciding."><p><Go href="/ledger/journals/new" plain>Enter a journal</Go> <Go href="/payables/add" plain>Add an invoice</Go></p></Page>;
}
