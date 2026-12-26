import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Ctx, UserError, inTx, need } from '../context';
import { audit, finishTasks, maybe, raiseTask, roleFor } from '../core';
import { type Answer, type Ask, Outside, reach } from './reach';
import { canSeal, lock, stale, unlock } from './seal';
import { type Place, type ServiceKey, isService, isTest, missing, partyOf, placeOf, practises, returnTo, service } from './services';
import { addDays, addMonths, Day, daysBetween, showDate } from '@/lib/dates';
import { listed, upper } from '@/lib/words';

/** A link to one account at another service. What opens it never leaves this file. */
export interface Link { id: string; service: ServiceKey; name: string; status: 'on' | 'lapsed' | 'off'; practice: boolean; account: string; ends_on: Day | null; settings: Record<string, any>; used_at: string | null; problem: string | null; started_at: string; ended_at: string | null; by: string | null }
export interface Keys { access?: string; renew?: string; key?: string; user?: string; password?: string }
const COLS = 'c.id, c.service, c.name, c.status, c.practice, c.account, c.ends_on, c.settings, c.used_at, c.problem, c.started_at, c.ended_at, (select u.name from users u where u.id = c.started_by) as by';
const hash = (s: string) => createHash('sha256').update(s).digest('hex'), random = () => randomBytes(32).toString('base64url');
const about = (ctx: Ctx, id: string) => `${ctx.org.id}/${id}`;

export const links = (ctx: Ctx, k?: ServiceKey): Promise<Link[]> => ctx.db.q<Link>(`select ${COLS} from connections c where c.org_id = $1 and c.status <> 'off' and ($2::text is null or c.service = $2) order by c.started_at, c.id`, [ctx.org.id, k ?? null]);
export const linkTo = async (ctx: Ctx, k: ServiceKey, account?: string): Promise<Link | null> => (await links(ctx, k)).find((l) => account === undefined || l.account === account) ?? null;
export const linkOf = (ctx: Ctx, id: string): Promise<Link | null> => maybe<Link>(ctx, `select ${COLS} from connections c where c.org_id = $1 and c.id = $2`, [ctx.org.id, id]);

/** What a call was for when it only got or renewed the keys. */
const KEYS = 'keys for this connection';
/** Calls that only follow up what was sent with them, so they aren't said beside it. */
const ANSWER = 'the answer to the ', follows = (w: string, all: Map<string, Call>): boolean => w === 'clearing away an answer' || (w.startsWith(ANSWER) && all.has(`the ${w.slice(ANSWER.length)}`));
export interface Call { at: string; service: ServiceKey; what: string; method: string; address: string; status: number | null; ms: number; problem: string | null; reference: string | null; by: string | null }
export const calls = (ctx: Ctx, limit: number): Promise<Call[]> => ctx.db.q<Call>('select o.at, o.service, o.what, o.method, o.address, o.status, o.ms, o.problem, o.reference, u.name as by from outside_calls o left join users u on u.id = o.user_id where o.org_id = $1 order by o.id desc limit $2', [ctx.org.id, limit]);

/** Calls made one after another for the same reason, as one thing that happened. A failure that was put right straight away isn't worth a person's time. */
export interface Occasion { at: string; service: ServiceKey; by: string | null; what: string; problem: string | null; calls: Call[] }
export function occasions(all: Call[]): Occasion[] {
  const out: Occasion[] = [];
  for (const c of all) {
    const o = out.at(-1), first = o?.calls.at(-1);
    if (o && first && o.service === c.service && o.by === c.by && new Date(first.at).getTime() - new Date(c.at).getTime() < 60_000) o.calls.push(c);
    else out.push({ at: c.at, service: c.service, by: c.by, what: '', problem: null, calls: [c] });
  }
  for (const o of out) {
    o.calls.reverse(); o.at = o.calls[0].at;
    const last = new Map(o.calls.map((c) => [c.what, c])), asked = [...last.keys()].filter((w) => w !== KEYS), main = asked.filter((w) => !follows(w, last));
    o.what = upper(listed(main.length ? main : asked.length ? asked : [KEYS])); o.problem = [...last.values()].find((c) => c.problem)?.problem ?? null;
  }
  return out;
}

