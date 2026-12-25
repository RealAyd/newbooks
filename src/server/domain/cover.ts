import { type Day, addDays, addMonths, daysBetween, endOfMonth, isDay, startOfMonth } from '@/lib/dates';
import { type Pence, mulDiv } from '@/lib/money';

// Which days a cost or a sale is for, and how much of it belongs to each month.

export interface Cover { from: Day; to: Day }

const NAMES = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH = 'jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?';
/** Every way suppliers write a day or a month. The day always comes first, unless a month's name is followed by "1, 2026". */
const DATE = new RegExp([
  String.raw`(?<y1>(?:19|20)\d\d)-(?<m1>\d\d)-(?<d1>\d\d)`,
  String.raw`(?<d2>\d{1,2})/(?<m2>\d{1,2})/(?<y2>(?:19|20)\d\d|\d\d)`,
  String.raw`(?<d6>\d{1,2})(?<s>[.-])(?<m6>\d{1,2})\k<s>(?<y6>(?:19|20)\d\d)`,
  String.raw`(?<d3>\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?(?<n3>${MONTH})\b\.?(?:,?\s*(?<y3>(?:19|20)\d\d|['’]?\d\d)(?!\d))?`,
  String.raw`(?<n4>${MONTH})\s+(?<d4>\d{1,2})(?:st|nd|rd|th)?,\s*(?<y4>(?:19|20)\d\d)`,
  String.raw`(?<n5>${MONTH})\b\.?(?:,?\s*(?<y5>(?:19|20)\d\d|['’]?\d\d)(?!\d))?`,
].map((x) => `\\b(?:${x})`).join('|'), 'gi');

interface When { i: number; j: number; d: number | null; m: number; y: number | null }
const two = (n: number): string => String(n).padStart(2, '0');
const first = (t: When, y: number): Day => `${y}-${two(t.m)}-${two(t.d ?? 1)}`;
const last = (t: When, y: number): Day => (t.d ? first(t, y) : endOfMonth(first(t, y)));
function dates(text: string, on: Day): When[] {
  const out: When[] = [], now = +on.slice(0, 4);
  for (const x of text.matchAll(DATE)) {
    const g = x.groups!, name = g.n3 ?? g.n4 ?? g.n5, day = g.d1 ?? g.d2 ?? g.d3 ?? g.d4 ?? g.d6, year = g.y1 ?? g.y2 ?? g.y3 ?? g.y4 ?? g.y5 ?? g.y6;
    const m = name ? NAMES.indexOf(name.slice(0, 3).toLowerCase()) + 1 : +(g.m1 ?? g.m2 ?? g.m6), d = day ? +day : null;
    let y = year ? +year.replace(/\D/g, '') : null;
    if (y !== null && y < 100) y += 2000;
    // "Nov 30" is a day to some people, so two figures only count as a year that somebody could mean.
    if (y !== null && year!.replace(/\D/g, '').length < 4 && Math.abs(y - now) > 11) y = null;
    // The word "may" is only a month beside a day or a year.
    if (/^may$/i.test(x[0])) continue;
    const t = { i: x.index, j: x.index + x[0].length, d, m, y };
    if (isDay(first(t, y ?? 2028))) out.push(t);
  }
  return out;
}
/** A date with no year is the one nearest to the bill. */
const near = (t: When, on: Day): number => t.y ?? [0, -1, 1].map((n) => +on.slice(0, 4) + n).filter((y) => isDay(first(t, y))).sort((a, b) => Math.abs(daysBetween(on, first(t, a))) - Math.abs(daysBetween(on, first(t, b))))[0] ?? 0;

const COUNT: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, nine: 9, ten: 10, twelve: 12, eighteen: 18 };
const N = `(\\d{1,2}|${Object.keys(COUNT).join('|')})`;
const LENGTHS: [RegExp, number | ((x: RegExpExecArray) => number)][] = [
  [/\bhalf[- ]?year(?:ly)?\b|\bsix[- ]monthly\b/i, 6], [new RegExp(`\\b${N}[- ]?(?:calendar )?(?:months?|mths?)\\b`, 'i'), (x) => +(COUNT[x[1].toLowerCase()] ?? x[1])], [new RegExp(`\\b${N}[- ]?(?:years?|yrs?)\\b`, 'i'), (x) => 12 * +(COUNT[x[1].toLowerCase()] ?? x[1])],
  [/\bannual(?:ly)?\b(?! leave)|\byearly\b|\bper annum\b|\b(?:full |membership |policy )?year(?=\s+(?:from|to|end(?:s|ing|ed)?|commencing|starting|beginning)\b)/i, 12], [/\bquarter(?:ly)?\b/i, 3],
];
/** "2026/27". */
const YEARS = /\b(20\d\d)\s?[/–-]\s?(?:20)?(\d\d)\b(?![-/]\d)/;
function length(text: string): number {
  for (const [re, v] of LENGTHS) { const x = re.exec(text), n = x ? (typeof v === 'number' ? v : v(x)) : 0; if (n > 0 && n <= 120) return n; }
  return 0;
}
/** Things that are paid for by the length of time they last. */
const LASTS = /\b(licen[cs]es?|subscriptions?|memberships?|insurance|premium|cover|warrant(?:y|ies)|support|maintenance|hosting|domains?|rent|rental|lease|hire|rates|contracts?|agreements?|plan|access|software|saas|retainer|registration|listing|fees?)\b/i;
/** Things that happen once, however often they are done: an annual service is over in a day. */
const HAPPENS = /\b(visits?|service|servic(?:e|ing)|inspections?|tests?|testing|checks?|audit|accounts|returns?|reviews?|surveys?|party|dinner|lunch|conference|show|exhibition|clean|cleaning|reports?|repairs?|call[- ]?out|training|course)\b/i, AGREED = /\b(contracts?|agreements?|plan|cover|subscriptions?|licen[cs]es?|memberships?|insurance)\b/i;
const lasts = (text: string): boolean => LASTS.test(text) && (!HAPPENS.test(text) || AGREED.test(text));

