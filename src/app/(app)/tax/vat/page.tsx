import Link from 'next/link';
import { excepted, finalise } from '../do';
import { Field, Form, Open, Send } from '@/components/form';
import { STEP, limitOf, linkTo } from '@/components/list';
import { Table } from '@/components/table';
import { Empty, Facts, Go, Note, Page, Sect, Tabs } from '@/components/ui';
import { type Ctx, allowed } from '@/server/context';
import { type VatDoc, type VatException, CLAIM_LEAST, VAT_LIMIT, byClaim, claimLines, coversYear, declared, nextVatPeriod, pastReturns, turnover, vatReturn } from '@/server/domain/tax';
import { VAT_BOXES } from '@/server/reports/control';
import { found, isId, Query, query, screen } from '@/server/session';
import { when } from '@/components/trail';
import { daysBetween, isDay, showDate } from '@/lib/dates';
import { money } from '@/lib/money';

const PATH = '/tax/vat', SHOW: Record<string, [string, VatDoc['type']]> = { sales: ['Sales', 'sale'], purchases: ['Purchases', 'purchase'], entries: ['Other entries', 'entry'] };
/** What someone who isn't registered needs to know: what they don't have to do, and when that would change. */
async function NotRegistered({ c }: { c: Ctx }) {
  const t = await turnover(c, c.today), left = VAT_LIMIT - t, letOff = left < 0 && (c.org.settings.vatException as VatException | undefined);
  return <Page title="VAT" lead={`${c.org.name} isn't registered for VAT, so it charges none and has no return to make. The VAT on what it buys is part of what things cost.`} actions={allowed(c, 'settings.manage') && <Go href="/settings" plain>Add your VAT number</Go>}>
    <Sect title="When you would have to register" lead={`You have to when taxable sales in any 12 months go over ${money(VAT_LIMIT, { round: true })}, within 30 days of the end of that month. You also have to if you expect to sell that much in the next 30 days alone.`}>
      <table className="figures"><caption className="unseen">Sales against the limit</caption><tbody><tr><th scope="row">{`Taxable sales in the 12 months to ${showDate(c.today)}`}</th><td className="n">{money(t)}</td></tr><tr><th scope="row">The limit</th><td className="n">{money(VAT_LIMIT)}</td></tr><tr className={left < 0 ? 'total bad' : 'total'}><th scope="row">{left < 0 ? 'Over the limit by' : 'Left before you have to'}</th><td className="n">{money(Math.abs(left))}</td></tr></tbody></table>
      <p className="more">{c.org.sector === 'business' ? 'This is everything in your sales accounts, less what you invoiced as exempt.' : 'This is what you invoiced, less anything exempt. Grants and donations are left out.'}{' NewBooks checks it every day and tells the finance director if it goes over. '}<a href="https://www.gov.uk/register-for-vat">Read about registering on GOV.UK</a></p>
      {letOff ? <Note tone="good">{`Recorded by ${letOff.by} on ${showDate(letOff.on)} that ${c.org.name} doesn't have to register: ${letOff.why}`}</Note>
        : left < 0 && allowed(c, 'settings.manage') && <Open label="We don't have to register"><p className="sub">HMRC can agree an exception when sales are over the limit only for a while. Sales that are exempt don&apos;t count at all.</p><Form act={excepted}><Field label="Why not" hint="Kept in the audit trail. NewBooks then stops asking."><textarea name="why" rows={2} maxLength={500} required /></Field><div className="buttons"><Send>Record this</Send></div></Form></Open>}
    </Sect>
  </Page>;
}
const owed = (p: number, claim = false) => (p === 0 ? `Nothing to ${claim ? 'claim' : 'pay'}` : `${money(Math.abs(p))} to ${p > 0 ? 'pay' : 'reclaim'}`);
export default async function Vat({ searchParams }: { searchParams: Query }) {
  const c = await screen('tax.view', 'tax'), q = await query(searchParams), past = await pastReturns(c), old = isId(q.return) ? past.find((r) => r.id === q.return) : undefined;
  const next = await nextVatPeriod(c), start = !old && isDay(q.start ?? '') ? q.start! : next.start, end = !old && isDay(q.end ?? '') ? q.end! : next.end;
  const v = old ? { ...old.boxes, docs: await declared(c, old) } : await found(vatReturn(c, start, end)), over = v.end < c.today, edit = allowed(c, 'tax.edit'), n = limitOf(q);
  const counts = Object.fromEntries(Object.entries(SHOW).map(([k, [, t]]) => [k, v.docs.filter((d) => d.type === t).length])), show = q.show && SHOW[q.show] ? q.show : counts.sales || !counts.purchases ? 'sales' : 'purchases', docs = v.docs.filter((d) => d.type === SHOW[show][1]).reverse(), late = daysBetween(c.today, v.due);
  if (!c.org.vat_number && c.org.sector !== 'academy' && !v.docs.some((d) => d.vat) && !past.length) return <NotRegistered c={c} />;
  const claim = old ? !!old.boxes.claim : byClaim(c.org, end), what = claim ? 'claim' : 'return', lines = claim ? (await claimLines(c, v.docs)).reverse() : [];
  return <Page title={old ? `VAT ${what} to ${showDate(old.end_date)}` : `VAT ${what}`} back={old && { href: PATH, label: byClaim(c.org, c.today) ? 'VAT claim' : 'VAT return' }} lead={`${owed(v.box5, claim)} for ${showDate(v.start)} to ${showDate(v.end)}${!old && !over ? ', so far' : ''}. ${old ? `Finalised by ${old.by ?? 'NewBooks'} on ${when(old.finalised_at)}.` : claim ? `${c.org.name} isn't registered, so it is claimed on HMRC's form VAT126.` : `The return and any payment are due by ${showDate(v.due)}${late >= 0 && late <= 31 ? `, in ${late} day${late === 1 ? '' : 's'}` : late < 0 ? `, ${-late} days ago` : ''}.`}`}>
    {!old && <form className="filters" action={PATH}><label className="field"><span>From</span><input type="date" name="start" defaultValue={start} /></label><label className="field"><span>To</span><input type="date" name="end" defaultValue={end} /></label><button className="btn" type="submit">Show</button></form>}
    <div className="main-side">
      <div>
        {claim ? <table className="figures"><caption className="unseen">The claim</caption><tbody><tr><th scope="row">{`VAT on ${lines.length} purchase${lines.length === 1 ? '' : 's'}`}</th><td className="n">{money(v.box4)}</td></tr>{v.box1 !== 0 && <tr><th scope="row">VAT on sales</th><td className="n">{money(-v.box1)}</td></tr>}<tr className="total"><th scope="row">VAT to claim back</th><td className="n">{money(-v.box5)}</td></tr></tbody></table> : <table className="boxes"><caption className="unseen">The nine boxes</caption><tbody>{VAT_BOXES.map((what, i) => { const p = (v as unknown as Record<string, number>)[`box${i + 1}`]; return <tr key={what} className={i === 4 ? 'due' : undefined}><th scope="row"><span>{i + 1}</span>{i === 4 ? (p < 0 ? 'VAT to reclaim' : 'VAT to pay') : what}</th><td className="n">{money(i === 4 ? Math.abs(p) : p, { symbol: false })}</td></tr>; })}</tbody></table>}
      </div>
      <div>
        {!old && <Sect title={over ? 'Finalise' : 'Before it can be finalised'}>
          {v.warnings.length > 0 && <ul className="prose">{v.warnings.map((w) => <li key={w}>{w}</li>)}</ul>}
          {v.difference === 0 ? <Note tone="good">These documents agree with the VAT accounts in the ledger.</Note> : <Note tone="bad">{`The VAT accounts say ${owed(v.ledger)}, which is ${money(Math.abs(v.difference))} different. Find the difference before finalising.`}</Note>}
          {over && edit && v.difference === 0 && (!claim || v.box5 < 0) && <Form act={finalise} sure={`${claim && -v.box5 < CLAIM_LEAST && !coversYear(v.start, v.end) ? `HMRC takes a claim under ${money(CLAIM_LEAST, { round: true })} only if it covers at least 12 months. ` : ''}Finalise the ${what} to ${showDate(v.end)}? Its documents are then marked as ${claim ? 'claimed' : 'declared'} and can't go on another one.`}><input type="hidden" name="start" value={start} /><input type="hidden" name="end" value={end} /><div className="buttons"><Send>{`Finalise this ${what}`}</Send></div></Form>}
          {claim ? <p className="sub">NewBooks works out the claim but doesn&apos;t send it. Form VAT126 asks for the details below, in one spreadsheet when there are six invoices or more.</p>
            : <p className="sub">NewBooks works out the return but doesn&apos;t send it. HMRC takes the nine figures through Making Tax Digital software. It goes by invoice dates, and doesn&apos;t cover the Flat Rate Scheme, cash accounting, reverse charges or VAT on imports.</p>}
        </Sect>}
        {old && <Sect title="Details"><Facts items={[['Due', !claim && showDate(v.due)], ['Finalised', `${when(old.finalised_at)}, ${old.by ?? 'NewBooks'}`], ['Ledger entry', old.journal && <Link href={`/ledger/journals/${old.journal_id}`}>{old.journal}</Link>]]} /><p className="sub">{`Finalised here means the figures are fixed. ${claim ? 'You send them to HMRC on form VAT126.' : 'Sending them to HMRC is done in your Making Tax Digital software.'}`}</p></Sect>}
      </div>
    </div>
    <Sect title="What it is made of" aside={<Link href={`/reports/vat-transactions?from=${v.start}&to=${v.end}`}>{claim ? 'Open the list for form VAT126' : 'Open as a report'}</Link>}>
      {claim ? <><Table caption="Purchases on the claim" rows={lines.slice(0, n)} href={(l) => l.href} cols={[{ key: 'number', label: 'Invoice' }, { key: 'party', label: 'Supplier', cell: (l) => <>{l.party}<span className="sub">{l.vatNumber ?? 'No VAT number recorded'}</span></> }, { key: 'date', label: 'Date', kind: 'date' }, { key: 'what', label: 'What it was for', wide: true }, { key: 'vat', label: 'VAT', kind: 'money' }]} empty="There is no VAT to claim in these dates." />
        {lines.length > n && <p className="more">{`The newest ${n} of ${lines.length} are shown. `}<Link href={linkTo(PATH, { ...q, n: String(n + STEP * 4) })} scroll={false}>Show more</Link></p>}</> : <>
      <Tabs label="Documents" on={show} items={Object.entries(SHOW).filter(([k]) => counts[k] || k !== 'entries').map(([k, [label]]) => ({ key: k, href: linkTo(PATH, { ...q, show: k, n: null }), label, count: counts[k] }))} />
      <Table caption="Documents on the return" rows={docs.slice(0, n)} href={(d) => d.href} cols={[{ key: 'number', label: show === 'entries' ? 'Entry' : 'Invoice' }, { key: 'party', label: show === 'entries' ? 'What it is' : show === 'sales' ? 'Customer' : 'Supplier', cell: (d) => (d.direct ? <>{d.party}<span className="sub">Not from an invoice</span></> : d.party) }, { key: 'date', label: 'Date', kind: 'date' }, { key: 'late', label: 'Note', cell: (d) => (d.late ? 'From an earlier period' : '') }, ...(show === 'entries' ? [] : [{ key: 'net', label: 'Before VAT', kind: 'money' as const }]), { key: 'vat', label: 'VAT', kind: 'money' }]} empty="Nothing of this kind is on the return." />
      {show === 'entries' && docs.length > 0 && <p className="more">These are journals posted straight to a VAT account. They count in boxes 1 and 4 only.</p>}
      {docs.length > n && <p className="more">{`The newest ${n} of ${docs.length} are shown. `}<Link href={linkTo(PATH, { ...q, show, n: String(n + STEP * 4) })} scroll={false}>Show more</Link></p>}</>}
    </Sect>
    {!old && <Sect title={claim ? 'Finalised claims' : 'Finalised returns'}>{past.length ? <Table caption="Finalised returns" rows={past} href={(r) => `${PATH}?return=${r.id}`} cols={[{ key: 'end_date', label: 'Period', cell: (r) => `${showDate(r.start_date)} to ${showDate(r.end_date)}` }, { key: 'box5', label: 'Result', cell: (r) => owed(r.boxes.box5, r.boxes.claim) }, { key: 'by', label: 'Finalised by' }]} /> : <Empty>{`No ${what} has been finalised in NewBooks yet.`}</Empty>}</Sect>}
  </Page>;
}
