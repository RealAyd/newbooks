import { randomUUID } from 'node:crypto';
import { type Ctx, UserError, asSystem, inTx, need } from '../context';
import { audit, automated, finishTasks, maybe, one, raiseTask } from '../core';
import { type Asker, FeedTrouble, PROVIDER, type TheirLine, accountsAt, agreement, balanceOf, carryOn, forget, linesOf } from '../connect/bank-feed';
import { type Link, begin, connectWith, described, disconnect, linkOf, links, stopped } from '../connect/links';
import { PRACTICE, missing, practises } from '../connect/services';
import { FEE, PAYOUT, balanceAt, movementsOf, tryKey } from '../connect/stripe';
import { saveBank } from '../org';
import { type BankAccount, autoMatch, bankAccounts } from './banking';
import { type Day, addDays, daysBetween, isDay, showDate } from '@/lib/dates';
import { cash } from '@/lib/currency';

// Bank lines that come by themselves. Somebody agrees at the bank once, says which account there is which one here, and from then on
// each morning's lines arrive, are matched, and only the ones NewBooks can't explain wait for a person.

export interface Feed {
  id: string; connection_id: string; their_id: string; name: string; kind: string; currency: string; sort_code: string | null; account_number: string | null;
  /** Which bank account here its lines go to. */ bank_account_id: string | null; /** Somebody said it isn't kept here. */ ignored: boolean; /** Lines are taken from this day on. */ from_day: Day | null;
  fetched_at: string | null; fetched_to: Day | null; /** What the bank last said was in it, in pence. */ balance: number | null; balance_at: string | null;
  problem: string | null; failing_since: Day | null; differs_since: Day | null;
}
const FEEDS = 'select f.* from bank_feeds f where f.org_id = $1';
/** A bank only gives lines from further back than this in the few minutes after somebody signs in to it. */
const REACH = 89;
/** How many days are fetched again each time, in case the bank added a line late. */
const AGAIN = 7;

/** Why no bank can be connected from this server, for whoever is looking. Null when one can. */
export const feedsClosed = (ctx: Ctx): string | null => missing('bank_feed', ctx.org);

export interface BankLink { link: Link; feeds: Feed[]; /** Its 90 days have run out, so nothing comes until somebody says it may carry on. */ over: boolean; /** Whole days left, when it has an end. */ left: number | null }
const state = (ctx: Ctx, link: Link, feeds: Feed[]): BankLink => ({ link, feeds: feeds.filter((f) => f.connection_id === link.id), over: !!link.ends_on && link.ends_on < ctx.today, left: link.ends_on ? daysBetween(ctx.today, link.ends_on) : null });
/** Every bank that is connected, with the accounts it shares. */
export async function bankLinks(ctx: Ctx): Promise<BankLink[]> {
  const [all, feeds] = await Promise.all([links(ctx, 'bank_feed'), ctx.db.q<Feed>(`${FEEDS} order by f.name, f.their_id`, [ctx.org.id])]);
  return all.map((l) => state(ctx, l, feeds));
}
/** Everything that puts lines on a statement by itself: the banks, and the balance at Stripe, which is read as a statement too. */
async function sources(ctx: Ctx): Promise<BankLink[]> {
  const [all, feeds] = await Promise.all([links(ctx), ctx.db.q<Feed>(`${FEEDS} order by f.name, f.their_id`, [ctx.org.id])]);
  return all.filter((l) => l.service === 'bank_feed' || l.service === 'stripe').map((l) => state(ctx, l, feeds));
}
export async function bankLink(ctx: Ctx, id: string): Promise<BankLink> {
  const link = await linkOf(ctx, id);
  if (!link || link.service !== 'bank_feed' || link.status === 'off') throw new UserError('That bank isn\'t connected any more.');
  return state(ctx, link, await ctx.db.q<Feed>(`${FEEDS} and f.connection_id = $2 order by f.name, f.their_id`, [ctx.org.id, id]));
}
/** The feed of one bank account here, if it has one. */
export async function feedFor(ctx: Ctx, bankId: string): Promise<{ feed: Feed; link: Link; over: boolean } | null> {
  const feed = await maybe<Feed>(ctx, `${FEEDS} and f.bank_account_id = $2`, [ctx.org.id, bankId]), link = feed && await linkOf(ctx, feed.connection_id);
  return feed && link && link.status !== 'off' ? { feed, link, over: !!link.ends_on && link.ends_on < ctx.today } : null;
}
/** What the lines here come to, which is what the bank should say is in the account. */
const comesTo = async (ctx: Ctx, b: Pick<BankAccount, 'id' | 'opening_balance'>): Promise<number> => Number(b.opening_balance) + Number((await ctx.db.q<{ n: string }>('select coalesce(sum(amount), 0) as n from bank_transactions where org_id = $1 and bank_account_id = $2 and date <= $3', [ctx.org.id, b.id, ctx.today]))[0].n);

