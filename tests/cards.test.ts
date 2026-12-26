import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { settings, standIns } from './stand-in';
import { type World, invariants, world } from './world';
import { linkOf, links } from '@/server/connect/links';
import type { PracticeStripe, StripeMove } from '@/server/connect/practice/stripe';
import { sweep } from '@/server/domain/automation';
import { importStatement, reconcile } from '@/server/domain/banking';
import { cardLink, cardsClosed, connectCards, fetchFeeds, isCardBalance, stopCards } from '@/server/domain/feeds';
import { createSale } from '@/server/domain/receivables';
import { addDays } from '@/lib/dates';

const DAY = '2026-11-16', KEY = 'a-key-for-tests-that-is-long-enough-0005', OURS = 'rk_live_51AbCdEfGhIjKlMnOp';
let near: Awaited<ReturnType<typeof standIns>>, back: () => void;
beforeAll(async () => { near = await standIns({ stripe: { key: OURS, moves: [] } satisfies PracticeStripe }, DAY); back = settings({ NEWBOOKS_STAND_IN: near.url, NEWBOOKS_KEY: KEY, NEWBOOKS_URL: 'https://books.example' }); });
afterAll(async () => { back(); await near.close(); });
const there = (): PracticeStripe => near.state.stripe, asked = (part: string) => near.seen.filter((s) => decodeURIComponent(s.path).includes(part));
const at = (day: string, time = '10:15:00') => Math.floor(Date.parse(`${day}T${time}Z`) / 1000);
const charge = (n: number, day: string, amount: number, fee: number, o: { name?: string; note?: string; meta?: Record<string, string>; time?: string } = {}): StripeMove => ({ id: `txn_${n}`, type: 'charge', amount, fee, created: at(day, o.time), description: o.note ?? null, source: { id: `ch_${n}`, object: 'charge', description: o.note ?? null, billing_details: { name: o.name ?? null }, metadata: o.meta ?? {} } });
const payout = (n: number, day: string, amount: number): StripeMove => ({ id: `txn_${n}`, type: 'payout', amount: -amount, fee: 0, created: at(day, '06:00:00'), description: 'STRIPE PAYOUT', source: { id: `po_${n}`, object: 'payout' } });

const lines = (w: World, bank: string) => w.db.q<{ date: string; description: string; amount: number; matched: string | null }>('select t.date, t.description, t.amount::int as amount, t.match_note as matched from bank_transactions t where t.org_id = $1 and t.bank_account_id = $2 order by t.date, t.amount desc, t.description', [w.org.id, bank]);
const tasks = async (w: World) => (await w.db.q<{ kind: string; title: string }>("select kind, title from tasks where org_id = $1 and status = 'open' and kind in ('feed_failing','feed_differs','reconnect') order by kind", [w.org.id])).map((t) => `${t.kind}: ${t.title}`);
const trail = async (w: World, entity: string) => (await w.db.q<{ summary: string; actor_name: string }>('select summary, actor_name from audit_log where org_id = $1 and entity_type = $2 order by at, id', [w.org.id, entity])).map((a) => `${a.actor_name}: ${a.summary}`);
/** A business with two invoices out, whose customers pay by card. */
async function ready(moves: (sales: { a: string; b: string }) => StripeMove[] = () => []): Promise<{ w: World; a: { id: string; number: string }; b: { id: string; number: string } }> {
  const w = await world({ today: DAY }), sale = (customer: string, price: number) => createSale(w.as('assistant'), { customerId: w.customer[customer], date: addDays(DAY, -20), lines: [{ description: 'Design', qty: 1, unitPrice: price, taxCode: 'S', accountId: w.acc('4000') }] });
  const a = await sale('harbour', 1_000_00), b = await sale('council', 250_00);
  near.state.stripe = { key: OURS, moves: moves({ a: a.number, b: b.number }) } satisfies PracticeStripe; near.seen.length = 0;
  return { w, a, b };
}
const status = async (w: World, id: string) => (await w.db.q<{ status: string; paid: number }>('select status, paid::int as paid from ar_invoices where id = $1', [id]))[0];

