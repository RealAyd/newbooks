import Link from 'next/link';
import { correct, dispose, seen } from '../do';
import { AssetFields } from '../fields';
import { Field, Form, Open, Send } from '@/components/form';
import { Options } from '@/components/lines';
import { Papers } from '@/components/papers';
import { Table } from '@/components/table';
import { History } from '@/components/trail';
import { Facts, Note, Page, Sect } from '@/components/ui';
import { allowed } from '@/server/context';
import { bankList, departmentList } from '@/server/choices';
import { one } from '@/server/core';
import { Asset } from '@/server/domain/assets';
import { RATES, reclaims, registered } from '@/server/domain/tax-codes';
import { eventsFor } from '@/server/domain/trail';
import { found, idOf, screen } from '@/server/session';
import { addDays, addMonths, showDate, showMonth } from '@/lib/dates';
import { money, spread, sum } from '@/lib/money';

export default async function AssetPage({ params }: { params: Promise<{ id: string }> }) {
  const c = await screen('assets.view', 'assets'), id = await idOf(params), edit = allowed(c, 'assets.edit');
  const a = await found(one<Asset & { department: string | null; account: string; ref: string | null; supplier: string | null }>(c, 'select a.*, d.name as department, x.code || \' \' || x.name as account, i.supplier_ref as ref, s.name as supplier from assets a left join departments d on d.id = a.department_id join accounts x on x.id = a.cost_account_id left join ap_invoices i on i.id = a.invoice_id left join suppliers s on s.id = i.supplier_id where a.org_id = $1 and a.id = $2', [c.org.id, id]));
  const [charges, events, banks, [gone], accounts, departments] = await Promise.all([
    c.db.q('select d.journal_id as id, d.amount, d.journal_id, p.name, j.number from asset_depreciation d join periods p on p.id = d.period_id join journals j on j.id = d.journal_id where d.org_id = $1 and d.asset_id = $2 order by p.start_date desc, j.number desc', [c.org.id, id]), eventsFor(c, [id]), edit && !a.disposed_on ? bankList(c) : [],
    a.disposed_on ? c.db.q("select id, number from journals where org_id = $1 and source = 'disposal' and source_id = $2 order by number", [c.org.id, id]) : [],
    edit && !a.disposed_on ? c.db.q<{ id: string; label: string }>("select id, code || ' ' || name as label from accounts where org_id = $1 and ct_treatment = 'capital' and (active or id = $2) order by code", [c.org.id, a.cost_account_id]) : [], edit && !a.disposed_on ? departmentList(c) : [],
  ]);
  const net = a.cost - a.accumulated, monthly = spread(a.cost - a.residual, a.life_months)[0], keeps = a.residual === a.cost, done = a.accumulated >= a.cost - a.residual, stale = !a.last_verified || a.last_verified < addDays(c.today, -365);
  return <Page title={a.name} back={{ href: '/assets', label: 'Assets' }} lead={a.disposed_on ? a.cost ? `Disposed of on ${showDate(a.disposed_on)} for ${money(a.proceeds ?? 0)}.` : `Sent back on ${showDate(a.disposed_on)}. All of its cost was credited.` : `Bought for ${money(a.cost)}, and worth ${money(net)} now.${keeps ? ' It isn\'t depreciated, because it keeps its value.' : done ? ' It is fully depreciated.' : ` It loses ${money(monthly)} a month until ${showMonth(addMonths(a.acquired, a.life_months - 1))}.`}`}>
    {!a.disposed_on && stale && edit && <Note tone="hold"><p>{a.last_verified ? `Nobody has checked this since ${showDate(a.last_verified)}. If you have seen it, say so below.` : 'Nobody has checked that this is still here. If you have seen it, say so below.'}</p></Note>}
    <div className="main-side sect">
      <div>
        <Sect title="Depreciation"><Table caption="Depreciation by month" rows={charges.slice(0, 24)} empty="No depreciation has been posted here yet. It is posted with month end." cols={[{ key: 'name', label: 'Month' }, { key: 'number', label: 'Journal', cell: (d) => <Link href={`/ledger/journals/${d.journal_id}`}>{d.number}</Link> }, { key: 'amount', label: 'Charged', kind: 'money' }]} />{charges.length > 24 && <p className="more">The latest 24 months are shown.</p>}</Sect>
        {edit && !a.disposed_on && <Sect title="Changes"><div className="buttons">
          <Open label="I have seen it"><Form act={seen}><input type="hidden" name="id" value={id} /><Field label="Where it is" hint="Leave as it is if it hasn't moved."><input name="location" maxLength={120} defaultValue={a.location ?? ''} /></Field><div className="buttons"><Send>Mark as seen today</Send></div></Form></Open>
          <Open label="Correct the record"><Form act={correct}><input type="hidden" name="id" value={id} /><p>This changes the register, not the ledger. What has been charged stays as it is, and the next month&apos;s depreciation makes up the difference.</p>
            <div className="row"><AssetFields accounts={accounts} departments={departments} costLabel={reclaims(c.org, a.acquired) ? 'Cost, before VAT' : 'Cost, with VAT'} a={a} /><Field label="Depreciation before it came here" hint="What was charged before you started using NewBooks."><input name="accumulated" className="n" inputMode="decimal" placeholder="0.00" defaultValue={a.accumulated === sum(charges, (d) => d.amount) ? undefined : money(a.accumulated - sum(charges, (d) => d.amount), { symbol: false })} /></Field></div>
            <Field label="What was wrong" wide><input name="why" required maxLength={300} placeholder="Such as: the cost was entered with the VAT" /></Field><div className="buttons"><Send>Put it right</Send></div></Form></Open>
          <Open label="Sold, scrapped or lost" kind="stop"><Form act={dispose} sure={`Take ${a.name} off the register?`}><input type="hidden" name="id" value={id} /><p>{`It is worth ${money(net)} in the books. The difference from what you got for it is posted as a profit or loss.`}</p><div className="row"><Field label="Date"><input type="date" name="date" required defaultValue={c.today} /></Field><Field label="Sold for" hint={registered(c.org, c.today) ? 'Including any VAT. Leave empty if nothing.' : 'Leave empty if nothing.'}><input name="proceeds" className="n" inputMode="decimal" placeholder="0.00" /></Field>{registered(c.org, c.today) && <Field label="VAT in the price" hint="You normally charge VAT on equipment you sell."><select name="tax" defaultValue="S">{RATES.map(([k, label]) => <option key={k} value={k}>{label}</option>)}</select></Field>}<Field label="Paid into"><select name="bank" defaultValue={banks[0]?.id}><Options list={banks} /></select></Field></div><Field label="What happened to it"><input name="why" required maxLength={300} /></Field><div className="buttons"><Send kind="stop">Take it off the register</Send></div></Form></Open>
        </div></Sect>}
      </div>
      <div>
        <Sect title="Details"><Facts items={[['Number', a.number], ['Serial number', a.serial], ['Where it is', a.location], ['Department', a.department], ['Account', <Link key="a" href={`/ledger/accounts/${a.cost_account_id}`}>{a.account}</Link>], ['Bought', showDate(a.acquired)], ['From', a.invoice_id && <Link key="i" href={`/payables/${a.invoice_id}`}>{`${a.supplier}, ${a.ref}`}</Link>], ['Cost', money(a.cost)], ['Depreciation so far', money(a.accumulated)], ['Useful life', `${a.life_months % 12 ? `${a.life_months} months` : `${a.life_months / 12} years`}`], ['Worth at the end', a.residual ? money(a.residual) : null], ['Last seen', a.last_verified ? showDate(a.last_verified) : 'Never'], ['Disposal', gone && <Link key="g" href={`/ledger/journals/${gone.id}`}>{gone.number}</Link>]]} /></Sect>
        <Sect title="Papers"><Papers c={c} type="asset" id={id} add={allowed(c, 'documents.add')} none="No warranty, photo or other papers yet." /></Sect>
        {events.length > 0 && <Sect title="What happened"><History events={events} /></Sect>}
      </div>
    </div>
  </Page>;
}
