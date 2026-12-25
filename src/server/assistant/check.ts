import type { Found } from './types';

interface Amount { shown: string; value: number; /** The size of the last digit given, so £53,000 can stand for £53,094.87. */ unit: number }
const AMOUNT = /[-–−]?\s?£\s?(\d[\d,]*(?:\.\d+)?)\s?(k|m|bn|thousand|million|billion)?\b/gi, PERCENT = /(\d+(?:\.\d+)?)\s?(?:%|per ?cent\b)/gi;
const TIMES: Record<string, number> = { k: 1e3, thousand: 1e3, m: 1e6, million: 1e6, bn: 1e9, billion: 1e9 };

function amounts(text: string): Amount[] {
  return [...text.matchAll(AMOUNT)].map((m) => {
    const digits = m[1].replace(/,/g, ''), by = TIMES[m[2]?.toLowerCase() ?? ''] ?? 1, places = digits.split('.')[1]?.length ?? 0, zeros = places || by > 1 ? 0 : /0*$/.exec(digits)![0].length;
    return { shown: m[0].trim(), value: Number(digits) * by, unit: places ? by / 10 ** places : by * 10 ** Math.min(zeros, 3) };
  });
}
const percents = (text: string): Amount[] => [...text.matchAll(PERCENT)].map((m) => { const p = m[1].split('.')[1]?.length ?? 0; return { shown: m[0].trim(), value: Number(m[1]), unit: 10 ** -p }; });

/** True if a known figure could be written this way: equal once rounded as far as the text rounded it, and never more than 2% out. */
const fits = (a: Amount, known: number[]) => known.some((k) => Math.abs(k - a.value) < 1e-9 || (Math.abs(k - a.value) <= a.unit / 2 + 1e-9 && Math.abs(k - a.value) <= Math.max(a.value * 0.02, a.unit <= 1 ? a.unit : 0)) || (a.unit === 1 && Math.trunc(k) === a.value));

/**
 * Amounts and percentages in an answer that nothing looked up contains. The words may come from AI, and the figures
 * must not, so anything here is shown to the reader as a figure to check.
 */
export function unsupported(text: string, found: Found[], question = ''): string[] {
  const cash: number[] = [], share: number[] = [], words = [question];
  for (const f of found) {
    words.push(f.said, f.title, ...f.basis);
    for (const cells of [...(f.result?.rows.map((r) => r.cells) ?? []), ...(f.result?.total ? [f.result.total] : [])]) for (const c of f.result!.cols) {
      const v = cells[c.key];
      if (typeof v === 'string') words.push(v);
      else if (typeof v === 'number') { if (c.kind === 'money') cash.push(Math.abs(v) / 100); else if (c.kind === 'pct') share.push(Math.abs(v)); }
    }
  }
  const all = words.join('\n');
  cash.push(...amounts(all).map((a) => a.value)); share.push(...percents(all).map((a) => a.value));
  return [...new Set([...amounts(text).filter((a) => !fits(a, cash)), ...percents(text).filter((a) => !fits(a, share))].map((a) => a.shown))];
}
