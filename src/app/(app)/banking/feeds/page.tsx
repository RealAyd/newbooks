import Link from 'next/link';
import { cards, connect, fetchNow, look, noCards, place, stop, unplace } from './do';
import { Field, Form, Over, Secret, Send } from '@/components/form';
import { Options } from '@/components/lines';
import { when } from '@/components/trail';
import { Empty, Facts, Go, Note, Page, Sect, Tell } from '@/components/ui';
import { bankList } from '@/server/choices';
import { PROVIDER } from '@/server/connect/bank-feed';
import { practises } from '@/server/connect/services';
import { allowed } from '@/server/context';
import { type BankLink, type Feed, bankLinks, cardLink, cardsClosed, feedsClosed, isCardBalance } from '@/server/domain/feeds';
import { screen } from '@/server/session';
import { showDate, startOfMonth } from '@/lib/dates';
import { cash } from '@/lib/currency';
import { money } from '@/lib/money';

const numbers = (f: Feed): string => [f.sort_code?.replace(/(\d\d)(\d\d)(\d\d)/, '$1-$2-$3'), f.account_number].filter(Boolean).join(' ');
function State({ b }: { b: BankLink }) {
  const l = b.link;
  if (l.status !== 'on') return <Tell tone="bad">Has to be connected again</Tell>;
  if (b.over) return <Tell tone="bad">{`Its 90 days ended on ${showDate(l.ends_on)}`}</Tell>;
  return <Tell tone={b.left !== null && b.left <= 14 ? 'hold' : 'good'}>{l.practice ? 'Connected to the practice bank' : 'Connected'}</Tell>;
}
export default async function Feeds() {
  const c = await screen('bank.view', 'banking'), [all, every, card] = await Promise.all([bankLinks(c), bankList(c), cardLink(c)]), manage = allowed(c, 'settings.manage'), process = allowed(c, 'bank.process'), closed = feedsClosed(c), practice = practises(c.org);
  // The balance at Stripe is kept as a bank account, but it isn't one that a bank's lines could go to, even after Stripe is stopped.
  const banks = every.filter((b) => b.id !== card?.bank?.id && !isCardBalance({ name: b.label })), pounds = banks.filter((b) => b.currency === 'GBP'), cardsOn = card?.link.status === 'on', noCard = cardsClosed(c);
  const name = new Map(every.map((b) => [b.id, b.label])), taken = new Set(all.flatMap((b) => b.feeds.map((f) => f.bank_account_id))), free = banks.filter((b) => !taken.has(b.id)), fed = cardsOn || all.some((b) => b.link.status === 'on' && !b.over && b.feeds.some((f) => f.bank_account_id));
  return <Page title="Bank feeds" back={{ href: '/banking', label: 'Bank accounts' }} actions={process && fed && <Form act={fetchNow} className="plain-form" label="Fetch the latest lines"><Send kind="plain">Fetch the latest lines</Send></Form>}
    lead={`Once somebody has agreed at the bank, its lines come here by themselves every morning. NewBooks reads them through ${PROVIDER}, which the Financial Conduct Authority has authorised to. Nothing here can move money.`}>
    {practice && <Note>{`${c.org.settings.trial ? 'This is a trial copy' : 'This is a demonstration'}, so the bank is a practice copy that is part of NewBooks. `}<Link href="/connect/practice/bank">Make something happen at the practice bank</Link></Note>}
    {closed && !all.length && <Note tone="hold">{`No bank can be connected from this server yet. ${closed}`}</Note>}
    {all.map((b) => { const l = b.link, waiting = b.feeds.filter((f) => !f.bank_account_id && !f.ignored);
      return <Sect key={l.id} title={l.name} aside={manage && l.status === 'on' && (b.over || (b.left !== null && b.left <= 14)) && <Go href={`/banking/feeds/${l.id}`}>Let it carry on</Go>}>
        <State b={b} />
        <Facts items={[['Since', `${when(l.started_at)}${l.by ? `, by ${l.by}` : ''}`], !!l.ends_on && [b.over ? 'Ended on' : 'May share until', showDate(l.ends_on)], !!l.ends_on && !b.over && b.left !== null && ['Days left', String(b.left)]]} />
        {l.problem && <Note tone="bad">{l.problem}</Note>}
        {b.over && <Note tone="hold">{`A bank lets its accounts be read for 90 days at a time. Nothing has come since ${showDate(l.ends_on)}. ${manage ? 'Say that it may carry on, and the lines since then come at once.' : 'Somebody who manages settings can say that it may carry on.'}`}</Note>}
        <ul className="checks close">{b.feeds.map((f) => <li key={f.id}><span><b>{f.name}</b><small>{[numbers(f), f.bank_account_id ? `Its lines go to ${name.get(f.bank_account_id) ?? 'a bank account'}, from ${showDate(f.from_day)} on.${f.fetched_at ? ` The last came ${when(f.fetched_at)}.` : ''}${f.balance !== null ? ` The bank says ${cash(f.balance, f.currency)} is in it.` : ''}` : f.ignored ? 'Left alone, because it isn\'t kept here.' : 'Nobody has said which bank account this is.', f.problem].filter(Boolean).join('. ').replace(/\.\./g, '.')}</small></span>
          {manage && l.status === 'on' && (f.bank_account_id || f.ignored) && <Form act={unplace} className="plain-form" label={`Stop ${f.name}`} sure={f.bank_account_id ? `Stop bringing in lines for ${f.name}? The ones that came stay.` : undefined}><input type="hidden" name="feed" value={f.id} /><Send kind="link" small>{f.bank_account_id ? 'Stop' : 'Use it after all'}</Send></Form>}</li>)}</ul>
        {manage && l.status === 'on' && waiting.map((f) => { const fits = free.filter((b) => b.currency === f.currency); return <Form key={f.id} act={place} label={`Where ${f.name} goes`}><input type="hidden" name="feed" value={f.id} />
          <div className="row"><Field label={`${f.name}${numbers(f) ? `, ${numbers(f)},` : ''} is`}><select name="to" defaultValue={fits[0]?.id ?? 'none'}><Options list={fits} /><option value="none">Not a bank account that is kept here</option></select></Field>
            <Field label="Bring in lines from" hint="The day after the last line already on its statement, or later"><input type="date" name="from" defaultValue={c.today} max={c.today} /></Field></div>
          <div className="buttons"><Send>Save</Send></div></Form>; })}
        {!b.feeds.length && l.status === 'on' && <p className="below">NewBooks doesn't know yet which accounts it shares.</p>}
        {manage && l.status === 'on' && !b.over && <Form act={look} className="plain-form" label={`Look again at what ${l.name} shares`}><input type="hidden" name="id" value={l.id} /><Send kind="link" small>Look again at what it shares</Send></Form>}
        {l.status === 'lapsed' && <Note tone="hold">{`Connect ${l.name} again below. Its accounts carry on from where they stopped, and nobody has to say again which is which.`}</Note>}
        {manage && <Over label={`Stop ${l.name} sharing`} title={l.name} lead={`${PROVIDER} is told to forget the bank's permission, and NewBooks forgets its keys. The lines that came stay. To have them come again, somebody has to agree at the bank from the start.`}><Form act={stop} label={`Stop ${l.name} sharing`}><input type="hidden" name="id" value={l.id} /><div className="buttons"><Send kind="stop">Stop sharing</Send></div></Form></Over>}
      </Sect>; })}
    {!all.length && !closed && <Empty>No bank is connected. Statements are imported as files until one is.</Empty>}
    {manage && !closed && <Sect title={all.length ? 'Connect another bank' : 'Connect a bank'} lead={practice ? 'You agree on a practice page, and the practice bank shares the accounts that are kept here.' : `You choose your bank on ${PROVIDER}'s page and sign in to it there. NewBooks never sees what you sign in with. The bank then lets its accounts be read for 90 days, and NewBooks asks you before that ends.`}>
      <Form act={connect} label="Connect a bank"><div className="buttons"><Send>Connect a bank</Send></div></Form></Sect>}
    {!manage && !all.length && !closed && <p className="sub">Somebody who manages settings can connect a bank.</p>}
    <Sect title="Card payments through Stripe" lead="The balance at Stripe is kept here as an account of its own, and everything that changes it is a line on its statement. So an invoice paid by card is marked paid in full, Stripe's fee goes to bank charges, and a payout is matched to the line it makes at your bank. Nobody has to run a report to explain a payout.">
      {card && <>
        <Tell tone={cardsOn ? (card.feed?.problem ? 'hold' : 'good') : 'bad'}>{cardsOn ? (card.link.practice ? 'Connected to the practice copy of Stripe' : card.link.name === 'Stripe' ? 'Connected' : 'Connected, in test mode') : 'Needs a new key'}</Tell>
        <Facts items={[['Since', `${when(card.link.started_at)}${card.link.by ? `, by ${card.link.by}` : ''}`], !!card.bank && ['Kept here as', <Link key="b" href={`/banking?account=${card.bank.id}`}>{name.get(card.bank.id) ?? card.bank.name}</Link>], !!card.feed?.from_day && ['From', showDate(card.feed.from_day)], !!card.feed?.fetched_at && ['Last read', when(card.feed.fetched_at)], card.feed?.balance != null && ['Stripe says it holds', money(card.feed.balance)]]} />
        {(card.link.problem ?? card.feed?.problem) && <Note tone="bad">{card.link.problem ?? card.feed?.problem}</Note>}
        {manage && cardsOn && <Over label="Stop reading Stripe" title="Stripe" lead="NewBooks forgets the key, and nothing more comes. What came stays. Delete the key at Stripe as well, so that it is worth nothing anywhere."><Form act={noCards} label="Stop reading Stripe"><div className="buttons"><Send kind="stop">Stop reading Stripe</Send></div></Form></Over>}
      </>}
      {!cardsOn && (noCard ? <Note tone="hold">{`Stripe can't be connected from this server yet. ${noCard}`}</Note> : manage ? <Form act={cards} label="Connect Stripe" className="form">
        {practice && <p className="sub">This is a demonstration, so Stripe is a practice copy that is part of NewBooks. Type any made-up key that starts rk_test_, such as rk_test_practice123.</p>}
        <Secret label="Restricted key from Stripe" name="key" apart hint="Make it at Stripe, with read access to the balance, balance transactions and charges, and nothing more. It starts rk_live_. NewBooks only ever reads with it, and won't take a secret key, which could do anything." />
        <div className="row"><Field label="The bank account that Stripe pays out to"><select name="to" defaultValue={pounds[0]?.id ?? ''}><Options list={pounds} /><option value="">Not one that is kept here</option></select></Field>
          <Field label="Bring in what happened from" hint="Everything that changed the balance since this day"><input type="date" name="from" defaultValue={card?.feed?.from_day ?? startOfMonth(c.today)} max={c.today} required /></Field></div>
        <div className="buttons"><Send>{card ? 'Connect Stripe again' : 'Connect Stripe'}</Send></div></Form> : <p className="sub">Somebody who manages settings can connect Stripe.</p>)}
    </Sect>
  </Page>;
}