describe('connecting Stripe', () => {
  it('only takes a key that can do nothing but read, and tries it before keeping it', async () => {
    const { w } = await ready(), c = w.as('manager'), from = addDays(DAY, -10), banks = async () => (await w.db.q('select 1 from bank_accounts where org_id = $1', [w.org.id])).length, had = await banks();
    await expect(connectCards(w.as('assistant'), { key: OURS, payoutsTo: w.bank, from })).rejects.toThrow('doesn\'t allow this');
    await expect(connectCards(c, { key: 'sk_live_51AbCdEfGhIjKlMnOp', payoutsTo: w.bank, from })).rejects.toThrow('That is a secret key, which can do anything in your Stripe account. NewBooks only reads, so make a restricted key there with read access and nothing more. It starts rk_.');
    await expect(connectCards(c, { key: 'pk_live_51AbCdEfGhIjKlMnOp', payoutsTo: w.bank, from })).rejects.toThrow('That is a publishable key');
    await expect(connectCards(c, { key: 'hello', payoutsTo: w.bank, from })).rejects.toThrow('Paste the restricted key that Stripe gave you. It starts rk_live_.');
    await expect(connectCards(c, { key: OURS, payoutsTo: w.bank, from: addDays(DAY, 1) })).rejects.toThrow('Enter the first day to bring in, no later than today.');
    await expect(connectCards(c, { key: OURS, payoutsTo: '00000000-0000-4000-8000-000000000000', from })).rejects.toThrow('Choose the bank account that Stripe pays out to.');
    expect(near.seen).toEqual([]);
    // A key that Stripe doesn't know, and one that hasn't been allowed to read, are refused in Stripe's own words. Nothing is kept of either.
    await expect(connectCards(c, { key: 'rk_live_someOtherKey1234', payoutsTo: w.bank, from })).rejects.toThrow('Stripe doesn\'t know that key. It may have been deleted there.');
    there().lacks = ['balance'];
    await expect(connectCards(c, { key: OURS, payoutsTo: w.bank, from })).rejects.toThrow('The key isn\'t allowed to read what NewBooks needs. Give it read access to the balance, balance transactions and charges, and nothing more. Stripe says: The provided key \'rk_live_***\' does not have the required permissions for this endpoint on account \'acct_practice\'. Having the \'rak_balance_read\' permission would allow this request to continue.');
    expect([await links(c, 'stripe'), await cardLink(c), await banks()]).toEqual([[], null, had]);
    // The key goes as Stripe asks for it, with the version of its API that NewBooks was written for, and is only ever used to read.
    expect(asked('/v1/balance').map((s) => [s.method, s.headers.authorization, s.headers['stripe-version']])).toEqual(Array(2).fill(['GET', expect.stringMatching(/^Basic /), '2026-12-16.endive']));
    expect(Buffer.from(asked('/v1/balance')[1].headers.authorization.slice(6), 'base64').toString()).toBe(`${OURS}:`);
  });

  it('needs the server to be able to lock the key away', async () => {
    const { w } = await ready(), put = settings({ NEWBOOKS_KEY: '', NEWBOOKS_STAND_IN: '' });
    try { expect(cardsClosed(w.as('manager'))).toBe('Whoever runs this server has to set NEWBOOKS_KEY first.'); await expect(connectCards(w.as('manager'), { key: OURS, payoutsTo: w.bank, from: DAY })).rejects.toThrow('NEWBOOKS_KEY'); } finally { put(); }
  });
});

