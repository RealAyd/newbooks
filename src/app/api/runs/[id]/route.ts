import { payList } from '@/server/domain/payables';
import { file, forMe } from '@/server/serve';
import { isId } from '@/server/session';
import { toCsv } from '@/lib/csv';

/** The list of payments to make at the bank for an approved run. */
export async function GET(_q: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await params;
  return forMe(async (c) => {
    if (!isId(id)) return null;
    const { number, lines } = await payList(c, id);
    return file(`${number} payments.csv`, 'text/csv', toCsv([['Name', 'Sort code', 'Account number', 'Amount', 'Reference'], ...lines.map((l) => [l.name, l.sort_code.replace(/(\d\d)(?=\d)/g, '$1-'), l.account, (l.amount / 100).toFixed(2), l.reference])]));
  });
}
