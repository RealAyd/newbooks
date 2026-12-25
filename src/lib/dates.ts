/** Dates are plain 'YYYY-MM-DD' strings throughout, so a time zone can never move a transaction. */
export type Day = string;
const MS = 86_400_000;
const utc = (d: Day) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10));
const iso = (ms: number): Day => new Date(ms).toISOString().slice(0, 10);

export function isDay(s: unknown): s is Day {
  return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(utc(s)) && iso(utc(s)) === s;
}
export const addDays = (d: Day, n: number): Day => iso(utc(d) + n * MS);
export const daysBetween = (a: Day, b: Day): number => Math.round((utc(b) - utc(a)) / MS);
export const startOfMonth = (d: Day): Day => d.slice(0, 8) + '01';
export function addMonths(d: Day, n: number): Day {
  const y = +d.slice(0, 4), m = +d.slice(5, 7) - 1 + n, day = +d.slice(8, 10);
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return iso(Date.UTC(y, m, Math.min(day, last)));
}
export const endOfMonth = (d: Day): Day => addDays(addMonths(startOfMonth(d), 1), -1);
export const weekday = (d: Day): number => new Date(utc(d)).getUTCDay();

/** Today in the UK, whatever clock the server keeps. NEWBOOKS_TODAY pins it for tests. */
export function today(): Day {
  const pin = process.env.NEWBOOKS_TODAY;
  if (pin && isDay(pin)) return pin;
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  return p;
}

/** The financial year is named after the calendar year it ends in. */
export function fyOf(d: Day, startMonth: number): number {
  const y = +d.slice(0, 4), m = +d.slice(5, 7);
  if (startMonth === 1) return y;
  return m >= startMonth ? y + 1 : y;
}
export function fyStart(fy: number, startMonth: number): Day {
  const y = startMonth === 1 ? fy : fy - 1;
  return `${y}-${String(startMonth).padStart(2, '0')}-01`;
}
export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const fyLabel = (fy: number, startMonth: number): string => (startMonth === 1 ? String(fy) : `${fy - 1}/${String(fy).slice(2)}`);

const short = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const noYear = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const month = new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const mon = new Intl.DateTimeFormat('en-GB', { month: 'short', timeZone: 'UTC' });
export const showDate = (d: Day | null | undefined): string => (d ? short.format(utc(d)) : '');
export const showDay = (d: Day): string => noYear.format(utc(d));
export const showMonth = (d: Day): string => month.format(utc(d));
export const showMon = (d: Day): string => mon.format(utc(d));
export function relative(d: Day, now: Day): string {
  const n = daysBetween(now, d);
  if (n === 0) return 'today';
  if (n === 1) return 'tomorrow';
  if (n === -1) return 'yesterday';
  return n > 0 ? `in ${n} days` : `${-n} days ago`;
}

/** Reads 2026-01-31, 31/01/2026, 31-01-26, 31 Jan 2026 and 31 January 2026. Day first, always. */
export function parseDate(input: string): Day | null {
  const s = input.trim().replace(/(\d)(st|nd|rd|th)\b/i, '$1');
  if (isDay(s)) return s;
  let m = /^(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{2}|\d{4})$/.exec(s);
  if (m) return build(+m[3], +m[2], +m[1]);
  m = /^(\d{1,2})[\s-]+([A-Za-z]{3,9})\.?,?[\s-]+(\d{2}|\d{4})$/.exec(s);
  if (m) {
    const i = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].indexOf(m[2].slice(0, 3).toLowerCase());
    if (i >= 0) return build(+m[3], i + 1, +m[1]);
  }
  return null;
}
function build(y: number, m: number, d: number): Day | null {
  const s = `${y < 100 ? 2000 + y : y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  return isDay(s) ? s : null;
}
