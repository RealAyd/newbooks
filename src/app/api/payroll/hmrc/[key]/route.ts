import { need } from '@/server/context';
import { online } from '@/server/domain/online';
import { asSent, monthAsSent, toTell } from '@/server/domain/paye-filing';
import { readReport, reportCsv } from '@/server/payroll/rti-read';
import { file, forMe } from '@/server/serve';
import { isId } from '@/server/session';
import { upper } from '@/lib/words';
import { decoded } from '@/lib/pick';

/** What a report says, as a spreadsheet, whether it has gone or not. `?as=xml` gives the message itself, for one that has. */
export async function GET(q: Request, { params }: { params: Promise<{ key: string }> }): Promise<Response> {
  const key = decoded((await params).key), xml = new URL(q.url).searchParams.get('as') === 'xml';
  return forMe(async (c) => {
    need(c, 'payroll.view');
    const [sent] = isId(key) ? await c.db.q<{ id: string }>("select id from filings where org_id = $1 and id = $2 and kind in ('fps','eps')", [c.org.id, key]) : [];
    if (sent) {
      const f = await online(c, key);
      if (!f.body) return null;
      return xml ? file(`${upper(f.title)}.xml`, 'application/xml', `<?xml version="1.0" encoding="UTF-8"?>\n${f.body}`) : file(`${upper(f.title)}.csv`, 'text/csv', reportCsv(readReport(f.body)));
    }
    const t = await toTell(c), r = t?.reports.find((x) => x.key === key), m = t?.months.find((x) => x.job.id === key), body = t && r ? asSent(c, t.employer, r) : t && m ? monthAsSent(c, t.employer, m) : null;
    return body ? file(`${upper((r ?? m)!.title)}.csv`, 'text/csv', reportCsv(readReport(body))) : null;
  });
}
