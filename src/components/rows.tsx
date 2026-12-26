'use client';
import { useRef, useState } from 'react';

export interface Col { key: string; label: string; /** n is a number, day a date. A list makes it a choice. */ kind?: 'text' | 'n' | 'day'; list?: readonly { id: string; label: string }[]; wide?: boolean; placeholder?: string; max?: number }
/** A short list of things with a few boxes each, such as loans or kinds of share. Whatever is typed goes to the server as one field. */
export function Rows({ name, legend, cols, start = [], add, one }: { name: string; legend: string; cols: readonly Col[]; start?: readonly object[]; add: string; /** What one of them is called, for the button that removes it. */ one: string }) {
  const next = useRef(start.length), [rows, set] = useState<({ key: number } & Record<string, string>)[]>(() => start.map((r, i) => ({ ...Object.fromEntries(cols.map((c) => { const v = (r as Record<string, unknown>)[c.key]; return [c.key, c.kind === 'n' && !v ? '' : String(v ?? '')]; })), key: i }) as { key: number } & Record<string, string>));
  const put = (key: number, k: string, v: string) => set((all) => all.map((r) => (r.key === key ? { ...r, [k]: v } : r)));
  const blank = () => ({ ...Object.fromEntries(cols.map((c) => [c.key, c.list?.length === 1 ? c.list[0].id : ''])), key: next.current++ }) as { key: number } & Record<string, string>;
  return <fieldset className="rows"><legend>{legend}</legend>
    <input type="hidden" name={name} value={JSON.stringify(rows.map(({ key: _, ...r }) => r))} />
    {rows.map((r, i) => <div key={r.key} className="rows-row">
      {cols.map((c) => <label key={c.key} className={c.wide ? 'field wide' : 'field'}><span>{c.label}</span>{c.list
        ? <select value={r[c.key]} onChange={(e) => put(r.key, c.key, e.target.value)}>{c.list.length !== 1 && <option value="">Choose</option>}{c.list.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}</select>
        : <input type={c.kind === 'day' ? 'date' : 'text'} className={c.kind === 'n' ? 'n' : undefined} inputMode={c.kind === 'n' ? 'numeric' : undefined} value={r[c.key]} maxLength={c.max ?? 200} placeholder={c.placeholder} onChange={(e) => put(r.key, c.key, e.target.value)} />}</label>)}
      <button type="button" className="btn link" aria-label={`Remove ${one} ${i + 1}`} onClick={() => set((all) => all.filter((x) => x.key !== r.key))}>Remove</button></div>)}
    <div className="buttons"><button type="button" className="btn small" onClick={() => set((all) => [...all, blank()])}>{add}</button></div>
  </fieldset>;
}
