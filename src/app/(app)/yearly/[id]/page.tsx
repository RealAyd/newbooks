import Link from 'next/link';
import { approve, deferred, drop, file as fileThem, filedElsewhere, house, houseAsk, houseHas, kind, tax, unapprove } from './do';
import { Field, Form, Over, Secret, Send } from '@/components/form';
import { Table } from '@/components/table';
import { Facts, Get, Go, Note, Page, Sect, Tell, type Tone } from '@/components/ui';
import { CheckList } from '@/components/yearly';
import { allowed } from '@/server/context';
import { type Filed, accountsSent, isLost } from '@/server/domain/accounts-filing';
import { inOffice } from '@/server/domain/company';
import { alsoChanges, checks, fold, made, years } from '@/server/domain/yearly';
import { ASKED, totals } from '@/server/filing/figures';
import { HEADINGS, type Heading } from '@/server/filing/headings';
import { found, idOf, screen } from '@/server/session';
import { dayOf, longDate, showDate } from '@/lib/dates';
import { money } from '@/lib/money';

/** When Companies House says it received something. It gives the time in its own words, without saying where the clock is. */
const received = (at: string | null | undefined): string => (at && /^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(at) ? ` on ${showDate(at.slice(0, 10))} at ${at.slice(11, 16)}` : '');
/** What became of accounts that were sent. */
function Outcome({ f }: { f: Filed }) {
  const [tone, text]: [Tone, string] = f.elsewhere ? ['quiet', 'Filed another way'] : f.status === 'accepted' ? ['good', 'Accepted'] : f.status === 'refused' ? (f.answer.rejects?.length ? ['bad', 'Rejected'] : f.answer.faults?.length ? ['bad', 'Turned away'] : ['quiet', 'Never arrived'])
    : isLost(f) ? ['hold', 'No answer came back'] : f.answer.parked ? ['hold', 'Set aside'] : ['wait', 'Being examined'];
  return <Tell tone={tone}>{text}</Tell>;
}
const says = (f: Filed): string => (f.elsewhere ? 'They were filed another way.' : f.status === 'accepted' ? `Companies House received them${received(f.answer.at)} and has accepted them.${f.answer.byHand ? ' Somebody asked Companies House and recorded that here.' : ''}`
  : f.problem ?? (f.status === 'waiting' ? `Companies House received them${received(f.answer.at)} and is examining them, which can take a few days. NewBooks goes on asking.` : 'They are on their way.'));
