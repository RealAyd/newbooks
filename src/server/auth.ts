import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import type { Db } from './db/client';
import { UserError } from './context';
import { forget, forgive, mark, placeOf, within } from './limits';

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

const TRIES = 5, PAUSE = 15, FROM_ONE_PLACE = 50, SIGN_IN = 'sign in';
/** Where a sign-in comes from: the visitor's address, and what their browser was given the last time somebody signed in on it. */
export interface From { ip?: string | null; browser?: string | null }
let decoy: Promise<string> | undefined;
/**
 * The same answer and the same work whether or not the address exists, so the form can't be used to find accounts. Each try is counted
 * before the password is looked at, so many at once are no better than one after another, and nothing slow is done once there have been too
 * many. Everybody who guesses at one address shares its five tries. A browser that its owner has signed in from has five of its own, so a
 * stranger who guesses can't keep them out.
 */
export async function checkSignIn(db: Db, email: string, password: string, from: From = {}): Promise<string> {
  const wrong = new UserError(`That email and password don't match. After five wrong attempts, sign-in is paused for ${PAUSE} minutes.`);
  const browser = from.browser ? hashToken(from.browser) : null, place = placeOf(from.ip);
  const [u] = await db.q<{ id: string; password_hash: string; known: boolean }>('select u.id, u.password_hash, exists (select 1 from known_browsers k where k.user_id = u.id and k.token_hash = $2) as known from users u where lower(u.email) = $1', [email.trim().toLowerCase(), browser]);
  const who = u?.known ? `browser:${browser}:${u.id}` : mark('email', email), at = place && mark('place', place);
  const mayTry = await within(db, who, SIGN_IN, TRIES, PAUSE), quiet = !at || (await within(db, at, SIGN_IN, FROM_ONE_PLACE, PAUSE));
  if (!mayTry || !quiet) throw wrong;
  const ok = await verifyPassword(password, u?.password_hash ?? (await (decoy ??= hashPassword(randomBytes(12).toString('hex')))));
  if (!u || !ok) throw wrong;
  await forget(db, who, SIGN_IN);
  if (at) await forgive(db, at, SIGN_IN);
  return u.id;
}
/** Remembers that somebody signed in from this browser, and gives what the browser has to keep. Only a hash of it is stored. */
export async function knowBrowser(db: Db, userId: string, had: string | null): Promise<string> {
  const token = had && /^[\w-]{43}$/.test(had) ? had : newKey();
  await db.q('insert into known_browsers (token_hash, user_id) values ($1,$2) on conflict (token_hash, user_id) do update set seen_at = now()', [hashToken(token), userId]);
  return token;
}

/** The person changes their own. Everywhere else they are signed in is signed out, in case someone else knew the old one. */
export async function changePassword(db: Db, userId: string, now: string, next: string, keep: string): Promise<void> {
  const [u] = await db.q<{ password_hash: string }>('select password_hash from users where id = $1', [userId]);
  // Counted for the person, who has signed in already. What strangers have typed on the sign-in page makes no difference here.
  if (!(await within(db, `user:${userId}`, 'change password', TRIES, PAUSE)) || !(await verifyPassword(now, u?.password_hash ?? 'none'))) throw new UserError(`That isn't your current password. After five wrong attempts, you have to wait ${PAUSE} minutes.`);
  await forget(db, `user:${userId}`, 'change password');
  if (next === now) throw new UserError('Choose a password that is different from the current one.');
  await choose(db, userId, await hashPassword(next), keep);
}
/** A password that they chose themselves. `keep` is the session they are using now, and every other one ends. */
export const choose = (db: Db, userId: string, hash: string, keep: string | null): Promise<void> => db.tx(async (d) => {
  await d.q('update users set password_hash = $2, temporary = false where id = $1', [userId, hash]);
  await d.q('delete from sessions where user_id = $1 and token_hash is distinct from $2', [userId, keep ? hashToken(keep) : null]);
  await d.q('delete from password_links where user_id = $1', [userId]);
  await d.q('delete from known_browsers where user_id = $1', [userId]);
});
/** A password that somebody else chose for them, good for one sign-in. Whoever was signed in as them no longer is, and what strangers have typed is forgotten. */
export const lendPassword = (db: Db, userId: string, hash: string): Promise<void> => db.tx(async (d) => {
  const [u] = await d.q<{ email: string }>('update users set password_hash = $2, temporary = true where id = $1 returning email', [userId, hash]);
  for (const t of ['sessions', 'password_links', 'known_browsers']) await d.q(`delete from ${t} where user_id = $1`, [userId]);
  await forget(d, mark('email', u!.email), SIGN_IN);
});
export const endOthers = async (db: Db, userId: string, keep: string): Promise<number> => (await db.q('delete from sessions where user_id = $1 and token_hash <> $2 returning user_id', [userId, hashToken(keep)])).length;

