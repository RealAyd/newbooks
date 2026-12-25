import type { Ctx } from '../context';
import { STANDS } from './pay-records';
import type { Day } from '@/lib/dates';

export const STATS = ['ssp', 'smp', 'sap', 'spp', 'shpp', 'spbp', 'sncp'] as const;
export type Stat = (typeof STATS)[number];
export interface NiYear { letter: string; earned: number; atLel: number; toPt: number; toUel: number; employee: number; employer: number }
/** One tax year in this job. Pension contributions are what the person paid: `net` came off before tax, `other` after it. */
export interface PayYear { taxable: number; tax: number; student: number; postgrad: number; benefits: number; pensionNet: number; pensionOther: number; ni: NiYear[]; statutory: Record<Stat, number> }

export const noPay = (): PayYear => ({ taxable: 0, tax: 0, student: 0, postgrad: 0, benefits: 0, pensionNet: 0, pensionOther: 0, ni: [], statutory: { ssp: 0, smp: 0, sap: 0, spp: 0, shpp: 0, spbp: 0, sncp: 0 } });
/**
 * What people have been paid, and had taken, in one tax year. The payslip, the P45, the P60 and what HMRC is told all come from here.
 * It counts payslips that stand, with whatever was brought from the system they were paid from before. `upTo` stops at one pay run, and
 * counts that run even before it is approved.
 */
export async function payYears(c: Ctx, year: number, ids: string[] | null = null, upTo: { id: string; pay_day: Day; number: string } | null = null): Promise<Map<string, PayYear>> {
  const from = `from payslips s join pay_runs r on r.id = s.run_id where s.org_id = $1 and r.tax_year = $2 and ($3::uuid[] is null or s.employee_id = any($3::uuid[]))
    and case when $4::uuid is null then r.status in ${STANDS} else r.id = $4 or (r.status in ${STANDS} and (r.pay_day, r.number) < ($5::date, $6::text)) end`;
  const args = [c.org.id, year, ids, upTo?.id ?? null, upTo?.pay_day ?? null, upTo?.number ?? null], out = new Map<string, PayYear>(), of = (id: string) => { let y = out.get(id); if (!y) out.set(id, (y = noPay())); return y; };
  const letter = (y: PayYear, l: string) => { let n = y.ni.find((x) => x.letter === l); if (!n) y.ni.push((n = { letter: l, earned: 0, atLel: 0, toPt: 0, toUel: 0, employee: 0, employer: 0 })); return n; };
  const [before, slips, lines] = await Promise.all([
    c.db.q<any>('select * from employee_before where org_id = $1 and year = $2 and ($3::uuid[] is null or employee_id = any($3::uuid[]))', args.slice(0, 3)),
    c.db.q<any>(`select s.employee_id, s.ni_letter, sum(s.taxable)::bigint as taxable, sum(s.tax)::bigint as tax, sum(s.student)::bigint as student, sum(s.postgrad)::bigint as postgrad,
      coalesce(sum(s.pension_employee) filter (where s.pension_relief = 'net'), 0)::bigint as pension_net, coalesce(sum(s.pension_employee) filter (where s.pension_relief is distinct from 'net'), 0)::bigint as pension_other,
      sum(s.niable)::bigint as earned, sum(s.at_lel)::bigint as at_lel, sum(s.to_pt)::bigint as to_pt, sum(s.to_uel)::bigint as to_uel, sum(s.ni_employee)::bigint as employee, sum(s.ni_employer)::bigint as employer
      ${from} group by s.employee_id, s.ni_letter order by min(r.pay_day), min(r.number), s.ni_letter`, args),
    c.db.q<any>(`select x.employee_id, l.kind, sum(l.amount)::bigint as amount from payslip_lines l join (select s.id, s.employee_id ${from}) x on x.id = l.payslip_id where l.org_id = $1 and l.kind = any($7::text[]) group by x.employee_id, l.kind`, [...args, ['benefit', ...STATS]]),
  ]);
  for (const b of before) {
    const y = of(b.employee_id);
    y.taxable += b.taxable; y.tax += b.tax; y.student += b.student; y.postgrad += b.postgrad; y.pensionNet += b.pension_net; y.pensionOther += b.pension_other;
    for (const n of b.ni as NiYear[]) { const t = letter(y, n.letter); for (const k of ['earned', 'atLel', 'toPt', 'toUel', 'employee', 'employer'] as const) t[k] += n[k]; }
    for (const [k, v] of Object.entries(b.statutory as Partial<Record<Stat, number>>)) y.statutory[k as Stat] += v ?? 0;
  }
  for (const s of slips) {
    const y = of(s.employee_id), t = letter(y, s.ni_letter);
    y.taxable += s.taxable; y.tax += s.tax; y.student += s.student; y.postgrad += s.postgrad; y.pensionNet += s.pension_net; y.pensionOther += s.pension_other;
    t.earned += s.earned; t.atLel += s.at_lel; t.toPt += s.to_pt; t.toUel += s.to_uel; t.employee += s.employee; t.employer += s.employer;
  }
  for (const l of lines) { const y = of(l.employee_id); if (l.kind === 'benefit') y.benefits += l.amount; else y.statutory[l.kind as Stat] += l.amount; }
  return out;
}
