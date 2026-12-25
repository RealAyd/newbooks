import { Mark, width, wrap } from '@/lib/pdf';
import type { Day } from '@/lib/dates';

// The P45 HMRC expects from payroll software: three A4 pages, in Arial and black, with every word and box where HMRC's own design has it.
// Positions are in millimetres from the top left, measured from "Design specification for P45(Online)", August 2026. Words are placed by
// their baseline. One spelling mistake in HMRC's drawing is put right. The words and layout are Crown copyright.
type Word = [x: number, y: number, text: string, size?: number, bold?: number];
type Box = [x: number, y: number, w: number, h: number];

const TOP_WORDS: Word[] = [
  [22, 41.56, 'Employer PAYE reference'], [116.5, 41.56, 'Student Loan deductions'], [17.55, 41.81, '1', 7, 1], [112.03, 41.81, '5', 7, 1], [22, 46.06, 'Office number     Reference number'],
  [124.9, 49.96, 'Student Loan deductions to continue'], [40.16, 54.1, '/', 18], [116.5, 58.56, 'Tax code at leaving date'], [112.03, 58.81, '6', 7, 1], [22, 63.06, 'Employee\'s National Insurance number'],
  [17.55, 63.31, '2', 7, 1], [116.5, 72.06, 'If week 1 or month 1 applies, enter \'X\' in the box below.'], [116.5, 79.56, 'Week 1/month 1'], [22, 80.06, 'Title - enter MR, MRS, MISS, MS or other title'], [17.55, 80.31, '3', 7, 1],
  [116.5, 88.06, 'Last entries on Payroll record/Deductions Working Sheet.'], [112.03, 88.31, '7', 7, 1], [116.5, 92.47, 'Complete only if tax code is cumulative', 8.5, 1], [171.9, 92.47, '. If there is an \'X\''], [22, 93.26, 'Surname or family name'],
  [116.5, 96.88, 'at box 6 there will be no entries here.'], [116.5, 104.56, 'Week number'], [150, 104.56, 'Month number'], [22, 105.96, 'First name(s)'], [116.5, 113.96, 'Total pay to date'],
  [187.45, 120.54, 'p', 10], [117.92, 120.9, '£', 11], [22, 122.56, 'Leaving date  DD MM YYYY'], [17.55, 122.81, '4', 7, 1], [116.5, 127.56, 'Total tax to date'],
  [187.45, 133.24, 'p', 10], [117.92, 133.6, '£', 11],
];
const TOP_BOXES: Box[] = [
  [116.5, 44.8, 5, 6], [22, 49.04, 16, 6], [44.5, 49.04, 54, 6], [116.5, 61.74, 43, 6], [22, 65.98, 76.5, 6], [142.38, 74.44, 5, 6], [22, 82.9, 76.5, 6], [22, 95.6, 76.5, 6], [136.45, 99.84, 10, 6],
  [172.1, 99.84, 10, 6], [22, 108.3, 76.5, 6], [116.5, 116.76, 5, 6], [122.35, 116.76, 62.58, 6], [185.93, 116.76, 5, 6], [22, 125.24, 10, 6], [35.5, 125.24, 10, 6], [49, 125.24, 20, 6], [116.5, 129.46, 5, 6],
  [122.35, 129.46, 62.58, 6], [185.93, 129.46, 5, 6],
];
const TOP_NUMBERS: [number, number][] = [
  [13.09, 38.96], [107.57, 38.96], [107.57, 55.96], [13.09, 60.46], [13.09, 77.46], [107.57, 85.46], [13.09, 119.96],
];
const A_WORDS: Word[] = [
  [21.99, 147.54, 'This employment pay and tax. If no entry here, the amounts'], [116.46, 147.54, 'Employee’s private address'], [17.55, 147.65, '8', 7, 1], [110.62, 147.65, '12', 7, 1],
  [21.99, 151.95, 'are those shown at box 7.'], [21.99, 157.24, 'Total pay in this employment'], [92.91, 162.82, 'p', 10], [23.41, 163.19, '£', 11],
  [21.99, 169.89, 'Total tax in this employment'], [116.46, 174.38, 'Postcode'], [92.91, 175.52, 'p', 10], [23.41, 175.88, '£', 11],
  [21.99, 184.48, 'Works number/Payroll number and Department or branch'], [17.55, 184.65, '9', 7, 1], [116.45, 188.21, 'I certify that the details entered in items 1 to 11 on'], [110.62, 188.46, '13', 7, 1],
  [21.99, 188.89, '(if any)'], [116.46, 192.62, 'this form are correct.'], [116.46, 197.03, 'Employer name and address'], [21.99, 210.75, 'Gender. Enter \'X\' in the appropriate box'],
  [16.17, 210.99, '10', 7, 1], [21.99, 218.74, 'Male'], [43.86, 218.74, 'Female'], [21.99, 228.24, 'Date of birth  DD MM YYYY'],
  [16.31, 228.49, '11', 7, 1], [116.46, 229.61, 'Postcode'], [116.46, 242.3, 'Date  DD MM YYYY'], [12.99, 254.2, 'To the employee', 10.5, 1],
  [107.44, 254.38, 'To the new employer', 10.5, 1], [12.99, 258.61, 'The P45 is in 3 parts. Please keep this part (Part 1A) safe.'], [107.44, 258.8, 'If your new employee gives you this Part 1A, please return it to'], [12.99, 263.02, 'Copies are not available. You might need the information in'],
  [107.44, 263.2, 'them. Check the information on Parts 2 and 3 of this form is correct'], [12.99, 267.43, 'Part 1A to fill in a tax return if you are sent one.'], [107.44, 267.61, 'and transfer the information onto the Payroll record/Deductions'], [107.44, 272.02, 'Working Sheet.'],
  [12.99, 272.64, 'Please read the notes in Part 2 that accompany Part 1A.'], [12.99, 277.05, 'The notes give some important information about what you'], [12.99, 281.46, 'should do next and what you should do with Parts 2 and 3 of'], [12.98, 285.87, 'this form.'],
];
const A_BOXES: Box[] = [
  [116.46, 151.27, 76.47, 17.99], [21.99, 159.04, 5, 6], [27.84, 159.04, 62.56, 6], [91.4, 159.04, 5, 6], [21.99, 171.74, 5, 6], [27.84, 171.74, 62.56, 6], [91.4, 171.74, 5, 6], [116.46, 175.98, 45.98, 6], [21.99, 191.13, 76.47, 12],
  [116.46, 200.28, 76.47, 23.99], [32.98, 214.06, 5, 6], [56.97, 214.06, 5, 6], [21.99, 230.97, 10, 6], [35.49, 230.97, 10, 6], [48.98, 230.97, 19.99, 6], [116.46, 230.97, 45.98, 6], [116.46, 243.67, 10, 6], [129.95, 243.67, 10, 6],
  [143.45, 243.67, 19.99, 6],
];
const A_NUMBERS: [number, number][] = [
  [13.08, 144.81], [107.53, 144.81], [13.08, 181.81], [107.53, 185.62], [13.08, 208.15], [13.08, 225.65],
];
const TWO_WORDS: Word[] = [
  [13, 148.14, 'To the employee', 10.5, 1], [13, 152.55, 'This form is important to you. Take good care of it'], [107.48, 153.04, 'Claiming Jobseeker\'s Allowance or', 9],
  [12.99, 156.96, 'and keep it safe. Copies are not available. Please keep'], [107.48, 157.45, 'Employment and Support Allowance (ESA)', 9], [12.99, 161.37, 'Parts 2 and 3 of the form together and do not alter them'],
  [107.48, 161.86, 'Take this form to your Jobcentre Plus office. They will pay you'], [12.98, 165.78, 'in any way.'], [107.48, 166.28, 'any tax refund you may be entitled to when your claim ends,'],
  [107.48, 170.69, 'or at 5 April if this is earlier.'], [13, 171.29, 'Going to a new job', 9], [13, 175.7, 'Give Parts 2 and 3 of this form to your new employer,'],
  [107.48, 176.2, 'Not working and not claiming Jobseeker\'s Allowance or', 9], [12.99, 180.11, 'or you will have tax deducted using the emergency'], [107.47, 180.6, 'Employment and Support Allowance (ESA)', 9],
  [13, 184.52, 'code and may pay too much tax. If you do not want'], [107.48, 185.02, 'If you have paid tax and wish to claim a refund fill in'], [12.99, 188.93, 'your new employer to know the details on this form,'],
  [107.48, 189.43, 'form P50, ‘Claiming tax back when you have stopped working’,'], [12.99, 193.34, 'send it to your HM Revenue and Customs (HMRC) office'], [107.47, 193.84, 'go to'],
  [114.73, 193.84, 'www.gov.uk/government/publications/income-tax-', 8.5, 1], [12.99, 197.75, 'immediately with a letter saying so and giving the'], [107.47, 198.25, 'claiming-tax-back-when-you-have-stopped-working-p50', 8.5, 1],
  [12.99, 202.16, 'name and address of your new employer. HMRC can'], [107.48, 203.75, 'Help', 10.5, 1], [12.99, 206.58, 'make special arrangements, but you may pay too'],
  [107.48, 208.17, 'If you need more help, go to'], [144.78, 208.17, 'www.gov.uk/topic/personal-tax', 8.5, 1], [12.98, 210.99, 'much tax for a while as a result of this.'],
  [107.48, 213.68, 'To the new employer', 10.5, 1], [13, 216.49, 'Going abroad', 9], [107.48, 218.09, 'Check this form, record the start date and report it to HMRC in the'],
  [13, 220.9, 'If you are going abroad or returning to a country'], [107.48, 222.5, 'first Full Payment Submission for your employee. Prepare a Payroll'], [12.99, 225.31, 'outside the UK fill in form P85, ‘Leaving the United Kingdom’, go to'],
  [107.48, 226.91, 'record/Deductions Working Sheet. Follow the instructions at'], [12.99, 229.72, 'www.gov.uk/government/publications/income-tax-leaving-the-', 8.5, 1], [107.48, 231.32, 'www.gov.uk/payroll-software', 8.5, 1],
  [12.99, 234.13, 'uk-getting-your-tax-right-p85', 8.5, 1], [13, 245.15, 'Becoming self-employed', 9], [13, 249.56, 'You must register with HMRC within 3 months of'],
  [13, 253.97, 'becoming self-employed or you could incur a penalty.'], [12.99, 258.38, 'To register as newly self-employed, go to'], [12.99, 262.8, 'www.gov.uk/topic/business-tax/self-employed', 8.5, 1],
];
const THREE_WORDS: Word[] = [
  [13, 144.19, 'To the new employer', 11, 1], [51.67, 144.19, 'You will need these details to complete your Full Payment Submission', 11], [22, 151.62, 'New employer PAYE reference'], [116.5, 151.62, 'Employee\'s private address'],
  [17.55, 151.87, '8', 7, 1], [110.66, 151.87, '15', 7, 1], [22, 156.32, 'Office number    Reference number'], [40.16, 164.16, '/', 18],
  [22, 170.22, 'Date new employment started  DD MM YYYY'], [17.55, 170.37, '9', 7, 1], [116.5, 177.92, 'Postcode'], [22, 185.62, 'Works number/Payroll number and Department or branch'],
  [16.18, 185.87, '10', 7, 1], [22, 190.03, '(if any)'], [116.5, 191.12, 'Gender. Enter \'X\' in the appropriate box'], [110.66, 191.37, '16', 7, 1],
  [116.5, 197.92, 'Male'], [138.5, 197.92, 'Female'], [116.5, 207.12, 'Date of birth  DD MM YYYY'], [110.66, 207.37, '17', 7, 1],
  [22, 211.62, 'Enter \'P\' here if employee will not be paid by you'], [16.32, 211.89, '11', 7, 1], [22, 216.03, 'between the date employment began and the'], [22, 220.44, 'next 5 April.'],
  [107.14, 222.77, 'Declaration', 10.5, 1], [22, 228.62, 'Enter tax code in use if different to the tax code at box 6.'], [16.18, 228.87, '12', 7, 1], [116.5, 231.12, 'I have prepared a Payroll record/Deductions Working'],
  [110.66, 231.37, '18', 7, 1], [116.5, 235.53, 'Sheet in accordance with the details above.'], [116.5, 239.94, 'Employer name and address'], [22, 242.12, 'If week 1 or month 1 applies, enter \'X\' in the box below.'],
  [22, 248.72, 'Week 1/month 1'], [22, 254.13, 'If the tax figure you are entering on Payroll'], [16.18, 254.37, '13', 7, 1], [21.99, 258.54, 'record/Deductions Working Sheet differs from box 7'],
  [21.99, 262.95, 'please enter the figure here.'], [116.5, 270.92, 'Postcode'], [92.95, 272.94, 'p', 10], [23.42, 273.3, '£', 11],
  [21.99, 283.63, 'New employee\'s job title or job description'], [116.5, 283.62, 'Date  DD MM YYYY'], [16.18, 283.87, '14', 7, 1],
];
const THREE_BOXES: Box[] = [
  [116.5, 155.54, 76.5, 18], [22, 159.1, 16, 6], [44.5, 159.1, 54, 6], [22, 171.8, 10, 6], [35.5, 171.8, 10, 6], [49, 171.8, 20, 6], [116.5, 180.26, 46, 6], [22, 191.2, 76.5, 12], [127.8, 192.96, 5, 6],
  [153, 192.96, 5, 6], [116.5, 209.9, 10, 6], [130, 209.9, 10, 6], [143.5, 209.9, 20, 6], [86.5, 214.14, 5, 6], [22, 231.06, 43, 6], [116.5, 242.69, 76.5, 24], [47.41, 243.76, 5, 6], [22, 269.16, 5, 6],
  [27.85, 269.16, 62.58, 6], [91.43, 269.16, 5, 6], [116.5, 273.4, 46, 6], [22, 286.1, 76.5, 6], [116.5, 286.1, 10, 6], [130, 286.1, 10, 6], [143.5, 286.1, 20, 6],
];
const THREE_NUMBERS: [number, number][] = [
  [13.09, 149.03], [107.57, 149.03], [13.09, 167.53], [13.09, 183.03], [107.57, 188.53], [107.57, 204.53], [13.09, 209.05], [13.09, 226.03], [107.57, 228.53],
  [13.09, 251.52], [13.09, 281.02],
];

