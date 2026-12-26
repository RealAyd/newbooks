import { paidOnce, toldThem } from '../../do';
import { AwayView } from './away';
import { DetailsView, lastWord } from './details';
import { FormsView } from './forms';
import { PayView } from './pay';
import { Field, Form, Open, Send } from '@/components/form';
import { limitOf, linkTo } from '@/components/list';
import { payText } from '@/components/pay';
import { History } from '@/components/trail';
import { Facts, Go, Note, Page, Sect, Tabs } from '@/components/ui';
import { allowed } from '@/server/context';
import { people, person } from '@/server/domain/employees';
import { employer } from '@/server/domain/pay-records';
import { noPay, payYears } from '@/server/domain/pay-year';
import { eventsFor } from '@/server/domain/trail';
import { taxYear, taxYearStart } from '@/server/payroll/calendar';
import { letterFor } from '@/server/payroll/ni';
import { type Query, found, idOf, query, screen } from '@/server/session';
import { showDate } from '@/lib/dates';
import { money, sum } from '@/lib/money';
import { listed } from '@/lib/words';
import { oneOf } from '@/lib/pick';

const VIEWS = { pay: 'Pay', away: 'Time away', details: 'Details', forms: 'Forms and letters' } as const;
type View = keyof typeof VIEWS;
/** Where each open piece of work about somebody is done. */
const WHERE: Record<string, View> = { give_ssp1: 'away', pension_duty: 'forms', give_p45: 'forms' };
/** Where each thing that can be missing is entered. */
const ENTER: Record<string, View> = { pay: 'pay' };
export default async function OnPayroll({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Query }) {
  const c = await screen('payroll.view', 'payroll'), id = await idOf(params), q = await query(searchParams), run = allowed(c, 'payroll.run'), p = await found(person(c, id)), year = taxYear(c.today);
  const [us, here, gone, tasks, events, years] = await Promise.all([
    employer(c), people(c), people(c, true), c.db.q<{ id: string; kind: string; title: string; detail: string | null; due_on: string | null }>("select id, kind, title, detail, due_on from tasks where org_id = $1 and entity_id = $2 and status = 'open' and kind in ('order_left','give_ssp1','pension_duty','give_p45') order by due_on, id", [c.org.id, id]),
    eventsFor(c, [id]), payYears(c, year, [id]),
  ]);
  const unpaid = p.row.once && !p.past.length, [open] = unpaid ? await c.db.q<{ id: string; number: string }>("select r.id, r.number from payslips s join pay_runs r on r.id = s.run_id where s.org_id = $1 and s.employee_id = $2 and r.status in ('draft','submitted') order by r.pay_day limit 1", [c.org.id, id]) : [];
  const view = oneOf(VIEWS, q.view) ?? 'pay', path = `/payroll/people/${id}`, line = [...here, ...gone].find((x) => x.id === id), now = [...p.pay].sort((a, b) => (a.from < b.from ? 1 : -1)).find((r) => r.from <= c.today) ?? p.pay[0], y = years.get(id) ?? noPay(), missing = p.left && p.left < c.today && !unpaid ? [] : line?.missing ?? [], last = lastWord(p.row, c.today);
  const href = (v: View) => linkTo(path, { view: v === 'pay' ? null : v });
  return <Page title={p.name} back={{ href: '/payroll/people', label: 'People on the payroll' }} lead={[[p.row.job, now && payText(now)].filter(Boolean).join(', '), last].filter(Boolean).map((x) => `${x}.`).join(' ')}>
    {missing.length > 0 && <Note tone="hold"><p>{`They have no ${listed(missing, 'or')} yet.`}</p>{run && view !== (ENTER[missing[0]] ?? 'details') && <Go plain href={href(ENTER[missing[0]] ?? 'details')}>Enter it</Go>}</Note>}
    {unpaid && !open && run && <Note tone="hold"><p>{`Their one payment, for work from ${showDate(p.started)} to ${showDate(p.left)}, hasn't been started yet.`}</p><Open label="Pay them" kind="main"><Form act={paidOnce}><input type="hidden" name="id" value={id} /><div className="row"><Field label="What they are being paid" hint="Before anything is taken off"><input name="amount" inputMode="decimal" className="n" placeholder="0.00" required /></Field><Field label="Day they will be paid"><input type="date" name="day" defaultValue={c.today} required /></Field></div><Field label="What it is for" hint="As their payslip should say it"><input name="name" maxLength={100} placeholder={p.row.job ?? ''} /></Field><div className="buttons"><Send>Work it out</Send></div></Form></Open></Note>}
    {open && <Note><p>{`${open.number} has their one payment, and hasn't been approved yet.`}</p><Go plain href={`/payroll/runs/${open.id}`}>{`Open ${open.number}`}</Go></Note>}
    {tasks.map((t) => <Note key={t.id} tone="hold"><p><b>{t.title}</b></p>{t.detail && <p>{t.detail}</p>}{t.kind === 'order_left' ? run && <Form act={toldThem} className="plain-form"><input type="hidden" name="id" value={id} /><div className="buttons"><Send small>I have told them</Send></div></Form> : view !== WHERE[t.kind] && <Go plain href={href(WHERE[t.kind])}>{t.kind === 'give_ssp1' ? 'See what to write on it' : 'Go to it'}</Go>}</Note>)}
    <Tabs label="About them" on={view} items={(Object.keys(VIEWS) as View[]).map((k) => ({ key: k, label: VIEWS[k], href: href(k) }))} />
    <div className="main-side sect">
      <div>
        {view === 'pay' && <PayView c={c} p={p} run={run} n={limitOf(q)} q={q} path={path} />}
        {view === 'away' && <AwayView c={c} p={p} run={run} />}
        {view === 'details' && <DetailsView c={c} p={p} us={us} run={run} />}
        {view === 'forms' && <FormsView c={c} p={p} us={us} run={run} />}
      </div>
      <div>
        <Sect title="At a glance"><Facts items={[['Payroll number', p.number], ['Department', line?.department], ['Paid', line?.schedule], ['Started', showDate(p.started)], ['Tax code', line?.tax_code], ['National Insurance letter', letterFor(p.born, p.niBasis, p.niUntil, c.today)], ['Pension', { in: `In ${us?.pension_name ?? 'the pension'}`, out: 'Left it', assess: 'Checked each pay day', none: 'Not checked' }[p.pension]]]} /></Sect>
        <Sect title={`Since ${showDate(taxYearStart(year))}`}><Facts items={[['Taxable pay', money(y.taxable)], ['Tax', money(y.tax)], ['National Insurance', money(sum(y.ni, (n) => n.employee))], ['Student and postgraduate loans', y.student + y.postgrad ? money(y.student + y.postgrad) : null], ['Pension', y.pensionNet + y.pensionOther ? money(y.pensionNet + y.pensionOther) : null]]} /></Sect>
        {events.length > 0 && <Sect title="What happened"><History events={events} limit={12} /></Sect>}
      </div>
    </div>
  </Page>;
}
