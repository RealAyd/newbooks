import { ROLES, UserError } from '../context';
import { EFFORT } from '../core';
import { byAccount } from '../domain/budgets';
import { contracts, noticeBy, unusedCost, worthReviewing } from '../domain/contracts';
import { fundPositions } from '../domain/education';
import { outlook } from '../domain/scenarios';
import { ctEstimate, nextVatPeriod, vatReturn } from '../domain/tax';
import { lineLabel, yearOf } from '../domain/ledger';
import { Report, Row, col, make } from './types';
import { capital, resultWords } from './accounts';
import { accountTable, explainAccount, explainResult, explainSpending, reasonsTable } from './variance';
import { addMonths, daysBetween, showDate } from '@/lib/dates';
import { money, sum } from '@/lib/money';

const LOCAL = "to_char(l.at at time zone 'Europe/London', 'DD Mon YYYY HH24:MI')";
export const VAT_BOXES = ['VAT due on sales', 'VAT due on goods from EU member states into Northern Ireland', 'Total VAT due', 'VAT reclaimed on purchases', 'VAT to pay, or to reclaim if negative', 'Sales before VAT', 'Purchases before VAT', 'Goods supplied from Northern Ireland to EU member states, before VAT', 'Goods acquired in Northern Ireland from EU member states, before VAT'];

