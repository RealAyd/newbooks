import Link from 'next/link';
import { assistant, bank, limits, modules, organisation, worth } from './do';
import { Field, Form, Open, Send } from '@/components/form';
import { SettingsTabs } from '@/components/settings-tabs';
import { when } from '@/components/trail';
import { Go, Note, Page, Sect, Tell } from '@/components/ui';
import { aiAvailable, aiOn } from '@/server/ai';
import { MODULES, Module, byOnePerson, hasModule } from '@/server/context';
import { EFFORT } from '@/server/core';
import { smallest } from '@/server/domain/advance';
import { type BankAccount, bankAccounts } from '@/server/domain/banking';
import { currencyList } from '@/server/choices';
import { HOME, nameOf } from '@/lib/currency';
import { inboxOf, keepsMail, mailReady } from '@/server/domain/mail';
import { paysClosed } from '@/server/domain/paying';
import { quoteRule } from '@/server/domain/quotes';
import { reclaims } from '@/server/domain/tax-codes';
import { screen } from '@/server/session';
import { MONTHS } from '@/lib/dates';
import { LAYOUTS } from '@/server/paying/files';
import { listed } from '@/lib/words';

const plain = (p: number): string => (p / 100).toFixed(2);
const sort = (s: string | null): string => (s ? s.replace(/(\d\d)(?=\d)/g, '$1-') : '');

