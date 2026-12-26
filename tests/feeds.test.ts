import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { agree, settings, standIns } from './stand-in';
import { type World, invariants, world } from './world';
import { finish, linkOf } from '@/server/connect/links';
import { meanwhile, practise } from '@/server/connect/practice';
import { type PracticeBank, happen } from '@/server/connect/practice/bank-feed';
import { PRACTICE } from '@/server/connect/services';
import { sweep } from '@/server/domain/automation';
import { importStatement } from '@/server/domain/banking';
import { type Feed, afterAgreeing, bankLink, bankLinks, carryBankOn, connectBank, feedFor, feedsClosed, fetchFeeds, placeFeed, stopBank, unplaceFeed } from '@/server/domain/feeds';
import { createSale } from '@/server/domain/receivables';
import { addDays } from '@/lib/dates';

const DAY = '2026-11-16', HOME = { ip: '198.51.100.7' }, KEY = 'a-key-for-tests-that-is-long-enough-0003';
const there = (): PracticeBank => ({ bank: 'Tarn Valley Bank', agreed: null, accounts: [
  { id: 'acc-current', name: 'Business Current', kind: 'BUSINESS_TRANSACTION', sort_code: '401122', number: '00123456', opening: 0, lines: [] },
  { id: 'acc-saver', name: 'Instant Saver', kind: 'BUSINESS_SAVINGS', sort_code: '401122', number: '90000017', opening: 0, lines: [] }] });
let near: Awaited<ReturnType<typeof standIns>>, back: () => void;
beforeAll(async () => { near = await standIns({ bank_feed: there() }, DAY); back = settings({ NEWBOOKS_STAND_IN: near.url, NEWBOOKS_KEY: KEY, NEWBOOKS_URL: 'https://books.example', TRUELAYER_CLIENT_ID: 'our-id', TRUELAYER_CLIENT_SECRET: 'our-secret' }); });
afterAll(async () => { back(); await near.close(); });
const bank = (): PracticeBank => near.state.bank_feed, data = () => near.seen.filter((s) => s.path.includes('/api/data/v1/'));
const tasks = async (w: World, kind?: string) => (await w.db.q<{ kind: string; title: string; detail: string; priority: string; due_on: string | null; assignee_role: string | null }>("select kind, title, detail, priority, due_on, assignee_role from tasks where org_id = $1 and status = 'open' and kind in ('place_feed','feed_failing','feed_differs','feed_gap','agree_again','reconnect') order by kind, title", [w.org.id])).filter((t) => !kind || t.kind === kind);
const lines = (w: World) => w.db.q<{ date: string; description: string; amount: number; feed_ref: string | null; matched: boolean }>('select date, description, amount::int as amount, feed_ref, journal_id is not null as matched from bank_transactions where org_id = $1 order by date, description, amount', [w.org.id]);
const trail = async (w: World, entity: string) => (await w.db.q<{ summary: string; actor_name: string }>('select summary, actor_name from audit_log where org_id = $1 and entity_type = $2 order by at, id', [w.org.id, entity])).map((a) => `${a.actor_name}: ${a.summary}`);
/** A business whose current account is the one the bank calls Business Current, with the bank connected unless the test says otherwise. */
async function ready(o: { connect?: boolean; details?: boolean } = {}): Promise<{ w: World; link: string; feed: Feed; saver: Feed }> {
  Object.assign(bank(), there()); delete bank().grants; delete bank().next; delete bank().down; delete bank().nameless;
  const w = await world({ today: DAY });
  if (o.details !== false) await w.db.q("update bank_accounts set sort_code = '40-11-22', account_number = '00123456' where id = $1", [w.bank]);
  if (o.connect === false) return { w, link: '', feed: null as never, saver: null as never };
  const { link } = await finish(w.as('manager'), await agree(await connectBank(w.as('manager'))));
  await afterAgreeing(w.as('manager'), link.id, HOME);
  const { feeds } = await bankLink(w.as('manager'), link.id);
  return { w, link: link.id, feed: feeds.find((f) => f.their_id === 'acc-current')!, saver: feeds.find((f) => f.their_id === 'acc-saver')! };
}

