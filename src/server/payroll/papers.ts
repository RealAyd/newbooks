import { Mark, PAGE, width, wrap } from '@/lib/pdf';
import { money, sum } from '@/lib/money';

// The payslip, the P60 and letters to staff. These only draw. Everything on them is gathered in domain/pay-papers.ts.

const L = 48, R = PAGE.w - 48, GREEN: [number, number, number] = [0.827, 0.922, 0.816], GREY: [number, number, number] = [0.89, 0.906, 0.925], INK: [number, number, number] = [0.086, 0.137, 0.227];
/** £ is left off where the column says it. Less than nothing has a minus sign. */
const cash = (n: number): string => money(n, { symbol: false });

// Payslips ---------------------------------------------------------------------------------------

export interface PayLine { name: string; /** Under the name, such as hours at a rate. */ detail?: string | null; amount: number }
export interface Payslip {
  from: { name: string; lines: string[] }; to: { name: string; lines: string[] }; title: string; about: [string, string][]; facts: [string, string][];
  pay: PayLine[]; off: PayLine[]; gross: number; taken: number; net: number; paid: string; soFar: { title: string; rows: [string, number][] }; ours: [string, number][]; notes: string[];
}
/** One payslip on one page, unless there are more lines than a page holds. */
export function payslip(p: Payslip): Mark[][] {
  const pages: Mark[][] = [[]], MID = (L + R) / 2, half = MID - 14 - L, put = (m: Mark, page = pages.length - 1) => { while (pages.length <= page) pages.push([]); pages[page].push(m); };
  put({ x: 0, y: 0, rule: PAGE.w, h: 14, fill: GREEN });
  put({ x: L, y: 58, text: p.from.name, size: 14, bold: true });
  p.from.lines.forEach((t, i) => put({ x: L, y: 73 + i * 12, text: t, size: 9, grey: true }));
  put({ x: R, y: 58, text: p.title, size: 14, bold: true, right: true });
  p.about.forEach(([k, v], i) => put({ x: R, y: 75 + i * 13, text: `${k} ${v}`, size: 9.5, right: true }));
  const top = Math.max(73 + p.from.lines.length * 12, 75 + p.about.length * 13) + 16;
  put({ x: L, y: top, text: p.to.name, size: 11, bold: true });
  p.to.lines.forEach((t, i) => put({ x: L, y: top + 14 + i * 12.5, text: t, size: 9.5 }));
  // Tax code and the like, beside the address.
  p.facts.forEach(([k, v], i) => { put({ x: MID + 14, y: top + i * 13.5, text: k, size: 9, grey: true }); put({ x: R, y: top + i * 13.5, text: v, size: 9.5, right: true }); });
  const start = Math.max(top + 14 + p.to.lines.length * 12.5, top + p.facts.length * 13.5) + 20, FOOT = PAGE.h - 60;
  /** A list with its amounts, which goes on to another page when it has to. Gives back where it ended. */
  const list = (x: number, title: string, rows: PayLine[], from: number): { page: number; y: number } => {
    let page = 0, y = from;
    const head = (more: string) => { put({ x, y, text: `${title}${more}`, size: 9, grey: true }, page); put({ x: x + half, y, text: '£', size: 9, grey: true, right: true }, page); y += 7; put({ x, y, rule: half }, page); y += 15; };
    head('');
    for (const r of rows) {
      const name = wrap(r.name, 9.5, half - 74), small = r.detail ? wrap(r.detail, 8.5, half - 74) : [], h = name.length * 12 + small.length * 11 + 5;
      if (y + h > FOOT) { page++; y = 60; head(', continued'); }
      name.forEach((t, i) => put({ x, y: y + i * 12, text: t, size: 9.5 }, page));
      small.forEach((t, i) => put({ x, y: y + name.length * 12 - 1 + i * 11, text: t, size: 8.5, grey: true }, page));
      put({ x: x + half, y, text: cash(r.amount), size: 9.5, right: true }, page);
      y += h;
    }
    return { page, y };
  };
  const a = list(L, 'Pay', p.pay, start), b = list(MID + 14, 'Deductions', p.off, start), end = a.page > b.page || (a.page === b.page && a.y > b.y) ? a : b;
  let page = end.page, y = end.y;
  const room = (h: number) => { if (y + h > FOOT) { page++; y = 60; } };
  room(96);
  for (const [x, k, v] of [[L, 'Pay before deductions', p.gross], [MID + 14, 'Total deductions', p.taken]] as const) { put({ x, y, rule: half }, page); put({ x, y: y + 15, text: k, size: 9.5, bold: true }, page); put({ x: x + half, y: y + 15, text: cash(v), size: 9.5, bold: true, right: true }, page); }
  y += 30;
  put({ x: L, y, rule: R - L, h: 40, fill: GREEN }, page);
  put({ x: L + 12, y: y + 25, text: 'Net pay', size: 13, bold: true }, page);
  put({ x: L + 78, y: y + 25, text: p.paid, size: 9.5 }, page);
  put({ x: R - 12, y: y + 26, text: money(p.net), size: 16, bold: true, right: true }, page);
  y += 66;
  const rows = Math.max(p.soFar.rows.length, p.ours.length);
  room(rows * 13.5 + 24);
  for (const [x, title, list] of [[L, p.soFar.title, p.soFar.rows], [MID + 14, 'What your employer pays on top', p.ours]] as const) {
    if (!list.length) continue;
    put({ x, y, text: title, size: 9, grey: true }, page); put({ x, y: y + 7, rule: half }, page);
    list.forEach(([k, v], i) => { put({ x, y: y + 22 + i * 13.5, text: k, size: 9 }, page); put({ x: x + half, y: y + 22 + i * 13.5, text: cash(v), size: 9, right: true }, page); });
  }
  y += 22 + rows * 13.5 + 12;
  for (const n of p.notes) { const ls = wrap(n, 9, R - L); room(ls.length * 12 + 5); ls.forEach((t, i) => put({ x: L, y: y + i * 12, text: t, size: 9 }, page)); y += ls.length * 12 + 5; }
  return pages;
}

