import { notFound } from 'next/navigation';
import { pay } from './do';
import { Field, Form, Send } from '@/components/form';
import { Facts, Go, Note, Page } from '@/components/ui';
import { remembered } from '@/server/connect/practice';
import type { PracticePay } from '@/server/connect/practice/bank-pay';
import { practises } from '@/server/connect/services';
import { bankAccounts } from '@/server/domain/banking';
import { Query, query, screen } from '@/server/session';
import { dashed } from '@/lib/bank';
import { HOME } from '@/lib/currency';
import { money } from '@/lib/money';

/** Where the person would be at their own bank, agreeing one payment. */
export default async function Pay({ searchParams }: { searchParams: Query }) {
  const c = await screen('pay.prepare', 'payables'), { payment = '' } = await query(searchParams);
  if (!practises(c.org)) notFound();
  const p = (await remembered<PracticePay>(c, 'bank_pay'))?.payments.find((x) => x.id === payment);
  if (!p) notFound();
  const banks = (await bankAccounts(c)).filter((b) => b.currency === HOME && b.sort_code && b.account_number);
  return <Page narrow title="Your bank would ask you to agree this" lead={`${c.org.name} ${c.org.settings.trial ? 'is a trial copy' : 'is a demonstration'}, so NewBooks uses a practice bank that is part of it. No money moves, and nothing leaves.`}>
    <Note>With real records you would choose your bank here, sign in to it, and agree the payment in the bank's own way. NewBooks never sees how you sign in.</Note>
    <Facts items={[['Pay', p.name], ['Amount', money(p.amount)], ['To', `${dashed(p.sort)}, account ${p.account}`], ['Reference', p.reference]]} />
    {p.status === 'authorization_required' ? <Form act={pay} label="Your answer to the bank"><input type="hidden" name="payment" value={p.id} />
      <div className="row"><Field label="Pay it from"><select name="from">{banks.map((b) => <option key={b.id} value={b.id}>{`${b.name}, ${dashed(b.sort_code!)} ${b.account_number}`}</option>)}</select></Field></div>
      <div className="buttons"><Send name="answer" value="yes">{`Agree to pay ${money(p.amount)}`}</Send><Send kind="plain" name="answer" value="no">Cancel</Send><Send kind="plain" name="answer" value="funds">Have the bank turn it down</Send></div></Form>
      : <><p>This payment has already been answered.</p><div className="buttons"><Go href="/payables/runs">Payment runs</Go></div></>}
  </Page>;
}