const theirs = (k: ServiceKey, practice: boolean) => { const s = service(k); return practice ? { id: 'newbooks-practice', secret: 'practice' } : { id: process.env[s.id ?? ''] ?? 'stand-in', secret: process.env[s.secret ?? ''] ?? 'stand-in' }; };
function check(ctx: Ctx, k: ServiceKey): boolean {
  need(ctx, service(k).may);
  const why = missing(k, ctx.org); if (why) throw new UserError(why);
  return practises(ctx.org);
}

/** Starts an agreement on the other service's own page, and says where to send the person. `account` is what the link will be for, and `back` where to go afterwards. */
export async function begin(ctx: Ctx, k: ServiceKey, o: { account?: string; name?: string; back: string }): Promise<string> {
  const t = await starting(ctx, k, o), q = new URLSearchParams({ response_type: 'code', client_id: theirs(k, t.practice).id, ...(service(k).scope ? { scope: service(k).scope! } : {}), state: t.state, redirect_uri: t.redirect, ...(service(k).proof === false ? {} : { code_challenge: t.challenge, code_challenge_method: 'S256' }), ...service(k).more?.(isTest(k)) });
  return t.practice ? `/connect/practice?service=${k}&${q}` : `${placeOf(k, false).agree}?${q}`;
}
/** Remembers that somebody is on their way to agree, so that what they come back with can be trusted. For a service that makes its own address to send them to. */
export async function starting(ctx: Ctx, k: ServiceKey, o: { account?: string; name?: string; back: string }): Promise<{ practice: boolean; state: string; challenge: string; redirect: string }> {
  const practice = check(ctx, k), state = random(), verifier = random(), h = hash(state), redirect = returnTo(practice);
  await ctx.db.q('delete from connection_starts where expires_at < now()');
  await ctx.db.q("insert into connection_starts (state_hash, org_id, user_id, service, practice, secret, expires_at) values ($1,$2,$3,$4,$5,$6, now() + interval '1 hour')", [h, ctx.org.id, ctx.userId, k, practice, lock(JSON.stringify({ verifier, redirect, ...o }), h, practice)]);
  return { practice, state, challenge: createHash('sha256').update(verifier).digest('base64url'), redirect };
}
/** What NewBooks is known as at a service, for a call that has to say so itself. */
export const ours = (k: ServiceKey, practice: boolean): { id: string; secret: string } => theirs(k, practice);
/** How NewBooks says who it is when it asks a service for keys: in a header for the services that want that, and beside what is asked otherwise. */
export const sealed = (us: { id: string; secret: string }): string => `Basic ${Buffer.from(`${us.id}:${us.secret}`).toString('base64')}`;
const known = (k: ServiceKey, us: { id: string; secret: string }, form: Record<string, string>): { form: Record<string, string>; headers?: Record<string, string> } =>
  (service(k).basic ? { form, headers: { authorization: sealed(us) } } : { form: { ...form, client_id: us.id, client_secret: us.secret } });
