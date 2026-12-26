import { notFound, redirect } from 'next/navigation';
import { idOf, screen } from '@/server/session';

/** Where something that was sent to HMRC or Companies House is shown. Each kind has a page of its own, and this finds it. */
export default async function Filed({ params }: { params: Promise<{ id: string }> }) {
  const c = await screen(), id = await idOf(params), [f] = await c.db.q<{ kind: string; entity_id: string }>('select kind, entity_id from filings where org_id = $1 and id = $2', [c.org.id, id]);
  if (!f) notFound();
  redirect(f.kind === 'ct' ? `/yearly/tax/${f.entity_id}#sending` : f.kind === 'accounts' ? `/yearly/${f.entity_id}#house` : f.kind === 'vat' ? '/tax/vat' : `/payroll/hmrc/${id}`);
}
