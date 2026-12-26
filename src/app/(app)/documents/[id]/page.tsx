import Link from 'next/link';
import { notFound } from 'next/navigation';
import { putAside } from '../../payables/do';
import { Field, Form, Open, Send } from '@/components/form';
import { InvoiceForm } from '@/components/invoice-form';
import { Facts, Get, Go, Note, Page, Sect } from '@/components/ui';
import { allowed } from '@/server/context';
import { accountsFor, departmentList, fundList, supplierList, trade } from '@/server/choices';
import { mayFile } from '@/server/domain/documents';
import { reading } from '@/server/domain/mail';
import { reclaims } from '@/server/domain/tax-codes';
import { recordLink } from '@/server/reports/control';
import { idOf, screen } from '@/server/session';
import { showDate } from '@/lib/dates';
import { cash } from '@/lib/currency';

const WHAT: Record<string, string> = { requisition: 'Request', po: 'Order', grn: 'Delivery', ap_invoice: 'Invoice', payment: 'Payment', message: 'Email', supplier: 'Supplier', customer: 'Customer', ar_invoice: 'Sales invoice', contract: 'Contract', asset: 'Asset', journal: 'Journal', bursary: 'Bursary', audit_request: 'Audit request', receipt: 'Receipt', refund: 'Refund', bank_transaction: 'Bank line', migration: 'Old records', employee: 'Person on the payroll', pay_run: 'Pay run', yearly_accounts: 'Yearly accounts', tax_return: 'Tax return' };
export default async function Paper({ params }: { params: Promise<{ id: string }> }) {
  const c = await screen('documents.view'), id = await idOf(params);
  const [d] = await c.db.q(`select d.id, d.filename, d.mime, d.size, d.on_date, u.name as by from documents d left join users u on u.id = d.uploaded_by where d.org_id = $1 and d.id = $2 and ${mayFile(c)}`, [c.org.id, id]);
  if (!d) notFound();
  const [links, [task]] = await Promise.all([c.db.q('select distinct entity_type, entity_id from document_links where org_id = $1 and document_id = $2 order by entity_type, entity_id', [c.org.id, id]), c.db.q("select title, detail from tasks where org_id = $1 and entity_id = $2 and kind = 'review_document' and status = 'open'", [c.org.id, id])]);
  const check = !!task && allowed(c, 'ap.process'), r = check ? await reading(c, id) : null, abroad = check ? await trade(c, 'buying') : undefined, on = !!r?.currency && (r.currency === 'GBP' || !!abroad?.currencies.some((x) => x.id === r.currency));
  const plain = (p: number | null) => (p === null ? '' : cash(p, on ? r!.currency! : undefined, { symbol: false }));
  const [suppliers, accounts, departments, funds] = check ? await Promise.all([supplierList(c), accountsFor(c, 'buying'), departmentList(c), fundList(c)]) : [[], [], [], []];
  const src = `/api/documents/${id}`, picture = d.mime.startsWith('image/');
  return <Page title={check ? task.title : d.filename} back={check ? { href: '/work', label: 'My work' } : { href: '/documents', label: 'Search records' }} actions={<Get href={src}>Download the file</Get>}>
    {r && <Note tone="hold">{(r.problems.length > 0 || !r.caution) && <p>{r.problems.length ? 'NewBooks read this but couldn\'t settle everything:' : 'Everything reads correctly now. Check it and enter it.'}</p>}{r.problems.length > 0 && <ul>{r.problems.map((p) => <li key={p}>{p}</li>)}</ul>}{r.caution && <p>{r.caution}</p>}{!r.supplierId && <p><Go plain href={`/payables/suppliers/new?document=${id}${r.supplierName ? `&name=${encodeURIComponent(r.supplierName)}` : ''}`}>{r.supplierName ? `Add ${r.supplierName} as a supplier` : 'Add the supplier'}</Go></p>}</Note>}
    <div className={r ? 'check sect' : 'main-side sect'}>
      {['application/pdf', 'text/plain', 'text/csv'].includes(d.mime) ? <iframe className="paper" src={src} title={d.filename} /> : picture ? <a href={src} target="_blank" rel="noreferrer"><img className="paper" src={src} alt={`The document ${d.filename}`} /></a> : <p className="empty">This kind of file can't be shown here. Download it to read it.</p>}
      <div>
        {r ? <><Sect title="What NewBooks read"><InvoiceForm trade={abroad} suppliers={suppliers} accounts={accounts} departments={departments} funds={funds} kept={!reclaims(c.org, r.date ?? c.today)} documentId={id} start={{ currency: on ? r.currency! : undefined, vatInPounds: r.vatInPounds === null ? '' : cash(r.vatInPounds, undefined, { symbol: false }), kind: r.kind, supplier: r.supplierId, ref: r.ref, date: r.date, due: r.due, po: r.poNumber, credits: r.creditsRef, vat: plain(r.vat), gross: plain(r.gross), lines: r.lines.map((l) => ({ description: l.description, qty: String(l.qty), unitPrice: plain(l.unitPrice), taxCode: l.taxCode })) }} /></Sect>
          <Open label="This isn't an invoice"><Form act={putAside}><input type="hidden" name="id" value={id} /><Field label="What it is"><input name="why" required maxLength={300} placeholder="A statement, for example" /></Field><div className="buttons"><Send>Set it aside</Send></div></Form></Open></>
          : <Sect title="Details"><Facts items={[['Added', showDate(d.on_date)], ['By', d.by ?? 'NewBooks'], ['Size', `${Math.max(1, Math.round(d.size / 1000))} KB`]]} /></Sect>}
        {links.length > 0 && <Sect title="Belongs to"><ul className="papers">{links.map((l) => { const to = recordLink(l.entity_type, l.entity_id); return <li key={l.entity_id}>{to ? <Link href={to}>{WHAT[l.entity_type] ?? 'Record'}</Link> : WHAT[l.entity_type] ?? 'Record'}</li>; })}</ul></Sect>}
      </div>
    </div>
  </Page>;
}