/** Takes what the person came back with, and swaps it for keys. Whoever started has to be the one who comes back, in the same organisation. */
export async function finish(ctx: Ctx, q: Record<string, string>): Promise<{ link: Link; back: string }> {
  const h = hash(q.state ?? ''), [st] = await ctx.db.q<{ org_id: string; user_id: string; service: string; practice: boolean; secret: string }>('delete from connection_starts where state_hash = $1 and expires_at > now() returning *', [h]);
  if (!st || !isService(st.service)) throw new UserError('That took too long, or was used already. Start again.');
  if (st.org_id !== ctx.org.id || st.user_id !== ctx.userId) throw new UserError('This was started by someone else, or for another organisation. Start again.');
  const k = st.service, s = service(k), was = JSON.parse(unlock(st.secret, h)) as { verifier: string; redirect: string; account?: string; name?: string; back: string }, us = theirs(k, st.practice);
  need(ctx, s.may);
  if (q.error || !q.code) throw new UserError(q.error === 'access_denied' ? `You didn't agree on ${partyOf(k).replace(/^Your/, 'your')}'s page, so nothing has been connected.` : `${s.name} couldn't finish connecting. Start again.`);
  const r = await reach(ctx, k, { what: KEYS, url: placeOf(k, st.practice).token!, method: 'POST', practice: st.practice, ...known(k, us, { grant_type: 'authorization_code', code: q.code, redirect_uri: was.redirect, ...(s.proof === false ? {} : { code_verifier: was.verifier }) }) });
  if (!r.ok || !r.body?.access_token) throw new UserError(`${s.name} didn't accept the agreement. Start again.`);
  return { back: was.back, link: await keep(ctx, k, { account: was.account ?? '', name: was.name ?? s.name, practice: st.practice, keys: { access: r.body.access_token, renew: r.body.refresh_token }, seconds: Number(r.body.expires_in) || null }) };
}
/** Keeps a key, or a name and password, that the person was given by the other service. */
export async function connectWith(ctx: Ctx, k: ServiceKey, o: { account?: string; name?: string; keys: Keys; settings?: object }): Promise<Link> {
  return keep(ctx, k, { account: o.account ?? '', name: o.name ?? service(k).name, practice: check(ctx, k), keys: o.keys, seconds: null, settings: o.settings });
}
async function keep(ctx: Ctx, k: ServiceKey, o: { account: string; name: string; practice: boolean; keys: Keys; seconds: number | null; settings?: object }): Promise<Link> {
  const s = service(k), id = (await linkTo(ctx, k, o.account))?.id ?? randomUUID(), expires = o.seconds && new Date(Date.now() + o.seconds * 1000).toISOString();
  await inTx(ctx, async (c) => {
    await c.db.q(`insert into connections (id, org_id, service, name, practice, account, secret, expires_at, ends_on, settings, started_by) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
      on conflict (id) do update set status = 'on', name = excluded.name, practice = excluded.practice, secret = excluded.secret, expires_at = excluded.expires_at, ends_on = excluded.ends_on, settings = connections.settings || excluded.settings, problem = null, renewing_at = null, started_by = excluded.started_by, started_at = nb_now()`,
      [id, c.org.id, k, o.name, o.practice, o.account, lock(JSON.stringify(o.keys), about(c, id), o.practice), expires, s.months ? addMonths(c.today, s.months) : s.days ? addDays(c.today, s.days) : null, JSON.stringify(o.settings ?? {}), c.userId]);
    await finishTasks(c, ['reconnect', 'agree_again'], id);
    await audit(c, 'connection', id, 'connected', `Connected to ${o.name}${o.practice ? ', the practice copy' : isTest(k) ? ', for testing' : ''}`);
  });
  return (await linkOf(ctx, id))!;
}
/** Keeps the new keys a service gave for a link that goes on, and when the agreement now ends. */
export async function rekey(ctx: Ctx, id: string, keys: { access: string; renew?: string; seconds: number | null }, endsOn?: Day): Promise<void> {
  const [l] = await ctx.db.q<{ practice: boolean }>("select practice from connections where org_id = $1 and id = $2 and status = 'on'", [ctx.org.id, id]);
  if (!l) throw new UserError('That connection has ended. Connect again from Settings.');
  await ctx.db.q("update connections set secret = $3, expires_at = $4, ends_on = coalesce($5, ends_on), renewing_at = null, problem = null where org_id = $1 and id = $2", [ctx.org.id, id, lock(JSON.stringify({ access: keys.access, renew: keys.renew }), about(ctx, id), l.practice), keys.seconds ? new Date(Date.now() + keys.seconds * 1000).toISOString() : null, endsOn ?? null]);
}
/** The other end has said that it no longer lets NewBooks in. The keys are forgotten, and somebody is asked to connect again. */
export async function stopped(ctx: Ctx, id: string, why: string): Promise<void> {
  const l = await linkOf(ctx, id);
  if (l?.status === 'on') await lapse(ctx, l, why).catch((e) => { if (!(e instanceof UserError)) throw e; });
}

