import { type Ctx, UserError, asSystem, inTx, need } from '../context';
import { audit, finishTasks, maybe, one, raiseTask } from '../core';
import { newTransaction } from '../connect/engine';
import { isTest, missing, practises, standIn } from '../connect/services';
import { CT_CLASS, boxesOf, ctKeys } from '../filing/ct600';
import { LOANS_FROM } from '../filing/rates';
import { CT_DICTIONARY } from '../filing/workings';
import { document as accountsDocument } from './yearly';
import { computation, returnRow, returnToSend } from './ct-return';
import { ONLINE, type Online, chase, findLost, isLost, online, sendOnline, signInFor } from './online';
import { toCsv } from '@/lib/csv';
import { type Day, longDate, showDate } from '@/lib/dates';
import { sum } from '@/lib/money';
import { zip } from '@/lib/zip';

// Getting a company tax return to HMRC. It goes once somebody has declared it, with the sender's own HMRC sign-in, and is followed until
// HMRC answers. The form, its computation and the accounts can also be taken away to be filed with other software.

/** Why a return can't be sent to HMRC from this server, for whoever is looking at it. Null when it can. */
export function ctClosed(ctx: Ctx): string | null {
  if (practises(ctx.org)) return null;
  // Tests send to a stand-in on their own computer, which is the only other place a return can go for now.
  if (!CT_DICTIONARY && !standIn()) return 'NewBooks can\'t send a real company tax return yet. The computation that goes with it has to use tags from a list that HMRC publishes, and its tags haven\'t been checked against that list. You can finish the return here, take a copy of it with its accounts, and file it with other software.';
  return missing('hmrc_ct', ctx.org);
}
const titleOf = (to: Day): string => `company tax return to ${showDate(to)}`;
// This file and online.ts use each other, so nothing of that one's is read until a function runs.
const filed = (): string => `${ONLINE} where f.org_id = $1 and f.kind = 'ct' and f.entity_id = $2`;

export interface ReturnSent {
  /** Every time it was sent, oldest first. */ all: Online[]; /** The one that counts: the last that HMRC hasn't refused. */ last: Online | null;
  closed: string | null; /** Why it can't go yet, though it could from here. */ wait: string | null;
}
/** What has been sent to HMRC for a return, and whether it can be sent now. */
export async function returnSent(ctx: Ctx, id: string): Promise<ReturnSent> {
  const [all, row] = await Promise.all([ctx.db.q<Online>(`${filed()} order by f.sent_at, f.id`, [ctx.org.id, id]), returnRow(ctx, id)]);
  return { all, last: all.findLast((f) => f.status !== 'refused') ?? null, closed: ctClosed(ctx), wait: waits(ctx, row.kept) };
}
/** Which returns HMRC has, and which have gone and aren't answered yet, for a list of years. */
export async function returnsGone(ctx: Ctx): Promise<Map<string, 'has' | 'with'>> {
  const all = await ctx.db.q<{ entity_id: string; status: Online['status'] }>("select entity_id, status from filings where org_id = $1 and kind = 'ct' and status <> 'refused'", [ctx.org.id]);
  return new Map(all.map((f) => [f.entity_id, f.status === 'accepted' ? 'has' : 'with']));
}
/** HMRC's own service only learns the higher rate of tax on loans on that day, and refuses a return that uses it before then. */
const waits = (ctx: Ctx, w: { loans: { lent: { owed: number; early: number }[] } } | null): string | null =>
  (w && ctx.today < LOANS_FROM && sum(w.loans.lent, (l) => l.owed - l.early) > 0 ? `HMRC's service can't take the new rate of tax on loans made since 6 April 2026 until ${longDate(LOANS_FROM)}. This return can be sent from that day.` : null);
const sentAlready = (f: Online): string => (f.elsewhere ? 'This return is recorded as sent with other software.' : f.status === 'accepted' ? 'HMRC already has this return.'
  : isLost(f) ? 'This return was sent and it isn\'t known whether HMRC has it. Find that out before it goes again.' : 'This return has been sent, and HMRC hasn\'t answered yet.');

/**
 * Sends a declared return to HMRC with the sender's own sign-in, which is used once and never kept. It goes once: when no answer comes
 * back, HMRC is asked what it has before anything is sent again.
 */