describe('connecting a bank', () => {
  it('needs whoever runs the server to have registered with the provider', async () => {
    const { w } = await ready({ connect: false }), put = settings({ NEWBOOKS_STAND_IN: '', NEWBOOKS_KEY: '', NEWBOOKS_URL: '', TRUELAYER_CLIENT_ID: '', TRUELAYER_CLIENT_SECRET: '' });
    try { expect(feedsClosed(w.as('manager'))).toBe('Whoever runs this server has to set NEWBOOKS_KEY, NEWBOOKS_URL, TRUELAYER_CLIENT_ID and TRUELAYER_CLIENT_SECRET first.'); await expect(connectBank(w.as('manager'))).rejects.toThrow(/TRUELAYER_CLIENT_ID/); } finally { put(); }
    expect(feedsClosed(w.as('manager'))).toBeNull(); await expect(connectBank(w.as('accountant'))).rejects.toThrow(/role/);
  });
  it('sends the person to the provider\'s page with what it asks to read, and nothing more', async () => {
    const { w } = await ready({ connect: false }), u = new URL(await connectBank(w.as('manager'))), q = Object.fromEntries(u.searchParams);
    expect(u.origin + u.pathname).toBe(`${near.url}/bank_feed/agree`);
    expect(q).toMatchObject({ response_type: 'code', client_id: 'our-id', scope: 'accounts balance transactions offline_access', redirect_uri: 'https://books.example/api/connect/back', code_challenge_method: 'S256', providers: 'uk-cs-mock uk-ob-all' });
    expect(q.state.length).toBeGreaterThan(30); expect(q.code_challenge.length).toBeGreaterThan(30);
    // Without the test setting, the mock bank isn't offered.
    const put = settings({ NEWBOOKS_STAND_IN: '', TRUELAYER_SANDBOX: '' });
    try { const live = new URL(await connectBank(w.as('manager'))); expect(live.origin + live.pathname).toBe('https://auth.truelayer.com/'); expect(live.searchParams.get('providers')).toBe('uk-ob-all'); } finally { put(); }
  });
  it('joins the account it knows, asks about the one it doesn\'t, and keeps the keys sealed', async () => {
    const { w } = await ready({ connect: false }), mgr = w.as('manager');
    happen(bank(), 'acc-current', [{ date: addDays(DAY, -3), text: 'CARD 4471 STATIONERY', amount: -42_50 }]);
    const { link } = await finish(mgr, await agree(await connectBank(mgr)));
    expect(await afterAgreeing(mgr, link.id, HOME)).toBe('Connected to Tarn Valley Bank. One account is one that is kept here, and its lines now come by themselves. One account is waiting for you to say which bank account it is.');
    const b = await bankLink(mgr, link.id), [cur] = b.feeds.filter((f) => f.their_id === 'acc-current'), [sav] = b.feeds.filter((f) => f.their_id === 'acc-saver');
    // The permission runs for 90 days, of which the last whole one is the 89th after today.
    expect(b.link).toMatchObject({ name: 'Tarn Valley Bank', status: 'on', ends_on: addDays(DAY, 89), practice: false, by: 'manager' }); expect([b.over, b.left]).toEqual([false, 89]);
    expect(cur).toMatchObject({ bank_account_id: w.bank, from_day: addDays(DAY, -89), fetched_to: DAY, balance: -42_50, problem: null, sort_code: '401122', account_number: '00123456', currency: 'GBP' });
    expect(sav).toMatchObject({ bank_account_id: null, ignored: false, from_day: null, name: 'Instant Saver' });
    expect(await lines(w)).toEqual([{ date: addDays(DAY, -3), description: 'CARD 4471 STATIONERY', amount: -42_50, feed_ref: expect.stringMatching(/^pb-/), matched: false }]);
    expect(await tasks(w)).toEqual([{ kind: 'place_feed', title: 'Say which bank account Instant Saver at Tarn Valley Bank is', detail: 'Tarn Valley Bank shares Instant Saver, account 90000017. Say which bank account here its lines belong to, or that it isn\'t kept here.', priority: 'normal', due_on: null, assignee_role: 'finance_manager' }]);
    // Whoever is at their screen is named to the bank, which lets them ask as often as they like.
    expect(data().every((s) => s.headers['x-psu-ip'] === '198.51.100.7')).toBe(true); expect(data().map((s) => s.path.replace(/\?.*/, '').replace('/bank_feed/api/data/v1', ''))).toEqual(['/me', '/accounts', '/accounts/acc-current/transactions', '/accounts/acc-current/balance']);
    const [{ secret }] = await w.db.q<{ secret: string }>('select secret from connections where id = $1', [link.id]), keys = Object.keys(bank().grants!.access).concat(bank().grants!.renew);
    expect(keys.length).toBeGreaterThan(1); for (const k of keys) expect(secret).not.toContain(k);
    expect(await trail(w, 'bank_account')).toEqual(['manager: Lines for Current account now come from Tarn Valley Bank, starting with 19 Aug 2026', 'manager: 1 line came from Tarn Valley Bank for Current account']);
  });
  it('leaves an account alone until somebody says which it is, when its number isn\'t known here', async () => {
    const { w, link } = await ready({ details: false });
    expect((await bankLink(w.as('manager'), link)).feeds.map((f) => f.bank_account_id)).toEqual([null, null]); expect((await tasks(w, 'place_feed')).map((t) => t.title)).toEqual(['Say which bank account Business Current at Tarn Valley Bank is', 'Say which bank account Instant Saver at Tarn Valley Bank is']);
  });
});

