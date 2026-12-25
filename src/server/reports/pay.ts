import type { Ctx } from '../context';
import { compared, runName } from '../domain/payroll';
import { STANDS } from '../domain/pay-records';
import { OURS, Owes, Statement, owedOf } from '../domain/pay-owed';
import { LEAVE, Leave, workDays } from '../payroll/leave';
import { taxYear } from '../payroll/calendar';
import { Report, col, make } from './types';
import { againstBudget } from './variance';
import { Day, addDays } from '@/lib/dates';
import { money, sum } from '@/lib/money';

/** SQL: approved runs paid in the dates asked for. */
const PAID = `r.status in ${STANDS} and r.pay_day between $2 and $3`;
const NAME = "e.first_names || ' ' || e.last_name", BY_NAME = 'lower(e.last_name), lower(e.first_names), e.number';
/** What a payslip cost on top of pay before deductions, less the £1 an employer may keep for each order. */
const FEES = '(select coalesce(sum(o.fee),0) from payslip_orders o where o.payslip_id = s.id)';
const n = (k: number, one: string, many = `${one}s`) => `${k.toLocaleString('en-GB')} ${k === 1 ? one : many}`;
const person = (r: { employee_id?: string }) => (r.employee_id ? `/payroll/people/${r.employee_id}` : null);
const owing = (s: Statement, at: Day) => s.rows.filter((x) => x.left || taxYear(x.upto) === taxYear(at));
const late = (xs: { left: number; due: Day }[], today: Day): string => { const l = xs.filter((x) => x.left > 0 && x.due < today); return l.length ? `, and ${money(sum(l, (x) => x.left))} of it is late` : ''; };