const JOINS = /^\s*(?:to|until|till|through|thru|[-–—])\s*(?:the\s+|and including\s+)?$/i;
const STARTS = /\b(?:from|starting|commencing|beginning|starts?|effective)(?:\s+(?:on|from|the))*\s*:?\s*$/i;
const ENDS = /\b(?:to|until|till|ending|ended|ends?|expir(?:es|ing|y)|up to|through)(?:\s+(?:on|date|the|and including))*\s*:?\s*$/i;
/** Dates that say something else, such as when to pay. */
const OTHER = /\b(?:due|pay(?:able|ment)?|order(?:ed)?|dated|date|invoice|quote|renew(?:s|al|ed)?|ref(?:erence)?)(?:\s+(?:on|by|date|due|the|of|is|for))*\s*:?\s*$/i;

/**
 * The days a line covers, read from its own words: "quarter from October 2026", "1 Dec 2026 to 30 Nov 2027". Dates that are given are used as
 * they stand, "2026/27" is April to March unless the year starts elsewhere, and "annual licence" with no date starts on the day of the bill.
 * Null when the words don't say, because then a person should decide.
 */
export function coverOf(words: string, on: Day, yearStart = 4): Cover | null {
  const text = words.replace(/\s+/g, ' ').slice(0, 400), ts = dates(text, on), n = length(text), pair = YEARS.exec(text);
  const made = (from: Day, to: Day): Cover | null => (!isDay(from) || !isDay(to) || to < from || daysBetween(from, to) > 3660 || Math.abs(daysBetween(on, from)) > 760 ? null : { from, to });
  const after = (d: Day) => made(d, addDays(addMonths(d, n), -1)), until = (d: Day) => made(addMonths(addDays(d, 1), -n), d);
  for (const [k, b] of ts.entries()) {
    const a = ts[k - 1];
    if (!a || !JOINS.test(text.slice(a.j, b.i))) continue;
    let ya = a.y, yb = b.y;
    if (ya === null && yb !== null) ya = first(a, yb) > last(b, yb) ? yb - 1 : yb;
    else if (yb === null) { ya ??= near(a, on); yb = last(b, ya) < first(a, ya) ? ya + 1 : ya; }
    return made(first(a, ya!), last(b, yb!));
  }
  for (const t of ts) {
    const before = text.slice(0, t.i), y = near(t, on), end = last(t, y);
    // "1 to 31 December 2026" and "14-16 January 2027".
    const day = t.d ? /\b(\d{1,2})(?:st|nd|rd|th)?\s*(?:to|[-–—])\s*$/i.exec(before) : null;
    if (day && +day[1] >= 1 && +day[1] < t.d!) return made(first({ ...t, d: +day[1] }, y), end);
    if (n && STARTS.test(before)) return after(first(t, y));
    if (ENDS.test(before) && (n || end > on)) return n ? until(end) : made(on, end);
  }
  if (ts.length === 1) {
    const t = ts[0], y = near(t, on), a = first(t, y), z = last(t, y), gap = daysBetween(on, a), before = text.slice(0, t.i);
    if (n) return !lasts(text) ? null : gap >= -31 && gap <= 92 ? after(a) : Math.abs(daysBetween(addMonths(on, n), z)) <= 45 ? until(z) : null;
    return !t.d ? made(a, z) : a > on && !OTHER.test(before) && !STARTS.test(before) ? made(a, a) : null;
  }
  if (ts.length || !lasts(text)) return null;
  if (pair && +pair[2] === (+pair[1] + 1) % 100) { const a = `${pair[1]}-${two(yearStart)}-01`; return made(a, addDays(addMonths(a, 12), -1)); }
  return n ? after(on) : null;
}
/** The month "2026/27" starts in: September for a school, and April for everyone else. */
export const schoolYear = (ctx: { org: { sector: string } }): number => (ctx.org.sector === 'academy' ? 9 : 4);

/** Divides by 28, 29, 30 and 31, so nothing is rounded until the end. */
const UNITS = 377_580;
function units(from: Day, to: Day): number {
  let n = 0;
  for (let m = startOfMonth(from); m <= to; m = addMonths(m, 1)) {
    const end = endOfMonth(m), a = from > m ? from : m, b = to < end ? to : end;
    n += (daysBetween(a, b) + 1) * (UNITS / (daysBetween(m, end) + 1));
  }
  return n;
}
/** How much of an amount has been used by the end of a day. Whole months count the same whatever their length, and part of a month counts by its days. */
export const usedBy = (amount: Pence, from: Day, to: Day, at: Day): Pence => (at < from ? 0 : at >= to ? amount : mulDiv(amount, units(from, at), units(from, to)));
