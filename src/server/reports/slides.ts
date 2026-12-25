import PptxGenJS from 'pptxgenjs';
import type { Ctx } from '../context';
import { Pack, Point, Section, basis } from './pack';
import { run, sheet } from './index';
import type { Result, Value } from './types';
import { isDay, showDate } from '@/lib/dates';
import { Sheet, xlsx } from '@/lib/xlsx';
import { money, sum } from '@/lib/money';
import { full } from '@/lib/words';

const INK = '16233A', SOFT = '56637A', LINE = 'D5DBE3', BLUE = '257DE0', ORANGE = 'F47230', MUTED = '7D8A9C', GOOD = '008A17', BAD = 'B3202E', FONT = 'Arial';
/** The colours of a set of carbonless forms, in the order a purchase goes through them. */
const SLIPS = ['FFFFFF', 'CFE3F7', 'FBD3DA', 'FFF3A8', 'D3EBD0'];
const W = 13.333, LEFT = 0.6, WIDE = W - LEFT * 2;

type Slide = PptxGenJS.Slide;
type Cell = PptxGenJS.TableCell;

/** An editable PowerPoint file: real charts and tables, not pictures, so a figure can be checked or reworded. */
export async function asPowerPoint(p: Pack, origin?: string): Promise<Buffer> {
  // The package is CommonJS, so its class can arrive wrapped, depending on who loads it.
  const Deck = ((PptxGenJS as unknown as { default?: typeof PptxGenJS }).default ?? PptxGenJS) as typeof PptxGenJS;
  const d = new Deck();
  // The library escapes every text except this one. Left alone, an ampersand in a company name makes a deck PowerPoint can't open.
  d.company = p.organisation.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  d.layout = 'LAYOUT_WIDE'; d.title = p.name; d.author = p.organisation; d.subject = p.period.name;
  d.theme = { headFontFace: FONT, bodyFontFace: FONT };
  const url = (href?: string | null) => (origin && href?.startsWith('/') ? origin + href : null);

  const cover = d.addSlide();
  SLIPS.forEach((color, i) => cover.addShape('rect', { x: 8.15 + i * 0.42, y: 1.55 + i * 0.3, w: 3, h: 4, rotate: -8 + i * 4, fill: { color }, line: { color: 'B9C3D0', width: 0.75 } }));
  cover.addText(p.organisation, { x: LEFT, y: 2.35, w: 6.9, h: 0.5, fontFace: FONT, fontSize: 18, color: SOFT, margin: 0 });
  cover.addText('Management accounts', { x: LEFT, y: 2.85, w: 6.9, h: 0.8, fontFace: FONT, fontSize: 38, bold: true, color: INK, margin: 0 });
  cover.addText(p.period.name, { x: LEFT, y: 3.65, w: 6.9, h: 0.6, fontFace: FONT, fontSize: 26, color: INK, margin: 0 });
  if (p.draft) cover.addText(p.draft, { x: LEFT, y: 4.6, w: 6.2, h: 0.8, fontFace: FONT, fontSize: 13, color: BAD, margin: 0, valign: 'top' });
  cover.addNotes('Prepared in NewBooks. Commentary is drafted from the figures by fixed rules. Notes marked with a name were written by that person.');

  let n = 1;
  for (const s of p.sections) {
    const parts = s.table ? split(s.table) : [undefined];
    const visual = !!s.chart, first = d.addSlide(); n++;
    head(first, s.headline); foot(first, p, s, n, url(s.more?.href));
    // The words and the chart lead. A table that needs the room gets slides of its own.
    const tableHere = !visual && parts[0];
    if (s.id === 'summary') figures(first, p);
    const top = s.id === 'summary' ? 3.15 : 1.5;
    const words = [...s.points, ...(s.note ? [{ text: `${s.noteBy ? `${s.noteBy}: ` : ''}${s.note}` } as Point] : [])];
    if (visual) {
      const side = words.length > 0;
      chart(d, first, s, { x: LEFT, y: 1.4, w: side ? 7.6 : WIDE, h: 5.2 });
      if (side) points(first, words, { x: 8.55, y: 1.75, w: 4.2, h: 4.7 });
    } else if (words.length) points(first, words, { x: LEFT, y: top, w: s.id === 'summary' ? 11.2 : WIDE, h: tableHere ? 0.45 * words.length : 6.5 - top }, 16);
    if (tableHere) table(first, parts[0]!, words.length ? top + 0.45 * words.length + 0.2 : 1.5);
    // Links sit in the notes, so whoever presents can open the records behind a line without the slide being full of underlines.
    first.addNotes([basis(s), ...(s.more ? [`${s.more.label}: ${url(s.more.href) ?? 'in NewBooks'}`] : []), ...s.points.filter((x) => url(x.href)).map((x) => `${x.lead ? `${x.lead}. ` : ''}${x.text} ${url(x.href)}`)].join('\n'));
    for (const t of tableHere ? parts.slice(1) : visual ? parts : []) {
      if (!t) continue;
      const more = d.addSlide(); n++;
      head(more, `${s.title}: ${s.chart ? 'the detail' : 'continued'}`); foot(more, p, s, n, url(s.more?.href)); table(more, t, 1.4);
      more.addNotes(basis(s));
    }
  }
  return (await d.write({ outputType: 'nodebuffer' })) as Buffer;
}

