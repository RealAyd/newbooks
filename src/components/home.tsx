import Link from 'next/link';
import { Chart } from './chart';
import { Form, Send } from './form';
import { runNow } from '@/app/do';
import { Table } from './table';
import { Mark, Meter, Sect, Status, Tell } from './ui';
import { Task, WorkList, mine, taskLink } from './work';
import { Ctx, ROLES, Role, allowed, byOnePerson, hasModule } from '@/server/context';
import { EFFORT, mayDo, rolesOf } from '@/server/core';
import { ctxFor } from '@/server/org';
import { cashForecast } from '@/server/domain/banking';
import { byAccount } from '@/server/domain/budgets';
import { Check, closeChecksFor } from '@/server/domain/close';
import { contracts, looksAfter, noticeBy } from '@/server/domain/contracts';
import type { Period } from '@/server/domain/ledger';
import { decisions, Pack } from '@/server/reports/pack';
import { SHORT } from '@/server/domain/quotes';
import { nextVatPeriod, vatReturn } from '@/server/domain/tax';
import { Day, addDays, daysBetween, showDate, showDay } from '@/lib/dates';
import { acc, money, sum } from '@/lib/money';
import { full } from '@/lib/words';

const many = (n: number, one: string, more = `${one}s`): string => `${n} ${n === 1 ? one : more}`;

export function MyWork({ c, tasks, plain }: { c: Ctx; tasks: Task[]; plain?: boolean }) {
  return <Sect title={plain ? undefined : 'Waiting for you'} aside={!plain && tasks.length > 7 && <Link href="/work">{`All ${tasks.length}`}</Link>}>{tasks.length ? <><WorkList tasks={tasks.slice(0, 7)} now={c.today} />{plain && tasks.length > 7 && <p className="more"><Link href="/work">{`See all ${tasks.length}`}</Link></p>}</> : <p className="empty">Nothing is waiting for you. NewBooks will put work here when something needs a decision.</p>}</Sect>;
}

/** What NewBooks did by itself, in the time it would have taken a person. */
export async function DoneForYou({ c }: { c: Ctx }) {
  const rows = await c.db.q<{ kind: string; n: number; s: number }>('select kind, count(*) as n, sum(seconds_saved) as s from automation_log where org_id = $1 and on_date > $2 group by kind order by s desc, kind', [c.org.id, addDays(c.today, -7)]), all = sum(rows, (r) => r.s), hours = all / 3600;
  return <Sect title="Done for you" lead={rows.length ? `${hours >= 1 ? `${hours.toFixed(1)} hours` : `${Math.round(all / 60)} minutes`} of work in the last seven days.` : undefined}>
    {rows.length ? <ul className="auto-list">{rows.slice(0, 7).map((r) => <li key={r.kind}><span>{EFFORT[r.kind]?.label ?? r.kind}{r.n > 1 && <b>{` ×\u00a0${r.n}`}</b>}</span><small>{r.s >= 3600 ? `${(r.s / 3600).toFixed(1)} h` : `${Math.round(r.s / 60)} min`}</small></li>)}</ul> : <p className="empty">Nothing in the last seven days.</p>}
    <div className="buttons" style={{ marginTop: 14 }}><Link href="/reports/work-removed">How this is counted</Link>{allowed(c, 'messages.manage') && <Form act={runNow} className="plain-form"><Send kind="link">Check for new work now</Send></Form>}</div>
  </Sect>;
}

/** Month end as a list that shortens itself. */
export function MonthEnd({ p, checks }: { p: Period; checks: Check[] }) {
  const left = checks.filter((x) => x.state === 'todo'), look = checks.filter((x) => x.state === 'note');
  return <Sect title={`Closing ${p.name}`} aside={<Link href="/close">Open month end</Link>}>
    <ul className="checks">{(left.length ? left : [...look, ...checks.filter((x) => x.state === 'done')]).slice(0, 6).map((x) => <li key={x.key}><Mark tone={x.state === 'todo' ? 'hold' : x.state === 'done' ? 'good' : 'quiet'} /><span><b>{x.href ? <Link href={x.href}>{x.title}</Link> : x.title}</b><small>{x.detail}</small></span></li>)}</ul>
    <p className="more">{[look.length > 0 && left.length > 0 && `${many(look.length, 'other thing')} ${look.length === 1 ? 'is' : 'are'} worth a look before it is closed.`, left.length > 0 && `${many(checks.length - left.length - look.length, 'other check')} passed without anyone doing anything.`, !left.length && (look.length ? `The month can be closed. ${look.length === 1 ? 'One thing is' : `${look.length} things are`} worth a look first.` : 'Every check has passed. The month can be closed.')].filter(Boolean).join(' ')}</p>
  </Sect>;
}

