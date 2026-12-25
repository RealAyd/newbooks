import type { ChartData } from './pack';
import type { Result } from './types';

const n = (r: Result, row: number, key: string): number => Number(r.rows[row]?.cells[key]) || 0;
const largest = (r: Result, key: string, title: string, name = 'name'): ChartData | null => {
  const rows = [...r.rows].filter((x) => Number(x.cells[key]) > 0).sort((a, b) => Number(b.cells[key]) - Number(a.cells[key])).slice(0, 10);
  return rows.length < 3 ? null : { kind: 'bars', title: r.rows.length > 10 ? `The ten largest: ${title.toLowerCase()}` : title, labels: rows.map((x) => String(x.cells[name])), series: [{ name: r.cols.find((c) => c.key === key)!.label, values: rows.map((x) => Number(x.cells[key])) }] };
};
const buckets = (r: Result, title: string): ChartData | null => { const cols = r.cols.filter((c) => /^b\d$/.test(c.key)); return r.total ? { kind: 'columns', title, labels: cols.map((c) => c.label.replace(/ late$/, '')), series: [{ name: 'Owed', values: cols.map((c) => Number(r.total![c.key]) || 0) }] } : null; };

/** A picture for the reports where one helps. It is drawn from the report's own rows, so the two can't disagree. */
export function chartFor(id: string, r: Result): ChartData | null {
  if (!r.rows.length) return null;
  switch (id) {
    case 'profit-by-month': {
      const cols = r.cols.filter((c) => /^m\d+$/.test(c.key)), at = r.rows.findIndex((x) => /^(Operating profit|Surplus|Operating surplus)/.test(String(x.cells.name)));
      return at < 0 || cols.length < 2 ? null : { kind: 'columns', title: `${r.rows[at].cells.name} each month`, labels: cols.map((c) => c.label), series: [{ name: String(r.rows[at].cells.name), values: cols.map((c) => n(r, at, c.key)) }] };
    }
    case 'department-costs': return { kind: 'columns', title: 'Budget and spending by department', labels: r.rows.map((x) => String(x.cells.name)), series: [{ name: 'Budget', values: r.rows.map((_, i) => n(r, i, 'budget')), muted: true }, { name: 'Spent', values: r.rows.map((_, i) => n(r, i, 'actual')) }] };
    case 'pay-cost': return r.rows.length < 2 ? null : { kind: 'columns', title: 'Pay against budget by department', labels: r.rows.map((x) => String(x.cells.name)), series: [{ name: 'Budget', values: r.rows.map((_, i) => n(r, i, 'budget')), muted: true }, { name: 'Cost', values: r.rows.map((_, i) => n(r, i, 'actual')) }] };
    case 'spend-by-supplier': return largest(r, 'net', 'Billed by each supplier');
    case 'sales-by-customer': return largest(r, 'net', 'Invoiced to each customer');
    case 'aged-debtors': return buckets(r, 'Owed by customers, by how late it is');
    case 'aged-creditors': return buckets(r, 'Owed to suppliers, by how late it is');
    case 'cash-forecast': return { kind: 'line', title: 'Balance at the end of each week', labels: r.rows.map((x) => String(x.cells.week).split(' to ')[0]), series: [{ name: 'On what is known', values: r.rows.map((_, i) => n(r, i, 'close')) }, { name: 'With the rest of the budget', values: r.rows.map((_, i) => n(r, i, 'planned')), muted: true }] };
    case 'fund-statement': return largest(r, 'balance', 'Held in each fund');
    default: return null;
  }
}
