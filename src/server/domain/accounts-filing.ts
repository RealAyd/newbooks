import { type Ctx, type Org, UserError, asSystem, inTx, need } from '../context';
import { audit, finishTasks, maybe, one, raiseTask } from '../core';
import type { Db } from '../db/client';
import { type Fault, type Status, type Taken, TEST_PACKAGE, accountsForm, emailFits, fileAccounts, knows, nameFor, newSubmission, statusOf } from '../connect/companies-house';
import { type Link, connectWith, linkTo } from '../connect/links';
import { Outside } from '../connect/reach';
import { isTest, missing, practises } from '../connect/services';
import { systemCtx } from '../org';
import { company } from './company';
import { document, rowOf, years } from './yearly';
import { type Day, moment, showDate } from '@/lib/dates';

// Getting approved accounts to Companies House. They go once, with the company's own authentication code, which stands for its signature
// and is never kept. Companies House takes them or refuses them at the door, examines what it took, and is asked until it says which.

export interface Filed {
  id: string; entity_id: string; title: string; status: 'sending' | 'unknown' | 'waiting' | 'accepted' | 'refused'; practice: boolean; test: boolean; /** They were filed another way, and that is only recorded here. */ elsewhere: boolean;
  /** The number Companies House knows this filing by. */ reference: string | null;
  answer: { /** When Companies House received them, which is the time that counts. */ at?: string | null; rejects?: Status['rejects']; comment?: string | null; faults?: Fault[]; byHand?: boolean; /** Companies House has set them aside until it hears more. */ parked?: boolean };
  problem: string | null; follow: { /** The number of the message that carried them. */ transaction: string | null; link: string | null; asked?: string | null };
  said: { number?: string; from?: Day; to?: Day; signed?: Day }; sent_at: string; answered_at: string | null; by: string | null;
}
const FILED = 'select f.id, f.entity_id, f.title, f.status, f.practice, f.test, f.elsewhere, f.reference, f.answer, f.problem, f.follow, f.said, f.sent_at, f.answered_at, u.name as by from filings f left join users u on u.id = f.sent_by where f.org_id = $1 and f.kind = \'accounts\'';
const filed = (ctx: Ctx, id: string): Promise<Filed> => one<Filed>(ctx, `${FILED} and f.id = $2`, [ctx.org.id, id], 'That was not found.');
const titleOf = (to: Day): string => `accounts to ${showDate(to)}`;
/** No answer came back, or not one that settles it. */
export const isLost = (f: Pick<Filed, 'status' | 'sent_at'>): boolean => f.status === 'unknown' || (f.status === 'sending' && moment().getTime() - Date.parse(f.sent_at) > 180_000);

/** Why accounts can't be sent to Companies House from this server, for whoever is looking. Null when they can. */
export const houseClosed = (ctx: Ctx): string | null => missing('companies_house', ctx.org);

export interface AccountsSent {
  /** Every time they were sent, oldest first. */ all: Filed[]; /** The one that counts: the last that wasn't refused. */ last: Filed | null;
  closed: string | null; /** The presenter's ID and code that are kept, if any. */ link: Link | null; /** Nobody is asked for anything, because it all goes to a practice copy. */ practice: boolean;
}
export async function accountsSent(ctx: Ctx, id: string): Promise<AccountsSent> {
  const [all, link] = await Promise.all([ctx.db.q<Filed>(`${FILED} and f.entity_id = $2 order by f.sent_at, f.id`, [ctx.org.id, id]), linkTo(ctx, 'companies_house')]);
  return { all, last: all.findLast((f) => f.status !== 'refused') ?? null, closed: houseClosed(ctx), link, practice: practises(ctx.org) };
}

/** Which accounts Companies House has, and which it is still examining or hasn't answered about, for a list of years. */
export async function housed(ctx: Ctx): Promise<Map<string, 'filed' | 'with'>> {
  const all = await ctx.db.q<{ entity_id: string; status: Filed['status'] }>("select entity_id, status from filings where org_id = $1 and kind = 'accounts' and status <> 'refused'", [ctx.org.id]);
  return new Map(all.map((f) => [f.entity_id, f.status === 'accepted' ? 'filed' : 'with']));
}