/** Starts connecting a bank: gives the address of the page where the person chooses their bank and agrees. */
export async function connectBank(ctx: Ctx): Promise<string> {
  // Each bank is an agreement of its own, so each gets a name that nothing else has.
  return begin(ctx, 'bank_feed', { account: randomUUID(), name: 'A bank', back: '/banking/feeds' });
}

/** The first day a feed can start for a bank account here: the day after the last line that is already on its statement. */
export async function earliest(ctx: Ctx, bankId: string): Promise<Day | null> {
  const [{ last }] = await ctx.db.q<{ last: Day | null }>('select max(date) as last from bank_transactions where org_id = $1 and bank_account_id = $2', [ctx.org.id, bankId]);
  return last ? addDays(last, 1) : null;
}
/** Where a feed starts when nobody says: after the last line already here, or as far back as a bank gives without being asked twice. */
const usual = async (ctx: Ctx, bankId: string): Promise<Day> => {
  const after = await earliest(ctx, bankId), [{ first }] = await ctx.db.q<{ first: Day | null }>("select min(date) as first from journals where org_id = $1 and status = 'posted'", [ctx.org.id]), back = addDays(ctx.today, -REACH);
  return after ?? (first && first > back ? first : back);
};

/**
 * Looks at what a newly connected bank shares. Each account there is kept, the connection is named after the bank, and an account whose
 * sort code and number are those of one bank account here is joined to it and fetched straight away. The rest wait for somebody to say.
 */
