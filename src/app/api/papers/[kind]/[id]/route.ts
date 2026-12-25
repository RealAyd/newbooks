import { allowed } from '@/server/context';
import { File, document } from '@/server/domain/papers';
import { formPaper, ownForm, ownSlip, p60sPaper, payslipPaper, payslipsPaper, pensionPaper } from '@/server/domain/pay-papers';
import { mayOpen } from '@/server/domain/purchasing';
import { file, forMe } from '@/server/serve';
import { isId } from '@/server/session';

/** Orders, sales invoices, remittance advice, and what people are given about their pay. */
export async function GET(q: Request, { params }: { params: Promise<{ kind: string; id: string }> }): Promise<Response> {
  const { kind, id } = await params;
  return forMe(async (c) => {
    const pay = allowed(c, 'payroll.view'), paper = new URL(q.url).searchParams.get('paper') === '1', send = async (p: Promise<File>) => { const f = await p; return file(f.name, 'application/pdf', f.data); };
    // A tax year is a number, not something with an id.
    if (kind === 'p60s') return pay && /^20\d\d$/.test(id) ? send(p60sPaper(c, +id, paper)) : null;
    if (!isId(id)) return null;
    if (kind === 'payslip') return pay || (await ownSlip(c, id)) ? send(payslipPaper(c, id)) : null;
    if (kind === 'pay-form') return pay || (await ownForm(c, id)) ? send(formPaper(c, id)) : null;
    if (kind === 'payslips') return pay ? send(payslipsPaper(c, id, paper)) : null;
    if (kind === 'pension-letter') return pay ? send(pensionPaper(c, id)) : null;
    const own = async (table: 'purchase_orders' | 'payments') => c.role === 'supplier' && !!c.supplierId && (await c.db.q(`select 1 from ${table} where org_id = $1 and id = $2 and supplier_id = $3`, [c.org.id, id, c.supplierId])).length > 0;
    const ok = kind === 'po' ? (await own('purchase_orders')) || (allowed(c, 'purchasing.view') && await mayOpen(c, 'po', id)) : kind === 'payment' ? (await own('payments')) || allowed(c, 'ap.view') : kind === 'ar_invoice' && allowed(c, 'ar.view');
    return ok ? send(document(c, kind as 'po' | 'payment' | 'ar_invoice', id)) : null;
  });
}
