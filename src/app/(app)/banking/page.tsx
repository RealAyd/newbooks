import Link from 'next/link';
import { dropRule, toCustomer, toInvoice, toJournal, toPay, toRefund, undoMatch } from './do';
import { fetchNow } from './feeds/do';
import { Answer } from '@/components/bank-line';
import { Field, Form, Open, Over, Send } from '@/components/form';
import { More, limitOf } from '@/components/list';
import { Table } from '@/components/table';
import { when } from '@/components/trail';
import { Empty, Go, Note, Page, Sect, Tabs } from '@/components/ui';
import { allowed, hasModule } from '@/server/context';
import { accountsFor, customerList, departmentList, fundList, trade } from '@/server/choices';
import { bankAccounts, payWays, possible, reconcile, type Tx } from '@/server/domain/banking';
import { feedFor } from '@/server/domain/feeds';
import { owedList } from '@/server/domain/refunds';
import { reclaims } from '@/server/domain/tax-codes';
import { Query, isId, query, screen } from '@/server/session';
import { isDay, showDate, showDay } from '@/lib/dates';
import { HOME, cash, nameOf } from '@/lib/currency';
import { acc, money, sum } from '@/lib/money';
import { listed } from '@/lib/words';

const PATH = '/banking';
export default async function Bank({ searchParams }: { searchParams: Query }) {
  const c = await screen('bank.view', 'banking'), q = await query(searchParams), shown = q.n ? Math.min(limitOf(q), 600) : 15, banks = await bankAccounts(c), process = allowed(c, 'bank.process');
  const bank = banks.find((b) => isId(q.account) && b.id === q.account) ?? banks[0], at = isDay(q.at) && q.at <= c.today ? q.at : c.today;
  if (!bank) return <Page title="Bank accounts"><Empty>There are no bank accounts yet. An administrator can add one in settings.</Empty></Page>;
  const fed = await feedFor(c, bank.id), abroad = bank.currency !== HOME, say = (n: number) => cash(n, bank.currency), plain = (n: number) => cash(n, bank.currency, { symbol: false });
  const [{ pounds }] = abroad ? await c.db.q<{ pounds: number }>('select coalesce(sum(amount), 0) as pounds from ledger_lines where org_id = $1 and account_id = $2 and date <= $3', [c.org.id, bank.account_id, at]) : [{ pounds: 0 }];
  const [counts, r, open, done, rules] = await Promise.all([
    c.db.q<{ id: string; n: number }>('select bank_account_id as id, count(*) as n from bank_transactions where org_id = $1 and journal_id is null group by 1', [c.org.id]), reconcile(c, bank.id, at),
    c.db.q<Tx>(`select t.*, b.currency from bank_transactions t join bank_accounts b on b.id = t.bank_account_id where t.org_id = $1 and t.bank_account_id = $2 and t.journal_id is null order by t.date, t.description, t.amount, t.id limit 40`, [c.org.id, bank.id]),
    c.db.q(`select t.id, t.date, t.description, t.amount, t.match_note, t.journal_id, j.source, j.source_id, r.id as run_id from bank_transactions t join journals j on j.id = t.journal_id left join pay_runs r on r.org_id = j.org_id and r.id = j.source_id and j.source = 'pay_payment' where t.org_id = $1 and t.bank_account_id = $2 order by t.date desc, t.description, t.amount, t.id limit ${shown + 1}`, [c.org.id, bank.id]),
    c.db.q('select r.id, r.contains, a.code, a.name, d.name as department, f.name as fund from bank_rules r join accounts a on a.id = r.account_id left join departments d on d.id = r.department_id left join funds f on f.id = r.fund_id where r.org_id = $1 order by r.contains, r.id', [c.org.id])]);
  const pick = process && open.length ? await Promise.all([customerList(c), accountsFor(c, 'coding'), departmentList(c), fundList(c), possible(c, bank.id, open.map((t) => t.id)), payWays(c, open), trade(c, 'buying'), hasModule(c.org, 'receivables') ? owedList(c, 'customer') : undefined, hasModule(c.org, 'payables') ? owedList(c, 'supplier') : undefined]) : null, apart = Object.fromEntries(banks.filter((b) => b.currency !== bank.currency).map((b) => [b.account_id, { name: b.name, currency: b.currency }]));
  const waiting = counts.find((x) => x.id === bank.id)?.n ?? 0, names = new Map((pick?.[0] ?? []).map((x) => [x.id, x.label])), few = (r.notAtBank.length + r.notInLedger.length) > 0;
  const trail = (t: any): string => (t.source === 'payment' ? `/trail/payment/${t.source_id}` : t.source === 'receipt' ? `/receivables/receipts/${t.source_id}` : t.source === 'refund' ? `/refunds/${t.source_id}` : t.run_id && allowed(c, 'payroll.view') ? `/payroll/runs/${t.run_id}` : `/ledger/journals/${t.journal_id}`);
  return <Page title={banks.length > 1 ? 'Bank accounts' : bank.name} actions={<>{process && fed && !fed.over && fed.link.status === 'on' && <Form act={fetchNow} className="plain-form" label="Fetch the latest lines"><input type="hidden" name="bank" value={bank.id} /><Send>Fetch the latest lines</Send></Form>}{process && <Go plain={!!fed} href={`/banking/import?account=${bank.id}`}>Import a statement</Go>}<Go plain href="/banking/feeds">Bank feeds</Go></>}
    lead={waiting ? `${waiting} line${waiting === 1 ? '' : 's'} on the statement ${waiting === 1 ? 'needs' : 'need'} explaining. NewBooks matched the rest.` : r.lastLine ? `Every line on the statement is matched, up to ${showDay(r.lastLine)}.` : 'Import a statement and NewBooks will match it to payments, receipts and regular costs.'}>
    {fed && <Note tone={fed.over || fed.link.status !== 'on' || fed.feed.problem || fed.feed.differs_since ? 'hold' : undefined}>{fed.link.status !== 'on' ? `Lines for ${bank.name} came from ${fed.link.name}, which has to be connected again before any more come. `
      : fed.over ? `Lines for ${bank.name} come from ${fed.link.name}, but its 90 days ended on ${showDate(fed.link.ends_on)} and nothing has come since. `
        : `Lines for ${bank.name} come from ${fed.link.name} by themselves${fed.feed.fetched_at ? `, and the last came ${when(fed.feed.fetched_at)}` : ''}.${fed.feed.balance !== null ? ` ${fed.link.service === 'stripe' ? 'Stripe' : 'The bank'} says ${say(fed.feed.balance)} is in ${fed.link.service === 'stripe' ? 'it' : 'the account'}${fed.feed.differs_since ? ', which isn\'t what the lines here come to, so some may be missing' : ''}.` : ''}${fed.feed.problem ? ` The last time it was asked: ${fed.feed.problem}` : ''} `}
      {(fed.over || fed.link.status !== 'on') && <Link href="/banking/feeds">Bank feeds</Link>}</Note>}
    {banks.length > 1 && <Tabs label="Bank accounts" on={bank.id} items={banks.map((b) => ({ key: b.id, label: b.name, href: `${PATH}?account=${b.id}`, count: counts.find((x) => x.id === b.id)?.n ?? 0 }))} />}
    {open.length > 0 && <Sect title="Lines to explain"><ul className="bank-lines">{open.map((t) => {
      const s = t.suggestion, owed = pick?.[t.amount > 0 ? 8 : 7], back = s?.kind === 'refund' ? owed?.find((x) => x.id === s.id)?.name : undefined, found = pick?.[4][t.id] ?? [], ways = pick?.[5][t.id] ?? [], name = s?.kind === 'customer' ? names.get(s.id) : found.find((x) => x.id === s?.id)?.number;
      return <li key={t.id}>
        <div className="bank-line"><span className="when">{showDate(t.date)}</span><b>{t.description}</b><span className="n">{say(Math.abs(t.amount))}<small>{t.amount > 0 ? 'paid in' : 'paid out'}</small></span></div>
        <p>{s?.text ?? (t.by_hand ? 'Someone undid the match NewBooks made, so it is waiting for a person.' : ways.length ? `Payroll is waiting to pay this amount for ${listed(ways.map((w) => w.text), 'or')}.` : found.length ? `${found.length === 1 ? 'One entry' : `${found.length} entries`} in the ledger for this amount, but the dates are far apart.` : 'Nothing in the ledger is for this amount, and no rule covers it.')}</p>
        {pick && <div className="buttons">
          {s && name && <Form act={s.kind === 'customer' ? toCustomer : toJournal} className="plain-form"><input type="hidden" name="id" value={t.id} /><input type="hidden" name={s.kind === 'customer' ? 'customer' : 'journal'} value={s.id} /><Send>{s.kind === 'customer' ? `Yes, it is from ${name}` : `Match it to ${name}`}</Send></Form>}
          {s?.kind === 'abroad' && s.id && <Form act={toInvoice} className="plain-form"><input type="hidden" name="id" value={t.id} /><input type="hidden" name="invoice" value={s.id} /><Send>Yes, it paid all of it</Send></Form>}
          {back && <Form act={toRefund} className="plain-form"><input type="hidden" name="id" value={t.id} /><input type="hidden" name="party" value={s!.id} /><Send>{t.amount > 0 ? `Yes, ${back} paid it back` : `Yes, it went back to ${back}`}</Send></Form>}
          {ways.map((w) => <Form key={w.key} act={toPay} className="plain-form"><input type="hidden" name="id" value={t.id} /><input type="hidden" name="way" value={w.key} /><Send>{ways.length > 1 || s?.kind !== 'pay' ? `It paid ${w.text}` : 'Yes, that is what it paid'}</Send></Form>)}
          <Open label={(s && name) || back || ways.length ? 'It was something else' : 'Say what it was'}><Answer id={t.id} into={t.amount > 0} text={t.description} vat={reclaims(c.org, t.date)} abroad={!!pick[6]} apart={apart} customers={pick[0]} accounts={pick[1].filter((a) => a.id !== bank.account_id)} departments={pick[2]} funds={pick[3]} owed={owed} found={found.map((x) => ({ id: x.id, label: `${showDate(x.date)}, ${x.number}, ${x.description}` }))} /></Open>
        </div>}
      </li>; })}</ul>{waiting > open.length && <p className="more">{`Showing the oldest ${open.length} of ${waiting}.`}</p>}</Sect>}
    <Sect id="agreed" title="Does the bank agree with the ledger?" lead={r.difference ? `There is ${say(Math.abs(r.difference))} that the items below don't explain.` : `Yes, at ${showDate(at)}. ${few ? 'The items below account for the whole difference.' : 'The two balances are the same.'}${abroad ? ` It is all in ${nameOf(bank.currency)}, and in the books at ${money(pounds)}.` : ''}`}>
      <form className="filters" action={PATH}><input type="hidden" name="account" value={bank.id} /><label className="field"><span>At the end of</span><input type="date" name="at" defaultValue={at} max={c.today} /></label><button className="btn" type="submit">Show</button>{allowed(c, 'reports.view') && <Link href={`/reports/bank-reconciliation?bank=${bank.id}&at=${at}`}>Print this</Link>}</form>
      <div className="scroll"><table className="figures"><caption className="unseen">Bank reconciliation</caption><tbody>
        <tr><th scope="row">Balance on the bank statement</th><td className="n">{acc(r.statement)}</td></tr>
        {r.notInLedger.length > 0 && <tr><th scope="row">{`On the statement but not in the ledger yet (${r.notInLedger.length})`}</th><td className="n">{acc(-sum(r.notInLedger, (t) => t.amount))}</td></tr>}
        {r.notAtBank.length > 0 && <tr><th scope="row">{`In the ledger but not on the statement yet (${r.notAtBank.length})`}</th><td className="n">{acc(sum(r.notAtBank, (t) => t.amount))}</td></tr>}
        {r.difference !== 0 && <tr className="bad"><th scope="row">Not explained</th><td className="n">{acc(-r.difference)}</td></tr>}
        <tr className="total"><th scope="row">Balance in the ledger</th><td className="n">{acc(r.ledger)}</td></tr></tbody></table></div>
      {r.notAtBank.length > 0 && <Table caption="In the ledger but not on the statement" rows={r.notAtBank.slice(-20)} href={(j) => `/ledger/journals/${j.id}`} cols={[{ key: 'date', label: 'Date', kind: 'date' }, { key: 'number', label: 'Entry' }, { key: 'description', label: 'In the ledger, not at the bank yet', wide: true }, { key: 'amount', label: 'Amount', kind: 'money', cell: (j) => plain(j.amount) }]} />}
    </Sect>
    <Sect title="Matched lines">{done.length ? <><Table caption="Matched bank lines" rows={done.slice(0, shown)} cols={[{ key: 'date', label: 'Date', kind: 'date' }, { key: 'description', label: 'On the statement', wide: true, cell: (t) => <><Link href={trail(t)}>{t.description}</Link><span className="sub">{t.match_note}</span></> }, { key: 'amount', label: 'Amount', kind: 'money', cell: (t) => plain(t.amount) }, ...(process ? [{ key: 'undo', label: '', cell: (t: any) => <Over label="Undo" title={`${t.description}, ${say(Math.abs(t.amount))} on ${showDate(t.date)}`}><Form act={undoMatch}><input type="hidden" name="id" value={t.id} /><Field label="Why it is wrong" hint={t.source === 'bank' ? 'What was posted for this line will be reversed.' : t.source === 'receipt' && String(t.match_note).startsWith('received as') ? 'The receipt will be reversed and the invoices it paid will be owed again.' : t.source === 'refund' && String(t.match_note).startsWith('given back as') ? 'The refund will be reversed, and what it settled will be owed back again.' : t.source === 'pay_payment' && String(t.match_note).startsWith('paid as') ? 'The payment will be reversed, and what it paid will be owed again.' : 'The entry stays in the ledger. Only the match is undone.'}><input name="reason" required maxLength={200} /></Field><div className="buttons"><Send>Undo the match</Send></div></Form></Over> }] : [])]} /><More rows={done} n={shown} q={{ ...q, account: bank.id }} path={PATH} /></> : <Empty>Nothing has been matched yet.</Empty>}</Sect>
    {rules.length > 0 && <Sect title="Rules" lead="Lines containing these words are posted without asking. A rule is saved when you explain a line and choose to always do the same.">
      <Table caption="Rules for bank lines" rows={rules} cols={[{ key: 'contains', label: 'When the line contains' }, { key: 'name', label: 'Post it to', wide: true, cell: (x) => <>{`${x.code} ${x.name}`}{(x.department || x.fund) && <span className="sub">{[x.department, x.fund].filter(Boolean).join(', ')}</span>}</> }, ...(process ? [{ key: 'drop', label: '', cell: (x: any) => <Form act={dropRule} className="plain-form" sure={`Remove the rule for "${x.contains}"? Lines already posted stay as they are.`}><input type="hidden" name="id" value={x.id} /><Send kind="link" small>Remove</Send></Form> }] : [])]} /></Sect>}
  </Page>;
}
