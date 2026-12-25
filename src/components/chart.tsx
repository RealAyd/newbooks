'use client';
import { useEffect, useId, useRef, useState } from 'react';
import type { ChartData } from '@/server/reports/pack';
import { acc, money } from '@/lib/money';

/** Checked for colour blindness and contrast on white. The order is fixed, so a series keeps its colour. */
const HUES = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17'], MUTED = '#7D8A9C';
const pounds = (p: number) => money(p, { round: true });
const brief = (p: number): string => { const v = Math.abs(p) / 100, s = p < 0 ? '-' : ''; return v >= 1e6 ? `${s}£${+(v / 1e6).toFixed(1)}m` : v >= 1e3 ? `${s}£${+(v / 1e3).toFixed(1)}k` : `${s}£${Math.round(v)}`; };

/** Round steps that always include zero, so the length of a bar can be trusted. */
export function ticks(low: number, high: number, about = 4): number[] {
  const lo = Math.min(0, low), hi = Math.max(0, high), span = hi - lo || 100_00, raw = span / about, ten = 10 ** Math.floor(Math.log10(raw)), step = ([1, 2, 2.5, 5, 10].find((m) => m * ten >= raw) ?? 10) * ten;
  const out: number[] = [];
  for (let v = Math.floor(lo / step) * step; v <= hi + step * 0.999; v += step) { out.push(Math.round(v)); if (v >= hi) break; }
  return out;
}
/** Rounded at the end that carries the value, square where it stands on the line. */
const bar = (x: number, y0: number, y1: number, w: number): string => { const h = Math.abs(y1 - y0), r = Math.min(4, h, w / 2), d = y1 < y0 ? 1 : -1; return `M${x} ${y0}V${y1 + d * r}Q${x} ${y1} ${x + r} ${y1}H${x + w - r}Q${x + w} ${y1} ${x + w} ${y1 + d * r}V${y0}Z`; };

/** A name too long for its column goes onto more than one line. */
const fold = (text: string, most: number): string[] => text.split(' ').reduce<string[]>((lines, w) => { const last = lines.at(-1); if (last !== undefined && `${last} ${w}`.length <= most) lines[lines.length - 1] = `${last} ${w}`; else lines.push(w); return lines; }, []);

