import Link from 'next/link';
import { finalise } from '../do';
import { Form, Send } from '@/components/form';
import { STEP, limitOf, linkTo } from '@/components/list';
import { Table } from '@/components/table';
import { Empty, Facts, Go, Note, Page, Sect, Tabs } from '@/components/ui';
import { allowed } from '@/server/context';
import { type VatDoc, declared, nextVatPeriod, pastReturns, vatReturn } from '@/server/domain/tax';
import { VAT_BOXES } from '@/server/reports/control';
import { found, isId, Query, query, screen } from '@/server/session';
import { when } from '@/components/trail';
import { daysBetween, isDay, showDate } from '@/lib/dates';
import { money } from '@/lib/money';

const PATH = '/tax/vat', SHOW: Record<string, [string, VatDoc['type']]> = { sales: ['Sales', 'sale'], purchases: ['Purchases', 'purchase'], entries: ['Other entries', 'entry'] };
const owed = (p: number) => (p === 0 ? 'Nothing to pay' : `${money(Math.abs(p))} to ${p > 0 ? 'pay' : 'reclaim'}`);
export default async function Vat({ searchParams }: { searchParams: Query }) {
  const c = await screen('tax.view', 'tax'), q = await query(searchParams), past = await pastReturns(c), old = isId(q.return) ? past.find((r) => r.id === q.return) : undefined;
  const next = await nextVatPeriod(c), start = !old && isDay(q.start ?? '') ? q.start! : next.start, end = !old && isDay(q.end ?? '') ? q.end! : next.end;
  const v = old ? { ...old.boxes, docs: await declared(c, old) } : await found(vatReturn(c, start, end)), over = v.end < c.today, edit = allowed(c, 'tax.edit'), n = limitOf(q);
  const counts = Object.fromEntries(Object.entries(SHOW).map(([k, [, t]]) => [k, v.docs.filter((d) => d.type === t).length])), show = q.show && SHOW[q.show] ? q.show : counts.sales || !counts.purchases ? 'sales' : 'purchases', docs = v.docs.filter((d) => d.type === SHOW[show][1]).reverse(), late = daysBetween(c.today, v.due);
  if (!c.org.vat_number && !v.docs.some((d) => d.vat) && !past.length) return <Page title="VAT return" lead={`${c.org.name} has no VAT number, and nothing recorded so far has VAT on it.`}>{allowed(c, 'settings.manage') && <p><Go href="/settings" plain>Add your VAT number</Go></p>}</Page>;
  return <Page title={old ? `VAT return to ${showDate(old.end_date)}` : 'VAT return'} back={old && { href: PATH, label: 'VAT return' }} lead={`${owed(v.box5)} for ${showDate(v.start)} to ${showDate(v.end)}${!old && !over ? ', so far' : ''}. ${old ? `Finalised by ${old.by ?? 'NewBooks'} on ${when(old.finalised_at)}.` : `The return and any payment are due by ${showDate(v.due)}${late >= 0 && late <= 31 ? `, in ${late} day${late === 1 ? '' : 's'}` : late < 0 ? `, ${-late} days ago` : ''}.`}`}>
    {!old && <form className="filters" action={PATH}><label className="field"><span>From</span><input type="date" name="start" defaultValue={start} /></label><label className="field"><span>To</span><input type="date" name="end" defaultValue={end} /></label><button className="btn" type="submit">Show</button></form>}
    <div className="main-side">
      <div>
        <table className="boxes"><caption className="unseen">The nine boxes</caption><tbody>{VAT_BOXES.map((what, i) => { const p = (v as unknown as Record<string, number>)[`box${i + 1}`]; return <tr key={what} className={i === 4 ? 'due' : undefined}><th scope="row"><span>{i + 1}</span>{i === 4 ? (p < 0 ? 'VAT to reclaim' : 'VAT to pay') : what}</th><td className="n">{money(i === 4 ? Math.abs(p) : p, { symbol: false })}</td></tr>; })}</tbody></table>
      </div>
      <div>
        {!old && <Sect title={over ? 'Finalise' : 'Before it can be finalised'}>
          {v.warnings.length > 0 && <ul className="prose">{v.warnings.map((w) => <li key={w}>{w}</li>)}</ul>}
          {v.difference === 0 ? <Note tone="good">These documents agree with the VAT accounts in the ledger.</Note> : <Note tone="bad">{`The VAT accounts say ${owed(v.ledger)}, which is ${money(Math.abs(v.difference))} different. Find the difference before finalising.`}</Note>}
          {over && edit && v.difference === 0 && <Form act={finalise} sure={`Finalise the return to ${showDate(v.end)}? Its documents are then marked as declared and can't go on another return.`}><input type="hidden" name="start" value={start} /><input type="hidden" name="end" value={end} /><div className="buttons"><Send>Finalise this return</Send></div></Form>}
          <p className="sub">NewBooks works out the return but doesn&apos;t send it. HMRC takes the nine figures through Making Tax Digital software.</p>
        </Sect>}
        {old && <Sect title="Details"><Facts items={[['Due', showDate(v.due)], ['Finalised', `${when(old.finalised_at)}, ${old.by ?? 'NewBooks'}`], ['Ledger entry', old.journal && <Link href={`/ledger/journals/${old.journal_id}`}>{old.journal}</Link>]]} /><p className="sub">Finalised here means the figures are fixed. Sending them to HMRC is done in your Making Tax Digital software.</p></Sect>}
      </div>
    </div>
    <Sect title="What it is made of" aside={!old && <Link href={`/reports/vat-transactions?from=${v.start}&to=${v.end}`}>Open as a report</Link>}>
      <Tabs label="Documents" on={show} items={Object.entries(SHOW).filter(([k]) => counts[k] || k !== 'entries').map(([k, [label]]) => ({ key: k, href: linkTo(PATH, { ...q, show: k, n: null }), label, count: counts[k] }))} />
      <Table caption="Documents on the return" rows={docs.slice(0, n)} href={(d) => d.href} cols={[{ key: 'number', label: show === 'entries' ? 'Entry' : 'Invoice' }, { key: 'party', label: show === 'entries' ? 'What it is' : show === 'sales' ? 'Customer' : 'Supplier' }, { key: 'date', label: 'Date', kind: 'date' }, { key: 'late', label: 'Note', cell: (d) => (d.late ? 'From an earlier period' : '') }, ...(show === 'entries' ? [] : [{ key: 'net', label: 'Before VAT', kind: 'money' as const }]), { key: 'vat', label: 'VAT', kind: 'money' }]} empty="Nothing of this kind is on the return." />
      {docs.length > n && <p className="more">{`The newest ${n} of ${docs.length} are shown. `}<Link href={linkTo(PATH, { ...q, show, n: String(n + STEP * 4) })} scroll={false}>Show more</Link></p>}
    </Sect>
    {!old && <Sect title="Finalised returns">{past.length ? <Table caption="Finalised returns" rows={past} href={(r) => `${PATH}?return=${r.id}`} cols={[{ key: 'end_date', label: 'Period', cell: (r) => `${showDate(r.start_date)} to ${showDate(r.end_date)}` }, { key: 'box5', label: 'Result', cell: (r) => owed(r.boxes.box5) }, { key: 'by', label: 'Finalised by' }]} /> : <Empty>No return has been finalised in NewBooks yet.</Empty>}</Sect>}
  </Page>;
}
