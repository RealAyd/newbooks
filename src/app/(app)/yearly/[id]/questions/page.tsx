import { questions } from '../do';
import { Choose, Ticked } from '@/components/choose';
import { Field, Form, Send } from '@/components/form';
import { Rows } from '@/components/rows';
import { Note, Page, Sect } from '@/components/ui';
import { CURRENCY, POLICIES, allLeases, made } from '@/server/domain/yearly';
import { whole } from '@/server/filing/figures';
import { usesCurrencies } from '@/server/context';
import { found, idOf, screen } from '@/server/session';
import { showDate } from '@/lib/dates';

const N = (label: string, name: string, value: number, hint?: string) => <Field label={label} hint={hint}><input className="n" inputMode="numeric" name={name} defaultValue={value || ''} placeholder="0" maxLength={14} /></Field>;
const POLICY = { turnover: 'Turnover', assets: 'Fixed assets', stock: 'Stocks', leases: 'Leases', pensions: 'Pensions', tax: 'Tax' } as const;
export default async function Questions({ params }: { params: Promise<{ id: string }> }) {
  const c = await screen('tax.edit', 'tax'), id = await idOf(params), m = await found(made(c, id)), { row, told } = m, a = row.answers, s = a.small, small = row.framework === 'small', back = { href: `/yearly/${id}`, label: `Accounts to ${showDate(row.ends_on)}` };
  if (row.status !== 'draft') return <Page title="What the ledger can't know" back={back}><Note>The directors have approved these accounts, so the answers can&apos;t change. Take the approval back first.</Note></Page>;
  const people = m.officers.map((o) => ({ id: o.id, label: o.name })), year = whole(row.starts_on, row.ends_on), all = allLeases(row);
  return <Page title="What the ledger can't know" back={back} lead={`A few things the accounts to ${showDate(row.ends_on)} have to say that aren't in the books. Leave empty whatever doesn't apply.`}>
    <Form act={questions} keep className="wide-form" label="What the ledger can't know"><input type="hidden" name="id" value={id} />
      <Sect title="The company in this period">
        <div className="ticks"><label className="tick"><input type="checkbox" name="ordinary" value="yes" defaultChecked={a.done ? a.ordinary : true} /><span>It is a company on its own<small>Not part of a group, not a charity, and not in banking, insurance or investment. Those need accounts that NewBooks doesn&apos;t make.</small></span></label>
          <label className="tick"><input type="checkbox" name="dormant" value="yes" defaultChecked={told.dormant} /><span>It was dormant<small>Nothing happened that company law counts, such as a sale or a cost.</small></span></label>
          <label className="tick"><input type="checkbox" name="winding_up" value="yes" defaultChecked={told.winding_up} /><span>It is being wound up</span></label>
          <label className="tick"><input type="checkbox" name="show_profit" value="yes" defaultChecked={told.show_profit} /><span>Put the profit and loss account on the public record too<small>Companies House publishes what it is sent. A small company can leave its profit and loss account out, and most do.</small></span></label></div>
        <div className="row below">{N('People employed, on average', 'people', a.done ? told.people : m.people ?? told.people, m.people !== null ? `The payroll had ${m.people} on average. Count everybody with a contract of employment in each month, and divide by the number of months.` : 'Count everybody with a contract of employment in each month, add the months up, and divide by the number of months.')}
          <label className="field"><span>Trading</span><select name="trading" defaultValue={told.trading}><option value="yes">It traded in the period</option><option value="stopped">It has stopped trading</option><option value="never">It has never traded</option></select></label>
          {!year && <Field label="Why the period isn't a year" hint="The accounts have to say"><input name="length" defaultValue={told.length} maxLength={200} /></Field>}</div>
      </Sect>
      <Sect title="Directors" lead="Money lent to a director has to be shown even when it was paid back before the year ended, and so does any guarantee the company gave for one.">
        <Rows name="loans" legend="Loans to directors" one="loan" add="Add a loan" start={told.loans} cols={[{ key: 'officer', label: 'Director', list: people }, { key: 'terms', label: 'Terms', wide: true, placeholder: 'No interest, repayable on demand' }, { key: 'start', label: 'Owed at the start', kind: 'n' }, { key: 'lent', label: 'Lent in the period', kind: 'n' }, { key: 'repaid', label: 'Repaid', kind: 'n' }, { key: 'dropped', label: 'Written off', kind: 'n' }]} />
        <Rows name="guarantees" legend="Guarantees for directors" one="guarantee" add="Add a guarantee" start={told.guarantees} cols={[{ key: 'officer', label: 'Director', list: people }, { key: 'terms', label: 'Terms', wide: true }, { key: 'most', label: 'The most it could cost', kind: 'n' }, { key: 'paid', label: 'Paid so far', kind: 'n' }]} />
      </Sect>
      <Sect title="What the company is committed to" lead="Promises that aren't in the balance sheet: rent it has agreed to pay, guarantees it has given, and anything else it may have to find money for.">
        <Rows name="commitments" legend="Commitments, guarantees and things that may happen" one="commitment" add="Add one" start={told.commitments} cols={[{ key: 'what', label: 'What it is', wide: true, placeholder: 'Rent of the workshop until 2029' }, { key: 'amount', label: 'Amount now', kind: 'n' }, { key: 'before', label: 'A year earlier', kind: 'n' }, { key: 'kind', label: 'Kind', list: [{ id: 'other', label: 'Any other' }, { id: 'pension', label: 'Pensions' }, { id: 'group', label: 'For group companies' }] }]} />
        <div className="row below"><Field label="Security given for any of it" hint="Such as a charge over the premises"><input name="security" defaultValue={told.security} maxLength={300} /></Field><Field label="Arrangements that aren't in the balance sheet" hint="What they are for, and what they could cost"><input name="elsewhere" defaultValue={told.elsewhere} maxLength={300} /></Field></div>
      </Sect>
      <Sect title="Leases, loans and earlier tax">
        <Choose name="leases" label={all ? 'Leases that run for more than a year' : 'Finance leases and hire purchase'} value={a.leases} hint={all ? 'A small company puts most leases in its balance sheet. Leases of a year or less, and of things of low value, can stay out.' : small ? 'For a period that began before 2026, ordinary rents stay out of the balance sheet, but not agreements that in effect buy the thing.' : 'A micro-entity leaves ordinary rents out of its balance sheet, but not agreements that in effect buy the thing.'} list={[{ id: 'none', label: 'There are none', what: 'Nothing has to go in the balance sheet.' }, { id: 'in', label: 'They are in the balance sheet already', what: 'Somebody has posted what is owned and owed under them.' }, { id: 'out', label: 'There is one that isn\'t in the balance sheet yet', what: 'NewBooks doesn\'t work out how to put it there. An accountant can post it.' }]} />
        <div className="row below">{N('Long-term loans due within a year', 'soon', a.soon, 'The part of loans shown as due later that has to be repaid in the next twelve months.')}
          <Field label="Change to the tax of earlier years" hint="When this year's tax charge includes more or less tax for an earlier year. Put a minus sign for less."><input className="n" name="tax_earlier" defaultValue={a.tax_earlier || ''} placeholder="0" maxLength={14} /></Field></div>
      </Sect>
      {small && <>
        <Sect title="Notes a small company adds">
          <Field label="Doubts about whether the company can carry on" hint="Leave this empty when the directors have none." wide><textarea name="doubts" rows={2} defaultValue={s.doubts} maxLength={1000} /></Field>
          <div className="row below">{N('Debtors due after more than a year', 'late_debtors', s.late_debtors)}{N('Creditors due after more than five years', 'five_years', s.five_years)}{N('Loans that are secured', 'secured', s.secured)}<Field label="What they are secured on"><input name="secured_on" defaultValue={s.secured_on} maxLength={200} /></Field></div>
          <fieldset className="below"><legend>Rent under leases that aren&apos;t in the balance sheet</legend><div className="row">{N('Charged this year', 'lease_cost', s.short_leases.cost)}{N('Due within a year', 'lease_within', s.short_leases.within)}{N('Due in two to five years', 'lease_between', s.short_leases.between)}{N('Due after five years', 'lease_after', s.short_leases.after)}</div></fieldset>
          {m.figures.assets.length > 0 && <fieldset className="below"><legend>How long each kind of fixed asset is expected to last</legend><div className="row">{m.figures.assets.map((x) => <Field key={x.code} label={x.name}><input name={`life_${x.code}`} defaultValue={s.lives[x.code] ?? ''} placeholder="5 years" maxLength={60} /></Field>)}</div></fieldset>}
          <Rows name="shares" legend="Shares in issue" one="kind of share" add="Add a kind of share" start={s.shares} cols={[{ key: 'kind', label: 'Kind', wide: true, placeholder: 'Ordinary shares of £1 each' }, { key: 'number', label: 'How many', kind: 'n' }, { key: 'nominal', label: 'Nominal value in all, £', kind: 'n' }]} />
          <Rows name="related" legend="Dealings with related parties" one="related party" add="Add one" start={s.related} cols={[{ key: 'who', label: 'Who', placeholder: 'A company owned by a director' }, { key: 'what', label: 'What went on', wide: true, placeholder: 'It rents the yard to the company' }, { key: 'amount', label: 'Amount in the period', kind: 'n' }, { key: 'owed', label: 'Still owed', kind: 'n' }, { key: 'terms', label: 'Terms' }]} />
          <Rows name="donations" legend="Political donations" one="donation" add="Add a donation" start={s.donations} cols={[{ key: 'to', label: 'To whom', wide: true }, { key: 'amount', label: 'Amount', kind: 'n' }]} />
          <div className="row below"><Field label="Anything important since the period ended"><textarea name="events" rows={2} defaultValue={s.events} maxLength={1000} /></Field><Field label="Anything exceptional in size or kind in the figures"><textarea name="exceptional" rows={2} defaultValue={s.exceptional} maxLength={1000} /></Field></div>
          <div className="below"><Field label="Parent company" hint="Its name and where it is registered, if the company has one" wide><input name="parent" defaultValue={s.parent} maxLength={200} /></Field></div>
        </Sect>
        <Sect title="Accounting policies" lead="How the figures are arrived at, in the words that go in the accounts. Change them only where the company does something different.">
          <div className="stack">{(Object.keys(POLICY) as (keyof typeof POLICY)[]).map((k) => <Field key={k} label={POLICY[k]} wide><textarea name={`policy_${k}`} rows={2} defaultValue={s.policies[k] ?? POLICIES[k]} maxLength={1000} /></Field>)}{(usesCurrencies(c.org) || s.policies.currency) && <Field label="Other currencies" wide hint={usesCurrencies(c.org) ? undefined : 'Clear this if nothing was owed or held in another currency.'}><textarea name="policy_currency" rows={2} defaultValue={s.policies.currency ?? (usesCurrencies(c.org) ? CURRENCY : '')} maxLength={1000} /></Field>}</div>
        </Sect></>}
      <div className="buttons"><Send>Save the answers</Send></div>
    </Form>
  </Page>;
}
