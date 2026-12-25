import Link from 'next/link';
import { Table } from '@/components/table';
import { Get, Note, Page, Sect, Tell } from '@/components/ui';
import { UserError, allowed } from '@/server/context';
import { POPULATIONS, Sample, howSelected, populations, sample, sampleChoice } from '@/server/domain/auditing';
import { Query, query, screen } from '@/server/session';
import { money, pctText } from '@/lib/money';
import { upper } from '@/lib/words';

export default async function Samples({ searchParams }: { searchParams: Query }) {
  const c = await screen('audit.view', 'audit'), q = await query(searchParams), k = sampleChoice(c, q), asks = allowed(c, 'audit.request');
  let s: Sample | null = null, wrong = '';
  try { s = await sample(c, k); } catch (e) { if (!(e instanceof UserError)) throw e; wrong = e.message; }
  const gaps = s ? s.items.filter((i) => i.gaps.length).length : 0, link = new URLSearchParams({ of: k.population, by: k.method, from: k.from, to: k.to, size: String(k.size), seed: String(k.seed) });
  return <Page title="Samples" lead="Choose records to test. Each one is checked against its documents, approvals and ledger entries as it is selected." actions={s && s.items.length > 0 && <Get href={`/api/evidence/sample?${link}`}>{s.items.length === 1 ? 'Download the evidence' : `Download the evidence for all ${s.items.length}`}</Get>}>
    <form className="filters" action="/audit/samples">
      <label className="field"><span>Records</span><select name="of" defaultValue={k.population}>{populations(c).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>
      <label className="field"><span>From</span><input type="date" name="from" required defaultValue={k.from} /></label>
      <label className="field"><span>To</span><input type="date" name="to" required defaultValue={k.to} /></label>
      <label className="field"><span>How to choose</span><select name="by" defaultValue={k.method}><option value="largest">The largest</option><option value="random">At random</option></select></label>
      <label className="field"><span>How many</span><input type="number" name="size" min="1" max="100" required defaultValue={k.size} /></label>
      <label className="field"><span>Starting number</span><input type="number" name="seed" min="0" max="4294967295" defaultValue={k.seed} title="Used only for a random sample" /></label>
      <button className="btn main" type="submit">Select</button>
    </form>
    {wrong && <Note tone="bad">{wrong}</Note>}
    {s && <>
      {s.items.length > 0 && <Note tone={gaps ? 'hold' : 'good'}><p>{`${gaps ? `${gaps} of the ${s.items.length} ${gaps === 1 ? 'has' : 'have'} something missing.` : s.items.length === 1 ? 'The evidence for it is complete.' : `The evidence for all ${s.items.length} is complete.`} ${howSelected(s)}${s.value ? ` That is ${pctText(s.covered / s.value * 100, 0)} of the value.` : ''}`}</p></Note>}
      <Sect title={POPULATIONS[s.population]}>
        <Table caption="The sample" rows={s.items} href={(i) => (i.type === 'journal' ? i.href : `/trail/${i.type}/${i.id}`)} cols={[{ key: 'number', label: 'Reference' }, { key: 'party', label: s.population === 'manual' ? 'What it was for' : s.population === 'sales' ? 'Customer' : s.population === 'pay' ? 'Person' : 'Supplier', wide: true }, { key: 'date', label: 'Date', kind: 'date' }, { key: 'gaps', label: 'Evidence', wide: true, cell: (i) => (i.gaps.length ? <Tell tone="hold">{upper(i.gaps.join(', '))}</Tell> : <Tell tone="good">Complete</Tell>) }, { key: 'amount', label: 'Amount', kind: 'money' }, ...(asks ? [{ key: 'ask', label: '', cell: (i: Sample['items'][number]) => <Link href={`/audit/new?about=${encodeURIComponent(i.number)}`}>Ask about this</Link> }] : [])]} total={s.items.length > 1 ? { number: 'Total', amount: money(s.covered, { symbol: false }) } : undefined} empty={`No ${POPULATIONS[s.population].toLowerCase()} were recorded between these dates.`} />
      </Sect>
    </>}
  </Page>;
}
