import { rm } from 'node:fs/promises';
import path from 'node:path';

/** Deletes the embedded database, so the next start begins again with fresh demonstration data. */
async function main(): Promise<void> {
  if (process.env.DATABASE_URL) throw new Error('DATABASE_URL is set, and this only clears the embedded database. Nothing was deleted.');
  const dir = process.env.PGLITE_DIR ?? path.join(process.cwd(), '.data', 'newbooks');
  await rm(dir, { recursive: true, force: true });
  console.log(`Deleted ${dir}. Start NewBooks again to load fresh demonstration data.`);
}
main().catch((e) => { console.error((e as Error).message); process.exit(1); });
