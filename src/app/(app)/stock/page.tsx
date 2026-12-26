import Link from 'next/link';
import { add, begin } from './do';
import { Field, Form, Open, Send } from '@/components/form';
import { ItemFields } from '@/components/stock';
import { Table } from '@/components/table';
import { when } from '@/components/trail';
import { Empty, Go, Note, Page, Sect, Tell } from '@/components/ui';
import { accountsFor, departmentList, supplierList } from '@/server/choices';
import { allowed } from '@/server/context';
import { counts, held, items, low, stockAgrees, toAsk, unitCost } from '@/server/domain/stock';
import { NO_VAT, RATES } from '@/server/domain/tax-codes';
import { screen } from '@/server/session';
import { showDate } from '@/lib/dates';
import { money } from '@/lib/money';

/** Everything that is kept in stock: how many, what they cost, and what is running low. */
export default async function Stock() {
  const c = await screen('stock.view', 'stock'), edit = allowed(c, 'stock.edit'), ask = allowed(c, 'req.create');
  const [all, agrees, wanted, done, suppliers, incomes, departments] = await Promise.all([items(c, true), stockAgrees(c), toAsk(c), counts(c), edit ? supplierList(c) : [], edit ? accountsFor(c, 'selling') : [], edit ? departmentList(c) : []]);
  const kept = all.filter((i) => i.active), away = all.filter((i) => !i.active), total = kept.reduce((t, i) => t + i.value, 0), open = done.find((k) => k.status === 'open'), off = agrees.ledger - agrees.items;
  return <Page title="Stock" actions={edit && kept.length > 0 && (open ? <Go href={`/stock/counts/${open.id}`}>{`Carry on with ${open.number}`}</Go> : <Form act={begin} className="plain-form" label="Count the stock"><Send kind="plain">Count the stock</Send></Form>)}
    lead={kept.length ? `${kept.length} item${kept.length === 1 ? '' : 's'}, which cost ${money(total)} in all. ${off ? `The ledger has ${money(agrees.ledger)}, which is ${money(Math.abs(off))} ${off > 0 ? 'more' : 'less'}.` : 'The ledger agrees.'}` : 'Things that are bought to be sold or used up. NewBooks holds each at the average of what was paid, and keeps the ledger in step by itself.'}>
    {off > 0 && <Note tone="hold">{`The ledger has ${money(off)} of stock that this list doesn't explain. Add each item, open it, and record what is already held. Nothing more is posted while the ledger has it.`}</Note>}
    {off < 0 && <Note tone="bad">{`This list comes to ${money(-off)} more than the ledger's stock account. Nothing in NewBooks does that, so something outside it changed one of them.`}</Note>}
    {wanted.length > 0 && <Sect title="Running low" lead="What is held, on order and asked for has fallen to the level that was set. One request for each supplier asks for all of theirs.">
      <ul className="checks close">{wanted.map((g) => <li key={g.supplierId ?? 'none'}><span><b>{g.supplier ?? 'No usual supplier'}</b><small>{g.lines.map((l) => `${l.qty} x ${l.code} ${l.description}`).join(', ')}</small></span>{ask && <Go plain href={`/purchasing/requisitions/new?stock=${g.supplierId ?? 'none'}`}>Ask for {g.lines.length === 1 ? 'it' : 'these'}</Go>}</li>)}</ul>
    </Sect>}
    {kept.length ? <Sect title="Everything held"><Table caption="Items of stock" rows={kept} href={(i) => `/stock/${i.id}`} total={{ code: 'Total', value: money(total, { symbol: false }) }}
      cols={[{ key: 'code', label: 'Item', wide: true, cell: (i) => `${i.code} ${i.name}` }, { key: 'on_hand', label: 'Held', kind: 'count', cell: (i) => held(i.on_hand, i.unit) }, { key: 'on_order', label: 'On its way', kind: 'count', cell: (i) => <>{i.on_order + i.asked ? held(i.on_order + i.asked, i.unit) : ''}{low(i) && <> <Tell tone="hold">Running low</Tell></>}</> },
        { key: 'each', label: 'Cost of one', kind: 'money', cell: (i) => { const u = unitCost(i); return u === null ? '' : money(u, { symbol: false }); } }, { key: 'value', label: 'Cost of all', kind: 'money' }]} /></Sect>
      : <Empty>Nothing is kept in stock yet. Add an item, then ask for some of it on a request. It comes into stock when the delivery is confirmed.</Empty>}
    {edit && <div className="sect"><Open label="Add an item" kind={kept.length ? 'plain' : 'main'} open={!all.length}><Form act={add} className="form wide-form">
      <ItemFields suppliers={suppliers} incomes={incomes} departments={departments} rates={(c.org.vat_number ? RATES : NO_VAT) as [string, string][]} />
      <div className="buttons"><Send>Add the item</Send></div></Form></Open></div>}
    {done.length > 0 && <Sect title="Counts"><Table caption="Stock counts" rows={done.slice(0, 12)} href={(k) => `/stock/counts/${k.id}`} cols={[{ key: 'number', label: 'Count' }, { key: 'date', label: 'Started', cell: (k) => `${showDate(k.date)}${k.by ? `, by ${k.by}` : ''}` }, { key: 'status', label: 'Where it is', cell: (k) => (k.status === 'open' ? 'Being counted' : k.status === 'posted' ? `Finished ${k.posted_at ? when(k.posted_at) : ''}` : 'Put aside') }, { key: 'journal', label: 'Entry', cell: (k) => (k.journal && k.journal_id ? <Link href={`/ledger/journals/${k.journal_id}`}>{k.journal}</Link> : '') }]} /></Sect>}
    {away.length > 0 && <Sect title="Put away" lead="Items that aren't kept any more."><ul className="plain-list">{away.map((i) => <li key={i.id}><Link href={`/stock/${i.id}`}>{`${i.code} ${i.name}`}</Link></li>)}</ul></Sect>}
    {allowed(c, 'reports.view') && kept.length > 0 && <p className="more"><Link href="/reports/stock-valuation">What stock was worth on any day</Link></p>}
  </Page>;
}
