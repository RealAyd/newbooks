import { FILES, type FileKind, fileOf } from '@/server/domain/migration';
import { file, forMe } from '@/server/serve';
import { isId } from '@/server/session';
import { toCsv } from '@/lib/csv';

/** The rows of one kind that a move holds, as a file to look through, put right and add again. */
export async function GET(_: Request, { params }: { params: Promise<{ id: string; kind: string }> }) {
  const { id, kind } = await params;
  return forMe(async (c) => {
    if (!isId(id) || !Object.hasOwn(FILES, kind)) return null;
    const f = await fileOf(c, id, kind as FileKind);
    return f && file(f.name, 'text/csv; charset=utf-8', Buffer.from(toCsv(f.rows)));
  });
}