/** Keeps the presenter's ID and code that Companies House gave, sealed, once Companies House has said that it knows them. */
export async function connectHouse(ctx: Ctx, x: { presenter: string; code: string; email: string }): Promise<Link> {
  need(ctx, 'tax.file');
  const closed = houseClosed(ctx);
  if (closed) throw new UserError(closed);
  const user = x.presenter.replace(/\s/g, ''), password = x.code.trim(), email = x.email.trim();
  if (!user || !password || user.length > 40 || password.length > 40) throw new UserError('Enter the presenter ID and the presenter authentication code that Companies House gave you.');
  if (email && !emailFits(email)) throw new UserError('Companies House only takes an email address made of letters, digits, full stops, hyphens and underscores. Give another, or leave it out.');
  if (!(await knows(ctx, { user, password }, practises(ctx.org)))) throw new UserError('Companies House doesn\'t know that presenter ID and code. Check them against what it sent you. Nothing was kept.');
  return connectWith(ctx, 'companies_house', { keys: { user, password }, settings: { email: email || null } });
}

const sentAlready = (f: Filed): string => (f.elsewhere ? 'These accounts are recorded as filed another way.' : f.status === 'accepted' ? 'Companies House already has these accounts.'
  : isLost(f) ? 'These accounts were sent and it isn\'t known whether Companies House has them. Find that out before they go again.' : 'These accounts have been sent, and Companies House hasn\'t finished examining them.');
/** What Companies House's numbers mean when it turns something away at the door, where its own words would not help. */
const DOOR: Record<number, string> = {
  502: 'Companies House doesn\'t know the presenter ID and code that are kept here. Connect to Companies House again with the right ones, then send the accounts.',
  503: 'Companies House turned the message away because a later one from the same presenter had already arrived. Nothing is wrong with the accounts, so send them again.',
  504: 'Companies House turned the message away because too much had been sent to it in a short time. Nothing is wrong with the accounts, so send them again later.',
};
const sentence = (s: string): string => s.replace(/([^.!?])$/, '$1.');

type Heard = { state: 'taken'; at: string | null; transaction: string } | { state: 'refused'; faults: Fault[]; transaction: string } | { state: 'lost'; problem: string } | { state: 'never'; problem: string } | { state: 'status'; status: Status | null };
/** Keeps what was learnt about a filing, and puts it on somebody's list when it needs them. */
async function keep(ctx: Ctx, id: string, h: Heard): Promise<void> {
  await inTx(ctx, async (c) => {
    const f = await maybe<Filed>(c, `${FILED} and f.id = $2 and f.status in ('sending','unknown','waiting') for update of f`, [c.org.id, id]);
    if (!f) return;
    let status: Filed['status'] = f.status, problem: string | null = null, answer = f.answer, follow = { ...f.follow, ...(h.state === 'status' ? { asked: moment().toISOString() } : {}) };
    if (h.state === 'taken') { status = 'waiting'; answer = { at: h.at }; follow = { ...follow, transaction: h.transaction }; }
    else if (h.state === 'lost') { status = 'unknown'; problem = h.problem; }
    else if (h.state === 'never') { status = 'refused'; problem = h.problem; }
    else if (h.state === 'refused') {
      const known = h.faults.length === 1 && DOOR[h.faults[0].number ?? 0];
      status = 'refused'; answer = { faults: h.faults }; follow = { ...follow, transaction: h.transaction };
      problem = known || `Companies House turned them away at the door, so it never received them. ${h.faults.slice(0, 3).map((x) => `${sentence(x.text || 'It gave no reason.')}${x.number ? ` (${x.number})` : ''}`).join(' ')}`;
      // The keys that are kept have stopped working, which whoever looks at the connections should see as well.
      if (h.faults.some((x) => x.number === 502) && f.follow.link) await c.db.q("update connections set problem = $3 where org_id = $1 and id = $2 and status = 'on'", [c.org.id, f.follow.link, 'Companies House no longer knows the presenter ID and code that are kept here. Disconnect, then connect again with the right ones.']);
    } else if (!h.status) {
      // It has nothing with that number. Either they never arrived, or it finished with them more than 90 days ago.
      if (f.status === 'waiting') { status = 'unknown'; problem = 'Companies House no longer says what became of these accounts. Look the company up on its register to see whether they are there, then say here.'; }
      else { status = 'refused'; problem = 'They never reached Companies House, so they can be sent again.'; }
    } else if (h.status.code === 'ACCEPT') { status = 'accepted'; answer = { ...answer, parked: false, rejects: h.status.rejects, comment: h.status.comment }; }
    else if (h.status.code === 'REJECT') {
      const why = h.status.rejects.map((r) => sentence(r.text)).filter((t) => t.length > 1);
      status = 'refused'; answer = { ...answer, parked: false, rejects: h.status.rejects, comment: h.status.comment };
      problem = `Companies House rejected them. ${why.length ? why.slice(0, 4).join(' ') : sentence(h.status.comment ?? 'It gave no reason.')}`;
    } else if (h.status.code === 'INTERNAL_FAILURE') { status = 'unknown'; answer = { ...answer, parked: false }; problem = `Companies House couldn't finish examining these accounts because of a fault of its own. Ring Companies House with submission number ${f.reference}, then say here whether it has them.`; }
    else {
      status = 'waiting'; answer = { ...answer, parked: h.status.code === 'PARKED' };
      problem = h.status.code === 'PARKED' ? `Companies House has set these accounts aside until it hears from whoever sent them. Ring Companies House with submission number ${f.reference}.` : null;
    }
    const was = `${f.status} ${f.problem ?? ''}`, now = `${status} ${problem ?? ''}`;
    await c.db.q("update filings set status = $3::text, problem = $4, answer = $5, follow = $6, answered_at = case when $3::text in ('accepted','refused') then nb_now() end where org_id = $1 and id = $2", [c.org.id, id, status, problem, JSON.stringify(answer), JSON.stringify(follow)]);
    if (was === now) return;
    if (status === 'waiting' && f.status !== 'waiting') await audit(c, 'filing', id, 'received', `Companies House received the ${f.title}${f.practice ? ' (the practice copy)' : f.test ? ' (its test service)' : ''}`, { submission: f.reference });
    else if (status === 'accepted') await audit(c, 'filing', id, 'accepted', `Companies House accepted the ${f.title}`, { submission: f.reference });
    else if (status === 'refused') await audit(c, 'filing', id, 'refused', h.state === 'never' || (h.state === 'status' && !h.status) ? `The ${f.title} never reached Companies House` : h.state === 'refused' ? `Companies House turned the ${f.title} away` : `Companies House rejected the ${f.title}`);
    else if (status === 'unknown') await audit(c, 'filing', id, 'unanswered', `It isn't known whether Companies House has the ${f.title}`);
    else if (answer.parked && !f.answer.parked) await audit(c, 'filing', id, 'set aside', `Companies House set the ${f.title} aside until it hears more`);
    await remind(c, f.entity_id);
  });
}