describe('saying which account is which', () => {
  it('starts where the statement here ends, so that no day\'s lines come two ways', async () => {
    const { w, feed, saver } = await ready({ details: false }), mgr = w.as('manager');
    await importStatement(w.as('assistant'), w.bank, [{ date: addDays(DAY, -10), description: 'OPENING TAKINGS', amount: 500_00 }]);
    happen(bank(), 'acc-current', [{ date: addDays(DAY, -10), text: 'TAKINGS', amount: 500_00 }, { date: addDays(DAY, -4), text: 'RENT', amount: -900_00 }]);
    await expect(placeFeed(w.as('accountant'), feed.id, { bankId: w.bank, from: addDays(DAY, -9) })).rejects.toThrow(/role/);
    await expect(placeFeed(mgr, feed.id, { bankId: w.bank, from: addDays(DAY, -10) })).rejects.toThrow(`The statement for Current account already has lines up to ${'6 Nov 2026'}. Start on 7 Nov 2026 or later.`);
    await expect(placeFeed(mgr, feed.id, { bankId: w.bank, from: addDays(DAY, 1) })).rejects.toThrow('Enter the day to start from, no later than today.');
    await placeFeed(mgr, feed.id, { bankId: w.bank, from: addDays(DAY, -9) }, HOME);
    // The file's wording of the takings isn't the bank's, and they are still on the statement once.
    expect((await lines(w)).map((l) => l.description)).toEqual(['OPENING TAKINGS', 'RENT']); expect((await feedFor(mgr, w.bank))?.feed).toMatchObject({ from_day: addDays(DAY, -9), fetched_to: DAY, balance: -400_00, differs_since: null });
    await expect(placeFeed(mgr, saver.id, { bankId: w.bank, from: DAY })).rejects.toThrow('Current account already has lines coming from a bank.');
    await placeFeed(mgr, saver.id, 'none'); expect(await tasks(w, 'place_feed')).toEqual([]); expect((await bankLinks(mgr))[0].feeds.find((f) => f.id === saver.id)).toMatchObject({ ignored: true });
    await unplaceFeed(mgr, saver.id); expect((await tasks(w, 'place_feed')).map((t) => t.title)).toEqual(['Say which bank account Instant Saver at Tarn Valley Bank is']);
  });
  it('takes a statement file only for days the bank doesn\'t bring', async () => {
    const { w, feed } = await ready(), from = feed.from_day!;
    const r = await importStatement(w.as('assistant'), w.bank, [{ date: addDays(from, -2), description: 'BEFORE THE FEED', amount: 10_00 }, { date: from, description: 'THE FIRST DAY OF IT', amount: 20_00 }, { date: DAY, description: 'TODAY', amount: 30_00 }]);
    expect(r).toMatchObject({ added: 1, skipped: 0, fed: 2, since: from }); expect((await lines(w)).map((l) => l.description)).toEqual(['BEFORE THE FEED']);
    expect((await trail(w, 'bank_account')).at(-1)).toBe('assistant: 1 statement line imported to Current account, 2 left out because the bank brings those days itself');
    // Once nothing comes from the bank any more, a file is taken whole again.
    await unplaceFeed(w.as('manager'), feed.id); expect(await importStatement(w.as('assistant'), w.bank, [{ date: DAY, description: 'TODAY', amount: 30_00 }])).toMatchObject({ added: 1, fed: 0, since: null });
  });
});

