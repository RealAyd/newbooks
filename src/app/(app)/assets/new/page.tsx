import Link from 'next/link';
import { add, noNew } from '../do';
import { AssetFields } from '../fields';
import { Field, Form, Open, Send } from '@/components/form';
import { Options } from '@/components/lines';
import { Note, Page, Sect } from '@/components/ui';
import { departmentList } from '@/server/choices';
import { reclaims } from '@/server/domain/tax-codes';
import { Query, isId, query, screen } from '@/server/session';
import { showDate } from '@/lib/dates';
import { money } from '@/lib/money';

export default async function NewAsset({ searchParams }: { searchParams: Query }) {
  const c = await screen('assets.edit', 'assets'), q = await query(searchParams);
  const [accounts, departments, lines] = await Promise.all([
    c.db.q("select id, code || ' ' || name as label from accounts where org_id = $1 and ct_treatment = 'capital' and active order by code", [c.org.id]), departmentList(c),
    isId(q.invoice) ? c.db.q("select l.id, l.description, l.net + l.cost_vat + l.reverse_kept as cost, l.account_id, coalesce(l.department_id, i.department_id) as department_id, i.id as invoice_id, i.supplier_ref, i.invoice_date, s.name as supplier from ap_invoice_lines l join ap_invoices i on i.id = l.invoice_id join suppliers s on s.id = i.supplier_id join accounts a on a.id = l.account_id where l.org_id = $1 and i.id = $2 and a.ct_treatment = 'capital' and l.net > 0 order by l.line_no", [c.org.id, q.invoice]) : [],
  ]);
  const l = lines.find((x) => x.id === q.line) ?? lines[0];
  const [waiting] = l ? await c.db.q("select 1 from tasks where org_id = $1 and kind = 'register_asset' and entity_id = $2 and status = 'open'", [c.org.id, l.invoice_id]) : [];
  const had = waiting ? await c.db.q("select id, number || ' ' || name || ', ' || to_char(cost / 100.0, 'FM£999,999,990.00') as label from assets where org_id = $1 and invoice_id is null and disposed_on is null and cost_account_id = $2 order by number desc limit 200", [c.org.id, l.account_id]) : [];
  return <Page narrow title="Add an asset" back={{ href: '/assets', label: 'Assets' }} lead="NewBooks spreads the cost evenly over its useful life, from the month it was bought.">
    {l && <Note><p>{`From invoice ${l.supplier_ref} from ${l.supplier}, ${showDate(l.invoice_date)}. `}<Link href={`/payables/${l.invoice_id}`}>Open the invoice</Link></p>{lines.length > 1 && <p>{'It has more than one line like this: '}{lines.filter((x) => x !== l).map((x) => <Link key={x.id} href={`/assets/new?invoice=${x.invoice_id}&line=${x.id}`}>{`${x.description}, ${money(x.cost)} `}</Link>)}</p>}</Note>}
    <Form key={l?.id ?? 'new'} act={add} className="form sect">{l && <input type="hidden" name="invoice" value={l.invoice_id} />}
      <div className="row"><AssetFields accounts={accounts} departments={departments} costLabel={reclaims(c.org, l?.invoice_date ?? c.today) ? 'Cost, before VAT' : 'Cost, with VAT'} a={{ name: l?.description, cost_account_id: l?.account_id, department_id: l?.department_id, acquired: l?.invoice_date ?? c.today, cost: l?.cost }} />
        <Field label="Where it is"><input name="location" maxLength={120} /></Field></div>
      {!l && <Field label="Depreciation already charged" hint="Only for something you owned before you started using NewBooks. It must already be in the opening balances."><input name="accumulated" className="n" inputMode="decimal" placeholder="0.00" style={{ maxWidth: 220 }} /></Field>}
      <div className="buttons"><Send>Add to the register</Send></div>
    </Form>
    {waiting && <Sect title="If it doesn't need a new record"><div className="buttons">
      {had.length > 0 && <Open label="It is already on the register"><Form act={noNew}><input type="hidden" name="invoice" value={l.invoice_id} /><Field label="Which one this bill is for" hint="Only things in the same account with no bill yet are listed."><select name="asset" required defaultValue=""><Options list={had} none="Choose" /></select></Field><div className="buttons"><Send>Put the bill on its record</Send></div></Form></Open>}
      <Open label="It isn't something to keep for years"><Form act={noNew}><input type="hidden" name="invoice" value={l.invoice_id} /><p>Its cost stays in fixed assets until a journal moves it, so prepare one as well. Month end asks for it.</p><Field label="Why" wide><input name="why" required maxLength={200} placeholder="Such as: cables, worth £40" /></Field><div className="buttons"><Send>Leave it off the register</Send></div></Form></Open>
    </div></Sect>}
  </Page>;
}