export async function sendReturn(ctx: Ctx, id: string, o: { user: string; password: string; /** How many seconds to wait here for HMRC's answer. */ wait?: number }): Promise<Online> {
  need(ctx, 'tax.file');
  const closed = ctClosed(ctx);
  if (closed) throw new UserError(closed);
  const signIn = signInFor(ctx, o);
  await findLost(ctx, signIn, 'ct');
  const sent = await inTx(ctx, async (c) => {
    await one(c, 'select id from tax_returns where org_id = $1 and id = $2 for update', [c.org.id, id], 'That tax return isn\'t here any more.');
    const row = await returnRow(c, id), had = (await c.db.q<Online>(`${filed()} and f.status <> 'refused' order by f.sent_at desc, f.id limit 1`, [c.org.id, id]))[0];
    if (row.status !== 'final' || !row.kept) throw new UserError('Somebody at the company has to declare the return before it can be sent.');
    if (had) throw new UserError(sentAlready(had));
    const wait = waits(c, row.kept);
    if (wait) throw new UserError(wait);
    const s = await returnToSend(c, id, c.role === 'practice_accountant' ? 'Agent' : 'Company'), practice = practises(c.org), test = !practice && isTest('hmrc_ct'), title = titleOf(row.ends_on);
    const [f] = await c.db.q<{ id: string }>(`insert into filings (org_id, kind, entity_id, title, practice, test, status, body, reference, follow, sent_by, said) values ($1,'ct',$2,$3,$4,$5,'sending',$6,$7,$8,$9,$10) returning id`,
      [c.org.id, id, title, practice, test, s.marked.xml, s.marked.shown, JSON.stringify({ cls: CT_CLASS, transaction: newTransaction(), correlation: null, url: null, after: null }), c.userId, JSON.stringify({ utr: s.utr, from: row.starts_on, to: row.ends_on, payable: row.kept.payable })]);
    await audit(c, 'filing', f.id, 'sent', `${title[0].toUpperCase()}${title.slice(1)} sent to HMRC${practice ? ' (the practice copy)' : test ? ' (its test service)' : ''}`);
    await finishTasks(c, 'send_return', id);
    return { id: f.id, utr: s.utr };
  });
  await sendOnline(ctx, sent.id, ctKeys(sent.utr), signIn);
  await chase(ctx, [sent.id], o.wait ?? 20);
  return online(ctx, sent.id);
}

/** Records that a return went to HMRC from other software, so that nobody is asked to send it. */
export async function returnElsewhere(ctx: Ctx, id: string): Promise<void> {
  need(ctx, 'tax.file');
  await inTx(ctx, async (c) => {
    await one(c, 'select id from tax_returns where org_id = $1 and id = $2 for update', [c.org.id, id], 'That tax return isn\'t here any more.');
    const row = await returnRow(c, id), had = (await c.db.q<Online>(`${filed()} and f.status <> 'refused' order by f.sent_at desc, f.id limit 1`, [c.org.id, id]))[0];
    if (row.status !== 'final' && row.answers.outside === null) throw new UserError('Finish the return first, or say that it is made with other software.');
    if (had) throw new UserError(sentAlready(had));
    const title = titleOf(row.ends_on), [f] = await c.db.q<{ id: string }>(`insert into filings (org_id, kind, entity_id, title, practice, test, status, body, follow, sent_by, answered_at, elsewhere, said) values ($1,'ct',$2,$3,false,false,'accepted','',$4,$5,nb_now(),true,$6) returning id`,
      [c.org.id, id, title, JSON.stringify({ cls: CT_CLASS, transaction: newTransaction(), correlation: null, url: null, after: null }), c.userId, JSON.stringify({ from: row.starts_on, to: row.ends_on })]);
    await audit(c, 'filing', f.id, 'sent', `Recorded that the ${title} went to HMRC from other software`);
    await finishTasks(c, 'send_return', id);
  });
}
/** What else happens once HMRC has answered. A refusal goes back on somebody's list straight away. */
export async function ctAnswered(c: Ctx, f: Online): Promise<void> {
  if (f.status !== 'refused') return;
  const r = await maybe<{ ends_on: Day }>(c, 'select ends_on from tax_returns where org_id = $1 and id = $2', [c.org.id, f.entity_id]);
  if (r) await raiseTask(asSystem(c), { kind: 'send_return', title: `Send the tax return to ${showDate(r.ends_on)} again`, detail: f.problem ?? 'HMRC didn\'t take it.', entity: 'tax_return', entityId: f.entity_id, role: 'finance_manager', high: true });
}

/** A declared return with its computation and the accounts, to keep or to file with other software. */
export async function returnFiles(ctx: Ctx, id: string): Promise<{ name: string; data: Buffer }> {
  const row = await returnRow(ctx, id), [{ form }] = await ctx.db.q<{ form: string | null }>('select form from tax_returns where org_id = $1 and id = $2', [ctx.org.id, id]);
  if (row.status !== 'final' || !form) throw new UserError('Somebody at the company has to declare the return first.');
  const [comp, accounts] = await Promise.all([computation(ctx, id), accountsDocument(ctx, row.accounts_id, 'members')]), to = row.ends_on;
  const about = [`Company tax return for ${ctx.org.name}, ${longDate(row.starts_on)} to ${longDate(to)}`, '', `Declared by ${row.declared_by}, ${row.declared_as}.`, '',
    `ct600-boxes-${to}.csv has every box of form CT600 that is filled in, with HMRC's number for it.`, `accounts-${accounts.row.ends_on}.html is the accounts the directors approved, tagged the way HMRC and Companies House read them (iXBRL).`,
    `computation-${to}.html shows how the figures were worked out from the accounts.${CT_DICTIONARY ? '' : ' Its tags have not been checked against HMRC\'s list, so it is for reading. Software that files a return has to make its own.'}`].join('\r\n');
  return { name: `tax-return-${to}.zip`, data: zip([{ name: 'read-me.txt', data: about }, { name: `ct600-boxes-${to}.csv`, data: toCsv([['Box', 'What it is', 'Value'], ...boxesOf(form).map((b) => [b.box, b.label, b.value])]) },
    { name: `accounts-${accounts.row.ends_on}.html`, data: accounts.html }, { name: `computation-${to}.html`, data: comp.html }]) };
}
