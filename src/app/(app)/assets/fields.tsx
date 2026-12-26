import { Field } from '@/components/form';
import { Options } from '@/components/lines';
import type { Asset } from '@/server/domain/assets';
import { money } from '@/lib/money';

type Listed = { id: string; label: string }[];
/** What the register asks about something that is kept for years. */
export function AssetFields({ accounts, departments, costLabel, a = {} }: { accounts: Listed; departments: Listed; costLabel: string; a?: Partial<Asset> }) {
  const pounds = (n?: number) => (n ? money(n, { symbol: false }) : undefined);
  return <>
    <Field label="What it is" wide><input name="name" required maxLength={160} defaultValue={a.name} /></Field>
    <Field label="Account" hint="The ledger account that holds its cost."><select name="account" required defaultValue={a.cost_account_id ?? ''}><Options list={accounts} none="Choose" /></select></Field>
    <Field label="Department"><select name="department" defaultValue={a.department_id ?? ''}><Options list={departments} none="None" /></select></Field>
    <Field label="Date bought"><input type="date" name="acquired" required defaultValue={a.acquired} /></Field>
    <Field label={costLabel}><input name="cost" className="n" inputMode="decimal" required placeholder="0.00" defaultValue={pounds(a.cost)} /></Field>
    <Field label="Useful life (years)"><input name="years" className="n" inputMode="decimal" required placeholder="5" defaultValue={a.life_months ? Number((a.life_months / 12).toFixed(4)) : undefined} /></Field>
    <Field label="Worth at the end" hint="Leave empty if nothing. Land keeps its value, so enter all of its cost."><input name="residual" className="n" inputMode="decimal" placeholder="0.00" defaultValue={pounds(a.residual)} /></Field>
    <Field label="Serial number"><input name="serial" maxLength={80} defaultValue={a.serial ?? undefined} /></Field>
  </>;
}
