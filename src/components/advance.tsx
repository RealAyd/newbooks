import Link from 'next/link';
import { Field, Form, Open, Send } from './form';
import { Options } from './lines';
import type { Said } from '@/server/act';
import { type LineCover, says } from '@/server/domain/advance';
import { showDate } from '@/lib/dates';
import { money } from '@/lib/money';

/** What a line of a bill or a sale covers, when that is more than the month it is in. */
export function Covers({ line, link }: { line?: LineCover; /** Only people who can see the ledger can open the schedule. */ link: boolean }) {
  if (!line || (!line.shared && !line.to)) return null;
  const s = line.shared, said = s ? (s.stopped ? `Was shared out until ${showDate(s.stopped)}` : `Shared over ${says(s.from, s.to)}`) : `Covers ${says(line.from!, line.to!)}`;
  return <span className="sub">{s && link ? <Link href={`/advance/${s.id}`}>{said}</Link> : said}</span>;
}
/** Shares a line over the months it covers. Month end suggests this by itself when the dates are written on the line. */
export function ShareOut({ lines, act }: { lines: LineCover[]; act: (f: FormData) => Promise<Said> }) {
  const can = lines.filter((l) => l.can);
  if (!can.length) return null;
  const first = can.find((l) => l.to) ?? can[0];
  return <Open label="Share over several months"><Form act={act}>
    <p>The part for later months waits outside the accounts until each of them comes.</p>
    {can.length > 1 ? <Field label="Which line"><select name="key" defaultValue={first.key}><Options list={can.map((l) => ({ id: l.key, label: `${l.description}, ${money(l.amount)}` }))} /></select></Field> : <input type="hidden" name="key" value={first.key} />}
    <div className="row"><Field label="First day it covers"><input type="date" name="from" required defaultValue={first.from ?? undefined} /></Field><Field label="Last day it covers"><input type="date" name="to" required defaultValue={first.to ?? undefined} /></Field></div>
    <div className="buttons"><Send>Share it out</Send></div>
  </Form></Open>;
}