function BankForm({ b, currencies }: { b?: BankAccount; /** The ones that are switched on. */ currencies: { id: string; label: string }[] }) {
  return <Form act={bank} keep={!!b} label={b ? b.name : 'New bank account'}>{b && <input type="hidden" name="id" value={b.id} />}
    <div className="row"><Field label="Name" hint={b && b.currency !== HOME ? `It holds ${nameOf(b.currency)}.` : undefined}><input name="name" required maxLength={80} defaultValue={b?.name} /></Field><Field label="Sort code"><input name="sort" inputMode="numeric" maxLength={8} defaultValue={sort(b?.sort_code ?? null)} /></Field><Field label="Account number"><input name="account" inputMode="numeric" maxLength={8} defaultValue={b?.account_number ?? ''} /></Field>{!b && currencies.length > 0 && <Field label="It holds" hint="This can't change once it is added."><select name="currency" defaultValue={HOME}><option value={HOME}>Pounds</option>{currencies.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}</select></Field>}</div>
    {(currencies.length > 0 || b?.iban) && <div className="row"><Field label="IBAN" hint="Printed on invoices in another currency, for customers abroad."><input name="iban" maxLength={42} autoComplete="off" defaultValue={b?.iban?.replace(/(.{4})(?=.)/g, '$1 ') ?? ''} /></Field><Field label="BIC or SWIFT code"><input name="bic" maxLength={11} autoComplete="off" defaultValue={b?.bic ?? ''} /></Field></div>}
    {b && b.currency === HOME && <><div className="row"><Field label="File for many payments at once" hint="Each bank takes its own. Yours may have to switch this on first." wide><select name="file" defaultValue={b.pay_file}>{Object.entries(LAYOUTS).map(([k, l]) => <option key={k} value={k}>{l.name}</option>)}</select></Field></div>
      <div className="row"><Field label="A run shows on your statement as"><select name="one" defaultValue={b.pay_as_one ? 'yes' : 'no'}><option value="no">One amount for each supplier</option><option value="yes">One amount for the whole run</option></select></Field><Field label="Bacs service user number" hint="Only for a Bacs file. Your bank gives you one."><input name="su" inputMode="numeric" maxLength={6} autoComplete="off" defaultValue={b.service_user ?? ''} /></Field></div></>}
    <div className="buttons"><Send kind={b ? 'plain' : 'main'}>{b ? 'Save this account' : 'Add the account'}</Send></div></Form>;
}
export default async function Settings() {
  const c = await screen('settings.manage'), o = c.org, s = o.settings, rule = quoteRule(o), [banks, [{ swept }]] = await Promise.all([bankAccounts(c), c.db.q<{ swept: string | null }>('select swept_at as swept from organisations where id = $1', [o.id])]);
  const paid = banks.find((b) => b.sort_code && b.account_number && b.currency === HOME), away = currencyList(c), kept = keepsMail(o), inbox = inboxOf(o), effort = (k: string) => Math.round(((s.effort?.[k] ?? EFFORT[k]!.seconds) / 60) * 100) / 100, key = aiAvailable(), closed = paysClosed(c);
  return <Page title="Settings" lead={`How NewBooks works for ${o.name}. Every change here is kept in the audit trail.`}>
    <SettingsTabs on="organisation" />
    <Sect title="Organisation" lead="Printed on your orders, invoices and remittance advices."><Form act={organisation} keep>
      <div className="row"><Field label="Name"><input name="name" required maxLength={120} defaultValue={o.name} /></Field><Field label="Email" hint="Replies to anything NewBooks sends come here."><input type="email" name="email" maxLength={200} defaultValue={o.email ?? ''} /></Field></div>
      <div className="row"><Field label="Address"><textarea name="address" rows={4} maxLength={500} defaultValue={o.address ?? ''} /></Field><div className="stack"><Field label="Company number"><input name="company" maxLength={20} defaultValue={o.company_number ?? ''} /></Field><Field label="VAT number" hint={o.sector === 'academy' ? 'Leave empty if not registered. The VAT on what you buy is then claimed on form VAT126.' : 'Leave empty if not registered. The VAT on what you buy is then part of what it costs.'}><input name="vat" maxLength={20} defaultValue={o.vat_number ?? ''} /></Field><Field label="Registered from" hint="Only needed if you register after you start using NewBooks."><input type="date" name="from" defaultValue={s.vatFrom ?? ''} /></Field></div></div>
      <p className="more">{`The financial year starts in ${MONTHS[o.year_start_month - 1]}. That was fixed when the organisation was set up, because every period and budget depends on it.`}</p>
      <div className="buttons"><Send>Save details</Send></div></Form></Sect>
    <Sect title="Bank accounts" lead={paid ? `Customers are asked to pay into ${paid.name}, the first account here with a sort code and number.` : 'Customers are asked to pay into the first account here that has a sort code and number. None does yet.'}><div className="accounts">{banks.map((b) => <BankForm key={b.id} b={b} currencies={away} />)}<Open label="Add a bank account"><BankForm currencies={away} /></Open></div></Sect>
    <Sect title="Other currencies" lead={away.length ? `You also use ${listed(away.map((x) => nameOf(x.id)))}.` : 'Everything is in pounds. Switch on a currency if you buy, sell or hold money in one.'}><Go plain href="/rates">Exchange rates</Go></Sect>
    <Sect title="Parts in use" lead="Turning a part off takes it out of the menu. Its records are kept, and come back when it is turned on again."><Form act={modules} keep>
      <fieldset className="ticks"><legend className="unseen">Parts in use</legend>{(Object.keys(MODULES) as Module[]).map((m) => <label key={m} className="tick"><input type="checkbox" name="module" value={m} defaultChecked={hasModule(o, m)} /><span>{MODULES[m].name}<small>{MODULES[m].what}</small></span></label>)}</fieldset>
      <div className="buttons"><Send>Save parts in use</Send></div></Form></Sect>
    <Sect title="Limits" lead="What NewBooks lets through by itself, and what it passes to a person."><Form act={limits} keep>
      <div className="row"><Field label="A finance director also approves requests above" hint={`${reclaims(o, c.today) ? 'Before VAT' : 'With VAT'}, whoever has approved it already.`}><input name="director" className="n" inputMode="decimal" required defaultValue={plain(Number(s.directorLimit ?? 2_500_000))} /></Field><Field label="Share out amounts paid in advance from" hint="Suggested at month end when at least this much of a bill or a sale belongs to later months."><input name="advance" className="n" inputMode="decimal" required defaultValue={plain(smallest(c))} /></Field></div>
      <div className="row"><Field label="Accept a price this much higher (%)" hint="Compared with the price on the order. No more than 25."><input name="percent" className="n" inputMode="decimal" required defaultValue={Number(s.priceTolerancePercent ?? 1)} /></Field><Field label="And this much in total on a line" hint="An increase has to be within both. Set either to 0 to question every one."><input name="pence" className="n" inputMode="decimal" required defaultValue={plain(Number(s.priceTolerancePence ?? 1000))} /></Field></div>
      <div className="row"><Field label="Quotes a request needs" hint="Counting the supplier it names. It waits until it has them, or somebody says why it can't."><select name="quotes" defaultValue={rule?.count ?? ''}><option value="">None</option>{[2, 3, 4, 5].map((n) => <option key={n} value={n}>{n}</option>)}</select></Field><Field label="When it is for more than" hint={`${reclaims(o, c.today) ? 'Before VAT' : 'With VAT'}. Only matters when quotes are needed.`}><input name="quotesAbove" className="n" inputMode="decimal" defaultValue={rule ? plain(rule.above) : ''} /></Field></div>
      <label className="tick"><input type="checkbox" name="alone" defaultChecked={byOnePerson(o)} /><span>One person runs everything here<small>They can approve payments, bills, journals and budgets that they prepared themself, and it is recorded that they did both. It only applies while nobody else is able to approve them.</small></span></label>
      <div className="buttons"><Send>Save limits</Send></div></Form></Sect>
    <Sect id="assistant" title="Claude" lead="NewBooks answers common questions and reads PDF invoices with its own fixed rules. Claude adds questions in any wording, and invoices that were photographed or scanned.">
      {!key && <Note>This server isn't connected to Claude, so turning this on changes nothing until whoever runs it adds a key.</Note>}
      <Form act={assistant} keep><label className="tick"><input type="checkbox" name="ai" defaultChecked={s.ai === true} /><span>Use Claude<small>The question, the records looked up to answer it and the invoices to be read are sent to Anthropic, which keeps them for 30 days. Each person's questions only reach records they may see. NewBooks still calculates every figure, and Claude can't change anything.</small></span></label><div className="buttons"><Send>Save this choice</Send></div></Form></Sect>
    <Sect title="What the work is worth" lead="NewBooks counts the work it does by the minutes a person would have taken. Those are assumptions, so make them yours."><Form act={worth} keep>
      <div className="row"><Field label="Cost of an hour of finance time" hint="Pay, pension and National Insurance."><input name="hourly" className="n" inputMode="decimal" defaultValue={s.hourlyCost ? plain(Number(s.hourlyCost)) : ''} /></Field></div>
      <details><summary>Minutes for each task</summary><div className="minutes">{Object.entries(EFFORT).map(([k, e]) => <label key={k}><span>{e.label}</span><input name={`effort.${k}`} className="n" inputMode="decimal" defaultValue={effort(k)} /></label>)}</div></details>
      <div className="buttons"><Send>Save these figures</Send><Link href="/reports/work-removed">See what has been done</Link></div></Form></Sect>
    <Sect title="This server" lead="Set by whoever runs it."><ul className="checks close">
      <li><Tell tone={kept ? 'quiet' : mailReady() ? 'good' : 'hold'}>{kept ? 'No email leaves' : mailReady() ? 'Sending email' : 'Not sending email'}</Tell><span><small>{kept ? `${s.trial ? 'This is a trial copy with real addresses in it' : 'This is a demonstration'}, so messages are only marked as sent.` : mailReady() ? 'Orders, invoices, remittances and reminders go out as soon as they are ready.' : 'Download orders, invoices and remittances and send them yourself. To have NewBooks send them, whoever runs this server adds the mail settings.'}</small></span></li>
      <li><Tell tone={inbox ? 'good' : 'hold'}>{inbox ? 'Receiving email' : 'Not receiving email'}</Tell><span><small>{inbox ? <>Have suppliers send bills and questions to <b>{inbox}</b>, or forward them there.</> : 'Upload invoices under Paying, or have a mail service connected so suppliers can email them in.'}</small></span></li>
      <li><Tell tone={swept ? 'good' : 'hold'}>{swept ? 'Daily round running' : 'Daily round not run yet'}</Tell><span><small>{swept ? `Last done ${when(swept)}. ` : ''}{`Each working day it ${kept || mailReady() ? 'sends reminders, chases customers' : 'lists who to chase'} and watches contract dates.`}</small></span></li>
      <li><Tell tone={aiOn(o) ? 'good' : 'quiet'}>{aiOn(o) ? 'Claude connected' : 'Claude not in use'}</Tell><span><small>{key ? 'This server can use Claude. Each organisation decides whether to.' : 'This server isn\'t connected to Claude.'}</small></span></li>
      <li><Tell tone="quiet">Paying suppliers</Tell><span><small>{`NewBooks prepares each run and two people approve it. You then upload a file at your bank${closed ? '. Agreeing payments at your bank straight from a run isn\'t set up on this server.' : ', or agree each payment there straight from the run.'}`}</small></span></li>
    </ul></Sect>
  </Page>;
}
