import { createHash } from 'node:crypto';

/**
 * XML for HMRC and Companies House. Everything is written in the single form that the rules for marking a message allow (Canonical XML 1.0),
 * so the text that is marked is exactly the text that is sent.
 */
export class Xml { constructor(readonly text: string) {} toString(): string { return this.text; } }
export type Kid = Xml | string | number | null | undefined | false | Kid[];
type Attrs = Record<string, string | null | undefined>;

const inText = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r/g, '&#xD;');
const inAttr = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;').replace(/\t/g, '&#x9;').replace(/\n/g, '&#xA;').replace(/\r/g, '&#xD;');
/** Characters that XML has no way of writing at all. */
// eslint-disable-next-line no-control-regex
const BAD = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;
const rank = (k: string): string => (k === 'xmlns' ? '0' : k.startsWith('xmlns:') ? `1${k}` : `2${k}`);
const inside = (k: Kid): string => (k === null || k === undefined || k === false ? '' : Array.isArray(k) ? k.map(inside).join('') : k instanceof Xml ? k.text : inText(String(k).replace(BAD, '')));
const isAttrs = (x: unknown): x is Attrs => typeof x === 'object' && x !== null && !Array.isArray(x) && !(x instanceof Xml);

/** One element. Attributes come first when there are any, and anything empty among the contents is left out. */
export function el(name: string, first?: Attrs | Kid, ...rest: Kid[]): Xml {
  const attrs = isAttrs(first) ? first : {}, kids: Kid[] = isAttrs(first) ? rest : [first, ...rest];
  const given = Object.entries(attrs).filter((a): a is [string, string] => a[1] !== null && a[1] !== undefined).sort(([a], [b]) => (rank(a) < rank(b) ? -1 : 1));
  return new Xml(`<${name}${given.map(([k, v]) => ` ${k}="${inAttr(v.replace(BAD, ''))}"`).join('')}>${inside(kids)}</${name}>`);
}
/** The same, or nothing at all when there is nothing to say. */
export const opt = (name: string, value: string | number | null | undefined | false, attrs: Attrs = {}): Xml | null => (value === null || value === undefined || value === false || value === '' ? null : el(name, attrs, value));

// Reading ----------------------------------------------------------------------------------------

