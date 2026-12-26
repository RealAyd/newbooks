import { wageFile } from '@/server/domain/paying';
import { file, forMe } from '@/server/serve';
import { isId } from '@/server/session';

/** Everybody still to be paid in an approved pay run, in the layout the bank takes. */
export async function GET(_q: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await params;
  return forMe(async (c) => { if (!isId(id)) return null; const f = await wageFile(c, id); return file(f.name, f.type, f.text); });
}
