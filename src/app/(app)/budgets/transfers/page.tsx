import Link from 'next/link';
import { decideMove, move, withdrawMove } from '../do';
import { InPlaceOf, MyDeclined } from '@/components/declined';
import { Field, Form, Open, Send } from '@/components/form';
import { Options } from '@/components/lines';
import { Table } from '@/components/table';
import { Note, Page, Sect, Status } from '@/components/ui';
import { accountsFor, departmentList } from '@/server/choices';
import { allowed } from '@/server/context';
import { second } from '@/server/core';
import { earlier } from '@/server/domain/again';
import { byAccount } from '@/server/domain/budgets';
import { Query, isId, query, screen } from '@/server/session';
import { showDate } from '@/lib/dates';
import { money } from '@/lib/money';
import { full } from '@/lib/words';

export default async function Transfers({ searchParams }: { searchParams: Query }) {
  const c = await screen(['budget.view', 'budget.own'], 'budgeting'), q = await query(searchParams), all = allowed(c, 'budget.view'), own = all ? null : c.departmentId, ask = allowed(c, 'budget.edit') || (c.role === 'budget_holder' && !!own), decide = allowed(c, 'budget.approve');
  const [rows, budgets, accounts, departments] = await Promise.all([
    c.db.q(`select t.*, fa.name as from_account, fd.name as from_department, ta.name as to_account, td.name as to_department, r.name as asked, d.name as decided from budget_transfers t join accounts fa on fa.id = t.from_account_id join departments fd on fd.id = t.from_department_id join accounts ta on ta.id = t.to_account_id join departments td on td.id = t.to_department_id left join users r on r.id = t.requested_by left join users d on d.id = t.decided_by
      where t.org_id = $1 and ($2::uuid is null or t.from_department_id = $2 or t.to_department_id = $2) order by (t.status = 'requested') desc, t.date desc, t.number desc limit 300`, [c.org.id, own]),
    byAccount(c, c.today, own), ask ? accountsFor(c, 'buying') : [], departmentList(c),
  ]);
  // Asking again starts from what was asked before. It has to be their own, and not have been asked for again already.
  const [old] = ask && isId(q.again) ? await c.db.q("select t.* from budget_transfers t where t.org_id = $1 and t.id = $2 and t.requested_by = $3 and t.status <> 'approved' and not exists (select 1 from budget_transfers n where n.replaces = t.id)", [c.org.id, q.again, c.userId]) : [], source = old ? `${old.from_account_id}:${old.from_department_id}` : q.from;
  const mine = await second(c, 'budget.approve', c.userId, 'You asked for this, so someone else needs to approve it.');
  const waiting = rows.filter((r) => r.status === 'requested'), done = rows.filter((r) => r.status !== 'requested'), before = new Map(await Promise.all(waiting.filter((r) => r.replaces).map(async (r) => [r.id, await earlier(c, 'budget_transfer', r.id)] as const))), left = (r: any) => budgets.find((b) => b.account_id === r.from_account_id && b.department_id === r.from_department_id)?.available ?? null;
  const from = budgets.filter((b) => b.available > 0).map((b) => ({ id: `${b.account_id}:${b.department_id}`, label: `${b.name}, ${money(b.available)} left`, group: b.department }));
  return <Page title="Budget transfers" back={{ href: '/budgets', label: 'Budgets' }} lead="A transfer moves money that isn't needed in one place to another. The total budget stays the same.">
    {!old && <MyDeclined c={c} entity="budget_transfer" again={(id) => `/budgets/transfers?again=${id}`} />}
    {waiting.length > 0 && <Sect title="Waiting for a decision"><ul className="bank-lines">{waiting.map((r) => { const free = left(r); return <li key={r.id}>
      <div className="bank-line"><span className="when">{showDate(r.date)}</span><b>{`${r.from_account} (${r.from_department}) to ${r.to_account} (${r.to_department})`}</b><span className="n">{money(r.amount)}<small>{r.number}</small></span></div>
      <p>{`${r.asked}: ${full(r.reason)}`}{free !== null && ` There is ${money(free)} left where it would come from.`}</p>
      {(decide || r.requested_by === c.userId) && <InPlaceOf before={before.get(r.id) ?? []} bare />}
      {decide && r.requested_by === c.userId && <p>{mine.why}</p>}
      <div className="buttons">
        {decide && (r.requested_by !== c.userId || mine.ok) && <Form act={decideMove} className="plain-form" label={`Approve ${r.number}`}><input type="hidden" name="id" value={r.id} /><Send small name="do" value="approve">Approve</Send></Form>}
        {decide && r.requested_by !== c.userId && <Open label="Decline" kind="stop" small><Form act={decideMove} label={`Decline ${r.number}`}><input type="hidden" name="id" value={r.id} /><Field label="Why" hint={`${r.asked} sees this, and can change the request and ask again.`}><input name="comment" required maxLength={600} /></Field><div className="buttons"><Send kind="stop" name="do" value="decline">Decline the transfer</Send></div></Form></Open>}
        {r.requested_by === c.userId && <><Link className="btn small" href={`/budgets/transfers?again=${r.id}`}>Change it</Link><Form act={withdrawMove} className="plain-form" sure={`Withdraw ${r.number}?`} label={`Withdraw ${r.number}`}><input type="hidden" name="id" value={r.id} /><Send small kind="plain">Withdraw</Send></Form></>}
      </div>
    </li>; })}</ul></Sect>}
    {ask && <Sect title={waiting.length ? undefined : 'Ask for a transfer'}><Open label="Ask for a transfer" kind={waiting.length ? 'plain' : 'main'} open={!!q.from || !!old} key={old?.id}><Form act={move}>
      {old && <><Note tone={old.declined_why ? 'bad' : 'plain'}>{old.declined_why && <p>{`It was turned down: ${full(old.declined_why)}`}</p>}<p>{`This replaces ${old.number}${old.status === 'requested' ? ', which is withdrawn when you send this' : ''}.`}</p></Note><input type="hidden" name="replaces" value={old.id} /></>}
      <Field label="Take it from" hint="Only budgets with something left are listed."><select name="from" required defaultValue={from.some((f) => f.id === source) ? source : ''}><Options list={from} none="Choose a budget" /></select></Field>
      <div className="row"><Field label="Move it to"><select name="to" required defaultValue={accounts.some((a) => a.id === old?.to_account_id) ? old!.to_account_id : ''}><Options list={accounts} none="Choose an account" /></select></Field><Field label="In department"><select name="department" required defaultValue={old?.to_department_id ?? own ?? c.departmentId ?? ''}><Options list={departments} none="Choose" /></select></Field><Field label="Amount"><input name="amount" className="n" inputMode="decimal" required placeholder="0.00" defaultValue={old && money(old.amount, { symbol: false })} /></Field></div>
      <Field label="Why it is needed"><textarea name="reason" required maxLength={600} defaultValue={old?.reason} /></Field>
      <div className="buttons"><Send>Ask for the transfer</Send></div>
    </Form></Open></Sect>}
    <Sect title="Decided">{<Table caption="Past transfers" rows={done} empty="No transfers have been decided yet." cols={[{ key: 'number', label: 'Transfer' }, { key: 'date', label: 'Date', kind: 'date' }, { key: 'from', label: 'From', cell: (r) => `${r.from_account}, ${r.from_department}` }, { key: 'to', label: 'To', cell: (r) => `${r.to_account}, ${r.to_department}` }, { key: 'reason', label: 'Reason', wide: true, cell: (r) => <>{r.reason}<span className="sub">{`Asked for by ${r.asked ?? 'NewBooks'}`}</span></> }, { key: 'amount', label: 'Amount', kind: 'money' }, { key: 'status', label: 'Decision', cell: (r) => <><Status of="transfer" is={r.status} /><span className="sub">{r.declined_why ? `${r.decided}: ${r.declined_why}` : r.decided}</span></> }]} />}</Sect>
  </Page>;
}
