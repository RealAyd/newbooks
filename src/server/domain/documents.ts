import { createHash } from 'node:crypto';
import { Ctx, UserError, allowed, inTx, need } from '../context';
import { audit, maybe, one } from '../core';
import { mayOpen } from './purchasing';
import { textOf } from '@/lib/csv';

export const MAX_BYTES = 10 * 1024 * 1024;
const KINDS: Record<string, { mime: string; magic?: (b: Uint8Array) => boolean }> = {
  pdf: { mime: 'application/pdf', magic: (b) => b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46 },
  png: { mime: 'image/png', magic: (b) => b[0] === 0x89 && b[1] === 0x50 }, jpg: { mime: 'image/jpeg', magic: (b) => b[0] === 0xff && b[1] === 0xd8 }, jpeg: { mime: 'image/jpeg', magic: (b) => b[0] === 0xff && b[1] === 0xd8 },
  csv: { mime: 'text/csv' }, txt: { mime: 'text/plain' }, docx: { mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', magic: (b) => b[0] === 0x50 && b[1] === 0x4b }, xlsx: { mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', magic: (b) => b[0] === 0x50 && b[1] === 0x4b },
};
export const ACCEPT = '.pdf,.png,.jpg,.jpeg,.csv,.txt,.docx,.xlsx';

/** Rebuilds the visual lines of each page, so that a table row stays a row. Wide gaps become two spaces. */
export async function pdfText(bytes: Uint8Array): Promise<string> {
  const { getDocumentProxy } = await import('unpdf');
  const pdf = await getDocumentProxy(new Uint8Array(bytes));
  const pages: string[] = [];
  for (let n = 1; n <= Math.min(pdf.numPages, 50); n++) {
    const items = (await (await pdf.getPage(n)).getTextContent()).items as { str: string; transform: number[]; width: number; height: number }[];
    const rows: { y: number; cells: { x: number; end: number; s: string }[] }[] = [];
    for (const it of items) {
      if (!it.str?.trim()) continue;
      const x = it.transform[4], y = it.transform[5];
      let row = rows.find((r) => Math.abs(r.y - y) < 3);
      if (!row) rows.push(row = { y, cells: [] });
      row.cells.push({ x, end: x + it.width, s: it.str });
    }
    pages.push(rows.sort((a, b) => b.y - a.y).map((r) => {
      let out = '', end = 0;
      for (const c of r.cells.sort((a, b) => a.x - b.x)) { if (out) out += c.x - end > 8 ? '  ' : c.x - end > 1 && !out.endsWith(' ') ? ' ' : ''; out += c.s; end = c.end; }
      return out.trim();
    }).join('\n'));
  }
  return pages.join('\n\n');
}

