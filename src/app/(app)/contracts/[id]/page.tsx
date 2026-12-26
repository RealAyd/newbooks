import Link from 'next/link';
import { redirect } from 'next/navigation';
import { counted, served, settle } from '../do';
import { ContractForm } from '@/components/contract-form';
import { Field, Form, Open, Send } from '@/components/form';
import { Papers } from '@/components/papers';
import { Table } from '@/components/table';
import { History } from '@/components/trail';
import { Facts, Meter, Note, Page, Sect, Status, billState } from '@/components/ui';
import { allowed } from '@/server/context';
import { currencyList, departmentList, people, supplierList } from '@/server/choices';
import { one, whose } from '@/server/core';
import { Contract, looksAfter, noticeBy, unusedCost, worthReviewing } from '@/server/domain/contracts';
import { eventsFor } from '@/server/domain/trail';
import { found, idOf, screen } from '@/server/session';
import { addDays, daysBetween, showDate } from '@/lib/dates';
import { both } from '@/lib/currency';
import { money, sum } from '@/lib/money';

export default async function ContractPage({ params }: { params: Promise<{ id: string }> }) {
  const c = await screen(undefined, 'contracts'), id = await idOf(params), edit = allowed(c, 'contracts.edit'), all = allowed(c, 'contracts.view');
  const k = await found(one<Contract & { department: string | null; decision_note: string | null; decider: string | null; notes: string | null }>(c, 'select k.*, s.name as supplier, u.name as owner, d.name as department, w.name as decider from contracts k join suppliers s on s.id = k.supplier_id left join users u on u.id = k.owner_id left join departments d on d.id = k.department_id left join users w on w.id = k.decided_by where k.org_id = $1 and k.id = $2', [c.org.id, id])), act = edit || looksAfter(c, k);
  if (!all && !act) redirect('/not-allowed');
  const [bills, [task], look, events, suppliers, who, departments] = await Promise.all([
    allowed(c, 'ap.view') ? c.db.q("select id, supplier_ref, invoice_date, status, kind, disputed, case when kind = 'credit_note' then -net else net end as net from ap_invoices where org_id = $1 and supplier_id = $2 and invoice_date > $3 and status <> 'rejected' order by invoice_date desc, number desc limit 40", [c.org.id, k.supplier_id, addDays(c.today, -365)]) : [],
    c.db.q("select title, detail from tasks where org_id = $1 and kind = 'serve_notice' and entity_id = $2 and status = 'open'", [c.org.id, id]),
    worthReviewing(c, 100_000), eventsFor(c, [id]), edit ? supplierList(c) : [], edit ? people(c) : [], edit ? departmentList(c) : [],
  ]);
  const by = noticeBy(k), left = daysBetween(c.today, by), over = k.end_date < c.today, waste = unusedCost(k), found2 = look.find((l) => l.contract.id === id), decided = k.decision !== 'undecided';
  return <Page title={k.title} back={all ? { href: '/contracts', label: 'Contracts' } : { href: '/', label: 'Home' }} lead={`${both(k, 'annual_value')} a year with ${k.supplier}. It ${over ? 'ended' : k.auto_renews ? 'renews' : 'ends'} on ${showDate(k.end_date)}.`}>
    {!over && !decided && left <= 120 && <Note tone="hold"><p>{left < 0 ? `The last day to give notice was ${showDate(by)}.${k.auto_renews ? ' It will renew by itself.' : ''}` : `Notice has to be given by ${showDate(by)}, ${left === 0 ? 'which is today' : `${left} day${left === 1 ? '' : 's'} from now`}.${k.auto_renews ? ' If nobody acts, it renews by itself.' : ''}`}</p></Note>}
    {task && <Note tone="hold"><p><b>{task.title}</b></p><p>{task.detail}</p>{act && <Form act={served}><input type="hidden" name="id" value={id} /><Field label="How the supplier was told"><input name="how" required maxLength={300} placeholder="Emailed their account manager on 4 January" /></Field><div className="buttons"><Send small>This has been done</Send></div></Form>}</Note>}
    <div className="main-side sect">
      <div>
        {found2 && !over && <Sect title="Why it is worth another look"><ul className="prose">{found2.reasons.map((r) => <li key={r}>{`${r[0].toUpperCase()}${r.slice(1)}.`}</li>)}</ul>{found2.saving > 0 && <p className="more"><b>{`${money(found2.saving)} a year could be saved.`}</b></p>}</Sect>}
        {k.licences_bought ? <Sect title="Licences"><Meter used={k.licences_used ?? 0} promised={0} of={k.licences_bought} /><p className="more">{k.licences_used === null ? `${k.licences_bought} are paid for. Nobody has checked how many are used.` : `${k.licences_used} of ${k.licences_bought} are in use${k.usage_checked_on ? `, checked on ${showDate(k.usage_checked_on)}` : ''}.${waste ? ` The other ${k.licences_bought - k.licences_used} cost ${money(waste)} a year.` : ''}`}</p>{act && !over && <Open label="Update how many are in use"><Form act={counted}><input type="hidden" name="id" value={id} /><Field label="Licences in use today"><input name="used" inputMode="numeric" className="n" required defaultValue={k.licences_used ?? ''} /></Field><div className="buttons"><Send>Record the count</Send></div></Form></Open>}</Sect> : null}
        <Sect title="Decision">{decided && <Note tone="good"><p>{`${k.decider ?? 'Someone'} decided to ${k.decision}: ${k.decision_note}`}</p></Note>}
          {act && !over && (decided ? <Open label="Change the decision"><Decision id={id} on={k.decision} /></Open> : <Decision id={id} />)}{!act && !decided && <p className="empty">Nobody has decided yet.</p>}</Sect>
        {bills.length > 0 && <Sect title="Billed in the last year" lead={`Everything from ${k.supplier}, before VAT.`}><Table caption="Invoices from this supplier" rows={bills} href={(b) => `/payables/${b.id}`} total={{ supplier_ref: 'Total', net: money(sum(bills, (b) => b.net), { symbol: false }) }} cols={[{ key: 'supplier_ref', label: 'Invoice' }, { key: 'invoice_date', label: 'Date', kind: 'date' }, { key: 'status', label: 'Status', cell: (b) => <Status of="ap_invoice" is={billState(b as { kind: string; status: string; disputed: boolean })} /> }, { key: 'net', label: 'Before VAT', kind: 'money' }]} /></Sect>}
        {k.notes && <Sect title="Notes"><p className="prose">{k.notes}</p></Sect>}
        {edit && <Sect title="Change the details" lead="A new end date starts a new term, so the decision is asked for again."><Open label="Edit this contract"><ContractForm currencies={currencyList(c)} k={k} suppliers={suppliers} people={who} departments={departments} /></Open></Sect>}
      </div>
      <div>
        <Sect title="Details"><Facts items={[['Contract', k.number], ['Supplier', allowed(c, 'ap.view') ? <Link key="s" href={`/payables/suppliers/${k.supplier_id}`}>{k.supplier}</Link> : k.supplier], ['Looked after by', k.owner ?? (await whose(c, 'finance_manager')).replace(/^t/, 'T')], ['Department', k.department], ['Runs', `${showDate(k.start_date)} to ${showDate(k.end_date)}`], ['Notice', `${k.notice_days} days, by ${showDate(by)}`], ['At the end', k.auto_renews ? 'It renews by itself' : 'It stops'], ['Decision', <Status key="d" of="contract" is={k.decision} />]]} /></Sect>
        <Sect title="Papers"><Papers c={c} type="contract" id={id} add={allowed(c, 'documents.add')} none="The signed contract hasn't been added yet." /></Sect>
        {events.length > 0 && <Sect title="What happened"><History events={events} /></Sect>}
      </div>
    </div>
  </Page>;
}
function Decision({ id, on }: { id: string; on?: string }) {
  return <Form act={settle}><input type="hidden" name="id" value={id} />
    <fieldset className="choices"><legend className="unseen">What should happen</legend>{([['renew', 'Renew it as it is'], ['renegotiate', 'Ask for better terms first'], ['end', 'End it, and give notice']] as const).map(([v, l]) => <label className="tick" key={v}><input type="radio" name="decision" value={v} required defaultChecked={on === v} /><span>{l}</span></label>)}</fieldset>
    <Field label="Why"><input name="note" required maxLength={400} /></Field><div className="buttons"><Send>Record the decision</Send></div></Form>;
}
