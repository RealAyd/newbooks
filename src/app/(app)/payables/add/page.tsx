import { readFiles } from '../do';
import { Drop } from '@/components/drop';
import { InvoiceForm } from '@/components/invoice-form';
import { Open } from '@/components/form';
import { Note, Page, Sect } from '@/components/ui';
import { aiOn } from '@/server/ai';
import { accountsFor, departmentList, fundList, supplierList, trade } from '@/server/choices';
import { reclaims } from '@/server/domain/tax-codes';
import { Query, isId, query, screen } from '@/server/session';

export default async function Add({ searchParams }: { searchParams: Query }) {
  const c = await screen('ap.process', 'payables'), q = await query(searchParams), [abroad, suppliers, accounts, departments, funds] = await Promise.all([trade(c, 'buying'), supplierList(c), accountsFor(c, 'buying'), departmentList(c), fundList(c)]), typed = q.kind === 'credit_note';
  return <Page title="Add invoices" back={{ href: '/payables', label: 'Invoices' }} lead="NewBooks reads each one, finds its order, checks every line, and only asks you about what it can't settle.">
    {!typed && <Drop send={readFiles} accept=".pdf,.png,.jpg,.jpeg" title="Drop invoices here, or choose files" hint="PDF or image, up to 10 MB each. Send as many as you like." label="Invoice files" />}
    {!typed && !aiOn(c.org) && <Note>NewBooks reads PDFs that contain text on this server. Photographs and scans are stored, and you type in the details. Turning on Claude in Settings lets NewBooks read those as well.</Note>}
    <Sect title={typed ? 'Enter a credit note' : 'Or type one in'}>{suppliers.length ? <Open label={typed ? 'Enter the details' : 'Type in an invoice'} open={typed}><InvoiceForm trade={abroad} suppliers={suppliers} accounts={accounts} departments={departments} funds={funds} kept={!reclaims(c.org, c.today)} start={{ kind: typed ? 'credit_note' : 'invoice', supplier: isId(q.supplier) ? q.supplier : null, credits: q.credits }} /></Open> : <p className="empty">Add a supplier first, or upload an invoice and NewBooks will ask you about it.</p>}</Sect>
  </Page>;
}
