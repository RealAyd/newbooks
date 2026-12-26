import { Ctx, UserError, inTx, need } from '../context';
import { audit, maybe, one } from '../core';
import type { Db } from '../db/client';
import { type Fault, type Follow, type Heard, type SignIn, clear, held, poll, submit } from '../connect/engine';
import { Outside } from '../connect/reach';
import { practises, service } from '../connect/services';
import { base32 } from '../connect/xml';
import type { Org } from '../context';
import { systemCtx } from '../org';
import { ctAnswered } from './ct-filing';
import { payeAnswered, whoAt } from './paye-filing';
import { moment } from '@/lib/dates';

// Whatever goes through HMRC's Transaction Engine: it is recorded, sent once, followed until HMRC answers, and then cleared away there.

export interface Online {
  id: string; kind: 'fps' | 'eps' | 'ct'; entity_id: string; title: string; status: 'sending' | 'unknown' | 'waiting' | 'accepted' | 'refused'; practice: boolean; test: boolean; /** It went from other software, and is only recorded here. */ elsewhere: boolean; body: string;
  /** The mark HMRC's receipt has to have, as people read it. */ reference: string | null; /** HMRC's number for it. */ receipt: string | null; answer: { at?: string | null; said?: string[]; faults?: (Fault & { who?: string | null })[]; signIn?: boolean; byHand?: boolean }; problem: string | null; follow: Follow;
  tax_year: number | null; tax_month: number | null; said: Record<string, any>; sent_at: string; answered_at: string | null; by: string | null;
}
export const ONLINE = 'select f.*, u.name as by from filings f left join users u on u.id = f.sent_by';
const KINDS = "('fps','eps','ct')";
export const online = (ctx: Ctx, id: string): Promise<Online> => one<Online>(ctx, `${ONLINE} where f.org_id = $1 and f.id = $2 and f.kind in ${KINDS}`, [ctx.org.id, id], 'That was not found.');
/** Whether something that was refused was refused by HMRC, and not by its front door or before it left. */
export const reached = (f: string): string => `(${f}.answer->'faults' is not null and ${f}.answer->'signIn' is null)`;
export const wasRefused = (f: Pick<Online, 'status' | 'answer'>): boolean => f.status === 'refused' && !!f.answer.faults?.length && !f.answer.signIn;
/** Its outcome isn't known: no answer came back, or not one that settles it. */
export const isLost = (f: Pick<Online, 'status' | 'sent_at'>): boolean => f.status === 'unknown' || (f.status === 'sending' && moment().getTime() - Date.parse(f.sent_at) > 180_000);

/** Who to sign in to HMRC as. The practice copy takes anything, so nobody is asked. */
export function signInFor(ctx: Ctx, o: { user: string; password: string }): SignIn {
  if (practises(ctx.org)) return { user: 'practice', password: 'practice' };
  const user = o.user.replace(/\s/g, '');
  if (!user || !o.password) throw new UserError('Enter the user ID and password you use for HMRC\'s online services.');
  return { user, password: o.password };
}

const AGAIN = 'Nothing is wrong with it here, so send it again later.', SAYS: Record<number, string> = {
  1000: `HMRC's service failed before it took this. ${AGAIN}`, 1001: 'HMRC\'s service couldn\'t read this. The fault is in NewBooks, so tell whoever runs it.', 1042: 'HMRC\'s service couldn\'t read this. The fault is in NewBooks, so tell whoever runs it.',
  2001: 'This is too big for HMRC\'s service.', 2005: `HMRC's own systems didn't answer in time. ${AGAIN}`, 3000: `HMRC's own systems couldn't take this. ${AGAIN}`,
};
export const BAD_SIGN_IN = 'HMRC didn\'t accept that user ID and password for this. Check them, and that the account has this service. Nothing was taken.';

