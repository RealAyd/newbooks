import { envelope, newTransaction } from '@/server/connect/engine';
import { Xml } from '@/server/connect/xml';
import type { Marked } from '@/server/connect/xml';
import { EPS, EpsIn, FPS, FpsIn, Reported, eps, fps, keysOf, lacks } from '@/server/payroll/rti';
import { LETTERS, type Letter } from '@/server/payroll/ni';
import { addDays } from '@/lib/dates';

/** The day the samples are made on. HMRC's rules are asked as if it were this day. */
export const DAY = '2026-12-25';
export const REFS = { office: '123', reference: 'AB456', accounts: '123PA00012345' };
export const NOBODY = { taxable: 0, tax: 0, student: 0, postgrad: 0, benefits: 0, pensionNet: 0, pensionOther: 0 };
/** Somebody ordinary, paid monthly in December 2026. */
export const person = (over: Partial<Reported> = {}): Reported => ({
  id: 'one', number: 'EMP-101', title: null, firstNames: 'Amira', lastName: 'Khan', nino: 'AB123456C', born: '1990-03-14', gender: 'F', address: ['12 High Street', 'Leeds'], postcode: 'LS1 4AB', country: null, partner: null, director: null, starter: null,
  workplace: null, oldNumber: null, irregular: false, left: null, once: false, frequency: 'month', pays: '2026-12-28', period: 9, hours: 37.5, varies: false, code: '1257L', week1: false, after: false, strike: false, plan: null, late: null,
  now: { ...NOBODY, taxable: 300_000, tax: 39_020, nonTax: 0, fromNet: 0 }, known: [], year: { ...NOBODY, taxable: 2_700_000, tax: 351_180, class1a: 0, statutory: {}, ni: null },
  insurance: [{ letter: 'A', now: { earned: 300_000, employee: 15_616, employer: 38_745 }, year: { earned: 2_700_000, employee: 140_544, employer: 348_705, atLel: 503_100, toPt: 440_100, toUel: 1_756_800 }, counts: true }], ...over,
});
const none = { earned: 0, employee: 0, employer: 0 }, sent = (cls: string, m: Marked): string => envelope({ cls, qualifier: 'request', fn: 'submit', transaction: newTransaction(), signIn: { user: '123456789012', password: 'practice & <practice>' }, keys: keysOf(REFS), body: new Xml(m.xml) });
export const fpsOf = (people: Reported[], over: Partial<FpsIn> = {}): string => sent(FPS, fps({ ...REFS, year: 2027, people, final: null, ...over }));
const nothing: EpsIn = { ...REFS, year: 2027, nobody: null, inactive: null, allowance: null, recovered: null, levy: null, final: null };
export const epsOf = (over: Partial<EpsIn>): string => sent(EPS, eps({ ...nothing, ...over }));
const A = person().insurance[0], other = (letter: Letter, employee = true) => ({ ...A, letter, now: { ...A.now, employee: employee ? A.now.employee : 0 }, year: { ...A.year, employee: employee ? A.year.employee : 0 } });

