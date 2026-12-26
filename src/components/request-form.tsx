'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ask, budgetFor, suggest } from '@/app/(app)/purchasing/do';
import { Field, Form, Send } from './form';
import { CurrencyFields, rateAt, type Trade } from './currency';
import { LineIn, Lines, Options, Pick, type StockPick, net } from './lines';
import { HOME, toPounds } from '@/lib/currency';
import { Mark } from './ui';
import { BUY_RATES, vatOn } from '@/server/domain/tax-codes';
import { money, sum } from '@/lib/money';

type Check = Awaited<ReturnType<typeof budgetFor>>[number];
/** What a request does to the budget, worked out while it is being typed. */
export function RequestForm({ departments, suppliers, people, accounts, funds, department, me, budgets, kept, rule, start, items, trade, today }: { trade?: Trade; today: string; departments: Pick[]; suppliers: Pick[]; people: Pick[]; accounts: Pick[]; funds: Pick[]; department: string; me: string; budgets: boolean; kept: boolean; /** Items of stock that can be asked for. */ items?: StockPick[]; /** How many quotes are needed, and above what. */ rule: { count: number; above: number } | null;
  start?: { title: string; supplier: string; justification: string | null; needed: string | null; receiver: string | null; /** The request this one is a changed version of. */ replaces?: string; /** Prices it brings with it, counting its own. */ quotes: number; currency?: string; lines: Partial<LineIn>[] } }) {
  const [dept, setDept] = useState(department), [supplier, setSupplier] = useState(start?.supplier ?? ''), [lines, setLines] = useState<LineIn[]>([]), [checks, setChecks] = useState<Check[]>([]), turn = useRef(0);
  const usual = trade?.usual[supplier], [currency, setCurrency] = useState(start?.currency ?? usual?.currency ?? HOME), rate = rateAt(trade, currency, today);
  const onLines = useCallback((l: LineIn[]) => setLines(l), []);
  const key = JSON.stringify([dept, currency, lines.map((l) => [l.accountId, l.qty, l.unitPrice, l.taxCode, l.itemId])]);
  useEffect(() => {
    if (!budgets) return;
    // Stock has no budget, so a line for an item isn't checked against one.
    const mine = ++turn.current, t = setTimeout(async () => { const r = await budgetFor(dept, lines.filter((l) => !l.itemId).map(({ accountId, qty, unitPrice, taxCode }) => ({ accountId, qty, unitPrice, taxCode })), currency).catch(() => []); if (mine === turn.current) setChecks(r); }, 450);
    return () => clearTimeout(t);
    // The key holds everything the check depends on.
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  const short = checks.some((k) => !k.enough), asked = sum(lines, (l) => net(l, currency) + (kept ? vatOn(net(l, currency), l.taxCode) : 0)), total = currency === HOME ? asked : rate ? toPounds(asked, rate) : 0, quotes = rule && total > rule.above ? rule.count - (start?.quotes ?? 1) : 0;
  return <Form act={ask} className="form wide-form">{start?.replaces && <input type="hidden" name="replaces" value={start.replaces} />}
    <div className="row"><Field label="What you need" wide><input name="title" required maxLength={160} defaultValue={start?.title} placeholder="For example, ten monitors for the design studio" /></Field></div>
    <div className="row">
      <Field label="Department"><select name="department" value={dept} onChange={(e) => setDept(e.target.value)} required><Options list={departments} none="Choose" /></select></Field>
      <Field label="Supplier"><select name="supplier" value={supplier} onChange={(e) => { setSupplier(e.target.value); setCurrency(trade?.usual[e.target.value]?.currency ?? HOME); }} required><Options list={suppliers} none="Choose" /></select></Field>
      <Field label="Needed by"><input type="date" name="needed" defaultValue={start?.needed ?? undefined} /></Field>
      <Field label="Who will receive it" hint="They are asked to confirm what arrives."><select name="receiver" defaultValue={start?.receiver ?? me}><Options list={people} /></select></Field>
      <CurrencyFields trade={trade} currency={currency} set={setCurrency} day={today} rate="" setRate={() => {}} noRate />
    </div>
    <Lines accounts={accounts} funds={funds} start={start?.lines} suggest={suggest} supplierId={supplier || null} onLines={onLines} kept={kept} items={items} intoStock codes={trade ? BUY_RATES : undefined} usual={start ? null : usual?.abroad === 'services' ? 'V' : usual?.abroad === 'goods' ? 'I' : null} currency={currency} rate={rate} />
    {currency !== HOME && !rate && <div className="note hold" role="status">There is no exchange rate for this month yet, so this can&apos;t be sent. Finance adds it under Exchange rates.</div>}
    {lines.some((l) => l.itemId) && <div className="note" role="status">What is asked for stock has no budget to check, so finance looks at it as well as your budget holder. It goes into stock when the delivery is confirmed.</div>}
    {budgets && checks.length > 0 && <div className={short ? 'note hold' : 'note'} role="status"><ul className="checks">{checks.map((k) => <li key={k.accountId}><Mark tone={k.enough ? 'good' : 'hold'} /><span><b>{k.account}</b><small>{k.enough ? `${money(k.available)} is left. ${money(k.available - k.asked)} would remain after this.` : `${money(Math.max(0, k.available))} is left, and this asks for ${money(k.asked)}. It goes to finance as well as your budget holder.`}</small></span></li>)}</ul></div>}
    {quotes > 0 && <div className="note" role="status">{`Above ${money(rule!.above, { round: true })} it needs ${rule!.count} quotes, counting this one. Once it's saved you can ask other suppliers for a price, or add the quotes you have.`}</div>}
    <Field label="Why it is needed" hint="The person who approves it reads this first."><textarea name="justification" maxLength={2000} defaultValue={start?.justification ?? undefined} /></Field>
    <div className="buttons"><Send>{quotes > 0 ? 'Save and get quotes' : 'Send for approval'}</Send></div>
  </Form>;
}