/** Ends a link and forgets what opened it. What has been fetched stays. */
export async function disconnect(ctx: Ctx, id: string): Promise<Link> {
  const l = await linkOf(ctx, id);
  if (!l || l.status === 'off') throw new UserError('That connection has already ended.');
  need(ctx, service(l.service).may);
  await inTx(ctx, async (c) => {
    await c.db.q("update connections set status = 'off', secret = null, expires_at = null, ended_by = $3, ended_at = nb_now() where org_id = $1 and id = $2", [c.org.id, id, c.userId]);
    await finishTasks(c, ['reconnect', 'agree_again'], id, 'cancelled');
    await audit(c, 'connection', id, 'disconnected', `Disconnected from ${l.name}`);
  });
  return l;
}
/** What a link is called once the other end has said who it is, and when its agreement really ends. */
export const described = (ctx: Ctx, id: string, name: string | null, endsOn: Day | null): Promise<unknown> => ctx.db.q('update connections set name = coalesce($3, name), ends_on = coalesce($4, ends_on) where org_id = $1 and id = $2', [ctx.org.id, id, name, endsOn]);
export const saveOnLink = (ctx: Ctx, id: string, settings: object): Promise<unknown> => ctx.db.q('update connections set settings = settings || $3::jsonb where org_id = $1 and id = $2', [ctx.org.id, id, JSON.stringify(settings)]);

