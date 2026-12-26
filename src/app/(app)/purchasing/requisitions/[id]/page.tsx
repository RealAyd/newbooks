import Link from 'next/link';
import { notFound } from 'next/navigation';
import { decide, takeBack } from '../../do';
import { Field, Form, Send } from '@/components/form';
import { Declined, InPlaceOf } from '@/components/declined';
import { Papers } from '@/components/papers';
import { Quotes } from '@/components/quotes';
import { Table } from '@/components/table';
import { Checks, History, Slips, when } from '@/components/trail';
import { Facts, Go, Head, Mark, Note, Sect, Status } from '@/components/ui';
import { ROLES, Role, allowed, hasModule } from '@/server/context';
import { earlier } from '@/server/domain/again';
import { askedOf, canDecide, checkBudget, mayOpen } from '@/server/domain/purchasing';
import { mayQuote, quotesFor } from '@/server/domain/quotes';
import { TAX, TaxCode, reclaims, vatOn } from '@/server/domain/tax-codes';
import { trail } from '@/server/domain/trail';
import { idOf, screen } from '@/server/session';
import { showDate } from '@/lib/dates';
import { cash, foreign, inOwn, rateText } from '@/lib/currency';
import { lineTotal, money, sum } from '@/lib/money';

export default async function Request({ params }: { params: Promise<{ id: string }> }) {
  const c = await screen('purchasing.view', 'purchasing'), id = await idOf(params);
  const [r] = await c.db.q('select r.*, u.name as requester, v.name as receiver, d.name as department, s.name as supplier from requisitions r join users u on u.id = r.requester_id left join users v on v.id = r.receiver_id join departments d on d.id = r.department_id join suppliers s on s.id = r.supplier_id where r.org_id = $1 and r.id = $2', [c.org.id, id]);
  if (!r || !(await mayOpen(c, 'requisition', id))) notFound();
  const [lines, t, can, steps, q, [next], chain] = await Promise.all([
    c.db.q('select l.*, a.name as account, f.name as fund from requisition_lines l join accounts a on a.id = l.account_id left join funds f on f.id = l.fund_id where l.org_id = $1 and l.requisition_id = $2 order by l.line_no', [c.org.id, id]),
    trail(c, 'requisition', id), canDecide(c, id),
    c.db.q("select a.*, w.name as who, b.name as by from approvals a left join users w on w.id = a.approver_id left join users b on b.id = a.decided_by where a.org_id = $1 and a.entity_type = 'requisition' and a.entity_id = $2 order by a.step", [c.org.id, id]), quotesFor(c, id),
    c.db.q<{ id: string; number: string }>('select id, number from requisitions where org_id = $1 and replaces = $2 order by number desc limit 1', [c.org.id, id]), r.replaces ? earlier(c, 'requisition', id) : [],
  ]);
  // It may have been asked of another department, whose requests they can't open. Whoever decides still needs to know.
  const seen = new Set<string>(); for (const x of next ? [...chain, next] : chain) if (await mayOpen(c, 'requisition', x.id)) seen.add(x.id);
  const to = (x: string) => (seen.has(x) ? `/purchasing/requisitions/${x}` : null), before = chain.filter((x) => can.ok || seen.has(x.id)), newer = next && { href: to(next.id), number: next.number };
  const rows = lines.map((l) => ({ ...l, net: lineTotal(l.qty, inOwn(l, 'unit_price')), each: inOwn(l, 'unit_price') })), abroad = foreign(r), say = (n: number) => cash(n, r.currency), plain = (n: number) => cash(n, r.currency, { symbol: false }), net = sum(rows, (l) => l.net), vat = sum(rows, (l) => vatOn(l.net, l.tax_code)), open = r.status === 'submitted', short = open && q.short > 0 && !q.reason;
  const budget = open && hasModule(c.org, 'budgeting') && (allowed(c, 'budget.view') || allowed(c, 'budget.own')) ? await checkBudget(c, r.department_id, lines.map((l) => ({ accountId: l.account_id, qty: l.qty, unitPrice: l.unit_price, taxCode: l.tax_code })), id) : [];
  const no = steps.find((s) => s.status === 'rejected'), mine = r.requester_id === c.userId, asked = new Map(await Promise.all(steps.filter((s) => s.status === 'waiting' && s.approver_role).map(async (s) => [s.id, await askedOf(c, s, steps, r.requester_id)] as const)));
  return <div className="page">
    <Head part="request" kind="Requisition" number={r.number} title={r.title} back={{ href: '/purchasing/requisitions', label: 'Requests' }} status={<Status of="requisition" is={short ? 'quotes' : r.status} />}
      lead={`${say(net)} before VAT, from ${r.supplier}.${abroad ? ` That is ${money(sum(lines, (l) => lineTotal(l.qty, l.unit_price)))} at the rate on the day.` : ''}`} actions={<>{mine && open && <Form act={takeBack} className="plain-form" sure={`Withdraw ${r.number}?`}><input type="hidden" name="id" value={id} /><Send kind="plain">Withdraw</Send></Form>}{mine && r.status === 'cancelled' && !newer && <Go href={`/purchasing/requisitions/new?again=${id}`}>Change it and ask again</Go>}</>} />
    <Slips slips={t.slips} on={id} />
    <div className="main-side sect">
      <div>
        {r.status === 'rejected' && <Declined c={c} entity="requisition" id={id} by={no?.by ?? null} why={no?.comment ?? null} newer={newer && { ...newer, says: `${mine ? 'You' : r.requester} asked again, as` }}>{mine && <Go href={`/purchasing/requisitions/new?again=${id}`}>Change it and ask again</Go>}</Declined>}
        {r.status === 'cancelled' && newer && <Note><p>This was replaced by {newer.href ? <Link href={newer.href}>{newer.number}</Link> : newer.number}.</p></Note>}
        {open && <InPlaceOf before={before} href={to} unit=" before VAT" />}
        {can.ok && <Sect title="Your decision"><Form act={decide}><input type="hidden" name="id" value={id} />
          <Field label="Comment" hint={q.needed && q.cheaper ? `${q.cheaper.company} is ${money(q.saving)} cheaper, so say why ${r.supplier} is the better choice.` : 'Needed only if you decline.'}><textarea name="comment" maxLength={1000} /></Field>
          <div className="buttons"><Send name="decision" value="approve">Approve</Send><Send kind="stop" name="decision" value="decline">Decline</Send></div>
        </Form></Sect>}
        {can.why && <Note tone="hold">{can.why}</Note>}
        <Sect title="What was asked for">
          <Table caption="Items" rows={rows} cols={[{ key: 'description', label: 'Item', wide: true, cell: (l) => <>{l.description}<span className="sub">{[l.account, l.fund].filter(Boolean).join(', ')}</span></> }, { key: 'qty', label: 'Quantity', kind: 'qty' }, { key: 'each', label: 'Price each', kind: 'money', cell: (l) => plain(l.each) }, { key: 'tax_code', label: 'VAT', cell: (l) => TAX[l.tax_code as TaxCode].label }, { key: 'net', label: 'Before VAT', kind: 'money', cell: (l) => plain(l.net) }]} total={{ description: 'Total', net: plain(net) }} />
          <p className="more">{`${vat || !abroad ? `With VAT of ${say(vat)}, the total is ${say(net + vat)}.` : 'They won\'t charge VAT on this.'}${vat && !reclaims(c.org, r.date) ? ` ${c.org.name} can't reclaim that VAT, so all of it counts against the budget.` : ''}`}</p>
        </Sect>
        <Quotes c={c} r={r as { id: string; number: string; supplier: string; status: string }} q={q} may={mayQuote(c, r as { requester_id: string; status: string })} mine={mine} settled={steps.some((s) => s.status === 'approved')} />
        {r.justification && <Sect title="Why it is needed"><p className="prose">{r.justification}</p></Sect>}
        {budget.length > 0 && <Sect title="What it does to the budget"><ul className="checks">{budget.map((k) => <li key={k.accountId}><Mark tone={k.enough ? 'good' : 'hold'} /><span><b>{k.account}</b><small>{k.enough ? `${money(k.available)} is left for the year. ${money(k.available - k.asked)} would remain after this.` : `${k.available > 0 ? `${money(k.available)} is left` : k.available < 0 ? `Already ${money(-k.available)} over` : 'Nothing is left'}, and this asks for ${money(k.asked)}.`}</small></span></li>)}</ul></Sect>}
        <Sect title="What happened"><History events={t.events} /></Sect>
      </div>
      <div>
        <Sect title="Details"><Facts items={[['Asked by', r.requester], ['On', showDate(r.date)], ['Department', r.department], abroad && ['Exchange rate', `£1 = ${rateText(r.rate)} ${r.currency}`], ['Supplier', r.supplier], ['Needed by', r.needed_by && showDate(r.needed_by)], ['Received by', r.receiver], ['Takes the place of', before[0] && (to(before[0].id) ? <Link key="o" href={to(before[0].id)!}>{before[0].number}</Link> : before[0].number)]]} /></Sect>
        <Sect title="Approvals"><ul className="checks">{steps.map((s) => <li key={s.id}><Mark tone={s.status === 'approved' ? 'good' : s.status === 'rejected' ? 'bad' : s.status === 'skipped' ? 'quiet' : 'wait'} /><span><b>{s.by ?? s.who ?? ROLES[asked.get(s.id) ?? (s.approver_role as Role)]}</b><small>{[s.status === 'waiting' ? `${short ? 'Asked once the quotes are in' : 'Waiting'}. ${s.reason ?? ''}` : s.status === 'skipped' ? 'Not needed' : `${s.status === 'approved' ? 'Approved' : 'Declined'} ${when(s.decided_at)}`, s.comment].filter(Boolean).join(': ')}</small></span></li>)}</ul></Sect>
        <Sect title="Papers"><Papers c={c} type="requisition" id={id} add={mine || allowed(c, 'documents.add')} /></Sect>
        {t.evidence.length > 0 && allowed(c, 'ap.view') && <Sect title="Checks"><Checks evidence={t.evidence} /></Sect>}
      </div>
    </div>
  </div>;
}