const LEAVING: Word[] = [[117.11, 18.12, 'Details of employee leaving work', 14, 1]], ISSUE = 'HMRC 08/26';
const A_EDGE: Word[] = [[166.9, 11.77, 'P45 Part 1A', 14, 1], ...LEAVING, [158.76, 24.47, 'Copy for employee', 12], [12.99, 294.08, 'P45(Online) Part 1A', 8.5, 1], [179.73, 294.08, ISSUE]];
const TWO_EDGE: Word[] = [[170.52, 11.78, 'P45 Part 2', 14, 1], ...LEAVING, [151, 24.48, 'Copy for new employer', 12], [13, 294.18, 'P45(Online) Part 2', 8.5, 1], [179.79, 294.18, ISSUE]];
const THREE_EDGE: Word[] = [[170.52, 11.78, 'P45 Part 3', 14, 1], [143.08, 18.13, 'New employee details', 14, 1], [128.6, 24.48, 'For completion by new employer', 12, 1], [13, 35.29, 'Use capital letters when completing this form', 9], [13, 295.55, 'P45(Online) Part 3', 8.5, 1], [179.79, 295.55, ISSUE]];

export interface P45 {
  office: string; reference: string; nino: string | null; title: string | null; surname: string; forenames: string; left: Day; /** Whether loan deductions go on in the next job. */ loan: boolean;
  code: string; week1: boolean; /** Filled in only when the code is cumulative, and with any earlier job this tax year in it. */ toDate: { frequency: 'week' | 'month'; number: number; pay: number; tax: number } | null;
  /** Pay and tax in this job alone, when they aren't the figures to date. */ here: { pay: number; tax: number } | null;
  number: string; department: string | null; gender: 'F' | 'M' | null; born: Day; address: string[]; postcode: string | null; employer: string[]; employerPostcode: string | null; date: Day;
}

