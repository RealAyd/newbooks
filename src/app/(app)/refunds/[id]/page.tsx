import Link from 'next/link';
import { notFound } from 'next/navigation';
import { undoGiven } from '../do';
import { Field, Form, Open, Send } from '@/components/form';
import { Table } from '@/components/table';
import { History } from '@/components/trail';
import { Facts, Note, Page, Sect, Tell } from '@/components/ui';
import { allowed, hasModule } from '@/server/context';
import { getRefund, refundLines } from '@/server/domain/refunds';
import { eventsFor } from '@/server/domain/trail';
import { found, idOf, screen } from '@/server/session';
import { showDate } from '@/lib/dates';
import { cash, foreign, own } from '@/lib/currency';
import { money } from '@/lib/money';
import { listed } from '@/lib/words';

const WHAT = { receipt: 'Money received', sale: 'Credit note', bill: 'Their credit note' }, AT = { receipt: '/receivables/receipts/', sale: '/receivables/', bill: '/payables/' };
export default async function Refund({ params }: { params: Promise<{ id: string }> }) {
  const c = await screen(['ar.view', 'ap.view']), id = await idOf(params), r = await found(getRefund(c, id)), out = r.side === 'customer';
  if (!allowed(c, out ? 'ar.view' : 'ap.view') || !hasModule(c.org, out ? 'receivables' : 'payables')) notFound();
  const [lines, events] = await Promise.all([refundLines(c, id), eventsFor(c, [id])]), gone = !!r.cancelled_on;
  return <Page title={`${own(r, 'amount')} paid back ${out ? 'to' : 'by'} ${r.party}`} back={{ href: out ? `/receivables/customers/${r.party_id}` : `/payables/suppliers/${r.party_id}`, label: r.party }} lead={gone ? `This was undone on ${showDate(r.cancelled_on)}, so it no longer counts.` : `It settled what ${out ? 'they were owed' : 'they owed you'} on ${listed(lines.map((l) => l.number))}.`}>
    <div className="main-side">
      <div>
        {gone && <Note tone="bad"><p>{r.cancel_reason}</p></Note>}
        <Sect title={gone ? 'What it had settled' : 'What it settled'}><Table caption="What this settled" rows={lines} href={(l) => `${AT[l.kind]}${l.id}`} cols={[{ key: 'number', label: 'Number' }, { key: 'kind', label: 'What it is', cell: (l) => WHAT[l.kind] }, { key: 'amount', label: 'Paid back', kind: 'money', cell: (l) => cash(l.fx_amount ?? l.amount, r.currency, { symbol: false }) }]} /></Sect>
        <Sect title="What happened"><History events={events} /></Sect>
      </div>
      <div><Sect title="Details"><Facts items={[['Refund', r.number], [out ? 'Left' : 'Arrived', showDate(r.date)], [out ? 'Paid from' : 'Paid into', r.bank], foreign(r) && ['Worth in pounds', money(r.amount)], ['Reference', r.reference], ['Status', gone ? <Tell key="s" tone="bad">Undone</Tell> : <Tell key="s" tone="good">Recorded</Tell>], ['In the ledger', allowed(c, 'ledger.view') && <Link key="j" href={`/ledger/journals/${r.journal_id}`}>{r.journal}</Link>], ['Taken out by', r.cancel_journal_id && allowed(c, 'ledger.view') && <Link key="k" href={`/ledger/journals/${r.cancel_journal_id}`}>{r.cancel_journal}</Link>], ['Everything about it', allowed(c, 'documents.view') && <Link key="t" href={`/trail/refund/${id}`}>From the first document to the bank</Link>]]} />
        {!gone && allowed(c, out ? 'ar.process' : 'ap.process') && <Open label="Undo this refund" kind="stop"><Form act={undoGiven}><input type="hidden" name="id" value={id} />
          <fieldset className="choices"><legend>What happened</legend><label className="tick"><input type="radio" name="kind" value="mistake" defaultChecked /><span>It was recorded by mistake. The bank line will go back to the ones to explain.</span></label><label className="tick"><input type="radio" name="kind" value="returned" /><span>The bank sent it back, for example because the account was closed.</span></label></fieldset>
          <Field label="When it was sent back" hint="Leave empty for a mistake."><input type="date" name="date" min={r.date} max={c.today} /></Field><Field label="Reason"><input name="reason" required maxLength={200} /></Field><div className="buttons"><Send kind="stop">Undo the refund</Send></div></Form></Open>}</Sect></div>
    </div>
  </Page>;
}
