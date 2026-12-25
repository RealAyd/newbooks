import { allowed } from '@/server/context';
import { mayOpenContract } from '@/server/domain/contracts';
import { mayFile } from '@/server/domain/documents';
import { mayOpenInvoice } from '@/server/domain/payables';
import { mayOpen } from '@/server/domain/purchasing';
import { file, forMe } from '@/server/serve';
import { isId } from '@/server/session';

const SHOW = ['application/pdf', 'image/png', 'image/jpeg', 'text/plain', 'text/csv'];
export async function GET(_q: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await params;
  return forMe(async (c) => {
    if (!isId(id)) return null;
    const [d] = await c.db.q<{ filename: string; mime: string; content: Buffer }>(`select d.filename, d.mime, d.content from documents d where d.org_id = $1 and d.id = $2 and ${mayFile(c)}`, [c.org.id, id]);
    if (!d) return null;
    if (!allowed(c, 'documents.view')) {
      // Outside finance, a file can be opened only through a request, order, invoice or contract the person may see.
      const on = await c.db.q<{ entity_type: string; entity_id: string }>("select entity_type, entity_id from document_links where org_id = $1 and document_id = $2 and entity_type in ('requisition','po','ap_invoice','contract')", [c.org.id, id]);
      let ok = false;
      for (const l of on) if (l.entity_type === 'contract' ? await mayOpenContract(c, l.entity_id) : allowed(c, 'purchasing.view') && (l.entity_type === 'ap_invoice' ? await mayOpenInvoice(c, l.entity_id) : await mayOpen(c, l.entity_type as 'po', l.entity_id))) { ok = true; break; }
      if (!ok) return null;
    }
    // A spreadsheet of text is shown as text. Anything a browser could run is only ever downloaded.
    return file(d.filename, d.mime === 'text/csv' ? 'text/plain' : d.mime, d.content, SHOW.includes(d.mime));
  });
}