export const good = (): Record<string, string> => ({
  'fps-ordinary': fpsOf([person()]),
  'fps-everything': fpsOf([person({
    title: 'Dr', firstNames: 'Zoë Anne-Marie Louise', lastName: 'O’Brien-Núñez', partner: { firstNames: 'Sam', lastName: 'Łukasz', nino: 'AB123457C' }, director: { way: 'AN', week: 12 }, starter: { on: '2026-06-22', statement: 'B', student: true, postgrad: true }, workplace: 'TS1 1AA', oldNumber: 'OLD/7', irregular: true, left: '2026-12-31',
    code: 'SK1100', week1: true, strike: true, plan: '2', late: 'G', now: { ...NOBODY, taxable: 412_345, tax: 80_001, student: 12_300, postgrad: 6_000, benefits: 10_050, pensionNet: 15_000, pensionOther: 2_500, nonTax: 3_456, fromNet: 7_500 },
    year: { ...NOBODY, taxable: 3_412_345, tax: 680_001, student: 112_300, postgrad: 46_000, benefits: 90_450, pensionNet: 135_000, pensionOther: 22_500, class1a: 15_000, statutory: { smp: 1, spp: 2, sap: 3, shpp: 4, spbp: 5, sncp: 6 }, ni: { amount: 7, postcode: 'BT1 5GS', miscarriage: false } }, insurance: [{ ...A, now: none }, other('F'), other('M')],
  })]),
  'fps-no-number': fpsOf([person({ nino: null, starter: { on: '2026-12-01', statement: 'A', student: false, postgrad: false } })]),
  'fps-abroad': fpsOf([person({ address: ['12 Rue de l’Église', 'Lyon', '69002'], postcode: null, country: 'France' })]),
  'fps-initials': fpsOf([person({ firstNames: 'J M', hours: null, varies: true })]),
  'fps-weekly': fpsOf([person({ frequency: 'week', period: 38, pays: '2026-12-24' }), person({ id: 'two', number: 'EMP-102', frequency: 'fortnight', period: 38 }), person({ id: 'three', number: 'EMP-103', frequency: 'four_weeks', period: 40 })]),
  'fps-after-leaving': fpsOf([person({ left: '2026-11-30', after: true, code: '0T', week1: true, late: 'H' })]),
  'fps-paid-once': fpsOf([person({ once: true, frequency: 'week', period: 38, code: '0T', week1: true, starter: { on: '2026-12-21', statement: 'C', student: false, postgrad: false }, left: '2026-12-23' })]),
  'fps-correction': fpsOf([person({ late: 'H', now: { ...NOBODY, taxable: -10_000, tax: -2_000, nonTax: -150, fromNet: -500 }, insurance: [{ ...A, now: { earned: -10_000, employee: -800, employer: -1_500 } }] })]),
  'fps-taken-back': fpsOf([person({ late: 'H', now: { ...NOBODY, taxable: -300_000, tax: -39_020, nonTax: 0, fromNet: 0 }, year: { ...NOBODY, class1a: 0, statutory: {}, ni: null }, insurance: [{ letter: 'A', now: { earned: -300_000, employee: -15_616, employer: -38_745 }, year: { ...none, atLel: 0, toPt: 0, toUel: 0 }, counts: true }] })]),
  'fps-back-to-nothing': fpsOf([person({ late: 'H', now: { ...NOBODY, taxable: -300_000, student: -10_000, pensionOther: -5_000, nonTax: 0, fromNet: -5_000 }, plan: '1', year: { ...NOBODY, class1a: 0, statutory: {}, ni: null }, insurance: [], known: ['StudentLoansTD', 'PostgradLoansTD', 'BenefitsTaxedViaPayrollYTD', 'EmpeePenContribnsPaidYTD', 'EmpeePenContribnsNotPaidYTD', 'Class1ANICsYTD', 'SMPYTD', 'SPPYTD', 'SAPYTD', 'ShPPYTD', 'SPBPYTD', 'SNCPYTD'] })]),
  'fps-no-insurance': fpsOf([person({ insurance: [] }), person({ id: 'two', number: 'EMP-102', insurance: [other('X', false)] })]),
  'fps-letters': fpsOf([person({ born: '1955-02-03', insurance: [other('B'), other('C', false)] }), person({ id: 'two', number: 'EMP-102', workplace: 'M1 1AE', insurance: [other('N'), other('E'), other('D'), other('K', false)], born: '1955-02-03' }), person({ id: 'three', number: 'EMP-103', insurance: [other('J'), other('Z'), other('H'), other('V')] })]),
  'fps-last-of-year': fpsOf([person({ pays: '2027-03-28', period: 12 })], { final: { year: true } }),
  'fps-closing': fpsOf([person({ left: '2026-12-24' })], { final: { ceased: '2026-12-24' } }),
  'fps-only-last': fpsOf([], { final: { year: true } }),
  'eps-nobody': epsOf({ nobody: { from: '2026-11-06', to: '2026-12-05' } }),
  'eps-nobody-for-months': epsOf({ nobody: { from: '2026-10-06', to: '2027-01-05' }, inactive: { from: '2027-01-06', to: '2027-04-05' } }),
  'eps-allowance': epsOf({ allowance: true }),
  'eps-no-allowance': epsOf({ allowance: false }),
  'eps-reclaimed': epsOf({ recovered: { month: 9, pay: { smp: 123_456, spp: 1, sap: 2, shpp: 3, spbp: 4, sncp: 5 }, extra: { smp: 10_493, spp: 1, sap: 2, shpp: 3, spbp: 4, sncp: 5 }, ni: { pay: 6, extra: 7 } } }),
  'eps-reclaimed-later': epsOf({ recovered: { month: null, pay: { spp: 100 }, extra: {} } }),
  'eps-reclaimed-back-to-nothing': epsOf({ recovered: { month: 9, pay: { smp: 0, spp: 0, sap: 0, shpp: 0, spbp: 0, sncp: 0 }, extra: { smp: 0, spp: 0, sap: 0, shpp: 0, spbp: 0, sncp: 0 }, ni: { pay: 0, extra: 0 } } }),
  'eps-levy': epsOf({ levy: { due: 620_400, month: 9, allowance: 1_500_000 } }),
  'eps-everything': epsOf({ allowance: true, recovered: { month: 9, pay: { smp: 123_456 }, extra: {} }, levy: { due: 0, month: 9, allowance: 750_050 }, final: { ceased: '2026-12-20' } }),
  'eps-last-of-year': epsOf({ final: { year: true } }),
});
/** Each of these breaks one of HMRC's rules, which shows that the rules are being checked. */
export const bad = (): Record<string, string> => ({
  'bad-fps-one-line': fpsOf([person({ nino: null, address: ['12 High Street'] })]),
  'bad-fps-reduced-rate': fpsOf([person({ insurance: [other('B')] })]),
  'bad-fps-freeport': fpsOf([person({ insurance: [other('F')] })]),
  'bad-fps-nobody': fpsOf([]),
  'bad-fps-born-tomorrow': fpsOf([person({ born: '2026-12-26' })]),
  'bad-fps-changed': fpsOf([person()]).replace('<TotalTax>3511.80', '<TotalTax>3511.81'),
  'bad-eps-empty': epsOf({}),
  'bad-eps-ahead': epsOf({ nobody: { from: '2027-01-06', to: '2027-02-05' } }),
});

