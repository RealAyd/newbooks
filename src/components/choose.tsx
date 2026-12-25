'use client';
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';

const Chosen = createContext('');
export interface Choice { id: string; label: string; /** What it means. With this, the choices are shown one under another. */ what?: string }
/** A choice that decides which other boxes are needed. Those go inside, in `When`. */
export function Choose({ name, label, hint, list, value = '', none, children }: { name: string; label: string; hint?: ReactNode; list: readonly Choice[]; value?: string; /** What an empty choice says. */ none?: string; children?: ReactNode }) {
  const [on, set] = useState(value), box = useRef<HTMLDivElement>(null);
  // Clearing the form afterwards puts the choice back as well.
  useEffect(() => { const f = box.current?.closest('form'), back = () => set(value); f?.addEventListener('reset', back); return () => f?.removeEventListener('reset', back); }, [value]);
  return <Chosen.Provider value={on}>
    <div ref={box}>{list.some((o) => o.what) ? <fieldset className="choices"><legend>{label}</legend>{list.map((o) => <label key={o.id} className="tick"><input type="radio" name={name} value={o.id} defaultChecked={o.id === value} onChange={() => set(o.id)} /><span>{o.label}{o.what && <small>{o.what}</small>}</span></label>)}{hint && <small>{hint}</small>}</fieldset>
      : <label className="field"><span>{label}</span><select name={name} defaultValue={value} onChange={(e) => set(e.target.value)}>{none !== undefined && <option value="">{none}</option>}{list.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}</select>{hint && <small>{hint}</small>}</label>}</div>
    {children}
  </Chosen.Provider>;
}
/** A box to tick that brings others with it. */
export function Ticked({ name, label, hint, on: first = false, children }: { name: string; label: string; hint?: ReactNode; on?: boolean; children: ReactNode }) {
  const [on, set] = useState(first), box = useRef<HTMLInputElement>(null);
  useEffect(() => { const f = box.current?.form, back = () => set(first); f?.addEventListener('reset', back); return () => f?.removeEventListener('reset', back); }, [first]);
  return <><label className="tick"><input ref={box} type="checkbox" name={name} value="yes" defaultChecked={first} onChange={(e) => set(e.target.checked)} /><span>{label}{hint && <small>{hint}</small>}</span></label>{on && children}</>;
}
/** Boxes that are only there, and only sent, while one of these is chosen. `is` lists them with spaces between. */
export function When({ is, children }: { is: string; children: ReactNode }) {
  return is.split(' ').includes(useContext(Chosen)) ? <>{children}</> : null;
}
