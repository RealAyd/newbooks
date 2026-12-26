'use client';
import { useState } from 'react';
import { match } from '@/app/(app)/receivables/do';
import { Form, Send } from './form';
import { amountIn, cash } from '@/lib/currency';

/** Spreads money received across the invoices it pays. It counts down what is left while you type. */
export function AllocateForm({ id, left, invoices, currency }: { id: string; left: number; /** Of the money and of every invoice here. */ currency: string; invoices: { id: string; number: string; due: string; late: boolean; left: number; disputed: boolean }[] }) {
  const [got, set] = useState<Record<string, string>>({}), used = invoices.reduce((n, i) => n + (amountIn(got[i.id] ?? '', currency) ?? 0), 0), rest = left - used, plain = (n: number) => cash(n, currency, { symbol: false }), say = (n: number) => cash(n, currency);
  const oldest = () => { let n = left; set(Object.fromEntries(invoices.map((i) => { const a = Math.min(n, i.left); n -= a; return [i.id, a ? plain(a) : '']; }))); };
  return <Form act={match}><input type="hidden" name="id" value={id} /><input type="hidden" name="currency" value={currency} />
    <div className="counted">{invoices.map((i) => <label key={i.id}><input type="hidden" name="invoice" value={i.id} /><span><b>{i.number}</b><small className={i.late ? 'bad' : undefined}>{`${say(i.left)} outstanding, due ${i.due}${i.disputed ? ', in dispute' : ''}`}</small></span><input name={`amount:${i.id}`} className="n" inputMode="decimal" placeholder="0.00" value={got[i.id] ?? ''} onChange={(e) => set({ ...got, [i.id]: e.target.value })} aria-label={`Amount for ${i.number}`} /></label>)}</div>
    <p className={rest < 0 ? 'bad' : undefined} role="status">{rest < 0 ? `That is ${say(-rest)} more than there is.` : rest ? `${say(rest)} left to match.` : 'All of it is matched.'}</p>
    <div className="buttons"><Send>Match these invoices</Send><button type="button" className="btn" onClick={oldest}>Fill in, oldest first</button></div>
  </Form>;
}