/** People made up at random, but only those NewBooks finds nothing wrong with. HMRC's rules must find nothing either. */
export function made(n: number, seed = 7): { sent: string[]; refused: number } {
  let s = seed; const r = (m: number): number => { s = (s * 1_103_515_245 + 12_345) % 2_147_483_648; return Math.floor((s / 2_147_483_648) * m); }, pick = <T>(xs: readonly T[]): T => xs[r(xs.length)], maybe = <T>(x: T, of = 2): T | null => (r(of) ? null : x);
  const letters = Object.keys(LETTERS) as Letter[], out: Reported[] = [];
  let refused = 0;
  const money = (m: number) => (r(4) ? r(m) : 0), pounds = (m: number) => 100 * r(m / 100), amounts = (m: number) => ({ taxable: money(m), tax: money(m / 4), student: pounds(m / 20), postgrad: pounds(m / 20), benefits: money(m / 20), pensionNet: money(m / 20), pensionOther: money(m / 20) });
  while (out.length < n) {
    const left = maybe(addDays(DAY, r(60) - 25), 3), frequency = pick(['month', 'week', 'fortnight', 'four_weeks'] as const), at = r(letters.length);
    const p = person({
      id: String(out.length), number: `EMP-${out.length}/${r(9)}`, title: maybe(pick(['Mx', 'Revd.', 'Prof.', 'Miss'])), firstNames: pick(['Amira', 'Jean-Luc Étienne', 'J', 'Ana María José', 'Siân', 'D’Arcy']), lastName: pick(['Khan', 'Van der Berg', 'O\'Neill', 'Müller-Straße', 'Þórsdóttir', 'A Very Long Family Name That Goes On And On']),
      nino: maybe('AB123456C', 3) ? null : 'AB123456C', born: `${1930 + r(97)}-0${1 + r(9)}-1${r(9)}`, gender: pick(['F', 'M', 'F', 'M', null]), address: pick([['12 High Street', 'Leeds'], ['Flat 3; “The Mill”', '9–11 Canal St.', 'Hebden Bridge', 'West Yorkshire', 'England'], ['1 The Green'], []]), postcode: maybe('LS1 4AB'), country: maybe('France', 6),
      partner: maybe({ firstNames: 'Sam', lastName: 'Lee', nino: maybe('AB123457C') }, 6), director: maybe({ way: pick(['AN', 'AL'] as const), week: maybe(1 + r(52)) }, 4), starter: maybe({ on: addDays(DAY, r(80) - 45), statement: pick(['A', 'B', 'C', null] as const), student: !r(3), postgrad: !r(3) }, 4), workplace: maybe(pick(['TS1 1AA', 'W1A 0AX', 'nowhere'])), oldNumber: maybe('X-9', 5),
      irregular: !r(5), left, once: !r(9), frequency, period: frequency === 'month' ? 9 : 38, hours: maybe(r(45), 1), varies: !r(4), code: pick(['1257L', 'S1257L', 'C900T', 'K475', 'SK100', 'BR', 'SD2', 'D1', '0T', 'S0T', 'NT']), week1: !r(4), after: !!left && left < DAY && !r(3), strike: !r(9), plan: pick([null, '1', '2', '4', '5'] as const), late: maybe(pick(['A', 'D', 'F', 'G', 'H'] as const), 4),
      now: { ...amounts(900_000), nonTax: money(9_999), fromNet: money(9_999) }, year: { ...amounts(9_000_000), class1a: money(999_999), statutory: { [pick(['smp', 'spp', 'sap', 'shpp', 'spbp', 'sncp'])]: money(400_000) }, ni: maybe({ amount: r(100_000), postcode: pick(['BT1 5GS', 'BT99 9ZZ', 'LS1 4AB']), miscarriage: !r(2) }, 6) },
      insurance: Array.from({ length: r(4) }, (_, i) => letters[(at + i * 5) % letters.length]).filter((l, i, all) => all.indexOf(l) === i).map((letter) => { const pays = !['X', 'C', 'K', 'S', 'W'].includes(letter) || !r(12), e = pays ? money(90_000) : 0; return { letter, now: { earned: money(900_000), employee: e, employer: money(90_000) }, year: { earned: money(9_000_000), employee: e, employer: money(900_000), atLel: 12_900 * r(52), toPt: money(400_000), toUel: money(3_000_000) }, counts: !!r(8) }; }),
    });
    if (lacks({ people: [p], ...REFS }, DAY).length) refused++; else out.push(p);
  }
  // Ten to a message, as a pay day would have.
  return { sent: Array.from({ length: Math.ceil(n / 10) }, (_, i) => fpsOf(out.slice(i * 10, i * 10 + 10))), refused };
}