// P60 --------------------------------------------------------------------------------------------

export interface P60 {
  year: number; surname: string; forenames: string; nino: string | null; number: string; before: { pay: number; tax: number } | null; here: { pay: number; tax: number }; code: string; week1: 'W1' | 'M1' | null;
  ni: { letter: string; atLel: number; toPt: number; toUel: number; employee: number }[]; statutory: Record<'smp' | 'spp' | 'shpp' | 'sap' | 'spbp' | 'sncp', number>; student: number; postgrad: number;
  employer: string[]; office: string; reference: string; notes: string[]; /** Marked when the figures changed after one had been given. */ replacement: boolean; /** Their name and address, for one that is posted. HMRC allows it. */ to?: string[];
}
/**
 * The end of year certificate, on one sheet. HMRC lets software lay it out in its own way as long as the title, wording and figures in its
 * specification RD1 are all there. The wording is Crown copyright.
 */
export function p60(p: P60): Mark[] {
  const out: Mark[] = [], l = 36, r = PAGE.w - 36, c = 288, put = (...m: Mark[]) => { out.push(...m); };
  const say = (x: number, y: number, text: string, o: Partial<Mark> = {}) => put({ x, y, text, size: 8.5, ...o });
  const para = (x: number, y: number, w: number, text: string, o: Partial<Mark> = {}): number => { const ls = wrap(text, o.size ?? 8.5, w, o.bold); ls.forEach((t, i) => say(x, y + i * 10.5, t, o)); return y + ls.length * 10.5; };
  const bar = (x: number, y: number, to: number, text: string, more = '') => { put({ x, y, rule: to - x, h: 17, fill: GREY }); say(x + 6, y + 12, text, { size: 10, bold: true }); if (more) say(x + 6 + width(`${text} `, 10, true), y + 12, more); };
  const box = (x: number, y: number, w: number, text: string, o: { h?: number; right?: boolean; bold?: boolean; pen?: number; mid?: boolean } = {}) => { const h = o.h ?? 18; put({ x, y, box: [w, h], pen: o.pen ?? 0.6, ink: 0.3 }); if (text) say(o.right ? x + w - 6 : o.mid ? x + w / 2 : x + 6, y + h / 2 + 3.6, text, { size: 10, right: o.right, mid: o.mid, bold: o.bold }); };
  const pay = (n: number) => cash(n), tax = (n: number) => `${cash(Math.abs(n))}${n < 0 ? ' R' : ''}`;

  say(l, 52, 'P60 End of Year Certificate', { size: 16, bold: true });
  say(l, 74, 'Tax year to 5 April', { size: 12 }); box(l + 108, 60, 44, String(p.year), { h: 20, bold: true, mid: true });
  if (p.replacement) say(c - 18, 74, 'Replacement', { size: 12, bold: true, right: true });
  say(l, 95, 'This is a printed copy of an eP60', { size: 10, bold: true });
  const w = c - 18 - l;
  let y = para(l, 113, w, 'To the employee:', { size: 10, bold: true }) + 4;
  y = para(l, y, w, 'Please keep this certificate in a safe place as you will need it if you have to fill in a tax return. You also need it to make a claim for Universal Credit or Pension Credit.') + 5;
  y = para(l, y, w, 'It also helps you check that your employer is using the correct National Insurance number and deducting the right rate of National Insurance contributions.') + 5;
  y = para(l, y, w, 'By law you are required to tell HM Revenue and Customs about any income that is not fully taxed, even if you are not sent a tax return.', { bold: true }) + 5;
  y = para(l, y, w, 'HM Revenue and Customs') + 6;
  put({ x: l, y: y - 6, rule: w, h: 32, fill: INK });
  say(l + 8, y + 7, 'The figures marked', { white: true, bold: true }); put({ x: l + 8 + width('The figures marked ', 8.5, true), y: y + 7, star: true, size: 9, white: true }); say(l + 20 + width('The figures marked ', 8.5, true), y + 7, 'should be used', { white: true, bold: true });
  say(l + 8, y + 18, 'for your tax return, if you get one', { white: true, bold: true });

  bar(c, 38, r, 'Employee\'s details');
  say(c + 6, 74, 'Surname'); box(c + 92, 62, r - c - 92, p.surname);
  say(c + 6, 92, 'Forenames or initials'); box(c + 92, 80, r - c - 92, p.forenames);
  const mid = (c + r) / 2;
  say(c + 6, 112, 'National Insurance number'); box(c + 6, 117, mid - c - 12, p.nino?.replace(/(..)(?=.)/g, '$1 ') ?? '');
  say(mid + 2, 112, 'Works/payroll number'); box(mid + 2, 117, r - mid - 2, p.number);
  bar(c, 146, r, 'Pay and Income Tax details');
  const A = c + 84, B = c + 180, W = r - B;
  for (const [x, t] of [[A, 'Pay'], [B, 'Tax deducted']] as const) { say(x, 176, t, { bold: true }); say(x + W - 6, 176, '£', { right: true }); }
  const row = (at: number, label: string[], a: string, b: string, o: { pen?: number } = {}) => { label.forEach((t, i) => say(c + 6, at + (label.length > 1 ? 8 : 12) + i * 10, t)); box(A, at, W, a, { right: true, ...o }); box(B, at, W, b, { right: true, ...o }); };
  row(181, ['In previous', 'employments'], p.before ? pay(p.before.pay) : '', p.before ? tax(p.before.tax) : '');
  say(r, 208, 'if refund mark \'R\'', { size: 7.5, right: true });
  row(212, ['In this', 'employment'], pay(p.here.pay), tax(p.here.tax), { pen: 1.8 });
  put({ x: A - 13, y: 211, rule: 12, h: 20, fill: INK }, { x: A - 11.2, y: 224.4, star: true, size: 9, white: true });
  row(238, ['Total for year'], pay(p.here.pay + (p.before?.pay ?? 0)), tax(p.here.tax + (p.before?.tax ?? 0)));
  say(B - 12, 274, 'Final tax code', { right: true }); box(B, 262, W, [p.code, p.week1].filter(Boolean).join(' '));

  let at = Math.max(y + 40, 296);
  bar(l, at, r, 'National Insurance contributions in this employment');
  const cols = [{ x: l, w: 46, t: 'NIC table letter' }, { x: l + 56, w: 104, t: 'Earnings at the Lower Earnings Limit (LEL) (where earnings are equal to or exceed the LEL)' }, { x: l + 170, w: 104, t: 'Earnings above the LEL, up to and including the Primary Threshold (PT)' }, { x: l + 284, w: 104, t: 'Earnings above the PT, up to and including the Upper Earnings Limit (UEL)' }, { x: l + 398, w: 125, t: 'Employee\'s contributions due on all earnings above the PT' }];
  for (const [i, k] of cols.entries()) { wrap(k.t, 8, k.w).forEach((t, n) => say(k.x, at + 29 + n * 9.5, t, { size: 8 })); if (i) say(k.x + k.w - 6, at + 80, '£', { right: true }); }
  at += 84;
  for (let i = 0; i < Math.max(4, p.ni.length); i++, at += 18) { const n = p.ni[i]; box(cols[0].x, at, cols[0].w, n?.letter ?? '', { mid: true }); (['atLel', 'toPt', 'toUel', 'employee'] as const).forEach((k, j) => box(cols[j + 1].x, at, cols[j + 1].w, n ? cash(n[k]) : '', { right: true })); }
  at += 10;
  bar(l, at, r, 'Statutory payments', 'included in the pay \'In this employment\' figure above');
  at += 24;
  const third = (r - l) / 3, S: [keyof P60['statutory'], string][] = [['smp', 'Statutory Maternity Pay'], ['spp', 'Statutory Paternity Pay'], ['shpp', 'Statutory Shared Parental Pay'], ['sap', 'Statutory Adoption Pay'], ['spbp', 'Statutory Parental Bereavement Pay'], ['sncp', 'Statutory Neonatal Care Pay']];
  S.forEach(([k, name], i) => { const x = l + (i % 3) * third, t = at + Math.floor(i / 3) * 32, ls = wrap(name, 8, 80); ls.forEach((s, n) => say(x, t + 12 - (ls.length - 2) * 4 + n * 9, s, { size: 8 })); say(x + third - 14, t + 3, '£', { size: 7.5, right: true }); box(x + 86, t + 5, third - 94, p.statutory[k] ? cash(p.statutory[k]) : '', { right: true }); });
  at += 70;
  const half = (l + r) / 2 - 8, k = half + 16;
  bar(l, at, half, 'Other details');
  const loan = (t: number, name: string, n: number) => { say(l, t, name, { bold: true }); say(l, t + 10, 'in this employment (whole £s only)'); say(half - 6, t - 5, '£', { size: 7.5, right: true }); box(half - 84, t - 3, 84, n ? String(Math.floor(n / 100)) : '', { right: true }); };
  loan(at + 32, 'Student Loan deductions', p.student); loan(at + 60, 'Postgraduate Loan deductions', p.postgrad);
  say(l, at + 90, 'To employee', { bold: true });
  const to = (p.to ?? []).slice(0, 7);
  to.forEach((t, i) => say(l, at + 104 + i * 11, t, { size: 9 }));
  let note = at + 104 + (to.length ? to.length * 11 + 6 : 0);
  for (const t of p.notes) note = para(l, note, half - l, t, { size: 8 }) + 3;
  put({ x: k, y: at, rule: r - k, pen: 1.2, ink: 0.1 });
  say(k, at + 12, 'Your employer\'s full name and address', { bold: true }); say(k + width('Your employer\'s full name and address ', 8.5, true), at + 12, '(including postcode)', { size: 7.5 });
  p.employer.slice(0, 6).forEach((t, i) => say(k, at + 27 + i * 12, t, { size: 9.5 }));
  say(k, at + 108, 'Employer PAYE reference'); box(k + 110, at + 96, r - k - 110, `${p.office}/${p.reference}`);
  say(k, at + 132, 'Certificate by Employer/Paying Office', { size: 10, bold: true });
  const t = para(k, at + 144, r - k, 'This form shows your total pay for Income Tax purposes in this employment for the year.', { size: 8 });
  para(k, t + 2, r - k, 'Any overtime, bonus, commission etc, Statutory Sick Pay, Statutory Maternity Pay, Statutory Paternity Pay, Statutory Shared Parental Pay, Statutory Adoption Pay, Statutory Parental Bereavement Pay or Statutory Neonatal Care Pay is included.', { size: 8 });
  say(l, PAGE.h - 26, `P60(${p.year - 1} to ${p.year})(Substitute)(NewBooks)`, { size: 8 }); say(PAGE.w / 2, PAGE.h - 26, 'Do not destroy', { size: 10, bold: true, mid: true });
  return out;
}