/** Who is holding things up. Finance never has to run a report to find out. */
export async function Waiting({ c }: { c: Ctx }) {
  // Something that was turned down waits for whoever asked, and holds nobody else up.
  const rows = await c.db.q<Task & { days: number }>(`select t.*, u.name as assignee, $3::date - t.created_on as days from tasks t left join users u on u.id = t.assignee_id where t.org_id = $1 and t.status = 'open' and t.kind <> 'turned_down' and ${mayDo(c)} and not (t.assignee_id = $2 or (t.assignee_id is null and t.assignee_role = any($4::text[]))) order by t.created_on, t.title, t.id`, [c.org.id, c.userId, c.today, await rolesOf(c)]);
  const by = [...Map.groupBy(rows, (r) => r.assignee ?? ROLES[r.assignee_role as Role] ?? 'Anyone').entries()].map(([who, ts]) => ({ id: who, who, n: ts.length, oldest: Math.max(...ts.map((t) => t.days)), first: ts[0] })).sort((a, b) => b.oldest - a.oldest);
  return <Sect title="Waiting on other people" aside={allowed(c, 'audit.view') && <Link href="/work?show=everyone">Everything open</Link>}>
    <Table caption="Work waiting on other people" rows={by} empty="Nobody is holding anything up." cols={[{ key: 'who', label: 'Who' }, { key: 'first', label: 'Longest waiting', wide: true, cell: (r) => <Link href={taskLink(r.first)}>{r.first.title}</Link> }, { key: 'oldest', label: 'Days', kind: 'count' }, { key: 'n', label: 'Items', kind: 'count' }]} />
  </Sect>;
}

export function Figures({ pack }: { pack: Pack }) {
  return <div className="strip">{pack.figures.slice(0, 5).map((f) => <Link key={f.label} href={f.href.startsWith('#') ? `/pack/${pack.period.id}${f.href}` : f.href}><span>{f.label}</span><b>{money(f.value, { round: true })}</b><small className={f.tone === 'bad' ? 'bad' : f.tone === 'good' ? 'good' : undefined}>{f.says}</small></Link>)}</div>;
}
/** The parts of the management pack that a director or chief executive reads first. */
export function Reasons({ pack }: { pack: Pack }) {
  const s = pack.sections.find((x) => x.id === 'reasons'), p = pack.sections.find((x) => x.id === 'profit');
  return <div className="two">
    {p?.chart && <Sect title={p.title} lead={full(p.headline)}><Chart chart={p.chart} /></Sect>}
    {s && <Sect title={s.title} aside={<Link href={`/pack/${pack.period.id}#reasons`}>Read the reasons</Link>} lead={full(s.headline)}>{s.chart ? <Chart chart={s.chart} /> : null}</Sect>}
  </div>;
}

export async function Cash({ c }: { c: Ctx }) {
  if (!hasModule(c.org, 'banking')) return null;
  const f = await cashForecast(c, c.today), both = f.weeks.some((w) => w.planned !== w.close);
  return <Sect title="Cash for the next three months" aside={<Link href="/banking/forecast">Open the forecast</Link>} lead={`${money(f.opening, { round: true })} in the bank now. On what is already known, the lowest point is ${money(f.lowest.amount, { round: true })} in the week of ${showDay(f.lowest.week)}.`}>
    <Chart chart={{ kind: 'line', title: 'Bank balance at the end of each week', labels: f.weeks.map((w) => showDay(w.start)), series: [{ name: 'What is already known', values: f.weeks.map((w) => w.close) }, ...(both ? [{ name: 'With the rest of the budget', values: f.weeks.map((w) => w.planned), muted: true }] : [])] }} />
  </Sect>;
}
/** Decisions that save money or avoid a cost, with the date they are needed by. */
export async function Decide({ c }: { c: Ctx }) {
  const all = await decisions(c);
  return <Sect title="Worth deciding soon">{all.length ? <ul className="work">{all.slice(0, 6).map((d, i) => <li key={i}><Link href={d.href}>{d.what}</Link><span className="due">{d.by ? `By ${showDay(d.by)}` : ''}</span><p>{d.why}</p></li>)}</ul> : <p className="empty">Nothing needs a decision in the next four months.</p>}</Sect>;
}
/** Commitments with a date on them: tax, payroll, contracts. */
export async function FallsDue({ c }: { c: Ctx }) {
  if (!hasModule(c.org, 'banking')) return null;
  const items = (await cashForecast(c, c.today)).weeks.flatMap((w) => w.items).filter((i) => ['VAT', 'Corporation tax', 'Contracts', 'Payroll and PAYE'].includes(i.kind) && i.amount < 0).sort((a, b) => (a.date < b.date ? -1 : 1)).slice(0, 8);
  return <Sect title="What falls due"><Table caption="Payments that fall due" rows={items.map((i, n) => ({ ...i, id: String(n), out: -i.amount }))} empty="No tax, payroll or contract payment falls due in the next three months." cols={[{ key: 'what', label: 'What', cell: (i) => (i.href ? <Link href={i.href}>{i.what}</Link> : i.what) }, { key: 'date', label: 'When', kind: 'date', cell: (i) => showDay(i.date) }, { key: 'out', label: 'Amount', kind: 'money' }]} /></Sect>;
}

