import Link from 'next/link';
import { More, limitOf } from '@/components/list';
import { Table } from '@/components/table';
import { Get, Page, Tell } from '@/components/ui';
import { type TheirOrder, theirOrders } from '@/server/domain/portal';
import { Query, query, screen } from '@/server/session';
import { qtyText } from '@/lib/money';

export default async function PortalOrders({ searchParams }: { searchParams: Query }) {
  const c = await screen('portal.view'), q = await query(searchParams), n = limitOf(q), rows = await theirOrders(c, n + 1);
  return <Page title={`Orders from ${c.org.name}`} lead={<>Received means somebody here has confirmed it arrived. If you have delivered more than this shows, <Link href="/portal#ask">tell us</Link> and we will check.</>}>
    <Table caption="Orders" rows={rows.slice(0, n)} cols={[{ key: 'number', label: 'Order', cell: (o: TheirOrder) => <Get plain href={`/api/papers/po/${o.id}`}>{o.number}</Get> }, { key: 'date', label: 'Ordered on', kind: 'date' }, { key: 'line', label: 'Item', wide: true }, { key: 'qty', label: 'Ordered', kind: 'qty' }, { key: 'received', label: 'Received', kind: 'qty' }, { key: 'invoiced', label: 'Invoiced', kind: 'qty' },
      { key: 'status', label: 'Where it is', cell: (o: TheirOrder) => (['closed', 'cancelled'].includes(o.status) ? <Tell tone="quiet">{o.status === 'closed' ? 'Closed' : 'Cancelled'}</Tell> : o.received < o.qty ? <Tell tone="hold">{`${qtyText(o.qty - o.received)} still to confirm`}</Tell> : <Tell tone="good">All received</Tell>) }]} empty="We haven't ordered anything from you yet." />
    <More rows={rows} n={n} q={q} path="/portal/orders" />
  </Page>;
}
