'use client';
import Link from 'next/link';
import { type FormEvent, type ReactNode, useEffect, useId, useRef, useState } from 'react';
import type { Found, Turn } from '@/server/assistant/types';
import { ResultTable } from './table';

const ROWS = 8;
/** The words of an answer. Numbers in square brackets point at the records under it. */
function Words({ text, id, sources }: { text: string; id: string; sources: number }) {
  const marked = (s: string): ReactNode[] => s.split(/(\[\d{1,2}\])/).map((x, i) => { const n = Number(/^\[(\d+)\]$/.exec(x)?.[1]); return n && n <= sources ? <a key={i} href={`#${id}-${n}`} className="cite" aria-label={`Record ${n}`}>{n}</a> : x; });
  return <>{text.split(/\n{2,}/).map((p, i) => {
    const lines = p.split('\n'), first = lines.findIndex((l) => /^- /.test(l));
    if (first < 0) return <p key={i}>{marked(p)}</p>;
    return <div key={i}>{first > 0 && <p>{marked(lines.slice(0, first).join(' '))}</p>}<ul>{lines.slice(first).filter(Boolean).map((l, j) => <li key={j}>{marked(l.replace(/^- /, ''))}</li>)}</ul></div>;
  })}</>;
}
function Record({ f, n, id, many }: { f: Found; n: number; id: string; many: boolean }) {
  const [all, setAll] = useState(false), rows = f.result?.rows.length ?? 0;
  return <section id={`${id}-${n}`} className="found">
    <h4>{many && <i className="cite">{n}</i>}{f.title}{f.covers && <span>{f.covers}</span>}</h4>
    {f.result && rows > 0 && <div className="report"><ResultTable result={all ? f.result : { ...f.result, rows: f.result.rows.slice(0, ROWS) }} caption={f.title} /></div>}
    <p className="found-links">{!all && rows > ROWS && <button type="button" className="btn link" onClick={() => setAll(true)}>{`Show all ${rows} rows`}</button>}{f.more && <Link href={f.more.href}>{f.more.label}</Link>}{f.links?.map((l) => (l.href.startsWith('/api/') ? <a key={l.href} href={l.href} download>{l.label}</a> : <Link key={l.href} href={l.href}>{l.label}</Link>))}</p>
    {f.basis.length > 0 && <details className="as-table"><summary>What this assumes</summary><ul>{f.basis.map((b, i) => <li key={i}>{b}</li>)}</ul></details>}
  </section>;
}
function Answered({ t, fresh }: { t: Turn; fresh: boolean }) {
  const a = t.answer, id = `t${t.id.slice(0, 8)}`, one = a.found.length === 1;
  return <article className="turn" aria-label={t.question}>
    <h2>{t.question}</h2>
    <div className="turn-says"><Words text={a.text} id={id} sources={a.found.length} /></div>
    {a.unsupported.length > 0 && <p className="note bad">{`Check ${a.unsupported.length === 1 ? 'this figure' : 'these figures'} before you use ${a.unsupported.length === 1 ? 'it' : 'them'}: ${a.unsupported.join(', ')}. ${a.unsupported.length === 1 ? 'It isn\'t' : 'They aren\'t'} in the records below.`}</p>}
    {a.found.length > 0 && <details className="founds" open={fresh}><summary>{one ? 'The record behind this answer' : `The ${a.found.length} records behind this answer`}</summary>{a.found.map((f, i) => <Record key={i} f={f} n={i + 1} id={id} many={!one} />)}</details>}
    <p className="turn-by">{t.engine === 'claude' ? 'Claude wrote the words. NewBooks calculated the figures and checked them.' : 'NewBooks answered this with its own rules.'}{a.note && t.engine === 'rules' ? ` ${a.note.replace(/, so NewBooks answered.*$/, '.')}` : ''}</p>
  </article>;
}
export function Ask({ start, examples, first }: { start: Turn[]; examples: string[]; first?: string }) {
  const [turns, setTurns] = useState(start), [step, setStep] = useState<string | null>(null), [asking, setAsking] = useState(''), [wrong, setWrong] = useState<string | null>(null), [q, setQ] = useState(first ?? ''), [fresh, setFresh] = useState(start[0]?.id), id = useId(), box = useRef<HTMLTextAreaElement>(null), top = useRef<HTMLDivElement>(null);
  useEffect(() => { if (first) box.current?.focus(); }, [first]);
  async function send(question: string) {
    const text = question.trim(); if (!text || step) return;
    setWrong(null); setAsking(text); setStep('Looking through your records');
    try {
      const r = await fetch('/api/ask', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ question: text }) });
      if (!r.ok || !r.body) throw new Error((await r.json().catch(() => null))?.error);
      const reader = r.body.pipeThrough(new TextDecoderStream()).getReader(); let rest = '', done = false;
      for (;;) {
        const { value, done: over } = await reader.read(); rest += value ?? '';
        const lines = rest.split('\n'); rest = lines.pop()!;
        for (const l of lines) { if (!l) continue; const m = JSON.parse(l) as { step?: string; turn?: Turn; error?: string }; if (m.step) setStep(m.step); if (m.error) throw new Error(m.error); if (m.turn) { done = true; const t = m.turn; setTurns((x) => [t, ...x]); setFresh(t.id); setQ(''); } }
        if (over) break;
      }
      if (!done) throw new Error();
      top.current?.focus({ preventScroll: true });
    } catch (e) { setWrong((e instanceof Error && !(e instanceof TypeError) && e.message) || 'The answer didn\'t arrive. Check your connection and try again.'); setQ((x) => x || text); }
    setStep(null);
  }
  const examplesList = <ul className="examples">{examples.map((x) => <li key={x}><button type="button" className="btn link" disabled={!!step} onClick={() => send(x)}>{x}</button></li>)}</ul>;
  return <>
    <form className="ask-form" onSubmit={(e: FormEvent) => { e.preventDefault(); void send(q); }}>
      <label htmlFor={id}>Your question</label>
      <textarea id={id} ref={box} name="question" rows={2} maxLength={1000} value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(q); } }} placeholder="Why is spending above budget this month?" />
      <button type="submit" className="btn main" disabled={!!step || !q.trim()}>{step ? 'Looking' : 'Ask'}</button>
    </form>
    {wrong && <p className="note bad" role="alert">{wrong}</p>}
    {turns.length ? <details className="as-table examples-more"><summary>Questions you could ask</summary>{examplesList}</details> : <section className="sect"><h2>Questions you could ask</h2>{examplesList}</section>}
    <div aria-live="polite" ref={top} tabIndex={-1} className="turns">{step && <article className="turn waiting"><h2>{asking}</h2><p className="turn-step">{`${step}…`}</p></article>}{turns.map((t) => <Answered key={t.id} t={t} fresh={t.id === fresh} />)}</div>
  </>;
}