export async function lookAt(ctx: Ctx, linkId: string, by?: Asker): Promise<BankLink> {
  need(ctx, 'settings.manage');
  const [about, theirs, ours] = [await agreement(ctx, linkId, by), await accountsAt(ctx, linkId, by), await bankAccounts(ctx)];
  const joined = await inTx(ctx, async (c) => {
    await described(c, linkId, about.bank, about.ends);
    const out: Feed[] = [];
    for (const a of theirs) {
      const [f] = await c.db.q<Feed>(`insert into bank_feeds (org_id, connection_id, their_id, name, kind, currency, sort_code, account_number) values ($1,$2,$3,$4,$5,$6,$7,$8)
        on conflict (org_id, connection_id, their_id) do update set name = excluded.name, kind = excluded.kind, currency = excluded.currency, sort_code = excluded.sort_code, account_number = excluded.account_number returning *`, [c.org.id, linkId, a.id, a.name, a.kind, a.currency, a.sort_code, a.number]);
      if (f.bank_account_id || f.ignored) continue;
      // The same account, from an agreement the bank ended. It carries on from where that one stopped, instead of being asked about again.
      const [was] = await c.db.q<Feed>(`select f.* from bank_feeds f join connections k on k.org_id = f.org_id and k.id = f.connection_id where f.org_id = $1 and k.status = 'lapsed' and f.connection_id <> $2
        and (f.bank_account_id is not null or f.ignored) and f.sort_code is not distinct from $3 and f.account_number is not distinct from $4 and f.name = $5 limit 1`, [c.org.id, linkId, a.sort_code, a.number, a.name]);
      if (was) {
        await c.db.q('delete from bank_feeds where org_id = $1 and id = $2', [c.org.id, was.id]);
        await c.db.q('update bank_feeds set bank_account_id = $3, from_day = $4, fetched_to = $5, ignored = $6 where org_id = $1 and id = $2', [c.org.id, f.id, was.bank_account_id, was.from_day, was.fetched_to, was.ignored]);
        await c.db.q("update tasks set entity_id = $3 where org_id = $1 and entity_id = $2 and status = 'open' and kind in ('feed_gap','feed_differs')", [c.org.id, was.id, f.id]);
        await finishTasks(asSystem(c), 'feed_failing', was.id);
        if (was.bank_account_id) out.push({ ...f, bank_account_id: was.bank_account_id, from_day: was.from_day, fetched_to: was.fetched_to });
        continue;
      }
      const same = a.sort_code && a.number ? ours.filter((b) => b.currency === a.currency && (b.sort_code ?? '').replace(/\D/g, '') === a.sort_code && (b.account_number ?? '').replace(/\D/g, '') === a.number) : [];
      if (same.length !== 1 || await maybe(c, 'select 1 from bank_feeds where org_id = $1 and bank_account_id = $2', [c.org.id, same[0].id])) continue;
      const from = await usual(c, same[0].id);
      await c.db.q('update bank_feeds set bank_account_id = $3, from_day = $4 where org_id = $1 and id = $2', [c.org.id, f.id, same[0].id, from]);
      await audit(c, 'bank_account', same[0].id, 'fed', `Lines for ${same[0].name} now come from ${about.bank ?? 'the bank'}, starting with ${showDate(from)}`);
      out.push({ ...f, bank_account_id: same[0].id, from_day: from });
    }
    // An ended agreement that has handed everything on has nothing left to be connected again for.
    for (const old of await c.db.q<{ id: string; name: string }>("select k.id, k.name from connections k where k.org_id = $1 and k.service = 'bank_feed' and k.status = 'lapsed' and not exists (select 1 from bank_feeds f where f.org_id = k.org_id and f.connection_id = k.id)", [c.org.id])) {
      await c.db.q("update connections set status = 'off', ended_at = nb_now(), ended_by = $3 where org_id = $1 and id = $2", [c.org.id, old.id, c.userId]);
      await finishTasks(c, ['reconnect', 'agree_again'], old.id);
      await audit(c, 'connection', old.id, 'replaced', `${old.name} was connected again, and its accounts carry on from where they stopped`);
    }
    await remind(c);
    return out;
  });
  // Older lines are only given in the first minutes after somebody has signed in, so they are fetched now.
  for (const f of joined) await fetchOne(ctx, f, by);
  return bankLink(ctx, linkId);
}

/** What to tell somebody who has just come back from agreeing at their bank, for the first time or again. */
export async function afterAgreeing(ctx: Ctx, linkId: string, by?: Asker): Promise<string> {
  const before = (await ctx.db.q('select 1 from bank_feeds where org_id = $1 and connection_id = $2 limit 1', [ctx.org.id, linkId])).length > 0, b = await lookAt(ctx, linkId, by);
  const joined = b.feeds.filter((f) => f.bank_account_id).length, waiting = b.feeds.filter((f) => !f.bank_account_id && !f.ignored).length, n = (k: number) => (k === 1 ? 'One account' : `${k} accounts`);
  if (before) return `${b.link.name} may go on sharing${b.link.ends_on ? ` until ${showDate(b.link.ends_on)}` : ''}.`;
  return `Connected to ${b.link.name}. ${joined ? `${n(joined)} ${joined === 1 ? 'is one' : 'are ones'} that ${joined === 1 ? 'is' : 'are'} kept here, and ${joined === 1 ? 'its' : 'their'} lines now come by themselves.` : ''}${waiting ? ` ${n(waiting)} ${waiting === 1 ? 'is' : 'are'} waiting for you to say which bank account ${waiting === 1 ? 'it is' : 'they are'}.` : ''}`.replace(/\s+/g, ' ').trim();
}

