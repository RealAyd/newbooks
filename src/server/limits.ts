import { createHash } from 'node:crypto';
import { isIPv6 } from 'node:net';
import type { Db } from './db/client';

/** How long a limit lasts: some minutes from the first one, or until the end of the day in London, so that "try again tomorrow" is true. */
type Span = number | 'day';
const MIDNIGHT = "((nb_day(now()) + 1)::timestamp at time zone 'Europe/London')";
/**
 * Counts one more of something. It counts first, in one step, so asking many times at the same moment gains nothing. The time runs from
 * the first one, so going on asking doesn't make it last longer.
 */
async function count(db: Db, who: string, what: string, span: Span): Promise<number> {
  const [t] = await db.q<{ n: number }>(
    `insert into tries as t (who, what, n, ends) values ($1, $2, 1, coalesce(now() + make_interval(mins => $3::int), ${MIDNIGHT}))
     on conflict (who, what) do update set n = case when t.ends <= now() then 1 else t.n + 1 end,
       ends = case when t.ends <= now() then excluded.ends else t.ends end
     returning n`,
    [who, what, span === 'day' ? null : span],
  );
  return t!.n;
}
/** Counts one more of something, and says whether that is still within what is allowed. */
export const within = async (db: Db, who: string, what: string, most: number, span: Span): Promise<boolean> => (await count(db, who, what, span)) <= most;
/** Takes one back, for something that turned out to be fine. */
export const forgive = async (db: Db, who: string, what: string): Promise<void> => {
  await db.q('update tries set n = n - 1 where who = $1 and what = $2 and n > 0', [who, what]);
};
export const forget = async (db: Db, who: string, what: string): Promise<void> => {
  await db.q('delete from tries where who = $1 and what = $2', [who, what]);
};

/** What an address or a place is counted under. Somebody can type a password into the wrong box, so what they typed isn't kept. */
export const mark = (kind: 'email' | 'place', s: string): string => `${kind}:${createHash('sha256').update(s.trim().toLowerCase()).digest('hex').slice(0, 32)}`;
/** Where somebody is, for limits. A home or an office with the newer kind of address has a whole block of them, so the block is one place. */
export function placeOf(ip: string | null | undefined): string | null {
  const a = (ip ?? '').trim().toLowerCase().replace(/^\[([^\]]*)\](?::\d+)?$/, '$1').replace(/%.*$/, '');
  const old = /(?:^|:)(\d{1,3}(?:\.\d{1,3}){3})(?::\d+)?$/.exec(a);
  if (old) return old[1]!;
  if (!isIPv6(a)) return a || null;
  const [head, tail] = a.split('::'), start = head ? head.split(':') : [], end = tail ? tail.split(':') : [];
  const all = tail === undefined ? start : [...start, ...Array<string>(8 - start.length - end.length).fill('0'), ...end];
  return all.slice(0, 4).map((x) => x.replace(/^0+(?=.)/, '')).join(':');
}

const set = (name: string, usual: number): number => {
  const said = process.env[name]?.trim(), n = Number(said);
  return said && Number.isInteger(n) && n >= 0 ? n : usual;
};
/**
 * Whoever runs NewBooks pays for what is sent to Claude and answers for what is emailed, and anybody may be able to sign up. So one
 * organisation has an allowance for a day, and so has everybody together, however many organisations somebody makes.
 */
async function allowed(db: Db, orgId: string, what: string, one: number, all: number, span: Span): Promise<boolean> {
  if (!(await within(db, `org:${orgId}`, what, one, span))) return false;
  const n = await count(db, 'everybody', what, span);
  if (n <= all) return true;
  await forgive(db, `org:${orgId}`, what);
  if (n === all + 1) console.warn(`Everybody together has reached the limit of ${all} for ${what} in a day. .env.example says how to change it.`);
  return false;
}
/** One more paper to read or question to answer. */
export const mayUseClaude = (db: Db, orgId: string): Promise<boolean> => allowed(db, orgId, 'claude', set('NEWBOOKS_AI_DAILY', 200), set('NEWBOOKS_AI_DAILY_ALL', 2_000), 'day');
/** One more email. What is over waits until a day after the first, and not until midnight, when nobody wants an invoice. */
export const mayEmail = (db: Db, orgId: string): Promise<boolean> => allowed(db, orgId, 'email', set('NEWBOOKS_MAIL_DAILY', 500), set('NEWBOOKS_MAIL_DAILY_ALL', 5_000), 1_440);
/** One that the mail server never took. */
export const notEmailed = async (db: Db, orgId: string): Promise<void> => { for (const who of [`org:${orgId}`, 'everybody']) await forgive(db, who, 'email'); };
