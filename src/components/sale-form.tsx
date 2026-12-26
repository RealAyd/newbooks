'use client';
import { useState } from 'react';
import { sell } from '@/app/(app)/receivables/do';
import { Field, Form, Send } from './form';
import { CurrencyFields, rateAt, type Trade } from './currency';
import { LineIn, Lines, Options, Pick, type StockPick } from './lines';
import { SELL_RATES } from '@/server/domain/tax-codes';
import { HOME } from '@/lib/currency';

export function SaleForm({ customers, accounts, departments, funds, today, customer = '', credits, lines, terms, noVat, items, trade }: { trade?: Trade; customers: Pick[]; accounts: Pick[]; departments: Pick[]; funds: Pick[]; today: string; customer?: string; credits?: { id: string; number: string; currency: string }; lines?: Partial<LineIn>[]; terms: Record<string, number>; noVat: boolean; /** Items of stock that can be sold, or taken back. */ items?: StockPick[] }) {
  const [who, setWho] = useState(customer), days = terms[who], usual = trade?.usual[who], [currency, setCurrency] = useState(credits?.currency ?? usual?.currency ?? HOME), [day, setDay] = useState(today), [rate, setRate] = useState('');
  const choose = (id: string) => { setWho(id); setCurrency(trade?.usual[id]?.currency ?? HOME); setRate(''); };
  return <Form act={sell} className="form wide-form">
    {credits && <><input type="hidden" name="kind" value="credit_note" /><input type="hidden" name="credits" value={credits.id} /></>}
    <div className="row">
      {credits ? <><input type="hidden" name="customer" value={customer} /><Field label="Customer"><input readOnly value={customers.find((c) => c.id === customer)?.label ?? ''} /></Field></> : <Field label="Customer"><select name="customer" value={who} onChange={(e) => choose(e.target.value)} required><Options list={customers} none="Choose" /></select></Field>}
      <Field label="Date"><input type="date" name="date" value={day} onChange={(e) => setDay(e.target.value)} required /></Field>
      {!credits && <Field label="Due" hint={days === undefined ? 'Leave empty to use the customer\'s terms.' : `Leave empty for their terms, ${days} days.`}><input type="date" name="due" /></Field>}
      <Field label={credits ? 'Reason' : 'Their reference'}><input name="reference" maxLength={120} placeholder={credits ? '' : 'An order number, for example'} /></Field>
      <CurrencyFields trade={trade} currency={currency} set={setCurrency} day={day} rate={rate} setRate={setRate} fixed={!!credits} />
    </div>
    <Lines accounts={accounts} departments={departments} funds={funds} start={lines} noDepartment="None" noVat={noVat} items={items} codes={trade ? SELL_RATES : undefined} usual={usual?.abroad === 'services' ? 'F' : usual?.abroad === 'goods' ? 'Z' : null} currency={currency} rate={rateAt(trade, currency, day, rate)} />
    <div className="buttons"><Send name="do" value="send">{credits ? 'Send the credit note' : 'Send the invoice'}</Send><Send kind="plain" name="do" value="draft">Save as a draft</Send></div>
  </Form>;
}
