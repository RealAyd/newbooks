'use client';
import { useState } from 'react';
import { confirm } from '@/app/(app)/purchasing/do';
import { Field, Form, Send } from './form';
import { qtyText } from '@/lib/money';

/** Asks how many came. It starts empty, so nobody confirms a number they haven't counted. */
export function ReceiveForm({ id, lines, today, from }: { id: string; lines: { id: string; description: string; left: number; qty: number }[]; today: string; from: string }) {
  const [got, set] = useState<Record<string, string>>({});
  return <Form act={confirm}><input type="hidden" name="id" value={id} />
    <div className="counted">{lines.map((l) => <label key={l.id}><input type="hidden" name="line" value={l.id} /><span><b>{l.description}</b><small>{`${qtyText(l.left)} of ${qtyText(l.qty)} still to come`}</small></span><input name={`qty:${l.id}`} className="n" inputMode="decimal" value={got[l.id] ?? ''} onChange={(e) => set({ ...got, [l.id]: e.target.value })} aria-label={`How many of ${l.description} arrived`} /></label>)}</div>
    <div className="buttons"><button type="button" className="btn link" onClick={() => set(Object.fromEntries(lines.map((l) => [l.id, String(l.left)])))}>Everything came</button></div>
    <div className="row"><Field label="Arrived on"><input type="date" name="date" defaultValue={today} min={from} max={today} required /></Field><Field label="Anything to note"><input name="note" maxLength={300} placeholder="Damage, a wrong item, a delivery note number" /></Field></div>
    <div className="buttons"><Send>Confirm delivery</Send></div>
  </Form>;
}
