import { describe, expect, it } from 'vitest';
import { explain, type Step, type Working } from '@/server/payroll/explain';
import { LETTERS, NO_NIC, type Letter, nicOn, yearly } from '@/server/payroll/ni';
import { type SlipIn, work } from '@/server/payroll/slip';
import { YEARS } from '@/server/payroll/years';
import type { Frequency } from '@/server/payroll/calendar';
import type { Scheme } from '@/server/payroll/deductions';
import { sum } from '@/lib/money';

const y = YEARS[2027], names = { orders: new Map([['o', { payee: 'Leeds Magistrates', kind: 'court' as const }]]), noPension: 'Not in it.' };
const base: SlipIn = { y, pays: '2026-12-28', frequency: 'month', covers: 1, code: '1257L', week1: false, letter: 'A', plan: null, postgrad: false, scheme: null, lines: [{ kind: 'salary', name: 'Salary', amount: 300_000 }], orders: [], before: { taxable: 2_400_000, tax: 312_000, ni: [], leaving: 0 } };
const of = (w: Working[], title: string): Step[] => w.find((x) => x.title === title)!.steps, says = (xs: Step[]) => xs.map((s) => [s.label, s.amount, ...(s.items ?? []).map((i) => `${i.text}: ${i.amount}`)]);
const made = (i: Partial<SlipIn>) => { const all = { ...base, ...i }, s = work(all); return { s, w: explain(all, s, names) }; };

