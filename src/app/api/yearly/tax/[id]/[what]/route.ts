import { hasModule, need } from '@/server/context';
import { returnFiles } from '@/server/domain/ct-filing';
import { computation } from '@/server/domain/ct-return';
import { file, forMe, page } from '@/server/serve';
import { isId } from '@/server/session';

/** A tax return's computation as a page (`?see` shows it in the browser), or the declared return with its files as one download. */
export async function GET(q: Request, { params }: { params: Promise<{ id: string; what: string }> }): Promise<Response> {
  const { id, what } = await params, see = new URL(q.url).searchParams.has('see');
  return forMe(async (c) => {
    need(c, 'tax.view');
    if (!hasModule(c.org, 'tax') || !isId(id)) return null;
    if (what === 'computation') { const d = await computation(c, id); return page(`computation-${d.row.ends_on}.html`, d.html, see); }
    if (what === 'files') { const z = await returnFiles(c, id); return file(z.name, 'application/zip', z.data); }
    return null;
  });
}
