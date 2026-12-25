import type { TaxYear } from './years';

/**
 * Income tax, exactly as HMRC's "Specification for PAYE Tax Table Routines" sets it out, with its rounding at each step. Amounts
 * inside are in ten-thousandths of a pound, the four decimal places HMRC works to, and are never rounded before it says so.
 */
export interface Code { text: string; region: 'uk' | 'S' | 'C'; kind: 'allowance' | 'K' | 'flat' | 'none'; /** The number in the code, or how many rates above basic for BR and D codes. */ number: number }
export function readCode(input: string): (Code & { week1: boolean }) | null {
  const said = input.toUpperCase().replace(/\s+/g, ''), week1 = /(W1\/?M1|W1|M1|X)$/.test(said), text = said.replace(/(W1\/?M1|W1|M1|X)$/, '');
  if (text === 'NT') return { text, region: 'uk', kind: 'none', number: 0, week1 };
  const m = /^([SC])?(?:(BR)|D([0-3])|K(\d{1,6})|(\d{1,6})[LMNT])$/.exec(text);
  if (!m) return null;
  const region = (m[1] ?? 'uk') as Code['region'];
  if (m[3] !== undefined && +m[3] > (region === 'S' ? 3 : 1)) return null;
  if (m[2] || m[3] !== undefined) return { text, region, kind: 'flat', number: m[2] ? 0 : +m[3] + 1, week1 };
  // There is no K0: nothing to add is 0T.
  if (m[4] !== undefined && +m[4] === 0) return null;
  return { text, region, kind: m[4] !== undefined ? 'K' : 'allowance', number: +(m[4] ?? m[5]), week1 };
}

const TENTH = 100; // ten-thousandths of a pound in a penny
const upPenny = (pounds: number, of: number): number => Math.ceil(Math.floor((pounds * 10_000) / of) / TENTH);
/** The part of a code's yearly allowance, or addition, that belongs to one week or month, in pence. */
export function forOne(code: number, of: 12 | 52): number {
  if (!code) return 0;
  const whole = Math.floor((code - 1) / 500), rest = ((code - 1) % 500) + 1;
  return upPenny(rest * 10 + 9, of) + whole * upPenny(5000, of);
}

export interface Taxed { /** Tax on everything so far this year. */ due: number; free: number; taxable: number; /** How it was worked out, one line for each rate. */ bands: { amount: number; rate: number; tax: number }[] }
/** Tax on pay so far, after n weeks or months of the year. */
export function taxOn(y: TaxYear, code: Code, pay: number, n: number, of: 12 | 52): Taxed {
  if (code.kind === 'none') return { due: 0, free: 0, taxable: 0, bands: [] };
  const { bands, basic } = y.tax[code.region];
  if (code.kind === 'flat') {
    const rate = bands[basic + code.number][1], pounds = Math.floor(Math.max(0, pay) / 100);
    return { due: Math.floor((pounds * rate) / 100), free: 0, taxable: pounds * 100, bands: [{ amount: pounds * 100, rate, tax: Math.floor((pounds * rate) / 100) }] };
  }
  const own = forOne(code.number, of) * n, free = code.kind === 'K' ? -own : own, left = pay - free;
  if (left <= 0) return { due: 0, free, taxable: 0, bands: [] };
  const share = (pence: number): bigint => (BigInt(pence) * 100n * BigInt(n)) / BigInt(of);
  const pounds = Math.floor(left / 100), shown: Taxed['bands'] = [];
  let width = 0, tax = 0, from = 0n, before = 0n;
  for (const [i, [w, rate]] of bands.entries()) {
    const to = w === null ? null : share(width + w);
    // The top rate is chosen against the threshold rounded up to a whole pound, but charged from the exact one.
    if (to === null || BigInt(left) * 100n <= ((to + 9_999n) / 10_000n) * 10_000n || i === bands.length - 1) {
      const over = ((BigInt(pounds) * 10_000n - from) * BigInt(rate)) / 10_000n, due = Number((before + over) / 100n);
      shown.push({ amount: pounds * 100 - Math.round(Number(from) / 100), rate, tax: due - Math.floor(Number(before) / 100) });
      return { due, free, taxable: pounds * 100, bands: shown };
    }
    shown.push({ amount: Math.round(Number(to - from) / 100), rate, tax: 0 });
    width += w!; tax += Math.round((w! * rate) / 10_000);
    const until = share(tax);
    shown[shown.length - 1].tax = Math.floor(Number(until) / 100) - Math.floor(Number(before) / 100);
    from = to; before = until;
  }
  throw new Error('A tax band has no end');
}

export interface TaxIn { code: Code; week1: boolean; pay: number; /** Benefits taxed through pay, already in `pay`. The limit is worked out without them. */ benefit?: number; number: number; of: 12 | 52; /** An extra pay day at the end of the year. */ extra?: boolean; /** How many weeks or months this payment covers, for a code used one payment at a time. */ covers: number; payBefore: number; taxBefore: number }
export interface TaxOut extends Taxed { tax: number; limited: boolean; cumulative: boolean }
/** Tax to take from one payment, or to give back when it is less than nothing. */
export function taxFor(y: TaxYear, t: TaxIn): TaxOut {
  const alone = t.week1 || !!t.extra, most = Math.max(0, Math.floor(((t.pay - (t.benefit ?? 0)) * y.limit) / 10_000));
  const w = alone ? taxOn(y, t.code, t.pay, t.covers, t.of) : taxOn(y, t.code, t.payBefore + t.pay, t.number, t.of);
  const due = alone ? w.due : w.due - t.taxBefore;
  return { ...w, tax: Math.min(due, most) || 0, limited: due > most, cumulative: !alone };
}
