'use client';
import { useEffect, useRef, useState } from 'react';

export interface Somebody { id: string; name: string; what?: string | null }
/** Ticks for choosing people from a staff list of any length. Somebody who is ticked stays ticked while a search hides them. */
export function Who({ name, label, list }: { name: string; label: string; list: Somebody[] }) {
  const [find, search] = useState(''), [on, pick] = useState<ReadonlySet<string>>(new Set()), box = useRef<HTMLFieldSetElement>(null), word = find.trim().toLowerCase();
  useEffect(() => { const f = box.current?.closest('form'), back = () => { search(''); pick(new Set()); }; f?.addEventListener('reset', back); return () => f?.removeEventListener('reset', back); }, []);
  const seen = list.filter((p) => !word || `${p.name} ${p.what ?? ''}`.toLowerCase().includes(word)), all = seen.length > 0 && seen.every((p) => on.has(p.id));
  const put = (ids: string[], yes: boolean) => pick((had) => { const s = new Set(had); for (const id of ids) if (yes) s.add(id); else s.delete(id); return s; });
  return <fieldset className="choices who" ref={box}><legend>{label}</legend>
    {list.length > 8 && <label className="field search"><span>Find by name, number or job</span><input type="search" value={find} onChange={(e) => search(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') e.preventDefault(); }} /></label>}
    <div className="ticks">{list.map((p) => <label key={p.id} className="tick" hidden={!seen.includes(p)}><input type="checkbox" name={name} value={p.id} checked={on.has(p.id)} onChange={(e) => put([p.id], e.target.checked)} /><span>{p.name}{p.what && <small>{p.what}</small>}</span></label>)}</div>
    {!seen.length && <p className="sub">Nobody matches that.</p>}
    <div className="buttons">{seen.length > 1 && <button type="button" className="btn small" onClick={() => put(seen.map((p) => p.id), !all)}>{all ? 'Untick them' : word ? `Tick these ${seen.length}` : `Tick all ${seen.length}`}</button>}<span role="status">{on.size ? `${on.size} chosen` : 'Nobody chosen yet'}</span></div>
  </fieldset>;
}
