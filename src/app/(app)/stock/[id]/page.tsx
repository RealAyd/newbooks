import Link from 'next/link';
import { adjust, already, change, down } from '../do';
import { Field, Form, Open, Over, Send } from '@/components/form';
import { ItemFields } from '@/components/stock';
import { Table } from '@/components/table';
import { History } from '@/components/trail';
import { Facts, Note, Page, Sect, Tell } from '@/components/ui';
import { accountsFor, departmentList, supplierList } from '@/server/choices';
import { allowed } from '@/server/context';
import { held, itemOf, low, movesOf, unitCost } from '@/server/domain/stock';
import { NO_VAT, RATES } from '@/server/domain/tax-codes';
import { eventsFor } from '@/server/domain/trail';
import { found, idOf, screen } from '@/server/session';
import { money } from '@/lib/money';

const KIND: Record<string, string> = { opening: 'Already held', receipt: 'Delivered', price: 'Invoice differed from the order', issue: 'Sold', return: 'Put back', adjust: 'Written off or found', count: 'Count' };
/** Movements whose note already says what happened. */
const SAID = ['opening', 'receipt', 'issue', 'return', 'count'];
const price = (p: number | null) => (p === null ? '' : (p / 100).toFixed(2));
/** One item of stock: what is held, what it cost, and everything that ever changed either. */
export default async function Item({ params }: { params: Promise<{ id: string }> }) {
  const c = await screen('stock.view', 'stock'), id = await idOf(params), i = await found(itemOf(c, id)), edit = allowed(c, 'stock.edit'), adjusts = allowed(c, 'stock.adjust');
  const [moves, events, suppliers, incomes, departments] = await Promise.all([movesOf(c, id, 100), eventsFor(c, [id]), edit ? supplierList(c) : [], edit ? accountsFor(c, 'selling') : [], edit ? departmentList(c) : []]);
  const each = unitCost(i), hidden = <input type="hidden" name="id" value={id} />;
  return <Page title={`${i.code} ${i.name}`} back={{ href: '/stock', label: 'Stock' }} lead={<>{i.on_hand ? `${held(i.on_hand, i.unit)} held, which cost ${money(i.value)}. ` : 'None is held. '}{!i.active && <Tell tone="quiet">Put away</Tell>}{low(i) && <Tell tone="hold">Running low</Tell>}</>}>
    <div className="main-side">
      <div>
        <Sect title="What moved it" lead="A delivery puts stock in at what the order says it costs. A sale takes it out at the average of what was paid.">
          <Table caption="Stock movements" rows={moves} keyOf={(m) => String(m.id)} empty="Nothing has happened to this item yet." cols={[{ key: 'date', label: 'Date', kind: 'date' }, { key: 'kind', label: 'What happened', wide: true, cell: (m) => (m.note && SAID.includes(m.kind) ? m.note : m.note ? `${m.kind === 'adjust' && !m.qty ? (m.value < 0 ? 'Cost written down' : 'Cost put back up') : KIND[m.kind] ?? m.kind}: ${m.note}` : KIND[m.kind] ?? m.kind) },
            { key: 'qty', label: 'How many', kind: 'count', cell: (m) => (m.qty ? `${m.qty > 0 ? '+' : ''}${Number(m.qty.toFixed(3))}` : '') }, { key: 'value', label: 'Cost', kind: 'money' }, { key: 'journal', label: 'Entry', cell: (m) => (m.journal && m.journal_id ? <Link href={`/ledger/journals/${m.journal_id}`}>{m.journal}</Link> : '') }]} />
        </Sect>
        {adjusts && i.active && moves.length === 0 && <Sect title="Stock that is already held" lead="If some of this was held before it was kept here, say how many and what they cost in all. If the ledger already has stock that nothing explains, this explains it. Otherwise it goes in against suspense, for the opening balances to explain.">
          <Form act={already} className="form">{hidden}<div className="row"><Field label="How many are held"><input name="qty" inputMode="decimal" className="n" required /></Field><Field label="What they cost in all"><input name="value" inputMode="decimal" className="n" required placeholder="0.00" /></Field></div><div className="buttons"><Send kind="plain">Record what is held</Send></div></Form></Sect>}
        {adjusts && i.active && <Sect title="Put it right" lead="To put the whole list right at once, count the stock instead."><div className="buttons">
          <Over label="Write off, or bring in" title={`${i.code} ${i.name}`} lead={`${held(i.on_hand, i.unit)} held. Use this for stock that was damaged, lost or used, and for stock that turns up.${c.org.vat_number ? ' If somebody took it for themselves or it was given away, VAT can be due on it, so put it on an invoice instead.' : ''}`}>
            <Form act={adjust} className="form">{hidden}<div className="row"><Field label="There are"><select name="way" defaultValue="fewer"><option value="fewer">Fewer than this</option><option value="more">More than this</option></select></Field><Field label="By how many"><input name="qty" inputMode="decimal" className="n" required /></Field>{each === null && <Field label="What each one cost" hint="Only needed when bringing in, because none is held to go by"><input name="each" inputMode="decimal" className="n" defaultValue={price(i.buy_price)} placeholder="0.00" /></Field>}</div>
              <Field label="Why" hint="Whoever reads the accounts later sees this."><input name="reason" required maxLength={200} /></Field><div className="buttons"><Send>Save</Send></div></Form></Over>
          {i.on_hand > 0 && <Over label="Write the cost down" title={`${i.code} ${i.name}`} lead={`Stock is held at what it cost, unless it would now fetch less: it is out of date, marked, or sells for less than was paid. ${held(i.on_hand, i.unit)} held at ${money(i.value)} now. How many are held doesn't change.${i.written_down ? ` ${money(i.written_down)} has been written down already, and can be put back if it turns out to be worth more.` : ''}`}>
            <Form act={down} className="form">{hidden}<div className="row"><Field label="What all of it is worth now" hint="What it would fetch, less the cost of selling it"><input name="value" inputMode="decimal" className="n" required placeholder={price(i.value)} /></Field></div><Field label="Why"><input name="reason" required maxLength={200} /></Field><div className="buttons"><Send>Save</Send></div></Form></Over>}
        </div></Sect>}
        {!adjusts && <Note>Somebody who may change what stock is worth can write stock off or accept a count.</Note>}
      </div>
      <div>
        <Sect title="Details"><Facts items={[['Held', held(i.on_hand, i.unit)], ['On order', i.on_order ? held(i.on_order, i.unit) : 'None'], !!i.asked && ['Asked for', held(i.asked, i.unit)], ['Cost of one', each === null ? 'Nothing held' : money(each)], !!i.written_down && ['Written down by', money(i.written_down)], ['Usual supplier', i.supplier ?? 'None'], ['Bought for', i.buy_price === null ? 'Not set' : money(i.buy_price)], ['Sold for', i.sell_price === null ? 'Not set' : money(i.sell_price)], ['Ask for more', i.reorder_at === null ? 'Never' : `${held(i.reorder_qty ?? 0, i.unit)}, at ${held(i.reorder_at, i.unit)} or fewer`]]} />
          {edit && <Open label="Change the details" small><Form act={change} className="form">{hidden}
            <ItemFields start={{ code: i.code, name: i.name, unit: i.unit, supplier: i.supplier_id, buy: price(i.buy_price), sell: price(i.sell_price), tax: i.tax_code, income: i.income_account_id, department: i.department_id, at: i.reorder_at === null ? '' : String(i.reorder_at), more: i.reorder_qty === null ? '' : String(i.reorder_qty) }} suppliers={suppliers} incomes={incomes} departments={departments} rates={(c.org.vat_number ? RATES : NO_VAT) as [string, string][]} />
            <label className="tick"><input type="checkbox" name="away" defaultChecked={!i.active} /> <span>Put this item away. It isn't kept any more.</span></label>
            <div className="buttons"><Send>Save</Send></div></Form></Open>}
        </Sect>
        <Sect title="What happened"><History events={events} limit={12} /></Sect>
      </div>
    </div>
  </Page>;
}
