import { hasModule, need } from '@/server/context';
import { document } from '@/server/domain/yearly';
import { forMe, page } from '@/server/serve';
import { isId } from '@/server/session';

/** A year's accounts as a page: the full copy for the shareholders and HMRC, or the one for the public record. `?see` shows it in the browser. */
export async function GET(q: Request, { params }: { params: Promise<{ id: string; copy: string }> }): Promise<Response> {
  const { id, copy } = await params, see = new URL(q.url).searchParams.has('see');
  return forMe(async (c) => {
    need(c, 'tax.view');
    if (!hasModule(c.org, 'tax') || !isId(id) || (copy !== 'members' && copy !== 'public')) return null;
    const d = await document(c, id, copy);
    return page(`accounts-${d.row.ends_on}${copy === 'public' ? '-public-record' : ''}.html`, d.html, see);
  });
}