/** Keeps what HMRC said about something that was sent. */
async function keep(ctx: Ctx, id: string, h: Heard | { state: 'lost'; problem: string } | { state: 'never'; problem: string }): Promise<void> {
  await inTx(ctx, async (c) => {
    const f = await maybe<Online>(c, `select * from filings where org_id = $1 and id = $2 and status in ('sending','unknown','waiting') for update`, [c.org.id, id]);
    if (!f) return;
    let status: Online['status'], problem: string | null = null, answer: Online['answer'] = f.answer, receipt: string | null = null, follow = 'follow' in h ? h.follow : f.follow;
    if (h.state === 'waiting') status = 'waiting';
    else if (h.state === 'lost') { status = 'unknown'; problem = h.problem; }
    else if (h.state === 'never') { status = 'refused'; problem = h.problem; }
    else if (h.state === 'done') {
      answer = { at: h.at, said: h.said }; receipt = follow.correlation;
      // The receipt carries the mark of what HMRC took, so it has to be the mark of what was sent.
      if (h.mark && base32(Buffer.from(h.mark, 'base64')) === f.reference) { status = 'accepted'; follow = { ...follow, clear: true }; }
      else { status = 'unknown'; problem = 'HMRC sent a receipt that isn\'t for this message. Ask HMRC\'s Online Services Helpdesk whether it has it, then say here what they told you.'; }
    } else if (h.gone) { status = 'unknown'; problem = 'HMRC\'s service has no answer to this any more. Look in your HMRC online account for it, then say here whether it is there.'; }
    else {
      const faults = await Promise.all(h.faults.map(async (x) => ({ ...x, who: await whoAt(c, f, x.where) }))), known = faults.length === 1 && SAYS[faults[0].number ?? 0], says = faults.slice(0, 3).map((x) => `${x.who ? `${x.who}: ` : ''}${x.text.replace(/([^.!?])$/, '$1.')}`);
      status = 'refused'; answer = { faults, ...(h.signIn ? { signIn: true } : {}) }; follow = { ...follow, clear: !!follow.correlation && !h.signIn };
      problem = h.signIn ? BAD_SIGN_IN : known || `HMRC refused it. ${says.join(' ')}${faults.length > 3 ? ` There ${faults.length === 4 ? 'is one more reason' : `are ${faults.length - 3} more reasons`}.` : ''}`;
    }
    const [now] = await c.db.q<Online>("update filings set status = $3::text, problem = $4, answer = $5, receipt = coalesce($6, receipt), follow = $7, answered_at = case when $3::text in ('accepted','refused') then nb_now() end where org_id = $1 and id = $2 returning *", [c.org.id, id, status, problem, JSON.stringify(answer), receipt, JSON.stringify(follow)]);
    if (status === f.status && status !== 'unknown') return;
    if (status === 'accepted') await audit(c, 'filing', id, 'accepted', `HMRC accepted the ${f.title}`, { reference: f.reference });
    else if (status === 'refused') await audit(c, 'filing', id, 'refused', h.state === 'never' ? `The ${f.title} never reached HMRC` : `HMRC refused the ${f.title}`);
    else if (status === 'unknown' && f.status !== 'unknown') await audit(c, 'filing', id, 'unanswered', `It isn't known whether HMRC has the ${f.title}`);
    if (status !== 'waiting') await settled(c, now);
  });
}
/** What else has to happen once an outcome changes, for each kind. */
const settled = (c: Ctx, f: Online): Promise<void> => (f.kind === 'ct' ? ctAnswered(c, f) : payeAnswered(c, f));

/** Sends something that has been recorded. It is sent once: a lost answer leaves it unknown until HMRC has been asked. */
export async function sendOnline(ctx: Ctx, id: string, keys: [string, string][], signIn: SignIn): Promise<Online> {
  const f = await online(ctx, id);
  let h: Parameters<typeof keep>[2];
  try { h = await submit(ctx, { cls: f.follow.cls, keys, xml: f.body }, { signIn, transaction: f.follow.transaction, practice: f.practice, what: `the ${f.title}` }); } catch (e) {
    // Only what certainly never left can go again. A fault nobody foresaw is treated like a lost answer.
    if (e instanceof UserError) h = e instanceof Outside && e.unknown ? { state: 'lost', problem: e.message } : { state: 'never', problem: e.message };
    else { console.error(`Filing ${id} went wrong while it was being sent`, e); h = { state: 'lost', problem: 'Something went wrong here while this was being sent, so it isn\'t known whether HMRC has it.' }; }
  }
  await keep(ctx, id, h);
  return online(ctx, id);
}

const open = (ctx: Ctx, ids: string[] | null): Promise<Online[]> => ctx.db.q<Online>(`${ONLINE} where f.org_id = $1 and f.kind in ${KINDS} and f.status = 'waiting' and ($2::uuid[] is null or f.id = any($2::uuid[])) order by f.sent_at, f.id`, [ctx.org.id, ids]);
const when = (f: Online): number => (f.follow.after ? Date.parse(f.follow.after) : 0);
/** Asks once. When HMRC can't be reached the answer is only late, so it is asked for again another time. */
async function ask(ctx: Ctx, f: Online): Promise<boolean> {
  try { await keep(ctx, f.id, await poll(ctx, f.follow, f.practice, `the answer to the ${f.title}`)); return true; } catch (e) { if (!(e instanceof UserError)) console.error(`HMRC's answer to filing ${f.id} couldn't be kept`, e); return false; }
}
/**
 * Asks HMRC about anything it hasn't answered, and clears away the answers it has given. Nobody has to be signed in for that. HMRC
 * says how long to wait between asking, and `seconds` is how long somebody can be kept waiting here.
 */