/** Says which bank account here an account at the bank is, and from which day its lines are wanted. Or that it isn't kept here. */
export async function placeFeed(ctx: Ctx, feedId: string, to: { bankId: string; from: Day } | 'none', by?: Asker): Promise<void> {
  need(ctx, 'settings.manage');
  const f = await inTx(ctx, async (c) => {
    const f = await one<Feed>(c, `${FEEDS} and f.id = $2 for update`, [c.org.id, feedId], 'That account isn\'t here any more.');
    if (f.bank_account_id) throw new UserError('That account is already feeding a bank account here. Stop it first.');
    if (to === 'none') { await c.db.q('update bank_feeds set ignored = true where org_id = $1 and id = $2', [c.org.id, feedId]); await remind(c); return null; }
    const b = await one<BankAccount>(c, 'select * from bank_accounts where org_id = $1 and id = $2', [c.org.id, to.bankId], 'Choose a bank account.'), after = await earliest(c, b.id);
    if (f.currency !== b.currency) throw new UserError(`${f.name} is kept in ${f.currency} at the bank, and ${b.name} is in ${b.currency} here. Add an account in ${f.currency} under Settings first.`);
    if (await maybe(c, 'select 1 from bank_feeds where org_id = $1 and bank_account_id = $2', [c.org.id, b.id])) throw new UserError(`${b.name} already has lines coming from a bank.`);
    if (!isDay(to.from) || to.from > c.today) throw new UserError('Enter the day to start from, no later than today.');
    // Each day's lines come one way only. A bank words a line differently in a file, and the same line would be taken twice.
    if (after && to.from < after) throw new UserError(`The statement for ${b.name} already has lines up to ${showDate(addDays(after, -1))}. Start on ${showDate(after)} or later.`);
    await c.db.q('update bank_feeds set bank_account_id = $3, from_day = $4, ignored = false, fetched_to = null, fetched_at = null, problem = null, failing_since = null, differs_since = null where org_id = $1 and id = $2', [c.org.id, feedId, b.id, to.from]);
    const l = await linkOf(c, f.connection_id);
    await audit(c, 'bank_account', b.id, 'fed', `Lines for ${b.name} now come from ${l?.name ?? 'the bank'}, starting with ${showDate(to.from)}`);
    await remind(c);
    return { ...f, bank_account_id: b.id, from_day: to.from, fetched_to: null };
  });
  if (f) await fetchOne(ctx, f, by);
}
/** Stops an account's lines coming, and leaves the ones that came. It can be placed again, here or on another bank account. */
export async function unplaceFeed(ctx: Ctx, feedId: string): Promise<void> {
  need(ctx, 'settings.manage');
  await inTx(ctx, async (c) => {
    const f = await one<Feed>(c, `${FEEDS} and f.id = $2 for update`, [c.org.id, feedId], 'That account isn\'t here any more.');
    if (!f.bank_account_id && !f.ignored) return;
    await c.db.q('update bank_feeds set bank_account_id = null, from_day = null, ignored = false, fetched_to = null, fetched_at = null, problem = null, failing_since = null, differs_since = null where org_id = $1 and id = $2', [c.org.id, feedId]);
    if (f.bank_account_id) { const b = await one<BankAccount>(c, 'select * from bank_accounts where org_id = $1 and id = $2', [c.org.id, f.bank_account_id]); await audit(c, 'bank_account', b.id, 'unfed', `Lines for ${b.name} no longer come from the bank`); await finishTasks(asSystem(c), ['feed_failing', 'feed_differs', 'feed_gap'], f.id, 'cancelled'); }
    await remind(c);
  });
}

