/** Opens the database when the server starts, so migrations and the demonstration data are ready before the first visitor. Then it keeps the daily round going, and strangers from sending anything large. */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  const { db } = await import('./server/db/client'), { readSession } = await import('./server/auth'), { standInFront } = await import('./server/front');
  standInFront(async (token) => !!(await readSession(await db(), token)));
  await db();
  if (process.env.NEWBOOKS_DAILY !== 'off') (await import('./server/domain/automation')).startRounds(db);
}
