import Link from 'next/link';
import { decideYear, prepare } from './do';
import { Field, Filters, Form, Open, Send } from '@/components/form';
import { Options } from '@/components/lines';
import { linkTo } from '@/components/list';
import { Table } from '@/components/table';
import { Go, Meter, Note, Page, Sect, Tell } from '@/components/ui';
import { accountsFor, departmentList } from '@/server/choices';
import { allowed } from '@/server/context';
import { second } from '@/server/core';
import { BudgetLine, budgetLines, budgetYear, byAccount } from '@/server/domain/budgets';
import { yearOf } from '@/server/domain/ledger';
import { againstBudget, lastMonth } from '@/server/reports/variance';
import { Query, isId, query, screen } from '@/server/session';
import { fyLabel, fyStart, showDate, showMonth } from '@/lib/dates';
import { acc, money, sum } from '@/lib/money';
import { full } from '@/lib/words';

const PATH = '/budgets';
export default async function Budgets({ searchParams }: { searchParams: Query }) {
  const c = await screen(['budget.view', 'budget.own'], 'budgeting'), q = await query(searchParams), all = allowed(c, 'budget.view'), edit = allowed(c, 'budget.edit'), now = yearOf(c, c.today).fy, label = (fy: number) => fyLabel(fy, c.org.year_start_month);
  const [[asked], had, departments] = await Promise.all([isId(q.of) ? c.db.q<{ fy: number }>('select fy from budget_years where org_id = $1 and id = $2', [c.org.id, q.of]) : [], c.db.q<{ fy: number }>('select distinct fy from budgets where org_id = $1', [c.org.id]), departmentList(c)]);
  const years = [...new Set([...had.map((h) => h.fy), now, ...(edit ? [now + 1] : [])])].sort((a, b) => b - a), want = asked?.fy ?? Number(q.year), fy = years.includes(want) ? want : now;
  // People who hold a budget see their own department and nobody else's.
  const dept = all ? (departments.some((d) => d.id === q.department) ? q.department : null) : c.departmentId, name = departments.find((d) => d.id === dept)?.label;
  if (!all && !dept) return <Page title="Budgets" lead="You don't look after a budget yet. Your finance team can give you one in Settings."><></></Page>;

  const y = await budgetYear(c, fy), line = (r: { account_id: string; department_id: string }) => linkTo('/budgets/line', { account: r.account_id, department: r.department_id, year: fy === now ? null : String(fy) });
  const head = { title: name ? `${name} budget` : 'Budgets', actions: fy === now && <Go plain href="/budgets/transfers">Move money between budgets</Go> };
  const filters = (all || years.length > 1) && <Filters action={PATH}><label className="field"><span>Year</span><select key={fy} name="year" defaultValue={fy}>{years.map((n) => <option key={n} value={n}>{label(n)}</option>)}</select></label>{all && <label className="field"><span>Department</span><select key={dept ?? ''} name="department" defaultValue={dept ?? ''}><Options list={departments} none="All departments" /></select></label>}<noscript><button className="btn" type="submit">Show</button></noscript></Filters>;

  const [accounts] = await Promise.all([edit && y.status === 'draft' ? accountsFor(c, 'all') : []]), plannable = accounts.filter((a) => a.group === 'Income' || a.group === 'Costs');
  const add = edit && y.status === 'draft' && <Open label="Add a budget"><form action="/budgets/line" className="form"><input type="hidden" name="year" value={fy} /><div className="row"><Field label="Account"><select name="account" required><Options list={plannable} none="Choose" /></select></Field><Field label="Department"><select name="department" required defaultValue={dept ?? ''}><Options list={departments} none="Choose" /></select></Field></div><div className="buttons"><button className="btn main" type="submit">Enter the amounts</button></div></form></Open>;
  const lines = fy === now ? [] : await budgetLines(c, fy, dept), nothing = fy !== now && !lines.length;
  const may = y.status === 'submitted' && allowed(c, 'budget.approve') && (await second(c, 'budget.approve', y.submitted_by, 'You sent it, so someone else needs to approve it.'));
  const state = y.status === 'submitted' ? <Note tone="hold"><p>{`${y.submitted} sent the ${y.label} budget for approval on ${showDate(y.submitted_on)}.`}</p>{y.back && <p>{`${y.back.by} had sent it back on ${showDate(y.back.on)}: ${full(y.back.why)}`}</p>}{may && may.why && <p>{may.why}</p>}{may && may.ok && <Form act={decideYear}><input type="hidden" name="year" value={fy} /><Field label="Comment" hint="Needed only if you send it back."><textarea name="comment" maxLength={600} /></Field><div className="buttons"><Send name="do" value="approve">Approve the budget</Send><Send kind="stop" name="do" value="return">Send it back</Send></div></Form>}</Note>
    : y.status === 'draft' && edit && !nothing ? <Note tone={y.back ? 'bad' : 'plain'}>{y.back && <p>{`${y.back.by} sent it back on ${showDate(y.back.on)}: ${full(y.back.why)}`}</p>}<p>{`The ${y.label} budget is a draft. Once it is approved, it only changes through transfers.`}</p><Form act={decideYear} className="plain-form"><input type="hidden" name="year" value={fy} /><Send small kind="plain" name="do" value="submit">Send it for approval</Send></Form></Note> : null;

  if (fy !== now) {
    const income = lines.filter((l) => l.type === 'income'), costs = lines.filter((l) => l.type === 'expense'), result = sum(income, (l) => l.total) - sum(costs, (l) => l.total);
    const table = (rows: BudgetLine[], what: string) => <Table caption={what} rows={rows} keyOf={(r) => `${r.account_id}:${r.department_id}`} href={line} cols={[{ key: 'name', label: 'Account', cell: (r) => (all ? `${r.code} ${r.name}` : r.name) }, ...(dept ? [] : [{ key: 'department', label: 'Department' }]), ...[0, 1, 2, 3].map((k) => ({ key: `q${k}`, label: `Months ${k * 3 + 1} to ${k * 3 + 3}`, kind: 'money' as const, cell: (r: BudgetLine) => acc(sum(r.months.slice(k * 3, k * 3 + 3), (m) => m), true) })), { key: 'total', label: 'Year', kind: 'money', cell: (r) => acc(r.total, true) }]} total={{ name: 'Total', ...Object.fromEntries([0, 1, 2, 3].map((k) => [`q${k}`, acc(sum(rows, (r) => sum(r.months.slice(k * 3, k * 3 + 3), (m) => m)), true)])), total: acc(sum(rows, (r) => r.total), true) }} />;
    return <Page {...head} lead={nothing ? `Nothing has been planned for ${y.label} yet.` : `${y.label}: income of ${money(sum(income, (l) => l.total), { round: true })} and costs of ${money(sum(costs, (l) => l.total), { round: true })}, ${result < 0 ? 'a shortfall of' : 'leaving'} ${money(Math.abs(result), { round: true })}.`}>
      {filters}{state}
      {income.length > 0 && <Sect title="Income">{table(income, 'Planned income')}</Sect>}{costs.length > 0 && <Sect title="Costs">{table(costs, 'Planned costs')}</Sect>}
      {edit && fy > now && y.status === 'draft' && <Sect title={nothing ? 'Start from this year' : 'Start again from this year'} lead={nothing ? 'NewBooks drafts every budget, and you change the ones that will be different.' : 'This replaces everything planned for the year so far.'}>
        <Form act={prepare} sure={nothing ? undefined : `Replace the whole ${y.label} draft?`}><input type="hidden" name="year" value={fy} />
          <fieldset className="choices"><legend>Base it on</legend><label className="tick"><input type="radio" name="from" value="budget" defaultChecked /><span>This year&apos;s budget</span></label><label className="tick"><input type="radio" name="from" value="actual" /><span>What really happened so far, and the budget for the months to come</span></label></fieldset>
          <div className="row"><Field label="Change income by (%)" hint="Use a minus sign for a fall."><input name="income" inputMode="decimal" className="n" placeholder="0" /></Field><Field label="Change costs by (%)"><input name="costs" inputMode="decimal" className="n" placeholder="0" /></Field></div>
          <div className="buttons"><Send>{`Draft the ${y.label} budget`}</Send></div></Form></Sect>}
      {add && <Sect title={nothing ? 'Or enter it yourself' : 'Something missing'}>{add}</Sect>}
      {allowed(c, 'reports.view') && fy < now && <p className="more"><Link href={linkTo('/reports/budget-variance', { from: yearOf(c, fyStart(fy, c.org.year_start_month)).start, to: yearOf(c, fyStart(fy, c.org.year_start_month)).end, department: dept })}>Compare that year with what happened</Link></p>}
    </Page>;
  }

  const rows = await byAccount(c, c.today, dept), t = { budget: sum(rows, (r) => r.budget), actual: sum(rows, (r) => r.actual), promised: sum(rows, (r) => r.committed + r.reserved), available: sum(rows, (r) => r.available) };
  const by = departments.map((d) => { const own = rows.filter((r) => r.department_id === d.id), f = (k: 'budget' | 'actual' | 'committed' | 'reserved' | 'available') => sum(own, (r) => r[k]); return { id: d.id, name: d.label, budget: f('budget'), actual: f('actual'), committed: f('committed'), reserved: f('reserved'), available: f('available'), over: own.filter((r) => r.available < 0).length }; }).filter((d) => d.budget || d.actual || d.committed || d.reserved);
  const upto = lastMonth(c).to, start = yearOf(c, c.today).start, income = all && upto > start ? (await againstBudget(c, start, upto, { departmentId: dept, byDepartment: true })).filter((r) => r.type === 'income') : [];
  const money4 = [{ key: 'budget', label: 'Budget', kind: 'money' as const }, { key: 'actual', label: 'Spent', kind: 'money' as const }, { key: 'committed', label: 'On order', kind: 'money' as const }, { key: 'reserved', label: 'Requested', kind: 'money' as const }];
  const left = <T extends { available: number }>(r: T) => <b className={r.available < 0 ? 'bad' : undefined}>{acc(r.available)}</b>;
  return <Page {...head} lead={rows.length ? `${money(t.available, { round: true })} of the ${money(t.budget, { round: true })} budget for costs in ${y.label} is still free. ${money(t.actual, { round: true })} is spent and ${money(t.promised, { round: true })} is ordered or requested.` : `No budget has been set for ${y.label} yet.`}>
    {filters}{state}
    {dept ? <Sect title="Costs for the year"><Table caption="Costs by account" rows={rows} keyOf={(r) => r.account_id} href={line} tone={(r) => (r.available < 0 ? 'over' : undefined)} empty="No budget has been set for this department yet." cols={[{ key: 'name', label: 'Account', cell: (r) => (all ? `${r.code} ${r.name}` : r.name) }, { key: 'bar', label: 'Used and promised', cell: (r) => <Meter used={r.actual} promised={r.committed + r.reserved} of={r.budget} /> }, ...money4, { key: 'available', label: 'Left', kind: 'money', cell: left }]} total={{ name: 'Total', budget: acc(t.budget), actual: acc(t.actual), committed: acc(sum(rows, (r) => r.committed)), reserved: acc(sum(rows, (r) => r.reserved)), available: acc(t.available) }} /></Sect>
      : by.length > 0 && <Sect title="Costs for the year"><Table caption="Costs by department" rows={by} href={(r) => `${PATH}?department=${r.id}`} cols={[{ key: 'name', label: 'Department', cell: (r) => <>{r.name}</> }, { key: 'bar', label: 'Used and promised', cell: (r) => <Meter used={r.actual} promised={r.committed + r.reserved} of={r.budget} /> }, ...money4, { key: 'available', label: 'Left', kind: 'money', cell: left }, { key: 'over', label: 'Accounts', cell: (r) => (r.over ? <Tell tone="bad">{`${r.over} overspent`}</Tell> : <Tell tone="good">Within budget</Tell>) }]} total={{ name: 'Total', budget: acc(t.budget), actual: acc(t.actual), committed: acc(sum(rows, (r) => r.committed)), reserved: acc(sum(rows, (r) => r.reserved)), available: acc(t.available) }} /></Sect>}
    {income.length > 0 && <Sect title={`Income to the end of ${showMonth(upto)}`}><Table caption="Income against budget" rows={income} keyOf={(r) => `${r.accountId}:${r.departmentId}`} href={(r) => (r.departmentId ? line({ account_id: r.accountId, department_id: r.departmentId }) : null)} cols={[{ key: 'name', label: 'Account', cell: (r) => `${r.code} ${r.name}` }, { key: 'department', label: 'Department', cell: (r) => r.department ?? 'None' }, { key: 'budget', label: 'Budget', kind: 'money' }, { key: 'actual', label: 'Earned', kind: 'money' }, { key: 'variance', label: 'Difference', kind: 'money', cell: (r) => <span className={r.variance < 0 ? 'bad' : undefined}>{acc(r.variance)}</span> }]} total={{ name: 'Total', budget: acc(sum(income, (r) => r.budget)), actual: acc(sum(income, (r) => r.actual)), variance: acc(sum(income, (r) => r.variance)) }} /></Sect>}
    <p className="more">{`On order means ordered and not delivered yet. Deliveries count as spent straight away. ${y.status === 'approved' ? `${y.approved} approved this budget on ${showDate(y.approved_on)}.` : ''}`}</p>
    {all && allowed(c, 'reports.view') && <p className="more"><Link href={linkTo('/reports/budget-variance', { department: dept })}>Why last month was different from budget</Link></p>}
    {add}
  </Page>;
}