export const CONTROL: Report[] = [
  { id: 'budget-position', area: 'Budgets', title: 'What is left to spend', what: 'Budget for the year, less what is spent, on order and requested', needs: ['department'], allow: 'budget.view', module: 'budgeting', async run(ctx, p) {
    return make((await byAccount(ctx, ctx.today, p.department)).filter((r) => r.budget || r.actual || r.committed || r.reserved), [col('department', 'Department'), col('code', 'Code'), col('name', 'Account'), col('budget', 'Budget', 'money'), col('actual', 'Spent', 'money'), col('committed', 'On order', 'money'), col('reserved', 'Requested', 'money'), col('available', 'Left', 'money')], { total: ['budget', 'actual', 'committed', 'reserved', 'available'], href: (r) => `/ledger/accounts/${r.account_id}?department=${r.department_id}` });
  } },
  { id: 'budget-variance', area: 'Budgets', title: 'Why spending differs from budget', what: 'The biggest differences, each explained from the transactions behind it', needs: ['range', 'department'], allow: 'budget.view', module: 'budgeting', async run(ctx, p) {
    const s = await explainSpending(ctx, p.from, p.to, p.department, 8), rows: Row[] = [];
    for (const a of s.accounts) {
      rows.push({ cells: { what: `${a.account.code} ${a.account.name}`, budget: a.budget, actual: a.actual, diff: a.variance }, style: 'sub', href: `/ledger/accounts/${a.account.id}?from=${p.from}&to=${p.to}` });
      for (const r of a.reasons) rows.push({ cells: { what: r.text, diff: r.amount }, href: r.links[0]?.href });
    }
    if (s.rest.count) rows.push({ cells: { what: `${s.rest.count} other accounts`, diff: s.rest.variance }, style: 'sub' });
    return { cols: [col('what', 'Account and reason'), col('budget', 'Budget', 'money'), col('actual', 'Actual', 'money'), col('diff', 'Over, or under if negative', 'money')], rows, total: { what: 'Total spending', budget: s.budget, actual: s.actual, diff: s.variance }, headline: s.variance ? `Spending was ${money(Math.abs(s.variance))} ${s.variance > 0 ? 'over' : 'under'} budget in ${s.label}` : `Spending was in line with budget in ${s.label}`, notes: ['Reasons compare each supplier or cost with its own average over up to six earlier months. They always add up to the difference.'] };
  } },
  { id: 'result-variance', area: 'Budgets', title: 'Why the result differs from budget', what: 'Income and costs together, ranked by what each did to the result', needs: ['range', 'department'], allow: 'budget.view', module: 'budgeting', async run(ctx, p) {
    const why = await explainResult(ctx, p.from, p.to, p.department, 8), v = why.variance;
    return { ...reasonsTable(why, p.from, p.to), headline: `${capital(resultWords(ctx, why.actual))}, ${v ? `${money(Math.abs(v))} ${v > 0 ? 'better' : 'worse'} than budget` : 'in line with budget'}` };
  } },
  { id: 'account-variance', area: 'Budgets', title: 'Why one account differs from budget', what: 'From the budget to the actual figure, one reason at a time', needs: ['range', 'account', 'department'], allow: 'budget.view', module: 'budgeting', async run(ctx, p) {
    if (!p.account) throw new UserError('Choose an account.');
    const e = await explainAccount(ctx, p.account, p.from, p.to, p.department), v = e.variance;
    return { ...accountTable(e), headline: `${e.account.name}${e.department ? ` in ${e.department}` : ''} came to ${money(e.actual)}, ${v ? `${money(Math.abs(v))} ${v > 0 ? 'over' : 'under'} its budget of ${money(e.budget)}` : 'the same as its budget'}` };
  } },
  { id: 'budget-transfers', area: 'Budgets', title: 'Budget transfers', what: 'Money moved between budgets, who asked and who decided', needs: ['range'], allow: 'budget.view', module: 'budgeting', async run(ctx, p) {
    const rows = await ctx.db.q<any>("select t.number, t.date, t.amount, t.reason, t.status, fa.name || ', ' || fd.name as source, ta.name || ', ' || td.name as target, r.name as asked, x.name as decided from budget_transfers t join accounts fa on fa.id = t.from_account_id join departments fd on fd.id = t.from_department_id join accounts ta on ta.id = t.to_account_id join departments td on td.id = t.to_department_id join users r on r.id = t.requested_by left join users x on x.id = t.decided_by where t.org_id = $1 and t.date between $2 and $3 order by t.date desc", [ctx.org.id, p.from, p.to]);
    return make(rows.map((r) => ({ ...r, status: { requested: 'Waiting', approved: 'Approved', rejected: 'Declined' }[r.status as string] })), [col('number', 'Transfer'), col('date', 'Date', 'date'), col('source', 'From'), col('target', 'To'), col('amount', 'Amount', 'money'), col('reason', 'Reason'), col('asked', 'Asked by'), col('decided', 'Decided by'), col('status', 'Status')], { href: () => '/budgets/transfers' });
  } },
  { id: 'year-end-outlook', area: 'Budgets', title: 'Year-end outlook', what: 'Finished months at actual, the rest at budget', needs: [], allow: 'budget.view', module: 'budgeting', async run(ctx) {
    const o = await outlook(ctx), rows: Row[] = [], put = (name: string, a: number, t: number, b: number, style?: Row['style']) => rows.push({ cells: { name, done: a, rest: t - a, total: t, budget: b, diff: t - b }, style });
    o.statement.rows.forEach((r, i) => { if (r.amount || o.budget.rows[i].amount) put(lineLabel(ctx, r.line), o.soFar.rows[i].amount, r.amount, o.budget.rows[i].amount); });
    put(ctx.org.sector === 'business' ? 'Operating profit' : 'Surplus', o.soFar.operating, o.statement.operating, o.budget.operating, 'total');
    return { cols: [col('name', ''), col('done', 'So far', 'money'), col('rest', 'Rest of the year', 'money'), col('total', 'Full year', 'money'), col('budget', 'Budget', 'money'), col('diff', 'Difference', 'money')], rows, notes: o.notes, headline: `${ctx.org.sector === 'business' ? 'Operating profit' : 'Surplus'} for ${o.label} is heading for ${money(o.statement.operating)}` };
  } },

  { id: 'contract-register', area: 'Contracts', title: 'Contract register', what: 'Every agreement, what it costs and when notice is due', needs: [], allow: 'contracts.view', module: 'contracts', async run(ctx) {
    return make((await contracts(ctx)).map((c) => ({ ...c, notice: noticeBy(c), renews: c.auto_renews ? 'By itself' : 'Ends', choice: { undecided: 'Undecided', renew: 'Renew', renegotiate: 'Renegotiate', end: 'End' }[c.decision as string] })), [col('number', 'Contract'), col('title', 'Title'), col('supplier', 'Supplier'), col('owner', 'Owner'), col('annual_value', 'A year', 'money'), col('end_date', 'Ends', 'date'), col('notice', 'Notice by', 'date'), col('renews', 'Renewal'), col('choice', 'Decision')], { href: (r) => `/contracts/${r.id}`, total: ['annual_value'] });
  } },
  { id: 'contracts-to-reconsider', area: 'Contracts', title: 'Contracts to reconsider', what: 'Agreements worth a second look before they renew, and what could be saved', needs: [], allow: 'contracts.view', module: 'contracts', async run(ctx) {
    const rows = (await worthReviewing(ctx)).map((r) => ({ id: r.contract.id, title: r.contract.title, supplier: r.contract.supplier, annual: r.contract.annual_value, notice: r.notice, saving: r.saving, why: r.reasons.join('. ').replace(/(^|\. )([a-z])/g, (_, a, b) => a + b.toUpperCase()) })), saving = rows.filter((r) => r.saving > 0);
    return make(rows, [col('title', 'Contract'), col('supplier', 'Supplier'), col('annual', 'A year', 'money'), col('notice', 'Notice by', 'date'), col('saving', 'Could save', 'money'), col('why', 'Why')], { href: (r) => `/contracts/${r.id}`, total: ['saving'], headline: saving.length ? `${money(sum(saving, (r) => r.saving))} a year could be saved across ${saving.length} contract${saving.length === 1 ? '' : 's'}` : 'No obvious savings were found' });
  } },
  { id: 'unused-licences', area: 'Contracts', title: 'Licences nobody uses', what: 'What is paid for and not used', needs: [], allow: 'contracts.view', module: 'contracts', async run(ctx) {
    return make((await contracts(ctx)).filter((c) => c.licences_bought && c.end_date >= ctx.today).map((c) => ({ ...c, spare: c.licences_bought! - (c.licences_used ?? 0), cost: unusedCost(c), use: ((c.licences_used ?? 0) / c.licences_bought!) * 100 })), [col('title', 'Contract'), col('supplier', 'Supplier'), col('licences_bought', 'Bought', 'count'), col('licences_used', 'Used', 'count'), col('use', 'In use', 'pct'), col('usage_checked_on', 'Checked', 'date'), col('cost', 'Unused cost a year', 'money')], { href: (r) => `/contracts/${r.id}`, total: ['cost'] });
  } },

  { id: 'asset-register', area: 'Assets', title: 'Fixed asset register', what: 'What is owned, what it cost and what it is worth in the books', needs: [], allow: 'assets.view', module: 'assets', async run(ctx) {
    const rows = await ctx.db.q<any>("select a.*, c.name as class, d.name as department from assets a join accounts c on c.id = a.cost_account_id left join departments d on d.id = a.department_id where a.org_id = $1 and a.disposed_on is null order by c.code, a.acquired, a.number", [ctx.org.id]);
    return make(rows.map((r) => ({ ...r, class: r.class.replace(': cost', ''), book: r.cost - r.accumulated })), [col('number', 'Asset'), col('name', 'Name'), col('class', 'Type'), col('location', 'Location'), col('acquired', 'Bought', 'date'), col('life_months', 'Life in months', 'count'), col('cost', 'Cost', 'money'), col('accumulated', 'Depreciation', 'money'), col('book', 'Book value', 'money')], { href: (r) => `/assets/${r.id}`, total: ['cost', 'accumulated', 'book'] });
  } },
  { id: 'asset-movements', area: 'Assets', title: 'Fixed asset movements', what: 'Opening balances, additions, disposals and depreciation, as the annual accounts show them', needs: ['range'], allow: 'assets.view', module: 'assets', async run(ctx, p) {
    const rows = await ctx.db.q<any>("select a.id, a.code, a.name, a.ct_treatment, coalesce(sum(l.amount) filter (where l.date < $2),0) as opening, coalesce(sum(l.debit) filter (where l.date between $2 and $3),0) as debit, coalesce(sum(l.credit) filter (where l.date between $2 and $3),0) as credit from accounts a join ledger_totals l on l.account_id = a.id where a.org_id = $1 and l.org_id = $1 and a.fs_line = 'fixed_assets' and l.date <= $3 group by a.id order by a.ct_treatment desc, a.code", [ctx.org.id, p.from, p.to]);
    const out = rows.map((r) => { const cost = r.ct_treatment === 'capital'; return { ...r, added: cost ? r.debit : null, charged: cost ? null : -r.credit, removed: cost ? -r.credit : r.debit, closing: r.opening + r.debit - r.credit }; });
    const cost = out.filter((r) => r.ct_treatment === 'capital'), dep = out.filter((r) => r.ct_treatment !== 'capital'), cols = [col('name', 'Account'), col('opening', 'Brought forward', 'money'), col('added', 'Bought', 'money'), col('charged', 'Depreciation', 'money'), col('removed', 'Disposals', 'money'), col('closing', 'Carried forward', 'money')], keys = ['opening', 'added', 'charged', 'removed', 'closing'];
    const block = (name: string, xs: any[]): Row[] => (xs.length ? [...xs.map((r): Row => ({ cells: Object.fromEntries(cols.map((c) => [c.key, r[c.key]])), href: `/ledger/accounts/${r.id}?from=${p.from}&to=${p.to}` })), { cells: { name, ...Object.fromEntries(keys.map((k) => [k, sum(xs, (r) => r[k] ?? 0)])) }, style: 'sub' }] : []);
    return { cols, rows: [...block('Total cost', cost), ...block('Total depreciation', dep)], total: { name: 'Book value', ...Object.fromEntries(keys.map((k) => [k, sum(out, (r) => r[k] ?? 0)])) } };
  } },
  { id: 'assets-to-verify', area: 'Assets', title: 'Assets nobody has checked lately', what: 'What has not been seen in the last 12 months', needs: [], allow: 'assets.view', module: 'assets', async run(ctx) {
    const rows = await ctx.db.q<any>("select a.id, a.number, a.name, a.location, a.last_verified, a.cost - a.accumulated as book, d.name as department from assets a left join departments d on d.id = a.department_id where a.org_id = $1 and a.disposed_on is null and (a.last_verified is null or a.last_verified < $2) order by a.last_verified nulls first, a.number", [ctx.org.id, addMonths(ctx.today, -12)]);
    return make(rows, [col('number', 'Asset'), col('name', 'Name'), col('location', 'Location'), col('department', 'Department'), col('last_verified', 'Last seen', 'date'), col('book', 'Book value', 'money')], { href: (r) => `/assets/${r.id}` });
  } },

  { id: 'vat-return', area: 'Tax', title: 'VAT return', what: 'The nine boxes for the next return, before it is finalised', needs: [], allow: 'tax.view', module: 'tax', async run(ctx) {
    const v = await nextVatPeriod(ctx), r = await vatReturn(ctx, v.start, v.end);
    return { cols: [col('box', 'Box'), col('what', ''), col('amount', 'Amount', 'money')], rows: VAT_BOXES.map((w, i) => ({ cells: { box: String(i + 1), what: w, amount: (r as any)[`box${i + 1}`] ?? 0 }, style: i === 4 ? 'total' : undefined, href: i === 0 || i === 3 || i > 4 ? `/reports/vat-transactions?from=${v.start}&to=${v.end}` : null })), headline: `${r.box5 ? `${money(Math.abs(r.box5))} to ${r.box5 > 0 ? 'pay' : 'reclaim'}` : 'Nothing to pay'} for ${showDate(v.start)} to ${showDate(v.end)}${v.end >= ctx.today ? ' so far' : ''}, due by ${showDate(r.due)}`, notes: [...r.warnings, 'NewBooks works the return out but does not send it to HMRC.'] };
  } },
  { id: 'vat-transactions', area: 'Tax', title: 'VAT transactions', what: 'Every document behind a VAT return', needs: ['range'], allow: 'tax.view', module: 'tax', usual: nextVatPeriod, async run(ctx, p) {
    const r = await vatReturn(ctx, p.from, p.to);
    return make(r.docs.map((d) => ({ ...d, type: d.type[0].toUpperCase() + d.type.slice(1), late: d.late ? 'From an earlier period' : null })), [col('date', 'Date', 'date'), col('type', 'Type'), col('number', 'Document'), col('party', 'Who'), col('net', 'Net', 'money'), col('vat', 'VAT', 'money'), col('late', 'Note')], { href: (d) => d.href, total: ['net', 'vat'] });
  } },
  { id: 'corporation-tax', area: 'Tax', title: 'Corporation tax estimate', what: 'From the profit in the accounts to the tax, one adjustment at a time', needs: ['date'], allow: 'tax.view', module: 'tax', sector: ['business'], async run(ctx, p) {
    const e = await ctEstimate(ctx, yearOf(ctx, p.at).fy);
    return { cols: [col('label', 'Step'), col('note', 'Why'), col('amount', 'Amount', 'money')], rows: e.steps.map((s) => ({ cells: { label: s.label, note: s.note ?? null, amount: s.amount }, href: s.href, style: s.total ? 'total' : undefined })), headline: `About ${money(e.tax)} on taxable profit of ${money(e.taxable)}, payable by ${showDate(e.payBy)}`, notes: e.assumptions };
  } },

  { id: 'fund-statement', area: 'Education', title: 'Funds', what: 'What each fund received, spent and still holds', needs: ['range'], allow: 'education.view', module: 'education', async run(ctx, p) {
    const funds: { name: string; kind: string; opening: number; income: number; spent: number; balance: number; purpose: string | null }[] = (await fundPositions(ctx, p.from, p.to)).map((f) => ({ ...f, kind: f.restricted ? 'Restricted' : 'Unrestricted' }));
    // Anything entered without a fund is shown, so that the statement always agrees with the accounts.
    const [n] = await ctx.db.q<{ opening: number; income: number; spent: number }>("select coalesce(-sum(amount) filter (where date < $2 and account_type in ('income','expense','equity')),0) as opening, coalesce(-sum(amount) filter (where date between $2 and $3 and account_type in ('income','equity')),0) as income, coalesce(sum(amount) filter (where date between $2 and $3 and account_type = 'expense'),0) as spent from ledger_totals where org_id = $1 and fund_id is null", [ctx.org.id, p.from, p.to]);
    if (n.opening || n.income || n.spent) funds.push({ name: 'No fund recorded', kind: '', ...n, balance: n.opening + n.income - n.spent, purpose: 'Entries that did not name a fund, such as depreciation' });
    return make(funds, [col('name', 'Fund'), col('kind', 'Type'), col('opening', 'Brought forward', 'money'), col('income', 'Received', 'money'), col('spent', 'Spent', 'money'), col('balance', 'Held', 'money'), col('purpose', 'What it is for')], { total: ['opening', 'income', 'spent', 'balance'], href: () => '/education' });
  } },
  { id: 'bursaries', area: 'Education', title: 'Bursaries', what: 'Assessments, awards and who approved them, by student reference', needs: [], allow: 'education.view', module: 'education', async run(ctx) {
    const rows = await ctx.db.q<any>("select b.*, u.name as assessor, x.name as approver, f.name as fund from bursary_awards b join users u on u.id = b.assessed_by left join users x on x.id = b.approved_by join funds f on f.id = b.fund_id where b.org_id = $1 order by b.date desc, b.number desc", [ctx.org.id]);
    return make(rows.map((r) => ({ ...r, group: r.category === 'vulnerable' ? 'Defined vulnerable group' : 'Discretionary', status: { assessed: 'Waiting for approval', approved: 'Approved', rejected: 'Declined' }[r.status as string] })), [col('number', 'Award'), col('student_ref', 'Student'), col('academic_year', 'Year'), col('group', 'Type'), col('assessed_need', 'Assessed need', 'money'), col('award', 'Award', 'money'), col('assessor', 'Assessed by'), col('approver', 'Approved by'), col('status', 'Status')], { href: (r) => `/education/bursaries/${r.id}`, total: ['award'] });
  } },

  { id: 'audit-trail', area: 'Audit', title: 'Audit trail', what: 'Everything anyone did, in order. It can be added to but never changed', needs: ['range'], allow: 'audit.view', module: 'audit', async run(ctx, p) {
    const rows = await ctx.db.q<any>(`select ${LOCAL} as at, l.actor_name as who, l.action, l.summary, l.entity_type, l.entity_id from audit_log l where l.org_id = $1 and (l.at at time zone 'Europe/London')::date between $2 and $3 order by l.id desc limit 2000`, [ctx.org.id, p.from, p.to]);
    return make(rows, [col('at', 'When'), col('who', 'Who'), col('summary', 'What')], { href: (r) => recordLink(r.entity_type, r.entity_id), notes: rows.length === 2000 ? ['Only the latest 2,000 are shown. Choose a shorter period to see the rest.'] : [] });
  } },
  { id: 'approvals', area: 'Audit', title: 'Who approved what', what: 'Requests, invoices, payments and journals, with who prepared and who approved each', needs: ['range'], allow: 'audit.view', module: 'audit', async run(ctx, p) {
    const rows = await ctx.db.q<any>(`select * from (
      select a.decided_at::date as date, 'Request' as what, r.number as ref, r.title as detail, q.name as prepared, u.name as approved, a.reason, (select sum(round(l.qty * l.unit_price)) from requisition_lines l where l.requisition_id = r.id) as amount, '/purchasing/requisitions/' || r.id as href from approvals a join requisitions r on a.entity_type = 'requisition' and r.id = a.entity_id join users q on q.id = r.requester_id join users u on u.id = a.decided_by where a.org_id = $1 and a.status = 'approved'
      union all select l.at::date, 'Invoice', i.supplier_ref, s.name, coalesce((select c.actor_name from audit_log c where c.org_id = $1 and c.entity_id = i.id and c.action = 'captured' order by c.id limit 1), 'NewBooks'), l.actor_name, null, i.gross, '/payables/' || i.id from audit_log l join ap_invoices i on l.entity_type = 'ap_invoice' and i.id = l.entity_id join suppliers s on s.id = i.supplier_id where l.org_id = $1 and l.action = 'approved' and l.actor = 'user'
      union all select r.approved_at::date, 'Payment run', r.number, 'For ' || to_char(r.pay_date, 'DD Mon YYYY'), q.name, u.name, null, (select sum(x.amount) from payment_run_items x where x.run_id = r.id and x.included), '/payables/runs/' || r.id from payment_runs r join users q on q.id = r.prepared_by join users u on u.id = r.approved_by where r.org_id = $1
      union all select j.posted_at::date, 'Journal', j.number, j.description, q.name, u.name, null, (select sum(l.debit) from journal_lines l where l.journal_id = j.id), '/ledger/journals/' || j.id from journals j join users q on q.id = j.created_by join users u on u.id = j.posted_by where j.org_id = $1 and j.source = 'manual' and j.status = 'posted') x where x.date between $2 and $3 order by date desc, ref desc limit 2000`, [ctx.org.id, p.from, p.to]);
    return make(rows, [col('date', 'Approved', 'date'), col('what', 'What'), col('ref', 'Reference'), col('detail', 'Detail'), col('amount', 'Amount', 'money'), col('prepared', 'Prepared by'), col('approved', 'Approved by')], { href: (r) => r.href, notes: ['NewBooks never lets the same person prepare and approve a payment run or a journal, or approve their own request.'] });
  } },
  { id: 'manual-journals', area: 'Audit', title: 'Journals entered by hand', what: 'Entries that did not come from a document, which auditors look at first', needs: ['range'], allow: 'ledger.view', async run(ctx, p) {
    const rows = await ctx.db.q<any>("select j.id, j.number, j.date, j.description, j.status, c.name as prepared, case when j.status = 'posted' then a.name end as approved, (select sum(debit) from journal_lines l where l.journal_id = j.id) as amount from journals j left join users c on c.id = j.created_by left join users a on a.id = j.posted_by where j.org_id = $1 and j.source = 'manual' and j.date between $2 and $3 order by j.date desc, j.number desc", [ctx.org.id, p.from, p.to]);
    return make(rows.map((r) => ({ ...r, status: { draft: 'Draft', pending: 'Waiting for approval', posted: 'Posted', rejected: 'Declined' }[r.status as string] })), [col('number', 'Journal'), col('date', 'Date', 'date'), col('description', 'Description'), col('amount', 'Amount', 'money'), col('prepared', 'Prepared by'), col('approved', 'Approved by'), col('status', 'Status')], { href: (r) => `/ledger/journals/${r.id}` });
  } },
  { id: 'audit-requests', area: 'Audit', title: 'Auditor requests', what: 'What the auditors asked for and how quickly it was answered', needs: [], allow: 'audit.view', module: 'audit', async run(ctx) {
    const rows = await ctx.db.q<any>("select r.id, r.number, r.title, r.date, r.status, r.answered_at::date as answered, u.name as asked, a.name as by from audit_requests r join users u on u.id = r.requested_by left join users a on a.id = r.answered_by where r.org_id = $1 order by r.date desc, r.number desc", [ctx.org.id]);
    return make(rows.map((r) => ({ ...r, days: daysBetween(r.date, r.answered ?? ctx.today), status: { open: 'Open', answered: 'Answered', closed: 'Closed' }[r.status as string] })), [col('number', 'Request'), col('title', 'Asked for'), col('asked', 'Asked by'), col('date', 'Asked', 'date'), col('answered', 'Answered', 'date'), col('by', 'By'), col('days', 'Days', 'count'), col('status', 'Status')], { href: (r) => `/audit/${r.id}` });
  } },
  { id: 'access', area: 'Audit', title: 'Who can do what', what: 'Everyone with access, their role and how much they can approve', needs: [], allow: 'audit.view', async run(ctx) {
    const rows = await ctx.db.q<any>("select u.name, u.email, m.role, m.approval_limit, m.active, d.name as department, s.name as supplier from memberships m join users u on u.id = m.user_id left join departments d on d.id = m.department_id left join suppliers s on s.id = m.supplier_id where m.org_id = $1 order by m.active desc, u.name", [ctx.org.id]);
    return make(rows.map((r) => ({ ...r, role: ROLES[r.role as keyof typeof ROLES] ?? r.role, where: r.supplier ?? r.department, access: r.active ? 'Active' : 'Removed', approval_limit: r.approval_limit || null })), [col('name', 'Name'), col('email', 'Email'), col('role', 'Role'), col('where', 'Department or supplier'), col('approval_limit', 'Can approve up to', 'money'), col('access', 'Access')]);
  } },

  { id: 'work-removed', area: 'Time saved', title: 'Work NewBooks has done', what: 'Every task done without anyone typing it, and the time it would have taken', needs: ['range'], allow: 'reports.view', async run(ctx, p) {
    const rows = await ctx.db.q<{ kind: string; n: number; seconds: number }>('select kind, count(*) as n, sum(seconds_saved) as seconds from automation_log where org_id = $1 and on_date between $2 and $3 group by kind order by seconds desc', [ctx.org.id, p.from, p.to]), hourly = Number(ctx.org.settings?.hourlyCost) || 0, all = sum(rows, (r) => r.seconds);
    return make(rows.map((r) => ({ what: EFFORT[r.kind]?.label ?? r.kind, n: r.n, each: Math.round((r.seconds / r.n / 60) * 10) / 10, hours: Math.round((r.seconds / 3600) * 10) / 10, money: Math.round((r.seconds / 3600) * hourly) })), [col('what', 'What was done'), col('n', 'Times', 'count'), col('each', 'Minutes each', 'qty'), col('hours', 'Hours', 'qty'), col('money', 'Worth', 'money')], { total: ['n', 'money'], headline: `${(all / 3600).toFixed(1)} hours, worth ${money(Math.round((all / 3600) * hourly))}`, notes: [`Each task counts for the minutes shown, at ${money(hourly)} an hour. Those are your assumptions, and you can change them in Settings.`, 'It is an estimate of work avoided, not a measurement of anyone\'s time.'] });
  } },
];

/** Where a record lives in NewBooks, for anything that names one. */
export function recordLink(type: string | null, id: string | null): string | null {
  if (!type || !id) return null;
  const at: Record<string, string> = { requisition: '/purchasing/requisitions/', po: '/purchasing/orders/', grn: '/trail/grn/', ap_invoice: '/payables/', payment_run: '/payables/runs/', payment: '/trail/payment/', supplier: '/payables/suppliers/', ar_invoice: '/receivables/', receipt: '/receivables/receipts/', bursary: '/education/bursaries/', customer: '/receivables/customers/', journal: '/ledger/journals/', contract: '/contracts/', asset: '/assets/', audit_request: '/audit/', document: '/documents/', migration: '/migration/', message: '/messages/', account: '/ledger/accounts/', budget_year: '/budgets?of=' };
  if (at[type]) return at[type] + id;
  return { period: '/close', vat_return: '/tax/vat', fund: '/education', budget: '/budgets', budget_transfer: '/budgets/transfers', scenario: '/budgets/scenarios', bank_transaction: '/banking', bank_account: '/banking', department: '/settings/departments', user: '/settings/people', organisation: '/settings' }[type] ?? null;
}