describe('lines that come by themselves', () => {
  it('are taken once however often the bank is read, and matched like any others', async () => {
    const { w } = await ready(), sale = await createSale(w.as('assistant'), { customerId: w.customer.harbour, date: addDays(DAY, -20), lines: [{ description: 'Design', qty: 1, unitPrice: 1_000_00, taxCode: 'S', accountId: w.acc('4000') }] });
    happen(bank(), 'acc-current', [{ date: addDays(DAY, -1), text: `HARBOUR HOTELS ${sale.number}`, amount: 1_200_00 }, { date: addDays(DAY, -1), text: 'CARD 4471 CORNER CAFE', amount: -6_20 }, { date: DAY, text: 'CARD 4471 CORNER CAFE', amount: -6_20 }]);
    const before = near.seen.length;
    expect(await fetchFeeds(w.as('assistant'), {}, HOME)).toEqual({ added: 3, matched: 1, problem: null, accounts: 1 });
    expect((await lines(w)).map((l) => [l.date, l.description, l.amount, l.matched])).toEqual([[addDays(DAY, -1), 'CARD 4471 CORNER CAFE', -6_20, false], [addDays(DAY, -1), `HARBOUR HOTELS ${sale.number}`, 1_200_00, true], [DAY, 'CARD 4471 CORNER CAFE', -6_20, false]]);
    // The bank gives each line a new first name every time. Only the name it keeps is used to know a line again.
    expect(await fetchFeeds(w.as('assistant'), {}, HOME)).toEqual({ added: 0, matched: 0, problem: null, accounts: 1 }); expect(await lines(w)).toHaveLength(3);
    expect(near.seen.slice(before).filter((s) => s.path.includes('/transactions')).map((s) => new URL(s.path, near.url).searchParams.get('from'))).toEqual([addDays(DAY, -7), addDays(DAY, -7)]);
    expect((await feedFor(w.as('assistant'), w.bank))?.feed).toMatchObject({ balance: 1_187_60, differs_since: null, problem: null, failing_since: null });
    expect((await trail(w, 'bank_account')).at(-1)).toBe('assistant: 3 lines came from Tarn Valley Bank for Current account, and 1 matched');
    expect((await w.db.q<{ n: number }>("select count(*)::int as n from automation_log where org_id = $1 and kind = 'bank_fetch'", [w.org.id]))[0].n).toBe(1); expect((await invariants(w)).why).toEqual([]);
    await expect(fetchFeeds(w.as('holder'))).rejects.toThrow(/role/);
  });
  it('are known again by what they say when the bank gives them no name', async () => {
    const { w } = await ready(); bank().nameless = true;
    happen(bank(), 'acc-current', [{ date: DAY, text: 'Card 4471  Corner Cafe', amount: -6_20 }]);
    expect((await fetchFeeds(w.as('assistant'))).added).toBe(1); expect((await fetchFeeds(w.as('assistant'))).added).toBe(0);
    // A second coffee the same day is another line, and the first isn't taken again with it.
    happen(bank(), 'acc-current', [{ date: DAY, text: 'CARD 4471 CORNER CAFE', amount: -6_20 }]);
    expect((await fetchFeeds(w.as('assistant'))).added).toBe(1); expect((await lines(w)).map((l) => [l.description, l.feed_ref]).sort()).toEqual([['CARD 4471 CORNER CAFE', null], ['Card 4471 Corner Cafe', null]]);
  });
  it('come in the daily round without anybody asking, in NewBooks\' own name', async () => {
    const { w } = await ready(); happen(bank(), 'acc-current', [{ date: DAY, text: 'MONTHLY ACCOUNT CHARGE', amount: -38_50 }]);
    const before = data().length; await sweep(w.as('system'));
    expect((await lines(w)).map((l) => l.description)).toEqual(['MONTHLY ACCOUNT CHARGE']); expect((await trail(w, 'bank_account')).at(-1)).toBe('NewBooks: 1 line came from Tarn Valley Bank for Current account');
    // Nobody was at a screen, so the bank isn't told that anybody was. That is what it counts its few turns a day by.
    const asked = data().slice(before); expect(asked.map((s) => s.path.replace(/\?.*/, '').split('/').at(-1))).toEqual(['transactions', 'balance']); expect(asked.some((s) => 'x-psu-ip' in s.headers)).toBe(false);
  });
});

