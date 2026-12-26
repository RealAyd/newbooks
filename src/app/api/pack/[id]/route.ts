import type { NextRequest } from 'next/server';
import { UserError, still } from '@/server/context';
import { pack, packTaken } from '@/server/reports/pack';
import { asPowerPoint, asWorkbook } from '@/server/reports/slides';
import { file, forMe } from '@/server/serve';
import { isId } from '@/server/session';

/** The management accounts as a presentation or a workbook. Links in the slides come back to this site. */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params, as = req.nextUrl.searchParams.get('as');
  return forMe(async (c) => {
    if (!isId(id)) return null;
    if (as !== 'pptx' && as !== 'xlsx') throw new UserError('Choose pptx or xlsx.');
    // A workbook adds whole reports to the pack, so both are read from the same moment.
    const { p, book } = await still(c, async (s) => { const p = await pack(s, id); return { p, book: as === 'xlsx' ? await asWorkbook(s, p) : null }; }), host = req.headers.get('x-forwarded-host') ?? req.headers.get('host'), way = req.headers.get('x-forwarded-proto')?.split(',')[0] ?? req.nextUrl.protocol.replace(':', '');
    const data = book ?? await asPowerPoint(p, host ? `${way}://${host}` : undefined);
    await packTaken(c, p.period, as === 'pptx' ? 'a presentation' : 'a workbook');
    return file(`${p.organisation}, ${p.name}.${as}`, as === 'pptx' ? 'application/vnd.openxmlformats-officedocument.presentationml.presentation' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', data);
  }, true);
}
