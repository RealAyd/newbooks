'use client';
import { useState } from 'react';
import { match } from '@/app/(app)/receivables/do';
import { Form, Send } from './form';
import { money, parseMoney } from '@/lib/money';

/** Spreads money received across the invoices it pays. It counts down what is left while you type. */
export function AllocateForm({ id, left, invoices }: { id: string; left: number; invoices: { id: string; number: string; due: string; late: boolean; left: number; disputed: boolean }[] }) {
  const [got, set] = useState<Record<string, string>>({}), used = invoices.reduce((n, i) => n + (parseMoney(got[i.id] ?? '') ?? 0), 0), rest = left - used, plain = (n: number) => money(n, { symbol: false });
  const oldest = () => { let n = left; set(Object.fromEntries(invoices.map((i) => { const a = Math.min(n, i.left); n -= a; return [i.id, a ? plain(a) : '']; }))); };
  return <Form act={match}><input type="hidden" name="id" value={id} />
    <div className="counted">{invoices.map((i) => <label key={i.id}><input type="hidden" name="invoice" value={i.id} /><span><b>{i.number}</b><small className={i.late ? 'bad' : undefined}>{`${money(i.left)} outstanding, due ${i.due}${i.disputed ? ', in dispute' : ''}`}</small></span><input name={`amount:${i.id}`} className="n" inputMode="decimal" placeholder="0.00" value={got[i.id] ?? ''} onChange={(e) => set({ ...got, [i.id]: e.target.value })} aria-label={`Amount for ${i.number}`} /></label>)}</div>
    <p className={rest < 0 ? 'bad' : undefined} role="status">{rest < 0 ? `That is ${money(-rest)} more than there is.` : rest ? `${money(rest)} left to match.` : 'All of it is matched.'}</p>
    <div className="buttons"><Send>Match these invoices</Send><button type="button" className="btn" onClick={oldest}>Fill in, oldest first</button></div>
  </Form>;
}
