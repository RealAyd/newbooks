import { plain } from './words';

/** A small PDF writer for business documents and official forms: A4, one typeface in two weights, text, lines, boxes and one picture. Positions are in points from the top left. */
export interface Mark {
  x: number; y: number; text?: string; size?: number; bold?: boolean; right?: boolean; mid?: boolean; grey?: boolean; white?: boolean; /** Extra space between letters, in thousandths of the size. */ track?: number; /** A star, which these typefaces don't have. */ star?: boolean;
  /** A line this long, across or down. */ rule?: number; down?: number; /** A filled block. */ fill?: [number, number, number]; h?: number; /** An outline, this wide and high. */ box?: [number, number]; /** How thick a line is, and how dark: 0 is black. */ pen?: number; ink?: number;
  /** The document's picture, this wide and high. */ picture?: [number, number];
}
export const PAGE = { w: 595, h: 842 };

// How far each character moves the next one along, in thousandths of the size, for WinAnsi codes 32 to 255. Arial and Helvetica share these.
const WIDE = [
  '278 278 355 556 556 889 667 191 333 333 389 584 278 333 278 278 556 556 556 556 556 556 556 556 556 556 278 278 584 584 584 556 1015 667 667 722 722 667 611 778 722 278 500 667 556 833 722 778 667 778 722 667 611 722 667 944 667 667 611 278 278 278 469 556 333 556 556 500 556 556 278 556 556 222 222 500 222 833 556 556 556 556 333 500 278 556 500 722 500 500 500 334 260 334 584 0 556 0 222 556 333 1000 556 556 333 1000 667 333 1000 0 611 0 0 222 222 333 333 350 556 1000 333 1000 500 333 944 0 500 667 278 333 556 556 556 556 260 556 333 737 370 556 584 333 737 552 400 549 333 333 333 576 537 278 333 333 365 556 834 834 834 611 667 667 667 667 667 667 1000 722 667 667 667 667 278 278 278 278 722 722 778 778 778 778 778 584 778 722 722 722 722 667 667 611 556 556 556 556 556 556 889 500 556 556 556 556 278 278 278 278 556 556 556 556 556 556 556 549 611 556 556 556 556 500 556 500',
  '278 333 474 556 556 889 722 238 333 333 389 584 278 333 278 278 556 556 556 556 556 556 556 556 556 556 333 333 584 584 584 611 975 722 722 722 722 667 611 778 722 278 556 722 611 833 722 778 667 778 722 667 611 722 667 944 667 667 611 333 278 333 584 556 333 556 611 556 611 556 333 611 611 278 278 556 278 889 611 611 611 611 389 556 333 611 556 778 556 556 500 389 280 389 584 0 556 0 278 556 500 1000 556 556 333 1000 667 333 1000 0 611 0 0 278 278 500 500 350 556 1000 333 1000 556 333 944 0 500 667 278 333 556 556 556 556 280 556 333 737 370 556 584 333 737 552 400 549 333 333 333 576 556 278 333 333 365 556 834 834 834 611 722 722 722 722 722 722 1000 722 667 667 667 667 278 278 278 278 722 722 778 778 778 778 778 584 778 722 722 722 722 667 667 611 556 556 556 556 556 556 889 556 556 556 556 556 278 278 278 278 611 611 611 611 611 611 611 549 611 611 611 611 611 556 611 556',
].map((s) => s.split(' ').map(Number));
const EXTRA: Record<string, number> = { '€': 0x80, '…': 0x85, 'Š': 0x8a, 'Œ': 0x8c, 'Ž': 0x8e, '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, '•': 0x95, '–': 0x96, '—': 0x97, '™': 0x99, 'š': 0x9a, 'œ': 0x9c, 'ž': 0x9e, 'Ÿ': 0x9f };
const known = (ch: string): number | null => { const c = EXTRA[ch] ?? ch.codePointAt(0)!; return c >= 32 && c < 256 && (c < 127 || c > 159 || EXTRA[ch] === c) ? c : null; };
/** A character as these typefaces know it. A letter they don't have loses its accent, and anything else becomes a question mark. */
const codes = (s: string): number[] => [...s.normalize('NFC')].flatMap((ch) => { const c = known(ch); return c !== null ? [c] : [...plain(ch)].map((x) => known(x) ?? 63); });
export const width = (s: string, size: number, bold = false): number => (codes(s).reduce((a, c) => a + WIDE[bold ? 1 : 0][c - 32], 0) * size) / 1000;
export function wrap(s: string, size: number, max: number, bold = false): string[] {
  const out: string[] = [];
  for (const para of s.split('\n')) {
    let line = '';
    for (const w of para.split(' ')) { const next = line ? `${line} ${w}` : w; if (line && width(next, size, bold) > max) { out.push(line); line = w; } else line = next; }
    out.push(line);
  }
  return out;
}
const encode = (s: string): string => codes(s).map((c) => (c === 40 || c === 41 || c === 92 ? `\\${String.fromCharCode(c)}` : c > 126 ? `\\${c.toString(8).padStart(3, '0')}` : String.fromCharCode(c))).join('');

/** The size and colours of a JPEG, or null when it isn't one that can go in a document. */
export function jpeg(b: Buffer): { w: number; h: number; parts: number } | null {
  if (b.length < 4 || b.readUInt16BE(0) !== 0xffd8) return null;
  for (let i = 2; i + 9 < b.length && b[i] === 0xff; i += 2 + b.readUInt16BE(i + 2)) {
    const m = b[i + 1];
    if (m >= 0xc0 && m <= 0xc2) { const parts = b[i + 9]; return parts === 1 || parts === 3 ? { w: b.readUInt16BE(i + 7), h: b.readUInt16BE(i + 5), parts } : null; }
  }
  return null;
}

/** Draws the pages. Helvetica is built into every reader. Arial, which some official forms must use, comes from the reader's own computer. */
export function pdf(pages: Mark[][], title: string, look: { arial?: boolean; picture?: Buffer | null } = {}): Buffer {
  const objects: string[] = [], add = (body: string) => objects.push(body), shot = look.picture ? jpeg(look.picture) : null, n = (v: number) => +v.toFixed(2);
  // What comes after the pages: how Arial is described, and then the picture.
  const after = 5 + pages.length * 2, picture = shot ? after + (look.arial ? 2 : 0) : 0;
  const kids = pages.map((_, i) => `${5 + i * 2} 0 R`).join(' ');
  add('<< /Type /Catalog /Pages 2 0 R >>');
  add(`<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`);
  for (const bold of [0, 1]) add(look.arial ? `<< /Type /Font /Subtype /TrueType /BaseFont /${bold ? 'Arial-BoldMT' : 'ArialMT'} /Encoding /WinAnsiEncoding /FirstChar 32 /LastChar 255 /Widths [${WIDE[bold].join(' ')}] /FontDescriptor ${after + bold} 0 R >>` : `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica${bold ? '-Bold' : ''} /Encoding /WinAnsiEncoding >>`);
  pages.forEach((marks, i) => {
    const s = marks.map((m) => {
      if (m.picture) return picture ? `q ${n(m.picture[0])} 0 0 ${n(m.picture[1])} ${n(m.x)} ${n(PAGE.h - m.y - m.picture[1])} cm /P1 Do Q` : '';
      if (m.fill) return `${m.fill.map((v) => v.toFixed(3)).join(' ')} rg ${n(m.x)} ${n(PAGE.h - m.y - (m.h ?? 0))} ${n(m.rule ?? 0)} ${n(m.h ?? 0)} re f 0 g`;
      const pen = `${m.ink ?? 0.75} G ${m.pen ?? 0.6} w`;
      if (m.box) return `${pen} ${n(m.x)} ${n(PAGE.h - m.y - m.box[1])} ${n(m.box[0])} ${n(m.box[1])} re S`;
      if (m.rule || m.down) return `${pen} ${n(m.x)} ${n(PAGE.h - m.y)} m ${n(m.x + (m.rule ?? 0))} ${n(PAGE.h - m.y - (m.down ?? 0))} l S`;
      const size = m.size ?? 10, long = m.right || m.mid ? width(m.text ?? '', size, m.bold) : 0, shade = m.white ? '1' : m.grey ? '0.35' : '0';
      // Drawn as a shape, since not every computer has a typeface with a star in it.
      if (m.star) { const r = size * 0.43, x = m.x + r, y = PAGE.h - m.y + r * 0.8; return `${shade} g ${Array.from({ length: 10 }, (_, i) => { const at = Math.PI * (0.5 + i / 5), d = i % 2 ? r * 0.382 : r; return `${n(x + d * Math.cos(at))} ${n(y + d * Math.sin(at))} ${i ? 'l' : 'm'}`; }).join(' ')} h f 0 g`; }
      const gap = m.track ? `${((m.track * size) / 1000).toFixed(4)} Tc ` : '';
      return `BT ${shade} g /F${m.bold ? 2 : 1} ${size} Tf ${gap}${(m.x - (m.mid ? long / 2 : long)).toFixed(2)} ${(PAGE.h - m.y).toFixed(2)} Td (${encode(m.text ?? '')}) Tj${gap ? ' 0 Tc' : ''} ET`;
    }).filter(Boolean).join('\n');
    add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE.w} ${PAGE.h}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >>${picture ? ` /XObject << /P1 ${picture} 0 R >>` : ''} >> /Contents ${6 + i * 2} 0 R >>`);
    add(`<< /Length ${s.length} >>\nstream\n${s}\nendstream`);
  });
  if (look.arial) for (const bold of [0, 1]) add(`<< /Type /FontDescriptor /FontName /${bold ? 'Arial-BoldMT' : 'ArialMT'} /FontFamily (Arial) /FontWeight ${bold ? 700 : 400} /Flags 32 /FontBBox [-665 -325 2000 1040] /ItalicAngle 0 /Ascent 905 /Descent -212 /CapHeight 716 /StemV ${bold ? 138 : 80} >>`);
  if (shot) add(`<< /Type /XObject /Subtype /Image /Width ${shot.w} /Height ${shot.h} /ColorSpace /${shot.parts === 1 ? 'DeviceGray' : 'DeviceRGB'} /BitsPerComponent 8 /Filter /DCTDecode /Length ${look.picture!.length} >>\nstream\n${look.picture!.toString('latin1')}\nendstream`);
  add(`<< /Title (${encode(title)}) /Producer (NewBooks) >>`);
  let out = '%PDF-1.4\n';
  const at = objects.map((o, i) => { const p = out.length; out += `${i + 1} 0 obj\n${o}\nendobj\n`; return p; });
  const x = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${at.map((a) => `${String(a).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info ${objects.length} 0 R >>\nstartxref\n${x}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

export interface Paper {
  title: string; from: { name: string; lines: string[] }; to: { name: string; lines: string[] }; meta: [string, string][];
  columns: { label: string; w: number; right?: boolean }[]; rows: string[][]; totals: [string, string][]; notes?: string[]; tint?: [number, number, number];
}
/** One layout for invoices, orders and remittances. Long documents run on to further pages. */
export function paper(p: Paper): Buffer {
  const L = 48, R = PAGE.w - 48;
  const pages: Mark[][] = [[]];
  let y = 0;
  const put = (m: Mark) => pages[pages.length - 1].push(m);
  put({ x: 0, y: 0, rule: PAGE.w, h: 14, fill: p.tint ?? [0.812, 0.89, 0.969] });
  put({ x: L, y: 62, text: p.from.name, size: 15, bold: true });
  p.from.lines.forEach((t, i) => put({ x: L, y: 78 + i * 13, text: t, size: 9, grey: true }));
  put({ x: R, y: 62, text: p.title, size: 15, bold: true, right: true });
  p.meta.forEach(([k, v], i) => put({ x: R, y: 80 + i * 14, text: `${k} ${v}`, size: 9.5, right: true }));
  y = Math.max(78 + p.from.lines.length * 13, 80 + p.meta.length * 14) + 26;
  put({ x: L, y, text: p.to.name, size: 11, bold: true });
  p.to.lines.forEach((t, i) => put({ x: L, y: y + 14 + i * 13, text: t, size: 9.5 }));
  y += 14 + p.to.lines.length * 13 + 22;
  const head = () => {
    let x = L;
    for (const c of p.columns) { put({ x: c.right ? x + c.w : x, y, text: c.label, size: 9, right: c.right, grey: true }); x += c.w; }
    y += 7; put({ x: L, y, rule: R - L }); y += 15;
  };
  head();
  for (const r of p.rows) {
    const cells = r.map((t, i) => (p.columns[i].right ? [t] : wrap(t, 9.5, p.columns[i].w - 10)));
    const h = Math.max(...cells.map((c) => c.length)) * 12.5 + 5;
    if (y + h > PAGE.h - 70) { pages.push([]); y = 60; head(); }
    let x = L;
    cells.forEach((c, i) => { const col = p.columns[i]; c.forEach((t, k) => put({ x: col.right ? x + col.w : x, y: y + k * 12.5, text: t, size: 9.5, right: col.right })); x += col.w; });
    y += h;
  }
  if (y + p.totals.length * 16 + 30 > PAGE.h - 50) { pages.push([]); y = 60; }
  put({ x: L, y, rule: R - L }); y += 17;
  p.totals.forEach(([k, v], i) => { const last = i === p.totals.length - 1; put({ x: R - 90, y, text: k, size: last ? 11 : 9.5, bold: last, right: true }); put({ x: R, y, text: v, size: last ? 11 : 9.5, bold: last, right: true }); y += last ? 24 : 15; });
  for (const n of p.notes ?? []) for (const t of wrap(n, 9.5, R - L)) { if (y > PAGE.h - 50) { pages.push([]); y = 60; } put({ x: L, y, text: t, size: 9.5 }); y += 13.5; }
  return pdf(pages, `${p.title} ${p.from.name}`);
}
