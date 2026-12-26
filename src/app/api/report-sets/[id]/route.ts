import { one } from '@/server/core';
import { UserError } from '@/server/context';
import type { Period } from '@/server/domain/ledger';
import { runSet } from '@/server/reports/sets';
import { file, forMe } from '@/server/serve';
import { isId } from '@/server/session';
import { asked } from '@/lib/pick';

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params, { month = '' } = asked(req.url);
  return forMe(async (c) => {
    if (!isId(month)) throw new UserError('Choose a month.');
    const p = await one<Period>(c, 'select * from periods where org_id = $1 and id = $2', [c.org.id, month], 'That month was not found.'), s = await runSet(c, id, { start: p.start_date, end: p.end_date < c.today ? p.end_date : c.today });
    return file(`${c.org.name}, ${s.title}, ${p.name}.xlsx`, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', s.data);
  });
}
