import Link from 'next/link';
import { start } from './do';
import { Field, Form, Open, Send } from '@/components/form';
import { Table } from '@/components/table';
import { Note, Page, Sect, Status } from '@/components/ui';
import { projects } from '@/server/domain/migration';
import { cantAdd } from '@/server/org';
import { screen } from '@/server/session';

export default async function Moves() {
  const c = await screen('migration.run', 'migration'), [list, [{ n }]] = await Promise.all([projects(c), c.db.q<{ n: number }>('select count(*) as n from journals where org_id = $1', [c.org.id])]), done = list.some((m) => m.status === 'committed'), taken = n > 0 && !done, why = taken ? await cantAdd(c.db, c.userId!) : null;
  return <Page title="Move records in" lead="Bring balances, unpaid invoices, open orders, contracts and history from another system. The whole move is rehearsed and checked first, as often as you like, and nothing is kept until every check passes.">
    {taken && <Note><p>{`${c.org.name} already has entries, and opening balances can only go into empty books. `}{why ?? <><Link href="/signup">Set up a new organisation</Link> and move your records into that.</>}</p></Note>}
    {list.length > 0 && <Table caption="Moves" rows={list} href={(m) => `/migration/${m.id}`} cols={[{ key: 'name', label: 'Move', wide: true }, { key: 'source_system', label: 'From' }, { key: 'cutover', label: 'Balances at', kind: 'date' }, { key: 'rehearsals', label: 'Rehearsals', kind: 'count' }, { key: 'status', label: 'Where it is', cell: (m) => <Status of="migration" is={m.status} /> }]} />}
    {!done && !taken && <div className={list.length ? 'sect' : undefined}><Open label="Start a move" kind={list.length ? 'plain' : 'main'} open={!list.length}><Form act={start} keep className="form">
      <Field label="The system you are leaving" hint="If it is Xero, NewBooks can read the main figures from it itself."><input name="source" required maxLength={60} placeholder="The name of your old accounting software" /></Field>
      <Field label="Date of the closing balances" hint="Usually the last day of a month you have closed there."><input type="date" name="cutover" required max={c.today} /></Field>
      <div className="buttons"><Send>Start the move</Send></div></Form></Open></div>}
    <Sect title="What moves across"><ul className="prose"><li>Every account balance, compared with the old system to the penny.</li><li>Each unpaid invoice, credit and unmatched payment, so nothing is only a total.</li><li>Orders that are part delivered or part invoiced, with what is still to come.</li><li>Payments and receipts the bank hasn&apos;t shown yet.</li><li>Costs and income paid in advance, for the months they still cover.</li><li>Fixed assets and contracts, with their dates.</li><li>Past transactions, kept separately and searchable by their old references.</li><li>Scanned documents, linked to the items they belong to.</li></ul>{done && <p className="sub">Months up to the closing date are closed in NewBooks, because their detail came from the old system.</p>}</Sect>
  </Page>;
}
