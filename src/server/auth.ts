import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import type { Db } from './db/client';
import { UserError } from './context';

const N = 32768, R = 8, P = 1, LEN = 32;
const derive = (pw: string, salt: Buffer, n = N, r = R, p = P): Promise<Buffer> =>
  new Promise((ok, no) => scrypt(pw.normalize('NFKC'), salt, LEN, { N: n, r, p, maxmem: 128 * 1024 * 1024 }, (e, k) => (e ? no(e) : ok(k))));
export async function hashPassword(pw: string): Promise<string> {
  if (pw.length < 10) throw new UserError('Use a password of at least ten characters.');
  if (pw.length > 200) throw new UserError('That password is too long.');
  const salt = randomBytes(16);
  return `scrypt$${N}$${R}$${P}$${salt.toString('base64')}$${(await derive(pw, salt)).toString('base64')}`;
}
export async function verifyPassword(pw: string, stored: string): Promise<boolean> {
  const [kind, n, r, p, salt, hash] = stored.split('$');
  if (kind !== 'scrypt' || !hash) return false;
  const want = Buffer.from(hash, 'base64'), got = await derive(pw.slice(0, 200), Buffer.from(salt, 'base64'), +n, +r, +p);
  return want.length === got.length && timingSafeEqual(want, got);
}

const MAX_FAILS = 5, LOCK_MINUTES = 15;
let decoy: Promise<string> | undefined;
/** The same answer and the same work whether or not the address exists, so the form can't be used to find accounts. */
export async function checkSignIn(db: Db, email: string, password: string): Promise<string> {
  const wrong = new UserError('That email and password don\'t match. After five wrong attempts, sign-in is paused for 15 minutes.');
  const [u] = await db.q('select id, password_hash, failed_logins, locked_until > now() as locked from users where lower(email) = $1', [email.trim().toLowerCase()]);
  const ok = await verifyPassword(password, u?.password_hash ?? (await (decoy ??= hashPassword(randomBytes(12).toString('hex')))));
  if (!u || u.locked) throw wrong;
  if (!ok) {
    await db.q(`update users set failed_logins = failed_logins + 1, locked_until = case when failed_logins + 1 >= ${MAX_FAILS} then now() + interval '${LOCK_MINUTES} minutes' else null end where id = $1`, [u.id]);
    if (u.failed_logins + 1 >= MAX_FAILS) await db.q('update users set failed_logins = 0 where id = $1', [u.id]);
    throw wrong;
  }
  await db.q('update users set failed_logins = 0, locked_until = null where id = $1', [u.id]);
  return u.id as string;
}

/** The person changes their own. Everywhere else they are signed in is signed out, in case someone else knew the old one. */
export async function changePassword(db: Db, userId: string, now: string, next: string, keep: string): Promise<void> {
  const [u] = await db.q<{ email: string }>('select email from users where id = $1', [userId]);
  try { await checkSignIn(db, u?.email ?? '', now); } catch (e) { if (e instanceof UserError) throw new UserError('That isn\'t your current password. After five wrong attempts, sign-in is paused for 15 minutes.'); throw e; }
  if (next === now) throw new UserError('Choose a password that is different from the current one.');
  await choose(db, userId, await hashPassword(next), keep);
}
const choose = (db: Db, userId: string, hash: string, keep: string | null): Promise<void> => db.tx(async (d) => {
  await d.q('update users set password_hash = $2, temporary = false, failed_logins = 0, locked_until = null where id = $1', [userId, hash]);
  await d.q('delete from sessions where user_id = $1 and token_hash is distinct from $2', [userId, keep ? hashToken(keep) : null]);
  await d.q('delete from password_links where user_id = $1', [userId]);
});
export const endOthers = async (db: Db, userId: string, keep: string): Promise<number> => (await db.q('delete from sessions where user_id = $1 and token_hash <> $2 returning user_id', [userId, hashToken(keep)])).length;