/** Puts lines on a statement once each, however often the bank gives them. */
async function take(c: Ctx, bankId: string, lines: TheirLine[]): Promise<number> {
  const seen = new Map<string, number>();
  let added = 0;
  for (const l of lines) {
    // A line the bank names is known by that name. One it doesn't name is known by what it says and which of its like it is that day.
    let print = `ref|${l.ref}`;
    if (!l.ref) { const key = `${l.date}|${l.description.toUpperCase()}|${l.amount}`, n = (seen.get(key) ?? 0) + 1; seen.set(key, n); print = `${key}|${n}`; }
    added += (await c.db.q('insert into bank_transactions (org_id, bank_account_id, date, description, amount, fingerprint, feed_ref) values ($1,$2,$3,$4,$5,$6,$7) on conflict do nothing returning id', [c.org.id, bankId, l.date, l.description, l.amount, print, l.ref])).length;
  }
  return added;
}
export interface Fetched { added: number; matched: number; /** Why nothing came, when the bank said no. */ problem: string | null }
/** Fetches one account's new lines and its balance, matches what it can, and keeps what the bank said when it said no. */
async function fetchOne(ctx: Ctx, f: Pick<Feed, 'id' | 'connection_id' | 'their_id' | 'currency' | 'bank_account_id' | 'from_day' | 'fetched_to'>, by?: Asker): Promise<Fetched> {
  if (!f.bank_account_id || !f.from_day) return { added: 0, matched: 0, problem: null };
  const to = ctx.today, wanted = f.fetched_to ? addDays(f.fetched_to, -AGAIN) : f.from_day, cards = (await linkOf(ctx, f.connection_id))?.service === 'stripe';
  let from = wanted < f.from_day ? f.from_day : wanted, lines: TheirLine[], gap: [Day, Day] | null = null;
  try {
    try { lines = cards ? await movementsOf(ctx, f.connection_id, from, to) : await linesOf(ctx, f.connection_id, f.their_id, f.currency, from, to, by); } catch (e) {
      // The bank won't go that far back now. It is asked for what it will give, and somebody is told which days are missing.
      const back = addDays(to, -REACH);
      if (!(e instanceof FeedTrouble) || e.kind !== 'old' || from >= back) throw e;
      gap = [from, addDays(back, -1)]; from = back;
      lines = await linesOf(ctx, f.connection_id, f.their_id, f.currency, from, to, by);
    }
    const balance = await (cards ? balanceAt(ctx, f.connection_id) : balanceOf(ctx, f.connection_id, f.their_id, by)).catch((e) => { if (e instanceof UserError) return null; throw e; });
    return await inTx(ctx, async (c) => {
      const b = await one<BankAccount>(c, 'select * from bank_accounts where org_id = $1 and id = $2', [c.org.id, f.bank_account_id]), l = await linkOf(c, f.connection_id);
      const added = await take(c, b.id, lines.filter((x) => x.date >= from && x.date <= to)), matched = added ? await autoMatch(c, b.id) : 0, total = await comesTo(c, b), differs = !!balance && balance.amount !== total;
      // A payout leaves Stripe before it reaches the bank. If the bank's line was already waiting, it can be matched now.
      if (cards && added) for (const other of await bankAccounts(c)) if (other.id !== b.id) await autoMatch(c, other.id);
      await c.db.q(`update bank_feeds set fetched_at = nb_now(), fetched_to = $3, from_day = case when $4::date is null then from_day else $4::date end, balance = coalesce($5, balance), balance_at = case when $5::bigint is null then balance_at else nb_now() end,
        problem = null, failing_since = null, differs_since = case when $6 then coalesce(differs_since, $3) else null end where org_id = $1 and id = $2`, [c.org.id, f.id, to, gap ? from : null, balance?.amount ?? null, differs]);
      if (added) { await audit(c, 'bank_account', b.id, 'fetched', `${added} line${added === 1 ? '' : 's'} came from ${l?.name ?? 'the bank'} for ${b.name}${matched ? `, and ${matched === added ? (added === 1 ? 'it was' : 'all were') : matched} matched` : ''}`); await automated(c, 'bank_fetch', 'bank_account', b.id); }
      if (gap) await raiseTask(asSystem(c), { kind: 'feed_gap', title: `Import a statement for ${b.name} from ${showDate(gap[0])} to ${showDate(gap[1])}`, detail: `${l?.name ?? 'The bank'} only gives lines from that far back in the first few minutes after somebody signs in, and that time had passed. The feed now starts on ${showDate(from)}.`, entity: 'bank_feed', entityId: f.id, role: 'finance_assistant', high: true });
      await remind(c);
      return { added, matched, problem: null };
    });
  } catch (e) {
    if (!(e instanceof UserError)) throw e;
    const gone = e instanceof FeedTrouble && e.kind === 'gone', limit = e instanceof FeedTrouble && e.kind === 'limit';
    // Being asked too often isn't a fault, and what came this morning is still right.
    await ctx.db.q('update bank_feeds set problem = $3, failing_since = case when $4 then failing_since else coalesce(failing_since, $5) end where org_id = $1 and id = $2', [ctx.org.id, f.id, e.message, limit, ctx.today]);
    if (gone) await stopped(ctx, f.connection_id, 'The bank no longer lets NewBooks read its accounts.');
    else await inTx(ctx, (c) => remind(c));
    return { added: 0, matched: 0, problem: e.message };
  }
}

