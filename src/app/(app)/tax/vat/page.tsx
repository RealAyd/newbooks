import Link from 'next/link';
import { ask, before, chase, connect, excepted, finalise, imported, sendReturn } from '../do';
import { Device } from '@/components/device';
import { Field, Form, Open, Send } from '@/components/form';
import { STEP, limitOf, linkTo } from '@/components/list';
import { Table } from '@/components/table';
import { Empty, Facts, Go, Note, Page, Sect, Tabs, Tell } from '@/components/ui';
import type { Link as Connection } from '@/server/connect/links';
import { isTest, missing } from '@/server/connect/services';
import { type Ctx, allowed } from '@/server/context';
import { type VatBefore, type VatDoc, type VatException, CLAIM_LEAST, VAT_LIMIT, byClaim, claimLines, coversYear, declared, movedDuring, nextVatPeriod, partOf, pastReturns, turnover, vatReturn } from '@/server/domain/tax';
import { type AtHmrc, DECLARATION, type Filing, FOR_CLIENT, atHmrc, owedNow, saidBy, vatFilings, vatLink } from '@/server/domain/vat-filing';
import { VAT_BOXES } from '@/server/reports/control';
import { found, isId, Query, query, screen } from '@/server/session';
import { when } from '@/components/trail';
import { addMonths, daysBetween, isDay, showDate, showMonth, startOfMonth } from '@/lib/dates';
import { money } from '@/lib/money';
import { oneOf } from '@/lib/pick';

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
/** What HMRC says, or how to have NewBooks ask it. */
function Hmrc({ c, l, a, start, end }: { c: Ctx; l: Connection | null; a: AtHmrc | null; start: string; end: string }) {
  const send = allowed(c, 'tax.file'), why = missing('hmrc_vat', c.org), open = a?.periods.filter((x) => x.status === 'O') ?? [], first = open[0], left = owedNow(a), paid = a?.paid.toSorted((x, y) => ((x.on ?? '') < (y.on ?? '') ? 1 : -1))[0], this_ = a?.periods.find((x) => x.start === start && x.end === end);
  if (!l) return <Sect title="Sending returns to HMRC">
    <p className="sub">{send ? 'Connect once, and each return goes to HMRC from here with one press. HMRC asks you to agree on its own page, for 18 months at a time.' : 'NewBooks can send each return once a finance manager, a finance director or your accountant has connected it to HMRC.'} The law has software tell HMRC about the device it is used from, such as its screen size and internet address, every time.</p>
    {why ? <p className="sub">{why}</p> : send && <Form act={connect} label="Connect to HMRC"><div className="buttons"><Send kind="plain">Connect to HMRC</Send></div></Form>}</Sect>;
  return <Sect title={l.practice ? 'The practice copy of HMRC' : isTest('hmrc_vat') ? 'HMRC\'s test service' : 'HMRC'}>
    {l.status === 'lapsed' ? <><Note tone="bad">{l.problem}</Note>{send && !why && <Form act={connect} label="Connect to HMRC again"><div className="buttons"><Send>Connect to HMRC again</Send></div></Form>}</> : <>
      {a && <Facts items={[['Next return', first ? `${showDate(first.start)} to ${showDate(first.end)}` : 'None is due'], !!first && ['Due by', showDate(first.due)], ['Owed to HMRC', left > 0 ? money(left) : 'Nothing'], !!paid && ['Last payment', `${money(paid.amount)}${paid.on ? ` on ${showDate(paid.on)}` : ''}`], ['Last asked', when(a.at)]]} />}
      {this_?.status === 'F' ? <Note tone="hold">{`HMRC already has a return for ${showDate(start)} to ${showDate(end)}, sent from somewhere else. Finalise it here too, so that nothing on it is counted again.`}</Note> : first && !this_ && <Note tone="hold">{`HMRC doesn't expect a return for ${showDate(start)} to ${showDate(end)}. It is waiting for ${showDate(first.start)} to ${showDate(first.end)}.`}</Note>}
      <Form act={ask} label="Ask HMRC"><Device now={!a} /><div className="buttons"><Send kind="plain">{a ? 'Ask HMRC again' : 'Get the dates from HMRC'}</Send></div></Form></>}
  </Sect>;
}
/** Sending one finished return, and what came of it. */
function Sending({ c, l, id, f, had }: { c: Ctx; l: Connection | null; id: string; f?: Filing; /** HMRC's own note of a return for these dates. */ had?: AtHmrc['periods'][number] }) {
  const send = allowed(c, 'tax.file'), words = c.role === 'practice_accountant' ? FOR_CLIENT : DECLARATION, to = f?.practice ? 'the practice copy of HMRC' : f?.test ? 'HMRC\'s test service' : 'HMRC';
  if (f?.status === 'accepted') return <Sect title="Sent to HMRC"><Tell tone="good">{`Accepted by ${to}`}</Tell><Facts items={[['Sent', `${when(f.sent_at)}${f.by ? `, by ${f.by}` : ''}`], !!f.receipt && ['Receipt', <span key="r" className="long">{f.receipt}</span>], !!f.reference && ['HMRC\'s reference', f.reference]]} />{saidBy(f) && <p className="sub">{saidBy(f)}</p>}</Sect>;
  if (!f && had?.status === 'F') return <Sect title="HMRC"><Tell tone="good">HMRC has this return</Tell><p className="sub">{`It received one for these dates${had.received ? ` on ${showDate(had.received)}` : ''}. It wasn't sent from here.`}</p></Sect>;
  if (!l || l.status !== 'on') return <Sect title="Sending it to HMRC"><p className="sub">{`Finalised here means the figures are fixed. ${l ? 'Connect to HMRC again to send them from here' : 'Connect to HMRC from the VAT return page to send them from here'}, or enter them in other Making Tax Digital software.`}</p></Sect>;
  if (f && f.status !== 'refused') return <Sect title="Sent to HMRC"><Tell tone="hold">No answer yet</Tell><p className="sub">{`Sent on ${when(f.sent_at)}${f.by ? ` by ${f.by}` : ''}. ${f.problem ?? ''} It won't be sent twice.`}</p>{send && <Form act={chase} label="Ask HMRC whether it arrived"><Device /><input type="hidden" name="return" value={id} /><div className="buttons"><Send>Ask HMRC whether it arrived</Send></div></Form>}</Sect>;
  return <Sect title="Send it to HMRC">{f && <Note tone="bad">{`It was refused on ${when(f.sent_at)}. ${f.problem}`}</Note>}
    {send ? <Form act={sendReturn} label="Send this return to HMRC"><Device /><input type="hidden" name="return" value={id} /><p className="sub">These nine figures go exactly as they are shown here, with the pence left off boxes 6 to 9.</p>
      <label className="tick"><input type="checkbox" name="declared" value={words} required /><span>{words}</span></label><div className="buttons"><Send>{l.practice ? 'Send it to the practice copy of HMRC' : 'Send it to HMRC'}</Send></div></Form> : <p className="sub">A finance manager, a finance director or your accountant can send it.</p>}</Sect>;
}
const owed = (p: number, claim = false) => (p === 0 ? `Nothing to ${claim ? 'claim' : 'pay'}` : `${money(Math.abs(p))} to ${p > 0 ? 'pay' : 'reclaim'}`);
export default async function Vat({ searchParams }: { searchParams: Query }) {
  const c = await screen('tax.view', 'tax'), q = await query(searchParams), past = await pastReturns(c), old = isId(q.return) ? past.find((r) => r.id === q.return) : undefined;
  const next = await nextVatPeriod(c), start = !old && isDay(q.start ?? '') ? q.start! : next.start, end = !old && isDay(q.end ?? '') ? q.end! : next.end;
  const v = old ? { ...old.boxes, docs: await declared(c, old) } : await found(vatReturn(c, start, end)), over = v.end < c.today, edit = allowed(c, 'tax.edit'), n = limitOf(q);
  const counts = Object.fromEntries(Object.entries(SHOW).map(([k, [, t]]) => [k, v.docs.filter((d) => d.type === t).length])), show = oneOf(SHOW, q.show) ?? (counts.sales || !counts.purchases ? 'sales' : 'purchases'), docs = v.docs.filter((d) => d.type === SHOW[show][1]).reverse(), late = daysBetween(c.today, v.due);
  if (!c.org.vat_number && c.org.sector !== 'academy' && !v.docs.some((d) => d.vat) && !past.length) return <NotRegistered c={c} />;
  const moved = old ? null : await movedDuring(c, start, end), had: VatBefore | null = old ? old.boxes.before ?? null : moved?.has ?? null;
  const claim = old ? !!old.boxes.claim : byClaim(c.org, end), what = claim ? 'claim' : 'return', lines = claim ? (await claimLines(c, v.docs)).reverse() : [], online = !claim && !!c.org.vat_number, [l, sent] = online ? await Promise.all([vatLink(c), vatFilings(c)]) : [null, new Map<string, Filing>()], a = atHmrc(l);
  const boxes = (...ks: (keyof VatBefore['boxes'])[]) => ks.map((k) => <Field key={k} label={`${k.slice(3)}. ${VAT_BOXES[Number(k.slice(3)) - 1]}`}><input className="n" name={k} inputMode="decimal" defaultValue={had?.boxes[k] ? money(had.boxes[k], { symbol: false }) : ''} /></Field>);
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
          {over && edit && v.difference === 0 && (!claim || v.box5 < 0) && (!moved || had) && <Form act={finalise} sure={`${claim && -v.box5 < CLAIM_LEAST && !coversYear(v.start, v.end) ? `HMRC takes a claim under ${money(CLAIM_LEAST, { round: true })} only if it covers at least 12 months. ` : ''}Finalise the ${what} to ${showDate(v.end)}? Its documents are then marked as ${claim ? 'claimed' : 'declared'} and can't go on another one.`}><input type="hidden" name="start" value={start} /><input type="hidden" name="end" value={end} /><div className="buttons"><Send>{`Finalise this ${what}`}</Send></div></Form>}
          {claim ? <p className="sub">NewBooks works out the claim but doesn&apos;t send it. Form VAT126 asks for the details below, in one spreadsheet when there are six invoices or more.</p>
            : <p className="sub">It goes by invoice dates, and doesn&apos;t cover the Flat Rate Scheme, cash accounting, the reverse charge for building work, or import VAT that you paid at the border.</p>}
        </Sect>}
        {!old && online && <Hmrc c={c} l={l} a={a} start={start} end={end} />}
        {old && online && <Sending c={c} l={l} id={old.id} f={sent.get(old.id)} had={a?.periods.find((x) => x.start === old.start_date && x.end === old.end_date)} />}
        {old && <Sect title="Details"><Facts items={[['Due', !claim && showDate(v.due)], ['Finalised', `${when(old.finalised_at)}, ${old.by ?? 'NewBooks'}`], ['Ledger entry', old.journal && <Link href={`/ledger/journals/${old.journal_id}`}>{old.journal}</Link>]]} />{claim && <p className="sub">Finalised here means the figures are fixed. You send them to HMRC on form VAT126.</p>}</Sect>}
      </div>
    </div>
    {moved && edit && <Sect title={`${showDate(start)} to ${showDate(moved.end)} is in ${moved.from}`} lead={`Copy these from its VAT report for those dates. They are added to what is here, so that HMRC gets one return for the whole period.`}>
      <Form act={before} keep label={`VAT from ${moved.from}`} className="form"><input type="hidden" name="start" value={start} /><input type="hidden" name="end" value={end} />
        <div className="row">{boxes('box1', 'box4', 'box6', 'box7')}</div>
        <details><summary>Goods traded between Northern Ireland and the EU</summary><div className="row">{boxes('box2', 'box8', 'box9')}</div></details>
        <div className="buttons"><Send kind={had ? 'plain' : 'main'}>{had ? 'Change these' : 'Add to the return'}</Send></div></Form></Sect>}
    <Sect title="What it is made of" aside={<Link href={`/reports/vat-transactions?from=${v.start}&to=${v.end}`}>{claim ? 'Open the list for form VAT126' : 'Open as a report'}</Link>}>
      {claim ? <><Table caption="Purchases on the claim" rows={lines.slice(0, n)} href={(l) => l.href} cols={[{ key: 'number', label: 'Invoice' }, { key: 'party', label: 'Supplier', cell: (l) => <>{l.party}<span className="sub">{l.vatNumber ?? 'No VAT number recorded'}</span></> }, { key: 'date', label: 'Date', kind: 'date' }, { key: 'what', label: 'What it was for', wide: true }, { key: 'vat', label: 'VAT', kind: 'money' }]} empty="There is no VAT to claim in these dates." />
        {lines.length > n && <p className="more">{`The newest ${n} of ${lines.length} are shown. `}<Link href={linkTo(PATH, { ...q, n: String(n + STEP * 4) })} scroll={false}>Show more</Link></p>}</> : <>
      {had && <p className="sub">{partOf(had)}</p>}
      <Tabs label="Documents" on={show} items={Object.entries(SHOW).filter(([k]) => counts[k] || k !== 'entries').map(([k, [label]]) => ({ key: k, href: linkTo(PATH, { ...q, show: k, n: null }), label, count: counts[k] }))} />
      <Table caption="Documents on the return" rows={docs.slice(0, n)} href={(d) => d.href} cols={[{ key: 'number', label: show === 'entries' ? 'Entry' : 'Invoice' }, { key: 'party', label: show === 'entries' ? 'What it is' : show === 'sales' ? 'Customer' : 'Supplier', cell: (d) => (d.direct || d.reverse ? <>{d.party}<span className="sub">{d.reverse ? 'A service you bought from abroad. You account for its VAT here and reclaim it under Purchases.' : 'Not from an invoice'}</span></> : d.party) }, { key: 'date', label: 'Date', kind: 'date' }, { key: 'late', label: 'Note', cell: (d) => (d.late ? 'From an earlier period' : '') }, ...(show === 'entries' ? [] : [{ key: 'net', label: 'Before VAT', kind: 'money' as const }]), { key: 'vat', label: 'VAT', kind: 'money' }]} empty="Nothing of this kind is on the return." />
      {show === 'entries' && docs.length > 0 && <p className="more">These are journals posted straight to a VAT account. They count in boxes 1 and 4 only.</p>}
      {docs.length > n && <p className="more">{`The newest ${n} of ${docs.length} are shown. `}<Link href={linkTo(PATH, { ...q, show, n: String(n + STEP * 4) })} scroll={false}>Show more</Link></p>}</>}
    </Sect>
    {!old && !claim && edit && <Sect title="Import VAT that you put off" lead="When goods come from abroad, you can account for the VAT on the return instead of paying it at the border. HMRC then gives you a statement each month. The amount on it is owed and reclaimed on the same return."><Open label="Enter it from HMRC's statement"><Form act={imported}><div className="row"><Field label="Month of the statement"><select name="month">{[0, 1, 2, 3, 4, 5].map((k) => { const m = addMonths(startOfMonth(c.today), -1 - k); return <option key={m} value={m.slice(0, 7)}>{showMonth(m)}</option>; })}</select></Field><Field label="Import VAT on it"><input name="vat" className="n" inputMode="decimal" required /></Field></div><div className="buttons"><Send>Put it on the return</Send></div></Form></Open></Sect>}
    {!old && <Sect title={claim ? 'Finalised claims' : 'Finalised returns'}>{past.length ? <Table caption="Finalised returns" rows={past} href={(r) => `${PATH}?return=${r.id}`} cols={[{ key: 'end_date', label: 'Period', cell: (r) => `${showDate(r.start_date)} to ${showDate(r.end_date)}` }, { key: 'box5', label: 'Result', cell: (r) => owed(r.boxes.box5, r.boxes.claim) }, { key: 'by', label: 'Finalised by' }, ...(online ? [{ key: 'sent', label: 'HMRC', cell: (r: (typeof past)[number]) => { const f = sent.get(r.id), had = a?.periods.find((x) => x.end === r.end_date && x.status === 'F'); return f?.status === 'accepted' ? 'Accepted' : f && f.status !== 'refused' ? 'Sent, no answer yet' : had ? 'HMRC has it' : l?.status === 'on' ? 'Not sent' : ''; } }] : [])]} /> : <Empty>{`No ${what} has been finalised in NewBooks yet.`}</Empty>}</Sect>}
  </Page>;
}
