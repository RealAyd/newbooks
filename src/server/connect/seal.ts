import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto';
import { UserError } from '../context';

/**
 * Keys, passwords and permissions for other services are locked before they are stored, with a key that is only in the server's
 * settings. A copy of the database on its own can't be used to reach anything. `about` says what a secret belongs to, and it has to be
 * the same to open it again, so one can't be moved to another organisation's record.
 */
const LEAST = 32;
interface Key { id: string; key: Buffer }
const made = new Map<string, Key>();
function keyFrom(secret: string | undefined): Key | null {
  if (!secret || secret.length < LEAST) return null;
  let k = made.get(secret);
  if (!k) { const key = Buffer.from(hkdfSync('sha256', secret, 'newbooks', 'connections', 32)); k = { key, id: createHash('sha256').update(key).digest('hex').slice(0, 8) }; made.set(secret, k); }
  return k;
}
/** The key in use, and the one it replaced, which can still open what was locked with it. */
const keys = (): Key[] => [keyFrom(process.env.NEWBOOKS_KEY), keyFrom(process.env.NEWBOOKS_KEY_BEFORE)].filter((k): k is Key => !!k);
export const canSeal = (): boolean => !!keyFrom(process.env.NEWBOOKS_KEY);

/** The stand-ins that are part of NewBooks have nothing to protect, so what opens them is kept as it is and works without a key on the server. */
export const lock = (text: string, about: string, practice: boolean): string => (practice ? `0.${Buffer.from(text).toString('base64url')}` : seal(text, about));
export const unlock = (locked: string, about: string): string => (locked.startsWith('0.') ? Buffer.from(locked.slice(2), 'base64url').toString('utf8') : unseal(locked, about));
export function seal(text: string, about: string): string {
  const k = keyFrom(process.env.NEWBOOKS_KEY);
  if (!k) throw new UserError('This server has nowhere safe to keep keys yet. Whoever runs it has to set NEWBOOKS_KEY first.');
  const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', k.key, iv); c.setAAD(Buffer.from(about));
  const body = Buffer.concat([c.update(text, 'utf8'), c.final()]);
  return `1.${k.id}.${Buffer.concat([iv, c.getAuthTag(), body]).toString('base64url')}`;
}
export function unseal(sealed: string, about: string): string {
  const [v, id, data] = sealed.split('.'), k = keys().find((x) => x.id === id);
  if (v !== '1' || !data || !k) throw new UserError('This connection was locked with a key this server no longer has. Connect it again.');
  const b = Buffer.from(data, 'base64url'), d = createDecipheriv('aes-256-gcm', k.key, b.subarray(0, 12)); d.setAAD(Buffer.from(about)); d.setAuthTag(b.subarray(12, 28));
  try { return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8'); }
  catch { throw new UserError('This connection\'s key couldn\'t be opened. Connect it again.'); }
}
/** Whether something was locked with a key that has since been replaced, so it can be locked again with the new one. */
export const stale = (sealed: string): boolean => sealed.split('.')[1] !== keyFrom(process.env.NEWBOOKS_KEY)?.id;
