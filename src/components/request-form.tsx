'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ask, budgetFor, suggest } from '@/app/(app)/purchasing/do';
import { Field, Form, Send } from './form';
import { LineIn, Lines, Options, Pick, net } from './lines';
import { Mark } from './ui';
import { vatOn } from '@/server/domain/tax-codes';
import { money, sum } from '@/lib/money';

type Check = Awaited<ReturnType<typeof budgetFor>>[number];
/** What a request does to the budget, worked out while it is being typed. */
export function RequestForm({ departments, suppliers, people, accounts, funds, department, me, budgets, kept, rule, start }: { departments: Pick[]; suppliers: Pick[]; people: Pick[]; accounts: Pick[]; funds: Pick[]; department: string; me: string; budgets: boolean; kept: boolean; /** How many quotes are needed, and above what. */ rule: { count: number; above: number } | null;
  start?: { title: string; supplier: string; justification: string | null; needed: string | null; receiver: string | null; /** The request this one is a changed version of. */ replaces?: string; /** Prices it brings with it, counting its own. */ quotes: number; lines: Partial<LineIn>[] } }) {
  const [dept, setDept] = useState(department), [supplier, setSupplier] = useState(start?.supplier ?? ''), [lines, setLines] = useState<LineIn[]>([]), [checks, setChecks] = useState<Check[]>([]), turn = useRef(0);
  const onLines = useCallback((l: LineIn[]) => setLines(l), []);
  const key = JSON.stringify([dept, lines.map((l) => [l.accountId, l.qty, l.unitPrice, l.taxCode])]);
  useEffect(() => {
    if (!budgets) return;
    const mine = ++turn.current, t = setTimeout(async () => { const r = await budgetFor(dept, lines.map(({ accountId, qty, unitPrice, taxCode }) => ({ accountId, qty, unitPrice, taxCode }))).catch(() => []); if (mine === turn.current) setChecks(r); }, 450);
    return () => clearTimeout(t);
    // The key holds everything the check depends on.
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  const short = checks.some((k) => !k.enough), total = sum(lines, (l) => net(l) + (kept ? vatOn(net(l), l.taxCode) : 0)), quotes = rule && total > rule.above ? rule.count - (start?.quotes ?? 1) : 0;
  return <Form act={ask} className="form wide-form">{start?.replaces && <input type="hidden" name="replaces" value={start.replaces} />}
    <div className="row"><Field label="What you need" wide><input name="title" required maxLength={160} defaultValue={start?.title} placeholder="For example, ten monitors for the design studio" /></Field></div>
    <div className="row">
      <Field label="Department"><select name="department" value={dept} onChange={(e) => setDept(e.target.value)} required><Options list={departments} none="Choose" /></select></Field>
      <Field label="Supplier"><select name="supplier" value={supplier} onChange={(e) => setSupplier(e.target.value)} required><Options list={suppliers} none="Choose" /></select></Field>
      <Field label="Needed by"><input type="date" name="needed" defaultValue={start?.needed ?? undefined} /></Field>
      <Field label="Who will receive it" hint="They are asked to confirm what arrives."><select name="receiver" defaultValue={start?.receiver ?? me}><Options list={people} /></select></Field>
    </div>
    <Lines accounts={accounts} funds={funds} start={start?.lines} suggest={suggest} supplierId={supplier || null} onLines={onLines} kept={kept} />
    {budgets && checks.length > 0 && <div className={short ? 'note hold' : 'note'} role="status"><ul className="checks">{checks.map((k) => <li key={k.accountId}><Mark tone={k.enough ? 'good' : 'hold'} /><span><b>{k.account}</b><small>{k.enough ? `${money(k.available)} is left. ${money(k.available - k.asked)} would remain after this.` : `${money(Math.max(0, k.available))} is left, and this asks for ${money(k.asked)}. It goes to finance as well as your budget holder.`}</small></span></li>)}</ul></div>}
    {quotes > 0 && <div className="note" role="status">{`Above ${money(rule!.above, { round: true })} it needs ${rule!.count} quotes, counting this one. Once it's saved you can ask other suppliers for a price, or add the quotes you have.`}</div>}
    <Field label="Why it is needed" hint="The person who approves it reads this first."><textarea name="justification" maxLength={2000} defaultValue={start?.justification ?? undefined} /></Field>
    <div className="buttons"><Send>{quotes > 0 ? 'Save and get quotes' : 'Send for approval'}</Send></div>
  </Form>;
}
