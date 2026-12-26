import { Table } from './table';
import { Amount, Sect } from './ui';
import type { Refunded } from '@/server/domain/refunds';

/** What went back to a customer, or came back from a supplier. */
export function Refunds({ rows, title = 'Paid back' }: { rows: Refunded[]; title?: string }) {
  if (!rows.length) return null;
  return <Sect title={title}><Table caption={title} rows={rows} href={(r) => `/refunds/${r.id}`} cols={[{ key: 'number', label: 'Refund', cell: (r) => <>{r.number}{r.cancelled_on && <span className="sub">Undone</span>}</> }, { key: 'date', label: 'Date', kind: 'date' }, { key: 'amount', label: 'Amount', kind: 'money', cell: (r) => <Amount pounds={r.amount} own={r.fx_amount} currency={r.currency} /> }]} /></Sect>;
}