/** Fetches every account that is joined to one here: all of them, or those of one bank, or one. It is what the daily round does, and what "Fetch now" does. */
export async function fetchFeeds(ctx: Ctx, only: { link?: string; bank?: string } = {}, by?: Asker): Promise<Fetched & { accounts: number }> {
  if (!ctx.system) need(ctx, 'bank.process');
  const all = await sources(ctx), out = { added: 0, matched: 0, problem: null as string | null, accounts: 0 };
  for (const b of all) {
    if (b.link.status !== 'on' || (only.link && b.link.id !== only.link)) continue;
    for (const f of b.feeds) {
      if (!f.bank_account_id || (only.bank && f.bank_account_id !== only.bank)) continue;
      // After the 90 days nothing is asked for, because asking would end the agreement for good and it can still be carried on.
      if (b.over) { out.problem ??= `The 90 days that ${b.link.name} lets its accounts be read for ended on ${showDate(b.link.ends_on!)}.`; continue; }
      const r = await fetchOne(ctx, f, by);
      out.accounts++; out.added += r.added; out.matched += r.matched; out.problem ??= r.problem;
    }
  }
  return out;
}

/** Keeps the right things on people's lists: accounts nobody has placed, a feed that has stopped working, and a balance the lines don't come to. */
export async function remind(c: Ctx): Promise<void> {
  const sys = asSystem(c), all = await sources(c), want = new Set<string>();
  const ask = async (kind: string, f: Feed, t: { title: string; detail: string; role?: 'finance_manager' | 'finance_assistant'; high?: boolean }) => { want.add(`${kind} ${f.id}`); await raiseTask(sys, { kind, entity: 'bank_feed', entityId: f.id, role: t.role ?? 'finance_manager', ...t }); };
  for (const b of all) for (const f of b.link.status === 'on' ? b.feeds : []) {
    const number = f.account_number ? `, account ${f.account_number}` : '';
    if (!f.bank_account_id && !f.ignored) await ask('place_feed', f, { title: `Say which bank account ${f.name} at ${b.link.name} is`, detail: `${b.link.name} shares ${f.name}${number}. Say which bank account here its lines belong to, or that it isn't kept here.` });
    if (!f.bank_account_id) continue;
    if (f.failing_since && daysBetween(f.failing_since, c.today) >= 3) await ask('feed_failing', f, { title: `No lines have come from ${b.link.name} for ${f.name} since ${showDate(f.failing_since)}`, detail: f.problem ?? 'The bank hasn\'t answered.', high: true });
    if (f.differs_since && daysBetween(f.differs_since, c.today) >= 3 && f.balance !== null) {
      const [bank] = await c.db.q<BankAccount>('select * from bank_accounts where org_id = $1 and id = $2', [c.org.id, f.bank_account_id]), total = await comesTo(c, bank), off = f.balance - total;
      if (off) await ask('feed_differs', f, { title: `${b.link.name} and the statement here differ by ${cash(Math.abs(off), bank.currency)} for ${bank.name}`, role: 'finance_assistant', detail: `${b.link.name} says ${cash(f.balance, bank.currency)} is in the account, and the lines here come to ${cash(total, bank.currency)}. Lines from before the feed began on ${showDate(f.from_day!)} may be missing, or the balance the account began with may be wrong.` });
    }
  }
  // Days the bank wouldn't give are filled from a statement file. That is done when the bank's balance is what the lines come to.
  for (const f of all.flatMap((b) => b.feeds)) if (!f.bank_account_id || (f.balance !== null && f.fetched_at && !f.differs_since)) await finishTasks(sys, 'feed_gap', f.id);
  for (const t of await c.db.q<{ kind: string; entity_id: string }>("select kind, entity_id from tasks where org_id = $1 and status = 'open' and kind in ('place_feed','feed_failing','feed_differs')", [c.org.id])) if (!want.has(`${t.kind} ${t.entity_id}`)) await finishTasks(sys, t.kind, t.entity_id);
}

