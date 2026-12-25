import { access, rm } from 'node:fs/promises';
import path from 'node:path';

/** Deletes the embedded database, so the next start begins again with fresh demonstration data. */
async function main(): Promise<void> {
  if (process.env.DATABASE_URL) throw new Error('DATABASE_URL is set, and this only clears the embedded database. Nothing was deleted.');
  const dir = process.env.PGLITE_DIR ?? path.join(process.cwd(), '.data', 'newbooks');
  const there = (f: string) => access(path.join(dir, f)).then(() => true, () => false);
  if (!(await there('.'))) { console.log(`There is nothing at ${dir} to delete.`); return; }
  // PGLITE_DIR could point anywhere, so this only ever deletes a folder that holds a database.
  if (!(await there('PG_VERSION'))) throw new Error(`${dir} doesn't hold a NewBooks database. Nothing was deleted.`);
  await rm(dir, { recursive: true });
  console.log(`Deleted ${dir}. Start NewBooks again to load fresh demonstration data.`);
}
main().catch((e) => { console.error((e as Error).message); process.exit(1); });
