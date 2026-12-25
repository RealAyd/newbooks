import { Ctx, UserError, allowed } from '../context';
import { one } from '../core';
import { docsFor } from './documents';
import { Owes, owedOf } from './pay-owed';
import { placesOf, runTold } from './paye-filing';
import { payslipPaper, payslipsPaper } from './pay-papers';
import { ScheduleRow, fullName } from './pay-records';
import { Run, Workings, runName, sameAsPayslips } from './payroll';
import { Evidence, Slip, Trail, bankSlip, finish, journalOf } from './trail';
import { readReport, reportCsv } from '../payroll/rti-read';
import { toCsv } from '@/lib/csv';
import { Day, showDate } from '@/lib/dates';
import { money, sum } from '@/lib/money';
import { listed, upper } from '@/lib/words';

const people = (n: number): string => `${n} ${n === 1 ? 'person' : 'people'}`;
/** What each kind of money kept back is called in a check. */
const SENT: Record<Owes, string> = { paye: 'Tax and National Insurance sent to HMRC', pensions: 'Pension contributions sent on', pay_other: 'Other deductions sent on' };

/**
 * A pay run from the people who checked it to the bank, or one person's part of it. What somebody earns is only for people who look after
 * payroll and the auditors, so anybody else is told that it stands alone.
 */