describe('when the bank says no', () => {
  it('waits until tomorrow when its turns for the day are used up, without asking again', async () => {
    const { w } = await ready(); bank().next = 'limit';
    const before = data().length, r = await fetchFeeds(w.as('system'));
    expect(r).toMatchObject({ added: 0, problem: 'The bank only lets an account be read a few times a day when nobody is there, and today\'s turns are used up. NewBooks tries again tomorrow.' }); expect(data().length).toBe(before + 1);
    expect((await feedFor(w.as('manager'), w.bank))?.feed).toMatchObject({ problem: r.problem, failing_since: null }); expect(await tasks(w, 'feed_failing')).toEqual([]);
    expect((await fetchFeeds(w.as('system'))).problem).toBeNull(); expect((await feedFor(w.as('manager'), w.bank))?.feed.problem).toBeNull();
  });
  it('tells somebody once nothing has come for three days, and stops telling them when it comes again', async () => {
    const { w } = await ready(); bank().down = true;
    expect((await fetchFeeds(w.as('system'))).problem).toBe('The bank isn\'t answering just now. NewBooks tries again later.'); expect((await feedFor(w.as('manager'), w.bank))?.feed.failing_since).toBe(DAY); expect(await tasks(w, 'feed_failing')).toEqual([]);
    w.at(addDays(DAY, 3)); await fetchFeeds(w.as('system'));
    expect(await tasks(w, 'feed_failing')).toEqual([{ kind: 'feed_failing', title: 'No lines have come from Tarn Valley Bank for Business Current since 16 Nov 2026', detail: 'The bank isn\'t answering just now. NewBooks tries again later.', priority: 'high', due_on: null, assignee_role: 'finance_manager' }]);
    bank().down = false; await fetchFeeds(w.as('system')); expect(await tasks(w, 'feed_failing')).toEqual([]); expect((await feedFor(w.as('manager'), w.bank))?.feed).toMatchObject({ problem: null, failing_since: null });
  });
  it('forgets its keys when the bank has taken its permission away, and asks somebody to connect again', async () => {
    const { w, link } = await ready(); bank().next = 'gone';
    expect((await fetchFeeds(w.as('system'))).problem).toBe('The bank no longer lets NewBooks read this account. Somebody has to connect it again.');
    expect(await linkOf(w.as('manager'), link)).toMatchObject({ status: 'lapsed', problem: 'The bank no longer lets NewBooks read its accounts.' }); expect((await w.db.q('select secret from connections where id = $1', [link]))[0].secret).toBeNull();
    expect(await tasks(w, 'reconnect')).toMatchObject([{ title: 'Connect to Tarn Valley Bank again', priority: 'high' }]);
    const before = near.seen.length; await fetchFeeds(w.as('system')); expect(near.seen.length).toBe(before);
  });
  it('carries on from where it stopped when the bank is connected again, without asking which account is which', async () => {
    const { w, link, feed, saver } = await ready(), mgr = w.as('manager');
    await placeFeed(mgr, saver.id, 'none'); happen(bank(), 'acc-current', [{ date: addDays(DAY, -1), text: 'TAKINGS', amount: 75_00 }]); await fetchFeeds(w.as('system'));
    bank().next = 'gone'; await fetchFeeds(w.as('system')); expect(await linkOf(mgr, link)).toMatchObject({ status: 'lapsed' });
    happen(bank(), 'acc-current', [{ date: DAY, text: 'RENT', amount: -900_00 }]);
    const again = await finish(mgr, await agree(await connectBank(mgr)));
    expect(again.link.id).not.toBe(link); await afterAgreeing(mgr, again.link.id, HOME);
    const [now, ...rest] = await bankLinks(mgr); expect(rest).toEqual([]);
    expect(now.feeds.map((f) => [f.name, f.bank_account_id, f.ignored, f.from_day, f.fetched_to])).toEqual([['Business Current', w.bank, false, feed.from_day, DAY], ['Instant Saver', null, true, null, null]]);
    // What happened at the bank while nothing could be read is on the statement, once.
    expect((await lines(w)).map((l) => l.description)).toEqual(['TAKINGS', 'RENT']); expect(await linkOf(mgr, link)).toMatchObject({ status: 'off' }); expect(await tasks(w)).toEqual([]);
    expect((await trail(w, 'connection')).at(-1)).toBe('manager: Tarn Valley Bank was connected again, and its accounts carry on from where they stopped');
  });
  it('takes what the bank will give when it won\'t go back far enough, and asks for a file for the rest', async () => {
    const { w, feed } = await ready({ details: false }), mgr = w.as('manager'), far = addDays(DAY, -150), reach = addDays(DAY, -89);
    happen(bank(), 'acc-current', [{ date: addDays(DAY, -120), text: 'OLD RENT', amount: -900_00 }, { date: addDays(DAY, -30), text: 'RENT', amount: -900_00 }]);
    // Somebody signed in an hour ago, and a bank only gives its older lines in the first few minutes.
    bank().agreed = new Date(Date.parse(`${DAY}T${new Date().toISOString().slice(11)}`) - 3_600_000).toISOString();
    await placeFeed(mgr, feed.id, { bankId: w.bank, from: far });
    expect((await lines(w)).map((l) => l.description)).toEqual(['RENT']); expect((await feedFor(mgr, w.bank))?.feed).toMatchObject({ from_day: reach, fetched_to: DAY, differs_since: DAY });
    expect(await tasks(w, 'feed_gap')).toEqual([{ kind: 'feed_gap', title: `Import a statement for Current account from 19 Jun 2026 to 18 Aug 2026`, detail: 'Tarn Valley Bank only gives lines from that far back in the first few minutes after somebody signs in, and that time had passed. The feed now starts on 19 Aug 2026.', priority: 'high', due_on: null, assignee_role: 'finance_assistant' }]);
    // The file fills the days before, and from then on the bank's balance is what the lines come to.
    expect(await importStatement(w.as('assistant'), w.bank, [{ date: addDays(DAY, -120), description: 'RENT PAID', amount: -900_00 }])).toMatchObject({ added: 1, fed: 0 }); expect(await tasks(w, 'feed_gap')).toEqual([]);
    await fetchFeeds(w.as('system')); expect((await feedFor(mgr, w.bank))?.feed.differs_since).toBeNull();
  });
  it('says so when the bank\'s balance isn\'t what the lines here come to', async () => {
    const { w } = await ready(); bank().accounts[0].opening = 250_00;
    happen(bank(), 'acc-current', [{ date: DAY, text: 'TAKINGS', amount: 100_00 }]); await fetchFeeds(w.as('system'));
    expect((await feedFor(w.as('manager'), w.bank))?.feed).toMatchObject({ balance: 350_00, differs_since: DAY }); expect(await tasks(w, 'feed_differs')).toEqual([]);
    // A balance can run ahead of its lines for a day or two. After three, somebody is asked to look.
    w.at(addDays(DAY, 3)); await fetchFeeds(w.as('system'));
    expect(await tasks(w, 'feed_differs')).toEqual([{ kind: 'feed_differs', title: 'Tarn Valley Bank and the statement here differ by £250.00 for Current account', detail: 'Tarn Valley Bank says £350.00 is in the account, and the lines here come to £100.00. Lines from before the feed began on 19 Aug 2026 may be missing, or the balance the account began with may be wrong.', priority: 'normal', due_on: null, assignee_role: 'finance_assistant' }]);
    await w.db.q('update bank_accounts set opening_balance = 25000 where id = $1', [w.bank]); await fetchFeeds(w.as('system')); expect(await tasks(w, 'feed_differs')).toEqual([]);
  });
});