const LINK_MINUTES = 60;
export const newKey = (): string => randomBytes(32).toString('base64url');
/** A one-time link for whoever has this address, or null when there is nobody to send one to. The caller says the same thing either way. */
export async function passwordLink(db: Db, email: string): Promise<{ to: string; name: string; key: string } | null> {
  // Demonstration people have no password. Somebody who has no access to an organisation only needs one if they have been invited to another.
  const [u] = await db.q("select id, email, name from users u where lower(email) = $1 and password_hash like 'scrypt$%' and (exists (select 1 from memberships m where m.user_id = u.id and m.active) or exists (select 1 from invitations i where i.email = lower(u.email) and i.status = 'waiting' and i.expires_at > now()))", [email.trim().toLowerCase()]);
  if (!u) return null;
  await db.q('delete from password_links where expires_at < now()');
  // A few an hour is plenty. More would let a stranger fill someone's inbox.
  if ((await db.q('select 1 from password_links where user_id = $1', [u.id])).length >= 3) return null;
  const key = newKey();
  await db.q(`insert into password_links (token_hash, user_id, expires_at) values ($1,$2, now() + interval '${LINK_MINUTES} minutes')`, [hashToken(key), u.id]);
  return { to: u.email, name: u.name, key };
}
/** The email that carries one. */
export const passwordMail = (l: { to: string; name: string; key: string }, base: string): { to: string; subject: string; text: string } => ({
  to: l.to, subject: 'Choose a new NewBooks password',
  text: `${l.name},\n\nOpen this link to choose a new password. It works once, for an hour.\n\n${new URL(`/forgotten?key=${l.key}`, base)}\n\nIf you weren't expecting this, ignore it. Your password hasn't changed.`,
});
export const linkWorks = async (db: Db, key: string): Promise<boolean> => (await db.q('select 1 from password_links where token_hash = $1 and expires_at > now()', [hashToken(key)])).length > 0;
export async function useLink(db: Db, key: string, next: string): Promise<string> {
  const hash = await hashPassword(next), [l] = await db.q<{ user_id: string }>('delete from password_links where token_hash = $1 and expires_at > now() returning user_id', [hashToken(key)]);
  if (!l) throw new UserError('This link has been used or has run out. Ask for a new one.');
  await choose(db, l.user_id, hash, null);
  return l.user_id;
}

export const SESSION_HOURS = 12, KNOWN_DAYS = 400;
export const hashToken = (t: string): string => createHash('sha256').update(t).digest('hex');
/** Only a hash of the token is stored, so a copy of the database can't be used to sign in. */
export async function startSession(db: Db, userId: string, orgId?: string | null): Promise<string> {
  const token = newKey();
  const org = orgId ?? (await db.q<{ org_id: string }>('select m.org_id from memberships m join organisations o on o.id = m.org_id where m.user_id = $1 and m.active order by o.created_at, o.id limit 1', [userId]))[0]?.org_id;
  if (!org) throw new UserError('Your access has been removed. Ask your administrator to restore it.');
  await db.q('delete from sessions where expires_at < now()');
  await db.q('delete from tries where ends < now()');
  await db.q(`delete from known_browsers where seen_at < now() - interval '${KNOWN_DAYS} days'`);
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

export interface DemoPerson { id: string; name: string; role: string; org: string; department: string | null; supplier: string | null; work: number }
/** Only people who have no password of their own and whose every organisation is part of the demonstration. Nobody real can be signed in as this way. */
const DEMO = "from users u join memberships m on m.user_id = u.id and m.active join organisations o on o.id = m.org_id where u.password_hash not like 'scrypt$%' and not exists (select 1 from memberships x join organisations y on y.id = x.org_id where x.user_id = u.id and coalesce((y.settings->>'demo')::boolean, false) = false)";
export const demoPeople = async (db: Db): Promise<DemoPerson[]> => (demoOn() ? db.q<DemoPerson>(`select u.id, u.name, m.role, o.name as org, (select name from departments d where d.id = m.department_id) as department, (select name from suppliers s where s.id = m.supplier_id) as supplier, (select count(*) from tasks t where t.org_id = o.id and t.assignee_id = u.id and t.status = 'open') as work ${DEMO} order by o.created_at, work desc, u.name, u.email`) : []);
export async function demoSession(db: Db, userId: string): Promise<string> {
  const ok = demoOn() && (await db.q(`select 1 ${DEMO} and u.id = $1 limit 1`, [userId])).length > 0;
  if (!ok) throw new UserError('That demonstration person isn\'t available.');
  return startSession(db, userId);
}
