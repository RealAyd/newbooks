/** Opens the database when the server starts, so migrations and the demonstration data are ready before the first visitor. */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  const { db } = await import('./server/db/client');
  await db();
}
