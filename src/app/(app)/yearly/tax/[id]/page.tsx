import Link from 'next/link';
import { adjust, ask, declare, elsewhere, gear, had, send, undeclare } from './do';
import { Field, Form, Over, Secret, Send } from '@/components/form';
import { Outcome } from '@/components/hmrc';
import { Rows } from '@/components/rows';
import { Table } from '@/components/table';
import { Facts, Get, Go, Note, Page, Sect } from '@/components/ui';
import { CheckList } from '@/components/yearly';
import { practises } from '@/server/connect/services';
import { allowed } from '@/server/context';
import { inOffice } from '@/server/domain/company';
import { returnSent } from '@/server/domain/ct-filing';
import { formFor, taxReturn } from '@/server/domain/ct-return';
import { isLost } from '@/server/domain/online';
import { PLANT, type Plant, kindsFor, rule, typedKinds } from '@/server/filing/computation';
import { DECLARATION } from '@/server/filing/ct600';
import { found, idOf, screen } from '@/server/session';
import { dayOf, longDate, showDate } from '@/lib/dates';
import { money } from '@/lib/money';

const pounds = (n: number): string => `${n < 0 ? '-' : ''}${money(Math.abs(n) * 100, { round: true })}`, lower = (s: string): string => s[0].toLowerCase() + s.slice(1);
interface Line { what: string; amount: string; sum?: boolean }
export default async function TaxReturn({ params }: { params: Promise<{ id: string }> }) {
  const c = await screen('tax.view', 'tax'), id = await idOf(params), { accounts: m, mine } = await found(taxReturn(c, id)), { row, worked: w, checks: list } = mine, a = row.answers, here = `/yearly/tax/${id}`;
  const draft = row.status === 'draft', outside = a.outside !== null, edit = draft && !outside && allowed(c, 'tax.edit'), file = allowed(c, 'tax.file'), [form, sent] = await Promise.all([outside ? null : formFor(c, id), returnSent(c, id)]);
  const left = list.filter((k) => k.state === 'todo'), look = list.filter((k) => k.state === 'note'), done = list.filter((k) => k.state === 'done'), before = left.filter((k) => k.key !== 'declared'), long = w.share !== null, back = { href: `/yearly/${m.row.id}`, label: `Accounts to ${showDate(m.row.ends_on)}` };
  const lines: Line[] = [{ what: 'Profit before tax in the accounts', amount: pounds(w.before) },
    ...w.rows.map((r): Line => { const less = [2, 5].includes(rule(r.kind).part ?? 0); return { what: `${less ? 'Less' : 'Add'}: ${lower(rule(r.kind).name)}`, amount: pounds(less ? -r.amount : r.amount) }; }),
    ...(long ? [{ what: `This period's share of ${pounds(w.revised)}, by days`, amount: pounds(w.share!), sum: true }] : w.plant.total || w.plant.charges ? [{ what: 'Profit of the trade before allowances on equipment', amount: pounds(w.revised), sum: true }] : []),
    ...(w.plant.total ? [{ what: 'Less: allowances on equipment', amount: pounds(-w.plant.total) }] : []), ...(w.plant.charges ? [{ what: 'Add: more received for equipment than was left to claim', amount: pounds(w.plant.charges) }] : []),
    w.loss ? { what: 'Loss of the trade', amount: pounds(-w.loss), sum: true } : { what: 'Profit of the trade', amount: pounds(w.trading), sum: true },
    ...(w.early_used ? [{ what: 'Less: losses from before April 2017', amount: pounds(-w.early_used) }] : []), ...(w.interest ? [{ what: 'Add: interest, which is taxed apart from the trade', amount: pounds(w.interest) }] : []), ...(w.rent ? [{ what: 'Add: rent from letting property', amount: pounds(w.rent) }] : []),
    ...(w.deficit_used ? [{ what: 'Less: interest costs that aren\'t part of the trade', amount: pounds(-w.deficit_used) }] : []), ...(w.loss_used ? [{ what: 'Less: this period\'s loss, set against its other income', amount: pounds(-w.loss_used) }] : []),
    ...(w.later_used ? [{ what: 'Less: losses of earlier years', amount: pounds(-w.later_used) }] : []), ...(w.gifts_used ? [{ what: 'Less: gifts to charity', amount: pounds(-w.gifts_used) }] : []),
    { what: 'Profit that is taxed', amount: pounds(w.profit), sum: true },
    ...(w.profit > 0 ? w.years.map((y): Line => ({ what: `Corporation tax at ${y.rate / 100}% on ${pounds(y.profit)}, for HMRC's year from 1 April ${y.year}`, amount: money(y.tax) })) : []),
    ...(w.relief ? [{ what: 'Less: marginal relief, because the profit is between the two limits', amount: `-${money(w.relief)}` }] : []), ...(w.loans.due ? [{ what: 'Add: tax on loans to directors and other owners', amount: money(w.loans.due) }] : []),
    { what: 'Tax for the period', amount: money(w.payable), sum: true }, ...(w.paid ? [{ what: 'Less: already paid', amount: `-${money(w.paid)}` }, w.back ? { what: 'To come back from HMRC', amount: money(w.back), sum: true } : { what: 'Still to pay', amount: money(w.owed), sum: true }] : [])];
  const directors = m.officers.filter((o) => o.role === 'director' && inOffice(o, c.today)), parts = form ? [...new Set(form.boxes.map((b) => b.part))] : [], last = sent.last, practice = practises(c.org);
  return <Page title={`Tax return to ${longDate(row.ends_on)}`} back={back}
    lead={outside ? `This return is made with other software. NewBooks puts its tax, ${money(a.outside!)}, in the accounts.` : draft ? (before.length ? `For ${showDate(row.starts_on)} to ${showDate(row.ends_on)}. ${before.length === 1 ? 'One thing is' : `${before.length} things are`} left before it can be declared.` : `For ${showDate(row.starts_on)} to ${showDate(row.ends_on)}. It is ready to be declared.`) : `${row.declared_by}, ${row.declared_as}, declared it${row.final_at ? ` on ${showDate(dayOf(row.final_at))}` : ''}. It can't change now.`}
    actions={!outside && <><a className="btn" href={`/api/yearly/tax/${id}/computation?see`} target="_blank" rel="noreferrer">Read the computation</a>{!draft && <Get plain href={`/api/yearly/tax/${id}/files`}>Download the return and its files</Get>}</>}>
    {before.length > 0 && <Sect title="Still to do"><CheckList list={before} here={here} /></Sect>}
    {look.length > 0 && <Sect title="Worth checking"><CheckList list={look} here={here} /></Sect>}
    {outside ? <Sect><div className="buttons"><Go plain href={`${here}/questions`}>Change how it is made</Go></div></Sect> : <>
      <Sect title="How the tax is worked out" lead="In whole pounds until the tax itself, as HMRC asks. The computation has every step with the reasons." aside={edit && <Go plain href={`${here}/questions`}>The questions</Go>}>
        <Table caption="How the tax is worked out" rows={lines} keyOf={(_, i) => String(i)} cols={[{ key: 'what', label: '', wide: true, cell: (l: Line) => (l.sum ? <b>{l.what}</b> : l.what) }, { key: 'amount', label: '£', kind: 'money', cell: (l: Line) => (l.sum ? <b>{l.amount}</b> : l.amount) }]} />
        {(w.left.pools.main > 0 || w.left.pools.special > 0 || w.left.losses.early + w.left.losses.later > 0) && <p className="sub below">{`Carried to the next return: ${[w.left.pools.main && `${pounds(w.left.pools.main)} in the main pool`, w.left.pools.special && `${pounds(w.left.pools.special)} in the special rate pool`, w.left.losses.early + w.left.losses.later && `${pounds(w.left.losses.early + w.left.losses.later)} of losses`].filter(Boolean).join(', ')}.`}</p>}
      </Sect>
      <Sect title="What each account is for tax" id="accounts" lead="NewBooks takes each account in the profit for what its name and its place in the chart say it is. Change any that it has wrong, and add amounts that are only part of an account.">
        {edit ? <Form act={adjust} keep className="wide-form" label="What each account is for tax"><input type="hidden" name="id" value={id} />
          <ul className="checks close taxed">{mine.accounts.map((x) => <li key={x.id}><span><b>{`${x.code} ${x.name}`}</b><small>{`${pounds(x.amount)}${x.kind !== x.usual ? `. NewBooks took it for: ${lower(rule(x.usual).name)}` : ''}`}</small></span>
            <label className="field"><span className="unseen">{`${x.name} is`}</span><select name={`kind_${x.id}`} defaultValue={x.kind}>{kindsFor(rule(x.usual).of).map((k) => <option key={k} value={k}>{rule(k).name}</option>)}</select></label>
            <label className="field"><span className="unseen">{`Why, for ${x.name}`}</span><input name={`why_${x.id}`} defaultValue={x.why ?? ''} placeholder="Why, if HMRC would ask" maxLength={200} /></label></li>)}</ul>
          <Rows name="extras" legend="Amounts that aren't a whole account" one="amount" add="Add an amount" start={a.extras} cols={[{ key: 'kind', label: 'What it is', list: typedKinds().map((k) => ({ id: k, label: rule(k).name })) }, { key: 'label', label: 'What for', wide: true, placeholder: 'The director\'s own phone bills' }, { key: 'amount', label: 'Amount', kind: 'n' }, ...(long ? [{ key: 'first', label: 'Of which in the first twelve months', kind: 'n' as const }] : []), { key: 'why', label: 'Why' }]} />
          <div className="buttons"><Send kind="plain">Save what is taxed</Send></div></Form>
          : <ul className="checks close">{mine.accounts.filter((x) => rule(x.kind).part).map((x) => <li key={x.id}><span><b>{`${x.code} ${x.name}`}</b><small>{`${pounds(x.amount)}: ${lower(rule(x.kind).name)}${x.why ? `. ${x.why}` : ''}`}</small></span></li>)}{a.extras.map((x, i) => <li key={i}><span><b>{x.label}</b><small>{`${pounds(x.amount)}: ${lower(rule(x.kind).name)}`}</small></span></li>)}</ul>}
      </Sect>
      {mine.gear.length > 0 && <Sect title="Equipment bought and sold" id="equipment" lead="Different kinds of equipment have different allowances, and cars have rules of their own. What each thing is stays with it in the asset register.">
        {edit ? <Form act={gear} keep className="wide-form" label="What each piece of equipment is"><ul className="checks close taxed">{mine.gear.map((g) => <li key={g.id}><span><b>{`${g.number} ${g.name}`}</b><small>{`Bought on ${showDate(g.acquired)} for ${money(g.cost)}${g.disposed_on ? `, and sold on ${showDate(g.disposed_on)} for ${money(g.proceeds)}` : ''}`}</small></span>
          <label className="field"><span className="unseen">{`${g.name} is`}</span><select name={`plant_${g.id}`} defaultValue={g.plant ?? ''}>{!g.plant && <option value="">Choose what it is</option>}{(Object.keys(PLANT) as Plant[]).map((k) => <option key={k} value={k}>{PLANT[k].name}</option>)}</select></label></li>)}</ul>
          <div className="buttons"><Send kind="plain">Save what each one is</Send></div></Form>
          : <ul className="checks close">{mine.gear.map((g) => <li key={g.id}><span><b>{`${g.number} ${g.name}`}</b><small>{`${money(g.cost)}: ${g.plant ? lower(PLANT[g.plant].name) : 'nobody has said what it is'}`}</small></span></li>)}</ul>}
      </Sect>}
      <Sect title="The form" id="form" lead={form?.final ? 'Form CT600 as it was declared, box by box.' : 'Form CT600 as it would go now, box by box. Boxes with nothing in them are left out.'}>
        {form && form.lacks.length > 0 ? <ul className="checks">{form.lacks.map((l) => <li key={l}>{l}</li>)}</ul>
          : <table className="ct-boxes"><caption className="unseen">Form CT600</caption>{parts.map((p) => <tbody key={p}><tr className="part"><th colSpan={3} scope="rowgroup">{p}</th></tr>{form!.boxes.filter((b) => b.part === p).map((b, i) => <tr key={i}><th scope="row">{b.box}</th><td>{b.label}</td><td>{b.box === '4' && b.value === '0' ? '0, for a company of no special kind' : b.value}</td></tr>)}</tbody>)}</table>}
      </Sect>
      <Sect title="The declaration" id="declaration">
        {draft ? (!file ? <p>Somebody who may file returns records the declaration.</p> : before.length ? <p>{`${before.length === 1 ? 'One thing has' : `${before.length} things have`} to be done first.`}</p>
          : <Form act={declare} label="The declaration" sure="Record the declaration? The return is then final, and is kept exactly as it is now."><input type="hidden" name="id" value={id} />
            <p className="declare">{DECLARATION}</p>
            <div className="row below"><Field label="Who makes the declaration" hint="A director, the company secretary, or somebody the company has authorised"><input name="name" defaultValue={directors.length === 1 ? directors[0].name : ''} maxLength={56} required /></Field><Field label="What they are in the company"><input name="as" defaultValue="Director" maxLength={56} required /></Field></div>
            <label className="tick below"><input type="checkbox" name="agreed" value="yes" required /><span>They have read the return and made this declaration</span></label>
            <div className="buttons"><Send>Record the declaration</Send></div></Form>)
          : <><Facts items={[['Declared by', `${row.declared_by}, ${row.declared_as}`], ['On', row.final_at ? showDate(dayOf(row.final_at)) : ''], ['Recorded by', row.finisher]]} />
            {file && !last && <Over label="Take it back to a draft" title={`Tax return to ${showDate(row.ends_on)}`} lead="Do this only when the return has to change. It can't be done once the return has been sent."><Form act={undeclare} label="Take it back to a draft"><input type="hidden" name="id" value={id} /><Field label="Why" wide><input name="why" maxLength={200} required /></Field><div className="buttons"><Send kind="stop">Take it back</Send></div></Form></Over>}</>}
      </Sect></>}
    <Sect title="Sending it to HMRC" id="sending">
      {sent.all.length > 0 && <ul className="checks close">{sent.all.map((f) => <li key={f.id}><span><b>{f.elsewhere ? `Recorded on ${showDate(dayOf(f.sent_at))}` : `Sent on ${showDate(dayOf(f.sent_at))}${f.by ? ` by ${f.by}` : ''}${f.practice ? ', to the practice copy of HMRC' : f.test ? ', to HMRC\'s test service' : ''}`}</b>
        <small>{f.elsewhere ? 'It went from other software.' : f.status === 'accepted' ? `HMRC's receipt carries the mark ${f.reference}.` : f.problem ?? 'HMRC hasn\'t answered yet. NewBooks goes on asking.'}</small></span><Outcome f={f} /></li>)}</ul>}
      {last && isLost(last) && file && <><p className="below">{`Find out from HMRC whether it has the return, before anything goes again.`}</p>
        <Form act={ask} label="Ask HMRC what it has"><input type="hidden" name="filing" value={last.id} />{!practice && <SignIn />}<div className="buttons"><Send>Ask HMRC what it has</Send></div></Form>
        <Form act={had} className="below" label="What HMRC said"><input type="hidden" name="filing" value={last.id} /><div className="buttons"><Send kind="plain" name="had" value="yes">HMRC told me it has it</Send><Send kind="plain" name="had" value="no">HMRC told me it doesn&apos;t</Send></div></Form></>}
      {last && last.status === 'waiting' && <Form act={ask} className="below" label="Ask HMRC again"><input type="hidden" name="filing" value={last.id} /><div className="buttons"><Send kind="plain">Ask HMRC again</Send></div></Form>}
      {!last && (draft && !outside ? <p>The return goes to HMRC once somebody at the company has declared it.</p> : !file ? <p>Somebody who may file returns sends it.</p> : <>
        {!outside && sent.closed && <Note tone="hold">{sent.closed}</Note>}
        {!outside && !sent.closed && sent.wait && <Note tone="hold">{sent.wait}</Note>}
        {!outside && !sent.closed && !sent.wait && <Form act={send} label="Send the return to HMRC" sure="Send this return to HMRC now?"><input type="hidden" name="id" value={id} />
          {practice ? <p>{`${c.org.settings.trial ? 'This is a trial copy' : 'This is a demonstration'}, so the return goes to a practice copy of HMRC that is part of NewBooks. Nobody signs in, and nothing leaves it.`}</p> : <SignIn />}
          <div className="buttons"><Send>Send the return to HMRC</Send><p>It goes with the computation and the accounts the directors approved. HMRC usually answers within a minute.</p></div></Form>}
        <Form act={elsewhere} className="below" label="Record that it went from other software" sure="Record that this return went to HMRC from other software? NewBooks then stops asking for it to be sent."><input type="hidden" name="id" value={id} /><div className="buttons"><Send kind="plain">It went from other software</Send></div></Form></>)}
    </Sect>
    {done.length > 0 && <Sect title="Already done"><CheckList list={done} here={here} /></Sect>}
  </Page>;
}
/** HMRC's own sign-in, which is used once and never kept. */
function SignIn() {
  return <><div className="row"><Field label="HMRC user ID" hint="The Government Gateway ID that files this company's tax"><input name="hmrc_user" required maxLength={40} autoComplete="off" spellCheck={false} autoCapitalize="none" /></Field><Secret label="HMRC password" name="hmrc_password" apart /></div>
    <p className="sub">NewBooks passes these to HMRC and doesn&apos;t keep them, so it asks each time.</p></>;
}