const MM = 595 / 210, mm = (n: number) => n * MM, THIN = 0.5, INK = 0;
/** HMRC sets its lettering slightly closer than Arial's own spacing. */
const words = (list: Word[]): Mark[] => list.map(([x, y, text, size = 8.5, bold]) => ({ x: mm(x), y: mm(y), text, size, bold: !!bold, track: size > 10 && size < 12 ? (bold ? -11 : 0) : -6 }));
const boxes = (list: Box[]): Mark[] => list.map(([x, y, w, h]) => ({ x: mm(x), y: mm(y), box: [mm(w), mm(h)], pen: 1, ink: INK }));
const numbered = (list: [number, number][]): Mark[] => list.map(([x, y]) => ({ x: mm(x), y: mm(y), box: [mm(6.82), mm(4.06)], pen: THIN, ink: INK }));
/** As much of a line as fits. HMRC's boxes take about 35 capitals, which is also the most it accepts in a name. */
const cut = (s: string, size: number, w: number): string => { let t = s; while (t && width(t, size) > w) t = t.slice(0, -1).trimEnd(); return t; };
/** Something typed in a box. Long text is made smaller, down to the 9 point HMRC allows, and then runs on to the lines there are. */
function entry(x: number, y: number, w: number, text: string | null | undefined, o: { h?: number; right?: boolean; mid?: boolean } = {}): Mark[] {
  const t = (text ?? '').trim(), most = Math.max(1, Math.floor(((o.h ?? 6) - 1) / 3.9)), room = mm(w - 3);
  if (!t) return [];
  if (o.mid) return [{ x: mm(x + w / 2), y: mm(y + 4.26), text: t, size: 10, mid: true }];
  if (o.right) return [{ x: mm(x + w - 1.6), y: mm(y + 4.26), text: t, size: 10, right: true }];
  if (most === 1) { const size = width(t, 10) > room ? 9 : 10; return [{ x: mm(x + 1.6), y: mm(y + 4.26), text: cut(t, size, room), size }]; }
  return wrap(t, 9, room).slice(0, most).map((s, i) => ({ x: mm(x + 1.6), y: mm(y + 3.9 + i * 3.9), text: cut(s, 9, room), size: 9 }));
}
const date = (xs: [number, number, number], y: number, d: Day): Mark[] => [entry(xs[0], y, 10, d.slice(8), { mid: true }), entry(xs[1], y, 10, d.slice(5, 7), { mid: true }), entry(xs[2], y, 20, d.slice(0, 4), { mid: true })].flat();
/** Pounds and pence as HMRC wants them, with nothing but the point. A refund is marked R. */
const cash = (n: number, tax = false): string => `${(Math.abs(n) / 100).toFixed(2)}${n < 0 ? (tax ? ' R' : '-') : ''}`;
const caps = (s: string | null): string => (s ?? '').toUpperCase();
/** As many lines as the box holds, joining short ones when there are too many. */
function fit(lines: string[], most: number): string { const xs = lines.map((l) => l.trim()).filter(Boolean); while (xs.length > most) xs.splice(-2, 2, xs.slice(-2).join(', ')); return xs.join('\n'); }