/** Keeps one task open for approved accounts until Companies House has them, and says on it what stands in the way. */
export async function remind(c: Ctx, id: string): Promise<void> {
  const sys = asSystem(c), row = await maybe<{ ends_on: Day; status: string }>(c, 'select ends_on, status from yearly_accounts where org_id = $1 and id = $2', [c.org.id, id]), due = (await years(c)).find((y) => y.accounts?.id === id)?.due.accounts;
  const all = await c.db.q<Filed>(`${FILED} and f.entity_id = $2 order by f.sent_at, f.id`, [c.org.id, id]), last = all.findLast((f) => f.status !== 'refused'), no = all.at(-1)?.status === 'refused' ? all.at(-1)! : null;
  const parked = last?.status === 'waiting' && !!last.answer.parked;
  if (!row || row.status !== 'approved' || last?.status === 'accepted' || (last && !isLost(last) && !parked)) return void await finishTasks(sys, 'send_accounts', id);
  const to = showDate(row.ends_on), task = { entity: 'yearly_accounts', entityId: id, role: 'finance_manager' as const, kind: 'send_accounts', ...(due ? { due } : {}) };
  if (last && parked) await raiseTask(sys, { ...task, title: `Find out what Companies House needs for the accounts to ${to}`, detail: last.problem ?? '', high: true });
  else if (last) await raiseTask(sys, { ...task, title: `Find out whether Companies House has the accounts to ${to}`, detail: last.problem ?? 'No answer came back when they were sent.', high: true });
  else if (no) await raiseTask(sys, { ...task, title: `Send the accounts to ${to} to Companies House again`, detail: no.problem ?? 'Companies House didn\'t take them.', high: true });
  else await raiseTask(sys, { ...task, title: `Send the accounts to ${to} to Companies House`, detail: `The directors have approved them.${due ? ` Companies House needs them by ${showDate(due)}, and charges a penalty when they are late.` : ''}` });
}

