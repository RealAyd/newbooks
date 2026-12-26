'use client';
import { useRouter } from 'next/navigation';
import { useRef, useState, useTransition } from 'react';
import { signedOut, tell } from './form';
import { Mark } from './ui';
import type { Imported } from '@/server/domain/pay-import';
import { money } from '@/lib/money';
import { SIGNED_OUT } from '@/lib/words';

type Send = (f: FormData) => Promise<{ error?: string; read?: Imported }>;
const people = (n: number): string => (n === 1 ? 'one person' : `${n} people`);
/** Reads a file of people twice: once to look at what it says, and again to keep it. */
export function Bring({ send }: { send: Send }) {
  const [file, setFile] = useState<File>(), [read, setRead] = useState<Imported>(), [error, setError] = useState<string>(), [over, setOver] = useState(false), [busy, start] = useTransition(), box = useRef<HTMLInputElement>(null), said = useRef<HTMLDivElement>(null), router = useRouter();
  const go = (f: File | undefined, keep: boolean) => {
    if (!f || busy) return;
    setError(undefined); setFile(f); if (!keep) setRead(undefined);
    start(async () => {
      const data = new FormData();
      data.set('file', f); if (keep) data.set('keep', 'yes');
      let r: Awaited<ReturnType<Send>>;
      try { r = await send(data); } catch (x) { r = { error: signedOut(x) ? SIGNED_OUT : 'NewBooks couldn\'t be reached, so nothing was brought in. Check your connection and try again.' }; }
      if (box.current) box.current.value = '';
      if (r.error) { setError(r.error); setRead(undefined); return; }
      if (r.read!.kept) { tell(`${people(r.read!.people).replace(/^o/, 'O')} brought in.`); router.push('/payroll/people'); router.refresh(); return; }
      setRead(r.read);
      requestAnimationFrame(() => said.current?.focus());
    });
  };
  const bad = read?.rows.filter((r) => r.problems.length) ?? [], notes = read?.rows.filter((r) => !r.problems.length) ?? [], s = read?.soFar;
  return <div className="stack">
    <label className={over ? 'drop over' : 'drop'} onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={(e) => { e.preventDefault(); setOver(false); go(e.dataTransfer.files[0], false); }}>
      <b>{busy ? `Reading ${file?.name}` : file ? 'Choose the file again, or another one' : 'Choose the file of people, or drop it here'}</b><span>A CSV file with a row of headings and a row for each person. Nothing is kept until you have looked at what NewBooks found.</span>
      <input ref={box} type="file" accept=".csv,text/csv" disabled={busy} onChange={(e) => go(e.target.files?.[0], false)} aria-label="File of people" />
    </label>
    {error && <p className="note bad" role="alert">{error}</p>}
    {read && <div ref={said} tabIndex={-1} role="status" className="sect">
      <div className="sect-top"><h2>{bad.length ? `${people(bad.length).replace(/^o/, 'O')} can't be brought in yet` : `${people(read.people).replace(/^o/, 'O')} ready to bring in`}</h2></div>
      {bad.length > 0 && <><p className="sect-lead">Put these right in the file, then choose it again. Everybody comes in together, so nobody has been added.</p><ul className="checks">{bad.map((r) => <li key={r.line}><Mark tone="bad" /><span><b>{`${r.name}, row ${r.line}`}</b>{r.problems.map((p, i) => <small key={i}>{p}</small>)}</span></li>)}</ul></>}
      {s && <><h3>Compare these with your old system</h3><p className="sect-lead">{`They are the totals in the file for ${read.year} so far. They should be the same as its last report, to the penny.`}</p><div className="scroll"><table className="figures"><caption className="unseen">Totals so far this tax year</caption><tbody>{([['Taxable pay', s.taxable], ['Tax', s.tax], ['Employee National Insurance', s.employeeNi], ['Employer National Insurance', s.employerNi]] as const).map(([k, n]) => <tr key={k}><th scope="row">{k}</th><td className="n">{money(n)}</td></tr>)}</tbody></table></div></>}
      {notes.length > 0 && <><h3>Worth knowing</h3><ul className="checks">{notes.map((r) => <li key={r.line}><Mark tone="wait" /><span><b>{r.line ? `${r.name}, row ${r.line}` : r.name}</b>{r.notes.map((p, i) => <small key={i}>{p}</small>)}</span></li>)}</ul></>}
      {read.ignored.length > 0 && <p className="more">{`These columns weren't read, because NewBooks doesn't know what they are: ${read.ignored.join(', ')}.`}</p>}
      {!bad.length && <div className="buttons"><button type="button" className="btn main" disabled={busy} onClick={() => go(file, true)}>{`Bring in ${people(read.people)}`}</button>{read.gone > 0 && <p>{`${people(read.gone).replace(/^o/, 'O')} who had already left ${read.gone === 1 ? 'is' : 'are'} passed over.`}</p>}</div>}
    </div>}
  </div>;
}