export interface Opened { name: string; bytes: Uint8Array; mime: string; text: string }
/** Checks that a file is what it says it is and takes out its text. Needs no database, so it can run before a transaction. */
export async function openFile(file: { name: string; bytes: Uint8Array }): Promise<Opened> {
  const name = file.name.replace(/[\u0000-\u001f\\/:*?"<>|]+/g, ' ').trim().slice(0, 160) || 'Document';
  const kind = KINDS[name.split('.').pop()!.toLowerCase()];
  if (!kind) throw new UserError('Use a PDF, an image, a Word document, a spreadsheet, a CSV or a text file.');
  if (!file.bytes.length) throw new UserError(`${name} is empty.`);
  if (file.bytes.length > MAX_BYTES) throw new UserError(`${name} is larger than 10 MB.`);
  if (kind.magic && !kind.magic(file.bytes)) throw new UserError(`${name} doesn't look like the kind of file its name says it is.`);
  let text = '';
  if (kind.mime === 'application/pdf') try { text = await pdfText(file.bytes); } catch { text = ''; }
  else if (kind.mime.startsWith('text/')) text = textOf(file.bytes);
  return { name, bytes: file.bytes, mime: kind.mime, text: text.replace(/\u0000/g, '').slice(0, 200_000) };
}
export const shaOf = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

export async function store(ctx: Ctx, file: { name: string; bytes: Uint8Array } | Opened, links: { type: string; id: string }[] = []): Promise<{ id: string; text: string; mime: string; duplicate: boolean }> {
  need(ctx, 'documents.add');
  return keep(ctx, file, links);
}
/** What was copied out of a file is kept with it, so no document is read twice. */
/** What was read from it, kept so that it is only read once. */
export const remember = async (ctx: Ctx, documentId: string, reading: unknown): Promise<void> => { await ctx.db.q("update documents set reading = $2 where id = $1 and (reading is null or reading->'limited' is not null)", [documentId, JSON.stringify(reading)]); };
/** Files that say what somebody is paid, or why they are away. Only people who look after payroll can open or find these. */
const PAY_FILES = ['employee', 'pay_run'];
const PRIVATE = `exists (select 1 from document_links x where x.org_id = d.org_id and x.document_id = d.id and x.entity_type in (${PAY_FILES.map((t) => `'${t}'`).join(',')}))`;
/** SQL for the documents table under the name `d`. */
export const mayFile = (ctx: Ctx, pay = true): string => (pay && allowed(ctx, 'payroll.view') ? 'true' : `not ${PRIVATE}`);
const HOLDS: Record<string, string> = { employee: 'employees', pay_run: 'pay_runs', requisition: 'requisitions', po: 'purchase_orders', ap_invoice: 'ap_invoices', ar_invoice: 'ar_invoices', supplier: 'suppliers', customer: 'customers', contract: 'contracts', asset: 'assets', journal: 'journals', bursary: 'bursary_awards', audit_request: 'audit_requests', receipt: 'receipts', refund: 'refunds', payment: 'payments', bank_transaction: 'bank_transactions', yearly_accounts: 'yearly_accounts', tax_return: 'tax_returns' };
/** Adds papers to a record. Someone outside finance can add a quote or a delivery note to their own request or order. */
export async function attach(ctx: Ctx, type: string, id: string, files: { name: string; bytes: Uint8Array }[]): Promise<number> {
  if (!files.length) throw new UserError('Choose a file first.');
  if (files.length > 10) throw new UserError('Add up to ten files at a time.');
  const table = HOLDS[type];
  if (!table) throw new UserError('Files can\'t be added to that kind of record.');
  if (PAY_FILES.includes(type)) need(ctx, 'payroll.run');
  if (!(allowed(ctx, 'documents.add') || ((type === 'requisition' || type === 'po') && await mayOpen(ctx, type, id)))) need(ctx, 'documents.add');
  await one(ctx, `select 1 from ${table} where org_id = $1 and id = $2`, [ctx.org.id, id], 'That record was not found.');
  const opened = await Promise.all(files.map(openFile));
  await inTx(ctx, async (c) => { for (const f of opened) { await keep(c, f, [{ type, id }]); await audit(c, type, id, 'document added', `${f.name} added`); } });
  return opened.length;
}
/** Whoever calls this has already checked that the person may add to that record. */
export async function keep(ctx: Ctx, file: { name: string; bytes: Uint8Array } | Opened, links: { type: string; id: string }[]): Promise<{ id: string; text: string; mime: string; duplicate: boolean }> {
  const f = 'mime' in file ? file : await openFile(file), sha = shaOf(f.bytes);
  let doc = await maybe<{ id: string; text_content: string; mime: string }>(ctx, 'select id, text_content, mime from documents where org_id = $1 and sha256 = $2 limit 1', [ctx.org.id, sha]);
  const duplicate = !!doc;
  if (!doc) {
    [doc] = await ctx.db.q('insert into documents (org_id, filename, mime, size, sha256, content, text_content, uploaded_by, on_date) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id, text_content, mime', [ctx.org.id, f.name, f.mime, f.bytes.length, sha, Buffer.from(f.bytes), f.text, ctx.userId, ctx.today]);
    await audit(ctx, 'document', doc!.id, 'stored', `${f.name} stored`, { sha256: sha });
  }
  for (const l of links) await ctx.db.q('insert into document_links (org_id, document_id, entity_type, entity_id) values ($1,$2,$3,$4) on conflict do nothing', [ctx.org.id, doc!.id, l.type, l.id]);
  return { id: doc!.id, text: doc!.text_content, mime: doc!.mime, duplicate };
}

export interface Doc { id: string; filename: string; mime: string; size: number; on_date: string; sha256: string }
export const docsFor = (ctx: Ctx, type: string, id: string): Promise<Doc[]> => ctx.db.q<Doc>(`select d.id, d.filename, d.mime, d.size, d.on_date, d.sha256 from documents d join document_links l on l.document_id = d.id where d.org_id = $1 and l.entity_type = $2 and l.entity_id = $3 and ${mayFile(ctx)} order by d.uploaded_at, d.filename, d.id`, [ctx.org.id, type, id]);

/** Suppliers and customers have no date. */
export interface Found { type: string; id: string; title: string; detail: string; date: string | null; amount: number | null; href: string }
export const RECORDS = ['Supplier', 'Customer', 'Purchase invoice', 'Purchase order', 'Request', 'Sales invoice', 'Payment', 'Receipt', 'Refund', 'Contract', 'Asset', 'Journal', 'Document'] as const;
/** One search over records and the text inside stored files. Files about people's pay are left out unless `pay` asks for them, which the assistant never does. */
export async function search(ctx: Ctx, query: string, limit = 60, only: { from?: string; to?: string; kind?: string; pay?: boolean } = {}): Promise<Found[]> {
  need(ctx, 'documents.view');
  const words = query.trim().toLowerCase().split(/\s+/).filter((w) => w.length > 1).slice(0, 8);
  if (!words.length) return [];
  const like = words.map((w) => `%${w.replace(/[\\%_]/g, (m) => `\\${m}`)}%`);
  const all = (expr: string) => `(${expr}) ilike all($2::text[])`;
  return ctx.db.q<Found>(
    `select * from (
      select 'Supplier' as type, s.id::text, s.name as title, concat_ws(', ', s.code, s.email, s.address) as detail, null::date as date, null::bigint as amount, '/payables/suppliers/' || s.id as href from suppliers s where s.org_id = $1 and ${all("s.name || ' ' || s.code || ' ' || coalesce(s.email,'') || ' ' || coalesce(s.vat_number,'') || ' ' || coalesce(s.address,'')")}
      union all select 'Customer', c.id::text, c.name, concat_ws(', ', c.code, c.email, c.address), null, null, '/receivables/customers/' || c.id from customers c where c.org_id = $1 and ${all("c.name || ' ' || c.code || ' ' || coalesce(c.email,'') || ' ' || coalesce(c.address,'')")}
      union all select 'Purchase invoice', i.id::text, s.name || ' ' || i.supplier_ref, i.number || ', ' || coalesce((select string_agg(description, ', ' order by line_no) from ap_invoice_lines where invoice_id = i.id),''), i.invoice_date, i.gross, '/payables/' || i.id
        from ap_invoices i join suppliers s on s.id = i.supplier_id left join purchase_orders o on o.id = i.po_id where i.org_id = $1 and ${all("s.name || ' ' || i.supplier_ref || ' ' || i.number || ' ' || coalesce(o.number,'') || ' ' || coalesce((select string_agg(l.description || ' ' || a.name, ' ' order by l.line_no) from ap_invoice_lines l join accounts a on a.id = l.account_id where l.invoice_id = i.id),'')")}
      union all select 'Purchase order', o.id::text, o.number || ' ' || s.name, o.title, o.date, (select sum(round(qty*unit_price))::bigint from po_lines where po_id = o.id), '/purchasing/orders/' || o.id
        from purchase_orders o join suppliers s on s.id = o.supplier_id where o.org_id = $1 and ${all("o.number || ' ' || s.name || ' ' || o.title || ' ' || coalesce((select string_agg(description,' ' order by line_no) from po_lines where po_id = o.id),'')")}
      union all select 'Sales invoice', i.id::text, i.number || ' ' || c.name, coalesce((select string_agg(description, ', ' order by line_no) from ar_invoice_lines where invoice_id = i.id),''), i.invoice_date, i.gross, '/receivables/' || i.id
        from ar_invoices i join customers c on c.id = i.customer_id where i.org_id = $1 and ${all("i.number || ' ' || c.name || ' ' || coalesce(i.reference,'') || ' ' || coalesce((select string_agg(description,' ' order by line_no) from ar_invoice_lines where invoice_id = i.id),'')")}
      union all select 'Payment', p.id::text, p.number || ' ' || s.name, case when p.cancelled_on is null then 'Paid to supplier' else 'Undone: ' || p.cancel_reason end, p.date, p.amount, '/trail/payment/' || p.id from payments p join suppliers s on s.id = p.supplier_id where p.org_id = $1 and ${all("p.number || ' ' || s.name")}
      union all select 'Request', r.id::text, r.number || ' ' || r.title, coalesce(r.justification,''), r.date, (select sum(round(qty*unit_price))::bigint from requisition_lines where requisition_id = r.id), '/purchasing/requisitions/' || r.id from requisitions r where r.org_id = $1 and ${all("r.number || ' ' || r.title || ' ' || coalesce(r.justification,'') || ' ' || coalesce((select string_agg(description,' ' order by line_no) from requisition_lines where requisition_id = r.id),'')")}
      union all select 'Receipt', r.id::text, r.number || ' ' || c.name, case when r.cancelled_on is null then coalesce(r.reference,'') else 'Undone: ' || r.cancel_reason end, r.date, r.amount, '/receivables/receipts/' || r.id from receipts r join customers c on c.id = r.customer_id where r.org_id = $1 and ${all("r.number || ' ' || c.name || ' ' || coalesce(r.reference,'')")}
      union all select 'Refund', f.id::text, f.number || ' ' || coalesce(c.name, s.name), case when f.cancelled_on is not null then 'Undone: ' || f.cancel_reason else concat_ws(', ', case when f.supplier_id is null then 'Paid back to customer' else 'Paid back by supplier' end, f.reference) end, f.date, f.amount, '/refunds/' || f.id
        from refunds f left join customers c on c.id = f.customer_id left join suppliers s on s.id = f.supplier_id where f.org_id = $1 and ${all("f.number || ' ' || coalesce(c.name, s.name) || ' ' || coalesce(f.reference,'') || ' refund paid back'")}
      union all select 'Asset', a.id::text, a.number || ' ' || a.name, concat_ws(', ', a.serial, a.location), a.acquired, a.cost, '/assets/' || a.id from assets a where a.org_id = $1 and ${all("a.number || ' ' || a.name || ' ' || coalesce(a.serial,'') || ' ' || coalesce(a.location,'')")}
      union all select 'Contract', k.id::text, k.title, s.name, k.end_date, k.annual_value, '/contracts/' || k.id from contracts k join suppliers s on s.id = k.supplier_id where k.org_id = $1 and ${all("k.number || ' ' || k.title || ' ' || s.name || ' ' || coalesce(k.notes,'')")}
      union all select 'Journal', j.id::text, j.number, j.description, j.date, (select sum(debit)::bigint from journal_lines where journal_id = j.id), '/ledger/journals/' || j.id from journals j where j.org_id = $1 and j.source in ('manual','accrual','opening') and ${all("j.number || ' ' || j.description")}
      union all select 'Document', d.id::text, d.filename, left(regexp_replace(d.text_content, '\\s+', ' ', 'g'), 140), d.on_date, null, '/documents/' || d.id from documents d where d.org_id = $1 and ${mayFile(ctx, !!only.pay)} and ${all("d.filename || ' ' || d.text_content")}
     ) x where ($3::date is null or date >= $3) and ($4::date is null or date <= $4) and ($5::text is null or type = $5) order by date desc nulls first, title, id limit ${Math.min(200, Math.max(1, Math.trunc(limit)))}`, [ctx.org.id, like, only.from ?? null, only.to ?? null, only.kind ?? null]);
}