describe('the 90 days', () => {
  it('are on somebody\'s list two weeks before they end, and carry on when that person says so', async () => {
    const { w, link } = await ready(), ends = addDays(DAY, 89);
    w.at(addDays(ends, -15)); await sweep(w.as('system')); expect(await tasks(w, 'agree_again')).toEqual([]);
    w.at(addDays(ends, -14)); await sweep(w.as('system'));
    expect(await tasks(w, 'agree_again')).toEqual([{ kind: 'agree_again', title: 'Let Tarn Valley Bank go on sharing with NewBooks', detail: 'Its 90 days end on 13 Feb 2027. Say that it may carry on, and nothing stops.', priority: 'normal', due_on: ends, assignee_role: 'finance_manager' }]);
    await expect(carryBankOn(w.as('accountant'), link)).rejects.toThrow(/role/);
    const before = near.seen.length, r = await carryBankOn(w.as('manager'), link, HOME), sent = JSON.parse(near.seen.slice(before).find((s) => s.path.endsWith('/api/connections/extend'))!.body);
    expect(r).toEqual({ state: 'done', ends: addDays(DAY, 89) });
    // The provider is told that the person said yes, and who they are. That is all it is told about them.
    expect(sent).toMatchObject({ user_has_reconfirmed_consent: true, client_id: 'our-id', client_secret: 'our-secret', redirect_uri: 'https://books.example/api/connect/back', user: { id: w.as('manager').userId, name: 'manager', email: expect.stringMatching(/^manager\..+@test\.example$/) } }); expect(Object.keys(sent.user).sort()).toEqual(['email', 'id', 'name']);
    expect(await tasks(w, 'agree_again')).toEqual([]); expect((await trail(w, 'connection')).at(-1)).toBe('manager: Tarn Valley Bank may go on sharing its accounts until 13 Feb 2027');
  });
  it('send the person to sign in again at a bank that wants it', async () => {
    const { w, link } = await ready(), mgr = w.as('manager'); bank().next = 'sign in';
    const r = await carryBankOn(mgr, link, HOME);
    expect(r.state).toBe('go'); if (r.state !== 'go') return;
    expect(r.to.startsWith(`${near.url}/bank_feed/agree?`)).toBe(true);
    const done = await finish(mgr, await agree(r.to)); expect(done.link.id).toBe(link); expect(done.back).toBe('/banking/feeds');
    expect(await afterAgreeing(mgr, link, HOME)).toBe('Tarn Valley Bank may go on sharing until 13 Feb 2027.'); expect((await bankLinks(mgr))).toHaveLength(1);
  });
  it('stop the lines when they end, and nothing is asked that would end the agreement for good', async () => {
    const { w, link } = await ready(), mgr = w.as('manager'), ends = addDays(DAY, 89);
    w.at(addDays(ends, 1)); happen(bank(), 'acc-current', [{ date: DAY, text: 'TAKINGS', amount: 75_00 }]);
    // The practice bank has had the agreement for 91 days by now.
    bank().agreed = new Date(Date.parse(bank().agreed!) - 91 * 86_400_000).toISOString();
    const before = near.seen.length, r = await fetchFeeds(w.as('system'));
    expect(r).toMatchObject({ added: 0, accounts: 0, problem: 'The 90 days that Tarn Valley Bank lets its accounts be read for ended on 13 Feb 2027.' }); expect(near.seen.length).toBe(before);
    await sweep(w.as('system')); expect(near.seen.length).toBe(before);
    expect(await linkOf(mgr, link)).toMatchObject({ status: 'on' }); expect((await w.db.q('select secret from connections where id = $1', [link]))[0].secret).not.toBeNull();
    expect(await tasks(w, 'agree_again')).toEqual([{ kind: 'agree_again', title: 'Let Tarn Valley Bank go on sharing with NewBooks', detail: 'Its 90 days ended on 13 Feb 2027, and nothing has come since. Say that it may carry on.', priority: 'high', due_on: ends, assignee_role: 'finance_manager' }]);
    // It can still be carried on, and what happened meanwhile comes at once.
    expect((await carryBankOn(mgr, link, HOME)).state).toBe('done'); expect((await lines(w)).map((l) => l.description)).toEqual(['TAKINGS']); expect(await tasks(w, 'agree_again')).toEqual([]);
  });
});

