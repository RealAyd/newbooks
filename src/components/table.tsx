import Link from 'next/link';
import type { ReactNode } from 'react';
import { type Col, type Kind, type Result, type Row, shown } from '@/server/reports/types';

const NUMBER = new Set<Kind>(['money', 'qty', 'pct', 'count']);
/** A document number such as JNL-00564 is kept on one line. */
const isCode = (v: unknown): boolean => typeof v === 'string' && /^[A-Z]{2,4}-\d+$/.test(v);

/** With more columns than this, the letters are a little smaller on paper. */
const SNUG = 6;
/** Account codes and box numbers take little room. */
const brief = (c: Col): boolean => c.key === 'code' || c.key === 'box';
const cls = (...names: (string | false | undefined)[]): string | undefined => names.filter(Boolean).join(' ') || undefined;
/** The cells of a row, leaving out the ones another cell runs across. */
const cells = (cols: Col[], r: Row, wide: (r: Row, j: number) => number): [Col, number, number][] => { const out: [Col, number, number][] = []; for (let j = 0; j < cols.length;) { const span = wide(r, j); out.push([cols[j], j, span]); j += span; } return out; };

export interface Column<T> { key: string; label: string; kind?: Kind; cell?: (r: T) => ReactNode; wide?: boolean }
interface Props<T> { cols: Column<T>[]; rows: T[]; href?: (r: T) => string | null | undefined; total?: Record<string, ReactNode>; caption: string; keyOf?: (r: T, i: number) => string; tone?: (r: T) => string | undefined; empty?: ReactNode }
/** On a phone each row becomes a short block, so nothing has to be read sideways. */
export function Table<T extends Record<string, any>>({ cols, rows, href, total, caption, keyOf, tone, empty }: Props<T>) {
  if (!rows.length && empty) return <p className="empty">{empty}</p>;
  const last = total && Object.keys(total).length > 0;
  return <div className="scroll"><table className={cls('list stack', cols.length > SNUG && 'snug')}>
    <caption className="unseen">{caption}</caption>
    <thead><tr>{cols.map((c) => <th key={c.key} scope="col" className={c.kind && NUMBER.has(c.kind) ? 'n' : undefined}>{c.label || <span className="unseen">Action</span>}</th>)}</tr></thead>
    <tbody>{rows.map((r, i) => { const to = href?.(r); return <tr key={keyOf?.(r, i) ?? r.id ?? i} className={tone?.(r)}>{cols.map((c, j) => {
      const made = c.cell?.(r), body = c.cell ? (made || made === 0 ? <div className="v">{made}</div> : null) : shown(r[c.key], c.kind) || null;
      return <td key={c.key} data-label={c.label} className={[c.kind && NUMBER.has(c.kind) ? 'n' : c.kind === 'date' ? 'date' : '', c.wide ? 'wide' : '', isCode(body) || isCode(r[c.key]) ? 'code' : ''].filter(Boolean).join(' ') || undefined}>{to && j === 0 ? <Link href={to}>{body}</Link> : body}</td>;
    })}</tr>; })}</tbody>
    {last && <tfoot><tr>{cols.map((c) => <td key={c.key} data-label={c.label} className={c.kind && NUMBER.has(c.kind) ? 'n' : undefined}>{total![c.key] ?? ''}</td>)}</tr></tfoot>}
  </table></div>;
}

/** Any report, or any answer from the assistant. The first column with words in it opens the record. */
export function ResultTable({ result, caption, limit, sort }: { result: Result; caption: string; limit?: number; sort?: { by: string; to: (key: string) => string } }) {
  const { cols, rows, total } = result, first = cols.findIndex((c) => !c.kind || c.kind === 'text' || c.kind === 'date'), at = first < 0 ? 0 : first;
  const number = (c?: Col) => !!c?.kind && NUMBER.has(c.kind), num = (c: Col) => (number(c) ? 'n' : c.kind === 'date' ? 'date' : undefined), some = limit && rows.length > limit ? rows.slice(0, limit) : rows;
  // On a phone, records made mostly of words become short blocks. Figures keep their columns, with the names held still while they scroll.
  const words = cols.filter((c) => (!c.kind || c.kind === 'text') && !brief(c)).length, figures = cols.filter(number).length, stack = words > 1 && (figures < 3 || words >= figures);
  const code = cols.findIndex((c) => c.key === 'code'), pin = stack ? -1 : code >= 0 && code + 1 < cols.length ? code + 1 : at;
  const blank = (r: Row, c?: Col) => number(c) && !shown(r.cells[c!.key], c!.kind);
  // Words with no figures beside them, such as a reason or a heading, run across the empty columns.
  const wide = (r: Row, j: number) => { let k = 1; if (!stack && !number(cols[j]) && shown(r.cells[cols[j].key], cols[j].kind)) while (blank(r, cols[j + k])) k++; return k > 2 ? k : 1; };
  if (!rows.length) return <p className="empty">Nothing to show for these choices.</p>;
  return <div className="scroll"><table className={cls('figures', stack && 'stack', stack && sort && 'can-sort', cols.length > SNUG && 'snug')}>
    <caption className="unseen">{caption}</caption>
    <thead><tr>{cols.map((c, j) => { const up = sort?.by === c.key, down = sort?.by === `-${c.key}`; return <th key={c.key} scope="col" className={cls(num(c), brief(c) && 'brief', j === pin && 'pin')} aria-sort={up ? 'ascending' : down ? 'descending' : undefined}>{sort && c.label ? <Link href={sort.to(down ? c.key : up || !num(c) ? (up ? `-${c.key}` : c.key) : `-${c.key}`)} scroll={false} className="sorts" rel="nofollow">{c.label}{(up || down) && <svg viewBox="0 0 10 10" aria-hidden="true"><path d={up ? 'M2 6.5l3-3.5 3 3.5' : 'M2 3.5l3 3.5 3-3.5'} /></svg>}</Link> : c.label}</th>; })}</tr></thead>
    <tbody>{some.map((r, i) => <tr key={i} className={r.style}>{cells(cols, r, wide).map(([c, j, span]) => { const v = shown(r.cells[c.key], c.kind), body = r.href && j === at && v ? <Link href={r.href}>{v}</Link> : v; return <td key={c.key} data-label={c.label} colSpan={span > 1 ? span : undefined} className={cls(isCode(v) ? 'code' : num(c), brief(c) && 'brief', span > 1 ? 'across' : j === pin && 'pin', stack && v.length > 34 && 'long')}>{span > 1 ? <div>{body}</div> : body}</td>; })}</tr>)}</tbody>
    {total && <tfoot><tr>{cols.map((c, j) => <td key={c.key} data-label={c.label} className={cls(num(c), j === pin && 'pin')}>{shown(total[c.key], c.kind)}</td>)}</tr></tfoot>}
  </table>{some.length < rows.length && !sort && <p className="more">{`${rows.length - some.length} more rows are in the full report.`}</p>}</div>;
}
