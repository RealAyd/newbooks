import Link from 'next/link';
import { account } from './do';
import { Field, Form, Open, Send } from '@/components/form';
import { linkTo } from '@/components/list';
import { Table } from '@/components/table';
import { Go, Page, Sect, Tabs } from '@/components/ui';
import { allowed } from '@/server/context';
import { Balance, FS, FsLine, lineLabel, natural, trialBalance } from '@/server/domain/ledger';
import { Query, query, screen } from '@/server/session';
import { isDay, showDate } from '@/lib/dates';
import { acc } from '@/lib/money';

const GROUPS = [['asset', 'What you own and are owed'], ['liability', 'What you owe'], ['equity', 'Capital and reserves'], ['income', 'Income this year'], ['expense', 'Costs this year']] as const;
export default async function Accounts({ searchParams }: { searchParams: Query }) {
  const c = await screen('ledger.view'), q = await query(searchParams), at = isDay(q.at) && q.at <= c.today ? q.at : c.today, find = (q.q ?? '').trim().toLowerCase(), view = q.view === 'retired' ? 'retired' : 'use';
  const all = (await trialBalance(c, at)).filter((a) => !find || `${a.code} ${a.name}`.toLowerCase().includes(find)), rows = all.filter((a) => (view === 'use' ? a.active || a.balance : !a.active && !a.balance)), manage = allowed(c, 'settings.manage');
  const retired = all.filter((a) => !a.active && !a.balance).length;
  return <Page title="Accounts" lead={`Every account in the ledger, with its balance on ${showDate(at)}. Open one to see what is in it.`} actions={<>{allowed(c, 'journal.draft') && <Go href="/ledger/journals/new">Enter a journal</Go>}<Go plain href={`/reports/trial-balance?at=${at}`}>Trial balance</Go></>}>
    <form className="filters" action="/ledger"><label className="field search"><span>Find by code or name</span><input type="search" name="q" defaultValue={q.q} /></label><label className="field"><span>Balance on</span><input type="date" name="at" max={c.today} defaultValue={at} /></label>{view === 'retired' && <input type="hidden" name="view" value={view} />}<button className="btn" type="submit">Show</button></form>
    {(retired > 0 || view === 'retired') && <Tabs label="Views" on={view} items={[{ key: 'use', label: 'In use', href: linkTo('/ledger', { q: q.q, at: q.at }), count: all.length - retired }, { key: 'retired', label: 'Not in use', href: linkTo('/ledger', { q: q.q, at: q.at, view: 'retired' }), count: retired }]} />}
    {GROUPS.map(([type, title]) => { const own = rows.filter((a) => a.type === type); return own.length > 0 && <Sect key={type} title={title}><div className="even"><Table caption={title} rows={own} href={(a: Balance) => `/ledger/accounts/${a.id}`} cols={[{ key: 'name', label: 'Account', cell: (a) => `${a.code} ${a.name}` }, { key: 'line', label: 'In the statements', cell: (a) => lineLabel(c, a.fs_line as FsLine) }, { key: 'balance', label: 'Balance', kind: 'money', cell: (a) => acc(natural(a, a.balance)) }]} /></div></Sect>; })}
    {!rows.length && <p className="empty sect">{find ? 'No account matches that.' : 'There are no accounts here.'}</p>}
    <p className="more">Brackets mean the balance is the other way round from usual, such as an overdrawn bank account.</p>
    {manage && <Sect title="Add an account"><Open label="Add an account"><Form act={account}>
      <div className="row"><Field label="Code" hint="Four digits."><input name="code" required inputMode="numeric" maxLength={4} pattern="\d{4}" title="Four digits" /></Field><Field label="Name"><input name="name" required maxLength={120} /></Field><Field label="Where it appears in the statements"><select name="line" required defaultValue=""><option value="" disabled>Choose</option>{Object.keys(FS).map((l) => <option key={l} value={l}>{lineLabel(c, l as FsLine)}</option>)}</select></Field></div>
      {c.org.sector === 'business' && <><label className="tick"><input type="checkbox" name="taxed" /><span>Not allowed as a cost for corporation tax<small>Such as entertaining customers.</small></span></label><label className="tick"><input type="checkbox" name="allowance" /><span>Equipment that qualifies for the annual investment allowance<small>Only for fixed assets. Cars, land and buildings don&apos;t qualify.</small></span></label></>}
      <p className="more">A fixed asset account takes two codes: this one for the cost, and the next one for its depreciation.</p>
      <div className="buttons"><Send>Add the account</Send></div></Form></Open></Sect>}
  </Page>;
}
