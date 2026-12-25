import { randomBytes } from 'node:crypto';
import { hashPassword } from '../src/server/auth';
import { open } from '../src/server/db/client';

/** For whoever runs the server, when nobody who manages settings can sign in. The password it prints works once. */
async function main(): Promise<void> {
  const email = process.argv[2]?.trim().toLowerCase();
  if (!email) throw new Error('Give an email address: npm run password -- someone@example.com');
  const db = await open();
  try {
    const password = randomBytes(12).toString('base64url');
    const [u] = await db.q<{ id: string; name: string }>("update users set password_hash = $2, temporary = true, failed_logins = 0, locked_until = null where lower(email) = $1 and password_hash like 'scrypt$%' returning id, name", [email, await hashPassword(password)]);
    if (!u) throw new Error(`Nobody with a password uses ${email}.`);
    await db.q('delete from sessions where user_id = $1', [u.id]);
    await db.q('delete from password_links where user_id = $1', [u.id]);
    console.log(`${u.name} can sign in once with this password, and then chooses their own:\n\n${password}\n`);
  } finally { await db.close(); }
}
main().catch((e: Error) => { console.error(e.message); process.exitCode = 1; });
