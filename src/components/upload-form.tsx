'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import { readFiles, type Read } from '@/app/(app)/payables/do';
import { Mark } from './ui';

const MAX = 10 * 1024 * 1024;
export function UploadForm({ accept }: { accept: string }) {
  const [done, setDone] = useState<Read[]>([]), [left, setLeft] = useState(0), [over, setOver] = useState(false), [error, setError] = useState<string>(), box = useRef<HTMLInputElement>(null), router = useRouter();
  const send = async (list: File[]) => {
    if (!list.length || left) return;
    setError(undefined); setDone([]); setLeft(list.length);
    const big = list.filter((f) => f.size > MAX), good = list.filter((f) => f.size <= MAX);
    if (big.length) { setDone(big.map((f) => ({ name: f.name, documentId: null, invoiceId: null, said: 'This file is larger than 10 MB, so it was not sent.' }))); setLeft(good.length); }
    for (let i = 0; i < good.length; i += 4) {
      const data = new FormData(), some = good.slice(i, i + 4);
      for (const f of some) data.append('files', f);
      try {
        const r = await readFiles(data);
        if (r.error) { setError(r.error); break; }
        setDone((all) => [...all, ...(r.read ?? [])]);
      } catch { setError('NewBooks couldn\'t be reached. The files already listed were read. Send the others again.'); break; }
      setLeft((n) => n - some.length);
    }
    setLeft(0); if (box.current) box.current.value = ''; router.refresh();
  };
  return <div className="stack">
    <label className={over ? 'drop over' : 'drop'} onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={(e) => { e.preventDefault(); setOver(false); void send([...e.dataTransfer.files]); }}>
      <b>{left ? `Reading ${left} file${left === 1 ? '' : 's'}` : 'Drop invoices here, or choose files'}</b><span>PDF or image, up to 10 MB each. Send as many as you like.</span>
      <input ref={box} type="file" multiple accept={accept} disabled={left > 0} onChange={(e) => void send([...(e.target.files ?? [])])} aria-label="Invoice files" />
    </label>
    {error && <p className="note bad" role="alert">{error}</p>}
    <div role="status">{done.length > 0 && <ul className="checks">{done.map((r, i) => <li key={i}><Mark tone={r.invoiceId ? 'good' : r.documentId ? 'hold' : 'bad'} /><span><b>{r.invoiceId ? <Link href={`/payables/${r.invoiceId}`}>{r.name}</Link> : r.documentId ? <Link href={`/documents/${r.documentId}`}>{r.name}</Link> : r.name}</b><small>{r.said.charAt(0).toUpperCase() + r.said.slice(1)}</small></span></li>)}</ul>}</div>
  </div>;
}
