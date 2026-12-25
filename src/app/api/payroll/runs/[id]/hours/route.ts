import { hourly } from '@/server/domain/payroll';
import { file, forMe } from '@/server/serve';
import { isId } from '@/server/session';
import { toCsv } from '@/lib/csv';

/** Everybody in a pay run who is paid by the hour, with their hours left to fill in. */
export async function GET(_q: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await params;
  return forMe(async (c) => (isId(id) ? file('Hours to fill in.csv', 'text/csv', toCsv([['Payroll number', 'Name', 'Hours', 'Overtime hours'], ...(await hourly(c, id)).filter((p) => p.rates === 1).map((p) => [p.number, p.name, '', ''])])) : null));
}
