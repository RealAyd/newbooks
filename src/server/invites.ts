import { From, checkSignIn, choose, hashPassword, hashToken, newKey, passwordLink, passwordMail } from './auth';
import { Ctx, Org, ROLES, Role, UserError, inTx, need } from './context';
import { audit, keepsMail, linksFrom, maybe, one } from './core';
import type { Db } from './db/client';
import { sendDirect } from './domain/mail';
import { within } from './limits';
import { Access, letIn, mayOffer, named, systemCtx } from './org';
import { Day, showDate, today as now } from '@/lib/dates';

/** How many an organisation can send in a day, new ones and repeats together. */
const A_DAY = 30;
/** Good for the rest of today and the seven days after it, so the day it ends on can be named. */
const ENDS = "((nb_day(now()) + 8)::timestamp at time zone 'Europe/London')";
const LAST_DAY = '(nb_day(i.expires_at) - 1) as ends';

export interface Invited { id: string; name: string; email: string; role: Role; place: string | null; approval_limit: number; by: string | null; invited_on: Day; ends: Day; over: boolean }
/** Who has been invited and hasn't joined yet. */
export async function invited(ctx: Ctx): Promise<Invited[]> {
  need(ctx, 'settings.manage');
  return ctx.db.q<Invited>(
    `select i.id, i.name, i.email, i.role, coalesce(d.name, s.name) as place, i.approval_limit, u.name as by, i.invited_on, ${LAST_DAY}, i.expires_at <= now() as over
     from invitations i left join departments d on d.id = i.department_id left join suppliers s on s.id = i.supplier_id left join users u on u.id = i.invited_by
     where i.org_id = $1 and i.status = 'waiting' order by i.name, i.email`,
    [ctx.org.id],
  );
}

/** How the person will hear about it. `link` is only there when somebody has to pass it on, and it can't be shown again. */
export interface Offer { name: string; email: string; ends: Day; link: string | null; why: string | null }
type Sending = { id: string; name: string; email: string; role: Role; ends: Day };

const fewEnough = async (c: Ctx): Promise<void> => {
  if (!(await within(c.db, `org:${c.org.id}`, 'invite', A_DAY, 'day'))) throw new UserError(`${A_DAY} invitations have been sent today, which is the most in one day. Send the rest tomorrow.`);
};
/** Emails the link when NewBooks can. Otherwise, or when the mail server won't take it, whoever invited them passes it on. */
async function send(ctx: Ctx, i: Sending, key: string): Promise<Offer> {
  const path = `/join?key=${key}`, base = linksFrom();
  let why = keepsMail(ctx.org) ? `No email leaves ${ctx.org.settings.trial ? 'a trial copy' : 'the demonstration'}` : base ? null : 'Email isn\'t connected';
  if (base && !why) {
    try {
      await sendDirect({ to: i.email, subject: `${ctx.org.name} has invited you to NewBooks`, text: `${i.name},\n\n${ctx.userName} has invited you to use NewBooks for ${ctx.org.name}, as ${ROLES[i.role].toLowerCase()}.\n\nOpen this link to accept. It works once, until ${showDate(i.ends)}.\n\n${new URL(path, base)}\n\nIf you weren't expecting this, ignore it. Nothing happens unless you accept.` });
      await ctx.db.q('update invitations set emailed = true where id = $1 and token_hash = $2', [i.id, hashToken(key)]);
    } catch (e) { console.error('An invitation could not be sent', e); why = 'The mail server didn\'t take the email'; }
  }
  return { name: i.name, email: i.email, ends: i.ends, link: why && path, why };
}
/**
 * Offers somebody access. An address that is typed in proves nothing about whose it is, so nobody gets access until they open a link that
 * only they are sent. What this says is the same whether or not the address has an account, because that is their own business.
 */
