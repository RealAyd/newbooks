import { need, usesCurrencies } from '@/server/context';
import { FILES, type FileKind, headings } from '@/server/domain/migration';
import { file, forMe } from '@/server/serve';
import { toCsv } from '@/lib/csv';

/** An empty file with the right headings. */
export async function GET(_: Request, { params }: { params: Promise<{ kind: string }> }) {
  const { kind } = await params;
  return forMe(async (c) => { need(c, 'migration.run'); return Object.hasOwn(FILES, kind) ? file(`${FILES[kind as FileKind].name}.csv`, 'text/csv; charset=utf-8', Buffer.from(toCsv([headings(kind as FileKind, usesCurrencies(c.org))]))) : null; });
}