function head(s: Slide, text: string) {
  s.background = { color: 'FFFFFF' };
  s.addText(text, { x: LEFT, y: 0.4, w: WIDE, h: 0.85, fontFace: FONT, fontSize: 24, bold: true, color: INK, margin: 0, valign: 'top', fit: 'shrink' });
}
function foot(s: Slide, p: Pack, sec: Section, n: number, url: string | null) {
  s.addText(`${p.organisation}, ${p.period.name}. ${sec.title}${p.draft ? '. Draft' : ''}`, { x: LEFT, y: 7.0, w: 8, h: 0.3, fontFace: FONT, fontSize: 10, color: SOFT, margin: 0 });
  if (url) s.addText([{ text: 'See the transactions in NewBooks', options: { hyperlink: { url } } }], { x: 8.7, y: 7.0, w: 3.2, h: 0.3, fontFace: FONT, fontSize: 10, color: SOFT, align: 'right', margin: 0 });
  s.addText(String(n), { x: W - LEFT - 1, y: 7.0, w: 1, h: 0.3, fontFace: FONT, fontSize: 10, color: SOFT, align: 'right', margin: 0 });
}
function figures(s: Slide, p: Pack) {
  const w = WIDE / p.figures.length;
  p.figures.forEach((f, i) => {
    const x = LEFT + i * w, tone = f.tone === 'bad' ? BAD : f.tone === 'good' ? GOOD : SOFT;
    s.addText([{ text: f.label, options: { fontSize: 12, color: SOFT, breakLine: true } }, { text: money(f.value, { round: true }), options: { fontSize: 26, bold: true, color: INK, breakLine: true } }, { text: f.says, options: { fontSize: 12, color: tone } }], { x, y: 1.45, w: w - 0.25, h: 1.35, fontFace: FONT, margin: 0, valign: 'top' });
  });
  s.addShape('line', { x: LEFT, y: 2.92, w: WIDE, h: 0, line: { color: LINE, width: 0.75 } });
}
function points(s: Slide, ps: Point[], at: { x: number; y: number; w: number; h: number }, fontSize = 14) {
  s.addText(ps.flatMap((p, i) => { const end = { breakLine: i < ps.length - 1, paraSpaceAfter: 9, color: INK }; return [...(p.lead ? [{ text: `${p.lead}. `, options: { bold: true, color: INK } }] : []), { text: p.text, options: end }]; }), { ...at, fontFace: FONT, fontSize, color: INK, margin: 0, valign: 'top', fit: 'shrink' });
}
const pounds = (v: number) => Math.round(v) / 100;
/** 1, 2 or 5 times a power of ten, giving four to six gridlines. */
export const niceStep = (range: number): number => { const raw = (range || 1) / 5, p = 10 ** Math.floor(Math.log10(raw)), f = raw / p; return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p; };
function chart(d: PptxGenJS, s: Slide, sec: Section, at: { x: number; y: number; w: number; h: number }) {
  const c = sec.chart!, few = c.series.length === 1, all = c.series.flatMap((x) => x.values.map(pounds)), low = Math.min(0, ...all), high = Math.max(0, ...all), step = niceStep(high - low);
  // Bars always start from zero, because a cut-off axis makes a small difference look like a large one.
  const axis = { valAxisMinVal: Math.floor(low / step) * step, valAxisMaxVal: Math.ceil(high / step) * step, valAxisMajorUnit: step };
  const colours = c.series.map((x, i) => (x.muted ? MUTED : [BLUE, ORANGE][i % 2]));
  const base: PptxGenJS.IChartOpts = {
    ...at, ...axis, showTitle: true, title: c.title, titleFontFace: FONT, titleFontSize: 13, titleColor: SOFT, showLegend: !few, legendPos: 't', legendFontFace: FONT, legendFontSize: 11, legendColor: INK,
    catAxisLabelFontFace: FONT, catAxisLabelFontSize: 11, catAxisLabelColor: INK, valAxisLabelFontFace: FONT, valAxisLabelFontSize: 10, valAxisLabelColor: SOFT, valAxisLabelFormatCode: '£#,##0;-£#,##0', valGridLine: { style: 'solid', color: 'E6EAEF', size: 0.5 }, catGridLine: { style: 'none' },
    valAxisLineShow: false, chartColors: colours, catAxisLabelPos: 'low',
  };
  if (c.kind === 'line') { s.addChart('line', c.series.map((x) => ({ name: x.name, labels: c.labels, values: x.values.map(pounds) })), { ...base, lineSize: 2.25, lineDataSymbol: 'none', catAxisLabelFontSize: 10 }); return; }
  if (c.kind === 'bars') {
    // Horizontal bars read from the bottom up in PowerPoint, so the order is turned round to put the largest first.
    const labels = [...c.labels].reverse(), v = [...c.series[0].values].reverse().map(pounds);
    const series = c.signed ? [{ name: 'Better for the result', labels, values: v.map((x) => (x > 0 ? x : 0)) }, { name: 'Worse for the result', labels, values: v.map((x) => (x < 0 ? x : 0)) }] : [{ name: c.series[0].name, labels, values: v }];
    s.addChart('bar', series, { ...base, barDir: 'bar', barGrouping: c.signed ? 'stacked' : 'clustered', barGapWidthPct: 70, showLegend: !!c.signed, chartColors: c.signed ? [BLUE, ORANGE] : [BLUE], showValue: !c.signed, dataLabelFormatCode: '£#,##0;-£#,##0;;', dataLabelFontFace: FONT, dataLabelFontSize: 11, dataLabelColor: INK, dataLabelPosition: 'outEnd' });
    return;
  }
  s.addChart('bar', c.series.map((x) => ({ name: x.name, labels: c.labels, values: x.values.map(pounds) })), { ...base, barDir: 'col', barGrouping: 'clustered', barGapWidthPct: 60, barOverlapPct: -8 });
}

