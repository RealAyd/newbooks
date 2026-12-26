import { add, ask, drop, read, type as typeIn } from './do';
import { Field, Form, Open, Send } from '@/components/form';
import { More, limitOf } from '@/components/list';
import { Options } from '@/components/lines';
import { Table } from '@/components/table';
import { Empty, Note, Page, Sect } from '@/components/ui';
import { allowed, currenciesOf } from '@/server/context';
import { currencyList } from '@/server/choices';
import { missing, practises } from '@/server/connect/services';
import { type Rate, monthsWanted, ratesFrom } from '@/server/domain/currencies';
import { Query, query, screen } from '@/server/session';
import { CURRENCIES, HOME, nameOf, rateText } from '@/lib/currency';
import { addMonths, endOfMonth, isDay, showDate, showMonth, startOfMonth } from '@/lib/dates';
import { listed, upper } from '@/lib/words';

const covers = (r: Rate): string => (r.kind === 'close' ? `The end of ${showDate(r.from_day)}` : r.from_day === startOfMonth(r.from_day) && r.to_day === endOfMonth(r.from_day) ? showMonth(r.from_day) : `${showDate(r.from_day)} to ${showDate(r.to_day)}`);
export default async function Rates({ searchParams }: { searchParams: Query }) {
  const c = await screen(['ledger.view', 'settings.manage']), q = await query(searchParams), n = limitOf(q), on = currenciesOf(c.org), all = on.length ? await ratesFrom(c, addMonths(startOfMonth(c.today), -26)) : [];
  // The month end sends people here for the rate on its last day.
  const month = q.month && isDay(`${q.month}-01`) ? `${q.month}-01` : null, last = month && endOfMonth(month), may = allowed(c, 'journal.draft'), manage = allowed(c, 'settings.manage');
  const now = on.filter((x) => !all.some((r) => r.currency === x && r.kind === 'use' && r.from_day <= c.today && r.to_day >= c.today)), why = missing('hmrc_rates', c.org), months = [...new Set([...(month ? [month] : []), ...monthsWanted(c.today)])].sort().reverse();
  const others = Object.keys(CURRENCIES).filter((x) => x !== HOME && !on.includes(x)).map((id) => ({ id, label: upper(nameOf(id)) })), first = others.filter((x) => ['EUR', 'USD'].includes(x.id)), list = [...first, ...others.filter((x) => !first.includes(x)).sort((a, b) => a.label.localeCompare(b.label))];
  return <Page title="Exchange rates" lead={on.length ? 'The books are in pounds. A bill or an invoice in another currency goes into them at the rate for its day, and keeps its own currency beside the pounds.' : 'The books are in pounds. Switch on a currency here if you buy, sell or hold money in one.'}>
    {now.length > 0 && <Note tone="hold">{`There is no rate for ${listed(now.map(nameOf))} in ${showMonth(c.today)} yet. Nothing new in ${now.length === 1 ? 'that currency' : 'those currencies'} can go into the books until there is.`}</Note>}
    <Sect title="Currencies you use">
      {on.length ? <Table caption="Currencies you use" rows={on.map((id) => ({ id, rate: all.find((r) => r.currency === id && r.kind === 'use' && r.from_day <= c.today && r.to_day >= c.today) }))} cols={[{ key: 'name', label: 'Currency', cell: (x) => `${upper(nameOf(x.id))} (${x.id})` }, { key: 'rate', label: '£1 buys today', kind: 'money', cell: (x) => (x.rate ? rateText(x.rate.rate, 4) : 'No rate') }, ...(manage ? [{ key: 'do', label: '', cell: (x: { id: string }) => <Form act={drop} className="plain-form" sure={`Stop using ${nameOf(x.id)}? What is already in the books stays.`}><input type="hidden" name="currency" value={x.id} /><Send kind="link" small>Stop using them</Send></Form> }] : [])]} /> : <Empty>{manage ? 'Only pounds are used.' : 'Only pounds are used. Somebody who manages settings can switch on another currency.'}</Empty>}
      {manage && <Form act={add} className="inline" label="Use another currency"><Field label="Use another currency"><select name="currency" defaultValue="" required><Options list={list} none="Choose" /></select></Field><Send kind={on.length ? 'plain' : 'main'}>Switch it on</Send></Form>}
    </Sect>
    {on.length > 0 && may && <Sect title="Add rates" lead={`NewBooks reads HMRC's rates every month by itself${practises(c.org) ? '. Here it reads a practice copy, so they aren\'t the real ones' : ''}. HMRC accepts them for VAT, once you use them for everything of the same kind.`}>
      <div className="stack">
        {last && <Form act={typeIn} label={`The rate at the end of ${showMonth(last)}`}><input type="hidden" name="kind" value="close" /><input type="hidden" name="day" value={last} />
          <p>{`What you owe, are owed or hold in another currency is brought to its worth on ${showDate(last)}. Without a rate for that day, NewBooks uses HMRC's for the month after.`}</p>
          <div className="row"><Field label="Currency"><select name="currency" defaultValue={on[0]}><Options list={currencyList(c)} /></select></Field><Field label={`£1 bought, on ${showDate(last)}`}><input name="rate" className="n" inputMode="decimal" required /></Field></div><div className="buttons"><Send>Save the month end rate</Send></div></Form>}
        <div className="buttons"><Open label="Type a rate"><Form act={typeIn} label="Type a rate"><div className="row"><Field label="Currency"><select name="currency" defaultValue={now[0] ?? on[0]}><Options list={currencyList(c)} /></select></Field><Field label="£1 buys" hint="How much of the currency, not how many pounds one of them costs."><input name="rate" className="n" inputMode="decimal" required /></Field>
          <Field label="What it is for"><select name="kind" defaultValue="use"><option value="use">Bills and invoices from this day to the end of its month</option><option value="close">What is still owed or held at the end of this day</option></select></Field><Field label="Day"><input type="date" name="day" required defaultValue={c.today} /></Field></div><div className="buttons"><Send>Save the rate</Send></div></Form></Open>
        <Open label="Read them from HMRC"><div className="stack">
          {why ? <Note>{why}</Note> : <Form act={ask} className="inline" label="Ask HMRC"><Field label="Month"><select name="month" defaultValue={month?.slice(0, 7) ?? months[0]?.slice(0, 7)}>{months.map((m) => <option key={m} value={m.slice(0, 7)}>{showMonth(m)}</option>)}</select></Field><Send>Ask HMRC</Send></Form>}
          <Form act={read} label="Read HMRC's file"><Field label="Or choose HMRC's file" hint={<>The CSV file for a month, from <a href="https://www.trade-tariff.service.gov.uk/exchange_rates">HMRC&apos;s exchange rates</a>.</>}><input type="file" name="file" accept=".csv,text/csv" required /></Field><div className="buttons"><Send kind="plain">Read the file</Send></div></Form></div></Open></div>
      </div></Sect>}
    {on.length > 0 && <Sect title="Every rate"><Table caption="Every rate" rows={all.slice(0, n)} empty="There are no rates yet." cols={[{ key: 'when', label: 'For', cell: covers }, { key: 'currency', label: 'Currency', cell: (r) => upper(nameOf(r.currency)) }, { key: 'rate', label: '£1 buys', kind: 'money', cell: (r) => rateText(r.rate, 4) }, { key: 'source', label: 'Where it came from', cell: (r) => (r.source === 'hmrc' ? 'HMRC' : `Typed in${r.by_name ? ` by ${r.by_name}` : ''}`) }]} /><More rows={all} n={n} q={q} path="/rates" /></Sect>}
  </Page>;
}
