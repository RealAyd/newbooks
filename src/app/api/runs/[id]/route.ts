import { runFile } from '@/server/domain/paying';
import { file, forMe } from '@/server/serve';
import { isId } from '@/server/session';

/** The file that makes an approved run's payments at the bank, in the layout the bank takes. */
export async function GET(_q: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await params;
  return forMe(async (c) => { if (!isId(id)) return null; const f = await runFile(c, id); return file(f.name, f.type, f.text); });
}
