import Link from 'next/link';
import { add } from '../do';
import { Field, Form, Send } from '@/components/form';
import { Options } from '@/components/lines';
import { Note, Page } from '@/components/ui';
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
  return <Page narrow title="Add an asset" back={{ href: '/assets', label: 'Assets' }} lead="NewBooks spreads the cost evenly over its useful life, from the month it was bought.">
    {l && <Note><p>{`From invoice ${l.supplier_ref} from ${l.supplier}, ${showDate(l.invoice_date)}. `}<Link href={`/payables/${l.invoice_id}`}>Open the invoice</Link></p>{lines.length > 1 && <p>{'It has more than one line like this: '}{lines.filter((x) => x !== l).map((x) => <Link key={x.id} href={`/assets/new?invoice=${x.invoice_id}&line=${x.id}`}>{`${x.description}, ${money(x.cost)} `}</Link>)}</p>}</Note>}
    <Form key={l?.id ?? 'new'} act={add} className="form sect">{l && <input type="hidden" name="invoice" value={l.invoice_id} />}
      <div className="row"><Field label="What it is" wide><input name="name" required maxLength={160} defaultValue={l?.description} /></Field>
        <Field label="Account" hint="The ledger account that holds its cost."><select name="account" required defaultValue={l?.account_id ?? ''}><Options list={accounts} none="Choose" /></select></Field><Field label="Department"><select name="department" defaultValue={l?.department_id ?? ''}><Options list={departments} none="None" /></select></Field>
        <Field label="Date bought"><input type="date" name="acquired" required defaultValue={l?.invoice_date ?? c.today} /></Field><Field label={reclaims(c.org, l?.invoice_date ?? c.today) ? 'Cost, before VAT' : 'Cost, with VAT'}><input name="cost" className="n" inputMode="decimal" required placeholder="0.00" defaultValue={l ? money(l.cost, { symbol: false }) : undefined} /></Field>
        <Field label="Useful life (years)"><input name="years" className="n" inputMode="decimal" required placeholder="5" /></Field><Field label="Worth at the end" hint="Leave empty if nothing."><input name="residual" className="n" inputMode="decimal" placeholder="0.00" /></Field>
        <Field label="Serial number"><input name="serial" maxLength={80} /></Field><Field label="Where it is"><input name="location" maxLength={120} /></Field></div>
      {!l && <Field label="Depreciation already charged" hint="Only for something you owned before you started using NewBooks. It must already be in the opening balances."><input name="accumulated" className="n" inputMode="decimal" placeholder="0.00" style={{ maxWidth: 220 }} /></Field>}
      <div className="buttons"><Send>Add to the register</Send></div>
    </Form>
  </Page>;
}