describe('card payments from Stripe', () => {
  it('pays each customer\'s invoice in full, sends the fees to bank charges, and moves a payout to the bank', async () => {
    const { w, a, b } = await ready((n) => [
      charge(1, '2026-11-10', 1_200_00, 18_20, { name: 'Harbour Hotels Ltd', note: `Invoice ${n.a}` }),
      charge(2, '2026-11-11', 300_00, 4_70, { name: 'Eastmere Council', meta: { invoice_number: n.b } }),
      payout(3, '2026-11-12', 1_181_80),
    ]), c = w.as('manager');
    expect(await connectCards(c, { key: OURS, payoutsTo: w.bank, from: '2026-11-01' })).toBe('Connected to Stripe. 5 lines came, and all were matched.');
    const card = (await cardLink(c))!;
    expect([card.link.name, card.bank?.name, card.feed?.from_day, card.feed?.balance]).toEqual(['Stripe', 'Stripe balance', '2026-11-01', 295_30]);
    expect(await lines(w, card.bank!.id)).toEqual([
      { date: '2026-11-10', description: `Card payment from Harbour Hotels Ltd, Invoice ${a.number}`, amount: 1_200_00, matched: expect.stringMatching(/^received as REC-\d+/) },
      { date: '2026-11-10', description: `Stripe fee on card payment from Harbour Hotels Ltd, Invoice ${a.number}`, amount: -18_20, matched: 'posted to 7500 Bank charges by the rule "Stripe fee"' },
      { date: '2026-11-11', description: `Card payment from Eastmere Council, ${b.number}`, amount: 300_00, matched: expect.stringMatching(/^received as REC-\d+/) },
      { date: '2026-11-11', description: `Stripe fee on card payment from Eastmere Council, ${b.number}`, amount: -4_70, matched: 'posted to 7500 Bank charges by the rule "Stripe fee"' },
      { date: '2026-11-12', description: 'Paid out to your bank by Stripe', amount: -1_181_80, matched: `posted to 1200 Current account by the rule "Paid out to your bank by Stripe"` },
    ]);
    // Both invoices are paid in full, though less than that reached the bank.
    expect([await status(w, a.id), await status(w, b.id)]).toEqual([{ status: 'paid', paid: 1_200_00 }, { status: 'paid', paid: 300_00 }]);
    // What the lines come to is what Stripe says is in the balance, so nobody is asked to look.
    expect([(await reconcile(c, card.bank!.id, DAY)).difference, await tasks(w)]).toEqual([0, []]);
    // Two days later the payout reaches the bank, and its line is matched to the move that is already in the books.
    expect(await importStatement(w.as('assistant'), w.bank, [{ date: '2026-11-14', description: 'STRIPE PAYMENTS UK', amount: 1_181_80 }])).toMatchObject({ added: 1, matched: 1 });
    expect((await lines(w, w.bank))[0].matched).toMatch(/^matched to JNL-\d+, Paid out to your bank by Stripe$/);
    expect((await reconcile(c, w.bank, DAY)).difference).toBe(0);
    expect((await trail(w, 'bank_account')).filter((t) => /Stripe/.test(t))).toEqual(['manager: Stripe balance added, as 1220 in the ledger', 'manager: Card payments, fees and payouts now come from Stripe, starting with 1 Nov 2026. Payouts go to Current account', 'manager: 5 lines came from Stripe for Stripe balance, and all were matched']);
    await invariants(w);
  });

  it('matches the bank\'s line straight away when it was there before Stripe was read', async () => {
    const { w } = await ready((n) => [charge(1, '2026-11-10', 1_200_00, 18_20, { name: 'Harbour Hotels Ltd', note: `Invoice ${n.a}` }), payout(2, '2026-11-11', 1_181_80)]), c = w.as('manager');
    await importStatement(w.as('assistant'), w.bank, [{ date: '2026-11-13', description: 'STRIPE PAYMENTS UK', amount: 1_181_80 }]);
    expect((await lines(w, w.bank))[0].matched).toBeNull();
    await connectCards(c, { key: OURS, payoutsTo: w.bank, from: '2026-11-01' });
    expect((await lines(w, w.bank))[0].matched).toMatch(/^matched to JNL-\d+, Paid out to your bank by Stripe$/);
    await invariants(w);
  });

  it('leaves what it can\'t explain to a person, like any line on a statement', async () => {
    const { w, a } = await ready(() => [charge(1, '2026-11-10', 77_00, 1_36, { note: 'Workshop ticket' }), { id: 'txn_2', type: 'refund', amount: -20_00, fee: 0, created: at('2026-11-11'), description: 'REFUND FOR CHARGE (Workshop ticket)', source: { id: 're_2', object: 'refund' } }]), c = w.as('manager');
    // Without a bank account to pay out to there is no rule for payouts, and nothing here names a customer.
    expect(await connectCards(c, { key: OURS, payoutsTo: null, from: '2026-11-01' })).toBe('Connected to Stripe. 3 lines came, and 1 matched.');
    const card = (await cardLink(c))!;
    expect((await lines(w, card.bank!.id)).map((l) => [l.description, l.amount, l.matched])).toEqual([
      ['Card payment, Workshop ticket', 77_00, null], ['Stripe fee on card payment, Workshop ticket', -1_36, 'posted to 7500 Bank charges by the rule "Stripe fee"'], ['Refund, REFUND FOR CHARGE (Workshop ticket)', -20_00, null]]);
    expect((await status(w, a.id)).status).toBe('issued');
  });

  it('takes each change once however often it is read, a hundred at a time, on the day it happened here', async () => {
    const many = Array.from({ length: 7 }, (_, i) => charge(i + 1, addDays('2026-11-02', i), 10_00 + i, 35));
    // Half past eleven at night in the summer is the next day already in Britain.
    const { w } = await ready(() => [...many, charge(20, '2026-07-31', 50_00, 95, { time: '23:30:00' })]), c = w.as('manager');
    there().page = 3;
    expect(await connectCards(c, { key: OURS, payoutsTo: w.bank, from: '2026-08-01' })).toBe('Connected to Stripe. 16 lines came, and 8 matched.');
    const card = (await cardLink(c))!, first = await lines(w, card.bank!.id);
    expect([first.length, first[0].date, first[0].amount]).toEqual([16, '2026-08-01', 50_00]);
    expect(asked('balance_transactions').map((s) => new URLSearchParams(s.path.split('?')[1]).get('starting_after'))).toEqual([null, 'txn_5', 'txn_2']);
    const q = new URLSearchParams(asked('balance_transactions')[0].path.split('?')[1]);
    expect([q.get('created[gte]'), q.get('created[lt]'), q.get('currency'), q.get('limit'), q.getAll('expand[]')]).toEqual([String(at('2026-07-31', '00:00:00')), String(at('2026-11-18', '00:00:00')), 'gbp', '100', ['data.source']]);
    there().moves.push(charge(30, '2026-11-15', 42_00, 83));
    expect(await fetchFeeds(w.as('assistant'))).toMatchObject({ added: 2, matched: 1, problem: null });
    expect(await fetchFeeds(w.as('assistant'))).toMatchObject({ added: 0, problem: null });
    expect((await lines(w, card.bank!.id)).length).toBe(18);
  });

  it('comes every morning by itself, and says when Stripe and the statement disagree', async () => {
    const { w } = await ready((n) => [charge(1, '2026-11-10', 1_200_00, 18_20, { note: `Invoice ${n.a}` })]), c = w.as('manager');
    await connectCards(c, { key: OURS, payoutsTo: w.bank, from: '2026-11-01' });
    w.at('2026-11-17'); there().moves.push(charge(2, '2026-11-15', 300_00, 4_70, { note: 'Something' }));
    await sweep(w.as('system'));
    const card = (await cardLink(w.as('manager')))!;
    expect([(await lines(w, card.bank!.id)).length, card.feed?.balance, card.feed?.differs_since]).toEqual([4, 1_477_10, null]);
    // A payment from before the feed began is in Stripe's balance and not on the statement here.
    there().moves.push(charge(3, '2026-10-01', 60_00, 1_10));
    for (const day of ['2026-11-18', '2026-11-19', '2026-11-20', '2026-11-21']) { w.at(day); await sweep(w.as('system')); }
    expect(await tasks(w)).toEqual(['feed_differs: Stripe and the statement here differ by £58.90 for Stripe balance']);
  });

  it('asks for a new key when Stripe no longer knows this one, and carries on from where it stopped', async () => {
    const { w } = await ready((n) => [charge(1, '2026-11-10', 1_200_00, 18_20, { note: `Invoice ${n.a}` })]), c = w.as('manager');
    await connectCards(c, { key: OURS, payoutsTo: w.bank, from: '2026-11-01' });
    const before = (await cardLink(c))!;
    there().key = 'rk_live_theNewOne567890'; there().moves.push(charge(2, '2026-11-15', 90_00, 1_55, { note: 'Later' }));
    expect((await fetchFeeds(w.as('assistant'))).problem).toBe('Stripe no longer lets NewBooks in, because the agreement ended or was withdrawn. Connect to Stripe again.');
    expect([(await linkOf(c, before.link.id))!.status, await tasks(w)]).toEqual(['lapsed', ['reconnect: Connect to Stripe again']]);
    expect(await connectCards(c, { key: 'rk_live_theNewOne567890', payoutsTo: w.bank, from: '2026-11-01' })).toBe('Connected to Stripe. 2 lines came, and 1 matched.');
    const now = (await cardLink(c))!;
    // The same account in the books, starting after the last line that was already there.
    expect([now.bank!.id, now.feed!.from_day, (await lines(w, now.bank!.id)).length, await tasks(w)]).toEqual([before.bank!.id, '2026-11-11', 4, []]);
  });

  it('forgets the key when it is stopped, and what came stays', async () => {
    const { w } = await ready((n) => [charge(1, '2026-11-10', 1_200_00, 18_20, { note: `Invoice ${n.a}` })]), c = w.as('manager');
    await connectCards(c, { key: OURS, payoutsTo: w.bank, from: '2026-11-01' });
    const card = (await cardLink(c))!;
    await expect(stopCards(w.as('assistant'))).rejects.toThrow('doesn\'t allow this');
    await stopCards(c);
    expect([await cardLink(c), (await linkOf(c, card.link.id))!.status, (await lines(w, card.bank!.id)).length]).toEqual([null, 'off', 2]);
    expect((await w.db.q('select secret from connections where id = $1', [card.link.id]))[0].secret).toBeNull();
    near.seen.length = 0; await sweep(w.as('system'));
    expect(near.seen).toEqual([]);
    await expect(stopCards(c)).rejects.toThrow('Stripe isn\'t connected.');
  });

  it('has a practice copy for the demonstration, where the two newest invoices are paid by card', async () => {
    const { w, a, b } = await ready();
    await w.db.q("update organisations set settings = settings || '{\"demo\": true}' where id = $1", [w.org.id]);
    const c = { ...w.as('manager'), org: { ...w.org, settings: { ...w.org.settings, demo: true } } };
    near.seen.length = 0;
    expect(await connectCards(c, { key: 'rk_test_practice123', payoutsTo: w.bank, from: addDays(DAY, -10) })).toBe('Connected to Stripe. 5 lines came, and all were matched.');
    const card = (await cardLink(c))!;
    expect([card.link.practice, card.link.name, (await status(w, a.id)).status, (await status(w, b.id)).status, isCardBalance(card.bank!), isCardBalance({ name: 'Current account' })]).toEqual([true, 'Stripe', 'paid', 'paid', true, false]);
    // Nothing left the demonstration.
    expect(near.seen).toEqual([]);
    await invariants(w);
  });

  it('keeps the key locked, and never shows it', async () => {
    const { w } = await ready(), c = w.as('manager');
    await connectCards(c, { key: OURS, payoutsTo: w.bank, from: DAY });
    const everything = JSON.stringify([await w.db.q('select * from connections where org_id = $1', [w.org.id]), await w.db.q('select * from audit_log where org_id = $1', [w.org.id]), await w.db.q('select * from outside_calls where org_id = $1', [w.org.id]), await cardLink(c)]);
    expect(everything.includes(OURS) || everything.includes(Buffer.from(`${OURS}:`).toString('base64'))).toBe(false);
  });
});