/** Reports on pay. Only people who may see payroll can open them, and the assistant never reads them. */
export const PAY: Report[] = [
  { id: 'pay-runs', area: 'Payroll', title: 'Pay runs', what: 'What each run paid, took and cost', needs: ['range'], allow: 'payroll.view', module: 'payroll', async run(ctx, p) {
    const rows = (await ctx.db.q<any>(`select r.*, to_jsonb(x) as schedule, count(s.id) as people, sum(s.gross) as gross, sum(s.tax) as tax, sum(s.ni_employee) as ni, sum(s.pension_employee) as pension, sum(s.student + s.postgrad + s.taken + s.deducted) as other, sum(s.net) as net, sum(s.ni_employer + s.class1a) - r.allowance + r.levy as er_ni, sum(s.pension_employer) as er_pension, r.recovered + r.compensation + sum(${FEES}) as back from pay_runs r join pay_schedules x on x.id = r.schedule_id join payslips s on s.run_id = r.id where r.org_id = $1 and ${PAID} group by r.id, x.id order by r.pay_day, r.number`, [ctx.org.id, p.from, p.to])).map((r) => ({ ...r, what: runName(r, r.schedule), cost: r.gross + r.er_ni + r.er_pension - r.back }));
    const t = (k: string) => sum(rows, (r) => r[k]);
    return make(rows, [col('number', 'Pay run'), col('what', 'For'), col('pay_day', 'Pay day', 'date'), col('people', 'People', 'count'), col('gross', 'Pay before deductions', 'money'), col('tax', 'Tax', 'money'), col('ni', 'National Insurance', 'money'), col('pension', 'Pension', 'money'), col('other', 'Other', 'money'), col('net', 'Take-home pay', 'money'), col('er_ni', 'Employer\'s National Insurance', 'money'), col('er_pension', 'Employer\'s pension', 'money'), col('cost', 'Cost', 'money')],
      { href: (r) => `/payroll/runs/${r.id}`, total: ['gross', 'tax', 'ni', 'pension', 'other', 'net', 'er_ni', 'er_pension', 'cost'], headline: rows.length ? `${rows.length === 1 ? 'One run' : `${rows.length} runs`} paid people ${money(t('net'))} and cost ${money(t('cost'))}` : 'Nobody was paid in these dates', notes: rows.length ? ['Employer\'s National Insurance is after Employment Allowance, with any Apprenticeship Levy.', 'The cost takes off family leave pay reclaimed from HMRC, and any £1 kept for sending on a deduction.'] : undefined });
  } },
  { id: 'pay-by-person', area: 'Payroll', title: 'Pay by person', what: 'What each person earned, what was taken, and what they cost', needs: ['range', 'department'], allow: 'payroll.view', module: 'payroll', async run(ctx, p) {
    const rows = (await ctx.db.q<any>(`select e.id as employee_id, e.number, ${NAME} as name, d.name as department, sum(s.gross) as gross, sum(s.taxable) as taxable, sum(s.tax) as tax, sum(s.ni_employee) as ni, sum(s.student + s.postgrad) as loans, sum(s.pension_employee) as pension, sum(s.taken + s.deducted) as other, sum(s.net) as net, sum(s.gross + s.ni_employer + s.class1a + s.pension_employer - ${FEES}) as cost from payslips s join pay_runs r on r.id = s.run_id join employees e on e.id = s.employee_id left join departments d on d.id = s.department_id where s.org_id = $1 and ${PAID} and ($4::uuid is null or s.department_id = $4) group by e.id, d.name order by ${BY_NAME}, d.name`, [ctx.org.id, p.from, p.to, p.department ?? null]));
    const who = new Set(rows.map((r) => r.employee_id)).size;
    return make(rows, [col('number', 'Number'), col('name', 'Name'), col('department', 'Department'), col('gross', 'Pay before deductions', 'money'), col('taxable', 'Taxed pay', 'money'), col('tax', 'Tax', 'money'), col('ni', 'National Insurance', 'money'), col('loans', 'Student loan', 'money'), col('pension', 'Pension', 'money'), col('other', 'Other', 'money'), col('net', 'Take-home pay', 'money'), col('cost', 'Cost', 'money')],
      { href: person, total: ['gross', 'taxable', 'tax', 'ni', 'loans', 'pension', 'other', 'net', 'cost'], headline: who ? `${n(who, 'person was', 'people were')} paid ${money(sum(rows, (r) => r.net))}` : 'Nobody was paid in these dates', notes: rows.length ? ['The cost is before Employment Allowance and anything reclaimed from HMRC, because those belong to the whole organisation.'] : undefined });
  } },
  { id: 'pay-changes', area: 'Payroll', title: 'Pay compared with last time', what: 'Whose pay changed, and which part of it', needs: ['range'], allow: 'payroll.view', module: 'payroll', async run(ctx, p) {
    const runs = await ctx.db.q<any>(`select r.*, to_jsonb(x) as schedule from pay_runs r join pay_schedules x on x.id = r.schedule_id where r.org_id = $1 and ${PAID} and r.kind = 'regular' order by r.pay_day, r.number`, [ctx.org.id, p.from, p.to]), rows: any[] = [];
    for (const r of runs) for (const x of await compared(ctx, r.id)) rows.push({ ...x, run: runName(r, r.schedule), more: (x.now ?? 0) - (x.was ?? 0), said: x.why.join('. ') });
    const more = sum(rows, (r) => r.more);
    return make(rows, [col('name', 'Name'), col('run', 'For'), col('was', 'Last time', 'money'), col('now', 'This time', 'money'), col('more', 'Difference', 'money'), col('said', 'What changed')],
      { href: (r) => (r.slipId ? `/payroll/slips/${r.slipId}` : `/payroll/people/${r.employeeId}`), total: ['was', 'now', 'more'], headline: !runs.length ? 'Nobody was paid in these dates' : rows.length ? `Pay changed for ${n(new Set(rows.map((r) => r.employeeId)).size, 'person', 'people')}, ${more ? `${money(Math.abs(more))} ${more > 0 ? 'more' : 'less'} in all` : 'and came to the same in all'}` : 'Everybody was paid the same as last time', notes: rows.length ? ['Pay is before deductions. Anybody missing from this list had the same pay as last time.'] : undefined });
  } },
  { id: 'pay-cost', area: 'Payroll', title: 'Pay against budget', what: 'What each department\'s people cost, against its budget', needs: ['range'], allow: 'payroll.view', module: 'payroll', async run(ctx, p) {
    const mine = new Map((await ctx.db.q<{ id: string; control: string }>("select id, control from accounts where org_id = $1 and control in ('salaries','employer_ni','employer_pension')", [ctx.org.id])).map((a) => [a.id, a.control])), by = new Map<string, any>();
    for (const r of await againstBudget(ctx, p.from, p.to, { byDepartment: true })) {
      const k = mine.get(r.accountId);
      if (!k) continue;
      const v = by.get(r.departmentId ?? '') ?? by.set(r.departmentId ?? '', { id: r.departmentId, name: r.department ?? 'The organisation as a whole', salaries: 0, employer_ni: 0, employer_pension: 0, budget: 0, actual: 0 }).get(r.departmentId ?? '');
      v[k] += r.actual; v.actual += r.actual; v.budget += r.budget;
    }
    const rows = [...by.values()].filter((v) => v.actual || v.budget).sort((a, b) => Number(!a.id) - Number(!b.id) || a.name.localeCompare(b.name)).map((v) => ({ ...v, diff: v.budget - v.actual })), left = sum(rows, (r) => r.diff);
    return make(rows, [col('name', 'Department'), col('salaries', 'Pay', 'money'), col('employer_ni', 'Employer\'s National Insurance', 'money'), col('employer_pension', 'Employer\'s pension', 'money'), col('actual', 'Cost', 'money'), col('budget', 'Budget', 'money'), col('diff', 'Left, or over if negative', 'money')],
      { total: ['salaries', 'employer_ni', 'employer_pension', 'actual', 'budget', 'diff'], headline: !rows.length ? 'Nothing was spent on pay' : sum(rows, (r) => r.budget) ? `Pay cost ${money(sum(rows, (r) => r.actual))}, ${left ? `${money(Math.abs(left))} ${left > 0 ? 'less' : 'more'} than budgeted` : 'exactly as budgeted'}` : `Pay cost ${money(sum(rows, (r) => r.actual))}. No budget has been set for it` });
  } },
  { id: 'hmrc-by-month', area: 'Payroll', title: 'Owed to HMRC for pay', what: 'Tax and National Insurance for each tax month, and what has been paid', needs: ['date'], allow: 'payroll.view', module: 'payroll', async run(ctx, p) {
    const s = await owedOf(ctx, 'paye', p.at), part = (x: Statement['rows'][number], ...names: string[]) => sum(x.parts.filter((y) => names.includes(y.name)), (y) => y.amount);
    const rows = owing(s, p.at).map((x) => { const tax = part(x, 'Income tax'), ee = part(x, 'National Insurance from employees'), er = part(x, 'National Insurance from the employer'), loans = part(x, 'Student loans'); return { ...x, tax, ee, er, loans, rest: x.total - tax - ee - er - loans, paid: x.total - x.left }; });
    return make(rows, [col('label', 'Tax month'), col('tax', 'Income tax', 'money'), col('ee', 'Employees\' National Insurance', 'money'), col('er', 'Employer\'s National Insurance', 'money'), col('loans', 'Student loans', 'money'), col('rest', 'Allowance, levy and reclaims', 'money'), col('total', 'Total', 'money'), col('paid', 'Paid', 'money'), col('left', 'Still owed', 'money'), col('due', 'Due', 'date')],
      { href: () => '/payroll/owed', total: ['tax', 'ee', 'er', 'loans', 'rest', 'total', 'paid', 'left'], headline: s.left > 0 ? `${money(s.left)} is owed to HMRC${late(rows, ctx.today)}` : s.left < 0 ? `HMRC has been paid ${money(-s.left)} more than was owed` : 'Nothing is owed to HMRC for pay' });
  } },
  { id: 'pension-contributions', area: 'Payroll', title: 'Pension contributions', what: 'Each person\'s contributions, the way a pension provider asks for them', needs: ['range'], allow: 'payroll.view', module: 'payroll', async run(ctx, p) {
    const rows = (await ctx.db.q<any>(`select s.id, e.id as employee_id, e.number, ${NAME} as name, e.nino, r.kind, r.starts_on, r.ends_on, r.pay_day, to_jsonb(x) as schedule, s.pension_on, s.pension_employee, s.pension_employer, s.pension_employee + s.pension_employer as both from payslips s join pay_runs r on r.id = s.run_id join pay_schedules x on x.id = r.schedule_id join employees e on e.id = s.employee_id where s.org_id = $1 and ${PAID} and (s.pension_employee <> 0 or s.pension_employer <> 0) order by r.pay_day, r.number, ${BY_NAME}`, [ctx.org.id, p.from, p.to])).map((r) => ({ ...r, what: runName(r, r.schedule) }));
    return make(rows, [col('number', 'Number'), col('name', 'Name'), col('nino', 'NI number'), col('what', 'For'), col('pay_day', 'Pay day', 'date'), col('pension_on', 'Worked out on', 'money'), col('pension_employee', 'From them', 'money'), col('pension_employer', 'From the employer', 'money'), col('both', 'Total', 'money')],
      { href: (r) => `/payroll/slips/${r.id}`, total: ['pension_on', 'pension_employee', 'pension_employer', 'both'], headline: rows.length ? `${money(sum(rows, (r) => r.both))} of contributions for ${n(new Set(rows.map((r) => r.employee_id)).size, 'person', 'people')}` : 'No pension contributions were made in these dates' });
  } },
  { id: 'pay-deductions', area: 'Payroll', title: 'Deductions to send on', what: 'What was taken from pay for courts, councils and others, and what has been sent', needs: ['date'], allow: 'payroll.view', module: 'payroll', async run(ctx, p) {
    const s = await owedOf(ctx, 'pay_other', p.at), who = new Map((await ctx.db.q<{ id: string; name: string }>(`select o.id, ${NAME} as name from employee_orders o join employees e on e.id = o.employee_id where o.org_id = $1`, [ctx.org.id])).map((x) => [x.id, x.name]));
    const rows = owing(s, p.at).map((x) => ({ ...x, person: who.get(x.whose) ?? null, paid: x.total - x.left }));
    return make(rows, [col('to', 'To'), col('reference', 'Reference'), col('person', 'Taken from'), col('label', 'Month'), col('total', 'Taken', 'money'), col('paid', 'Sent', 'money'), col('left', 'Still to send', 'money'), col('due', 'Send by', 'date')],
      { href: () => '/payroll/owed', total: ['total', 'paid', 'left'], headline: s.left > 0 ? `${money(s.left)} is still to be sent on${late(rows, ctx.today)}` : rows.length ? 'Everything taken from pay has been sent on' : 'Nothing has been taken from pay for anybody else' });
  } },
  { id: 'pay-ledger', area: 'Payroll', title: 'Payslips against the ledger', what: 'Proof that each payroll account holds what the payslips say', needs: ['range'], allow: 'payroll.view', module: 'payroll', async run(ctx, p) {
    const rows = await payLedger(ctx, p.from, p.to), off = rows.filter((r) => r.off).length;
    return make(rows, [col('code', 'Code'), col('name', 'Account'), col('slips', 'From payslips', 'money'), col('paid', 'Paid', 'money'), col('hand', 'Entered by hand', 'money'), col('ledger', 'Change in the ledger', 'money'), col('off', 'Difference', 'money')],
      { href: (r) => `/ledger/accounts/${r.id}?from=${p.from}&to=${p.to}`, headline: off ? `${n(off, 'account')} ${off === 1 ? 'doesn\'t' : 'don\'t'} agree with the payslips` : 'Every account agrees with the payslips', notes: ['Costs are shown as they were spent. Amounts owed are shown as they went up, less what was paid.'] });
  } },
  { id: 'starters-leavers', area: 'Payroll', title: 'Starters and leavers', what: 'Who joined and who left', needs: ['range'], allow: 'payroll.view', module: 'payroll', async run(ctx, p) {
    const rows = await ctx.db.q<any>(`select e.id as employee_id, e.number, ${NAME} as name, e.job, (select d.name from employee_pay y left join departments d on d.id = y.department_id where y.employee_id = e.id order by y.from_date desc limit 1) as department, e.started_on, e.left_on from employees e where e.org_id = $1 and (e.started_on between $2 and $3 or e.left_on between $2 and $3) order by least(case when e.started_on >= $2 then e.started_on end, e.left_on), ${BY_NAME}`, [ctx.org.id, p.from, p.to]);
    const came = rows.filter((r) => r.started_on >= p.from && r.started_on <= p.to).length, went = rows.filter((r) => r.left_on && r.left_on >= p.from && r.left_on <= p.to).length;
    return make(rows, [col('number', 'Number'), col('name', 'Name'), col('job', 'Job'), col('department', 'Department'), col('started_on', 'Started', 'date'), col('left_on', 'Left', 'date')], { href: person, headline: rows.length ? `${came ? n(came, 'person', 'people') : 'Nobody'} started and ${went || 'nobody'} left` : 'Nobody started or left in these dates' });
  } },
  { id: 'time-away', area: 'Payroll', title: 'Time away', what: 'Sickness, family leave and unpaid leave, in days they would have worked', needs: ['range', 'department'], allow: 'payroll.view', module: 'payroll', async run(ctx, p) {
    const all = await ctx.db.q<any>(`select a.id, a.kind, a.starts_on, a.ends_on, e.id as employee_id, ${NAME} as name, (select jsonb_agg(jsonb_build_object('from', y.from_date, 'works', y.works, 'dept', y.department_id, 'name', d.name) order by y.from_date) from employee_pay y left join departments d on d.id = y.department_id where y.employee_id = e.id) as pay, coalesce((select sum(l.amount) from payslip_lines l join payslips s on s.id = l.payslip_id join pay_runs r on r.id = s.run_id where l.absence_id = a.id and l.kind <> 'away' and ${PAID}), 0) as paid from absences a join employees e on e.id = a.employee_id where a.org_id = $1 and not a.void and a.starts_on <= $3 and coalesce(a.ends_on, $4) >= $2 order by a.starts_on, ${BY_NAME}, a.id`, [ctx.org.id, p.from, p.to, ctx.today]);
    const rows = all.map((a) => {
      const from = a.starts_on > p.from ? a.starts_on : p.from, to = [a.ends_on ?? ctx.today, p.to, ctx.today].sort()[0] as Day, pay = (a.pay ?? []) as { from: Day; works: string; dept: string | null; name: string | null }[];
      const days = sum(pay, (y) => { const i = pay.indexOf(y), next = pay[i + 1] && addDays(pay[i + 1].from, -1); return workDays([...y.works].map(Number), i && y.from > from ? y.from : from, next && next < to ? next : to); }), now = [...pay].reverse().find((y) => y.from <= to) ?? pay[0];
      return { ...a, what: LEAVE[a.kind as Leave].name, department: now?.name ?? null, dept: now?.dept ?? null, days };
    }).filter((r) => !p.department || r.dept === p.department);
    return make(rows, [col('name', 'Name'), col('department', 'Department'), col('what', 'Why'), col('starts_on', 'From', 'date'), col('ends_on', 'To', 'date'), col('days', 'Days', 'count'), col('paid', 'Statutory pay', 'money')],
      { href: person, total: ['days', 'paid'], headline: rows.length ? `${n(new Set(rows.map((r) => r.employee_id)).size, 'person was', 'people were')} away for ${n(sum(rows, (r) => r.days), 'working day')}` : 'Nobody was away in these dates' });
  } },
];

