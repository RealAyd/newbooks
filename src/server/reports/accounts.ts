import { Ctx, UserError } from '../context';
import { one } from '../core';
import { Account, FS, FsLine, Statement, activity, balanceSheet, lineLabel, periods, profitAndLoss, trialBalance, yearOf } from '../domain/ledger';
import { advanceMovement, offSchedule, says } from '../domain/advance';
import { controlChecks } from '../domain/close';
import { MOST, Report, Result, Row, Value, col, cutOff, make } from './types';
import { againstBudget, explainMovement } from './variance';
import { addDays, Day, showDate, showMon } from '@/lib/dates';
import { money, sum } from '@/lib/money';

const ledger = (id: string, p: { from: Day; to: Day }) => (id ? `/ledger/accounts/${id}?from=${p.from}&to=${p.to}` : null);
/** Budgets as a statement, so they line up with the actual one. */
export async function statements(ctx: Ctx, from: Day, to: Day, department?: string | null): Promise<{ actual: Statement; budget: Statement }> {
  const acts = await activity(ctx, from, to, department), plan = new Map<string, number>();
  for (const b of await againstBudget(ctx, from, to, { departmentId: department })) plan.set(b.accountId, b.budget);
  return { actual: profitAndLoss(acts), budget: profitAndLoss(acts.map((a) => ({ ...a, amount: plan.get(a.id) ?? 0 }))) };
}
/** A result in words: "operating loss of £120.00", or "surplus of £120.00" where there is no profit to speak of. */
export const resultWords = (ctx: Ctx, n: number, round = false): string => `${ctx.org.sector === 'business' ? `operating ${n < 0 ? 'loss' : 'profit'}` : n < 0 ? 'deficit' : 'surplus'} of ${money(Math.abs(n), { round })}`;
export const capital = (s: string): string => s[0].toUpperCase() + s.slice(1);
const SUBTOTAL: Partial<Record<FsLine, [string, keyof Statement]>> = { cost_of_sales: ['Gross profit', 'gross'], depreciation: ['Operating profit', 'operating'], tax: ['Profit after tax', 'afterTax'] };

async function profitReport(ctx: Ctx, p: { from: Day; to: Day; department?: string | null }): Promise<Result> {
  const y = yearOf(ctx, p.to), now = await statements(ctx, p.from, p.to, p.department), ytd = await statements(ctx, y.start, p.to, p.department);
  const sets = [now.actual, now.budget, ytd.actual, ytd.budget], rows: Row[] = [];
  const cells = (label: string, v: number[]): Record<string, Value> => ({ name: label, actual: v[0], budget: v[1], diff: v[0] - v[1], ytd: v[2], ytdBudget: v[3], ytdDiff: v[2] - v[3] });
  for (const [i, line] of now.actual.rows.entries()) {
    const at = sets.map((s) => s.rows[i]), names = new Map<string, { code: string; name: string }>();
    for (const s of at) for (const a of s.accounts) names.set(a.id, a);
    if (!names.size && !SUBTOTAL[line.line]) continue;
    if (names.size) {
      const label = lineLabel(ctx, line.line);
      rows.push({ cells: { name: label }, style: 'head' });
      for (const [id, a] of [...names].sort((x, z) => x[1].code.localeCompare(z[1].code))) rows.push({ cells: { code: a.code, ...cells(a.name, at.map((s) => s.accounts.find((x) => x.id === id)?.amount ?? 0)) }, href: ledger(id, p) });
      if (names.size > 1) rows.push({ cells: cells(`Total ${label.toLowerCase().replace(/^it /, 'IT ')}`, at.map((s) => s.amount)), style: 'sub' });
    }
    const t = SUBTOTAL[line.line];
    if (t && !(line.line === 'cost_of_sales' && ctx.org.sector !== 'business')) rows.push({ cells: cells(ctx.org.sector === 'business' ? t[0] : t[0].replace('Operating profit', 'Surplus').replace('Profit after tax', 'Surplus after tax'), sets.map((s) => s[t[1]] as number)), style: 'total' });
  }
  const last = rows.findLastIndex((r) => r.style === 'total');
  if (ctx.org.sector !== 'business' && !now.actual.rows.find((r) => r.line === 'tax')!.amount && last > 0) rows.splice(last, 1);
  return { cols: [col('code', 'Code'), col('name', 'Account'), col('actual', 'Actual', 'money'), col('budget', 'Budget', 'money'), col('diff', 'Difference', 'money'), col('ytd', 'Year to date', 'money'), col('ytdBudget', 'Budget to date', 'money'), col('ytdDiff', 'Difference', 'money')], rows,
    headline: `${capital(resultWords(ctx, now.actual.operating))} against a budgeted ${resultWords(ctx, now.budget.operating).replace('operating ', '')}`, notes: ['Income is positive and costs are negative. A negative difference is worse for profit.', 'Budgets are for whole months, so a period that starts or ends part way through one leaves that month out.'] };
}