export interface Node { name: string; attrs: Record<string, string>; kids: (Node | string)[] }
const NAME = '[A-Za-z_][\\w.-]*(?::[A-Za-z_][\\w.-]*)?', TOKEN = new RegExp(`<\\?[\\s\\S]*?\\?>|<!--[\\s\\S]*?-->|<!\\[CDATA\\[([\\s\\S]*?)\\]\\]>|</(${NAME})\\s*>|<(${NAME})((?:\\s+${NAME}\\s*=\\s*(?:"[^"<]*"|'[^'<]*'))*)\\s*(/?)>|([^<]+)`, 'y'), ATTR = new RegExp(`(${NAME})\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'g');
const ENTITY: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'' };
const decoded = (s: string): string => s.replace(/&([^;\s]{0,10});?/g, (all, e: string) => {
  const n = /^#x([0-9a-f]+)$/i.exec(e)?.[1], d = /^#(\d+)$/.exec(e)?.[1], code = n ? parseInt(n, 16) : d ? +d : null;
  if (!all.endsWith(';') || (code === null ? !ENTITY[e] : !code || code > 0x10ffff)) throw new Error(`An answer in XML has "${all}" in it, which means nothing.`);
  return code === null ? ENTITY[e] : String.fromCodePoint(code);
});
/** Reads an answer. Anything that defines its own entities or document type is refused, because no service we use needs to. */
export function readXml(source: string): Node {
  const xml = source.replace(/^\ufeff/, '').replace(/\r\n?/g, '\n'), top: Node = { name: '', attrs: {}, kids: [] }, open: Node[] = [top];
  for (TOKEN.lastIndex = 0; TOKEN.lastIndex < xml.length;) {
    const at = TOKEN.lastIndex, m = TOKEN.exec(xml), here = open.at(-1)!;
    if (!m) throw new Error(`An answer in XML can't be read at character ${at}.`);
    const [, cdata, close, name, attrs, empty, text] = m;
    if (cdata !== undefined) here.kids.push(cdata);
    else if (close) { if (open.length < 2 || here.name !== close) throw new Error(`An answer in XML closes ${close} where it isn't open.`); open.pop(); }
    else if (name) {
      const n: Node = { name, attrs: Object.fromEntries([...attrs.matchAll(ATTR)].map((a) => [a[1], decoded(a[2] ?? a[3])])), kids: [] };
      here.kids.push(n); if (!empty) open.push(n);
    } else if (text && (open.length > 1 || text.trim())) here.kids.push(decoded(text));
  }
  const roots = top.kids.filter((k): k is Node => typeof k !== 'string');
  if (open.length > 1 || roots.length !== 1 || top.kids.length !== 1) throw new Error('An answer in XML isn\'t complete.');
  return roots[0];
}
const local = (n: string): string => n.slice(n.indexOf(':') + 1);
/** The elements directly inside one that have a name, whatever prefix they were given. */
export const inner = (n: Node | null | undefined, name: string): Node[] => (n?.kids ?? []).filter((k): k is Node => typeof k !== 'string' && (name === '*' || local(k.name) === name));
/** The first element at a path such as Header/MessageDetails/Class. */
export const at = (n: Node | null | undefined, path: string): Node | null => path.split('/').reduce<Node | null>((x, p) => inner(x, p)[0] ?? null, n ?? null);
/** Every element with a name, however deep. */
export const every = (n: Node | null | undefined, name: string): Node[] => (n?.kids ?? []).flatMap((k) => (typeof k === 'string' ? [] : [...(local(k.name) === name ? [k] : []), ...every(k, name)]));
export const words = (n: Node | null | undefined): string => (n?.kids ?? []).map((k) => (typeof k === 'string' ? k : words(k))).join('');
export const wordsAt = (n: Node | null | undefined, path: string): string | null => { const x = at(n, path); return x ? words(x).trim() || null : null; };

/** Writes something that was read, in the one form that can be marked. */
export const write = (n: Node): Xml => el(n.name, n.attrs, ...n.kids.map((k) => (typeof k === 'string' ? k : write(k))));
const without = (n: Node, name: string): Node => ({ ...n, kids: n.kids.filter((k) => typeof k === 'string' || local(k.name) !== name).map((k) => (typeof k === 'string' ? k : without(k, name))) });

// The mark HMRC asks for -------------------------------------------------------------------------

export const ENVELOPE = 'http://www.govtalk.gov.uk/CM/envelope';
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
/** The form of it that people are shown, which has no letters that are easy to mix up. */
export function base32(b: Uint8Array): string { let out = '', held = 0, bits = 0; for (const x of b) { held = (held << 8) | x; bits += 8; while (bits >= 5) { bits -= 5; out += LETTERS[(held >> bits) & 31]; } held &= (1 << bits) - 1; } return bits ? out + LETTERS[(held << (5 - bits)) & 31] : out; }
const fingerprint = (body: string): Buffer => createHash('sha1').update(body, 'utf8').digest();
/** The mark that a message's body ought to have, for a message that somebody else wrote. */
export const markOf = (body: Node): string => fingerprint(write(without({ ...body, attrs: { xmlns: ENVELOPE, ...body.attrs } }, 'IRmark')).text).toString('base64');
export interface Marked { /** What goes between <Body> and </Body>. */ xml: string; mark: string; shown: string }
/**
 * Puts HMRC's IRmark into a message: a fingerprint of everything in the body apart from the mark itself. HMRC's receipt repeats it,
 * which shows that what it holds is what was sent.
 */
export function marked(make: (mark: Xml | null) => Xml): Marked {
  const hash = fingerprint(`<Body xmlns="${ENVELOPE}">${make(null).text}</Body>`), mark = hash.toString('base64');
  return { xml: make(el('IRmark', { Type: 'generic' }, mark)).text, mark, shown: base32(hash) };
}
