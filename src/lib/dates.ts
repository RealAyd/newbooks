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
export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
/** Sunday is 0. */
export const weekday = (d: Day): number => new Date(utc(d)).getUTCDay();
export const monthsBetween = (a: Day, b: Day): number => (+b.slice(0, 4) - +a.slice(0, 4)) * 12 + +b.slice(5, 7) - +a.slice(5, 7);
/** The same day in the month that holds another date. The last day of a month stays the last day. */
export const sameDayIn = (d: Day, month: Day): Day => (d === endOfMonth(d) ? endOfMonth(month) : addMonths(d, monthsBetween(d, month)));

const ukDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit' });
/** The day something happened by the clock in the UK. In summer the first hour of a day is still the day before in universal time. */
export const dayOf = (at: string): Day => ukDay.format(new Date(at));
/** The day a server is kept on, for tests and for showing the demonstration as it was. */
export const pinned = (): Day | null => { const d = process.env.NEWBOOKS_TODAY; return d && isDay(d) ? d : null; };
/** Today in the UK, whatever clock the server keeps. NEWBOOKS_TODAY pins it. */
export const today = (): Day => pinned() ?? ukDay.format(new Date());
const ukTime = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', hourCycle: 'h23', hour: '2-digit', minute: '2-digit', second: '2-digit', fractionalSecondDigits: 3 });
/** The time that goes on records, as nb_now() has it in the database: the real one, or the same time of day on the day the server is kept on. */
export function moment(): Date {
  const now = new Date(), day = pinned();
  if (!day) return now;
  const time = ukTime.format(now), at = new Date(`${day}T${time}Z`);
  // In summer the clocks in the UK are an hour ahead of universal time.
  return ukTime.format(at) === time ? at : new Date(at.getTime() - 3_600_000);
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
/** Written out in full, as accounts and tax returns give it: 31 March 2027. */
export const longDate = (d: Day): string => `${+d.slice(8, 10)} ${MONTHS[+d.slice(5, 7) - 1]} ${d.slice(0, 4)}`;
export const fyLabel = (fy: number, startMonth: number): string => (startMonth === 1 ? String(fy) : `${fy - 1}/${String(fy).slice(2)}`);

const short = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const noYear = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const month = new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const mon = new Intl.DateTimeFormat('en-GB', { month: 'short', timeZone: 'UTC' });
const SPOKEN = /(?:\b(\d{1,2})(st|nd|rd|th)?(\s+(?:of\s+)?))?\b(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept|sep|oct|nov|dec)\b(?:([\s.'’-]+)(\d{4}|\d{2})\b)?/gi;
const nth = (n: number): string => (n > 10 && n < 14 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th');
/**
 * What an entry would be called in another month: "PAYE for October, paid in November" becomes "PAYE for November, paid in December".
 * If it names a month that isn't next to its own, such as the end of a year, it is about something else and stays as it is.
 */
export function moveMonths(text: string, from: Day, to: Day): string {
  const n = monthsBetween(from, to), own = +from.slice(0, 4) * 12 + +from.slice(5, 7) - 1;
  /** Which month was meant. Without a year it is the nearest one. A small letter means an ordinary word: "costs that may recur". */
  const read = (name: string, year?: string): { was: number; year: boolean } | null => {
    const low = name.toLowerCase(), i = MONTHS.findIndex((m) => m.toLowerCase().startsWith(low.slice(0, 3)));
    if (name === low && ['march', 'may', 'mar'].includes(low)) return null;
    const near = own + ((i - (own % 12) + 18) % 12) - 6, exact = year ? (year.length === 2 ? 2000 + +year : +year) * 12 + i : near;
    // Two figures that don't fit as a year are something else, like a week or a reference.
    return year?.length === 2 && Math.abs(exact - own) > 1 ? { was: near, year: false } : { was: exact, year: !!year };
  };
  if (!n || [...text.matchAll(SPOKEN)].some((m) => { const r = read(m[4], m[6]); return r && Math.abs(r.was - own) > 1; })) return text;
  return text.replace(SPOKEN, (all, day: string | undefined, th: string | undefined, gap: string | undefined, name: string, sep: string | undefined, year: string | undefined) => {
    const r = read(name, year);
    if (!r) return all;
    const now = r.was + n, full = MONTHS[now % 12], word = name.length > 4 || /^(may|june|july)$/i.test(name) ? full : full.slice(0, 3), first = (k: number) => `${Math.floor(k / 12)}-${String((k % 12) + 1).padStart(2, '0')}-01`;
    const last = (k: number) => +endOfMonth(first(k)).slice(8), d = day && +day >= 1 && +day <= last(r.was) ? (+day === last(r.was) ? last(now) : Math.min(+day, last(now))) : null;
    const said = name === name.toUpperCase() ? word.toUpperCase() : name === name.toLowerCase() ? word.toLowerCase() : word;
    return `${day ? `${d ?? day}${th ? (d ? nth(d) : th) : ''}${gap}` : ''}${said}${year ? `${sep}${r.year ? String(Math.floor(now / 12)).slice(-year.length) : year}` : ''}`;
  });
}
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
