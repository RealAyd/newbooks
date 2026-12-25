import Link from 'next/link';
import { Chart } from '@/components/chart';
import { Filters, Form, Open, Send } from '@/components/form';
import { Print } from '@/components/print';
import { ResultTable } from '@/components/table';
import { Get, Go, Note, Page } from '@/components/ui';
import { allowed } from '@/server/context';
import { type Section, pack, packPeriods } from '@/server/reports/pack';
import { found, idOf, isId, query, Query, screen } from '@/server/session';
import { money } from '@/lib/money';
import { full } from '@/lib/words';
import { redirect } from 'next/navigation';
import { note } from '../do';

export default async function PackPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Query }) {
  const c = await screen(['reports.view', 'ledger.view']), id = await idOf(params), q = await query(searchParams);
  if (isId(q.month) && q.month !== id) redirect(`/pack/${q.month}`);
  const p = await found(pack(c, id)), months = await packPeriods(c), edit = allowed(c, 'packs.edit');
  const part = (s: Section) => <section key={s.id} id={s.id} className="pack-part">
    <h2>{s.title}</h2><p className="pack-says">{full(s.headline)}</p>
    {s.points.length > 0 && <ul className="pack-points">{s.points.map((x, i) => <li key={i} className={x.tone}>{x.lead && <b>{x.href ? <Link href={x.href}>{x.lead}</Link> : x.lead}{'. '}</b>}{x.text}{x.href && !x.lead && <> <Link href={x.href} className="no-print">See the detail</Link></>}</li>)}</ul>}
    {s.chart && <Chart chart={s.chart} />}
    {s.table && s.table.rows.length > 0 && <div className="report pack-table"><ResultTable result={s.table} caption={s.title} /></div>}
    {(s.note || edit) && <div className="pack-note">{s.note && <blockquote><p>{s.note}</p>{s.noteBy && <footer>{s.noteBy}</footer>}</blockquote>}
      {edit && <Open label={s.note ? 'Edit this note' : 'Add a note'}><Form act={note} keep className="wide-form"><input type="hidden" name="period" value={p.period.id} /><input type="hidden" name="section" value={s.id} /><label className="field"><span>{`Your note on ${s.title.toLowerCase()}`}</span><textarea name="body" rows={4} defaultValue={s.note} maxLength={5000} /></label><div className="buttons"><Send>Save the note</Send></div></Form></Open>}</div>}
    <p className="pack-from no-print">{s.more && <Link href={s.more.href}>{s.more.label}</Link>}<span>{`Worked out from: ${s.sources.map((x, i) => (i ? x.replace(/^([A-Z])(?=[a-z])/, (l) => l.toLowerCase()) : x)).join('; ').replace(/\.$/, '')}.`}</span></p>
  </section>;
  return <Page title={p.name} lead={p.organisation} actions={<><Get href={`/api/pack/${id}?as=pptx`}>Download the presentation</Get><a className="btn" href={`/api/pack/${id}?as=xlsx`} download>Excel</a><Print>Print or save as PDF</Print></>}>
    <Filters action={`/pack/${id}`}><label className="field"><span>Month</span><select name="month" defaultValue={id}>{months.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</select></label><noscript><button className="btn" type="submit">Show</button></noscript></Filters>
    {p.draft && <Note tone="hold">{p.draft} {allowed(c, 'period.close') && <Go href={`/close?period=${id}`} plain>Go to month end</Go>}</Note>}
    <div className="strip pack-strip">{p.figures.map((f) => <Link key={f.label} href={f.href}><span>{f.label}</span><b>{money(f.value, { round: true })}</b><small className={f.tone ?? undefined}>{f.says}</small></Link>)}</div>
    <div className="pack">
      <nav aria-label="In this pack" className="pack-list no-print"><ol>{p.sections.map((s) => <li key={s.id}><a href={`#${s.id}`}>{s.title}</a></li>)}</ol></nav>
      <div>{p.sections.map(part)}</div>
    </div>
  </Page>;
}