// Letters ----------------------------------------------------------------------------------------

export interface Letter { from: { name: string; lines: string[] }; to: { name: string; lines: string[] }; date: string; subject: string; /** `#` starts a heading, and `-` a point in a list. */ body: string[]; sign: string[] }
/** On one page where a slightly smaller type makes it fit. Otherwise the last paragraph goes over with the signature, so that never sits on a page alone. */
export const letter = (p: Letter): Mark[][] => { const one = [1, 0.97, 0.94].map((k) => typed(p, k)).find((x) => x.length === 1); return one ?? typed(p, 1); };
function typed(p: Letter, k: number): Mark[][] {
  const pages: Mark[][] = [[]], put = (m: Mark) => pages.at(-1)!.push(m), W = R - L, foot = PAGE.h - (k < 1 ? 46 : 56);
  let y = 64;
  put({ x: R, y, text: p.from.name, size: 11, bold: true, right: true });
  p.from.lines.forEach((t, i) => put({ x: R, y: y + 14 + i * 12.5, text: t, size: 9.5, grey: true, right: true }));
  y = Math.max(128, y + 14 + p.from.lines.length * 12.5 + 14);
  [p.to.name, ...p.to.lines].forEach((t, i) => put({ x: L, y: y + i * 13.5, text: t, size: 10.5 }));
  y += (1 + p.to.lines.length) * 13.5 + 18;
  put({ x: L, y, text: p.date, size: 10.5 }); y += 26;
  const block = (text: string, o: { bold?: boolean; size?: number; indent?: number; after?: number; keep?: number } = {}) => {
    const size = (o.size ?? 10.5) * k, ls = wrap(text, size, W - (o.indent ?? 0), o.bold), step = size * 1.38;
    if (y + Math.min(ls.length, 3) * step + (o.keep ?? 0) * k > foot) { pages.push([]); y = 64; }
    ls.forEach((t, i) => { if (y > foot) { pages.push([]); y = 64; } if (o.indent && !i) put({ x: L + 4, y, text: '•', size }); put({ x: L + (o.indent ?? 0), y, text: t, size, bold: o.bold }); y += step; });
    y += (o.after ?? 7) * k;
  };
  block(`Dear ${p.to.name}`); block(p.subject, { bold: true, size: 12, after: 9 });
  p.body.forEach((t, i) => { if (p.body[i - 1]?.startsWith('- ') && !t.startsWith('- ')) y += 4; return t.startsWith('# ') ? ((y += 4), block(t.slice(2), { bold: true, after: 3, keep: 30 })) : t.startsWith('- ') ? block(t.slice(2), { indent: 16, after: 3 }) : block(t, { keep: i === p.body.length - 1 ? 6 + p.sign.length * 15 : 0 }); });
  y += 6; for (const t of p.sign) block(t, { after: 0 });
  return pages;
}
export const totalOf = (xs: PayLine[]): number => sum(xs, (x) => x.amount);