const pounds = (n: number | null | undefined): string => (n === null || n === undefined ? '' : `${n < 0 ? '-' : ''}${money(Math.abs(n) * 100, { round: true })}`);
export default async function Accounts({ params }: { params: Promise<{ id: string }> }) {
  const c = await screen('tax.view', 'tax'), id = await idOf(params), m = await found(made(c, id)), list = await checks(c, m), { row, figures, tax: t } = m;
  const [sent, all] = await Promise.all([accountsSent(c, id), years(c)]), last = sent.last, due = all.find((y) => y.accounts?.id === id)?.due.accounts;
  const a = figures.amounts, b = m.before?.amounts, now = totals(a), then = b && totals(b), draft = row.status === 'draft', edit = draft && allowed(c, 'tax.edit'), file = allowed(c, 'tax.file'), post = draft && allowed(c, 'journal.approve');
  const left = list.filter((k) => k.state === 'todo'), look = list.filter((k) => k.state === 'note'), done = list.filter((k) => k.state === 'done'), here = `/yearly/${id}`, over = row.ends_on < c.today;
  // Both years in the lines these accounts have, which are fewer than the ledger's.
  const asked = ASKED[row.framework], split = asked.findIndex(([h]) => h === 'tax') + 1, folded = fold(row.framework, a), was = b && fold(row.framework, b);
  const lines = asked.map(([h, name], i) => ({ h, name, top: i < split, now: folded[h] ?? 0, before: was ? was[h] ?? 0 : null })).filter((l) => l.now || l.before);
  const behind = (Object.keys(HEADINGS) as Heading[]).map((h) => ({ h, name: HEADINGS[h].name, from: m.leaves.filter((l) => l.heading === h).flatMap((l) => l.from) })).filter((l) => l.from.length);
  const cols = [{ key: 'name', label: 'Line', wide: true }, { key: 'now', label: showDate(row.ends_on), cell: (r: (typeof lines)[number]) => pounds(r.now), kind: 'money' as const }, ...(b ? [{ key: 'before', label: 'The year before', cell: (r: (typeof lines)[number]) => pounds(r.before), kind: 'money' as const }] : [])];
  const directors = m.officers.filter((o) => o.role === 'director' && inOffice(o, c.today)), wrong = t.owed + row.answers.tax_earlier * 100 - t.posted, later = a.deferred_tax ?? 0, kinds = row.framework === 'micro' ? 'micro-entity' : 'small company';
  const opening = m.opens ? `${m.opens.month} is closed, so it is opened for this one entry and closed again.${alsoChanges(m.opens)}` : '';
  return <Page title={`Accounts to ${longDate(row.ends_on)}`} back={{ href: '/yearly', label: 'Yearly accounts' }}
    lead={draft ? (left.length ? `${left.length === 1 ? 'One thing is' : `${left.length} things are`} left before the directors can approve these. NewBooks has done the other ${done.length} checks.` : 'These are ready for the directors to approve.') : `The directors approved these on ${showDate(row.approved_on)}, and ${row.signer} signed them. They can't change now.`}
    actions={<><a className="btn" href={`/api/yearly/${id}/members?see`} target="_blank" rel="noreferrer">{draft ? 'Read the draft' : 'Read the accounts'}</a><Get plain href={`/api/yearly/${id}/members`}>Download them</Get></>}>
    {!over && <Note tone="hold">{`The year doesn't end until ${showDate(row.ends_on)}, so these figures are only what has happened so far.`}</Note>}
    {left.length > 0 && <Sect title="Still to do"><CheckList list={left} here={here} /></Sect>}
    {look.length > 0 && <Sect title="Worth checking"><CheckList list={look} here={here} /></Sect>}
    <Sect title="The figures" lead={`From ${showDate(row.starts_on)} to ${showDate(row.ends_on)}, in whole pounds, as they go in ${kinds} accounts.`}>
      <Facts items={[['Turnover', `${pounds(a.turnover ?? 0)}${then ? ` (${pounds(b!.turnover ?? 0)} the year before)` : ''}`], ['Profit before tax', `${pounds(now.before)}${then ? ` (${pounds(then.before)})` : ''}`], ['Tax', `${pounds(now.tax)}${then ? ` (${pounds(then.tax)})` : ''}`],
        ['Profit for the year', `${pounds(now.profit)}${then ? ` (${pounds(then.profit)})` : ''}`], ['Net assets', `${pounds(now.net)}${then ? ` (${pounds(then.net)})` : ''}`], ['Capital and reserves', pounds(now.equity)]]} />
      <div className="twin"><h3>Profit and loss account</h3><Table caption="Profit and loss account" rows={lines.filter((l) => l.top)} keyOf={(l) => l.h} cols={cols} empty="Nothing was earned or spent." /></div>
      <div className="twin"><h3>Balance sheet</h3><Table caption="Balance sheet" rows={lines.filter((l) => !l.top)} keyOf={(l) => l.h} cols={cols} empty="The company owns and owes nothing." /></div>
      <details className="below"><summary>Which ledger accounts are in each line</summary><ul className="papers">{behind.map((l) => <li key={l.h}><b>{l.name}</b>{l.from.map((s) => <span key={s.id}><Link href={`/ledger/accounts/${s.id}?from=${row.starts_on}&to=${row.ends_on}`}>{`${s.code} ${s.name}`}</Link>{` ${money(Math.abs(s.amount))}`}</span>)}</li>)}</ul></details>
      <div className="buttons below"><a className="btn plain" href={`/api/yearly/${id}/public?see`} target="_blank" rel="noreferrer">Read the copy for the public record</a>{edit && <><Go plain href={`${here}/questions`}>The questions</Go>{!m.first && !m.last && <Go plain href={`${here}/before`}>Last year&apos;s figures</Go>}</>}</div>
    </Sect>
    <Sect title="The kind of accounts" lead={list.find((k) => k.key === 'size')?.detail}>
      {edit ? <Form act={kind} keep label="The kind of accounts"><input type="hidden" name="id" value={id} /><div className="row"><label className="field"><span>Make them as</span><select name="framework" defaultValue={row.framework}><option value="micro">A micro-entity: the shortest accounts the law allows</option><option value="small">A small company: fuller notes, and deferred tax</option></select></label></div><div className="buttons"><Send kind="plain">Change the kind</Send></div></Form>
        : <p>{`These are ${kinds} accounts.`}</p>}
    </Sect>
    <Sect title="Tax in the accounts" lead="The corporation tax comes from the tax return, which is worked out from these same figures.">
      <ul className="checks close">{t.each.map((r) => <li key={r.row.id}><span><b>{`Tax return to ${showDate(r.row.ends_on)}`}</b><small>{r.row.answers.outside !== null ? `Made with other software: ${money(r.row.answers.outside)}` : r.ready ? `Comes to ${money(r.worked.payable)}` : 'Its figures aren\'t settled yet'}</small></span><Link href={`/yearly/tax/${r.row.id}`}>Open<span className="unseen">{` the tax return to ${showDate(r.row.ends_on)}`}</span></Link></li>)}</ul>
      <Facts items={[['On the tax return', money(t.owed)], ['In the accounts', money(t.posted)], row.framework === 'small' && t.deferred !== null && ['Deferred tax, as it should be', pounds(t.deferred)], row.framework === 'small' && ['Deferred tax in the ledger', pounds(later)]]} />
      {post && t.ready && Math.abs(wrong) >= 100 && over && <Form act={tax} label="Put the tax in the accounts"><input type="hidden" name="id" value={id} /><div className="buttons"><Send>{`Put ${money(Math.abs(wrong))} ${wrong > 0 ? 'more' : 'less'} tax in the accounts`}</Send><p>{`It is posted on ${showDate(row.ends_on)}. ${opening}`}</p></div></Form>}
      {post && row.framework === 'small' && t.deferred !== null && Math.abs(t.deferred - later) > 1 && over && <Form act={deferred} label="Put deferred tax in the accounts"><input type="hidden" name="id" value={id} /><div className="buttons"><Send kind="plain">{`Bring deferred tax to ${pounds(t.deferred)}`}</Send>{opening && <p>{opening}</p>}</div></Form>}
    </Sect>
    <Sect title="The directors' approval" id="approval" lead={draft ? 'The board approves the accounts and one director signs the balance sheet. Record that here once it has happened. From then on the accounts are kept exactly as they were.' : undefined}>
      {draft && file && (left.length ? <p>{`${left.length === 1 ? 'One thing has' : `${left.length} things have`} to be done first.`}</p> : !directors.length ? <p>Nobody is down as a director now, so nobody can sign.</p>
        : <Form act={approve} label="The directors' approval" sure="Record that the directors have approved these accounts? They can't be changed afterwards without taking the approval back."><input type="hidden" name="id" value={id} />
          <div className="row"><Field label="The day they approved them"><input type="date" name="on" defaultValue={c.today} min={row.ends_on} max={c.today} required /></Field>
            <label className="field"><span>The director who signed</span><select name="by" defaultValue={directors.length === 1 ? directors[0].id : ''} required>{directors.length !== 1 && <option value="">Choose</option>}{directors.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select></label></div>
          <div className="buttons"><Send>Record the approval</Send></div></Form>)}
      {draft && !file && <p>Somebody who may file returns records the approval.</p>}
      {!draft && <><Facts items={[['Approved on', showDate(row.approved_on)], ['Signed by', row.signer], ['Recorded by', row.approver]]} />
        {file && !last && <Over label="Take the approval back" title={`Accounts to ${showDate(row.ends_on)}`} lead="Do this only when the accounts have to change. It can't be done once they have been sent, or while their tax return is final."><Form act={unapprove} label="Take the approval back"><input type="hidden" name="id" value={id} /><Field label="Why" wide><input name="why" maxLength={200} required /></Field><div className="buttons"><Send kind="stop">Take the approval back</Send></div></Form></Over>}</>}
    </Sect>
    <Sect title="Sending them to Companies House" id="house" lead={!last && due ? `Companies House needs them by ${showDate(due)}. It charges a penalty when they are late, and accounts that it rejects after that day count as late, so send them in good time.` : undefined}>
      {sent.all.length > 0 && <ul className="checks close">{sent.all.map((f) => <li key={f.id}><span><b>{f.elsewhere ? `Recorded on ${showDate(dayOf(f.sent_at))}${f.by ? ` by ${f.by}` : ''}` : `Sent on ${showDate(dayOf(f.sent_at))}${f.by ? ` by ${f.by}` : ''}${f.practice ? ', to the practice copy of Companies House' : f.test ? ', to Companies House\'s test service' : ''}`}</b>
        <small>{`${says(f)}${f.reference ? ` Its submission number is ${f.reference}${f.follow.transaction ? `, and the message that carried it was number ${f.follow.transaction}` : ''}.` : ''}`}</small></span><Outcome f={f} /></li>)}</ul>}
      {last && isLost(last) && file && <><p className="below">Find out from Companies House whether it has them, before anything goes again.</p>
        <Form act={houseAsk} label="Ask Companies House what it has"><input type="hidden" name="id" value={id} /><div className="buttons"><Send>Ask Companies House what it has</Send></div></Form>
        <Form act={houseHas} className="below" label="What Companies House said"><input type="hidden" name="filing" value={last.id} /><div className="buttons"><Send kind="plain" name="has" value="yes">Companies House told me it has them</Send><Send kind="plain" name="has" value="no">Companies House told me it doesn&apos;t</Send></div></Form></>}
      {last && last.status === 'waiting' && file && <Form act={houseAsk} className="below" label="Ask Companies House again"><input type="hidden" name="id" value={id} /><div className="buttons"><Send kind="plain">Ask Companies House again</Send></div></Form>}
      {!last && (draft ? <p>They go to Companies House once the directors have approved them.</p> : !file ? <p>Somebody who may file returns sends them.</p> : <>
        {sent.closed && <Note tone="hold">{`${sent.closed} Until then, file the copy for the public record another way and record that here.`}</Note>}
        {!sent.closed && sent.practice && <Form act={fileThem} label="Send the accounts to Companies House" sure="Send these accounts to Companies House now?"><input type="hidden" name="id" value={id} />
          <p>{`${c.org.settings.trial ? 'This is a trial copy' : 'This is a demonstration'}, so the accounts go to a practice copy of Companies House that is part of NewBooks. Nobody is asked for a code, and nothing leaves it.`}</p>
          <div className="buttons"><Send>Send the accounts to Companies House</Send><p>The copy for the public record goes, exactly as the directors approved it.</p></div></Form>}
        {!sent.closed && !sent.practice && (!sent.link || sent.link.status !== 'on' || sent.link.problem) && <Form act={house} label="Connect to Companies House"><input type="hidden" name="id" value={id} />
          {sent.link?.problem && <Note tone="bad">{sent.link.problem}</Note>}
          <p>Companies House gives a presenter ID and an authentication code to whoever files for the company, which can be the company itself or its accountants. NewBooks keeps them sealed, and uses them only to send accounts and to ask what became of them.</p>
          <div className="row"><Field label="Presenter ID"><input name="presenter" required maxLength={40} autoComplete="off" spellCheck={false} autoCapitalize="none" /></Field><Secret label="Presenter authentication code" name="presenter_code" apart /></div>
          <div className="row"><Field label="Email address for Companies House to write to" hint="Leave it out if you would rather it didn't"><input name="email" type="email" maxLength={129} autoComplete="off" /></Field></div>
          <div className="buttons"><Send>Connect to Companies House</Send><p>NewBooks asks Companies House whether it knows them before it keeps them.</p></div></Form>}
        {!sent.closed && !sent.practice && sent.link?.status === 'on' && !sent.link.problem && <Form act={fileThem} label="Send the accounts to Companies House" sure="Send these accounts to Companies House now?"><input type="hidden" name="id" value={id} />
          <div className="row"><Secret label="The company's authentication code" name="company_code" hint="Six letters and digits that Companies House sent to the registered office" apart /></div>
          <p className="sub">The code stands for the company&apos;s signature. NewBooks passes it to Companies House and doesn&apos;t keep it, so it asks each time.</p>
          <div className="buttons"><Send>Send the accounts to Companies House</Send><p>The copy for the public record goes, exactly as the directors approved it. Companies House takes it at once or says why not, and then examines it, which can take a few days.</p></div></Form>}
        <Form act={filedElsewhere} className="below" label="Record that they were filed another way" sure="Record that these accounts were filed at Companies House another way? NewBooks then stops asking for them to be sent."><input type="hidden" name="id" value={id} /><div className="buttons"><Send kind="plain">They were filed another way</Send></div></Form></>)}
    </Sect>
    {done.length > 0 && <Sect title="Already done"><CheckList list={done} here={here} /></Sect>}
    {edit && <Sect title="Start again"><Form act={drop} label="Remove these accounts" sure="Remove these accounts and their tax return? The answers go with them. Nothing in the ledger changes."><input type="hidden" name="id" value={id} /><div className="buttons"><Send kind="stop">Remove these accounts</Send><p>The answers and the tax return go with them. The ledger stays as it is.</p></div></Form></Sect>}
  </Page>;
}
