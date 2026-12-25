import { redirect } from 'next/navigation';
import { AuditAsks, BudgetLeft, Cash, Decide, DoneForYou, FallsDue, Figures, MonthEnd, MyContracts, MyRequests, MyWork, Reasons, Start, Waiting, clients, vatWords } from '@/components/home';
import { changeOrg } from '@/app/do';
import { Form, Send } from '@/components/form';
import { Table } from '@/components/table';
import { Go, Page } from '@/components/ui';
import { mine } from '@/components/work';
import { allowed, hasModule } from '@/server/context';
import { position } from '@/server/domain/budgets';
import { closeChecksFor } from '@/server/domain/close';
import { pack as makePack, packPeriods } from '@/server/reports/pack';
import { me } from '@/server/session';
import { money } from '@/lib/money';

const day = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const NUMBERS = ['Nothing is', 'One thing is', 'Two things are', 'Three things are', 'Four things are', 'Five things are', 'Six things are', 'Seven things are', 'Eight things are', 'Nine things are', 'Ten things are', 'Eleven things are', 'Twelve things are'];
const waiting = (n: number) => `${NUMBERS[n] ?? `${n} things are`} waiting for you`;

/** The first page answers the first question each person has when they sit down. */
export default async function Home() {
  const c = await me(), today = day.format(new Date(`${c.today}T00:00:00Z`));
  if (c.role === 'supplier') redirect('/portal');
  const [tasks, [{ posted }]] = await Promise.all([mine(c), c.db.q<{ posted: number }>("select count(*) as posted from (select 1 from journals where org_id = $1 and status = 'posted' limit 1) x", [c.org.id])]);

  if (c.role === 'staff' || c.role === 'budget_holder') {
    const dept = c.role === 'budget_holder' ? c.departmentId : null, left = dept && hasModule(c.org, 'budgeting') ? await position(c, null, dept, c.today) : null;
    const [d] = dept ? await c.db.q<{ name: string }>('select name from departments where id = $1', [dept]) : [];
    return <Page title={left && left.budget ? `${money(left.available, { round: true })} is left to spend in ${d?.name ?? 'your department'}` : waiting(tasks.length)} lead={left && left.budget ? `${today}. The budget for the year is ${money(left.budget, { round: true })}. ${money(left.actual, { round: true })} has been spent${left.committed + left.reserved > 0 ? ` and ${money(left.committed + left.reserved, { round: true })} is promised` : ''}.` : today}
      actions={hasModule(c.org, 'purchasing') && <Go href="/purchasing/requisitions/new">Ask for something</Go>}>
      <MyWork c={c} tasks={tasks} />{dept && left && <BudgetLeft c={c} dept={dept} />}{hasModule(c.org, 'purchasing') && <MyRequests c={c} />}{hasModule(c.org, 'contracts') && <MyContracts c={c} />}
    </Page>;
  }
  if (c.role === 'auditor') return <Page title={tasks.length ? waiting(tasks.length) : 'Ask for evidence, or find it yourself'} lead={`${today}. Every record at ${c.org.name} is open to you to read. Give any reference and NewBooks gathers its papers, approvals and history.`} actions={<><Go href="/audit/new">Ask for something</Go><Go plain href="/audit/samples">Choose a sample</Go></>}><MyWork c={c} tasks={tasks} /><AuditAsks c={c} /></Page>;
  if (c.role === 'practice_accountant') {
    const all = await clients(c), late = all.filter((k) => k.left).length;
    return <Page title={`${all.length} client${all.length === 1 ? '' : 's'}${late ? `, ${late === 1 ? 'one' : late} with a month to close` : ', all up to date'}`} lead={today}>
      <Table caption="Your clients" rows={all} cols={[
        { key: 'name', label: 'Client', cell: (k) => (k.id === c.org.id ? <b>{k.name}</b> : <Form act={changeOrg} className="plain-form"><input type="hidden" name="org" value={k.id} /><Send kind="link">{k.name}</Send></Form>) },
        { key: 'month', label: 'Month end', cell: (k) => (k.month ? `${k.month}, ${k.left ? `${k.left} check${k.left === 1 ? '' : 's'} left` : 'ready to close'}` : 'Up to date') },
        { key: 'vatDue', label: 'VAT return due', cell: (k) => vatWords(k, c.today) }, { key: 'vat', label: 'To pay or reclaim', kind: 'money' }, { key: 'asks', label: 'Audit requests', kind: 'count' }, { key: 'tasks', label: 'For you', kind: 'count' }]} />
      <MyWork c={c} tasks={tasks} />
    </Page>;
  }
  if (!posted) return <Page title={`${c.org.name} is ready to set up`} lead={today}><div className="main-side"><div><Start c={c} />{tasks.length > 0 && <MyWork c={c} tasks={tasks} />}</div></div></Page>;

  const month = await closeChecksFor(c), books = month && allowed(c, 'ledger.view') ? <MonthEnd p={month.period} checks={month.checks} /> : null, left = month?.checks.filter((k) => k.state === 'todo').length ?? 0;
  if (c.role === 'finance_assistant') return <Page title={waiting(tasks.length)} lead={today} actions={<><Go href="/payables/add">Add invoices</Go>{hasModule(c.org, 'banking') && <Go plain href="/banking/import">Bring in a bank statement</Go>}</>}><div className="main-side"><div><MyWork plain c={c} tasks={tasks} /><Waiting c={c} /></div><DoneForYou c={c} /></div></Page>;

  if (c.role === 'finance_manager') return <Page title={waiting(tasks.length)} lead={`${today}. ${month ? `${month.period.name} has ${left ? `${left} check${left === 1 ? '' : 's'}` : 'nothing'} left before it can be closed.` : 'Every finished month is closed.'}`}><div className="main-side"><div><MyWork plain c={c} tasks={tasks} /><Waiting c={c} /></div><div>{books}<DoneForYou c={c} /></div></div></Page>;

  const latest = (await packPeriods(c)).length ? await makePack(c) : null, top = latest?.sections.find((s) => s.id === 'summary');
  if (c.role === 'management_accountant') return <Page title={month ? `${month.period.name} is open, with ${left ? `${left} check${left === 1 ? '' : 's'} left` : 'nothing left to check'}` : 'Every finished month is closed'} lead={`${today}. ${top?.headline ?? ''}`} actions={<Go href="/pack">Prepare the management accounts</Go>}><div className="main-side"><div>{books}<MyWork c={c} tasks={tasks} /></div><DoneForYou c={c} /></div>{latest && <Reasons pack={latest} />}</Page>;

  // Directors and the chief executive read the business first, then what needs them.
  return <Page title={top?.headline ?? waiting(tasks.length)} lead={today} actions={latest && <Go href={`/pack/${latest.period.id}`}>Open the management accounts</Go>}>
    {latest && <Figures pack={latest} />}
    {c.role === 'finance_director' ? <div className="main-side sect"><div>{tasks.length > 0 && <MyWork c={c} tasks={tasks} />}<Decide c={c} /></div><FallsDue c={c} /></div> : tasks.length ? <div className="two"><MyWork c={c} tasks={tasks} /><Decide c={c} /></div> : <Decide c={c} />}
    {latest && <Reasons pack={latest} />}
    <Cash c={c} />
  </Page>;
}
