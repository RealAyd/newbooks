import Link from 'next/link';
import { add, evidence, fromXero, leaveXero, load, map, readXero, run, trial, whichOrg } from '../do';
import { Drop } from '@/components/drop';
import { Form, Send } from '@/components/form';
import { Mapping } from '@/components/mapping';
import { Papers } from '@/components/papers';
import { FromXero } from '@/components/source';
import { Table } from '@/components/table';
import { History, when } from '@/components/trail';
import { Facts, Get, Mark, Note, Page, Sect, Status } from '@/components/ui';
import { FS, type FsLine, accounts, lineLabel } from '@/server/domain/ledger';
import { FILES, type FileKind, type MigrationCheck, moveState } from '@/server/domain/migration';
import { sourceOf } from '@/server/domain/sources';
import { eventsFor } from '@/server/domain/trail';
import { cantAdd } from '@/server/org';
import { found, idOf, screen } from '@/server/session';
import { showDate } from '@/lib/dates';
import { money } from '@/lib/money';

/** What each file is for, in terms of what is lost without it. */
const WHY: Record<FileKind, string> = {
  trial_balance: 'The closing balance of every account. Everything else is checked against it.', suppliers: 'Names, email addresses and payment terms.', customers: 'Names, email addresses and payment terms.',
  open_ap: 'A row for each unpaid invoice, credit and unmatched payment, so they can be paid from here.', open_ar: 'A row for each amount still owed, so receipts can be matched and late invoices chased.',
  open_orders: 'What is still to be delivered or invoiced, so the next delivery has an order to match.', uncleared: 'Payments and receipts the bank hasn\'t shown yet, so the first statement reconciles.',
  assets: 'Cost, depreciation and life, so depreciation carries on.', stock: 'How many of each item are held and what they cost, so the stock balance is made of things that can be sold and counted.', advance: 'Costs and income for months still to come, so each month takes its share.', contracts: 'End dates and notice periods, so no renewal is missed.', history: 'Past transactions, kept separately and searchable by their old references.',
};
const TO: Record<string, string> = { Suppliers: '/payables/suppliers', Customers: '/receivables/customers', 'Unpaid supplier items': '/payables', 'Unpaid customer items': '/receivables', 'Open orders': '/purchasing/orders', 'Uncleared bank items': '/banking', 'Items in stock': '/stock', 'Fixed assets': '/assets', 'Paid in advance': '/advance', Contracts: '/contracts', 'Past transactions': '/documents?kind=archive', 'Accounts with a balance': '/ledger' };
function Results({ checks }: { checks: MigrationCheck[] }) {
  const passed = checks.filter((k) => k.state === 'pass'), others = [...checks.filter((k) => k.state === 'fail'), ...checks.filter((k) => k.state === 'note')];
  return <div className="results">{others.length > 0 && <Outcomes checks={others} />}{passed.length > 0 && <details open={!others.length || undefined}><summary>{`${passed.length} check${passed.length === 1 ? '' : 's'} passed`}</summary><Outcomes checks={passed} /></details>}</div>;
}
function Outcomes({ checks }: { checks: MigrationCheck[] }) {
  return <ul className="checks">{checks.map((k) => <li key={k.key}><Mark tone={k.state === 'pass' ? 'good' : k.state === 'fail' ? 'bad' : 'quiet'} /><div><b>{k.title}</b><span className="unseen">{k.state === 'pass' ? '. Passed.' : k.state === 'fail' ? '. To put right.' : '. To note.'}</span><small>{k.detail}</small>{k.state !== 'pass' && !!k.rows?.length && <ul className="culprits">{k.rows.slice(0, 12).map((r) => <li key={r}>{r}</li>)}{k.rows.length > 12 && <li>{`and ${k.rows.length - 12} more, listed in the download`}</li>}</ul>}</div></li>)}</ul>;
}
export default async function Move({ params }: { params: Promise<{ id: string }> }) {
  const c = await screen('migration.run', 'migration'), id = await idOf(params), s = await found(moveState(c, id)), { move: m, checks, current } = s, r = m.last_report, done = m.status === 'committed';
  const [mine, events, src, why] = await Promise.all([done ? [] : accounts(c, 'and active'), eventsFor(c, [id]), done ? null : sourceOf(c, id), s.taken ? cantAdd(c.db, c.userId!) : null]), bad = checks.filter((k) => k.state === 'fail').length, homeless = s.accounts.filter((a) => a.balance && !a.to).length, ready = current && !!r?.passed && !s.taken, tb = !!s.files.trial_balance;
  const wrong = `${bad === 1 ? 'One thing needs' : `${bad} things need`} putting right before the balances can be loaded.`;
  const compared = r && r.compared.length > 0 && (current || done) ? r.compared : null, hidden = <input type="hidden" name="id" value={id} />;
  return <Page title={m.name} back={{ href: '/migration', label: 'Move records in' }} lead={<>{done ? `Loaded ${m.committed_at ? `on ${when(m.committed_at)}` : ''}. All ${r?.compared.length ?? 0} accounts matched ${m.source_system} to the penny. ` : !tb ? `Start with the closing trial balance at ${showDate(m.cutover)}. ` : bad ? `${wrong} ` : ready ? 'Every check passed, so the balances can be loaded. ' : 'The files agree with each other. Rehearse the move next. '}<Status of="migration" is={m.status} /></>} actions={r && (current || done) && <Get href={`/api/migration/${id}`}>{done ? 'Download the checks' : 'Download the rehearsal'}</Get>}>
    {s.taken && <Note tone="hold"><p>{`${c.org.name} already has entries, so these balances can't be loaded here. `}{why ?? <><Link href="/signup">Set up a new organisation</Link> for the move.</>}</p></Note>}
    <div className="main-side">
      <div>
        {done && r && <Sect title="What came across" aside={<Link href="/close">Go to month end</Link>}><Table caption="What came across" rows={r.loaded} href={(x) => TO[x.what] ?? null} keyOf={(x) => x.what} cols={[{ key: 'what', label: 'Records' }, { key: 'count', label: 'How many', kind: 'count' }, { key: 'value', label: 'Worth', kind: 'money', cell: (x) => (x.value === null ? '' : money(x.value, { symbol: false })) }]} /></Sect>}
        {done && <Sect title="Add the documents" lead="Scanned invoices, orders and delivery notes from the old system. Each is linked to the open item whose reference appears in its name or its text."><Drop send={evidence} fields={{ id }} accept=".pdf,.png,.jpg,.jpeg,.csv,.txt" title="Drop documents here, or choose files" hint="PDF or image, up to 10 MB each. Send as many as you like." label="Documents from the old system" /></Sect>}
        {!done && <Sect title={src ? '1. Read the figures, or add files' : '1. Add the files'} lead={src ? 'Only the trial balance is needed to start, but anything left out has to be entered by hand later.' : `Export these from ${m.source_system} as CSV. Only the trial balance is needed to start, but anything left out has to be entered by hand later.`}>
          {src && <FromXero s={src} id={id} at={showDate(m.cutover)} acts={{ connect: fromXero, choose: whichOrg, read: readXero, leave: leaveXero }} />}
          <Drop send={add} fields={{ id }} accept=".csv,.txt,text/csv" title="Drop the files here, or choose them" hint="CSV, up to 25 MB each. Adding one again replaces the earlier copy." label="Files from the old system" max={25 * 1024 * 1024} choice={{ name: 'kind', label: 'What the files hold', none: 'Work it out from their columns', options: Object.entries(FILES).map(([k, f]) => [k, f.name]) }} />
          <ul className="checks kinds">{(Object.keys(FILES) as FileKind[]).map((k) => { const f = s.files[k]; return <li key={k}><Mark tone={f ? 'good' : 'required' in FILES[k] ? 'bad' : 'quiet'} /><div><b>{FILES[k].name}</b><small>{f ? `${f.rows.toLocaleString('en-GB')} row${f.rows === 1 ? '' : 's'} from ${f.filename}` : WHY[k]}</small></div>{f ? <a href={`/api/migration/${id}/files/${k}`} download>Download<span className="unseen">{` the ${FILES[k].name.toLowerCase()}`}</span></a> : <a href={`/api/migration/templates/${k}`} download>{`Empty file`}<span className="unseen">{` for ${FILES[k].name.toLowerCase()}`}</span></a>}</li>; })}</ul>
          <details className="earlier"><summary>If something is in another currency</summary><p className="prose">Keep its amount in pounds, as the old books have it. Then add a column called currency with its code, such as EUR, and a column for the amount in that currency: amount_in_currency for unpaid or uncleared items, balance_in_currency for a bank account in the trial balance, unit_price_in_currency for orders and annual_value_in_currency for contracts.</p></details>
        </Sect>}
        {!done && tb && <Sect title="2. Give every account a home" lead={homeless ? 'NewBooks matched what it could by name. It doesn\'t guess at the rest.' : 'NewBooks matched these by name, or you chose them. Look through them once, because totals can agree with an account in the wrong place.'}>
          <Form act={map} keep>{hidden}<Mapping key={JSON.stringify(m.mapping)} rows={s.accounts} from={m.source_system} accounts={mine.map((a) => ({ id: a.code, label: `${a.code} ${a.name}`, group: lineLabel(c, a.fs_line as FsLine) }))} lines={(Object.keys(FS) as FsLine[]).filter((l) => l !== 'cash').map((l) => ({ id: l, label: lineLabel(c, l) }))} /><div className="buttons"><Send kind={homeless ? 'main' : 'plain'}>Save where they go</Send></div></Form>
        </Sect>}
        {!done && tb && <Sect title="3. Rehearse it" lead="A rehearsal loads everything, compares every account with the old system, and then takes it all out again.">
          <Form act={run}>{hidden}<div className="buttons"><Send kind={ready || homeless ? 'plain' : 'main'}>{current ? 'Rehearse again' : 'Rehearse the move'}</Send>{r && <p>{current ? `Rehearsal ${m.rehearsals}, ${when(r.at)}. ${r.passed ? 'Every check passed.' : wrong}` : 'Something has changed since the last rehearsal. The checks below describe the files as they are now.'}</p>}</div></Form>
          <Results checks={checks} />
        </Sect>}
        {compared && <Sect title="Every account, before and after"><details className="more-below" open={compared.length <= 20 || undefined}><summary>{`${compared.length} accounts, ${compared.filter((x) => x.source !== x.result).length || 'none'} different`}</summary><Table caption="Every account, before and after" rows={compared} keyOf={(x) => x.code} cols={[{ key: 'code', label: 'Code' }, { key: 'name', label: 'Account' }, { key: 'source', label: m.source_system, kind: 'money' }, { key: 'result', label: 'NewBooks', kind: 'money' }]} /></details></Sect>}
        {!done && tb && !c.org.settings.trial && <Sect title="4. Try it with your own figures" lead="A trial copy holds the same checked balances. Raise orders, match invoices and run reports in it. No email leaves it, and your real books stay as they are.">{ready ? <Form act={trial}>{hidden}<div className="buttons"><Send kind="plain">Open a trial copy</Send></div></Form> : <p className="empty">This opens once a rehearsal has passed.</p>}</Sect>}
        {!done && tb && <Sect title={`${c.org.settings.trial ? 4 : 5}. Load the balances`} lead={`This is the move itself. It can't be undone, and months up to ${showDate(m.cutover)} are closed afterwards.`}>{ready ? <Form act={load} sure={`Load the opening balances into ${c.org.name}? This can't be undone.`}>{hidden}<div className="buttons"><Send>Load the opening balances</Send></div></Form> : <p className="empty">This opens once a rehearsal has passed.</p>}</Sect>}
      </div>
      <div>
        <Sect title="Details"><Facts items={[['From', m.source_system], ['Balances at', showDate(m.cutover)], ['Files', done ? String(Object.keys(s.files).length) : `${Object.keys(s.files).length} of ${Object.keys(FILES).length}`], ['Rehearsals', String(m.rehearsals)]]} /></Sect>
        {done && <Sect title="What was checked"><Results checks={checks} /></Sect>}
        {done && <Sect title="Files with this move"><Papers c={c} type="migration" id={id} none="No documents have been added yet." /></Sect>}
        <Sect title="What happened"><History events={events} limit={14} /></Sect>
      </div>
    </div>
  </Page>;
}