export interface PayLedger { id: string; code: string; name: string; slips: number; paid: number; hand: number; ledger: number; off: number }
/** Each payroll account over some dates: what its payslips and payments come to, and what the ledger did. A run cancelled later comes out on the day its entry was reversed. */
export async function payLedger(ctx: Ctx, from: Day, to: Day): Promise<PayLedger[]> {
  const p = [ctx.org.id, from, to], accounts = await ctx.db.q<{ id: string; code: string; name: string; control: string; type: string }>("select distinct on (control) id, code, name, control, type from accounts where org_id = $1 and control in ('wages','paye','pensions','pay_other','salaries','employer_ni','employer_pension') order by control, code", [ctx.org.id]);
  const [s] = await ctx.db.q<Record<string, number>>(`with run as (select r.*, 1 as way from pay_runs r join journals j on j.id = r.journal_id where r.org_id = $1 and j.date between $2 and $3 union all select r.*, -1 from pay_runs r join journals j on j.id = r.journal_id join journals b on b.id = j.reversed_by where r.org_id = $1 and b.date between $2 and $3),
      slip as (select r.way, s.*, ${FEES} as fees, (select coalesce(sum(l.amount),0) from payslip_lines l where l.payslip_id = s.id and l.account_id is not null and l.kind <> 'deduct') as elsewhere, (select coalesce(-sum(l.amount),0) from payslip_lines l where l.payslip_id = s.id and l.account_id is null and l.kind = 'deduct') as held from run r join payslips s on s.run_id = r.id),
      side as (select coalesce(sum(way * allowance),0) as allowance, coalesce(sum(way * (recovered + compensation)),0) as back, coalesce(sum(way * levy),0) as levy from run)
    select coalesce(sum(way * (gross - elsewhere - fees)),0) - max(back) as salaries, coalesce(sum(way * (ni_employer + class1a)),0) - max(allowance) + max(levy) as employer_ni, coalesce(sum(way * pension_employer),0) as employer_pension, coalesce(sum(way * (tax + ni_employee + ni_employer + class1a + student + postgrad)),0) - max(allowance) - max(back) + max(levy) as paye,
      coalesce(sum(way * (pension_employee + pension_employer)),0) as pensions, coalesce(sum(way * (taken - fees + held)),0) as pay_other, coalesce(sum(way * net),0) as wages from side left join slip on true`, p);
  const paid = new Map((await ctx.db.q<{ kind: Owes | 'wages'; amount: number }>('select kind, sum(amount) as amount from (select kind, amount from pay_payments where org_id = $1 and date between $2 and $3 union all select p.kind, -p.amount from pay_payments p join journals j on j.id = p.cancel_journal_id where p.org_id = $1 and j.date between $2 and $3) q group by kind', p)).map((x) => [x.kind as string, x.amount]));
  const led = new Map((await ctx.db.q<{ id: string; all: number; ours: number }>(`select l.account_id as id, sum(l.debit - l.credit) as all, coalesce(sum(l.debit - l.credit) filter (where ${OURS}),0) as ours from journal_lines l join journals j on j.id = l.journal_id where j.org_id = $1 and j.status = 'posted' and j.date between $2 and $3 and l.account_id = any($4::uuid[]) group by 1`, [...p, accounts.map((a) => a.id)])).map((x) => [x.id, x]));
  return accounts.sort((a, b) => Number(b.type === 'expense') - Number(a.type === 'expense') || a.code.localeCompare(b.code)).map((a) => {
    const way = a.type === 'expense' ? 1 : -1, l = led.get(a.id) ?? { all: 0, ours: 0 }, slips = s[a.control] ?? 0, out = paid.get(a.control) ?? 0;
    return { id: a.id, code: a.code, name: a.name, slips, paid: out, hand: way * (l.all - l.ours), ledger: way * l.all, off: way * l.ours - slips + out };
  });
}
