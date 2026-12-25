import Link from 'next/link';
import { Field } from '@/components/form';
import { Page, Sect } from '@/components/ui';
import { AREAS, available } from '@/server/reports';
import { sets } from '@/server/reports/sets';
import { Query, query, screen } from '@/server/session';

export default async function Reports({ searchParams }: { searchParams: Query }) {
  const c = await screen('reports.view'), q = await query(searchParams), find = (q.q ?? '').trim().toLowerCase(), all = available(c);
  const list = all.filter((r) => !find || `${r.title} ${r.what} ${r.area}`.toLowerCase().includes(find)), groups = AREAS.map((a) => ({ area: a, reports: list.filter((r) => r.area === a) })).filter((g) => g.reports.length), packs = find ? [] : sets(c);
  const months = packs.length ? await c.db.q<{ id: string; name: string }>("select p.id, p.name from periods p where p.org_id = $1 and p.start_date <= $2 and exists (select 1 from journals j where j.period_id = p.id and j.status = 'posted') order by (p.end_date < $2) desc, p.start_date desc limit 18", [c.org.id, c.today]) : [];
  return <Page title="Reports" lead={`${all.length} reports you can open, each linked to the transactions behind it. All of them download as a spreadsheet.`}>
    <form className="filters" action="/reports"><label className="field search"><span>Find a report</span><input type="search" name="q" defaultValue={q.q} placeholder="Overdue, VAT, licences" /></label><button className="btn" type="submit">Find</button></form>
    {!groups.length && <p className="empty">No report matches that. <Link href={`/ask?q=${encodeURIComponent(q.q ?? '')}`}>Ask it as a question instead</Link></p>}
    <div className="catalogue">{groups.map((g) => <section key={g.area}><h2>{g.area}</h2><ul>{g.reports.map((r) => <li key={r.id}><Link href={`/reports/${r.id}`}>{r.title}</Link><p>{`${r.what}.`}</p></li>)}</ul></section>)}</div>
    {months.length > 0 && <Sect title="Several reports in one workbook" lead="Each set is a spreadsheet with one report on each sheet.">
      <ul className="auto-list sets">{packs.map((s) => <li key={s.id}><div><b>{s.title}</b><p>{`${s.what}. ${s.reports.length} reports.`}</p></div><form action={`/api/report-sets/${s.id}`} className="inline"><Field label="Month"><select name="month" defaultValue={months[0].id} aria-label={`Month for ${s.title}`}>{months.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</select></Field><button type="submit" className="btn">Download</button></form></li>)}</ul>
    </Sect>}
  </Page>;
}
