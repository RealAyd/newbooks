import { allowed } from '@/server/context';
import { document } from '@/server/domain/papers';
import { mayOpen } from '@/server/domain/purchasing';
import { file, forMe } from '@/server/serve';
import { isId } from '@/server/session';

/** Orders, sales invoices and remittance advice, drawn from the live record. */
export async function GET(_q: Request, { params }: { params: Promise<{ kind: string; id: string }> }): Promise<Response> {
  const { kind, id } = await params;
  return forMe(async (c) => {
    if (!isId(id)) return null;
    const own = async (table: 'purchase_orders' | 'payments') => c.role === 'supplier' && !!c.supplierId && (await c.db.q(`select 1 from ${table} where org_id = $1 and id = $2 and supplier_id = $3`, [c.org.id, id, c.supplierId])).length > 0;
    const ok = kind === 'po' ? (await own('purchase_orders')) || (allowed(c, 'purchasing.view') && await mayOpen(c, 'po', id)) : kind === 'payment' ? (await own('payments')) || allowed(c, 'ap.view') : kind === 'ar_invoice' && allowed(c, 'ar.view');
    if (!ok) return null;
    const p = await document(c, kind as 'po' | 'payment' | 'ar_invoice', id);
    return file(p.name, 'application/pdf', p.data);
  });
}
