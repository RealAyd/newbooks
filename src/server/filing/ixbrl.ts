import { type Day, longDate } from '@/lib/dates';

// Inline XBRL: a page people read, print and sign, in which each figure and statement also carries the name an official dictionary gives
// it. HMRC and Companies House take the same page, so what is filed is what was signed.

/** Text that is already XHTML. Everything else is made safe on its way into a page. */
export class Html { constructor(readonly text: string) {} toString(): string { return this.text; } }
export type Bit = string | number | Html | null | undefined | false | Bit[];
const refs = (s: string): string => s.replace(/[^\x09\x0a\x0d\x20-\x7e]/gu, (c) => (/[\p{Cs}\p{Cn}\x00-\x1f\x7f]/u.test(c) ? '' : `&#${c.codePointAt(0)};`));
export const safe = (s: string): string => refs(s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'));
const bits = (b: Bit): string => (b === null || b === undefined || b === false ? '' : Array.isArray(b) ? b.map(bits).join('') : b instanceof Html ? b.text : safe(String(b)));
export const html = (parts: TemplateStringsArray, ...xs: Bit[]): Html => new Html(parts.map((s, i) => refs(s) + (i < xs.length ? bits(xs[i]) : '')).join(''));

/** A day, or a stretch of time when it has a first day too. */
export interface When { from?: Day; to: Day }
/** Which part of a figure this is: each grouping in the dictionary, and the member of it. Things that can happen any number of times are numbered instead. */
export type Split = Record<string, string | { of: string; n: number }>;
export const DASH = '\u2013';

const NAMES = {
  '': 'http://www.w3.org/1999/xhtml', ix: 'http://www.xbrl.org/2013/inlineXBRL', ixt: 'http://www.xbrl.org/inlineXBRL/transformation/2011-07-31', xbrli: 'http://www.xbrl.org/2003/instance', xbrldi: 'http://xbrl.org/2006/xbrldi',
  link: 'http://www.xbrl.org/2003/linkbase', xlink: 'http://www.w3.org/1999/xlink', iso4217: 'http://www.xbrl.org/2003/iso4217',
};
/** Companies are known to both by the number Companies House gave them. */
const SCHEME = 'http://www.companieshouse.gov.uk/';

export class Tags {
  private readonly places = new Map<string, { id: string; xml: string }>();
  private readonly units = new Map<string, string>();
  private readonly said = new Map<string, string>();
  private readonly unseen: string[] = [];
  /** `names` are the dictionaries used, by the short name each has in here. `entry` is the file that brings all of them in. A draft can be looked at while its figures still disagree. */
  constructor(private readonly o: { company: string; names: Record<string, string>; entry: string; draft?: boolean }) {}

  private place(when: When, split: Split = {}): string {
    const parts = Object.entries(split).sort(([a], [b]) => (a < b ? -1 : 1)), key = JSON.stringify([when.from ?? null, when.to, parts]), had = this.places.get(key);
    if (had) return had.id;
    const id = `c${this.places.size + 1}`, segment = parts.length ? `<xbrli:segment>${parts.map(([d, m]) => (typeof m === 'string' ? `<xbrldi:explicitMember dimension="${d}">${m}</xbrldi:explicitMember>` : `<xbrldi:typedMember dimension="${d}"><${m.of}>${m.n}</${m.of}></xbrldi:typedMember>`)).join('')}</xbrli:segment>` : '';
    this.places.set(key, { id, xml: `<xbrli:context id="${id}"><xbrli:entity><xbrli:identifier scheme="${SCHEME}">${safe(this.o.company)}</xbrli:identifier>${segment}</xbrli:entity><xbrli:period>${when.from ? `<xbrli:startDate>${when.from}</xbrli:startDate><xbrli:endDate>${when.to}</xbrli:endDate>` : `<xbrli:instant>${when.to}</xbrli:instant>`}</xbrli:period></xbrli:context>` });
    return id;
  }
  /** The same thing said twice has to be said the same way. A page that contradicts itself must never be signed, so it isn't made. */
  private once(name: string, at: string, value: string): void {
    const key = `${name} ${at}`, had = this.said.get(key);
    if (had !== undefined && had !== value && !this.o.draft) throw new Error(`${name} is given as both ${had} and ${value} on one page.`);
    this.said.set(key, value);
  }
  private amount(name: string, value: number, when: When, unit: string, measure: string, o: { split?: Split; less?: boolean; places?: number }): Html {
    const at = this.place(when, o.split), places = o.places ?? 0, shown = o.less ? -value : value;
    this.units.set(unit, measure); this.once(name, at, value.toFixed(places));
    const tag = `<ix:nonFraction name="${name}" contextRef="${at}" unitRef="${unit}" decimals="${places}" format="ixt:numdotdecimal"${value < 0 ? ' sign="-"' : ''}>${Math.abs(value).toLocaleString('en-GB', { minimumFractionDigits: places, maximumFractionDigits: places })}</ix:nonFraction>`;
    return new Html(shown < 0 ? `(${tag})` : tag);
  }
  /** Pounds. `less` is for something that is taken off, which is shown in brackets though the dictionary counts it as a positive amount. */
  money(name: string, pounds: number, when: When, o: { split?: Split; less?: boolean; places?: number } = {}): Html { return this.amount(name, pounds, when, 'GBP', 'iso4217:GBP', o); }
  number(name: string, value: number, when: When, o: { split?: Split; places?: number } = {}): Html { return this.amount(name, value, when, 'pure', 'xbrli:pure', o); }
  shares(name: string, value: number, when: When, o: { split?: Split } = {}): Html { return this.amount(name, value, when, 'shares', 'xbrli:shares', o); }
  /** A percentage, given and shown as one, which the dictionary keeps as a fraction of 1. */
  percent(name: string, value: number, when: When, o: { split?: Split } = {}): Html {
    const at = this.place(when, o.split), text = String(value), places = (text.split('.')[1] ?? '').length;
    this.units.set('pure', 'xbrli:pure'); this.once(name, at, text);
    return new Html(`<ix:nonFraction name="${name}" contextRef="${at}" unitRef="pure" decimals="${places + 2}" scale="-2" format="ixt:numdotdecimal">${text}</ix:nonFraction>%`);
  }
  text(name: string, body: Bit, when: When, split?: Split): Html {
    const at = this.place(when, split), inner = bits(body);
    this.once(name, at, inner);
    return new Html(`<ix:nonNumeric name="${name}" contextRef="${at}">${inner}</ix:nonNumeric>`);
  }
  date(name: string, day: Day, when: When, split?: Split): Html {
    const at = this.place(when, split);
    this.once(name, at, day);
    return new Html(`<ix:nonNumeric name="${name}" contextRef="${at}" format="ixt:datedaymonthyearen">${longDate(day)}</ix:nonNumeric>`);
  }
  /** Something said in plain words that the dictionary has a fixed name for. The name carries the meaning, so it takes no words with it. */
  fixed(name: string, words: Bit, when: When, split?: Split): Html {
    const at = this.place(when, split);
    this.once(name, at, '');
    return new Html(`<ix:nonNumeric name="${name}" contextRef="${at}" format="ixt:nocontent">${bits(words)}</ix:nonNumeric>`);
  }
  /** Things the dictionary wants said that no reader needs to see. They are kept to as few as possible. */
  hide(name: string, value: string | boolean | null, when: When, split?: Split): void {
    const at = this.place(when, split), text = value === null ? '' : String(value);
    this.once(name, at, text);
    this.unseen.push(value === null ? `<ix:nonNumeric name="${name}" contextRef="${at}" format="ixt:nocontent"></ix:nonNumeric>` : `<ix:nonNumeric name="${name}" contextRef="${at}">${safe(text)}</ix:nonNumeric>`);
  }
  /** The finished page, without the line at its top that says it is XML. HMRC wants it left out and Companies House wants it there. */
  page(o: { title: string; style: string; body: Html }): string {
    const names = Object.entries({ ...NAMES, ...this.o.names }).map(([k, v]) => ` xmlns${k && `:${k}`}="${v}"`).join('');
    const units = [...this.units].sort(([a], [b]) => (a < b ? -1 : 1)).map(([id, m]) => `<xbrli:unit id="${id}"><xbrli:measure>${m}</xbrli:measure></xbrli:unit>`).join('');
    return `<html${names} xml:lang="en-GB">\n<head>\n<meta http-equiv="Content-Type" content="application/xhtml+xml; charset=UTF-8"/>\n<title>${safe(o.title)}</title>\n<style type="text/css">\n${o.style.trim()}\n</style>\n</head>\n<body>\n<div style="display:none">\n<ix:header>\n${this.unseen.length ? `<ix:hidden>\n${this.unseen.join('\n')}\n</ix:hidden>\n` : ''}<ix:references><link:schemaRef xlink:type="simple" xlink:href="${this.o.entry}"/></ix:references>\n<ix:resources>\n${[...this.places.values()].map((p) => p.xml).join('\n')}\n${units}\n</ix:resources>\n</ix:header>\n</div>\n${o.body.text}\n</body>\n</html>\n`;
  }
}
/** Its first line, exactly as Companies House wants it. */
export const forCompaniesHouse = (page: string): string => `<?xml version="1.0"?>\n${page}`;