describe('stopping', () => {
  it('tells the provider to forget the bank, forgets the keys, and keeps the lines that came', async () => {
    const { w, link, feed } = await ready(), mgr = w.as('manager');
    happen(bank(), 'acc-current', [{ date: DAY, text: 'TAKINGS', amount: 75_00 }]); await fetchFeeds(w.as('system'));
    await expect(stopBank(w.as('accountant'), link)).rejects.toThrow(/role/);
    expect(await stopBank(mgr, link)).toEqual({ name: 'Tarn Valley Bank', told: true });
    expect(near.seen.at(-1)).toMatchObject({ method: 'DELETE', path: '/bank_feed/delete' }); expect(bank().agreed).toBeNull();
    expect(await linkOf(mgr, link)).toMatchObject({ status: 'off' }); expect(await bankLinks(mgr)).toEqual([]); expect(await feedFor(mgr, w.bank)).toBeNull(); expect(await tasks(w)).toEqual([]);
    expect((await lines(w)).map((l) => l.description)).toEqual(['TAKINGS']); expect(feed.id).toBeTruthy();
    expect((await trail(w, 'connection')).at(-1)).toBe('manager: Disconnected from Tarn Valley Bank');
  });
  it('still forgets everything here when the provider can\'t be told', async () => {
    const { w, link } = await ready(); bank().down = true;
    expect(await stopBank(w.as('manager'), link)).toEqual({ name: 'Tarn Valley Bank', told: false }); expect(await linkOf(w.as('manager'), link)).toMatchObject({ status: 'off' });
  });
});

