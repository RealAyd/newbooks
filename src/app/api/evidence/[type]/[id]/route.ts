import { evidencePack } from '@/server/domain/auditing';
import { file, forMe } from '@/server/serve';
import { isId } from '@/server/session';

const TYPES = ['requisition', 'po', 'grn', 'ap_invoice', 'payment', 'journal', 'bank_transaction', 'ar_invoice', 'receipt', 'refund', 'pay_run', 'payslip'];
/** Every record, file and event behind one transaction, in one ZIP. */
export async function GET(_: Request, { params }: { params: Promise<{ type: string; id: string }> }) {
  const { type, id } = await params;
  return forMe(async (c) => { if (!TYPES.includes(type) || !isId(id)) return null; const p = await evidencePack(c, type, id); return file(p.name, 'application/zip', p.data); }, true);
}