export async function payTrail(ctx: Ctx, runId: string, slipId: string | null = null): Promise<Trail> {
  if (!allowed(ctx, 'payroll.view')) throw new UserError('This came from payroll, which your role doesn\'t show.');
  const o = ctx.org.id, slips: Slip[] = [], evidence: Evidence[] = [], related = [{ type: 'pay_run', id: runId }];
  const r = await one<Run & { schedule: ScheduleRow; sent: string | null; approver: string | null }>(ctx, 'select r.*, to_jsonb(x) as schedule, su.name as sent, au.name as approver from pay_runs r join pay_schedules x on x.id = r.schedule_id left join users su on su.id = r.submitted_by left join users au on au.id = r.approved_by where r.org_id = $1 and r.id = $2', [o, runId], 'That pay run was not found.');
  const [all] = await ctx.db.q<{ n: number; gross: number; net: number }>('select count(*) as n, coalesce(sum(gross),0) as gross, coalesce(sum(net),0) as net from payslips where org_id = $1 and run_id = $2', [o, runId]);
  const who = slipId ? await one<Record<string, any> & { workings: Workings }>(ctx, "select s.*, e.number, e.first_names, e.last_name, e.bank_on, bu.name as bank_by_name from payslips s join employees e on e.id = s.employee_id left join users bu on bu.id = e.bank_by where s.org_id = $1 and s.run_id = $2 and s.id = $3", [o, runId, slipId], 'That payslip was not found.') : null;
  const what = runName(r, r.schedule), stands = r.status === 'approved' || r.status === 'paid', off = r.status === 'cancelled', title = r.kind === 'extra' ? upper(what) : `Pay for ${what}`, both = !!r.approved_by && r.approved_by === r.submitted_by;

  if (who) {
    const typed = await ctx.db.q<{ name: string; amount: number; by: string; note: string | null }>('select l.name, l.amount, l.note, u.name as by from payslip_lines l join users u on u.id = l.by_hand where l.org_id = $1 and l.payslip_id = $2 order by l.line_no', [o, slipId]), w = who.workings;
    related.unshift({ type: 'payslip', id: slipId! }); related.push({ type: 'employee', id: who.employee_id });
    slips.push({ stage: 'payment', state: off ? 'held' : stands ? 'done' : 'waiting', title: 'Payslip', number: who.number, date: r.pay_day, amount: who.net, who: fullName(who as never), href: `/payroll/slips/${slipId}`, entity: { type: 'payslip', id: slipId! }, docs: await docsFor(ctx, 'employee', who.employee_id), journal: null, lines: [`${money(who.gross)} before deductions`] });
    evidence.push({ what: typed.length ? 'What was entered by hand' : 'Worked out from their record', ok: true, detail: typed.length ? typed.map((t) => `${t.name} by ${t.by}${t.note ? `, ${t.note.replace(/\.$/, '')}` : ''}`).join('; ') : 'Nothing on this payslip was entered by hand' });
    evidence.push({ what: 'Bank details on the pay run', ok: !!w.account || !who.net, detail: w.account ? `The account ending ${w.account.slice(-4)}${who.bank_on && who.bank_by_name ? `. Their details were last entered by ${who.bank_by_name} on ${showDate(who.bank_on)}` : ''}` : 'There were none' });
  }
  slips.push({ stage: 'payment', state: off ? 'held' : stands ? 'done' : 'waiting', title: 'Pay run', number: r.number, date: r.pay_day, amount: all.net, who: r.sent, href: `/payroll/runs/${runId}`, entity: { type: 'pay_run', id: runId }, docs: await docsFor(ctx, 'pay_run', runId), journal: null, lines: [people(all.n), off ? 'Cancelled' : r.approver ? `Approved by ${r.approver}` : r.status === 'submitted' ? 'Waiting for approval' : 'Being checked'] });
  evidence.push({ what: 'Checked and approved by different people', ok: !!r.approved_by && !both, detail: !r.approved_by ? 'Not approved yet' : both ? `${r.approver} did both` : `${r.sent ?? 'NewBooks'} and ${r.approver}` });

  const j = await journalOf(ctx, r.journal_id), [posted] = j ? await ctx.db.q<{ date: Day; total: number }>('select j.date, (select coalesce(sum(debit),0) from journal_lines where journal_id = j.id)::bigint as total from journals j where j.org_id = $1 and j.id = $2', [o, j.id]) : [];
  if (j) { related.push({ type: 'journal', id: j.id }); slips.push({ stage: 'journal', state: off ? 'held' : 'done', title: 'In the ledger', number: j.number, date: posted.date, amount: posted.total, who: null, href: `/ledger/journals/${j.id}`, entity: { type: 'journal', id: j.id }, docs: [], journal: j, lines: ['What everybody\'s pay cost'] }); }
  else if (!off) slips.push({ stage: 'journal', state: 'waiting', title: 'In the ledger', number: null, date: null, amount: null, who: null, href: null, entity: null, docs: [], journal: null, lines: ['Posted when it is approved'] });
  if (stands) { const same = await sameAsPayslips(ctx, r); evidence.push({ what: 'The ledger agrees with the payslips', ok: same, detail: same ? `${j?.number} has exactly what the payslips add up to` : `${j?.number ?? 'The entry'} is different from the payslips` }); }

  const paid = await ctx.db.q<{ id: string; number: string; date: Day; amount: number; n: number; mine: number | null }>("select j.id, j.number, min(p.date) as date, sum(p.amount) as amount, count(*) as n, sum(p.amount) filter (where p.employee_id = $3) as mine from pay_payments p join journals j on j.id = p.journal_id where p.org_id = $1 and p.run_id = $2 and p.cancelled_on is null group by j.id having $3::uuid is null or bool_or(p.employee_id = $3) order by min(p.date), j.number", [o, runId, who?.employee_id ?? null]);
  const left = who ? who.net - sum(paid, (p) => p.mine ?? 0) : all.net - sum(paid, (p) => p.amount), name = who ? 'Their pay' : title;
  if (paid.length > 3) {
    // The bank shows a line for each person, so they are told together.
    const [b] = await ctx.db.q<{ n: number; first: Day | null; last: Day | null }>('select count(*) as n, min(date) as first, max(date) as last from bank_transactions where org_id = $1 and journal_id = any($2::uuid[])', [o, paid.map((p) => p.id)]), whole = sum(paid, (p) => p.amount), seen = b.n >= paid.length;
    slips.push({ stage: 'payment', state: 'done', title: 'Paid', number: null, date: paid.at(-1)!.date, amount: whole, who: null, href: `/payroll/runs/${runId}`, entity: { type: 'journal', id: paid[0].id }, docs: [], journal: null, lines: [`${paid.length} payments, one for each person`] });
    slips.push({ stage: 'bank', state: seen ? 'done' : 'waiting', title: 'Bank', number: null, date: b.last, amount: seen ? whole : null, who: null, href: '/banking', entity: null, docs: [], journal: null, lines: [`${b.n} of ${paid.length} on the bank statement`] });
    evidence.push({ what: `${name} seen on the bank statement`, ok: seen, detail: `${b.n} of ${paid.length} payments` });
  } else for (const p of paid) {
    const back = p.amount < 0;
    slips.push({ stage: 'payment', state: back ? 'held' : 'done', title: back ? 'Sent back by the bank' : 'Paid', number: p.number, date: p.date, amount: Math.abs(p.amount), who: null, href: `/ledger/journals/${p.id}`, entity: { type: 'journal', id: p.id }, docs: [], journal: { id: p.id, number: p.number }, lines: [who && p.n > 1 ? `${money(Math.abs(p.mine!))} of it was theirs` : people(p.n)] });
    await bankSlip(ctx, p.id, slips, evidence, back ? 'The money sent back' : paid.length > 1 ? p.number : name);
  }
  if (left > 0 && !off) {
    slips.push({ stage: 'payment', state: stands ? 'held' : 'waiting', title: 'Still to pay', number: null, date: r.bank_day, amount: left, who: null, href: null, entity: null, docs: [], journal: null, lines: [stands ? 'Ready to pay at the bank' : 'Paid once it is approved'] });
    if (!paid.length) slips.push({ stage: 'bank', state: 'waiting', title: 'Bank', number: null, date: null, amount: null, who: null, href: null, entity: null, docs: [], journal: null, lines: ['Not on a bank statement yet'] });
  }
  if (stands) evidence.push({ what: who ? 'Paid' : 'Everybody has been paid', ok: left <= 0, detail: left > 0 ? `${money(left)} is still to pay` : who ? `${money(who.net)} in all` : `${people(all.n)}, ${money(all.net)}` });
  const told = await runTold(ctx, r);
  if (told) evidence.push({ what: off ? 'HMRC told that it was cancelled' : 'Reported to HMRC', ok: told.ok, detail: told.says.replace(/\.$/, '') });
  // What was kept back is sent on by the month, so the checks look at the month this pay fell in.
  if (stands && !who) for (const kind of ['paye', 'pensions', 'pay_other'] as const) {
    const mine = (await owedOf(ctx, kind)).rows.filter((x) => x.upto >= r.pay_day && x.total > 0), end = mine[0]?.upto, xs = mine.filter((x) => x.upto === end), due = sum(xs, (x) => Math.max(0, x.left));
    if (xs.length) evidence.push({ what: SENT[kind], ok: !due, detail: due ? `${money(due)} for ${xs[0].label} is due by ${showDate(xs[0].due)}` : `Everything for ${xs[0].label}, to ${listed([...new Set(xs.map((x) => x.to))])}` });
  }
  return finish(ctx, who ? `Payslip for ${fullName(who as never)}` : title, who ? title : r.schedule.name, slips, evidence, related);
}

