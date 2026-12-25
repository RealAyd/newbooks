import { wageList } from '@/server/domain/payroll';
import { file, forMe } from '@/server/serve';
import { isId } from '@/server/session';
import { toCsv } from '@/lib/csv';

/** Who is still to be paid in an approved pay run, for making the payments at the bank. */
export async function GET(_q: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await params;
  return forMe(async (c) => {
    if (!isId(id)) return null;
    const { run, lines } = await wageList(c, id);
    return file(`${run.number} pay.csv`, 'text/csv', toCsv([['Name', 'Sort code', 'Account number', 'Amount', 'Reference'], ...lines.filter((l) => l.amount > 0).map((l) => [l.name, (l.sortCode ?? '').replace(/(\d\d)(?=\d)/g, '$1-'), l.account ?? '', (l.amount / 100).toFixed(2), l.reference])]));
  });
}