const shown = (v: Value | undefined, kind?: string): string => {
  if (v === null || v === undefined || v === '') return '';
  if (kind === 'money') { const t = money(Math.abs(v as number), { symbol: false, round: true }); return v === 0 || t === '0' ? '0' : (v as number) < 0 ? `(${t})` : t; }
  return kind === 'date' && isDay(v) ? showDate(v) : kind === 'pct' ? `${Number(v).toFixed(1)}%` : String(v);
};
interface Part { r: Result; rows: Result['rows']; last: boolean; size: number }
const NUM = 1.35, isText = (k?: string) => !k || k === 'text';
const textWidth = (r: Result) => { const n = r.cols.filter((c) => isText(c.kind)).length; return (WIDE - NUM * (r.cols.length - n)) / n; };
/** How tall a row comes out, in inches, from the longest cell that has to wrap. */
const tall = (r: Result, x: Result['rows'][number], size: number) => { const per = Math.floor(textWidth(r) / (size * 0.0074)); return Math.max(1, ...r.cols.filter((c) => isText(c.kind)).map((c) => Math.ceil(String(x.cells[c.key] ?? '').length / per))) * size * 0.0167 + 0.1; };
/** Fills each slide without running off the bottom, uses bigger type when there is room, and keeps an account with its reasons. */
function split(r: Result): Part[] {
  const room = 5, size = [15, 13.5, 12].find((s) => sum(r.rows, (x) => tall(r, x, s)) + 0.7 < room) ?? 12;
  const groups: Result['rows'][] = [], grouped = r.rows[0]?.style === 'sub';
  for (const x of r.rows) { if (!groups.length || !grouped || x.style === 'sub') groups.push([x]); else groups.at(-1)!.push(x); }
  const out: Part[] = [];
  let rows: Result['rows'] = [], used = 0;
  for (const g of groups) {
    const h = sum(g, (x) => tall(r, x, size));
    if (rows.length && used + h > room) { out.push({ r, rows, last: false, size }); rows = []; used = 0; }
    rows.push(...g); used += h;
  }
  out.push({ r, rows, last: true, size });
  return out;
}
function table(s: Slide, t: Part, y: number) {
  const { cols } = t.r, wide = textWidth(t.r);
  const right = (k?: string) => !isText(k) && k !== 'date';
  const line = (type: 'solid' | 'none', color = LINE, pt = 0.5) => ({ type, color, pt });
  const cell = (text: string, k: string | undefined, o: Partial<PptxGenJS.TableCellProps> = {}): Cell => ({ text, options: { align: right(k) ? 'right' : 'left', valign: 'top', color: INK, border: [line('none'), line('none'), line('solid'), line('none')], ...o } as PptxGenJS.TableCellProps });
  const body: Cell[][] = [cols.map((c) => cell(c.label, c.kind, { color: SOFT, valign: 'bottom', border: [line('none'), line('none'), line('solid', '8793A5', 1), line('none')] }))];
  for (const r of t.rows) body.push(cols.map((c) => cell(shown(r.cells[c.key], c.kind), c.kind, { bold: r.style === 'total' || r.style === 'sub' })));
  if (t.last && t.r.total) body.push(cols.map((c) => cell(shown(t.r.total![c.key], c.kind), c.kind, { bold: true, border: [line('solid', '8793A5', 1), line('none'), line('none'), line('none')] })));
  s.addTable(body, { x: LEFT, y, w: WIDE, colW: cols.map((c) => (isText(c.kind) ? wide : NUM)), fontFace: FONT, fontSize: t.size, margin: [0.05, 0.08, 0.05, 0.04], autoPage: false });
  if (t.last && t.r.notes?.length) s.addText(t.r.notes.join(' '), { x: LEFT, y: 6.62, w: WIDE, h: 0.3, fontFace: FONT, fontSize: 10, color: SOFT, margin: 0 });
}

