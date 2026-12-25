import { migrate, open } from '../src/server/db/client';
import { seed } from '../src/server/seed';

/** Loads the demonstration organisations into an empty database. */
async function main(): Promise<void> {
  const db = await open();
  await migrate(db);
  const [{ n }] = await db.q<{ n: number }>('select count(*) as n from organisations');
  if (n) throw new Error('This database already holds an organisation, so the demonstration data was not loaded. Use an empty database.');
  const start = Date.now();
  await seed(db);
  console.log(`Loaded the demonstration organisations in ${Math.round((Date.now() - start) / 1000)} seconds.`);
  if (process.env.DATABASE_URL) console.log('Set NEWBOOKS_DEMO=on to allow one-click sign-in as the demonstration people.');
  await db.close();
}
main().catch((e) => { console.error((e as Error).message); process.exit(1); });
