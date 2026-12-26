import Link from 'next/link';
import { notFound } from 'next/navigation';
import { close, noMore } from '../../do';
import { Deliveries, deliveriesOf } from './deliveries';
import { Field, Form, Open, Send } from '@/components/form';
import { Papers } from '@/components/papers';
import { ReceiveForm } from '@/components/receive-form';
import { Table } from '@/components/table';
import { Checks, History, Slips } from '@/components/trail';
import { Facts, Get, Head, Sect, Status } from '@/components/ui';
import { Unsent } from '@/components/unsent';
import { allowed } from '@/server/context';
import { mayOpen, moreToCome, stillHeld } from '@/server/domain/purchasing';
import { trail } from '@/server/domain/trail';
import { costOf } from '@/server/domain/tax-codes';
import { idOf, screen } from '@/server/session';
import { showDate } from '@/lib/dates';
import { cash, foreign, inOwn, rateText } from '@/lib/currency';
import { lineTotal, money, qtyText, sum } from '@/lib/money';
import { listed } from '@/lib/words';

export default async function Order({ params }: { params: Promise<{ id: string }> }) {
  const c = await screen('purchasing.view', 'purchasing'), id = await idOf(params);
  const [o] = await c.db.q('select o.*, s.name as supplier, u.name as receiver, d.name as department, r.number as req_number from purchase_orders o join suppliers s on s.id = o.supplier_id left join users u on u.id = o.receiver_id join departments d on d.id = o.department_id left join requisitions r on r.id = o.requisition_id where o.org_id = $1 and o.id = $2', [c.org.id, id]);
  if (!o || !(await mayOpen(c, 'po', id))) notFound();
  const [lines, t, came, waiting, held] = await Promise.all([c.db.q('select p.*, p.po_line_id as id, a.name as account, f.name as fund from po_line_position p join accounts a on a.id = p.account_id left join funds f on f.id = p.fund_id where p.org_id = $1 and p.po_id = $2 order by p.line_no', [c.org.id, id]), trail(c, 'po', id), deliveriesOf(c, id), allowed(c, 'ap.process') ? moreToCome(c, id) : [], stillHeld(c, id)]);
  const abroad = foreign(o), plain = (n: number) => cash(n, o.currency, { symbol: false }), price = (l: (typeof lines)[number]) => lineTotal(l.qty, inOwn(l, 'unit_price')), asked = sum(lines, price), value = sum(lines, (l) => lineTotal(l.qty, l.unit_price)), cost = sum(lines, (l) => costOf(l.qty, l.unit_price, l.cost_vat_rate)), open = ['open', 'part_received'].includes(o.status), left = lines.filter((l) => l.received < l.qty), finance = allowed(c, 'ap.process');
  const theirs = allowed(c, 'grn.record') && (finance || o.receiver_id === c.userId || (!!c.departmentId && o.department_id === c.departmentId)), mayConfirm = open && left.length > 0 && theirs;
  // What came and hasn't been billed, and what was billed and isn't here.
  const due = waiting.filter((x) => x.qty < 0), paper = !due.length ? 'bill' : due.length === waiting.length ? 'credit note' : 'bill or a credit note', kept = money(Math.abs(sum(waiting, (x) => x.amount)));
  const items = (xs: typeof waiting) => listed(xs.map((x) => `${qtyText(Math.abs(x.qty))} x ${x.line.description}`)), without = paper === 'bill' ? `The ${kept} kept for it comes out of the accounts.` : paper === 'credit note' ? `The ${kept} counts as a cost, because it was billed and never came.` : 'Nothing is kept in the accounts for it any more.';
  return <div className="page">
    <Head part="order" kind="Purchase order" number={o.number} title={o.title} back={{ href: '/purchasing/orders', label: 'Orders and deliveries' }} status={<Status of="po" is={o.status} />} lead={`${cash(asked, o.currency)} before VAT, from ${o.supplier}.${abroad ? ` That is ${money(value)} at the rate on the day.` : ''}`}
      actions={<><Get href={`/api/papers/po/${id}`}>Download the order</Get>{finance && ['open', 'part_received', 'received'].includes(o.status) && <Open label="Close the order">{held ? <p>{`${held.kind === 'credit_note' ? 'Credit note' : 'Invoice'} `}<Link href={`/payables/${held.id}`}>{held.supplier_ref}</Link>{' is on hold against this order. Settle that first, then the order can be closed.'}</p> : <Form act={close}><input type="hidden" name="id" value={id} /><Field label="Why the rest isn't needed" hint="Whatever hasn't arrived is taken off the budget."><input name="reason" required maxLength={300} /></Field>
        {waiting.length > 0 && <fieldset className="choices"><legend>{`Is a ${paper} still to come for ${items(waiting)}?`}</legend><label className="tick"><input type="radio" name="coming" value="yes" required /><span>Yes<small>{`${kept} stays in the accounts until it does.`}</small></span></label><label className="tick"><input type="radio" name="coming" value="no" required /><span>No<small>{without}</small></span></label></fieldset>}
        <div className="buttons"><Send>Close the order</Send></div></Form>}</Open>}</>} />
    <Slips slips={t.slips} on={id} />
    <div className="main-side sect">
      <div>
        <Unsent c={c} kind="purchase_order" about={[id]} what={() => 'This order hasn\'t been sent to the supplier'} />
        {o.status === 'closed' && waiting.length > 0 && <div className="note"><p>{`${kept} is still in the accounts for ${items(waiting)}, until a ${paper} comes.`}</p><Open label={`No ${paper.replace(' or a ', ' or ')} is coming`} small><Form act={noMore}><input type="hidden" name="id" value={id} /><Field label="How you know" hint={without}><input name="how" required maxLength={300} /></Field><div className="buttons"><Send>Nothing more is coming</Send></div></Form></Open></div>}
        {o.status !== 'closed' && due.length > 0 && <p className="note hold">{`${o.supplier} has billed for ${items(due)} that ${sum(due, (x) => -x.qty) === 1 ? 'isn\'t' : 'aren\'t'} here, so a credit note is due.`}</p>}
        {mayConfirm && <Sect title="What has arrived?" lead={o.receiver_id === c.userId ? 'Count what came and enter it here. The invoice is checked against your number.' : `${o.receiver ?? 'The receiver'} has been asked to confirm this. You can do it for them.`}><ReceiveForm id={id} today={c.today} from={o.date} lines={left.map((l) => ({ id: l.id, description: l.description, left: l.qty - l.received, qty: l.qty }))} /></Sect>}
        <Sect title="What was ordered"><Table caption="Items ordered" rows={lines.map((l) => ({ ...l, net: price(l) }))} tone={(l) => (l.received < l.qty && !open ? 'off' : undefined)} total={{ description: 'Total', net: plain(asked) }}
          cols={[{ key: 'description', label: 'Item', wide: true, cell: (l) => <>{l.description}<span className="sub">{[l.account, l.fund].filter(Boolean).join(', ')}</span></> }, { key: 'qty', label: 'Ordered', kind: 'qty' }, { key: 'received', label: 'Arrived', kind: 'qty' }, { key: 'invoiced', label: 'Billed', kind: 'qty', cell: (l) => <>{qtyText(l.invoiced)}{l.not_billed !== 0 && <span className="sub">{`${qtyText(Math.abs(l.not_billed))} won't be ${l.not_billed > 0 ? 'billed' : 'credited'}`}</span>}</> }, { key: 'unit_price', label: 'Price each', kind: 'money', cell: (l) => plain(inOwn(l, 'unit_price')) }, { key: 'net', label: 'Before VAT', kind: 'money', cell: (l) => plain(l.net) }]} />
          {cost > value && <p className="more">{`${money(cost - value)} of VAT on this can't be reclaimed, so it takes ${money(cost)} from the budget.`}</p>}</Sect>
        {came.length > 0 && <Sect title="Deliveries"><Deliveries all={came} today={c.today} may={theirs} /></Sect>}
        <Sect title="What happened"><History events={t.events} /></Sect>
      </div>
      <div>
        <Sect title="Details"><Facts items={[['Supplier', allowed(c, 'ap.view') ? <Link key="s" href={`/payables/suppliers/${o.supplier_id}`}>{o.supplier}</Link> : o.supplier], ['Ordered', showDate(o.date)], ['Needed by', o.needed_by && showDate(o.needed_by)], abroad && ['Exchange rate', `£1 = ${rateText(o.rate)} ${o.currency}`], ['Department', o.department], ['Received by', o.receiver], ['Request', o.requisition_id && <Link key="r" href={`/purchasing/requisitions/${o.requisition_id}`}>{o.req_number}</Link>]]} /></Sect>
        <Sect title="Papers"><Papers c={c} type="po" id={id} add={finance || mayConfirm} none="No delivery notes or other papers yet." /></Sect>
        {t.evidence.length > 0 && allowed(c, 'ap.view') && <Sect title="Checks"><Checks evidence={t.evidence} /></Sect>}
      </div>
    </div>
  </div>;
}
