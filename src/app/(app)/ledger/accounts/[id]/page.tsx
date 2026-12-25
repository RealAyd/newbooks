import Link from 'next/link';
import { account } from '../../do';
import { Field, Filters, Form, Open, Send } from '@/components/form';
import { Options } from '@/components/lines';
import { limitOf, linkTo } from '@/components/list';
import { Table } from '@/components/table';
import { Page, Sect } from '@/components/ui';
import { departmentList } from '@/server/choices';
import { allowed } from '@/server/context';
import { one } from '@/server/core';
import { Account, FsLine, lineLabel, natural, yearOf } from '@/server/domain/ledger';
import { SOURCES } from '@/server/reports/accounts';
import { DOC, DOC_FROM, explainMovement, linkFor } from '@/server/reports/variance';
import { Query, found, idOf, isId, query, screen } from '@/server/session';
import { addDays, isDay, showDate } from '@/lib/dates';
import { acc, money, sum } from '@/lib/money';

export default async function AccountPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Query }) {
  const c = await screen('ledger.view'), id = await idOf(params), q = await query(searchParams), n = limitOf(q), y = yearOf(c, c.today);
  const a = await found(one<Account>(c, 'select * from accounts where org_id = $1 and id = $2', [c.org.id, id])), pl = a.type === 'income' || a.type === 'expense';
  const to = isDay(q.to) ? q.to : c.today, from = isDay(q.from) && q.from <= to ? q.from : yearOf(c, to).start, dept = isId(q.department) ? q.department : null, since = pl ? yearOf(c, from).start : '0001-01-01';
  const [[t], rows, departments, move, [bank]] = await Promise.all([
    c.db.q('select coalesce(sum(amount) filter (where date < $3 and date >= $6), 0) as before, coalesce(sum(debit) filter (where date >= $3), 0) as debit, coalesce(sum(credit) filter (where date >= $3), 0) as credit, count(*) filter (where date >= $3) as n from ledger_lines where org_id = $1 and account_id = $2 and date <= $4 and ($5::uuid is null or department_id = $5)', [c.org.id, id, from, to, dept, since]),
    c.db.q(`select l.id, l.date, l.number, l.journal_id, l.source, l.source_id, coalesce(l.description, l.journal_description) as description, d.name as department, coalesce(s.name, u.name) as party, l.debit, l.credit, l.amount, ${DOC} from ledger_lines l left join departments d on d.id = l.department_id left join suppliers s on s.id = l.supplier_id left join customers u on u.id = l.customer_id ${DOC_FROM}
      where l.org_id = $1 and l.account_id = $2 and l.date between $3 and $4 and ($5::uuid is null or l.department_id = $5) order by l.date desc, l.number desc, l.line_no desc limit ${n + 1}`, [c.org.id, id, from, to, dept]),
    departmentList(c), dept ? null : explainMovement(c, id, from, to), a.control === 'bank' ? c.db.q('select id from bank_accounts where org_id = $1 and account_id = $2', [c.org.id, id]) : [],
  ]);
  const opening = natural(a, t.before), closing = natural(a, t.before + t.debit - t.credit), name = departments.find((d) => d.id === dept)?.label;
  let run = closing;
  const shown = rows.slice(0, n).map((r) => { const after = run; run = (run - natural(a, r.amount)) || 0; return { ...r, after }; }), top = move?.rows.slice(0, 6) ?? [], rest = move ? sum(move.rows.slice(6), (r) => r.amount) : 0;
  return <Page title={`${a.code} ${a.name}`} back={{ href: '/ledger', label: 'Accounts' }} lead={`${money(closing)} on ${showDate(to)}${name ? ` for ${name}` : ''}. Shown in the statements under ${lineLabel(c, a.fs_line as FsLine)}.${a.active ? '' : ' This account is no longer in use.'}`}>
    <Filters action={`/ledger/accounts/${id}`}><label className="field"><span>From</span><input type="date" name="from" defaultValue={from} key={from} /></label><label className="field"><span>To</span><input type="date" name="to" defaultValue={to} key={`t${to}`} /></label><label className="field"><span>Department</span><select name="department" defaultValue={dept ?? ''} key={`d${dept}`}><Options list={departments} none="All departments" /></select></label><noscript><button className="btn" type="submit">Show</button></noscript></Filters>
    {bank && <p className="more"><Link href={`/banking?account=${bank.id}`}>Match this account to the bank statement</Link></p>}
    {move && move.rows.length > 0 && <Sect title="What moved it" lead={`From ${money(opening)} on ${showDate(addDays(from, -1))} to ${money(closing)} on ${showDate(to)}.`}>
      <Table caption="What moved this account" rows={[...top, ...(rest ? [{ what: 'Everything else', amount: rest, count: sum(move.rows.slice(6), (r) => r.count), links: [] }] : [])]} keyOf={(r) => r.what} cols={[{ key: 'what', label: 'What', wide: true, cell: (r) => <>{r.what}{r.links.length > 0 && <span className="sub">{r.links.map((l, i) => <span key={l.href}>{i > 0 && ', '}<Link href={l.href}>{l.label}</Link></span>)}{r.count > r.links.length && ` and ${r.count - r.links.length} more`}</span>}</> }, { key: 'count', label: 'Entries', kind: 'count' }, { key: 'amount', label: 'Effect', kind: 'money', cell: (r) => acc(r.amount) }]} total={{ what: 'Change', amount: acc(closing - opening) }} />
    </Sect>}
    <Sect title="Entries" lead="Newest first. The last column is the balance after each one."><Table caption="Entries in this account" rows={shown} empty={`Nothing was posted here between ${showDate(from)} and ${showDate(to)}.`}
      cols={[{ key: 'date', label: 'Date', kind: 'date' }, { key: 'description', label: 'Details', wide: true, cell: (r) => <>{r.description}<span className="sub">{[r.party && !r.description.includes(r.party) && r.party, r.department].filter(Boolean).join(', ')}</span></> }, { key: 'source', label: 'From', cell: (r) => { const l = linkFor(r); return <><Link href={l.href}>{l.label}</Link><span className="sub">{SOURCES[r.source] ?? r.source}</span></>; } }, { key: 'debit', label: 'Debit', kind: 'money', cell: (r) => (r.debit ? money(r.debit, { symbol: false }) : '') }, { key: 'credit', label: 'Credit', kind: 'money', cell: (r) => (r.credit ? money(r.credit, { symbol: false }) : '') }, { key: 'after', label: 'Balance', kind: 'money', cell: (r) => acc(r.after) }]}
      total={shown.length ? { date: 'Total', debit: money(t.debit, { symbol: false }), credit: money(t.credit, { symbol: false }) } : undefined} />
      {rows.length > n ? <p className="more">{`The latest ${n} of ${t.n} are shown. The totals cover all of them. `}<Link scroll={false} href={linkTo(`/ledger/accounts/${id}`, { from, to, department: dept, n: String(n * 2) })}>Show more</Link></p> : opening !== 0 && <p className="more">{`The balance before ${showDate(from)} was ${money(opening)}.`}</p>}
      {allowed(c, 'reports.view') && <p className="more"><Link href={linkTo('/reports/general-ledger', { account: id, from, to, department: dept })}>Open as a report, to download it</Link></p>}</Sect>
    {allowed(c, 'settings.manage') && <Sect title="Change this account"><Open label="Rename it or stop using it"><Form act={account}><input type="hidden" name="id" value={id} /><Field label="Name"><input name="name" required maxLength={120} defaultValue={a.name} /></Field>{a.control ? <><input type="hidden" name="active" value="yes" /><p className="more">NewBooks posts to this account itself, so it always stays in use.</p></> : <label className="tick"><input type="checkbox" name="active" defaultChecked={a.active} /><span>In use<small>An account can only be retired once its balance is nothing.</small></span></label>}<div className="buttons"><Send>Save</Send></div></Form></Open></Sect>}
  </Page>;
}
