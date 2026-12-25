import { dropScenario } from '../do';
import { Chart } from '@/components/chart';
import { Form, Open, Send } from '@/components/form';
import { ScenarioForm } from '@/components/scenario-form';
import { Table } from '@/components/table';
import { Page, Sect } from '@/components/ui';
import { accountsFor } from '@/server/choices';
import { allowed } from '@/server/context';
import { lineLabel, yearOf } from '@/server/domain/ledger';
import { Scenario, describeChange, outlook, scenarios } from '@/server/domain/scenarios';
import { Query, query, screen } from '@/server/session';
import { acc, money } from '@/lib/money';
import { full } from '@/lib/words';

export default async function WhatIf({ searchParams }: { searchParams: Query }) {
  const c = await screen('budget.view', 'budgeting'), q = await query(searchParams), y = yearOf(c, c.today), edit = allowed(c, 'budget.edit'), business = c.org.sector === 'business', result = business ? 'profit' : 'surplus';
  const [saved, plan, accounts] = await Promise.all([scenarios(c, y.fy), outlook(c, 'budget'), accountsFor(c, 'all')]), names = new Map(accounts.map((a) => [a.id, a.label.replace(/^\d{4} /, '')])), mon = new Map(plan.months.map((m) => [m.number, m.name]));
  const trend: Scenario = { id: 'trend', fy: y.fy, name: 'The last three months continue', base: 'trend', changes: [] }, all = [trend, ...saved], outs = await Promise.all(all.map((s) => outlook(c, s.base, s.changes)));
  const says = (s: Scenario) => [s.base === 'trend' ? 'Every month to come is like the average of the last three' : null, ...s.changes.map((x) => describeChange(x, names.get(x.accountId) ?? 'An account', mon.get(x.from) ?? `month ${x.from}`))].filter((x): x is string => !!x).map(full).join(' ');
  const at = Math.max(0, all.findIndex((s) => s.id === (q.s ?? saved[0]?.id ?? 'trend'))), s = all[at], out = outs[at], end = (o: typeof plan) => o.statement.operating, over = end(out) - end(plan);
  const list = [{ id: 'plan', name: 'The plan', says: plan.notes[0], end: end(plan), diff: 0 }, ...all.map((x, i) => ({ id: x.id, name: x.name, says: says(x), end: end(outs[i]), diff: end(outs[i]) - end(plan) }))];
  const rows = plan.statement.rows.map((r, i) => ({ id: r.line, label: lineLabel(c, r.line), far: plan.soFar.rows[i].amount, plan: r.amount, then: out.statement.rows[i].amount })).filter((r) => r.far || r.plan || r.then).map((r) => ({ ...r, diff: r.then - r.plan }));
  const months = plan.months.filter((m) => !m.actual).map((m) => ({ id: String(m.number), label: m.name }));
  return <Page title="What if" back={{ href: '/budgets', label: 'Budgets' }} lead={`On the plan, ${y.label} ends with ${end(plan) < 0 ? `a loss of ${money(-end(plan), { round: true })}` : `a ${result} of ${money(end(plan), { round: true })}`} before tax. Try a change to see what it would do. Nothing here touches your books.`}>
    <Sect title="How the year could end"><Table caption="The plan and each scenario" rows={list} href={(r) => (r.id === 'plan' ? null : `/budgets/scenarios?s=${r.id}`)} tone={(r) => (r.id === s.id ? 'chosen' : undefined)} cols={[{ key: 'name', label: 'Scenario' }, { key: 'says', label: 'What it assumes', wide: true }, { key: 'end', label: `Year-end ${result}`, kind: 'money' }, { key: 'diff', label: 'Against the plan', kind: 'money', cell: (r) => <span className={r.diff < 0 ? 'bad' : undefined}>{acc(r.diff)}</span> }]} /></Sect>
    {edit && <Sect><Open label="Try a new scenario" kind="main"><ScenarioForm accounts={accounts.filter((a) => a.group === 'Income' || a.group === 'Costs')} months={months} /></Open></Sect>}
    <Sect title={s.name} lead={over ? `The year would end ${money(Math.abs(over), { round: true })} ${over > 0 ? 'better' : 'worse'} than the plan.` : 'The year would end the same as the plan.'}>
      <Chart chart={{ kind: 'line', title: `${business ? 'Profit' : 'Surplus'} each month`, labels: plan.months.map((m) => m.name), series: [{ name: 'The plan', values: plan.months.map((m) => m.profit), muted: true }, { name: s.name, values: out.months.map((m) => m.profit) }] }} />
      <p className="more">{`${plan.done ? `The two lines are the same up to ${plan.months[plan.done - 1].name}, because those months have already happened.` : ''}`}</p>
      <Table caption={`${s.name}, line by line`} rows={rows} cols={[{ key: 'label', label: 'Line' }, { key: 'far', label: 'So far', kind: 'money' }, { key: 'plan', label: 'Year on the plan', kind: 'money' }, { key: 'then', label: 'Year in this scenario', kind: 'money' }, { key: 'diff', label: 'Difference', kind: 'money', cell: (r) => <span className={r.diff < 0 ? 'bad' : undefined}>{acc(r.diff)}</span> }]} total={{ label: business ? 'Operating profit' : 'Surplus', far: acc(plan.soFar.operating), plan: acc(end(plan)), then: acc(end(out)), diff: acc(over) }} />
      {plan.notes.slice(1).map((n) => <p className="more" key={n}>{n}</p>)}
    </Sect>
    {edit && s.id !== 'trend' && <Sect><div className="buttons"><Open label="Change this scenario"><ScenarioForm key={s.id} accounts={accounts.filter((a) => a.group === 'Income' || a.group === 'Costs')} months={plan.months.map((m) => ({ id: String(m.number), label: m.name }))} start={{ id: s.id, name: s.name, base: s.base, changes: s.changes.map((x) => ({ account: x.accountId, way: x.value < 0 ? 'down' : 'up', kind: x.kind, value: x.kind === 'percent' ? String(Math.abs(x.value) / 100) : money(Math.abs(x.value), { symbol: false }), from: String(x.from) })) }} /></Open><Form act={dropScenario} className="plain-form" sure={`Delete "${s.name}"?`}><input type="hidden" name="id" value={s.id} /><Send kind="stop">Delete it</Send></Form></div></Sect>}
  </Page>;
}
