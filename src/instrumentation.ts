/** Opens the database when the server starts, so migrations and the demonstration data are ready before the first visitor. Then it keeps the daily round going. */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  const { db } = await import('./server/db/client');
  await db();
  if (process.env.NEWBOOKS_DAILY !== 'off') (await import('./server/domain/automation')).startRounds(db);
}