export const ACCOUNTS: Report[] = [
  { id: 'profit-and-loss', area: 'Accounts', title: 'Profit and loss', what: 'Income and costs against budget, for the period and the year so far', needs: ['range', 'department'], allow: 'ledger.view', run: profitReport },
  { id: 'balance-sheet', area: 'Accounts', title: 'Balance sheet', what: 'What the organisation owns and owes on a date, against the start of the year', needs: ['date'], allow: 'ledger.view', async run(ctx, p) {
    const y = yearOf(ctx, p.at), now = await balanceSheet(ctx, p.at), then = await balanceSheet(ctx, addDays(y.start, -1)), rows: Row[] = [];
    now.rows.forEach((line, i) => {
      const was = then.rows[i], names = new Map<string, { code: string; name: string }>();
      for (const a of [...line.accounts, ...was.accounts]) names.set(a.id || a.name, a);
      if (line.line === 'equity') rows.push({ cells: { name: 'Net assets', now: now.netAssets, then: then.netAssets, change: now.netAssets - then.netAssets }, style: 'total' });
      if (!names.size) return;
      rows.push({ cells: { name: line.label }, style: 'head' });
      for (const [id, a] of names) { const v = (s: typeof line) => s.accounts.find((x) => (x.id || x.name) === id)?.amount ?? 0; rows.push({ cells: { code: a.code, name: a.name, now: v(line), then: v(was), change: v(line) - v(was) }, href: a.code ? ledger(id, { from: y.start, to: p.at }) : '/reports/profit-and-loss' }); }
      rows.push({ cells: { name: `Total ${line.label.toLowerCase()}`, now: line.amount, then: was.amount, change: line.amount - was.amount }, style: line.line === 'equity' ? 'total' : 'sub' });
    });
    return { cols: [col('code', 'Code'), col('name', 'Account'), col('now', showDate(p.at), 'money'), col('then', showDate(addDays(y.start, -1)), 'money'), col('change', 'Change', 'money')], rows, headline: `Net assets of ${money(now.netAssets)}. ${now.balances ? 'It balances.' : 'It does not balance.'}`, notes: ['Amounts owed are negative.'] };
  } },
  { id: 'trial-balance', area: 'Accounts', title: 'Trial balance', what: 'Every account and its balance on a date', needs: ['date'], allow: 'ledger.view', async run(ctx, p) {
    const y = yearOf(ctx, p.at), tb = (await trialBalance(ctx, p.at)).filter((a) => a.balance);
    return make(tb.map((a) => ({ ...a, debit: a.balance > 0 ? a.balance : null, credit: a.balance < 0 ? -a.balance : null })), [col('code', 'Code'), col('name', 'Account'), col('debit', 'Debit', 'money'), col('credit', 'Credit', 'money')], { href: (a) => ledger(a.id, { from: y.start, to: p.at }), total: ['debit', 'credit'] });
  } },
  { id: 'general-ledger', area: 'Accounts', title: 'Account transactions', what: 'Everything posted to one account, with a running balance', needs: ['range', 'account'], allow: 'ledger.view', async run(ctx, p) {
    if (!p.account) throw new UserError('Choose an account.');
    const a = await one<Account>(ctx, 'select * from accounts where org_id = $1 and id = $2', [ctx.org.id, p.account], 'Choose an account.');
    const yearly = a.type === 'income' || a.type === 'expense' ? yearOf(ctx, p.from).start : '0001-01-01', sign = ['liability', 'equity', 'income'].includes(a.type) ? -1 : 1;
    const [{ opening }] = await ctx.db.q<{ opening: number }>('select coalesce(sum(amount),0) as opening from ledger_totals where org_id = $1 and account_id = $2 and date < $3 and date >= $4', [ctx.org.id, p.account, p.from, yearly]);
    const ls = await ctx.db.q<any>('select l.*, s.name as supplier, c.name as customer, d.name as department from ledger_lines l left join suppliers s on s.id = l.supplier_id left join customers c on c.id = l.customer_id left join departments d on d.id = l.department_id where l.org_id = $1 and l.account_id = $2 and l.date between $3 and $4 order by l.date, l.number, l.line_no', [ctx.org.id, p.account, p.from, p.to]);
    let run = sign * opening || 0;
    const rows: Row[] = [{ cells: { date: p.from, description: 'Brought forward', balance: run }, style: 'sub' }];
    for (const l of ls) { run += sign * l.amount; rows.push({ cells: { date: l.date, number: l.number, description: l.description ?? l.journal_description, party: l.supplier ?? l.customer, department: l.department, debit: l.debit || null, credit: l.credit || null, balance: run }, href: `/ledger/journals/${l.journal_id}` }); }
    return { cols: [col('date', 'Date', 'date'), col('number', 'Journal'), col('description', 'Description'), col('party', 'Supplier or customer'), col('department', 'Department'), col('debit', 'Debit', 'money'), col('credit', 'Credit', 'money'), col('balance', 'Balance', 'money')], rows, total: { date: p.to, description: 'Carried forward', debit: sum(ls, (l) => l.debit), credit: sum(ls, (l) => l.credit), balance: run }, headline: `${a.code} ${a.name}` };
  } },
  { id: 'account-movement', area: 'Accounts', title: 'Movement on an account', what: 'What moved a balance between two dates, grouped by what it was', needs: ['range', 'account'], allow: 'ledger.view', async run(ctx, p) {
    if (!p.account) throw new UserError('Choose an account.');
    const m = await explainMovement(ctx, p.account, p.from, p.to);
    return { cols: [col('what', 'What moved it'), col('count', 'Entries', 'count'), col('amount', 'Amount', 'money')], rows: [{ cells: { what: `Balance on ${showDate(addDays(p.from, -1))}`, amount: m.opening }, style: 'sub' }, ...m.rows.map((r): Row => ({ cells: { what: r.what, count: r.count, amount: r.amount }, href: r.count === 1 ? r.links[0]?.href : ledger(m.account.id, p) }))], total: { what: `Balance on ${showDate(p.to)}`, amount: m.closing }, headline: `${m.account.name} went from ${money(m.opening)} to ${money(m.closing)}${m.closing === m.opening ? '' : `, ${m.closing > m.opening ? 'up' : 'down'} ${money(Math.abs(m.closing - m.opening))}`}` };
  } },
  { id: 'profit-by-month', area: 'Accounts', title: 'Profit by month', what: 'Each month of the year side by side', needs: ['date', 'department'], allow: 'ledger.view', async run(ctx, p) {
    const y = yearOf(ctx, p.at), ps = (await periods(ctx)).filter((x) => x.fy === y.fy && x.start_date <= p.at), rows: Row[] = [];
    const st: Statement[] = []; for (const x of ps) st.push(profitAndLoss(await activity(ctx, x.start_date, x.end_date, p.department)));
    const put = (label: string, f: (s: Statement) => number, style?: Row['style']) => rows.push({ cells: { name: label, ...Object.fromEntries(ps.map((x, i) => [`m${x.number}`, f(st[i])])), total: sum(st, f) }, style });
    (Object.keys(FS) as FsLine[]).filter((k) => FS[k].side === 'pl').forEach((k, i) => { if (st.some((s) => s.rows[i].amount)) put(lineLabel(ctx, k), (s) => s.rows[i].amount); const t = SUBTOTAL[k]; if (t && k !== 'tax' && (k !== 'cost_of_sales' || ctx.org.sector === 'business')) put(ctx.org.sector === 'business' ? t[0] : 'Surplus', (s) => s[t[1]] as number, 'sub'); });
    put(ctx.org.sector === 'business' ? 'Profit after tax' : 'Surplus after tax', (s) => s.afterTax, 'total');
    return { cols: [col('name', ''), ...ps.map((x) => col(`m${x.number}`, showMon(x.start_date), 'money')), col('total', 'Year so far', 'money')], rows, notes: ps.at(-1)!.end_date >= ctx.today ? [`${ps.at(-1)!.name} is not finished yet.`] : [] };
  } },
  { id: 'department-costs', area: 'Accounts', title: 'Costs by department', what: 'What each department spent against its budget', needs: ['range'], allow: 'ledger.view', async run(ctx, p) {
    const rows = (await againstBudget(ctx, p.from, p.to, { byDepartment: true })).filter((r) => r.type === 'expense' && r.code !== '9000'), by = new Map<string, { id: string | null; name: string; budget: number; actual: number; diff: number }>();
    for (const r of rows) { const k = r.departmentId ?? '', v = by.get(k) ?? { id: r.departmentId, name: r.department ?? 'No department', budget: 0, actual: 0, diff: 0 }; v.budget += r.budget; v.actual += r.actual; v.diff = v.budget - v.actual; by.set(k, v); }
    return make([...by.values()].sort((a, b) => a.name.localeCompare(b.name)).map((r) => ({ ...r, used: r.budget ? (r.actual / r.budget) * 100 : null })), [col('name', 'Department'), col('budget', 'Budget', 'money'), col('actual', 'Spent', 'money'), col('diff', 'Left, or over if negative', 'money'), col('used', 'Used', 'pct')], { total: ['budget', 'actual', 'diff'], href: (r) => (r.id ? `/reports/profit-and-loss?from=${p.from}&to=${p.to}&department=${r.id}` : null) });
  } },
  { id: 'cash-movement', area: 'Accounts', title: 'Where the cash went', what: 'Why the bank balance moved by a different amount from the profit', needs: ['range'], allow: 'ledger.view', async run(ctx, p) {
    const rows = await ctx.db.q<{ id: string; code: string; name: string; fs_line: FsLine; type: string; control: string | null; amount: number; before: number }>("select a.id, a.code, a.name, a.fs_line, a.type, a.control, coalesce(sum(l.amount) filter (where l.date between $2 and $3),0) as amount, coalesce(sum(l.amount) filter (where l.date < $2),0) as before from accounts a join ledger_totals l on l.account_id = a.id where a.org_id = $1 and l.org_id = $1 and l.date <= $3 group by a.id order by a.code", [ctx.org.id, p.from, p.to]);
    const of = (f: (r: typeof rows[number]) => boolean) => sum(rows.filter(f), (r) => r.amount), cash = rows.filter((r) => r.fs_line === 'cash'), dep = of((r) => r.fs_line === 'depreciation'), opening = sum(cash, (r) => r.before);
    const out: Row[] = [{ cells: { what: `In the bank on ${showDate(addDays(p.from, -1))}`, amount: opening }, style: 'sub' }], add = (what: string, amount: number, href?: string | null) => { if (amount) out.push({ cells: { what, amount }, href }); };
    add(ctx.org.sector === 'business' ? 'Profit after tax' : 'Surplus', -of((r) => r.type === 'income' || r.type === 'expense'), `/reports/profit-and-loss?from=${p.from}&to=${p.to}`);
    add('Depreciation, which is a cost but not a payment', dep);
    add('Fixed assets bought, less any sold', -of((r) => r.fs_line === 'fixed_assets') - dep, '/reports/asset-movements');
    // Stock that was bought and not yet sold is money spent that isn't a cost yet.
    for (const r of rows.filter((x) => x.fs_line === 'stock')) add(`${r.name} ${r.amount > 0 ? 'went up, so more money is held in it' : 'came down, so less money is held in it'}`, -r.amount, ledger(r.id, p));
    for (const r of rows.filter((x) => ['debtors', 'creditors', 'long_term', 'provisions', 'equity'].includes(x.fs_line))) {
      const v = -r.amount, more = r.type === 'asset' ? v < 0 : v > 0;
      const early = r.control === 'prepayments' ? 'paid' : r.control === 'deferred' ? 'received' : null;
      add(r.fs_line === 'equity' ? r.name : early ? `${r.name} ${more ? 'went up' : 'came down'}, because ${more ? 'more' : 'less'} was ${early} in advance` : r.type === 'asset' ? `${r.name} ${more ? 'went up, so less has been received' : 'came down, so more has been received'}` : `${r.name} ${more ? 'went up, so less has been paid' : 'came down, so more has been paid'}`, v, ledger(r.id, p));
    }
    const closing = opening + sum(cash, (r) => r.amount);
    return { cols: [col('what', ''), col('amount', 'Amount', 'money')], rows: out, total: { what: `In the bank on ${showDate(p.to)}`, amount: closing }, headline: closing === opening ? 'The bank balance did not change' : `Cash went ${closing > opening ? 'up' : 'down'} by ${money(Math.abs(closing - opening))}` };
  } },
  { id: 'paid-in-advance', area: 'Accounts', title: 'Paid in advance', what: 'Costs and income that belong to later months, what was put aside and what has been used', needs: ['range'], allow: 'ledger.view', async run(ctx, p) {
    const moved = await advanceMovement(ctx, p.from, p.to), rows: Row[] = [], said: string[] = [];
    for (const [i, a] of (await offSchedule(ctx, p.to)).entries()) {
      const kind = i ? 'income' : 'cost', some = moved.filter((d) => d.kind === kind), of = (k: 'start' | 'aside' | 'used' | 'end') => sum(some, (d) => d[k]);
      if (!some.length && !a.ledger) continue;
      rows.push({ cells: { what: a.name }, style: 'head' }, ...some.map((d): Row => ({ cells: { what: d.description, party: d.party, covers: d.stopped_on && d.stopped_on <= p.to ? `Stopped on ${showDate(d.stopped_on)}` : says(d.starts, d.ends), start: d.start, aside: d.aside, used: d.used, end: d.end }, href: `/advance/${d.id}` })));
      if (a.difference) rows.push({ cells: { what: 'Posted by journal, and not listed here', end: a.difference }, href: ledger(a.accountId, p) });
      rows.push({ cells: { what: `Total ${a.name.toLowerCase()}`, start: of('start'), aside: of('aside'), used: of('used'), end: a.ledger }, style: 'sub' });
      if (a.ledger) said.push(`${money(a.ledger)} of ${i ? 'income' : 'costs'}`);
    }
    return { cols: [col('what', 'What it is for'), col('party', 'Supplier or customer'), col('covers', 'Covers'), col('start', `At ${showDate(addDays(p.from, -1))}`, 'money'), col('aside', 'Put aside', 'money'), col('used', 'Used', 'money'), col('end', `At ${showDate(p.to)}`, 'money')], rows, headline: said.length ? `${said.join(' and ')} ${said.length > 1 ? 'were' : 'was'} waiting for later months` : 'Nothing was waiting for later months', notes: rows.length ? ['Each amount goes back to its own account month by month, by the days it covers.'] : [] };
  } },
  { id: 'control-accounts', area: 'Accounts', title: 'Control accounts', what: 'Whether each ledger total agrees to the detail behind it', needs: ['date'], allow: 'ledger.view', async run(ctx, p) {
    return make(await controlChecks(ctx, p.at), [col('name', 'Account'), col('ledger', 'Ledger', 'money'), col('detail', 'Detail', 'money'), col('difference', 'Difference', 'money')], { href: (r) => r.href, notes: ['Goods received not invoiced is always compared as it stands today.'] });
  } },
  { id: 'journals', area: 'Accounts', title: 'Journals posted', what: 'Every entry in the ledger, who prepared it and who approved it', needs: ['range'], allow: 'ledger.view', async run(ctx, p) {
    const rows = await ctx.db.q<any>(`select j.id, j.number, j.date, j.description, j.source, c.name as prepared, a.name as approved, (select sum(debit) from journal_lines l where l.journal_id = j.id) as amount from journals j left join users c on c.id = j.created_by left join users a on a.id = j.posted_by where j.org_id = $1 and j.status = 'posted' and j.date between $2 and $3 order by j.date desc, j.number desc limit ${MOST}`, [ctx.org.id, p.from, p.to]);
    return make(rows.map((r) => ({ ...r, source: SOURCES[r.source] ?? r.source, prepared: r.prepared ?? 'NewBooks', approved: r.source === 'Journal' || r.source === 'manual' ? r.approved : null })), [col('number', 'Number'), col('date', 'Date', 'date'), col('description', 'Description'), col('source', 'From'), col('prepared', 'Prepared by'), col('approved', 'Approved by'), col('amount', 'Amount', 'money')], { href: (r) => `/ledger/journals/${r.id}`, notes: cutOff(rows) });
  } },
];
export const SOURCES: Record<string, string> = { manual: 'Journal', grn: 'Goods received', ap_invoice: 'Supplier invoice', ap_credit: 'Supplier credit note', payment: 'Payment', payment_run: 'Payment run', ar_invoice: 'Sales invoice', ar_credit: 'Credit note', receipt: 'Customer receipt', write_off: 'Write-off', reversal: 'Reversal', bank: 'Bank', depreciation: 'Depreciation', disposal: 'Disposal', accrual: 'Accrual', prepayment: 'Paid in advance', vat_return: 'VAT return', bursary: 'Bursary', opening: 'Opening balances', opening_item: 'Opening balances', payroll: 'Pay run', pay_payment: 'Pay and deductions paid' };
