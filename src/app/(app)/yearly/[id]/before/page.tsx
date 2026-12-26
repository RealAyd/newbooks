import { before } from '../do';
import { Field, Form, Send } from '@/components/form';
import { Note, Page, Sect } from '@/components/ui';
import { guessBefore, made, spanBefore } from '@/server/domain/yearly';
import { ASKED } from '@/server/filing/figures';
import { found, idOf, screen } from '@/server/session';
import { showDate } from '@/lib/dates';

export default async function LastYear({ params }: { params: Promise<{ id: string }> }) {
  const c = await screen('tax.edit', 'tax'), id = await idOf(params), m = await found(made(c, id)), { row } = m, back = { href: `/yearly/${id}`, label: `Accounts to ${showDate(row.ends_on)}` };
  if (m.first) return <Page title="Last year's figures" back={back}><Note>These are the company&apos;s first accounts, so there is no year before to show.</Note></Page>;
  if (m.last) return <Page title="Last year's figures" back={back}><Note>{`Last year's accounts were made here, so their figures are already beside this year's.`}</Note></Page>;
  if (row.status !== 'draft') return <Page title="Last year's figures" back={back}><Note>The directors have approved these accounts, so nothing in them can change. Take the approval back first.</Note></Page>;
  const span = spanBefore(row, m.company.formed_on), kept = row.answers.before, was = kept ?? (await guessBefore(c, row, m.company.formed_on)), start = row.answers.start, small = row.framework === 'small', asked = ASKED[row.framework], split = asked.findIndex(([h]) => h === 'tax') + 1;
  return <Page title="Last year's figures" back={back} lead={`Accounts show the year before beside this one. The accounts for ${showDate(span.from)} to ${showDate(span.to)} weren't made here, so copy their figures in, in whole pounds. These are the lines that ${small ? 'a small company\'s' : 'a micro-entity\'s'} accounts have.`}>
    {!kept && was && <Note>NewBooks has filled in what it can from the balances the books started with. Check each one against last year&apos;s accounts.</Note>}
    <Form act={before} keep className="wide-form" label="Last year's figures"><input type="hidden" name="id" value={id} />
      {([['Profit and loss account', asked.slice(0, split), 'Income and costs, each as a plain amount.'], ['Balance sheet', asked.slice(split), 'What it owned and owed, each as a plain amount. Put a minus sign in front of reserves that were in deficit.']] as const).map(([title, list, lead]) => <Sect key={title} title={title} lead={lead}>
        <div className="row">{list.map(([h, label]) => <Field key={h} label={label}><input className="n" name={`was_${h}`} defaultValue={was?.amounts[h] || ''} placeholder="0" maxLength={14} /></Field>)}</div></Sect>)}
      <Sect title="Also in last year's accounts"><div className="row"><Field label="Dividends" hint="Declared in that year"><input className="n" inputMode="numeric" name="dividends" defaultValue={was?.dividends || ''} placeholder="0" maxLength={14} /></Field>
        <Field label="People employed, on average"><input className="n" inputMode="numeric" name="people" defaultValue={was?.people ?? ''} maxLength={6} /></Field></div></Sect>
      {small && m.figures.assets.length > 0 && <Sect title="What the equipment began with" lead={`A small company's accounts show what each kind of fixed asset had cost and how much of it had been written off when the period began on ${showDate(row.starts_on)}. If anything was sold in the period before the books moved here, give what that had cost too.`}>
        {m.figures.assets.map((x) => <fieldset key={x.code} className="below"><legend>{x.name}</legend><div className="row">
          {([['cost', 'Cost at the start'], ['used', 'Written off by then'], ['soldcost', 'Cost of what was sold before the books moved'], ['soldused', 'Written off on what was sold']] as const).map(([k, label]) => <Field key={k} label={label}><input className="n" inputMode="numeric" name={`start_${x.code}_${k}`} defaultValue={start?.[x.code]?.[k === 'soldcost' ? 'sold_cost' : k === 'soldused' ? 'sold_used' : k] || ''} placeholder="0" maxLength={14} /></Field>)}</div></fieldset>)}
      </Sect>}
      <Sect><label className="tick"><input type="checkbox" name="checked" value="yes" defaultChecked={!!kept?.checked} /><span>These agree with last year&apos;s signed accounts<small>Tick this once somebody has compared them.</small></span></label>
        <div className="buttons below"><Send>Save last year&apos;s figures</Send></div></Sect>
    </Form>
  </Page>;
}
