import Link from 'next/link';
import { addAQuote, askSuppliers, dropQuote, goAhead, noPrice } from '@/app/(app)/purchasing/do';
import { Field, Form, Open, Send } from './form';
import { Options } from './lines';
import { Table } from './table';
import { Note, Sect } from './ui';
import type { Ctx } from '@/server/context';
import { canEmail } from '@/server/core';
import { ACCEPT } from '@/server/domain/documents';
import { inboxOf } from '@/server/domain/mail';
import { Quote, Quotes as All, whoCouldQuote } from '@/server/domain/quotes';
import { RATES } from '@/server/domain/tax-codes';
import { addDays, showDate } from '@/lib/dates';
import { money } from '@/lib/money';

const more = (n: number) => (n === 1 ? 'one more' : `${n} more`);
/** What stands between them and a price, in the order that somebody would want to know it. */
const state = (q: Quote, open: boolean): string | null => ({
  priced: q.chosen ? 'The supplier asked for here.' : q.askedOn && q.receivedOn ? `Asked on ${showDate(q.askedOn)}, and answered on ${showDate(q.receivedOn)}.` : null,
  waiting: `Asked on ${showDate(q.askedOn!)}. No answer${open ? ' yet' : ''}.`, unsent: 'The email to them couldn\'t be sent. Ask them another way, or correct their address and ask again.',
  unread: open ? 'They answered without one clear price. Add it below once you know it.' : `Answered on ${showDate(q.receivedOn!)}, after this was decided.`, declined: 'They won\'t be giving a price.',
})[q.state];

/** Every price gathered for a request, next to the one it asks for, and the ways to get more. */
export async function Quotes({ c, r, q, may, mine, settled }: { c: Ctx; r: { id: string; number: string; supplier: string; status: string }; q: All; may: boolean; mine: boolean; /** Somebody has already approved it with these in front of them. */ settled: boolean }) {
  const open = r.status === 'submitted', others = q.rows.slice(1);
  if (!others.length && !q.needed && !may) return null;
  const email = canEmail(c.org), who = may && email ? await whoCouldQuote(c, r.id) : [], list = who.map((s) => ({ id: s.id, label: s.name, group: who.some((x) => x.before) ? (s.before ? 'Billed you for the same kind of thing' : 'Other suppliers') : undefined }));
  const names = may ? [...new Set([...others.filter((x) => x.price === null).map((x) => x.company), r.supplier, ...(await c.db.q<{ name: string }>('select name from suppliers where org_id = $1 and active order by name', [c.org.id])).map((s) => s.name)])] : [], id = <input type="hidden" name="id" value={r.id} />;
  const Actions = ({ x }: { x: Quote }) => <span className="row-do">
    {mine && !settled && x.price !== null && x.supplierId && <Link href={`/purchasing/requisitions/new?again=${r.id}&quote=${x.id}`}>Buy from them instead</Link>}
    {['waiting', 'unsent', 'unread'].includes(x.state) && <Form act={noPrice} className="plain-form"><input type="hidden" name="id" value={x.id!} /><Send kind="link">They won&apos;t quote</Send></Form>}
    {!settled && <Form act={dropQuote} className="plain-form" sure={`Remove ${x.company} from this request?`}><input type="hidden" name="id" value={x.id!} /><Send kind="link">Remove<span className="unseen">{` ${x.company}`}</span></Send></Form>}
  </span>;
  return <Sect id="quotes" title="Quotes">
    {open && q.short > 0 && !q.reason && <Note tone="hold"><p>{`It needs ${q.needed} quotes, counting ${r.supplier}'s, and has ${q.has}. It goes for approval when there ${q.short === 1 ? 'is' : 'are'} ${more(q.short)}, or when somebody says why there can't be.`}</p>
      {may && <Open label="Go ahead without more quotes" kind="link"><Form act={goAhead}>{id}<Field label="Why there can't be more" hint="The person who approves it sees this, and so does an auditor."><textarea name="reason" required minLength={5} maxLength={600} /></Field><div className="buttons"><Send>Send for approval</Send></div></Form></Open>}</Note>}
    {q.reason && <Note><p>{`It needed ${q.needed} quotes and ${open ? 'has' : 'had'} ${q.has}. ${q.by} said why: ${q.reason}`}</p></Note>}
    {others.length > 0 || q.rows[0].documentId || q.rows[0].says !== null ? <Table caption="Quotes" rows={q.rows as (Quote & Record<string, unknown>)[]} keyOf={(x) => x.id ?? x.company} cols={[
      { key: 'company', label: 'Supplier', wide: true, cell: (x) => <>{x.supplierId ? x.company : <>{x.company}<span className="sub">Not one of your suppliers yet.</span></>}{state(x, open) && <span className="sub">{state(x, open)}</span>}{x.says !== null && <span className="sub">{`Their own quote says ${money(x.says)}.`}</span>}{x.note && <span className="sub quoted">{x.note}</span>}{x.documentId && <span className="sub"><a href={`/api/documents/${x.documentId}`} target="_blank" rel="noreferrer">{x.filename}</a></span>}{may && x.id && !x.chosen && <Actions x={x} />}</> },
      { key: 'price', label: q.withVat ? 'Price with VAT' : 'Price before VAT', kind: 'money' },
      { key: 'more', label: 'Against this request', kind: 'money', cell: (x) => (x.more === null ? null : x.more === 0 ? 'The same' : `${money(Math.abs(x.more))} ${x.more < 0 ? 'less' : 'more'}`) },
    ]} /> : !q.needed && <p className="empty">{open ? `Only ${r.supplier}'s price so far.` : `Only ${r.supplier}'s price.`}</p>}
    {may && <div className="buttons">
      {list.length > 0 && <Open label="Ask suppliers for a price"><Form act={askSuppliers}>{id}
        <div className="row">{[0, 1, 2].slice(0, list.length).map((i) => <Field key={i} label={['Ask', 'And', 'And'][i]}><select name="who" required={!i}><Options list={list} none={i ? 'Nobody else' : 'Choose'} /></select></Field>)}<Field label="Answer by"><input type="date" name="by" min={c.today} defaultValue={addDays(c.today, 7)} /></Field></div>
        <Field label="Anything to add" hint={`They see what you need, how many and by when. They don't see your price, your budget or who else you ask. ${inboxOf(c.org) ? 'Their answers are filed here when they arrive.' : 'Add what they send back here.'}`}><textarea name="extra" maxLength={1000} /></Field>
        <div className="buttons"><Send>Send the request</Send></div></Form></Open>}
      <Open label="Add a quote"><Form act={addAQuote}>{id}
        <Field label="File" hint="Leave the rest empty to have the name and the price read from it."><input type="file" name="files" accept={ACCEPT} /></Field>
        <div className="row"><Field label="Who it is from"><input name="company" list="quoters" maxLength={160} autoComplete="off" /></Field><Field label="Their price before VAT"><input name="net" className="n" inputMode="decimal" /></Field>{q.withVat && <Field label="VAT they charge"><select name="tax"><Options list={RATES.map(([k, label]) => ({ id: k, label }))} /></select></Field>}</div>
        <datalist id="quoters">{names.map((n) => <option key={n} value={n} />)}</datalist>
        <Field label="Anything it leaves out"><input name="note" maxLength={300} placeholder="For example, delivery is extra" /></Field>
        <div className="buttons"><Send>Add this quote</Send></div></Form></Open>
      {!email && <p>Email isn&apos;t connected, so ask suppliers yourself and add what they send back.</p>}
    </div>}
  </Sect>;
}
