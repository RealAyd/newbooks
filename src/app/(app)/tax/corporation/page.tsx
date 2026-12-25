import Link from 'next/link';
import { inputs, provide } from '../do';
import { AmountRows } from '@/components/amount-rows';
import { Field, Filters, Form, Open, Send } from '@/components/form';
import { Facts, Page, Sect } from '@/components/ui';
import { allowed } from '@/server/context';
import { ctEstimate } from '@/server/domain/tax';
import { yearOf } from '@/server/domain/ledger';
import { Query, query, screen } from '@/server/session';
import { fyLabel, fyStart, showDate } from '@/lib/dates';
import { acc, money } from '@/lib/money';
import { full } from '@/lib/words';
import { notFound } from 'next/navigation';

export default async function Corporation({ searchParams }: { searchParams: Query }) {
  const c = await screen('tax.view', 'tax'), q = await query(searchParams);
  if (c.org.sector !== 'business') notFound();
  const years = (await c.db.q<{ fy: number }>('select distinct fy from periods where org_id = $1 and start_date <= $2 order by fy desc', [c.org.id, c.today])).map((y) => y.fy), now = yearOf(c, c.today).fy, fy = years.find((y) => String(y) === q.year) ?? now, r = await ctEstimate(c, fy), label = (y: number) => fyLabel(y, c.org.year_start_month), left = r.tax - r.alreadyProvided;
  return <Page title="Corporation tax estimate" lead={r.tax ? `About ${money(r.tax)} for ${label(fy)}, on a taxable profit of ${money(r.taxable)}. ${r.instalments ? 'HMRC normally wants a profit this size taxed in instalments, starting before the year ends.' : `It is payable by ${showDate(r.payBy)}.`}` : `Nothing is due for ${label(fy)} on what is known so far.`}>
    {years.length > 1 && <Filters action="/tax/corporation"><label className="field"><span>Year</span><select name="year" defaultValue={fy}>{years.map((y) => <option key={y} value={y}>{label(y)}</option>)}</select></label></Filters>}
    <div className="main-side">
      <div>
        <ol className="steps">{r.steps.map((s, i) => <li key={i} className={s.total ? 'total' : undefined}><div><b>{s.href ? <Link href={s.href}>{s.label}</Link> : s.label}</b>{s.note && <p>{full(s.note)}</p>}{s.items && s.items.length > 0 && <ul>{s.items.map((x) => <li key={x.text}><span>{x.href ? <Link href={x.href}>{x.text}</Link> : x.text}</span><span className="n">{acc(x.amount)}</span></li>)}</ul>}</div><span className="n">{acc(s.amount)}</span></li>)}</ol>
        <Sect title="What this assumes"><ul className="prose">{r.assumptions.map((a) => <li key={a}>{a}</li>)}</ul></Sect>
      </div>
      <div>
        <Sect title="Dates and totals"><Facts items={[['Pay by', r.instalments ? 'In instalments' : showDate(r.payBy)], ['Return due by', showDate(r.fileBy)], ['Share of taxable profit', r.effective !== null && `${r.effective.toFixed(1)}%`], ['Profit so far', money(r.toDate)], ['Already in the ledger', money(r.alreadyProvided)]]} /></Sect>
        {allowed(c, 'tax.edit') && <Sect title="What NewBooks can't see" lead="These come from your last tax return, or your accountant."><Open label="Change these"><Form act={inputs} keep className="form">
          <input type="hidden" name="year" value={fy} />
          <Field label="Associated companies" hint="Other companies under the same control. The profit limits are shared between them."><input name="associated" type="number" min="0" max="999" defaultValue={r.inputs.associated} /></Field>
          <Field label="Losses brought forward"><input name="losses" inputMode="decimal" className="n" defaultValue={money(r.inputs.losses, { symbol: false })} /></Field>
          <Field label="Main pool at the start of the year" hint="The capital allowances pool carried forward."><input name="pool" inputMode="decimal" className="n" defaultValue={money(r.inputs.pool, { symbol: false })} /></Field>
          <fieldset className="wide"><legend>Other adjustments</legend><p className="sub">Use a minus to take an amount off the profit.</p><AmountRows name="adjustments" start={r.inputs.adjustments} what="What it is for" add="Add another" /></fieldset>
          <div className="buttons"><Send>Update the estimate</Send></div></Form></Open>
          <Facts items={[['Associated companies', String(r.inputs.associated)], ['Losses brought forward', money(r.inputs.losses)], ['Main pool', money(r.inputs.pool)], ['Other adjustments', r.inputs.adjustments.length ? `${r.inputs.adjustments.length}` : 'None']]} /></Sect>}
        {allowed(c, 'journal.approve') && r.complete && left !== 0 && <Sect title="Put it in the accounts" lead="If the profit changes, post it again and only the difference is added."><Form act={provide} keep sure={`Post ${money(Math.abs(left))} of corporation tax?`}><input type="hidden" name="year" value={fy} /><Field label="Date"><input type="date" name="date" required defaultValue={r.end} min={fyStart(fy, c.org.year_start_month)} max={r.end} /></Field><div className="buttons"><Send>{`Post ${money(Math.abs(left))}`}</Send></div></Form></Sect>}
      </div>
    </div>
  </Page>;
}
