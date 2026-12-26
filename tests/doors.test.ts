import nodemailer from 'nodemailer';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { type World, freshDb, world } from './world';
import { changePassword, checkSignIn, demoPeople, demoSession, hashPassword, knowBrowser, passwordLink, startSession, useLink } from '@/server/auth';
import type { Role } from '@/server/context';
import type { Db } from '@/server/db/client';
import { invitation, invite, inviteAgain, invited, join, sendPasswordLink, withdraw } from '@/server/invites';
import { placeOf } from '@/server/limits';
import { addMember, cantAdd, ctxFor, setPassword, signUp, updateMember } from '@/server/org';
import { askToSignUp, askedFor, finishSignUp } from '@/server/signups';
import { inside } from '@/lib/inside';

const shop = { name: 'Elsewhere Ltd', sector: 'business' as const, yearStartMonth: 4 };
const keyOf = (link: string | null): string => new URL(link!, 'http://here.invalid').searchParams.get('key')!;
/** Every email that leaves is kept here instead. */
function post(): { to: string; subject: string; text: string }[] {
  const out: { to: string; subject: string; text: string }[] = [];
  vi.stubEnv('NEWBOOKS_URL', 'https://books.example');
  vi.spyOn(nodemailer, 'createTransport').mockReturnValue({ sendMail: async (m: any) => { out.push(m); } } as any);
  return out;
}
const linkIn = (text: string): string => /https:\/\/books\.example\/\S+/.exec(text)![0];
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe('joining an organisation', () => {
  let w: World, db: Db;
  beforeAll(async () => { w = await world(); db = w.db; });
  afterAll(() => db.close());
  const person = (email: string, role: Role = 'staff', more = {}) => ({ name: 'New Person', email, role, departmentId: w.dept('OPS'), ...more });
  const word = 'a password of their own';

  it('gives nothing to a stranger who made an account with somebody else\'s address', async () => {
    const stranger = await signUp(db, { name: 'Not Her', email: 'cfo@target.example', password: 'the stranger chose this' }, shop);
    const o = await invite(w.as('director'), person('cfo@target.example', 'finance_manager', { approvalLimit: 5_000_000 }));
    expect(await ctxFor(db, w.org.id, stranger.userId)).toBeNull();
    // Whoever has the link still has to know the account's password, so neither of them gets anywhere alone.
    await expect(join(db, keyOf(o.link), { name: 'The real one', password: word })).rejects.toThrow(/don't match/);
    await expect(join(db, 'a guess at the link', { userId: stranger.userId })).rejects.toThrow(/used, withdrawn or replaced/);
    expect(await ctxFor(db, w.org.id, stranger.userId)).toBeNull(); expect(await checkSignIn(db, 'cfo@target.example', 'the stranger chose this')).toBe(stranger.userId);
  });
  it('lets somebody new choose their own name and password, once', async () => {
    const o = await invite(w.as('manager'), { name: 'Ola', email: ' Ola@New.example ', role: 'budget_holder', departmentId: w.dept('OPS'), approvalLimit: 250_000 }), key = keyOf(o.link);
    expect(await invitation(db, key)).toEqual({ org: 'Test Ltd', by: 'manager', name: 'Ola', email: 'ola@new.example', role: 'budget_holder', account: 'none', userId: null });
    // Looking doesn't use it up, and neither does a password that isn't good enough.
    await expect(join(db, key, { name: 'Ola', password: 'short' })).rejects.toThrow(/ten characters/); await expect(join(db, key, { name: ' ', password: word })).rejects.toThrow('Enter your name.');
    const r = await join(db, key, { name: 'Ola Bright', password: word }), c = (await ctxFor(db, w.org.id, r.userId))!;
    expect(c).toMatchObject({ role: 'budget_holder', departmentId: w.dept('OPS'), approvalLimit: 250_000, temporary: false, userName: 'Ola Bright' }); expect(await checkSignIn(db, 'ola@new.example', word)).toBe(r.userId);
    expect((await db.q('select manager_user_id from departments where id = $1', [w.dept('OPS')]))[0].manager_user_id).toBe(r.userId);
    expect(await invitation(db, key)).toBeNull(); await expect(join(db, key, { name: 'Somebody else', password: word })).rejects.toThrow(/used, withdrawn or replaced/);
    // An auditor can see that whoever invited them had the link first.
    expect((await db.q("select actor_name, summary from audit_log where entity_type = 'user' and entity_id = $1", [r.userId]))).toEqual([{ actor_name: 'Ola Bright', summary: 'Joined as budget holder. manager invited them, and passed the link on by hand' }]);
  });
  it('lets in only one of two people who open the same link at once', async () => {
    const key = keyOf((await invite(w.as('manager'), person('two@new.example'))).link);
    const both = await Promise.allSettled([join(db, key, { name: 'One', password: word }), join(db, key, { name: 'Two', password: word })]);
    expect(both.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']); expect(await db.q("select 1 from users where email = 'two@new.example'")).toHaveLength(1);
    expect(String((both.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason)).toMatch(/used, withdrawn or replaced/);
    // One that is withdrawn while somebody is choosing a password lets nobody in.
    const m = w.as('manager'), late = keyOf((await invite(m, person('changed@new.example'))).link), id = (await invited(m)).find((i) => i.email === 'changed@new.example')!.id;
    const [gone, came] = await Promise.allSettled([withdraw(m, id), join(db, late, { name: 'Late', password: word })]);
    expect([gone.status, came.status]).toEqual(['fulfilled', 'rejected']); expect(await db.q("select 1 from users where email = 'changed@new.example'")).toEqual([]);
  });
  it('is taken up by whoever is signed in, if it was sent to them', async () => {
    const pat = await signUp(db, { name: 'Pat', email: 'pat@other.example', password: word }, { ...shop, name: 'Pat Ltd' }), key = keyOf((await invite(w.as('manager'), person('pat@other.example', 'auditor'))).link);
    await expect(join(db, key, { userId: w.as('staff').userId! })).rejects.toThrow('This invitation is for somebody else.');
    expect(await join(db, key, { userId: pat.userId })).toEqual({ userId: pat.userId, orgId: w.org.id }); expect((await ctxFor(db, w.org.id, pat.userId))!.role).toBe('auditor');
    expect(await checkSignIn(db, 'pat@other.example', word)).toBe(pat.userId);
    await expect(invite(w.as('manager'), person('pat@other.example'))).rejects.toThrow('pat@other.example already has access.');
    await updateMember(w.as('manager'), pat.userId, { role: 'auditor', approvalLimit: 0, active: false });
    await expect(invite(w.as('manager'), person('pat@other.example'))).rejects.toThrow('Pat had access before, as pat@other.example. Open their record to give it back.');
  });
  it('still works for somebody who has lost their access everywhere else', async () => {
    const other = await world({ db, name: 'Old Employer Ltd' }), id = await addMember(other.as('manager'), { name: 'Rui', email: 'rui@moved.example', role: 'staff', departmentId: other.dept('IT'), password: 'given by the last one' });
    await updateMember(other.as('manager'), id, { role: 'staff', departmentId: other.dept('IT'), approvalLimit: 0, active: false }); await expect(startSession(db, id)).rejects.toThrow(/access has been removed/); expect(await passwordLink(db, 'rui@moved.example')).toBeNull();
    const key = keyOf((await invite(w.as('manager'), person('rui@moved.example'))).link); expect((await invitation(db, key))!.account).toBe('lent');
    // The last employer still knows that password, so it isn't enough by itself.
    await expect(join(db, key, { password: 'given by the last one' })).rejects.toThrow('Choose a password of your own as well.'); await expect(join(db, key, { userId: id })).rejects.toThrow(/Choose your own password first/);
    expect(await passwordLink(db, 'rui@moved.example')).toMatchObject({ to: 'rui@moved.example' });
    await join(db, key, { password: 'given by the last one', next: word }); expect((await ctxFor(db, w.org.id, id))!.temporary).toBe(false);
    await expect(checkSignIn(db, 'rui@moved.example', 'given by the last one')).rejects.toThrow(/don't match/); expect(await checkSignIn(db, 'rui@moved.example', word)).toBe(id);
  });
  it('says the same to whoever sends it, whether or not the address has an account', async () => {
    const said = async (email: string) => { const { email: _, link, ...o } = await invite(w.as('manager'), person(email)); return { ...o, link: !!link }; };
    await signUp(db, { name: 'Known', email: 'known@else.example', password: word }, { ...shop, name: 'Known Ltd' }); expect(await said('known@else.example')).toEqual(await said('unknown@else.example'));
  });
  it('stops working when it is replaced, withdrawn or left too long', async () => {
    const m = w.as('manager'), first = keyOf((await invite(m, person('late@new.example'))).link), second = keyOf((await invite(m, person('late@new.example', 'auditor'))).link);
    expect([await invitation(db, first), (await invitation(db, second))!.role]).toEqual([null, 'auditor']);
    const [i] = (await invited(m)).filter((x) => x.email === 'late@new.example'), third = keyOf((await inviteAgain(m, i!.id)).link); expect(await invitation(db, second)).toBeNull(); expect(await invitation(db, third)).toBeTruthy();
    await db.q("update invitations set expires_at = now() - interval '1 second' where id = $1", [i!.id]); await expect(join(db, third, { name: 'Late', password: word })).rejects.toThrow(/has run out/); expect((await invited(m)).find((x) => x.id === i!.id)!.over).toBe(true);
    const fourth = keyOf((await inviteAgain(m, i!.id)).link); expect(await withdraw(m, i!.id)).toBe('New Person'); expect(await invitation(db, fourth)).toBeNull(); expect((await invited(m)).some((x) => x.id === i!.id)).toBe(false);
    await expect(inviteAgain(m, i!.id)).rejects.toThrow(/used or withdrawn/); await expect(withdraw(m, i!.id)).rejects.toThrow(/used or withdrawn/);
    for (const who of ['accountant', 'staff', 'auditor']) { await expect(invite(w.as(who), person('x@new.example'))).rejects.toThrow(/doesn't allow this|role/); await expect(invited(w.as(who))).rejects.toThrow(); }
  });
  it('lasts to the end of the seventh day, which is the day it names', async () => {
    const o = await invite(w.as('manager'), person('week@new.example')), [t] = await db.q<{ ends: string; left: number }>("select (nb_day(now()) + 7)::text as ends, extract(epoch from expires_at - now())::float8 as left from invitations where email = 'week@new.example'");
    expect(o.ends).toBe(t!.ends); expect(t!.left).toBeGreaterThan(7 * 86_400 - 3_700); expect(t!.left).toBeLessThanOrEqual(8 * 86_400 + 3_700);
  });
  it('can\'t be used to bring a demonstration person into real books', async () => {
    const demo = await world({ db, name: 'Demo Ltd' }), [u] = await db.q<{ email: string }>('select email from users where id = $1', [demo.as('manager').userId]), key = keyOf((await invite(w.as('manager'), person(u!.email))).link);
    expect((await invitation(db, key))!.account).toBe('demo'); await expect(join(db, key, { userId: demo.as('manager').userId! })).rejects.toThrow(/one of the demonstration's people/); await expect(join(db, key, { password: 'none' })).rejects.toThrow(/one of the demonstration's people/);
  });
  it('goes by email when NewBooks can send it, and says so to an auditor', async () => {
    const sent = post(), o = await invite(w.as('manager'), person('mail@new.example')); expect(o).toMatchObject({ link: null, why: null }); expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: 'mail@new.example', subject: 'Test Ltd has invited you to NewBooks' }); expect(sent[0]!.text).toContain('manager has invited you to use NewBooks for Test Ltd, as staff.');
    const r = await join(db, keyOf(linkIn(sent[0]!.text)), { name: 'Mail', password: word }); expect((await db.q("select summary from audit_log where entity_id = $1", [r.userId]))[0].summary).toBe('Joined as staff. manager invited them, by email to mail@new.example');
    // The demonstration and a trial copy send nothing, and a mail server that refuses it leaves the link to be passed on.
    const c = w.as('manager'); expect(await invite({ ...c, org: { ...c.org, settings: { demo: true } } }, person('demo@new.example'))).toMatchObject({ why: 'No email leaves the demonstration', link: expect.stringContaining('/join?key=') });
    vi.spyOn(nodemailer, 'createTransport').mockReturnValue({ sendMail: async () => { throw new Error('refused'); } } as any); const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await invite(c, person('refused@new.example'))).toMatchObject({ why: 'The mail server didn\'t take the email', link: expect.stringContaining('/join?key=') }); expect(quiet).toHaveBeenCalled(); expect(sent).toHaveLength(1);
  });
  it('can\'t be used to fill people\'s inboxes', async () => {
    const busy = await world({ db, name: 'Busy Ltd' }), m = busy.as('manager'), to = (n: number) => ({ name: 'N', email: `n${n}@many.example`, role: 'staff' as const });
    const first = await invite(m, to(0)); for (let n = 1; n < 30; n++) await invite(m, to(n));
    await expect(invite(m, to(30))).rejects.toThrow(/30 invitations have been sent today/); await expect(inviteAgain(m, (await invited(m))[0]!.id)).rejects.toThrow(/most in one day/); expect(await invitation(db, keyOf(first.link))).toBeTruthy();
  });
});

describe('who may give access', () => {
  let w: World;
  beforeAll(async () => { w = await world(); });
  afterAll(() => w.db.close());
  const id = (who: string) => w.as(who).userId!, TWO = /only a finance director can choose who they are/, one = (by: string, role: Role) => invite(w.as(by), { name: 'New', email: `${by}.${role}@new.example`, role, supplierId: w.supplier.screens, departmentId: w.dept('OPS') });

  it('leaves it to a finance director to choose who prepares payments and pay, and who approves them', async () => {
    // Whoever approves could otherwise make up a colleague who prepares, or the other way round.
    for (const role of ['finance_assistant', 'management_accountant', 'finance_manager', 'practice_accountant'] as const) { await expect(one('manager', role)).rejects.toThrow(TWO); await one('director', role); }
    for (const role of ['finance_director', 'ceo'] as const) { await expect(one('manager', role)).rejects.toThrow('Only a finance director can add a finance director or chief executive.'); await one('director', role); }
    for (const role of ['budget_holder', 'staff', 'auditor', 'supplier'] as const) await one('manager', role);
    await expect(addMember(w.as('manager'), { name: 'Me again', email: 'me.again@new.example', role: 'finance_manager', approvalLimit: 5_000_000, password: 'I know this one' })).rejects.toThrow(TWO);
  });
  it('lets a finance manager take that access away, but not give it, or give it back', async () => {
    const set = (who: string, role: Role, active = true, limit = 0) => updateMember(w.as('manager'), id(who), { role, departmentId: w.dept('IT'), approvalLimit: limit, active });
    await expect(set('staff', 'finance_assistant')).rejects.toThrow(TWO); await expect(set('holder', 'finance_manager')).rejects.toThrow(TWO); await expect(set('assistant', 'management_accountant')).rejects.toThrow(TWO);
    await set('accountant', 'management_accountant'); await set('accountant', 'management_accountant', false); await expect(set('accountant', 'management_accountant')).rejects.toThrow(TWO); await set('accountant', 'staff'); await expect(set('accountant', 'management_accountant')).rejects.toThrow(TWO);
    const second = await addMember(w.as('director'), { name: 'Second', email: 'second@new.example', role: 'finance_manager', approvalLimit: 100, password: 'only for the first time' });
    await expect(updateMember(w.as('manager'), second, { role: 'staff', approvalLimit: 0, active: false })).rejects.toThrow(TWO); await updateMember(w.as('director'), second, { role: 'staff', approvalLimit: 0, active: false });
  });
  it('doesn\'t let whoever approves payments take over the login of somebody who prepares them', async () => {
    await w.db.q('update users set password_hash = $2 where id = any($1)', [[id('assistant'), id('staff')], await hashPassword('their own password')]);
    await expect(setPassword(w.as('manager'), id('assistant'), 'one I chose for them')).rejects.toThrow(/Only a finance director can give a new password/); await expect(setPassword(w.as('manager'), id('practice'), 'one I chose for them')).rejects.toThrow(/Only a finance director/);
    await setPassword(w.as('manager'), id('staff'), 'one I chose for them'); await setPassword(w.as('director'), id('assistant'), 'one I chose for them');
  });
  it('sends them a link instead when it can, so nobody else knows their password', async () => {
    await w.db.q("update users set email = 'staff@test.example' where id = $1", [id('staff')]);
    await expect(sendPasswordLink(w.as('manager'), id('staff'))).rejects.toThrow(/can't email them/); const sent = post();
    await expect(setPassword(w.as('director'), id('staff'), 'one I chose for them')).rejects.toThrow(/Send them a link instead/);
    expect(await sendPasswordLink(w.as('manager'), id('staff'))).toBe('staff@test.example'); expect(await sendPasswordLink(w.as('manager'), id('assistant'))).toBeTruthy(); expect(sent.map((m) => m.subject)).toEqual(Array(2).fill('Choose a new NewBooks password'));
    expect(await useLink(w.db, keyOf(linkIn(sent[0]!.text)), 'chosen by themselves')).toBe(id('staff')); await expect(sendPasswordLink(w.as('accountant'), id('staff'))).rejects.toThrow(/role/);
    for (let n = 0; n < 3; n++) await sendPasswordLink(w.as('manager'), id('staff')); await expect(sendPasswordLink(w.as('manager'), id('staff'))).rejects.toThrow(/three links in the last hour/);
  });
  it('withdraws what somebody offered once they couldn\'t offer it any more', async () => {
    const d = w.as('director'), boss = await addMember(d, { name: 'Boss', email: 'boss@new.example', role: 'finance_director', approvalLimit: 9_000_000, password: 'only for the first time' }), as = async () => (await ctxFor(w.db, w.org.id, boss))!;
    const offer = async (n: string, role: Role, limit = 0) => keyOf((await invite(await as(), { name: n, email: `${n}@offer.example`, role, departmentId: w.dept('OPS'), approvalLimit: limit })).link);
    const pays = await offer('pays', 'finance_assistant'), big = await offer('big', 'budget_holder', 800_000), small = await offer('small', 'staff'), works = async () => (await Promise.all([pays, big, small].map((k) => invitation(w.db, k)))).map(Boolean);
    expect(await works()).toEqual([true, true, true]);
    await updateMember(d, boss, { role: 'finance_manager', approvalLimit: 500_000, active: true }); expect(await works()).toEqual([false, false, true]);
    await updateMember(d, boss, { role: 'finance_manager', approvalLimit: 500_000, active: false }); expect(await works()).toEqual([false, false, false]);
    expect((await w.db.q("select summary from audit_log where entity_type = 'invitation' and summary like '%pays@%' order by id desc limit 1"))[0].summary).toBe('The invitation to pays@offer.example was withdrawn, because Boss, who sent it, can\'t give that access any more');
  });
});

describe('signing in', () => {
  let db: Db, kim: string;
  beforeAll(async () => { db = await freshDb(); await db.q("insert into users (email, name, password_hash) values ('kim@one.example','Kim',$1)", [await hashPassword('correct horse battery')]); kim = (await db.q("select id from users where email = 'kim@one.example'"))[0].id; });
  afterEach(() => db.q('delete from tries'));
  afterAll(() => db.close());
  const go = (p: string, from = {}, email = 'kim@one.example') => checkSignIn(db, email, p, from).then(() => 'in', () => 'kept out'), right = 'correct horse battery';

  it('isn\'t closed to the real person by a stranger who types wrong passwords', async () => {
    const browser = await knowBrowser(db, kim, null); for (let i = 0; i < 8; i++) await go('wrong password', { ip: '203.0.113.9' });
    expect([await go(right), await go(right, { browser: 'one the stranger made up' }), await go(right, { browser })]).toEqual(['kept out', 'kept out', 'in']);
    // It has five tries of its own, and no more.
    for (let i = 0; i < 5; i++) await go('wrong password', { browser }); expect(await go(right, { browser })).toBe('kept out');
    await db.q("update tries set ends = now() - interval '1 second'"); expect([await go(right), await go(right, { browser })]).toEqual(['in', 'in']);
  });
  it('takes five tries and no more, however many come at once, and whether or not the address exists', async () => {
    const many = await Promise.all([...Array.from({ length: 12 }, () => go('wrong password')), go(right)]); expect(many.every((r) => r === 'kept out')).toBe(true);
    const before = await db.q("select n from tries where what = 'sign in'"); for (let i = 0; i < 13; i++) await go('wrong password', {}, 'nobody@one.example'); expect((await db.q("select n from tries where what = 'sign in' order by who")).map((t) => t.n)).toEqual([before[0].n, before[0].n]);
    // What somebody typed isn't kept, because a password can be typed into the wrong box.
    expect((await db.q<{ who: string }>('select who from tries')).every((t) => /^email:[0-9a-f]{32}$/.test(t.who))).toBe(true);
  });
  it('slows down somebody who tries one password at many addresses from one place', async () => {
    for (let i = 0; i < 50; i++) await db.q("insert into tries (who, what, n, ends) values ('x', $1, 1, now())", [String(i)]);
    for (let i = 0; i < 50; i++) await go('wrong password', { ip: '203.0.113.9' }, `n${i}@many.example`);
    expect([await go(right, { ip: '203.0.113.9' }), await go(right, { ip: '203.0.113.10' })]).toEqual(['kept out', 'in']);
  });
  it('doesn\'t count people who get their password right against the office they share', async () => {
    for (let i = 0; i < 55; i++) expect(await go(right, { ip: '203.0.113.50' })).toBe('in');
  });
  it('reads where somebody is the same way however it is written', () => {
    expect(['203.0.113.9', '::ffff:203.0.113.9', '203.0.113.9:51234', '2001:db8:1:2:3:4:5:6', '2001:0db8:0001:0002::9', '[2001:db8:1:2::1]:443', 'fe80::1%eth0', '::1', '', null].map(placeOf)).toEqual(['203.0.113.9', '203.0.113.9', '203.0.113.9', '2001:db8:1:2', '2001:db8:1:2', '2001:db8:1:2', 'fe80:0:0:0', '0:0:0:0', null, null]);
  });
  it('forgets the browsers somebody used once they choose a new password', async () => {
    const w = await world({ db, name: 'One Ltd' }), id = await addMember(w.as('director'), { name: 'Lou', email: 'lou@one.example', role: 'staff', departmentId: w.dept('IT'), password: 'only for the first time' }), browser = await knowBrowser(db, id, null), here = await startSession(db, id);
    // Strangers typing at the sign-in page don't stop somebody who is signed in from changing theirs.
    for (let i = 0; i < 6; i++) await go('wrong password', {}, 'lou@one.example'); await changePassword(db, id, 'only for the first time', 'chosen by themselves', here);
    expect(await go('chosen by themselves', { browser }, 'lou@one.example')).toBe('kept out'); expect(await knowBrowser(db, id, browser)).toBe(browser); expect(await go('chosen by themselves', { browser }, 'lou@one.example')).toBe('in');
    for (let i = 0; i < 5; i++) await expect(changePassword(db, id, 'a wrong guess', 'another new password', here)).rejects.toThrow(/isn't your current password/); await expect(changePassword(db, id, 'chosen by themselves', 'another new password', here)).rejects.toThrow(/wait 15 minutes/);
  });
});

describe('setting up an organisation', () => {
  let db: Db;
  beforeAll(async () => { db = await freshDb(); });
  afterEach(() => db.q('delete from tries'));
  afterAll(() => db.close());
  const word = 'a long enough password';

  it('is left to people who run one already, once new organisations are turned off', async () => {
    const w = await world({ db, name: 'Real Ltd' }), own = async (who: string) => { await db.q('update users set password_hash = $2 where id = $1', [w.as(who).userId, await hashPassword(word)]); return w.as(who).userId!; }, [staff, manager, director] = [await own('staff'), await own('manager'), await own('director')];
    vi.stubEnv('NEWBOOKS_SIGNUP', 'off'); for (const userId of [staff, manager]) await expect(signUp(db, { userId }, { ...shop, name: 'From nowhere Ltd' })).rejects.toThrow(/Only the finance director of one that is already here/);
    await signUp(db, { userId: director }, { ...shop, name: 'Another Ltd' });
    // Anybody can look round the demonstration as its finance director, and make a trial copy. Neither makes them somebody who runs one.
    for (const settings of ['{"demo":true}', '{"trial":true}']) { const d = await world({ db, name: 'Looking round Ltd' }), id = d.as('director').userId!; await db.q('update organisations set settings = $2 where id = $1', [d.org.id, settings]); await db.q('update users set password_hash = $2 where id = $1', [id, await hashPassword(word)]); await expect(signUp(db, { userId: id }, shop)).rejects.toThrow(/turned off here/); }
    vi.unstubAllEnvs(); await signUp(db, { userId: staff }, { ...shop, name: 'Now they can Ltd' });
    await db.q('update users set temporary = true where id = $1', [manager]); await expect(signUp(db, { userId: manager }, shop)).rejects.toThrow('Choose your own password first.');
    // Everybody uses the same demonstration person, so nothing can belong to one.
    expect(await cantAdd(db, w.as('ceo').userId!)).toMatch(/one of the demonstration's people/); await expect(signUp(db, { userId: w.as('ceo').userId! }, shop)).rejects.toThrow(/one of the demonstration's people/);
  });
  it('is limited for one person, and for one place', async () => {
    const at = (n: number, ip = '203.0.113.9') => signUp(db, { name: 'N', email: `n${n}.${ip}@many.example`, password: 'short', ip }, shop);
    // Something they can put right doesn't count.
    for (let n = 0; n < 12; n++) await expect(at(n)).rejects.toThrow(/ten characters/); await db.q("insert into tries (who, what, n, ends) select 'place:' || left(encode(sha256(convert_to('203.0.113.9', 'utf8')), 'hex'), 32), 'set up', 10, now() + interval '1 day'");
    await expect(signUp(db, { name: 'N', email: 'more@many.example', password: word, ip: '203.0.113.9' }, shop)).rejects.toThrow(/Too many organisations/); await signUp(db, { name: 'N', email: 'more@many.example', password: word, ip: '203.0.113.10' }, shop);
  });
  it('waits for somebody to show that the address is theirs, when NewBooks can send email', async () => {
    const from = { ip: '203.0.113.9', base: 'https://books.example' }, ask = async (email: string, name = 'Sam') => (await askToSignUp(db, { name, email }, shop, from))(), mail = (await ask(' Sam@Shop.example '))!, key = keyOf(linkIn(mail.text));
    expect(mail).toMatchObject({ to: 'sam@shop.example', subject: 'Finish setting up NewBooks' }); expect(await db.q("select 1 from users where email = 'sam@shop.example'")).toEqual([]); expect(await askedFor(db, key)).toMatchObject({ email: 'sam@shop.example', organisation: { name: 'Elsewhere Ltd' } });
    // Anybody can type anything, so none of it is repeated to an address that may not be theirs.
    expect((await ask('b@shop.example', 'Win a prize at evil.example'))!.text).not.toMatch(/prize|Elsewhere/);
    await expect(finishSignUp(db, key, 'short')).rejects.toThrow(/ten characters/); const r = await finishSignUp(db, key, word); expect((await ctxFor(db, r.orgId, r.userId))!).toMatchObject({ role: 'finance_director', userName: 'Sam' }); await expect(finishSignUp(db, key, word)).rejects.toThrow(/has been used or has run out/);
    expect(await ask('sam@shop.example')).toMatchObject({ to: 'sam@shop.example', subject: 'You already have a NewBooks account' });
    await expect(ask('not an address')).rejects.toThrow(/valid email/); await expect(askToSignUp(db, { name: 'S', email: 's@shop.example' }, { ...shop, name: ' ' }, from)).rejects.toThrow(/organisation's name/); vi.stubEnv('NEWBOOKS_SIGNUP', 'off'); await expect(ask('late@shop.example')).rejects.toThrow(/turned off/);
  });
  it('sends one address three of those in an hour, and lets one place ask ten times a day', async () => {
    const ask = async (email: string, ip: string) => (await askToSignUp(db, { name: 'S', email }, shop, { ip, base: 'https://books.example' }))();
    expect([await ask('q@shop.example', '203.0.113.1'), await ask('q@shop.example', '203.0.113.2'), await ask('q@shop.example', '203.0.113.3'), await ask('q@shop.example', '203.0.113.4')].map(Boolean)).toEqual([true, true, true, false]);
    for (let n = 0; n < 10; n++) await ask(`r${n}@shop.example`, '203.0.113.5'); await expect(ask('r10@shop.example', '203.0.113.5')).rejects.toThrow(/Too many organisations/);
  });
  it('lets somebody who has lost their access everywhere start again with the same address', async () => {
    const w = await world({ db, name: 'Left Ltd' }), id = await addMember(w.as('director'), { name: 'Ash', email: 'ash@left.example', role: 'staff', departmentId: w.dept('IT'), password: 'only for the first time' }); await updateMember(w.as('director'), id, { role: 'staff', approvalLimit: 0, active: false });
    const mail = (await (await askToSignUp(db, { name: 'Ash', email: 'ash@left.example' }, shop, { ip: null, base: 'https://books.example' }))())!, r = await finishSignUp(db, keyOf(linkIn(mail.text)), word); expect(r.userId).toBe(id); expect(await checkSignIn(db, 'ash@left.example', word)).toBe(id);
  });
  it('signs nobody in with one click who has a password of their own', async () => {
    const d = await world({ db, name: 'Demo Ltd' }), id = await addMember(d.as('director'), { name: 'Real', email: 'real@person.example', role: 'staff', departmentId: d.dept('IT'), password: 'only for the first time' }); await db.q(`update organisations set settings = '{"demo":true}' where id = $1`, [d.org.id]);
    expect((await demoPeople(db)).map((p) => p.name)).not.toContain('Real'); await expect(demoSession(db, id)).rejects.toThrow(/isn't available/); await demoSession(db, d.as('staff').userId!);
  });
});

describe('where to go next', () => {
  it('never leads out of NewBooks', () => {
    for (const to of ['/\t/evil.example/x', '/\n/evil.example', '//evil.example', '/\\evil.example', '\\\\evil.example', '/.//evil.example', '/x/..//evil.example', 'https://evil.example', 'javascript:alert(1)', ' /work', '', '/login', '/login?next=/x', '/api/documents/1', null, undefined]) expect([to, inside(to)]).toEqual([to, '/']);
    for (const to of ['/', '/work', '/payables/1?view=held#lines', '/signup', '/apiary', '/logins', '/reports/spend?q=a%2Fb']) expect(inside(to)).toBe(to);
    expect(inside('/a/../work')).toBe('/work');
  });
});
