'use client';
import { useRef, useState } from 'react';
import { money, parseMoney, sum } from '@/lib/money';

interface Row { key: number; label: string; amount: string }
/** A short list of things with an amount each. */
export function AmountRows({ name, start = [], what, amount = 'Amount', add, total, placeholder }: { name: string; start?: { label: string; amount: number }[]; what: string; amount?: string; add: string; total?: string; placeholder?: string }) {
  const next = useRef(start.length + 1), [rows, set] = useState<Row[]>(() => (start.length ? start.map((r, i) => ({ key: i, label: r.label, amount: money(r.amount, { symbol: false }) })) : [{ key: 0, label: '', amount: '' }]));
  const put = (key: number, k: 'label' | 'amount', v: string) => set((all) => all.map((r) => (r.key === key ? { ...r, [k]: v } : r)));
  return <div className="amounts">
    <input type="hidden" name={name} value={JSON.stringify(rows.map(({ label, amount }) => ({ label, amount })))} />
    {rows.map((r, i) => <div key={r.key} className="amount-row"><label className="field"><span className={i ? 'unseen' : undefined}>{what}</span><input value={r.label} maxLength={120} placeholder={i ? undefined : placeholder} onChange={(e) => put(r.key, 'label', e.target.value)} /></label><label className="field"><span className={i ? 'unseen' : undefined}>{amount}</span><input className="n" inputMode="decimal" value={r.amount} placeholder="0.00" onChange={(e) => put(r.key, 'amount', e.target.value)} /></label><button type="button" className="btn link" aria-label={`Remove ${r.label || `line ${i + 1}`}`} onClick={() => set((all) => (all.length > 1 ? all.filter((x) => x.key !== r.key) : [{ key: next.current++, label: '', amount: '' }]))}>Remove</button></div>)}
    <div className="buttons"><button type="button" className="btn small" onClick={() => set((all) => [...all, { key: next.current++, label: '', amount: '' }])}>{add}</button>{total && <p role="status">{`${total}: ${money(sum(rows, (r) => parseMoney(r.amount) ?? 0))}`}</p>}</div>
  </div>;
}