export function Chart({ chart, height = 240 }: { chart: ChartData; height?: number }) {
  const box = useRef<HTMLDivElement>(null), [w, setW] = useState(680), [at, setAt] = useState<number | null>(null), id = useId();
  useEffect(() => { const b = box.current; if (!b) return; const o = new ResizeObserver(([e]) => setW(Math.max(260, Math.round(e.contentRect.width)))); o.observe(b); return () => o.disconnect(); }, []);
  const { labels, series } = chart, colour = series.map((s, i) => (s.muted ? MUTED : HUES[series.slice(0, i).filter((x) => !x.muted).length % HUES.length]));
  const table = <details className="as-table"><summary>Show the figures</summary><div className="scroll"><table className="figures"><caption className="unseen">{chart.title}</caption><thead><tr><th scope="col" />{series.map((s) => <th key={s.name} scope="col" className="n">{s.name}</th>)}</tr></thead><tbody>{labels.map((l, i) => <tr key={i}><th scope="row">{l}</th>{series.map((s) => <td key={s.name} className="n">{acc(s.values[i] ?? 0)}</td>)}</tr>)}</tbody></table></div></details>;
  if (chart.kind === 'bars') return <figure className="chart"><figcaption>{chart.title}</figcaption>{chart.signed && <ul className="legend"><li><i style={{ background: HUES[0] }} />Better for the result</li><li><i style={{ background: HUES[1] }} />Worse for the result</li></ul>}<Bars chart={chart} />{table}</figure>;

  const all = series.flatMap((s) => s.values), scale = ticks(Math.min(...all), Math.max(...all)), lo = scale[0], hi = scale.at(-1)!, L = 58, R = 12, T = 10, iw = w - L - R, band = iw / Math.max(1, labels.length);
  // Dates can be left out when there are many. Names can't, so they fold instead.
  const longest = Math.max(...labels.map((l) => l.length)), few = labels.length < 7, every = few ? 1 : Math.ceil((longest * 6.6 + 10) / band), said = labels.map((l) => (few ? fold(l, Math.max(4, Math.floor((band - 4) / 6.3))) : [l])), more = Math.max(0, ...said.map((x) => x.length - 1)) * 15, tall = height + more, B = 26 + more, ih = height - T - 26;
  const y = (v: number) => T + ih - ((v - lo) / (hi - lo || 1)) * ih, mid = (i: number) => L + band * (i + 0.5);
  const bw = Math.min(24, (band * 0.72 - (series.length - 1) * 2) / series.length), left = (i: number, k: number) => mid(i) - (bw * series.length + 2 * (series.length - 1)) / 2 + k * (bw + 2);
  const near = (e: React.PointerEvent<SVGSVGElement>) => { const r = e.currentTarget.getBoundingClientRect(), x = ((e.clientX - r.left) / r.width) * w; const i = Math.floor((x - L) / band); setAt(i >= 0 && i < labels.length ? i : null); };
  const key = (e: React.KeyboardEvent) => { const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0; if (d) { e.preventDefault(); setAt((i) => Math.min(labels.length - 1, Math.max(0, (i ?? (d > 0 ? -1 : labels.length)) + d))); } if (e.key === 'Escape') setAt(null); };
  return <figure className="chart">
    <figcaption id={id}>{chart.title}</figcaption>
    {series.length > 1 && <ul className="legend">{series.map((s, i) => <li key={s.name}><i className={chart.kind === 'line' ? 'as-line' : undefined} style={{ background: colour[i] }} />{s.name}</li>)}</ul>}
    <div className="plot" ref={box}>
      <svg viewBox={`0 0 ${w} ${tall}`} width="100%" height={tall} role="img" aria-labelledby={id} tabIndex={0} onPointerMove={near} onPointerDown={near} onPointerLeave={() => setAt(null)} onKeyDown={key} onBlur={() => setAt(null)}>
        {scale.map((v) => <g key={v}><line x1={L} x2={w - R} y1={y(v)} y2={y(v)} className={v === 0 ? 'zero' : 'grid'} /><text x={L - 8} y={y(v) + 4} textAnchor="end">{brief(v)}</text></g>)}
        {said.map((l, i) => (i % every === 0 ? <text key={i} y={tall - B + 19} textAnchor="middle">{l.map((x, k) => <tspan key={k} x={mid(i)} dy={k ? 15 : 0}>{x}</tspan>)}</text> : null))}
        {at !== null && (chart.kind === 'line' ? <line x1={mid(at)} x2={mid(at)} y1={T} y2={T + ih} className="cross" /> : <rect x={L + band * at} y={T} width={band} height={ih} className="under" />)}
        {chart.kind === 'columns' ? series.map((s, k) => s.values.map((v, i) => (v ? <path key={`${k}-${i}`} d={bar(left(i, k), y(0), y(v), bw)} fill={colour[k]} /> : null)))
          : series.map((s, k) => <g key={s.name}><path d={s.values.map((v, i) => `${i ? 'L' : 'M'}${mid(i)} ${y(v)}`).join('')} fill="none" stroke={colour[k]} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />{(at !== null ? [at] : [s.values.length - 1]).map((i) => <circle key={i} cx={mid(i)} cy={y(s.values[i])} r="4.5" fill={colour[k]} stroke="#fff" strokeWidth="2" />)}</g>)}
      </svg>
      {at !== null && <div className="tip" style={{ left: `${(mid(at) / w) * 100}%`, transform: `translateX(${mid(at) > w * 0.62 ? 'calc(-100% - 14px)' : '14px'})` }} role="status"><strong>{labels[at]}</strong>{series.map((s, i) => <span key={s.name}><i style={{ background: colour[i] }} />{s.name}<b>{pounds(s.values[at] ?? 0)}</b></span>)}</div>}
    </div>
    {table}
  </figure>;
}
/** One bar for each cause, with its name and amount written beside it, so nothing depends on hovering. */
function Bars({ chart }: { chart: ChartData }) {
  const v = chart.series[0].values, most = Math.max(...v.map(Math.abs), 1), both = !!chart.signed && v.some((x) => x < 0) && v.some((x) => x > 0), fill = (x: number) => (chart.signed && x < 0 ? HUES[1] : HUES[0]), size = (x: number) => `${(Math.abs(x) / most) * (both ? 50 : 100)}%`;
  return <ul className={both ? 'bars both' : 'bars'}>{chart.labels.map((l, i) => <li key={i}><span className="bar-name">{l}</span><span className="bar-track"><i className={v[i] < 0 && both ? 'minus' : undefined} style={{ width: size(v[i]), background: fill(v[i]) }} /></span><b>{pounds(chart.signed ? v[i] : Math.abs(v[i]))}</b></li>)}</ul>;
}