export async function invite(ctx: Ctx, m: Access & { name: string; email: string }): Promise<Offer> {
  mayOffer(ctx, m);
  const p = named(m, 'their'), key = newKey();
  const i = await inTx(ctx, async (c) => {
    const here = await maybe<{ name: string; active: boolean }>(c, 'select u.name, m.active from memberships m join users u on u.id = m.user_id where m.org_id = $1 and lower(u.email) = $2', [c.org.id, p.email]);
    if (here) throw new UserError(here.active ? `${p.email} already has access.` : `${here.name} had access before, as ${p.email}. Open their record to give it back.`);
    await fewEnough(c);
    // The newest is the one that counts, so an earlier link to the same address stops working.
    await c.db.q("update invitations set status = 'withdrawn' where org_id = $1 and email = $2 and status = 'waiting'", [c.org.id, p.email]);
    const [i] = await c.db.q<Sending>(
      `insert into invitations as i (org_id, email, name, role, department_id, supplier_id, approval_limit, token_hash, expires_at, invited_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,${ENDS},$9) returning id, name, email, role, ${LAST_DAY}`,
      [c.org.id, p.email, p.name, m.role, m.role === 'supplier' ? null : m.departmentId || null, m.role === 'supplier' ? m.supplierId : null, m.approvalLimit ?? 0, hashToken(key), c.userId],
    );
    await audit(c, 'invitation', i!.id, 'invited', `${p.name}, at ${p.email}, invited as ${ROLES[m.role].toLowerCase()}`, { limit: m.approvalLimit ?? 0 });
    return i!;
  });
  return send(ctx, i, key);
}
/** A new link for somebody who has lost theirs or left it too long. The old one stops working, and whoever sends it now answers for it. */
export async function inviteAgain(ctx: Ctx, id: string): Promise<Offer> {
  need(ctx, 'settings.manage');
  const key = newKey();
  const i = await inTx(ctx, async (c) => {
    const was = await one(c, "select * from invitations where org_id = $1 and id = $2 and status = 'waiting' for update", [c.org.id, id], 'That invitation has been used or withdrawn.');
    mayOffer(c, { role: was.role, departmentId: was.department_id, supplierId: was.supplier_id, approvalLimit: was.approval_limit });
    await fewEnough(c);
    const [i] = await c.db.q<Sending>(`update invitations i set token_hash = $2, expires_at = ${ENDS}, invited_by = $3, emailed = false where id = $1 returning id, name, email, role, ${LAST_DAY}`, [id, hashToken(key), c.userId]);
    await audit(c, 'invitation', id, 'invited again', `${i!.name}, at ${i!.email}, given a new link. The one before no longer works`);
    return i!;
  });
  return send(ctx, i, key);
}
export async function withdraw(ctx: Ctx, id: string): Promise<string> {
  need(ctx, 'settings.manage');
  return inTx(ctx, async (c) => {
    const [i] = await c.db.q<{ name: string; email: string }>("update invitations set status = 'withdrawn' where org_id = $1 and id = $2 and status = 'waiting' returning name, email", [c.org.id, id]);
    if (!i) throw new UserError('That invitation has been used or withdrawn.');
    await audit(c, 'invitation', id, 'withdrawn', `The invitation to ${i.name}, at ${i.email}, was withdrawn`);
    return i.name;
  });
}
/** For somebody who can't sign in, on a copy of NewBooks that can send email. The link goes to their own address, so nobody else learns their password. */
export async function sendPasswordLink(ctx: Ctx, userId: string): Promise<string> {
  need(ctx, 'settings.manage');
  const base = linksFrom();
  if (!base || keepsMail(ctx.org)) throw new UserError('NewBooks can\'t email them from here. Give them a new password yourself.');
  const m = await one<{ name: string; email: string }>(ctx, 'select u.name, u.email from memberships m join users u on u.id = m.user_id where m.org_id = $1 and m.user_id = $2 and m.active', [ctx.org.id, userId], 'That person was not found.');
  const l = await passwordLink(ctx.db, m.email);
  if (!l) throw new UserError(`${m.name} has been sent three links in the last hour. Ask them to open the newest one.`);
  try { await sendDirect(passwordMail(l, base)); } catch (e) { console.error('A link for a new password could not be sent', e); throw new UserError('The mail server didn\'t take the email, so nothing was sent. Try again in a few minutes.'); }
  await audit(ctx, 'user', userId, 'password', `${m.name} sent a link to choose a new password`);
  return m.email;
}

