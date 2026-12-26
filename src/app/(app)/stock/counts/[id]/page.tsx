import Link from 'next/link';
import { accept, aside, enter } from '../../do';
import { Form, Send } from '@/components/form';
import { CountSheet } from '@/components/stock';
import { History, when } from '@/components/trail';
import { Facts, Note, Page, Sect } from '@/components/ui';
import { allowed } from '@/server/context';
import { countOf, several } from '@/server/domain/stock';
import { eventsFor } from '@/server/domain/trail';
import { found, idOf, screen } from '@/server/session';
import { showDate } from '@/lib/dates';

/** A count of the stock: what somebody found, and for whoever accepts it, how that differs from what NewBooks expected. */
export default async function Count({ params }: { params: Promise<{ id: string }> }) {
  const c = await screen('stock.view', 'stock'), id = await idOf(params), { count: k, lines } = await found(countOf(c, id)), events = await eventsFor(c, [id]);
  const open = k.status === 'open', edit = allowed(c, 'stock.edit'), accepts = allowed(c, 'stock.adjust'), mine = k.started_by === c.userId, hidden = <input type="hidden" name="id" value={id} />;
  // Whoever counts isn't shown what was expected, so that what they write down is what they found.
  const sees = accepts && (!open || !mine), counted = lines.filter((l) => l.counted !== null).length;
  return <Page title={`Stock count ${k.number}`} back={{ href: '/stock', label: 'Stock' }} lead={open ? `${counted} of ${lines.length} item${lines.length === 1 ? '' : 's'} counted. Nothing changes until somebody accepts the differences.` : k.status === 'posted' ? `Finished ${k.posted_at ? when(k.posted_at) : ''}. What differed was written off or brought in.` : 'Put aside. Nothing was changed.'}>
    <div className="main-side">
      <div>
        {open && edit && !sees && <Note>Write down what is there. NewBooks doesn&apos;t show whoever counts what it expects, and an item left empty hasn&apos;t been counted.</Note>}
        <Form act={enter} keep className="form">{hidden}
          <CountSheet lines={lines.map((l) => ({ itemId: l.item_id, code: l.code, name: l.name, unit: l.unit === 'each' ? 'each' : several(l.unit), expected: sees ? l.expected : null, counted: l.counted, each: sees ? l.each : null }))} open={open && edit} sees={sees} />
          {open && edit && <div className="buttons"><Send kind="plain" name="do" value="save">Save what was found</Send><Send name="do" value="hand">Save, and ask somebody to accept it</Send></div>}
        </Form>
        {open && accepts && <Sect title="Accept the differences" lead={mine ? 'Somebody other than whoever counted accepts a count, unless nobody else here could.' : 'Each difference is written off or brought in at the average cost, in one entry. Items that weren\'t counted stay as they are.'}>
          <Form act={accept} sure="Accept this count? What differs is written off or brought in, and that can't be undone.">{hidden}<div className="buttons"><Send>Accept the count</Send></div></Form></Sect>}
        {open && edit && <Form act={aside} className="plain-form" label="Put the count aside" sure="Put this count aside? Nothing is changed, and what was found is kept for the record.">{hidden}<Send kind="link">Put the count aside</Send></Form>}
      </div>
      <div>
        <Sect title="Details"><Facts items={[['Started', `${showDate(k.date)}${k.by ? `, by ${k.by}` : ''}`], !!k.note && ['Note', k.note], k.journal && k.journal_id ? ['Entry', <Link key="j" href={`/ledger/journals/${k.journal_id}`}>{k.journal}</Link>] : null]} /></Sect>
        <Sect title="What happened"><History events={events} limit={10} /></Sect>
      </div>
    </div>
  </Page>;
}
