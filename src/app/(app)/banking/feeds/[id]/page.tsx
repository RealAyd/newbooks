import Link from 'next/link';
import { allow, stop } from '../do';
import { Form, Over, Send } from '@/components/form';
import { Facts, Note, Page, Sect } from '@/components/ui';
import { PRIVACY, PROVIDER, TERMS } from '@/server/connect/bank-feed';
import { bankLink } from '@/server/domain/feeds';
import { found, idOf, screen } from '@/server/session';
import { showDate } from '@/lib/dates';
import { money } from '@/lib/money';

/**
 * Where somebody says again that a bank may share its accounts. The provider sets what this page has to say, and looks at it before it
 * lets software use it for real: who reads the accounts, what is shared and why, for how long, and how to stop.
 */
export default async function CarryOn({ params }: { params: Promise<{ id: string }> }) {
  const c = await screen('settings.manage', 'banking'), b = await found(bankLink(c, await idOf(params))), l = b.link, us = process.env.TRUELAYER_CLIENT_NAME?.trim() || 'NewBooks';
  const [me] = await c.db.q<{ name: string; email: string }>('select name, email from users where id = $1', [c.userId]);
  return <Page narrow title="Carry on sharing your account" back={{ href: '/banking/feeds', label: 'Bank feeds' }} lead={`${us}'s partner, ${PROVIDER}, would like 90 days access to your ${l.name} account details.`}>
    {l.status !== 'on' && <Note tone="bad">{`${l.name} has to be connected again from the start, on the page before this one.`}</Note>}
    <Sect title="What details am I sharing?">
      <p>{`To bring your bank lines into your accounts, ${PROVIDER} need permission to access the following information and share it with ${us}.`}</p>
      <ul className="prose"><li><b>Account number and sort code</b></li><li><b>Balance</b></li><li><b>Transactions</b></li></ul>
      <p className="below">{`${PROVIDER} are FCA-regulated, and won't share or use your personal data for anything else.`}</p>
      <p className="below">{`To keep your information secure, ${PROVIDER} connects to your account using bank-grade encryption.`}</p>
    </Sect>
    <Sect title="The accounts">
      <ul className="checks close">{b.feeds.map((f) => <li key={f.id}><span><b>{f.name}</b><small>{[[f.sort_code?.replace(/(\d\d)(\d\d)(\d\d)/, '$1-$2-$3'), f.account_number].filter(Boolean).join(' '), f.balance !== null && `${money(f.balance)} when it was last read`, f.bank_account_id ? 'Its lines come here' : 'Its lines aren\'t brought in'].filter(Boolean).join('. ')}</small></span></li>)}</ul>
      <Facts items={[!!l.ends_on && [b.over ? 'Sharing ended on' : 'Shared until', showDate(l.ends_on)], ['If you allow it', 'For 90 days from today'], ['Who is agreeing', me?.name ?? c.userName]]} />
      {me?.email && <p className="sub">{`Their email address is ${me.email}.`}</p>}
      <p className="sub">{`${PROVIDER} is given your name and email address, because it has to know who agreed.`}</p>
    </Sect>
    {l.status === 'on' && <Form act={allow} label="Allow"><input type="hidden" name="id" value={l.id} />
      <div className="buttons"><Send>Allow</Send><Link href="/banking/feeds">Not now</Link></div>
      <p className="sub">By choosing ‘Allow’, you agree to {PROVIDER}’s <a href={TERMS} target="_blank" rel="noreferrer">Terms of Service</a> and <a href={PRIVACY} target="_blank" rel="noreferrer">Privacy Policy</a>.</p></Form>}
    <Sect title="Or stop sharing" lead="You don't have to do either now. If you do nothing, sharing stops by itself when the 90 days end.">
      <Over label="Stop sharing" title={l.name} lead={`${PROVIDER} is told to forget the bank's permission, and nothing more comes from ${l.name}. Statements then have to be imported as files again. To have lines come by themselves once more, somebody has to agree at the bank from the start. The lines that already came stay.`}>
        <Form act={stop} label="Stop sharing"><input type="hidden" name="id" value={l.id} /><div className="buttons"><Send kind="stop">Stop sharing</Send></div></Form></Over>
    </Sect>
  </Page>;
}
