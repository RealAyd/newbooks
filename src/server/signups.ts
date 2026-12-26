import { hashToken, newKey } from './auth';
import { UserError } from './context';
import type { Db } from './db/client';
import { mark, within } from './limits';
import { NewOrg, named, notTooMany, signUp, signUpOpen, sound } from './org';
import type { Day } from '@/lib/dates';

/** How many of these emails one address can be sent in an hour. More would let a stranger fill somebody's inbox. */
const TO_ONE_ADDRESS = 3;
interface Mail { to: string; subject: string; text: string }

/**
 * Somebody who isn't signed in asks to set up an organisation, on a copy of NewBooks that can send email. The address has to be theirs, so
 * nothing is set up until they open a link sent to it. This returns the email to send. It is worked out after the answer has gone, and the
 * answer is the same whatever NewBooks knows about the address. The email doesn't repeat what was typed, because anybody could have typed it.
 */
export async function askToSignUp(db: Db, p: { name: string; email: string }, o: NewOrg, from: { ip: string | null; base: string }): Promise<() => Promise<Mail | null>> {
  if (!signUpOpen()) throw new UserError('New accounts are turned off here. Ask your administrator to add you.');
  const who = named(p), at = (path: string) => new URL(path, from.base).toString();
  sound(o);
  await notTooMany(db, { ip: from.ip });
  return async () => {
    if (!(await within(db, mark('email', who.email), 'set up', TO_ONE_ADDRESS, 60))) return null;
    const [u] = await db.q<{ own: boolean; works: boolean }>("select password_hash like 'scrypt$%' as own, exists (select 1 from memberships m where m.user_id = u.id and m.active) as works from users u where lower(email) = $1", [who.email]);
    const asked = 'Somebody, probably you, asked to set up an organisation in NewBooks with this address';
    if (u && !u.own) return null;
    if (u?.works) return { to: who.email, subject: 'You already have a NewBooks account', text: `${asked}. It already has an account.\n\nSign in, and add the organisation from there:\n${at('/login?next=/signup')}\n\nIf you have forgotten your password, choose a new one:\n${at('/forgotten')}\n\nIf it wasn't you, ignore this. Nothing has changed.` };
    const key = newKey();
    await db.q('delete from signups where expires_at < now()');
    await db.q("insert into signups (token_hash, email, name, organisation, expires_at) values ($1,$2,$3,$4, now() + interval '1 day')", [hashToken(key), who.email, who.name, JSON.stringify(o)]);
    return { to: who.email, subject: 'Finish setting up NewBooks', text: `${asked}.\n\nOpen this link to choose a password and finish. It works once, for a day.\n\n${at(`/signup?key=${key}`)}\n\nIf it wasn't you, ignore this. Nothing is set up unless somebody opens the link and chooses a password.` };
  };
}
interface Asked { email: string; name: string; organisation: NewOrg }
/** What a link to finish signing up is for, or null when it doesn't work any more. */
export const askedFor = async (db: Db, key: string): Promise<Asked | null> => (await db.q<Asked>('select email, name, organisation from signups where token_hash = $1 and expires_at > now()', [hashToken(key)]))[0] ?? null;
export async function finishSignUp(db: Db, key: string, password: string, today?: Day): Promise<{ userId: string; orgId: string }> {
  const a = await askedFor(db, key);
  if (!a) throw new UserError('This link has been used or has run out. Ask for another.');
  return signUp(db, { name: a.name, email: a.email, password, proof: hashToken(key) }, a.organisation, today);
}
