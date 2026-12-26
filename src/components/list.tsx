import Link from 'next/link';

export const STEP = 60;
/** How many rows to show. Lists ask for one more than this, to know whether there are others. */
export const limitOf = (q: Record<string, string>, least = STEP, most = 3000): number => Math.min(most, Math.max(least, Math.floor(Number(q.n)) || least));
export const linkTo = (path: string, q: Record<string, string | undefined | null>): string => { const s = new URLSearchParams(Object.entries(q).filter((e): e is [string, string] => !!e[1])).toString(); return s ? `${path}?${s}` : path; };
export function More({ rows, n, q, path }: { rows: unknown[]; n: number; q: Record<string, string>; path: string }) {
  return rows.length > n ? <p className="more">{`The first ${n} are shown. `}<Link href={linkTo(path, { ...q, n: String(n * 2) })} scroll={false}>Show more</Link></p> : null;
}
