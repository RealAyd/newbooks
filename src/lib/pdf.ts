/** A small PDF writer for business documents: A4, Helvetica, text and rules. Positions are in points from the top left. */
export interface Mark { x: number; y: number; text?: string; size?: number; bold?: boolean; right?: boolean; grey?: boolean; rule?: number; fill?: [number, number, number]; h?: number }
export const PAGE = { w: 595, h: 842 };

// Helvetica advance widths for characters 32 to 126, in thousandths of the font size.
const W = [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584];
export const width = (s: string, size: number): number => ([...s].reduce((a, c) => a + (W[c.charCodeAt(0) - 32] ?? 556), 0) * size) / 1000;
export function wrap(s: string, size: number, max: number): string[] {
  const out: string[] = [];
  for (const para of s.split('\n')) {
    let line = '';
    for (const w of para.split(' ')) { const next = line ? `${line} ${w}` : w; if (line && width(next, size) > max) { out.push(line); line = w; } else line = next; }
    out.push(line);
  }
  return out;
}

const EXTRA: Record<string, number> = { '€': 0x80, '…': 0x85, '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, '•': 0x95, '–': 0x96, '—': 0x97 };
const encode = (s: string): string => [...s].map((ch) => {
  const c = EXTRA[ch] ?? ch.charCodeAt(0);
  if (ch === '(' || ch === ')' || ch === '\\') return `\\${ch}`;
  return c < 32 || c > 255 ? '?' : c > 126 ? `\\${c.toString(8).padStart(3, '0')}` : ch;
}).join('');

export function pdf(pages: Mark[][], title: string): Buffer {
  const objects: string[] = [];
  const add = (body: string) => objects.push(body);
  const kids = pages.map((_, i) => `${5 + i * 2} 0 R`).join(' ');
  add('<< /Type /Catalog /Pages 2 0 R >>');
  add(`<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`);
  add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
  pages.forEach((marks, i) => {
    const s = marks.map((m) => {
      if (m.fill) return `${m.fill.map((v) => v.toFixed(3)).join(' ')} rg ${m.x} ${PAGE.h - m.y - (m.h ?? 0)} ${m.rule ?? 0} ${m.h ?? 0} re f 0 g`;
      if (m.rule) return `0.75 G 0.6 w ${m.x} ${PAGE.h - m.y} m ${m.x + m.rule} ${PAGE.h - m.y} l S`;
      const size = m.size ?? 10, x = m.right ? m.x - width(m.text ?? '', size) : m.x;
      return `BT ${m.grey ? '0.35' : '0'} g /F${m.bold ? 2 : 1} ${size} Tf ${x.toFixed(2)} ${(PAGE.h - m.y).toFixed(2)} Td (${encode(m.text ?? '')}) Tj ET`;
    }).join('\n');
    add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE.w} ${PAGE.h}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${6 + i * 2} 0 R >>`);
    add(`<< /Length ${s.length} >>\nstream\n${s}\nendstream`);
  });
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
