'use client';
import { useState } from 'react';
import type { Pick } from './lines';
import { Options } from './lines';
import { Field } from './form';

/** What is kept about an item of stock. */
export function ItemFields({ start, suppliers, incomes, departments, rates }: { start?: Record<string, string | boolean | null>; suppliers: Pick[]; incomes: Pick[]; departments: Pick[]; rates: [string, string][] }) {
  const s = (k: string) => String(start?.[k] ?? '');
  return <>
    <div className="row"><Field label="Code"><input name="code" required maxLength={30} defaultValue={s('code')} autoCapitalize="characters" spellCheck={false} /></Field><Field label="Name" wide><input name="name" required maxLength={120} defaultValue={s('name')} /></Field><Field label="Counted in" hint="Each, box, metre, sheet"><input name="unit" maxLength={20} defaultValue={s('unit') || 'each'} /></Field></div>
    <div className="row"><Field label="Usual supplier"><select name="supplier" defaultValue={s('supplier')}><Options list={suppliers} none="None" /></select></Field><Field label="Bought for, each"><input name="buy" inputMode="decimal" className="n" defaultValue={s('buy')} placeholder="0.00" /></Field>
      <Field label="Ask for more at" hint="When this many or fewer are held and on their way"><input name="at" inputMode="decimal" className="n" defaultValue={s('at')} /></Field><Field label="How many to ask for"><input name="more" inputMode="decimal" className="n" defaultValue={s('more')} /></Field></div>
    <div className="row"><Field label="Sold for, each"><input name="sell" inputMode="decimal" className="n" defaultValue={s('sell')} placeholder="0.00" /></Field><Field label="VAT when sold"><select name="tax" defaultValue={s('tax') || rates[0][0]}>{rates.map(([k, label]) => <option key={k} value={k}>{label}</option>)}</select></Field>
      <Field label="Income from selling it"><select name="income" defaultValue={s('income')}><Options list={incomes} none="Chosen on each invoice" /></select></Field><Field label="Department" hint="For what it costs when sold or written off"><select name="department" defaultValue={s('department')}><Options list={departments} none="None" /></select></Field></div>
  </>;
}

/** The sheet for a count: one box for each item, and what was found is kept as it is typed. */
export function CountSheet({ lines, open, sees }: { lines: { itemId: string; code: string; name: string; unit: string; /** Null for whoever counts, who isn't told. */ expected: number | null; counted: number | null; each: number | null }[]; open: boolean; sees: boolean }) {
  const [found, set] = useState(() => Object.fromEntries(lines.map((l) => [l.itemId, l.counted === null ? '' : String(l.counted)])));
  const n = (v: string) => (v.trim() === '' || !Number.isFinite(Number(v.replace(/,/g, ''))) ? null : Number(v.replace(/,/g, ''))), pounds = (p: number) => `${p < 0 ? '-' : ''}£${(Math.abs(p) / 100).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const diffs = lines.map((l) => { const c = n(found[l.itemId]); return c === null || l.expected === null ? null : Number((c - l.expected).toFixed(3)); }), worth = lines.reduce((t, l, i) => t + (diffs[i] && l.each !== null ? Math.round(diffs[i]! * l.each) : 0), 0);
  return <>
    <input type="hidden" name="found" value={JSON.stringify(lines.map((l) => ({ itemId: l.itemId, counted: found[l.itemId] })))} />
    <table className="table count-sheet"><caption className="unseen">Items to count</caption>
      <thead><tr><th scope="col">Item</th>{sees && <th scope="col" className="n">Expected</th>}<th scope="col" className="n">Found</th>{sees && <th scope="col" className="n">Difference</th>}{sees && <th scope="col" className="n">Worth</th>}</tr></thead>
      <tbody>{lines.map((l, i) => <tr key={l.itemId}>
        <th scope="row">{`${l.code} ${l.name}`}<small>{l.unit === 'each' ? '' : ` Counted in ${l.unit}`}</small></th>
        {sees && <td className="n">{l.expected}</td>}
        <td className="n">{open ? <input aria-label={`How many of ${l.name} were found`} inputMode="decimal" className="n" value={found[l.itemId]} onChange={(e) => set((all) => ({ ...all, [l.itemId]: e.target.value }))} /> : l.counted ?? 'Not counted'}</td>
        {sees && <td className={`n${diffs[i] ? ' hold' : ''}`}>{diffs[i] === null ? (open ? 'Not counted' : '') : diffs[i]! > 0 ? `+${diffs[i]}` : String(diffs[i])}</td>}
        {sees && <td className="n">{diffs[i] && l.each !== null ? pounds(Math.round(diffs[i]! * l.each)) : ''}</td>}
      </tr>)}</tbody>
      {sees && <tfoot><tr><th scope="row" colSpan={4}>What the differences come to</th><td className="n">{pounds(worth)}</td></tr></tfoot>}
    </table>
  </>;
}