describe('a demonstration', () => {
  it('has a practice bank with the accounts that are kept here, and nothing leaves it', async () => {
    const w = await world({ today: DAY }), mgr = w.as('manager');
    await w.db.q("update organisations set settings = settings || '{\"demo\": true}' where id = $1", [w.org.id]);
    for (const who of ['manager', 'assistant', 'system']) w.as(who).org.settings = { ...w.as(who).org.settings, demo: true };
    await w.db.q("update bank_accounts set sort_code = '40-11-22', account_number = '00123456' where id = $1", [w.bank]);
    await importStatement(w.as('assistant'), w.bank, [{ date: addDays(DAY, -5), description: 'TAKINGS', amount: 75_00 }]);
    const put = settings({ NEWBOOKS_STAND_IN: '', NEWBOOKS_KEY: '', NEWBOOKS_URL: '', TRUELAYER_CLIENT_ID: '', TRUELAYER_CLIENT_SECRET: '' }), before = near.seen.length;
    try {
      expect(feedsClosed(mgr)).toBeNull();
      const to = await connectBank(mgr); expect(to.startsWith('/connect/practice?service=bank_feed&')).toBe(true);
      const r = await practise(mgr, 'bank_feed', new Request(`${PRACTICE}/bank_feed/agree?${to.split('&').slice(1).join('&')}&answer=yes`)), q = Object.fromEntries(new URL(r.headers.get('location')!, 'https://x.example').searchParams);
      const { link } = await finish(mgr, q);
      // The reserve account has no number here yet, so somebody has to say that the practice bank's one is it. The saver isn't kept here at all.
      expect(await afterAgreeing(mgr, link.id)).toBe('Connected to Practice Bank. One account is one that is kept here, and its lines now come by themselves. 2 accounts are waiting for you to say which bank account they are.');
      // The practice bank already had the line that was imported, and the feed starts the day after it.
      expect((await feedFor(mgr, w.bank))?.feed).toMatchObject({ from_day: addDays(DAY, -4), balance: 75_00, differs_since: null });
      await meanwhile<PracticeBank>(mgr, 'bank_feed', (s) => happen(s, '40112200123456', [{ date: DAY, text: 'CARD 4471 CORNER CAFE', amount: -6_20 }]));
      expect(await fetchFeeds(w.as('assistant'))).toMatchObject({ added: 1, problem: null }); expect((await lines(w)).map((l) => l.description)).toEqual(['TAKINGS', 'CARD 4471 CORNER CAFE']);
      expect(near.seen.length).toBe(before);
    } finally { put(); }
  });
});