const LINK_MINUTES = 60;
/** A one-time link for whoever has this address, or null when there is nobody to send one to. The caller says the same thing either way. */
export async function passwordLink(db: Db, email: string): Promise<{ to: string; name: string; key: string } | null> {
  // Demonstration people have no password, and nobody without access to an organisation needs one.
  const [u] = await db.q("select id, email, name from users u where lower(email) = $1 and password_hash like 'scrypt$%' and exists (select 1 from memberships m where m.user_id = u.id and m.active)", [email.trim().toLowerCase()]);
  if (!u) return null;
  await db.q('delete from password_links where expires_at < now()');
  // A few an hour is plenty. More would let a stranger fill someone's inbox.
  if ((await db.q('select 1 from password_links where user_id = $1', [u.id])).length >= 3) return null;
  const key = randomBytes(32).toString('base64url');
  await db.q(`insert into password_links (token_hash, user_id, expires_at) values ($1,$2, now() + interval '${LINK_MINUTES} minutes')`, [hashToken(key), u.id]);
  return { to: u.email, name: u.name, key };
}
export const linkWorks = async (db: Db, key: string): Promise<boolean> => (await db.q('select 1 from password_links where token_hash = $1 and expires_at > now()', [hashToken(key)])).length > 0;
export async function useLink(db: Db, key: string, next: string): Promise<string> {
  const hash = await hashPassword(next), [l] = await db.q<{ user_id: string }>('delete from password_links where token_hash = $1 and expires_at > now() returning user_id', [hashToken(key)]);
  if (!l) throw new UserError('This link has been used or has run out. Ask for a new one.');
  await choose(db, l.user_id, hash, null);
  return l.user_id;
}

export const SESSION_HOURS = 12;
const hashToken = (t: string) => createHash('sha256').update(t).digest('hex');
/** Only a hash of the token is stored, so a copy of the database can't be used to sign in. */
export async function startSession(db: Db, userId: string, orgId?: string | null): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  const org = orgId ?? (await db.q<{ org_id: string }>('select m.org_id from memberships m join organisations o on o.id = m.org_id where m.user_id = $1 and m.active order by o.created_at, o.id limit 1', [userId]))[0]?.org_id;
  if (!org) throw new UserError('Your access has been removed. Ask your administrator to restore it.');
  await db.q('delete from sessions where expires_at < now()');
  await db.q(`insert into sessions (token_hash, user_id, org_id, expires_at) values ($1,$2,$3, now() + interval '${SESSION_HOURS} hours')`, [hashToken(token), userId, org]);
  return token;
}
export const readSession = async (db: Db, token: string): Promise<{ userId: string; orgId: string } | null> => {
  const [s] = await db.q('select user_id, org_id from sessions where token_hash = $1 and expires_at > now()', [hashToken(token)]);
  return s ? { userId: s.user_id, orgId: s.org_id } : null;
};
export const endSession = (db: Db, token: string) => db.q('delete from sessions where token_hash = $1', [hashToken(token)]);
export async function switchOrg(db: Db, token: string, userId: string, orgId: string): Promise<void> {
  const [m] = await db.q('select 1 from memberships where org_id = $1 and user_id = $2 and active', [orgId, userId]);
  if (!m) throw new UserError('You don\'t have access to that organisation.');
  await db.q('update sessions set org_id = $2 where token_hash = $1', [hashToken(token), orgId]);
}
/** Demonstration sign-in exists only while the demonstration data is in use. */
export const demoOn = (): boolean => process.env.NEWBOOKS_DEMO === 'on' || (!process.env.DATABASE_URL && process.env.NEWBOOKS_DEMO !== 'off');

export interface DemoPerson { id: string; name: string; role: string; org: string; department: string | null; supplier: string | null; orgs: number; work: number }
/** Only people whose every organisation is part of the demonstration. Nobody real can be signed in as this way. */
const DEMO = "from users u join memberships m on m.user_id = u.id and m.active join organisations o on o.id = m.org_id where not exists (select 1 from memberships x join organisations y on y.id = x.org_id where x.user_id = u.id and coalesce((y.settings->>'demo')::boolean, false) = false)";
export const demoPeople = async (db: Db): Promise<DemoPerson[]> => (demoOn() ? db.q<DemoPerson>(`select u.id, u.name, m.role, o.name as org, (select name from departments d where d.id = m.department_id) as department, (select name from suppliers s where s.id = m.supplier_id) as supplier, (select count(*) from memberships z where z.user_id = u.id) as orgs, (select count(*) from tasks t where t.org_id = o.id and t.assignee_id = u.id and t.status = 'open') as work ${DEMO} order by o.created_at, work desc, u.name, u.email`) : []);
export async function demoSession(db: Db, userId: string): Promise<string> {
  const ok = demoOn() && (await db.q(`select 1 ${DEMO} and u.id = $1 limit 1`, [userId])).length > 0;
  if (!ok) throw new UserError('That demonstration person isn\'t available.');
  return startSession(db, userId);
}