describe('how a payslip was worked out', () => {
  it('goes from pay to tax a step at a time', () => {
    const { s, w } = made({});
    expect(says(of(w, 'Income Tax'))).toEqual([
      ['Taxable pay', 300_000], ['Taxable pay earlier in the tax year', 2_400_000], ['Tax-free', -s.tax.free], ['Taxed so far this tax year', s.tax.taxable],
      ['Tax on that', s.tax.due, `£${(s.tax.taxable / 100).toLocaleString('en-GB', { minimumFractionDigits: 2 })} at 20%: ${s.tax.due}`], ['Tax taken earlier in the tax year', -312_000], ['Income Tax', s.tax.tax],
    ]);
    expect(of(w, 'Income Tax')[2].note).toBe('Code 1257L, for 9 months of the tax year.');
    expect(says(of(w, 'National Insurance'))).toEqual([
      ['Pay that counts for National Insurance', 300_000], ['National Insurance', 15_616, 'Nothing on the first £1,048.00: 0', '£1,952.00 at 8%: 15616'], ['Employer National Insurance', 38_745, 'Nothing on the first £417.00: 0', '£2,583.00 at 15%: 38745'],
    ]);
    expect(of(w, 'Pension')).toEqual([{ label: 'Pension', amount: 0, note: 'Not in it.' }]);
    expect(w.map((x) => x.title)).toEqual(['Income Tax', 'National Insurance', 'Pension']);
  });
  it('says what makes taxable pay different from pay', () => {
    const { s, w } = made({ scheme: { relief: 'net', on: 'all', employee: 500, employer: 300 }, lines: [...base.lines, { kind: 'benefit', name: 'Medical cover', amount: 5_000 }, { kind: 'expenses', name: 'Train fares', amount: 4_200 }, { kind: 'leaving', name: 'Compensation', amount: 3_100_000 }] });
    expect(says(of(w, 'Income Tax'))[0]).toEqual(['Taxable pay', s.taxable, 'Pay before deductions: 3404200', 'Benefits taxed with it: 5000', 'Not taxed: Train fares and Compensation: -3104200', 'Pension, taken before tax: -15000', 'The part of the compensation above £30,000: 100000']);
    expect(says(of(w, 'Pension'))).toEqual([['All pay', 300_000], ['Their 5%', 15_000], ['Your 3%', 9_000]]);
  });
  it('shows a director\'s National Insurance on the year so far, and what has been taken already', () => {
    const had = nicOn(y, 'A', 2_400_000, yearly(y)), { s, w } = made({ director: { weeks: 52, way: 'yearly', last: false }, before: { ...base.before, ni: [{ letter: 'A', earned: 2_400_000, ...had }] } }), n = of(w, 'National Insurance');
    expect(says(n)[1]).toEqual(['The same earlier in the tax year', 2_400_000]);
    expect(says(n)[2]).toEqual(['National Insurance', s.ni.employee, 'Nothing on the first £12,570.00: 0', '£14,430.00 at 8%: 115440', `Taken earlier in the tax year: ${-had.employee}`]);
    expect(n[2].note).toBe('Directors pay on the whole tax year so far.');
  });
  it('says so when half of somebody\'s pay is the most that can be taken, and when an order leaves less', () => {
    const { s, w } = made({ code: 'K2000', lines: [{ kind: 'salary', name: 'Salary', amount: 80_000 }], before: { taxable: 0, tax: 0, ni: [], leaving: 0 }, orders: [{ id: 'o', kind: 'court', received: '2026-05-01', amount: 20_000, protect: 30_000, left: null, fee: true, behind: 0, guard: 0 }] });
    expect(s.tax.tax).toBe(40_000);
    expect(of(w, 'Income Tax').at(-1)!.note).toContain('Held at half their pay');
    expect(of(w, 'Income Tax').map((x) => x.label)).toContain('Added by their tax code');
    expect(of(w, 'Orders').at(-1)).toMatchObject({ label: 'Leeds Magistrates', amount: s.taken[0].amount + s.taken[0].fee });
    expect(of(w, 'Orders').at(-1)!.note).toContain('It asks for £200.00, and they have to be left with £300.00.');
  });
  it('always adds up to what the payslip says, whatever goes in', () => {
    let seed = 7; const r = (n: number) => { seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648; return Math.floor((seed / 2_147_483_648) * n); }, pick = <T>(xs: readonly T[]): T => xs[r(xs.length)];
    const letters = Object.keys(LETTERS) as Letter[], days: Record<Frequency, string[]> = { month: ['2026-04-28', '2026-09-30', '2027-03-31'], week: ['2026-04-10', '2026-11-06', '2027-04-05'], fortnight: ['2026-04-17', '2027-01-08'], four_weeks: ['2026-05-01', '2026-12-11'] };
    const seen = { limited: 0, back: 0, director: 0, bands: 0 };
    for (let k = 0; k < 4000; k++) {
      const frequency = pick(Object.keys(days) as Frequency[]), letter = pick(letters), earned = r(6_000_000), director = r(4) === 0 ? { weeks: pick([52, 30, 1]), way: pick(['yearly', 'usual'] as const), last: r(3) === 0 } : null, by = nicOn(y, letter, earned, yearly(y)), scheme: Scheme | null = r(2) ? { relief: pick(['relief', 'net', 'sacrifice'] as const), on: pick(['band', 'basic', 'all'] as const), employee: 500, employer: 300 } : null;
      const i: SlipIn = {
        ...base, pays: pick(days[frequency]), frequency, code: pick(['1257L', 'S1257L', 'C900L', 'K475', 'SK100', 'BR', 'D0', 'SD2', '0T', 'NT']), week1: r(4) === 0, letter, director, span: !director && r(9) === 0 ? pick([7, 7, 21, 10, 45]) : null, plan: pick([null, '1', '2', '4', '5'] as const), postgrad: r(5) === 0, scheme,
        lines: [{ kind: 'salary', name: 'Salary', amount: r(k % 5 ? 600_000 : 3_000_000) }, ...(r(3) ? [] : [{ kind: 'benefit' as const, name: 'Car', amount: r(60_000) }]), ...(r(3) ? [] : [{ kind: 'expenses' as const, name: 'Fares', amount: r(20_000) }]), ...(r(5) ? [] : [{ kind: 'deduct' as const, name: 'Loan', amount: -r(9_000) }]), ...(r(6) ? [] : [{ kind: 'leaving' as const, name: 'Compensation', amount: r(5_000_000) }])],
        before: { taxable: earned, tax: r(Math.floor(earned / 4) + 1), ni: letter === 'X' ? [] : [{ letter, earned, ...by }, ...(r(4) || letter === 'M' ? [] : [{ letter: 'M' as Letter, earned: 400_000, ...NO_NIC }])], leaving: 0 },
        with: !director && r(5) === 0 && letter !== 'X' ? { niable: 90_000, nic: nicOn(y, letter, 90_000, yearly(y)), student: 0, postgrad: 0, pension: { employee: 0, employer: 0 }, all: 90_000, basic: 90_000 } : null,
      };
      const s = work(i), w = explain(i, s, names), t = of(w, 'Income Tax'), n = of(w, 'National Insurance'), p = of(w, 'Pension'), at = JSON.stringify(i);
      for (const x of w.flatMap((z) => z.steps)) if (x.items) expect(sum(x.items, (q) => q.amount), `${x.label} ${at}`).toBe(x.amount);
      expect(t.at(-1)!.amount, at).toBe(s.tax.tax);
      if (i.code !== 'NT') {
        const taxed = t.findIndex((x) => x.label.startsWith('Taxed')), into = sum(t.slice(0, taxed), (x) => x.amount!);
        expect(Math.floor(Math.max(0, into) / 100) * 100, at).toBe(t[taxed].amount);
        if (!s.tax.limited) expect(sum(t.slice(taxed + 1, -1), (x) => x.amount!), at).toBe(s.tax.tax);
        seen.limited += +s.tax.limited; seen.back += +(s.tax.tax < 0); seen.bands += +(s.tax.bands.length > 2);
      }
      if (letter !== 'X') { expect(n.find((x) => x.label === 'National Insurance')!.amount, at).toBe(s.ni.employee); expect(n.at(-1)!.amount, at).toBe(s.ni.employer); seen.director += +(director?.way === 'yearly'); }
      if (s.pension) expect([p[1].amount, p[2].amount], at).toEqual([s.pension.employee + s.given, s.pension.employer - s.given]);
    }
    for (const [k, v] of Object.entries(seen)) expect(v, k).toBeGreaterThan(50);
  });
});
