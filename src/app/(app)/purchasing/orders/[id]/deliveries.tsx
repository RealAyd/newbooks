import { correct } from '../../do';
import { Field, Form, Over, Send } from '@/components/form';
import { Table } from '@/components/table';
import type { Ctx } from '@/server/context';
import type { Day } from '@/lib/dates';
import { qtyText } from '@/lib/money';

interface Line { id: string; what: string; qty: number; /** What is left on the delivery once its corrections are taken off. */ left: number }
export interface Delivery { id: string; number: string; date: Day; note: string | null; by: string | null; went_back: boolean; /** The delivery this one corrects. */ first: string | null; lines: Line[] }
export const deliveriesOf = (c: Ctx, poId: string): Promise<Delivery[]> => c.db.q<Delivery>(`select g.id, g.number, g.date, g.note, u.name as by, g.went_back, x.number as first,
    (select json_agg(json_build_object('id', l.po_line_id, 'what', p.description, 'qty', abs(l.qty), 'left', l.qty + coalesce((select sum(k.qty) from grn_lines k join grns h on h.id = k.grn_id where h.corrects = g.id and k.po_line_id = l.po_line_id), 0)) order by p.line_no)
      from grn_lines l join po_lines p on p.id = l.po_line_id where l.grn_id = g.id) as lines
  from grns g left join users u on u.id = g.received_by left join grns x on x.id = g.corrects where g.org_id = $1 and g.po_id = $2 order by coalesce(x.number, g.number), g.number`, [c.org.id, poId]);

/** Every delivery on an order, with a way to put right one that was counted wrong or has gone back. */
export function Deliveries({ all, today, may }: { all: Delivery[]; today: Day; may: boolean }) {
  return <Table caption="Deliveries" rows={all} tone={(g) => (g.first ? 'off' : undefined)}
    cols={[{ key: 'number', label: 'Number' }, { key: 'date', label: 'Day', kind: 'date' },
      { key: 'lines', label: 'What came', wide: true, cell: (g) => <>{g.lines.map((l) => `${qtyText(l.qty)} x ${l.what}`).join(', ')}{g.first && (g.went_back ? `, sent back from ${g.first}` : `, taken off ${g.first}`)}{g.note && <span className="sub">{g.note}</span>}</> },
      { key: 'by', label: 'Confirmed by' }, ...(may ? [{ key: 'do', label: '', cell: (g: Delivery) => (g.first || !g.lines.some((l) => l.left > 0) ? null : <div className="row-do"><Correct g={g} today={today} /></div>) }] : [])]} />;
}
function Correct({ g, today }: { g: Delivery; today: Day }) {
  const on = g.lines.filter((l) => l.left > 0);
  return <Over label="Correct it" title={`Correct ${g.number}`} lead="What was first recorded stays as it was. This is kept beside it, and the accounts, the budget and any bill follow."><Form act={correct}><input type="hidden" name="id" value={g.id} />
    <fieldset className="choices"><legend>How many to take off</legend><div className="counted">{on.map((l) => <label key={l.id}><input type="hidden" name="line" value={l.id} /><span><b>{l.what}</b><small>{`${qtyText(l.left)} on this delivery`}</small></span><input name={`qty:${l.id}`} className="n" inputMode="decimal" aria-label={`How many of ${l.what} to take off`} /></label>)}</div></fieldset>
    <fieldset className="choices"><legend>Why they are coming off</legend><label className="tick"><input type="radio" name="what" value="count" required /><span>They were never here</span></label><label className="tick"><input type="radio" name="what" value="back" required /><span>They went back to the supplier</span></label></fieldset>
    <div className="row"><Field label="The day they went back" hint="Only if they did."><input type="date" name="went" min={g.date} max={today} /></Field><Field label="What was wrong"><input name="why" required maxLength={300} /></Field></div>
    <div className="buttons"><Send>Take them off</Send></div></Form></Over>;
}
