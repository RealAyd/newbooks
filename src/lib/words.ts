/** Ends a sentence that a person typed without a full stop, so the next one can follow it. */
export const full = (s: string): string => { const t = s.trim(); return !t || /[.!?]["')]?$/.test(t) ? t : `${t}.`; };
/** "a, b and c" */
export const listed = (xs: string[], word: 'and' | 'or' = 'and'): string => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} ${word} ${xs.at(-1)}`);
/** The same, naming only the first few of a long list and counting the rest. */
export const few = (xs: string[], most: number): string => listed(xs.length > most ? [...xs.slice(0, most), `${xs.length - most} more`] : xs);
/** Capitalises the first letter and leaves the rest alone. */
export const upper = (s: string): string => (s ? s[0].toUpperCase() + s.slice(1) : s);
/** The other way round, for the middle of a sentence. "VAT return" stays as it is. */
export const lower = (s: string): string => (/^[A-Z](?![A-Z])/.test(s) ? s[0].toLowerCase() + s.slice(1) : s);
/** What there is to print of an address or anything else that may be missing, a line at a time. */
export const linesOf = (...xs: (string | null | undefined | false)[]): string[] => xs.filter((x): x is string => !!x).flatMap((x) => x.split(/\r?\n/)).map((x) => x.trim()).filter(Boolean);
const LETTER: Record<string, string> = { Ł: 'L', ł: 'l', Đ: 'D', đ: 'd', Ð: 'D', ð: 'd', Þ: 'Th', þ: 'th', Ø: 'O', ø: 'o', Æ: 'Ae', æ: 'ae', Œ: 'Oe', œ: 'oe', ß: 'ss', ẞ: 'SS', ı: 'i', Ħ: 'H', ħ: 'h', Ŧ: 'T', ŧ: 't', Ŋ: 'N', ŋ: 'n', ĸ: 'k', Ŀ: 'L', ŀ: 'l', ŉ: 'n', ſ: 's' };
/** The same words with every accent taken off, for forms and typefaces that only know A to Z. */
export const plain = (s: string): string => [...s.normalize('NFC')].map((ch, i, all) => { const x = LETTER[ch] ?? ch.normalize('NFD').replace(/[\u0300-\u036f]/g, ''); return x.length > 1 && /\p{Lu}/u.test(ch) && /\p{Lu}/u.test(all[i + 1] ?? all[i - 1] ?? '') ? x.toUpperCase() : x; }).join('').replace(/[\u2018\u2019\u02bc]/g, '\'').replace(/[\u2010-\u2015]/g, '-');

/** What somebody wrote in a message themselves, without the one they were answering. */
export function ownWords(body: string): string {
  const at = body.search(/^[ \t]*(?:-{2,}[ ]?Original Message|_{10,}|On .{5,120}(?:\n.{0,120})?\bwrote:|From: .+\n[ \t]*(?:Sent|Date|To): )/im);
  return (at > 0 ? body.slice(0, at) : body).split('\n').filter((l) => !/^\s*>/.test(l)).join('\n').trim() || body.trim();
}
const SIGNS = /^\W*(?:(?:(?:kind|kindest|best|warm|many) )?(?:regards|wishes|thanks)|thank you|cheers|sincerely|yours \w+)\W*$/i, GREETS = /^\W*(?:hi|hello|hey|dear|good (?:morning|afternoon|evening))\b/i;
/** A message without its greeting line and signature. Whatever could be part of the answer stays, even if that leaves some clutter. */
export function gist(words: string, from: string): string {
  const ls = words.split('\n'), n = (l: string) => l.trim().split(/\s+/).length, name = bare(from);
  const start = ls.length > 1 && GREETS.test(ls[0]) && n(ls[0]) < 6 && !/£|\d/.test(ls[0]) ? 1 : 0;
  const end = ls.findIndex((l, i) => i > start && (SIGNS.test(l) || bare(l) === name) && ls.slice(start, i).some((x) => n(x) > 2) && !ls.slice(i).some((x) => x.includes('£')) && !ls.slice(i + 1).filter((x) => x.trim()).slice(0, 5).some((x) => n(x) > 3 && /[.!?]\s*$/.test(x)));
  return ls.slice(start, end < 0 ? undefined : end).join('\n').trim() || words;
}

// Numbers and names in other people's words -------------------------------------------------------

/** Letters and digits only, so spacing and punctuation make no difference. */
export const bare = (s: string): string => s.toUpperCase().replace(/[^A-Z0-9]/g, '');
/** The same text is held against hundreds of names in turn, so the last one is kept. */
let last = { text: '', bare: '' };
const bareText = (text: string): string => (last.text === text ? last : (last = { text, bare: bare(anded(text)) })).bare;
/** "&" and "and" are the same word. */
const anded = (s: string): string => s.replace(/\s*&\s*/g, ' and ');
/** Words that introduce a number: "INV104" and "Ref: 104" both quote an invoice numbered 104, and "VSI-104" doesn't. */
const INTRODUCES = /^(?:INV|INVOICES?|INVNO|NO|NUM|NUMBER|REF|REFERENCE|BILL)$/;
/** Looks for one document number. It has to be the whole number, so 104 isn't found in 1045, in £1,104.50 or in 2026-104. */
function places(text: string, number: string): [number, number][] {
  const parts = number.toUpperCase().match(/[A-Z]+|\d+/g), out: [number, number][] = [];
  if (!parts) return out;
  const digitFirst = /\d/.test(parts[0]), digitLast = /\d/.test(parts.at(-1)!), re = new RegExp(parts.join('[^A-Z0-9]{0,3}'), 'g');
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const end = m.index + m[0].length, before = text.slice(0, m.index), after = text.slice(end), stuck = /([A-Z]+)[^A-Z0-9\s]{0,2}$/.exec(before)?.[1];
    const starts = digitFirst ? !/\d[.,/-]?$/.test(before) && (!stuck || INTRODUCES.test(stuck)) : !(parts[0].length < 3 && /[A-Z]$/.test(before));
    const ends = !digitLast ? !/^[A-Z]/.test(after) : !/^\d/.test(after) && !(digitFirst && /^(?:[A-Z]|[.,/-]\d)/.test(after));
    if (starts && ends) out.push([m.index, end]); else re.lastIndex = m.index + 1;
  }
  return out;
}
/** Prepares a list of numbered documents, and then says which of them some text quotes. The longest numbers are looked for first, so INV-104A isn't taken for INV-104 as well. */
export function quoting<T>(all: T[], number: (x: T) => string): (text: string) => T[] {
  const list = all.map((x) => ({ x, n: number(x), b: bare(number(x)) })).filter((i) => i.b).sort((a, b) => b.b.length - a.b.length);
  return (text) => {
    const flat = bare(text), found = new Set<string>(); let left = text.toUpperCase();
    for (const i of list) if (!found.has(i.n) && flat.includes(i.b)) for (const [from, to] of places(left, i.n)) { found.add(i.n); left = left.slice(0, from) + '\n'.repeat(to - from) + left.slice(to); }
    return found.size ? all.filter((x) => found.has(number(x))) : [];
  };
}
/** What somebody hears when they send a form after their sign-in has ended. The form itself stays as it was. */
export const SIGNED_OUT = 'You have been signed out, so nothing was saved. Sign in again in another tab, then send this again.';
/** Whether a number settles the matter without other evidence. "104" could be part of an address. */
export const distinctive = (number: string): boolean => { const b = bare(number); return /\d/.test(b) && b.length >= (/[A-Z]/.test(b) ? 4 : 5); };
/**
 * Whether text names someone. Banks cut names short, so the first ten letters are enough, but a short name has to be a word of its own.
 * They often leave out the "and" in the middle, so the name counts without it too.
 */
export function naming(name: string): (text: string) => boolean {
  const own = anded(name).replace(/\b(ltd|limited|plc|llp|the|council)\b/gi, ''), ways = [...new Set([own, own.replace(/\band\b/gi, ' ')].map(bare))].filter((w) => w.length >= 4);
  const short = ways.filter((w) => w.length < 6).map((w) => new RegExp(`(?<![A-Z0-9])${[...w].join('[^A-Z0-9]?')}(?![A-Z0-9])`)), long = ways.filter((w) => w.length >= 6).map((w) => w.slice(0, 10));
  return (text) => long.some((w) => bareText(text).includes(w)) || (short.length > 0 && short.some((re) => re.test(anded(text).toUpperCase())));
}
/** Whether text names a person the way banks do: the surname, with a first name or an initial. */
export function namingPerson(firstNames: string, surname: string): (text: string) => boolean {
  const parts = (s: string) => plain(s).toUpperCase().split(/[^A-Z]+/).filter(Boolean), last = parts(surname), first = parts(firstNames);
  return (text) => { const ws = parts(text); return last.length > 0 && (last.every((x) => ws.includes(x)) || ws.includes(last.join(''))) && first.some((x) => ws.includes(x) || ws.includes(x[0])); };
}
