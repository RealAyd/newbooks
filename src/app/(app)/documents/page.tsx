import Link from 'next/link';
import { linkTo } from '@/components/list';
import { Table } from '@/components/table';
import { Empty, Go, Page, Sect } from '@/components/ui';
import { allowed, hasModule } from '@/server/context';
import { findRecords, nameHit } from '@/server/domain/auditing';
import { type Found, RECORDS, mayFile, search } from '@/server/domain/documents';
import { searchArchive } from '@/server/domain/migration';
import { Query, query, screen } from '@/server/session';
import { isDay } from '@/lib/dates';

const PATH = '/documents', MOST = 60;
export default async function Search({ searchParams }: { searchParams: Query }) {
  const c = await screen('documents.view'), q = await query(searchParams), text = (q.q ?? '').trim().slice(0, 200), from = isDay(q.from ?? '') ? q.from! : undefined, to = isDay(q.to ?? '') ? q.to! : undefined, kind = RECORDS.find((k) => k === q.kind), archive = q.kind === 'archive', n = Math.min(200, Number(q.n) || MOST);
  const [hits, exact, old, latest, [moved]] = await Promise.all([
    text && !archive ? search(c, text, n, { from, to, kind, pay: true }) : [], text && !archive ? findRecords(c, text, true) : [],
    archive || (text && !kind) ? searchArchive(c, text, n + 1, { from, to }) : [],
    text || archive ? [] : c.db.q<Found>(`select 'Document' as type, d.id::text, d.filename as title, left(regexp_replace(coalesce(d.text_content,''), '\\s+', ' ', 'g'), 110) as detail, d.on_date as date, null as amount, '/documents/' || d.id as href from documents d where d.org_id = $1 and ${mayFile(c)} order by d.uploaded_at desc, d.id limit 20`, [c.org.id]),
    c.db.q<{ n: number; first: string | null; last: string | null }>('select count(*) as n, min(date) as first, max(date) as last from archive_lines where org_id = $1', [c.org.id]),
  ]);
  const cols = [{ key: 'title', label: 'Record' }, { key: 'type', label: 'Type' }, { key: 'detail', label: 'Detail', wide: true }, { key: 'date', label: 'Date', kind: 'date' as const }, { key: 'amount', label: 'Amount', kind: 'money' as const }];
  return <Page title="Search records" lead={`Suppliers, customers, invoices, orders, payments, contracts, journals and the words inside stored files${moved.n ? `, with ${moved.n.toLocaleString('en-GB')} entries from your old system` : ''}.`} actions={allowed(c, 'ap.process') && hasModule(c.org, 'payables') && <Go href="/payables/add" plain>Add documents</Go>}>
    <form className="filters" action={PATH}>
      <label className="field search"><span>Find</span><input type="search" name="q" defaultValue={text} placeholder="Roof repair, ND-2005, Ashdown" autoFocus={!text} /></label>
      <label className="field"><span>Type</span><select name="kind" defaultValue={archive ? 'archive' : kind ?? ''}><option value="">Everything</option>{RECORDS.map((k) => <option key={k}>{k}</option>)}{moved.n > 0 && <option value="archive">Entries from your old system</option>}</select></label>
      <label className="field"><span>From</span><input type="date" name="from" defaultValue={from} /></label><label className="field"><span>To</span><input type="date" name="to" defaultValue={to} /></label>
      <button className="btn main" type="submit">Find</button>
    </form>
    {exact.map((h) => <p className="more" key={h.id}><Link href={`/trail/${h.type}/${h.id}`}>{`See everything connected to ${exact.length > 1 ? nameHit(h) : h.label}`}</Link>{h.type === 'pay_run' || h.type === 'payslip' ? ', from the payslips to the bank.' : ', from the request to the bank.'}</p>)}
    {text || archive ? <>
      {hits.length > 0 && <Table caption={`Records that mention ${text}`} rows={hits} href={(r) => r.href} cols={cols} />}
      {hits.length === n && n < 200 && <p className="more">{`The newest ${n} are shown. `}<Link href={linkTo(PATH, { ...q, n: '200' })} scroll={false}>Show more</Link></p>}
      {!hits.length && !old.length && !exact.length && <Empty>{text ? `Nothing mentions “${text}”${from || to || kind || archive ? ' with those choices' : ''}. Try fewer words, or a reference such as PO-00045.` : 'Nothing was brought across from an old system for those dates.'}</Empty>}
      {old.length > 0 && <Sect title="From your old system" lead="Brought across when you moved. These are kept for reference and aren't part of these accounts."><Table caption="Entries from the old system" rows={old.slice(0, n)} keyOf={(r) => String(r.id)} cols={[{ key: 'reference', label: 'Reference' }, { key: 'party', label: 'Who' }, { key: 'description', label: 'Description', wide: true }, { key: 'account', label: 'Old account' }, { key: 'date', label: 'Date', kind: 'date' }, { key: 'amount', label: 'Amount', kind: 'money' }]} />{old.length > n && <p className="more">{`The newest ${n} are shown. `}{n < 200 ? <Link href={linkTo(PATH, { ...q, n: '200' })} scroll={false}>Show more</Link> : 'Add a word or shorter dates to see others.'}</p>}</Sect>}
    </> : <Sect title="Files added lately"><Table caption="Files added lately" rows={latest} href={(r) => r.href} cols={[{ key: 'title', label: 'File' }, { key: 'detail', label: 'Starts with', wide: true }, { key: 'date', label: 'Added', kind: 'date' }]} empty="No files are stored yet. They arrive with invoices, or you can add them to any record." /></Sect>}
  </Page>;
}
