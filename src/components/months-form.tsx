'use client';
import { useState } from 'react';
import { plan } from '@/app/(app)/budgets/do';
import { Form, Send } from './form';
import { money, parseMoney, spread, sum } from '@/lib/money';

const plain = (p: number) => money(p, { symbol: false });
/** Twelve amounts for one budget. A yearly total can be spread evenly and then adjusted month by month. */
export function MonthsForm({ year, account, department, names, start }: { year: number; account: string; department: string; names: string[]; start: number[] }) {
  const [v, set] = useState(() => start.map((p) => (p ? plain(p) : ''))), [total, setTotal] = useState(''), t = parseMoney(total), now = sum(v, (x) => parseMoney(x) ?? 0);
  return <Form act={plan} className="form wide-form" keep>
    <input type="hidden" name="year" value={year} /><input type="hidden" name="account" value={account} /><input type="hidden" name="department" value={department} />
    <div className="inline"><label className="field"><span>Total for the year</span><input className="n" inputMode="decimal" value={total} placeholder={plain(now)} onChange={(e) => setTotal(e.target.value)} /></label><button type="button" className="btn" disabled={t === null} style={{ alignSelf: 'end' }} onClick={() => { if (t !== null) { set(spread(t, 12).map(plain)); setTotal(''); } }}>Spread it evenly</button></div>
    <div className="months">{names.map((n, i) => <label key={n} className="field"><span>{n}</span><input className="n" name={`m${i + 1}`} inputMode="decimal" value={v[i]} placeholder="0.00" onChange={(e) => set((all) => all.map((x, k) => (k === i ? e.target.value : x)))} /></label>)}</div>
    <p role="status">{`Total for the year: ${money(now)}`}</p>
    <div className="buttons"><Send>Save the budget</Send></div>
  </Form>;
}