/** Asks Companies House what became of filings it hasn't settled. One that was asked about lately is left alone unless somebody is waiting. */
async function ask(ctx: Ctx, list: Filed[], now: boolean): Promise<void> {
  for (const f of list) {
    if (!f.follow.link || !f.reference || f.elsewhere || (f.status === 'sending' && !isLost(f))) continue;
    if (!now && f.follow.asked && moment().getTime() - Date.parse(f.follow.asked) < 30 * 60_000) continue;
    await keep(ctx, f.id, { state: 'status', status: await statusOf(ctx, f.follow.link, f.reference, { practice: f.practice }) });
  }
}
const open = (ctx: Ctx, entity: string | null): Promise<Filed[]> => ctx.db.q<Filed>(`${FILED} and f.status in ('sending','unknown','waiting') and not f.elsewhere and ($2::uuid is null or f.entity_id = $2) order by f.sent_at, f.id`, [ctx.org.id, entity]);
/** Asks about everything that is open, for the daily round and the clock behind the pages. */
export const tendAccounts = async (ctx: Ctx): Promise<void> => ask(ctx, await open(ctx, null), false);
export async function tendAllAccounts(d: Db): Promise<void> {
  for (const o of await d.q<Org>("select * from organisations o where exists (select 1 from filings f where f.org_id = o.id and f.kind = 'accounts' and f.status in ('sending','unknown','waiting') and not f.elsewhere) order by o.created_at, o.id")) {
    try { await tendAccounts(systemCtx(d, o)); } catch (e) { if (!(e instanceof UserError)) console.error(`Asking Companies House about accounts failed for organisation ${o.id}`, e); }
  }
}
/** Somebody wants to know now. */
export async function askHouse(ctx: Ctx, id: string): Promise<AccountsSent> {
  need(ctx, 'tax.file');
  await ask(ctx, await open(ctx, id), true);
  return accountsSent(ctx, id);
}

/**
 * Sends approved accounts to Companies House with the company's authentication code, which is used once and never kept. They go once:
 * when no answer comes back, Companies House is asked what it has before anything is sent again.
 */
export async function sendAccounts(ctx: Ctx, id: string, o: { code: string; /** How many seconds to wait here for Companies House to finish. */ wait?: number }): Promise<Filed> {
  need(ctx, 'tax.file');
  const closed = houseClosed(ctx);
  if (closed) throw new UserError(closed);
  const practice = practises(ctx.org), code = practice ? 'PRACT1' : o.code.replace(/\s/g, '').toUpperCase();
  if (!/^[A-Z0-9]{6}$/.test(code)) throw new UserError('Enter the company\'s authentication code: the six letters and digits that Companies House sent to its registered office.');
  let link = await linkTo(ctx, 'companies_house');
  // A practice copy takes anybody, so nobody is asked who they are.
  if (!link && practice) link = await connectWith(ctx, 'companies_house', { keys: { user: 'practice', password: 'practice' } });
  if (!link || link.status !== 'on') throw new UserError('Connect to Companies House first, with the presenter ID and code it gave you.');
  await ask(ctx, await open(ctx, id), true);
  const who = await company(ctx), test = !practice && isTest('companies_house');
  const sent = await inTx(ctx, async (c) => {
    await one(c, 'select id from yearly_accounts where org_id = $1 and id = $2 for update', [c.org.id, id], 'Those accounts aren\'t here any more.');
    const row = await rowOf(c, id), [had] = await c.db.q<Filed>(`${FILED} and f.entity_id = $2 and f.status <> 'refused' order by f.sent_at desc, f.id limit 1`, [c.org.id, id]);
    if (row.status !== 'approved' || !row.approved_on) throw new UserError('The directors have to approve the accounts before they can be sent.');
    if (had) throw new UserError(sentAlready(had));
    if (!who.number) throw new UserError('Enter the company number in Settings first.');
    if (nameFor(who.name).length < 3) throw new UserError('Companies House can\'t take the company\'s name as it is written in Settings. Write it there as it is on the register.');
    // A presenter may use a number once, and one presenter can file for several organisations here, so every filing on this server is looked at.
    let submission = '';
    do submission = newSubmission(); while ((await c.db.q("select 1 from filings where kind = 'accounts' and reference = $1 limit 1", [submission])).length);
    const page = (await document(c, id, 'public')).html, x = { company: { number: who.number, name: who.name }, submission, signed: row.approved_on, accounts: page }, title = titleOf(row.ends_on);
    // What is kept is what goes, with the company's code struck out.
    const [f] = await c.db.q<{ id: string }>("insert into filings (org_id, kind, entity_id, title, practice, test, status, body, reference, follow, sent_by, said) values ($1,'accounts',$2,$3,$4,$5,'sending',$6,$7,$8,$9,$10) returning id",
      [c.org.id, id, title, practice, test, accountsForm({ ...x, code: '******', package: practice || test ? TEST_PACKAGE : process.env.COMPANIES_HOUSE_PACKAGE ?? '' }).text, submission, JSON.stringify({ transaction: null, link: link.id }), c.userId, JSON.stringify({ number: who.number, from: row.starts_on, to: row.ends_on, signed: row.approved_on })]);
    await audit(c, 'filing', f.id, 'sent', `${title[0].toUpperCase()}${title.slice(1)} sent to Companies House${practice ? ' (the practice copy)' : test ? ' (its test service)' : ''}`, { submission });
    await finishTasks(c, 'send_accounts', id);
    return { id: f.id, x };
  });
  let h: Heard;
  try { h = await fileAccounts(ctx, link.id, { ...sent.x, code }, { practice, email: link.settings.email }) satisfies Taken; } catch (e) {
    // Only what certainly never left can go again. A fault nobody foresaw is treated like a lost answer.
    if (e instanceof UserError) h = e instanceof Outside && e.unknown ? { state: 'lost', problem: e.message } : { state: 'never', problem: e.message };
    else { console.error(`Filing ${sent.id} went wrong while it was being sent`, e); h = { state: 'lost', problem: 'Something went wrong here while these were being sent, so it isn\'t known whether Companies House has them.' }; }
  }
  await keep(ctx, sent.id, h);
  // Companies House examines what it took afterwards, which can take days. It is asked a few times now in case it is quick.
  const until = Date.now() + (o.wait ?? 10) * 1000;
  for (let n = 0; h.state !== 'refused' && h.state !== 'never'; n++) {
    const f = await filed(ctx, sent.id);
    if (f.status === 'accepted' || f.status === 'refused') break;
    try { await ask(ctx, [f], true); } catch (e) { if (!(e instanceof UserError)) throw e; break; }
    if (Date.now() + 2000 > until) break;
    await new Promise((done) => setTimeout(done, practice ? 20 : 2000));
  }
  return filed(ctx, sent.id);
}

