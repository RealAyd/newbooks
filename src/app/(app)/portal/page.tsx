import { ask, give } from './do';
import { Drop } from '@/components/drop';
import { Field, Form, Send } from '@/components/form';
import { More, STEP } from '@/components/list';
import { Table } from '@/components/table';
import { Get, Page, Sect, Tell, type Tone } from '@/components/ui';
import { portal, type Theirs } from '@/server/domain/portal';
import { Query, query, screen } from '@/server/session';
import { HOME, cash } from '@/lib/currency';
import { showDate } from '@/lib/dates';

const TONE: Record<string, Tone> = { 'On hold': 'hold', 'In dispute': 'hold', Rejected: 'bad', 'Waiting for approval': 'wait', Approved: 'hold' };
const amount = (i: { gross: number; currency: string }): string => cash(i.gross, i.currency, { symbol: i.currency !== HOME });
export default async function Portal({ searchParams }: { searchParams: Query }) {
  const c = await screen('portal.view'), q = await query(searchParams), n = Math.min(300, Math.max(STEP, Number(q.n) || STEP)), p = await portal(c, n), late = p.open.filter((i) => i.due < c.today).length;
  const count = p.open.length + p.more;
  return <Page title={`Your invoices with ${c.org.name}`} lead={count ? `${count === 1 ? 'One is' : `${count} are`} waiting to be paid, ${p.due} in all.${late ? ` ${late === 1 ? 'One is' : `${late} are`} past the due date, and the reason is beside it.` : ''}` : 'Everything we have from you has been paid.'}>
    <Table caption="Invoices waiting to be paid" rows={p.open} cols={[{ key: 'ref', label: 'Invoice' }, { key: 'date', label: 'Dated', kind: 'date' }, { key: 'due', label: 'Due', kind: 'date' }, { key: 'gross', label: 'Amount', kind: 'money', cell: amount }, { key: 'stage', label: 'Where it is', cell: (i) => <Tell tone={TONE[i.stage] ?? 'good'}>{i.stage}</Tell> }, { key: 'words', label: 'What happens next', wide: true }]} empty="Nothing is waiting." />
    {p.more > 0 && <More rows={[...p.open, 0]} n={p.open.length} q={q} path="/portal" />}
    {p.checking.length > 0 && <Sect title="Received, and being checked" lead="These will join the list once somebody has read them."><Table caption="Files being checked" rows={p.checking} cols={[{ key: 'name', label: 'File', wide: true }, { key: 'date', label: 'Sent', kind: 'date' }]} /></Sect>}
    <div className="two sect">
      <Sect title="Send an invoice or credit note" lead="Quote our order number on it, and it is matched straight away."><Drop title="Choose files, or drop them here" hint="PDF, JPEG or PNG, up to 10 MB each." accept=".pdf,.png,.jpg,.jpeg" send={give} label="Files to send" /></Sect>
      <Sect id="ask" title="Ask a question"><Form act={ask}>
        <Field label="About"><select name="about" defaultValue=""><option value="">Something else</option>{[...p.open, ...p.closed].map((i) => <option key={i.id} value={i.id}>{`${i.ref}, ${cash(i.gross, i.currency)}`}</option>)}</select></Field>
        <Field label="Your question"><textarea name="question" rows={4} required maxLength={5000} /></Field>
        <div className="buttons"><Send>Send the question</Send></div></Form></Sect>
    </div>
    {p.talk.length > 0 && <Sect title="Questions and answers"><ul className="talk">{p.talk.map((t) => <li key={t.id}><h3>{t.about}<small>{showDate(t.date)}</small></h3><p>{t.asked}</p>{t.answer ? <blockquote>{t.answer}</blockquote> : <Tell tone="wait">An answer is being prepared</Tell>}</li>)}</ul></Sect>}
    <Sect title="Paid and closed"><Table caption="Invoices paid and closed" rows={p.closed} cols={[{ key: 'ref', label: 'Invoice' }, { key: 'date', label: 'Dated', kind: 'date' }, { key: 'gross', label: 'Amount', kind: 'money', cell: amount }, { key: 'stage', label: 'Result', cell: (i: Theirs) => (i.stage === 'Paid' ? <Tell tone="good">{i.payment ? `Paid ${showDate(i.payment.date)}` : 'Settled by credit note'}</Tell> : <Tell tone="bad">Not accepted</Tell>) }, { key: 'payment', label: 'Remittance advice', cell: (i: Theirs) => i.payment && <Get plain href={`/api/papers/payment/${i.payment.id}`}>{i.payment.number}</Get> }]} empty="Nothing has been paid yet." />{p.closed.length === 30 && <p className="more">The newest 30 are shown.</p>}</Sect>
    {p.credits.length > 0 && <Sect title="Credit notes"><Table caption="Credit notes" rows={p.credits} cols={[{ key: 'ref', label: 'Credit note' }, { key: 'date', label: 'Dated', kind: 'date' }, { key: 'gross', label: 'Amount', kind: 'money', cell: amount }, { key: 'words', label: 'What happens to it', wide: true }]} /></Sect>}
    <Sect title="Where we pay you"><p className="prose">{p.supplier.account ? `We pay into your account ending ${p.supplier.account}.${p.supplier.checked ? '' : ' We still need to confirm it with you by phone before anything is paid.'}` : 'We don\'t hold your bank details yet.'} {p.writeTo ? `To ${p.supplier.account ? 'change it' : 'give them'}, write to ${p.writeTo}.` : `To ${p.supplier.account ? 'change it' : 'give them'}, write to our accounts team.`} We will phone you on a number we already hold before we use new details, and we will never ask for them in a message.</p></Sect>
  </Page>;
}