/** The payslips behind a pay run or one person's pay, for a pack of evidence. */
export async function payFiles(ctx: Ctx, type: string, id: string, t: Trail): Promise<{ name: string; data: string | Uint8Array }[]> {
  const run = t.related.find((x) => x.type === 'pay_run')?.id, slip = t.related.find((x) => x.type === 'payslip')?.id;
  if (!run) return [];
  // The reports as HMRC has them, and only the person asked about when it is one payslip.
  const told = await runTold(ctx, await one<Run>(ctx, 'select * from pay_runs where org_id = $1 and id = $2', [ctx.org.id, run])), who = t.related.find((x) => x.type === 'employee')?.id, reports: { name: string; data: string }[] = [];
  for (const f of told?.sent ?? []) {
    if (f.status === 'refused' || !f.body) continue;
    const r = readReport(f.body), places = slip ? (await placesOf(ctx, f.id)).filter((p) => p.employee_id === who).map((p) => p.place) : null, people = places ? r.people.filter((p) => places.includes(p.place)) : r.people;
    if (people.length) reports.push({ name: `HMRC ${f.title}.csv`, data: reportCsv({ ...r, people }) });
  }
  if (slip) {
    const p = await payslipPaper(ctx, slip), { workings: w } = await one<{ workings: Workings }>(ctx, 'select workings from payslips where org_id = $1 and id = $2', [ctx.org.id, slip]);
    return [{ name: 'Payslip.pdf', data: p.data }, { name: 'How it was worked out.csv', data: toCsv([['Part', 'Step', 'Amount', 'Detail'], ...(w.steps ?? []).flatMap((x) => x.steps.flatMap((s) => [[x.title, s.label, s.amount === undefined ? null : s.amount / 100, s.note ?? ''], ...(s.items ?? []).map((i) => [x.title, `${s.label}: ${i.text}`, i.amount / 100, ''])]))]) }, ...reports];
  }
  const rows = await ctx.db.q<Record<string, any>>("select e.number, e.first_names || ' ' || e.last_name as name, d.name as department, s.* from payslips s join employees e on e.id = s.employee_id left join departments d on d.id = s.department_id where s.org_id = $1 and s.run_id = $2 order by e.number", [ctx.org.id, run]);
  const cols: [string, string][] = [['Pay before deductions', 'gross'], ['Taxable pay', 'taxable'], ['Tax', 'tax'], ['National Insurance', 'ni_employee'], ['Student loan', 'student'], ['Postgraduate loan', 'postgrad'], ['Pension', 'pension_employee'], ['Orders', 'taken'], ['Other deductions', 'deducted'], ['Paid to them', 'net'], ['Employer National Insurance', 'ni_employer'], ['Employer pension', 'pension_employer']];
  const line = (first: unknown[], of: (k: string) => number) => [...first, ...cols.map(([, k]) => of(k) / 100)] as (string | number | null)[];
  return [{ name: 'Pay by person.csv', data: toCsv([['Number', 'Name', 'Department', 'Tax code', 'National Insurance letter', ...cols.map(([x]) => x)], ...rows.map((x) => line([x.number, x.name, x.department, `${x.tax_code}${x.tax_week1 ? ' X' : ''}`, x.ni_letter], (k) => x[k])), line(['Total', '', '', '', ''], (k) => sum(rows, (x) => x[k]))]) },
    ...(rows.length ? [{ name: 'Payslips.pdf', data: (await payslipsPaper(ctx, run)).data }] : []), ...reports];
}
