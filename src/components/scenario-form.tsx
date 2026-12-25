'use client';
import { useRef, useState } from 'react';
import { scenario } from '@/app/(app)/budgets/do';
import { Field, Form, Send } from './form';
import { Options, Pick } from './lines';

export interface ChangeIn { account: string; way: 'up' | 'down'; kind: 'percent' | 'amount'; value: string; from: string }
/** Changes are written the way people say them: this account, up or down, by how much, from when. */
export function ScenarioForm({ accounts, months, start }: { accounts: Pick[]; months: { id: string; label: string }[]; start?: { id: string; name: string; base: string; changes: ChangeIn[] } }) {
  const next = useRef(1), blank = (c?: ChangeIn) => ({ key: next.current++, account: '', way: 'up' as const, kind: 'percent' as const, value: '', from: months[0]?.id ?? '1', ...c });
  const [rows, set] = useState<(ChangeIn & { key: number })[]>(() => (start?.changes.length ? start.changes.map(blank) : [blank()])), put = (key: number, p: Partial<ChangeIn>) => set((all) => all.map((r) => (r.key === key ? { ...r, ...p } : r)));
  return <Form act={scenario} className="form wide-form">
    {start && <input type="hidden" name="id" value={start.id} />}<input type="hidden" name="changes" value={JSON.stringify(rows.map(({ key: _k, ...r }) => r))} />
    <div className="row"><Field label="Name"><input name="name" defaultValue={start?.name} maxLength={80} required placeholder="Rent goes up in January" /></Field><Field label="Start from"><select name="base" defaultValue={start?.base ?? 'budget'}><option value="budget">The budget for the months to come</option><option value="trend">The average of the last three months</option></select></Field></div>
    <div className="lines">{rows.map((r, i) => <fieldset className="line" key={r.key}>
      <legend className="unseen">{`Change ${i + 1}`}</legend>
      <label className="grow"><span>What changes</span><select value={r.account} onChange={(e) => put(r.key, { account: e.target.value })}><Options list={accounts} none="Choose an account" /></select></label>
      <label className="rate"><span>Direction</span><select value={r.way} onChange={(e) => put(r.key, { way: e.target.value as ChangeIn['way'] })}><option value="up">Goes up by</option><option value="down">Goes down by</option></select></label>
      <label className="short"><span>How much</span><input className="n" inputMode="decimal" value={r.value} onChange={(e) => put(r.key, { value: e.target.value })} /></label>
      <label className="rate"><span>Measured as</span><select value={r.kind} onChange={(e) => put(r.key, { kind: e.target.value as ChangeIn['kind'] })}><option value="percent">%</option><option value="amount">£ a month</option></select></label>
      <label className="rate"><span>From</span><select value={r.from} onChange={(e) => put(r.key, { from: e.target.value })}>{months.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}</select></label>
      {rows.length > 1 ? <button type="button" className="btn link" onClick={() => set((all) => all.filter((x) => x.key !== r.key))}>Remove<span className="unseen">{` change ${i + 1}`}</span></button> : null}
    </fieldset>)}</div>
    <div className="buttons"><button type="button" className="btn" onClick={() => set((all) => [...all, blank()])}>Add another change</button><Send>Save and see the result</Send></div>
  </Form>;
}