export async function chase(ctx: Ctx, ids: string[] | null = null, seconds = 0): Promise<void> {
  const until = Date.now() + seconds * 1000;
  for (let first = true; ; first = false) {
    const list = await open(ctx, ids);
    if (!list.length) break;
    const wait = Math.max(Math.min(...list.map(when)) - Date.now(), first ? 0 : 1000);
    if (wait > 0 && Date.now() + wait > until) break;
    if (wait > 0) await new Promise((done) => setTimeout(done, wait));
    let heard = true;
    for (const f of list) if (heard && when(f) <= Date.now()) heard = await ask(ctx, f);
    if (!heard || Date.now() >= until) break;
  }
  for (const f of await ctx.db.q<Online>(`select * from filings where org_id = $1 and kind in ${KINDS} and follow->>'clear' = 'true' and ($2::uuid[] is null or id = any($2::uuid[])) order by sent_at, id`, [ctx.org.id, ids])) {
    const gone = await clear(ctx, f.follow, f.practice).catch((e) => { if (!(e instanceof UserError)) throw e; return false; });
    if (gone) await ctx.db.q('update filings set follow = $3 where org_id = $1 and id = $2', [ctx.org.id, f.id, JSON.stringify({ ...f.follow, clear: false })]);
  }
}
/** The same for every organisation, for the clock that runs behind the pages. */
export async function chaseAll(d: Db): Promise<void> {
  for (const o of await d.q<Org>(`select * from organisations o where exists (select 1 from filings f where f.org_id = o.id and f.kind in ${KINDS} and (f.status = 'waiting' or f.follow->>'clear' = 'true')) order by o.created_at, o.id`)) {
    try { await chase(systemCtx(d, o)); } catch (e) { if (!(e instanceof UserError)) console.error(`Asking HMRC for its answers failed for organisation ${o.id}`, e); }
  }
}

/**
 * Finds out what became of anything whose answer was lost, from the list HMRC keeps. It gives that list only to somebody who signs in,
 * so only the kind of thing that person is sending is asked about.
 */
export async function findLost(ctx: Ctx, signIn: SignIn, only: 'ct' | 'paye'): Promise<void> {
  const lost = (await ctx.db.q<Online>(`select * from filings where org_id = $1 and kind in ${KINDS} and (kind = 'ct') = $2 and status in ('sending','unknown') and follow->>'correlation' is null order by sent_at, id`, [ctx.org.id, only === 'ct'])).filter(isLost);
  for (const [cls, list] of Map.groupBy(lost, (f) => f.follow.cls)) {
    const there = await held(ctx, cls, signIn, list[0].practice);
    if (!Array.isArray(there)) throw new UserError(there.signIn ? BAD_SIGN_IN : `HMRC couldn't say what it has. ${there.faults[0]?.text ?? 'Try again later.'}`);
    for (const f of list) {
      const t = there.find((x) => x.transaction === f.follow.transaction);
      if (t) { const follow = { ...f.follow, correlation: t.correlation }; await keep(ctx, f.id, { state: 'waiting', follow }); await ask(ctx, { ...f, follow }); }
      // HMRC forgets its refusals after 30 days, so an older one can't be settled this way.
      else if (moment().getTime() - Date.parse(f.sent_at) < 25 * 86_400_000) await keep(ctx, f.id, { state: 'never', problem: 'It never reached HMRC, so it can be sent again.' });
      else await keep(ctx, f.id, { state: 'lost', problem: 'HMRC\'s service doesn\'t go back this far. Look in your HMRC online account for it, then say here whether it is there.' });
    }
  }
}
/** Somebody has found out from HMRC directly whether it has something. */
export async function sayHad(ctx: Ctx, id: string, had: boolean): Promise<void> {
  const f = await online(ctx, id);
  need(ctx, f.kind === 'ct' ? 'tax.file' : service('hmrc_online').may);
  if (!isLost(f)) throw new UserError(f.status === 'sending' ? 'This is being sent now. Give it a few minutes.' : 'HMRC has answered about this one.');
  await inTx(ctx, async (c) => {
    const [now] = await c.db.q<Online>("update filings set status = $3::text, problem = $4, answer = answer || '{\"byHand\": true}', answered_at = nb_now() where org_id = $1 and id = $2 and status in ('unknown','sending') returning *", [c.org.id, id, had ? 'accepted' : 'refused', had ? null : 'HMRC doesn\'t have it, so it can be sent again.']);
    if (!now) throw new UserError('HMRC has answered about this one.');
    await audit(c, 'filing', id, had ? 'accepted' : 'refused', `Recorded that HMRC ${had ? 'has' : 'doesn\'t have'} the ${f.title}, after asking them`);
    await settled(c, now);
  });
}