/** Carries a bank's agreement on for another 90 days, now that somebody has said again that it may share. Some banks then want them to sign in, and this says where. */
export async function carryBankOn(ctx: Ctx, linkId: string, by?: Asker): Promise<{ state: 'done'; ends: Day | null } | { state: 'go'; to: string }> {
  need(ctx, 'settings.manage');
  const b = await bankLink(ctx, linkId);
  if (b.link.status !== 'on') throw new UserError(`${b.link.name} has to be connected again from the start.`);
  const [who] = await ctx.db.q<{ name: string; email: string }>('select name, email from users where id = $1', [ctx.userId]);
  if (!who?.email) throw new UserError(`${PROVIDER} has to be told who agreed, and you have no email address here.`);
  let r: Awaited<ReturnType<typeof carryOn>>;
  try { r = await carryOn(ctx, b.link, { id: ctx.userId!, name: who.name, email: who.email }, '/banking/feeds'); } catch (e) {
    if (e instanceof FeedTrouble && e.kind === 'gone') { await stopped(ctx, linkId, 'The bank no longer lets NewBooks read its accounts.'); throw new UserError(`${b.link.name} wouldn't carry on, so it has to be connected again from the start.`); }
    throw e;
  }
  if (r.state === 'go') return { state: 'go', to: b.link.practice && r.to.startsWith(PRACTICE) ? `/connect/practice?service=bank_feed&${new URL(r.to).searchParams}` : r.to };
  const ends = r.ends ?? addDays(ctx.today, 90);
  await inTx(ctx, async (c) => {
    await described(c, linkId, null, ends);
    await audit(c, 'connection', linkId, 'carried on', `${b.link.name} may go on sharing its accounts until ${showDate(ends)}`);
    await finishTasks(c, 'agree_again', linkId);
  });
  // Whatever happened at the bank while nothing could be asked comes now.
  for (const f of b.feeds) await fetchOne(ctx, f, by);
  return { state: 'done', ends };
}

/** Ends a bank's agreement: the provider is told to forget it, the keys are forgotten here, and nothing more comes. The lines that came stay. */
export async function stopBank(ctx: Ctx, linkId: string): Promise<{ name: string; told: boolean }> {
  need(ctx, 'settings.manage');
  const b = await bankLink(ctx, linkId), told = b.link.status === 'on' ? await forget(ctx, linkId) : false;
  await inTx(ctx, async (c) => {
    for (const f of b.feeds) await finishTasks(asSystem(c), ['place_feed', 'feed_failing', 'feed_differs', 'feed_gap'], f.id, 'cancelled');
    await c.db.q('delete from bank_feeds where org_id = $1 and connection_id = $2', [c.org.id, linkId]);
  });
  await disconnect(ctx, linkId);
  return { name: b.link.name, told };
}


// Card payments -----------------------------------------------------------------------------------
// Stripe's balance is kept as a bank account of its own. Each card payment, fee and payout is a line on its statement, so the matching
// that every statement gets pays the customers' invoices, a rule sends the fees to bank charges, and a payout is a transfer to the bank.

export interface CardLink { link: Link; feed: Feed | null; /** The account here that stands for the balance at Stripe. */ bank: BankAccount | null }
/** Why Stripe can't be connected from this server, for whoever is looking. Null when it can. */
export const cardsClosed = (ctx: Ctx): string | null => missing('stripe', ctx.org);
export async function cardLink(ctx: Ctx): Promise<CardLink | null> {
  const [link] = await links(ctx, 'stripe');
  if (!link) return null;
  const feed = await maybe<Feed>(ctx, `${FEEDS} and f.connection_id = $2`, [ctx.org.id, link.id]), bank = feed?.bank_account_id ? await maybe<BankAccount>(ctx, 'select * from bank_accounts where org_id = $1 and id = $2', [ctx.org.id, feed.bank_account_id]) : null;
  return { link, feed, bank };
}
const BALANCE = 'Stripe balance';
/** Whether a bank account here stands for the balance at Stripe. It stays in the books after Stripe is stopped, and is never one that a bank's lines belong to. */
export const isCardBalance = (b: Pick<BankAccount, 'name'>): boolean => b.name === BALANCE;
/**
 * Connects Stripe with a key that somebody made there. Only a key that is restricted is taken, because NewBooks only reads and a key
 * that can do anything is too much to keep. The key is tried before anything is kept.
 */