/** Records that the accounts reached Companies House another way, so that nobody is asked to send them. */
export async function accountsElsewhere(ctx: Ctx, id: string): Promise<void> {
  need(ctx, 'tax.file');
  await inTx(ctx, async (c) => {
    await one(c, 'select id from yearly_accounts where org_id = $1 and id = $2 for update', [c.org.id, id], 'Those accounts aren\'t here any more.');
    const row = await rowOf(c, id), [had] = await c.db.q<Filed>(`${FILED} and f.entity_id = $2 and f.status <> 'refused' order by f.sent_at desc, f.id limit 1`, [c.org.id, id]);
    if (row.status !== 'approved') throw new UserError('The directors have to approve the accounts first.');
    if (had) throw new UserError(sentAlready(had));
    const title = titleOf(row.ends_on), [f] = await c.db.q<{ id: string }>("insert into filings (org_id, kind, entity_id, title, practice, test, status, body, follow, sent_by, answered_at, elsewhere, said) values ($1,'accounts',$2,$3,false,false,'accepted','',$4,$5,nb_now(),true,$6) returning id",
      [c.org.id, id, title, JSON.stringify({ transaction: null, link: null }), c.userId, JSON.stringify({ from: row.starts_on, to: row.ends_on })]);
    await audit(c, 'filing', f.id, 'sent', `Recorded that the ${title} were filed at Companies House another way`);
    await finishTasks(c, 'send_accounts', id);
  });
}
/** Somebody has found out from Companies House itself whether it has the accounts. */
export async function sayHouseHas(ctx: Ctx, id: string, has: boolean): Promise<void> {
  need(ctx, 'tax.file');
  const f = await filed(ctx, id);
  if (!isLost(f)) throw new UserError(f.status === 'sending' ? 'These are being sent now. Give it a few minutes.' : f.status === 'waiting' ? 'Companies House has these and hasn\'t finished examining them.' : 'Companies House has answered about these.');
  await inTx(ctx, async (c) => {
    const done = await c.db.q("update filings set status = $3::text, problem = $4, answer = answer || '{\"byHand\": true}', answered_at = nb_now() where org_id = $1 and id = $2 and status in ('unknown','sending') returning id", [c.org.id, id, has ? 'accepted' : 'refused', has ? null : 'Companies House doesn\'t have them, so they can be sent again.']);
    if (!done.length) throw new UserError('Companies House has answered about these.');
    await audit(c, 'filing', id, has ? 'accepted' : 'refused', `Recorded that Companies House ${has ? 'has' : 'doesn\'t have'} the ${f.title}, after asking`);
    await remind(c, f.entity_id);
  });
}
