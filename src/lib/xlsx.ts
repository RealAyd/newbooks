import { zip } from './zip';

export interface SheetCol { label: string; kind?: 'text' | 'money' | 'number' | 'percent' | 'date'; width?: number; /** Long text goes on to more lines instead of running off the side. */ wrap?: boolean }
export type Cell = string | number | null;
export interface Sheet { name: string; title: string; about: string[]; cols: SheetCol[]; rows: { cells: Cell[]; bold?: boolean }[] }

const esc = (s: string) => s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const letter = (i: number): string => (i >= 26 ? letter(Math.floor(i / 26) - 1) : '') + String.fromCharCode(65 + (i % 26));
/** Excel counts days from 30 December 1899. */
const serial = (d: string) => Math.round((Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) - Date.UTC(1899, 11, 30)) / 86_400_000);
const STYLE = { text: 0, money: 1, number: 2, percent: 3, date: 4 } as const;

/** A small real workbook: amounts are numbers, dates are dates, and the headings stay put when it scrolls. */
export function xlsx(sheets: Sheet[]): Buffer {
  const used = new Set<string>();
  const names = sheets.map((s) => { const base = s.name.replace(/[[\]:*?/\\]/g, ' ').trim().slice(0, 28) || 'Sheet'; let n = base; for (let i = 2; used.has(n.toLowerCase()); i++) n = `${base.slice(0, 26)} ${i}`; used.add(n.toLowerCase()); return n; });
  const body = sheets.map((s) => {
    const text = (ref: string, v: string, style: number) => `<c r="${ref}" t="inlineStr" s="${style}"><is><t xml:space="preserve">${esc(v)}</t></is></c>`;
    const rows: string[] = [`<row r="1">${text('A1', s.title, 10)}</row>`, ...s.about.map((a, i) => `<row r="${i + 2}">${text(`A${i + 2}`, a, 0)}</row>`)];
    const head = s.about.length + 3;
    rows.push(`<row r="${head}">${s.cols.map((c, i) => text(`${letter(i)}${head}`, c.label, c.kind && c.kind !== 'text' ? 12 : 11)).join('')}</row>`);
    s.rows.forEach((r, k) => {
      const n = head + 1 + k;
      rows.push(`<row r="${n}">${r.cells.map((v, i) => {
        if (v === null || v === '') return '';
        const kind = s.cols[i].kind ?? 'text', ref = `${letter(i)}${n}`, style = STYLE[kind] + (r.bold ? 5 : 0);
        if (kind === 'date' && typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) return `<c r="${ref}" s="${style}"><v>${serial(v)}</v></c>`;
        if (typeof v === 'number' && kind !== 'text') return `<c r="${ref}" s="${style}"><v>${kind === 'money' || kind === 'percent' ? v / 100 : v}</v></c>`;
        return text(ref, String(v), (s.cols[i].wrap ? 13 : 0) + (r.bold ? (s.cols[i].wrap ? 1 : 5) : 0));
      }).join('')}</row>`);
    });
    const cols = s.cols.map((c, i) => `<col min="${i + 1}" max="${i + 1}" width="${c.width ?? (c.kind && c.kind !== 'text' ? 15 : 32)}" customWidth="1"/>`).join('');
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr><sheetViews><sheetView workbookViewId="0" showGridLines="0"><pane ySplit="${head}" topLeftCell="A${head + 1}" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${cols}</cols><sheetData>${rows.join('')}</sheetData><pageMargins left="0.5" right="0.5" top="0.6" bottom="0.6" header="0.3" footer="0.3"/><pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="0"/></worksheet>`;
  });
  const xf = (fmt: number, font: number, extra = '') => `<xf numFmtId="${fmt}" fontId="${font}" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1"${extra ? ' applyAlignment="1"' : ''}>${extra}</xf>`;
  const fmts = [0, 164, 165, 166, 167], right = '<alignment horizontal="right"/>', wrap = '<alignment vertical="top" wrapText="1"/>';
  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="4"><numFmt numFmtId="164" formatCode="#,##0.00;(#,##0.00);&quot;-&quot;"/><numFmt numFmtId="165" formatCode="#,##0.##"/><numFmt numFmtId="166" formatCode="0.0%"/><numFmt numFmtId="167" formatCode="dd mmm yyyy"/></numFmts><fonts count="3"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="14"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="15">${fmts.map((f) => xf(f, 0)).join('')}${fmts.map((f) => xf(f, 1)).join('')}${xf(0, 2)}${xf(0, 1)}${xf(0, 1, right)}${xf(0, 0, wrap)}${xf(0, 1, wrap)}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
  const file = (name: string, s: string) => ({ name, data: Buffer.from(s, 'utf8') });
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships', pk = 'http://schemas.openxmlformats.org/package/2006', main = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
  return zip([
    file('[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="${pk}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${main}.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="${main}.styles+xml"/>${body.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="${main}.worksheet+xml"/>`).join('')}</Types>`),
    file('_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${pk}/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`),
    file('xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${rel}"><sheets>${names.map((n, i) => `<sheet name="${esc(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`),
    file('xl/_rels/workbook.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${pk}/relationships">${body.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${rel}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${body.length + 1}" Type="${rel}/styles" Target="styles.xml"/></Relationships>`),
    file('xl/styles.xml', styles), ...body.map((b, i) => file(`xl/worksheets/sheet${i + 1}.xml`, b)),
  ]);
}
