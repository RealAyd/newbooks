import { rehearsalBook } from '@/server/domain/migration';
import { file, forMe } from '@/server/serve';
import { isId } from '@/server/session';

/** The checks and the account-by-account comparison, to keep or to show whoever has to agree the move. */
export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return forMe(async (c) => { if (!isId(id)) return null; const b = await rehearsalBook(c, id); return file(b.name, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', b.data); });
}
