import type { NextRequest } from 'next/server';
import { UserError } from '@/server/context';
import { asCsv, asExcel, covers, run } from '@/server/reports';
import { narrow } from '@/server/reports/types';
import { file, forMe } from '@/server/serve';

/** One report as a spreadsheet, with the same choices as on screen. */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params, q = Object.fromEntries(req.nextUrl.searchParams);
  return forMe(async (c) => {
    if (q.format !== 'csv' && q.format !== 'xlsx') throw new UserError('Choose csv or xlsx.');
    const { report, params: p, result } = await run(c, id, q), x = narrow(result, q), name = `${c.org.name}, ${report.title}, ${covers(report, p, c.today).replace(/^(At|As it stands on) /, '')}`;
    return q.format === 'csv' ? file(`${name}.csv`, 'text/csv', asCsv(x)) : file(`${name}.xlsx`, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', asExcel(c, report, p, x));
  });
}
