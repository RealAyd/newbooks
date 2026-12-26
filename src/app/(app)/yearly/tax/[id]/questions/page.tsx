import { outside, questions } from '../do';
import { Field, Form, Send } from '@/components/form';
import { Rows } from '@/components/rows';
import { Note, Page, Sect } from '@/components/ui';
import { lentFrom, taxReturn } from '@/server/domain/ct-return';
import { found, idOf, screen } from '@/server/session';
import { showDate } from '@/lib/dates';
import { money } from '@/lib/money';

const N = (label: string, name: string, value: number, hint?: string) => <Field label={label} hint={hint}><input className="n" inputMode="numeric" name={name} defaultValue={value || ''} placeholder="0" maxLength={14} /></Field>;
export default async function TaxQuestions({ params }: { params: Promise<{ id: string }> }) {
  const c = await screen('tax.edit', 'tax'), id = await idOf(params), { accounts: m, mine } = await found(taxReturn(c, id)), { row } = mine, a = row.answers, back = { href: `/yearly/tax/${id}`, label: `Tax return to ${showDate(row.ends_on)}` };
  if (row.status !== 'draft') return <Page title="What NewBooks can't know" back={back}><Note>This return has been declared, so the answers can&apos;t change. Take it back to a draft first.</Note></Page>;
  const [bank] = await c.db.q<{ sort_code: string | null; account_number: string | null }>('select sort_code, account_number from bank_accounts where org_id = $1 and sort_code is not null and account_number is not null order by name, id limit 1', [c.org.id]);
  const start = a.done || a.lent.length ? { lent: a.lent, owing: a.owing } : lentFrom(m), typed = mine.carried === 'typed' || mine.carried === 'unknown', paidBack = start.lent.flatMap((l) => l.back.map((b) => ({ name: l.name, ...b })));
  return <Page title="What NewBooks can't know" back={back} lead={`A few things about tax for ${showDate(row.starts_on)} to ${showDate(row.ends_on)} that aren't in the books. Leave empty whatever doesn't apply.`}>
    {a.outside !== null ? <Sect title="How this return is made" lead={`It is made with other software, and comes to ${money(a.outside)}. NewBooks only puts that tax in the accounts.`}>
      <Form act={outside} label="Make the return here"><input type="hidden" name="id" value={id} /><input type="hidden" name="where" value="here" /><div className="buttons"><Send kind="plain">Make it here after all</Send></div></Form></Sect>
      : <>
        <Form act={questions} keep className="wide-form" label="What NewBooks can't know"><input type="hidden" name="id" value={id} />
          <Sect title="Other companies" lead="Companies that the same person or people control share the limits that decide the rate of tax, wherever they are and however briefly. Dormant ones don't count.">
            <div className="row">{N('Other companies under the same control', 'associated', a.associated)}{N('Annual investment allowance they have claimed, £', 'others', a.others, 'All of them share one allowance of £1 million a year.')}</div>
            <div className="ticks below"><label className="tick"><input type="checkbox" name="holding" value="yes" defaultChecked={a.holding} /><span>The company exists mainly to hold investments<small>Such as shares, or money on deposit. NewBooks doesn&apos;t make that kind of company&apos;s return.</small></span></label>
              <label className="tick"><input type="checkbox" name="use_loss" value="yes" defaultChecked={a.use_loss} /><span>Set a loss against this period&apos;s other income first<small>What is left is carried to later years.</small></span></label></div>
            <div className="row below"><label className="field"><span>Did it have to pay in instalments?</span><select name="instalments" defaultValue={a.instalments === null ? '' : a.instalments ? 'yes' : 'no'}><option value="">Not said</option><option value="no">No</option><option value="yes">Yes, as a large company</option></select><small>Only companies with profits over £1.5 million for two years running do.</small></label>
              <Field label="Corporation tax already paid for this period" hint="Pounds and pence"><input className="n" inputMode="decimal" name="paid" defaultValue={a.paid ? money(a.paid, { symbol: false }) : ''} placeholder="0.00" maxLength={16} /></Field></div>
          </Sect>
          {typed && <Sect title="What the last return carried forward" lead="The return before this one wasn't made here. Copy in what its computation left: the value of each pool of equipment that hadn't been claimed yet, and any losses.">
            <div className="row">{N('Main pool', 'pool_main', a.pools?.main ?? 0)}{N('Special rate pool', 'pool_special', a.pools?.special ?? 0)}{N('Trading losses from before April 2017', 'loss_early', a.losses?.early ?? 0)}{N('Trading losses since April 2017', 'loss_later', a.losses?.later ?? 0)}</div></Sect>}
          <Sect title="Loans to directors and other owners" lead="A company pays tax on money it lent to somebody who owns part of it, if they still owed it when the period ended. The tax comes off again for whatever is paid back within nine months.">
            <Rows name="lent" legend="Lent in this period and still owed when it ended" one="loan" add="Add somebody" start={start.lent} cols={[{ key: 'name', label: 'Who', wide: true, max: 56 }, { key: 'owed', label: 'Still owed at the end', kind: 'n' }, { key: 'early', label: 'Of which lent before 6 April 2026', kind: 'n' }]} />
            <Rows name="back" legend={`Paid back or written off since ${showDate(row.ends_on)}`} one="repayment" add="Add a repayment" start={paidBack} cols={[{ key: 'name', label: 'Who, written the same way', wide: true, max: 56 }, { key: 'on', label: 'On', kind: 'day' }, { key: 'amount', label: 'Amount', kind: 'n' }, { key: 'how', label: 'How', list: [{ id: 'repaid', label: 'Paid back' }, { id: 'released', label: 'Written off or given up' }] }]} />
            <div className="row below">{N('Everything owners owed the company at the end', 'owing', start.owing, 'Loans from earlier periods count here too.')}</div>
          </Sect>
          <Sect title="Where HMRC pays anything back" lead="HMRC asks for a bank account on every return, in case there is something to pay back.">
            <div className="row"><Field label="Name of the bank"><input name="bank_name" defaultValue={a.bank?.bank ?? ''} maxLength={56} /></Field><Field label="Sort code"><input name="bank_sort" defaultValue={a.bank?.sort ?? bank?.sort_code ?? ''} inputMode="numeric" maxLength={8} /></Field>
              <Field label="Account number"><input name="bank_account" defaultValue={a.bank?.account ?? bank?.account_number ?? ''} inputMode="numeric" maxLength={10} /></Field><Field label="Name the account is in"><input name="bank_holder" defaultValue={a.bank?.name ?? c.org.name.slice(0, 28)} maxLength={28} /></Field></div>
          </Sect>
          <Sect title="Anything HMRC should know"><Field label="A note for the computation" hint="Such as why a cost is unusually large this year. Leave it empty when there is nothing." wide><textarea name="note" rows={3} defaultValue={a.note} maxLength={1500} /></Field>
            <div className="buttons below"><Send>Save the answers</Send></div></Sect>
        </Form>
        <Sect title="A return made with other software" lead="If an accountant makes this return with other software, give the tax it comes to. NewBooks then puts that in the accounts and leaves the return alone.">
          <Form act={outside} label="A return made with other software"><input type="hidden" name="id" value={id} /><input type="hidden" name="where" value="outside" /><div className="row"><Field label="The tax the return comes to" hint="Pounds and pence"><input className="n" inputMode="decimal" name="tax" placeholder="0.00" maxLength={16} required /></Field></div><div className="buttons"><Send kind="plain">It is made with other software</Send></div></Form></Sect>
      </>}
  </Page>;
}