/** The other end no longer lets NewBooks in, so a person has to agree again. */
async function lapse(ctx: Ctx, l: { id: string; service: ServiceKey; name: string }, why: string): Promise<never> {
  await inTx(ctx, async (c) => {
    const done = await c.db.q("update connections set status = 'lapsed', secret = null, expires_at = null, renewing_at = null, problem = $3 where org_id = $1 and id = $2 and status = 'on' returning id", [c.org.id, l.id, why]);
    if (!done.length) return;
    await audit(c, 'connection', l.id, 'lapsed', `${l.name}: ${why}`);
    // A bank, and Stripe, are connected again from the page for bank feeds, so that is where the task leads.
    await raiseTask(c, { kind: 'reconnect', title: `Connect to ${l.name} again`, detail: why, entity: service(l.service).days || l.service === 'stripe' ? 'bank_link' : 'connection', entityId: l.id, role: (await roleFor(c, 'finance_manager', [], service(l.service).may)) ?? 'finance_manager', high: true });
  });
  throw new UserError(`${why} Connect to ${l.name} again.`);
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
interface Open { id: string; service: ServiceKey; name: string; status: string; practice: boolean; secret: string | null; expires_at: string | null; problem: string | null }
/** The keys of a link, renewed first if they are about to run out. A renewal key often works once, so only one request may use it and the others wait for the result. */
async function keysOf(ctx: Ctx, id: string, stale?: string): Promise<{ l: Open; keys: Keys }> {
  for (let n = 0; n < 60; n++) {
    const l = await maybe<Open>(ctx, 'select id, service, name, status, practice, secret, expires_at, problem from connections where org_id = $1 and id = $2', [ctx.org.id, id]);
    if (!l || l.status === 'off') throw new UserError('That connection has ended. Connect again from Settings.');
    if (l.status === 'lapsed' || !l.secret) throw new UserError(`${l.problem ?? ''} Connect to ${l.name} again.`.trim());
    const keys = JSON.parse(unlock(l.secret, about(ctx, id))) as Keys;
    if (!l.expires_at || (new Date(l.expires_at).getTime() > Date.now() + 60_000 && keys.access !== stale)) return { l, keys };
    const [mine] = await ctx.db.q("update connections set renewing_at = now() where org_id = $1 and id = $2 and secret = $3 and (renewing_at is null or renewing_at < now() - interval '2 minutes') returning id", [ctx.org.id, id, l.secret]);
    if (mine) await renew(ctx, l, keys); else await wait(500);
  }
  throw new Outside('This connection is busy. Try again in a minute.', null);
}
async function renew(ctx: Ctx, l: Open, keys: Keys): Promise<void> {
  const s = service(l.service), us = theirs(l.service, l.practice), free = () => ctx.db.q('update connections set renewing_at = null where org_id = $1 and id = $2', [ctx.org.id, l.id]);
  if (!keys.renew) return lapse(ctx, l, `${s.name} only let NewBooks in for a while, and that has ended.`);
  let r: Answer;
  try { r = await reach(ctx, l.service, { what: KEYS, url: placeOf(l.service, l.practice).token!, method: 'POST', practice: l.practice, connectionId: l.id, ...known(l.service, us, { grant_type: 'refresh_token', refresh_token: keys.renew }) }); }
  catch (e) { await free(); throw e; }
  if (r.ok && r.body?.access_token) {
    await ctx.db.q('update connections set secret = $3, expires_at = $4, renewing_at = null where org_id = $1 and id = $2', [ctx.org.id, l.id, lock(JSON.stringify({ ...keys, access: r.body.access_token, renew: r.body.refresh_token ?? keys.renew }), about(ctx, l.id), l.practice), new Date(Date.now() + (Number(r.body.expires_in) || 3600) * 1000).toISOString()]);
    return;
  }
  if (r.status === 400 || r.status === 401) return lapse(ctx, l, `${s.name} no longer lets NewBooks in, because the agreement ended or was withdrawn.`);
  await free(); throw new Outside(`${s.name} couldn't renew this connection just now. Try again in a few minutes.`, r.status);
}
/** Calls the service on the other end of a link, with its key. A key that has stopped working early is renewed once. */
export async function call(ctx: Ctx, id: string, a: Omit<Ask, 'url' | 'practice' | 'connectionId'> & { path: string; /** For a service that wants its keys inside what is sent as well. */ write?: (k: Keys, l: { practice: boolean }) => string; /** For a call that goes somewhere other than the usual address. */ at?: (p: Place) => string },
  header = (k: Keys): Record<string, string> => (k.access ?? k.key ? { authorization: `Bearer ${k.access ?? k.key}` } : {})): Promise<Answer> {
  for (let stale: string | undefined; ;) {
    const { l, keys } = await keysOf(ctx, id, stale), { path, write, at, ...rest } = a, place = placeOf(l.service, l.practice);
    const r = await reach(ctx, l.service, { ...rest, ...(write && { text: write(keys, l) }), url: at ? at(place) : `${place.api}${path}`, practice: l.practice, connectionId: id, headers: { ...a.headers, ...header(keys) } });
    if (r.status !== 401) { await ctx.db.q('update connections set used_at = nb_now(), problem = null where org_id = $1 and id = $2', [ctx.org.id, id]); return r; }
    if (stale || !keys.renew) return lapse(ctx, l, `${service(l.service).name} no longer lets NewBooks in, because the agreement ended or was withdrawn.`);
    stale = keys.access;
  }
}

/** Once a day: asks people to agree again before an agreement ends, and clears what is no longer needed. */
export async function tendLinks(ctx: Ctx): Promise<void> {
  await ctx.db.q("delete from outside_calls where org_id = $1 and at < nb_now() - interval '400 days'", [ctx.org.id]);
  // After whoever runs the server has changed its key, everything is locked again with the new one, so the old one can be thrown away.
  if (canSeal()) for (const l of await ctx.db.q<{ id: string; secret: string }>("select id, secret from connections where org_id = $1 and secret is not null and not practice", [ctx.org.id])) if (stale(l.secret)) await ctx.db.q('update connections set secret = $3 where org_id = $1 and id = $2 and secret = $4', [ctx.org.id, l.id, lock(unlock(l.secret, about(ctx, l.id)), about(ctx, l.id), false), l.secret]);
  for (const l of await links(ctx)) {
    const s = service(l.service);
    if (l.status !== 'on' || !l.ends_on || daysBetween(ctx.today, l.ends_on) > (s.warn ?? 30)) continue;
    const over = l.ends_on < ctx.today;
    if (!s.days && l.ends_on <= ctx.today) { await lapse(ctx, l, `The agreement with ${l.name} ended on ${showDate(l.ends_on)}.`).catch((e) => { if (!(e instanceof UserError)) throw e; }); continue; }
    // An agreement that is counted in days can be given again without starting over, even after it has run out, so its keys are kept.
    await inTx(ctx, async (c) => raiseTask(c, s.days ? { kind: 'agree_again', title: `Let ${l.name} go on sharing with NewBooks`, detail: over ? `Its ${s.days} days ended on ${showDate(l.ends_on!)}, and nothing has come since. Say that it may carry on.` : `Its ${s.days} days end on ${showDate(l.ends_on!)}. Say that it may carry on, and nothing stops.`, entity: 'bank_link', entityId: l.id, role: (await roleFor(c, 'finance_manager', [], s.may)) ?? 'finance_manager', due: l.ends_on!, high: over }
      : { kind: 'reconnect', title: `Connect to ${l.name} again`, detail: `The agreement ends on ${showDate(l.ends_on!)}. Agree again before then, and nothing stops.`, entity: 'connection', entityId: l.id, role: (await roleFor(c, 'finance_manager', [], s.may)) ?? 'finance_manager', due: l.ends_on! }));
  }
}