export async function BudgetLeft({ c, dept }: { c: Ctx; dept: string }) {
  const rows = (await byAccount(c, c.today, dept)).filter((r) => r.budget || r.actual || r.committed || r.reserved);
  return <Sect title="What is left to spend" aside={<Link href="/budgets">Open budgets</Link>}><Table caption="What is left to spend on each account" rows={rows.map((r) => ({ ...r, id: r.account_id, promised: r.committed + r.reserved }))} tone={(r) => (r.available < 0 ? 'over' : undefined)} empty="No budget has been set for your department yet."
    cols={[{ key: 'name', label: 'Account' }, { key: 'bar', label: 'Used and promised', cell: (r) => <Meter used={r.actual} promised={r.promised} of={r.budget} /> }, { key: 'budget', label: 'Budget', kind: 'money' }, { key: 'actual', label: 'Spent', kind: 'money' }, { key: 'promised', label: 'Promised', kind: 'money' }, { key: 'available', label: 'Left', kind: 'money', cell: (r) => <b className={r.available < 0 ? 'bad' : undefined}>{acc(r.available)}</b> }]} /></Sect>;
}
/** Agreements this person looks after. Finance has the whole register. */
export async function MyContracts({ c }: { c: Ctx }) {
  const rows = (await contracts(c)).filter((k) => looksAfter(c, k) && k.end_date >= c.today);
  return rows.length ? <Sect title="Contracts you look after"><Table caption="Contracts you look after" rows={rows.map((k) => ({ ...k, by: noticeBy(k) }))} href={(k) => `/contracts/${k.id}`} cols={[{ key: 'title', label: 'What' }, { key: 'supplier', label: 'With' }, { key: 'annual_value', label: 'A year', kind: 'money' }, { key: 'by', label: 'Notice by', kind: 'date' }, { key: 'decision', label: 'Decision', cell: (k) => <Status of="contract" is={k.decision} /> }]} /></Sect> : null;
}
export async function MyRequests({ c }: { c: Ctx }) {
  const rows = await c.db.q(`select r.id, r.number, r.title, r.date, r.status, ${SHORT} as short, s.name as supplier, (select o.status from purchase_orders o where o.requisition_id = r.id limit 1) as order_status, (select sum(round(l.qty * l.unit_price)) from requisition_lines l where l.requisition_id = r.id) as amount from requisitions r join suppliers s on s.id = r.supplier_id where r.org_id = $1 and (r.requester_id = $2 or r.receiver_id = $2) order by r.date desc, r.number desc limit 8`, [c.org.id, c.userId]);
  return <Sect title="Your requests" aside={<Link href="/purchasing/requisitions">All requests</Link>}><Table caption="Your requests" rows={rows} href={(r) => `/purchasing/requisitions/${r.id}`} empty="You haven't asked for anything yet." cols={[{ key: 'title', label: 'What' }, { key: 'supplier', label: 'From' }, { key: 'date', label: 'Asked', kind: 'date' }, { key: 'amount', label: 'Before VAT', kind: 'money' }, { key: 'status', label: 'Where it is', cell: (r) => (r.order_status ? <Status of="po" is={r.order_status} /> : <Status of="requisition" is={r.short ? 'quotes' : r.status} />) }]} /></Sect>;
}

