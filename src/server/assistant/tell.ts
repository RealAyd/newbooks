import type { Report, Result, Row, Value } from '../reports/types';
import { showDate } from '@/lib/dates';
import { money } from '@/lib/money';

const n = (v: Value | undefined) => Number(v ?? 0), m = (v: Value | undefined) => money(n(v)), w = (v: Value | undefined) => money(n(v), { round: true });
const upTo = <T>(xs: T[], k: number, more: (left: number) => string, say: (x: T) => string) => [...xs.slice(0, k).map((x) => `- ${say(x)}`), ...(xs.length > k ? [`- ${more(xs.length - k)}`] : [])].join('\n');

/** What a report found, in a few sentences. The table underneath always carries the full detail. */
export function tell(r: Report, x: Result): string {
  const rows = x.rows, c = rows.map((v) => v.cells), first = x.headline ? `${x.headline.replace(/\.$/, '')}.` : `${r.title}: ${rows.length} line${rows.length === 1 ? '' : 's'}.`;
  const add = (t: string) => (rows.length ? `${first}\n\n${t}` : first);
  switch (r.id) {
    case 'budget-variance': return add(accountsWithReasons(rows, 'diff', (v) => `${w(Math.abs(v))} ${v > 0 ? 'over' : 'under'}`));
    case 'result-variance': return add(accountsWithReasons(rows, 'effect', (v) => `${w(Math.abs(v))} ${v > 0 ? 'better' : 'worse'} for the result`));
    case 'account-variance': return add(upTo(rows.slice(1), 6, (k) => `${k} more below`, (v) => `${v.cells.what}: ${n(v.cells.amount) > 0 ? 'added' : 'took off'} ${m(Math.abs(n(v.cells.amount)))}`));
    case 'account-movement': return rows.length > 1 ? add(upTo(rows.slice(1), 6, (k) => `${k} smaller movements, listed below`, (v) => `${v.cells.what}: ${n(v.cells.amount) > 0 ? 'up' : 'down'} ${m(Math.abs(n(v.cells.amount)))}`)) : first;
    case 'waiting-for-receipt': return c.length === 1 ? `${first} ${String(c[0].note ?? '').replace(/\.?$/, '.')} They have been reminded ${n(c[0].reminders)} time${n(c[0].reminders) === 1 ? '' : 's'}.` : add(upTo(c, 8, (k) => `${k} more below`, (v) => `${v.supplier_ref} from ${v.supplier}, ${m(v.gross)}. ${String(v.note ?? '').replace(/\.?$/, '.')} ${v.receiver ?? 'Nobody'} has been reminded ${n(v.reminders)} time${n(v.reminders) === 1 ? '' : 's'}.`));
    case 'price-changes': return add(upTo(c.filter((v) => n(v.change) > 0), 8, (k) => `${k} more below`, (v) => `${v.item} from ${v.supplier}: ${m(v.first)} to ${m(v.latest)}, up ${n(v.change).toFixed(1)}%. That has cost ${m(v.extra)} extra since ${showDate(String(v.since))}.`));
    case 'contracts-to-reconsider': return add(upTo(c, 8, (k) => `${k} more below`, (v) => `${v.title}, with ${v.supplier}, at ${w(v.annual)} a year. ${String(v.why ?? '').replace(/\.?$/, '.')}`));
    case 'corporation-tax': return add(`How it is worked out:\n${upTo(rows, 14, (k) => `${k} more below`, (v) => `${v.cells.label}: ${m(v.cells.amount)}${v.cells.note ? `. ${String(v.cells.note).replace(/\.?$/, '.')}` : ''}`)}`);
    case 'invoices-on-hold': return add(upTo(c, 6, (k) => `${k} more below`, (v) => `${v.supplier_ref} from ${v.supplier}, ${m(v.amount)}. ${String(v.why ?? '')}`));
    case 'chasing': return add(upTo(c, 6, (k) => `${k} more below`, (v) => `${v.number} from ${v.customer}, ${m(v.left)}, ${n(v.late)} days late.`));
    case 'requests-waiting': return add(upTo(c, 6, (k) => `${k} more below`, (v) => `${v.number}, ${v.title}, ${m(v.value)}: waiting for ${/^(?!more quotes)[a-z]/.test(String(v.waiting)) ? 'the ' : ''}${v.waiting}${v.over ? `. ${v.over}` : ''}.`));
    case 'quotes': return add(upTo([...c].sort((a, b) => n(b.saving) - n(a.saving)), 6, (k) => `${k} more below`, (v) => `${v.number}, ${v.title}: ${v.supplier} at ${m(v.price)}${v.other ? `, against ${m(v.asked)} from ${v.other}` : ', with no other price'}.${v.why ? ` ${v.why}` : ''}`));
    default: return first;
  }
}
/** Each account with the largest single reason behind it. */
function accountsWithReasons(rows: Row[], key: string, how: (v: number) => string): string {
  const groups: { head: Row; reasons: Row[] }[] = [];
  for (const r of rows) if (r.style === 'sub') groups.push({ head: r, reasons: [] }); else groups.at(-1)?.reasons.push(r);
  return `The largest differences:\n${upTo(groups.filter((g) => g.reasons.length), 5, (k) => `${k} more accounts below`, (g) => { const top = [...g.reasons].sort((a, b) => Math.abs(n(b.cells[key])) - Math.abs(n(a.cells[key])))[0]; return `${String(g.head.cells.what).replace(/^\d{4} /, '')}, ${how(n(g.head.cells[key]))}. ${top.cells.what}.`; })}`;
}