export async function connectCards(ctx: Ctx, o: { key: string; /** The bank account that Stripe pays out to. */ payoutsTo: string | null; /** The first day to bring in. */ from: Day }): Promise<string> {
  need(ctx, 'settings.manage');
  const why = cardsClosed(ctx), key = o.key.trim(), practice = practises(ctx.org);
  if (why) throw new UserError(why);
  if (/^sk_/.test(key)) throw new UserError('That is a secret key, which can do anything in your Stripe account. NewBooks only reads, so make a restricted key there with read access and nothing more. It starts rk_.');
  if (/^pk_/.test(key)) throw new UserError('That is a publishable key, which can\'t read anything. Make a restricted key in Stripe. It starts rk_.');
  if (!/^rk_(live|test)_[A-Za-z0-9]{8,}$/.test(key)) throw new UserError('Paste the restricted key that Stripe gave you. It starts rk_live_.');
  if (!isDay(o.from) || o.from > ctx.today) throw new UserError('Enter the first day to bring in, no later than today.');
  if ((await links(ctx, 'stripe')).some((l) => l.status === 'on')) throw new UserError('Stripe is already connected. Stop it first to use another key.');
  const to = o.payoutsTo ? (await bankAccounts(ctx)).find((b) => b.id === o.payoutsTo && b.name !== BALANCE) : null;
  if (o.payoutsTo && !to) throw new UserError('Choose the bank account that Stripe pays out to.');
  await tryKey(ctx, key, practice);
  const link = await connectWith(ctx, 'stripe', { name: /^rk_test_/.test(key) && !practice ? 'Stripe, in test mode' : 'Stripe', keys: { key } });
  const feed = await inTx(ctx, async (c) => {
    // The same account as last time, if Stripe was connected before, so that its statement carries on.
    const had = (await bankAccounts(c)).find((b) => b.name === BALANCE), bank = had?.id ?? await saveBank(c, null, { name: BALANCE, sortCode: '', accountNumber: '' }), after = await earliest(c, bank), from = after && after > o.from ? after : o.from;
    await c.db.q('delete from bank_feeds where org_id = $1 and (bank_account_id = $2 or connection_id = $3)', [c.org.id, bank, link.id]);
    const [f] = await c.db.q<Feed>("insert into bank_feeds (org_id, connection_id, their_id, name, kind, currency, bank_account_id, from_day) values ($1,$2,'gbp',$3,'PAYMENT_PROVIDER','GBP',$4,$5) returning *", [c.org.id, link.id, BALANCE, bank, from]);
    // Fees go to bank charges without anybody saying so each time, and a payout is a move to the bank account it is paid into.
    const [charges] = await c.db.q<{ id: string }>("select id from accounts where org_id = $1 and code = '7500' and active", [c.org.id]);
    await c.db.q('delete from bank_rules where org_id = $1 and contains in ($2, $3)', [c.org.id, FEE, PAYOUT]);
    if (charges) await c.db.q('insert into bank_rules (org_id, contains, account_id) values ($1,$2,$3)', [c.org.id, FEE, charges.id]);
    if (to) await c.db.q('insert into bank_rules (org_id, contains, account_id) values ($1,$2,$3)', [c.org.id, PAYOUT, to.account_id]);
    await audit(c, 'bank_account', bank, 'fed', `Card payments, fees and payouts now come from Stripe, starting with ${showDate(from)}${to ? `. Payouts go to ${to.name}` : ''}`);
    return f;
  });
  const r = await fetchOne(ctx, feed);
  return `Connected to Stripe. ${r.problem ?? (r.added ? `${r.added} line${r.added === 1 ? '' : 's'} came, and ${r.matched === r.added ? (r.added === 1 ? 'it was' : 'all were') : r.matched} matched.` : 'Nothing has happened there since that day.')}`;
}
/** Forgets the key, and nothing more comes. What came stays. The key itself can only be deleted at Stripe. */
export async function stopCards(ctx: Ctx): Promise<void> {
  need(ctx, 'settings.manage');
  const c0 = await cardLink(ctx);
  if (!c0) throw new UserError('Stripe isn\'t connected.');
  if (c0.feed) await inTx(ctx, async (c) => { await finishTasks(asSystem(c), ['feed_failing', 'feed_differs', 'feed_gap'], c0.feed!.id, 'cancelled'); await c.db.q('delete from bank_feeds where org_id = $1 and id = $2', [c.org.id, c0.feed!.id]); });
  await disconnect(ctx, c0.link.id);
}
