import { migrate, open } from '../src/server/db/client';

async function main(): Promise<void> {
  const db = await open();
  const applied = await migrate(db);
  console.log(applied.length ? `Applied ${applied.join(', ')}.` : 'The database is already up to date.');
  await db.close();
}
main().catch((e) => { console.error((e as Error).message); process.exit(1); });