const top = (p: P45): Mark[] => [
  entry(22, 49.04, 16, p.office), entry(44.5, 49.04, 54, p.reference), entry(22, 65.98, 76.5, p.nino?.replace(/(..)(?=.)/g, '$1 ')), entry(22, 82.9, 76.5, caps(p.title)), entry(22, 95.6, 76.5, caps(p.surname)), entry(22, 108.3, 76.5, caps(p.forenames)), date([22, 35.5, 49], 125.24, p.left),
  p.loan ? entry(116.5, 44.8, 5, 'Y', { mid: true }) : [], entry(116.5, 61.74, 43, p.code), p.week1 ? entry(142.38, 74.44, 5, 'X', { mid: true }) : [],
  p.toDate ? [entry(p.toDate.frequency === 'week' ? 136.45 : 172.1, 99.84, 10, String(p.toDate.number), { mid: true }), entry(122.35, 116.76, 62.58, cash(p.toDate.pay), { right: true }), entry(122.35, 129.46, 62.58, cash(p.toDate.tax, true), { right: true })].flat() : [],
].flat();
const employee = (p: P45): Mark[] => [
  p.here ? [entry(27.84, 159.04, 62.56, cash(p.here.pay), { right: true }), entry(27.84, 171.74, 62.56, cash(p.here.tax, true), { right: true })].flat() : [], entry(21.99, 191.13, 76.47, [p.number, p.department].filter(Boolean).join('\n'), { h: 12 }),
  p.gender ? entry(p.gender === 'M' ? 32.98 : 56.97, 214.06, 5, 'X', { mid: true }) : [], date([21.99, 35.49, 48.98], 230.97, p.born), entry(116.46, 151.27, 76.47, fit(p.address, 4), { h: 17.99 }), entry(116.46, 175.98, 45.98, p.postcode),
  entry(116.46, 200.28, 76.47, fit(p.employer, 5), { h: 23.99 }), entry(116.46, 230.97, 45.98, p.employerPostcode), date([116.46, 129.95, 143.45], 243.67, p.date),
].flat();

/** Where HMRC's logo goes on each part. It is only printed by somebody HMRC has given it to. */
const LOGO: Mark = { x: mm(13), y: mm(3.25), picture: [mm(35), mm(18)] };
/** The three parts, in order. The boxes a new employer fills in on Part 3 are left empty. */
export function p45(p: P45, logo?: { w: number; h: number } | null): Mark[][] {
  const badge: Mark[] = logo ? [{ ...LOGO, picture: [mm((18 * logo.w) / logo.h), mm(18)] }] : [], base = [...badge, ...words(TOP_WORDS), ...boxes(TOP_BOXES), ...numbered(TOP_NUMBERS)], across: Mark = { x: 0, y: mm(140), rule: 595, pen: 1, ink: INK };
  return [
    [...base, ...words(A_EDGE), across, ...words(A_WORDS), ...boxes(A_BOXES), ...numbered(A_NUMBERS), ...top(p), ...employee(p)],
    [...base, ...words(TWO_EDGE), across, ...words(TWO_WORDS), ...top(p)],
    [...base, ...words(THREE_EDGE), ...words(THREE_WORDS), ...boxes(THREE_BOXES), ...numbered(THREE_NUMBERS), ...top(p)],
  ];
}
