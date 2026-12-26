'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import { signedOut } from './form';
import type { Tone } from './ui';
import { Mark } from './ui';

/** What became of one file. */
export interface Taken { name: string; said: string; tone: Tone; href?: string | null }
export type Send = (f: FormData) => Promise<{ error?: string; read?: Taken[] }>;
const MAX = 10 * 1024 * 1024;
/** Sends files a few at a time, so progress shows and one bad file never loses the others. */
export function Drop({ title, hint, accept, send, label, fields, choice, max = MAX }: { title: string; hint: string; accept: string; send: Send; label: string; fields?: Record<string, string>; choice?: { name: string; label: string; none: string; options: [string, string][] }; max?: number }) {
  const [done, setDone] = useState<Taken[]>([]), [left, setLeft] = useState(0), [over, setOver] = useState(false), [error, setError] = useState<string>(), [pick, setPick] = useState(''), box = useRef<HTMLInputElement>(null), router = useRouter();
  const go = async (list: File[]) => {
    if (!list.length || left) return;
    setError(undefined); setDone([]); setLeft(list.length);
    const good = list.filter((f) => f.size <= max), big = list.filter((f) => f.size > max);
    if (big.length) { setDone(big.map((f) => ({ name: f.name, tone: 'bad', said: `This file is larger than ${Math.round(max / 1048576)} MB, so it was not sent.` }))); setLeft(good.length); }
    // Four at a time, or fewer when they are large, to stay under what one request may carry.
    for (let i = 0; i < good.length;) {
      const some = [good[i++]];
      while (i < good.length && some.length < 4 && some.reduce((a, f) => a + f.size, good[i].size) < 4 * MAX) some.push(good[i++]);
      const data = new FormData();
      for (const [k, v] of Object.entries(fields ?? {})) data.set(k, v);
      if (choice) data.set(choice.name, pick);
      for (const f of some) data.append('files', f);
      try {
        const r = await send(data);
        if (r.error) { setError(r.error); break; }
        setDone((all) => [...all, ...(r.read ?? [])]);
      } catch (x) { setError(`${signedOut(x) ? 'You have been signed out. Sign in again in another tab.' : 'NewBooks couldn\'t be reached.'} The files already listed were read. Send the others again.`); break; }
      setLeft((n) => n - some.length);
    }
    setLeft(0); setPick(''); if (box.current) box.current.value = ''; router.refresh();
  };
  return <div className="stack">
    {choice && <label className="field"><span>{choice.label}</span><select value={pick} onChange={(e) => setPick(e.target.value)}><option value="">{choice.none}</option>{choice.options.map(([id, text]) => <option key={id} value={id}>{text}</option>)}</select></label>}
    <label className={over ? 'drop over' : 'drop'} onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={(e) => { e.preventDefault(); setOver(false); void go([...e.dataTransfer.files]); }}>
      <b>{left ? `Reading ${left} file${left === 1 ? '' : 's'}` : title}</b><span>{hint}</span>
      <input ref={box} type="file" multiple accept={accept} disabled={left > 0} onChange={(e) => void go([...(e.target.files ?? [])])} aria-label={label} />
    </label>
    {error && <p className="note bad" role="alert">{error}</p>}
    <div role="status">{done.length > 0 && <ul className="checks">{done.map((r, i) => <li key={i}><Mark tone={r.tone} /><span><b>{r.href ? <Link href={r.href}>{r.name}</Link> : r.name}</b><small>{r.said.charAt(0).toUpperCase() + r.said.slice(1)}</small></span></li>)}</ul>}</div>
  </div>;
}