const GONE = 'This invitation has been used, withdrawn or replaced, or has run out. Ask whoever sent it for a new one.';
interface Found { id: string; org_id: string; org: Org; name: string; email: string; role: Role; department_id: string | null; supplier_id: string | null; approval_limit: number; emailed: boolean; by: string | null }
/** What the address already is here: nobody, somebody with a password, somebody who hasn't chosen their own yet, or a demonstration person, who has none. */
type Account = 'none' | 'own' | 'lent' | 'demo';
interface Holder { id: string; name: string; account: Account }
const find = async (db: Db, key: string, lock = ''): Promise<Found | undefined> => (await db.q<Found>(`select i.*, to_jsonb(o) as org, u.name as by from invitations i join organisations o on o.id = i.org_id left join users u on u.id = i.invited_by where i.token_hash = $1 and i.status = 'waiting' and i.expires_at > now()${lock}`, [hashToken(key)]))[0];
const holder = async (db: Db, email: string): Promise<Holder | undefined> => (await db.q<Holder>("select id, name, case when password_hash not like 'scrypt$%' then 'demo' when temporary then 'lent' else 'own' end as account from users where lower(email) = $1", [email]))[0];

export interface Invitation { org: string; by: string | null; name: string; email: string; role: Role; account: Account; userId: string | null }
/** What a link is for, or null when it doesn't work any more. Looking doesn't use it up, because some mail services open every link they carry. */
export async function invitation(db: Db, key: string): Promise<Invitation | null> {
  const i = await find(db, key), u = i && (await holder(db, i.email));
  return i ? { org: i.org.name, by: i.by, name: i.name, email: i.email, role: i.role, account: u?.account ?? 'none', userId: u?.id ?? null } : null;
}
/**
 * Takes up an invitation, as whoever is signed in or with a password. Somebody who has an account has to know its password, so whoever
 * made up an invitation can't use it to get into theirs. Somebody who has none chooses one.
 */
export async function join(db: Db, key: string, as: { userId: string } | { password: string; name?: string; next?: string }, from: From = {}, today: Day = now()): Promise<{ userId: string; orgId: string }> {
  const i = await find(db, key);
  if (!i) throw new UserError(GONE);
  const u = await holder(db, i.email);
  if (u?.account === 'demo') throw new UserError(`${i.email} belongs to one of the demonstration's people, who can't be given access to anything else.`);
  let hash: string | null = null;
  if ('userId' in as) {
    if (u?.id !== as.userId) throw new UserError('This invitation is for somebody else.');
    if (u.account === 'lent') throw new UserError('Choose your own password first, on your account page. Then open this link again.');
  } else if (u) {
    await checkSignIn(db, i.email, as.password, from);
    // Whoever gave them the password still knows it, and would have got in here too.
    if (u.account === 'lent') { if (!as.next) throw new UserError('Choose a password of your own as well.'); hash = await hashPassword(as.next); }
  } else { named({ name: as.name ?? '', email: i.email }); hash = await hashPassword(as.password); }
  return inTx(systemCtx(db, i.org, today), async (c) => {
    // Looked at again now that nobody else can change it. Two people can open the same link at once.
    const still = await find(c.db, key, ' for update of i'), same = await holder(c.db, i.email);
    if (!still || same?.id !== u?.id) throw new UserError(GONE);
    let id = u?.id, name = u?.name ?? '';
    if (!id) {
      name = named({ name: 'name' in as ? as.name ?? '' : '', email: i.email }).name;
      [{ id }] = await c.db.q<{ id: string }>('insert into users (email, name, password_hash) values ($1,$2,$3) returning id', [i.email, name, hash]) as [{ id: string }];
    } else if (hash) await choose(c.db, id, hash, null);
    if (await maybe(c, 'select 1 from memberships where org_id = $1 and user_id = $2', [c.org.id, id])) throw new UserError(`You already have access to ${c.org.name}.`);
    await letIn(c, id, { role: still.role, departmentId: still.department_id, supplierId: still.supplier_id, approvalLimit: still.approval_limit });
    await c.db.q("update invitations set status = 'joined', joined_as = $2 where id = $1", [still.id, id]);
    await audit({ ...c, userId: id, userName: name, system: false }, 'user', id, 'added', `Joined as ${ROLES[still.role].toLowerCase()}. ${still.by ?? 'NewBooks'} invited them${still.emailed ? `, by email to ${still.email}` : ', and passed the link on by hand'}`);
    return { userId: id, orgId: c.org.id };
  });
}