/** The statements and schedules behind the pack, one sheet each, for anyone who wants to work with the numbers. */
export async function asWorkbook(ctx: Ctx, p: Pack): Promise<Buffer> {
  const q = { from: p.period.start_date, to: p.period.end_date, at: p.period.end_date }, out: Sheet[] = [];
  for (const id of ['profit-and-loss', 'balance-sheet', 'trial-balance', 'budget-variance', 'aged-debtors', 'aged-creditors', ...(p.latest ? ['cash-forecast', 'year-end-outlook', 'contracts-to-reconsider'] : []), 'fund-statement', 'work-removed']) {
    // A schedule from a part of NewBooks this organisation has switched off is simply left out.
    const r = await run(ctx, id, q).catch(() => null);
    if (r) out.push(sheet(ctx, r.report, r.params, r.result));
  }
  return xlsx([words(p), ...out]);
}
/** What the pack says, with the notes people added, so the workbook tells the same story as the presentation. */
const words = (p: Pack): Sheet => ({
  name: 'Commentary', title: p.name, about: [p.organisation, ...(p.draft ? [p.draft] : [])], cols: [{ label: 'Part', width: 26, wrap: true }, { label: 'What it says', width: 110, wrap: true }, { label: 'From', width: 20, wrap: true }],
  rows: p.sections.flatMap((s) => [{ cells: [s.title, full(s.headline), 'NewBooks'], bold: true }, ...s.points.map((x) => ({ cells: ['', `${x.lead ? `${x.lead}. ` : ''}${x.text}`, 'NewBooks'] })), ...(s.note ? [{ cells: ['', s.note, s.noteBy ?? ''] }] : [])]),
});