export interface Client { id: string; name: string; month: string | null; left: number; vatDue: Day | null; vat: number; tasks: number; asks: number; role: string }
/** Every client an accountant in practice looks after, with what is due next for each. */
export async function clients(c: Ctx): Promise<Client[]> {
  const orgs = await c.db.q<{ id: string }>('select o.id from memberships m join organisations o on o.id = m.org_id where m.user_id = $1 and m.active order by o.name, o.id', [c.userId]), out: Client[] = [];
  for (const o of orgs) {
    const x = await ctxFor(c.db, o.id, c.userId!, c.today);
    if (!x) continue;
    const m = await closeChecksFor(x), v = hasModule(x.org, 'tax') && x.org.vat_number && allowed(x, 'tax.view') ? await nextVatPeriod(x) : null, r = v ? await vatReturn(x, v.start, v.end) : null;
    const [n] = await c.db.q<{ asks: number }>("select count(*) as asks from audit_requests where org_id = $1 and status = 'open'", [o.id]);
    out.push({ id: o.id, name: x.org.name, month: m?.period.name ?? null, left: m?.checks.filter((k) => k.state === 'todo').length ?? 0, vatDue: r?.due ?? null, vat: r?.box5 ?? 0, tasks: (await mine(x)).length, asks: n.asks, role: ROLES[x.role] });
  }
  return out;
}
export const vatWords = (k: Client, now: Day): string => (k.vatDue ? `${showDate(k.vatDue)}${daysBetween(now, k.vatDue) <= 14 ? `, in ${many(daysBetween(now, k.vatDue), 'day')}` : ''}` : 'Not registered');

export async function AuditAsks({ c }: { c: Ctx }) {
  const rows = await c.db.q("select r.id, r.number, r.title, r.date, r.status, u.name as who from audit_requests r left join users u on u.id = r.requested_by where r.org_id = $1 order by (r.status = 'open') desc, (r.status = 'answered') desc, r.date desc, r.number desc limit 10", [c.org.id]);
  return <Sect title="Your requests" aside={<Link href="/audit">All requests</Link>}><Table caption="Audit requests" rows={rows} href={(r) => `/audit/${r.id}`} empty="You haven't asked for anything yet." cols={[{ key: 'title', label: 'Request' }, { key: 'date', label: 'Asked', kind: 'date' }, { key: 'status', label: 'Where it is', cell: (r) => <Status of="audit" is={r.status} /> }]} /></Sect>;
}

/** Shown until the first entry is posted. */
export async function Start({ c }: { c: Ctx }) {
  const [n] = await c.db.q<{ people: number; bank: number; suppliers: number; moved: number; moving: number }>("select (select count(*) from memberships where org_id = $1 and active) as people, (select count(*) from bank_accounts where org_id = $1 and account_number is not null) as bank, (select count(*) from suppliers where org_id = $1) as suppliers, (select count(*) from migrations_in where org_id = $1 and status = 'committed') as moved, (select count(*) from migrations_in where org_id = $1 and status <> 'committed') as moving", [c.org.id]);
  const steps: [boolean | 'started', string, string, string][] = [
    [n.moved > 0 || (n.moving > 0 && 'started'), 'Bring your old records in', 'Load balances, unpaid invoices and open orders from CSV files, or let NewBooks read the main figures from Xero. They are rehearsed and checked before anything is final. Skip this if the organisation is new.', '/migration'],
    ...(byOnePerson(c.org) ? [] : [[n.people > 1, 'Invite a second person', 'One person prepares a payment or a journal, and another has to approve it. If you run everything by yourself, say so in Settings instead.', '/settings/people'] as [boolean, string, string, string]]),
    [n.bank > 0, 'Enter your bank details', 'They are printed on your sales invoices.', '/settings'],
    [n.suppliers > 0, 'Add your suppliers', 'Or upload an invoice, and NewBooks will ask about any supplier it doesn\'t know.', '/payables/suppliers'],
  ];
  return <Sect title="Getting started"><ul className="work">{steps.map(([ok, what, why, href]) => <li key={what}><Link href={href}>{what}</Link><span className="due">{ok === 'started' ? <Tell tone="wait">Started</Tell> : ok ? <Tell tone="good">Done</Tell> : ''}</span><p>{why}</p></li>)}</ul></Sect>;
}
