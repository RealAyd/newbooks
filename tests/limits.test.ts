import { afterEach, beforeAll, afterAll, describe, expect, it, vi } from 'vitest';
import { fakeClaude, say, withAi } from './claude';
import { type World, freshDb, world } from './world';
import { ask } from '@/server/assistant';
import type { Db } from '@/server/db/client';
import { within } from '@/server/limits';
import { sweep } from '@/server/domain/automation';
import { deliver, reading, sendDraft, upload } from '@/server/domain/mail';
import { askAbout, portal } from '@/server/domain/portal';
import { addMember, ctxFor } from '@/server/org';
import { TOO_MANY } from '@/lib/unsent';

const invoice = (ref: string) => ({ kind: 'invoice', supplierName: 'Northlight Displays Ltd', vatNumber: 'GB 987 6543 21', ref, date: '2026-10-09', due: null, poNumber: null, creditsRef: null, lines: [{ description: '27 inch monitor', quantity: '2', unitPrice: '185.00', net: '370.00', vatPercent: '20' }], net: '370.00', vat: '74.00', gross: '444.00', currency: 'GBP', vatInPounds: null });
const photo = (n: number) => ({ name: `photo ${n}.png`, bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, n]) });
/** As if the day were over. */
const nextDay = (db: Db) => db.q("update tries set ends = now() - interval '1 second'");
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe('what one organisation can send to Claude in a day', () => {
  let db: Db, w: World, f: Awaited<ReturnType<typeof fakeClaude>>;
  beforeAll(async () => { db = await freshDb(); w = await world({ db }); await db.q(`update organisations set settings = settings || '{"ai":true}' where id = $1`, [w.org.id]); f = await fakeClaude(); });
  afterEach(async () => { f.reset(); await db.q('delete from tries'); });
  afterAll(async () => { await f.stop(); await db.close(); });
  const ai = (who: string) => withAi(w.as(who));

  it('stops at its allowance, reads the rest by rules and says so, then reads them again the next day', async () => {
    vi.stubEnv('NEWBOOKS_AI_DAILY', '3'); let n = 0; f.script = Array.from({ length: 6 }, () => () => say(JSON.stringify(invoice(`ND-${++n}`)))());
    const r = await upload(ai('assistant'), Array.from({ length: 6 }, (_, i) => photo(i))); expect(f.sent).toHaveLength(3); expect(r.filter((x) => x.invoiceId)).toHaveLength(3);
    const left = r.filter((x) => !x.invoiceId); expect(left.every((x) => x.said.includes('Claude has read as many papers as it may today'))).toBe(true);
    // Opening one tries again, and changes nothing while the day's allowance is used up. The daily round is no different.
    expect((await reading(ai('assistant'), left[0]!.documentId!)).problems).toContain('Claude has read as many papers as it may today, so NewBooks read this one with its own rules.'); await sweep(ai('system')); expect(f.sent).toHaveLength(3);
    await nextDay(db); await sweep(ai('system')); expect(f.sent).toHaveLength(6);
    expect(await db.q("select count(*) as n from ap_invoices where supplier_ref like 'ND-%'")).toEqual([{ n: 6 }]); expect(await db.q("select 1 from tasks where kind = 'review_document' and status = 'open'")).toEqual([]);
    // Nothing is left to read, so a third day costs nothing.
    await nextDay(db); await sweep(ai('system')); expect(f.sent).toHaveLength(6);
  });
  it('lets everybody together use only so much, however many organisations there are', async () => {
    vi.stubEnv('NEWBOOKS_AI_DAILY_ALL', '2'); const quiet = vi.spyOn(console, 'warn').mockImplementation(() => {}), others = [await world({ db, name: 'Second Ltd' }), await world({ db, name: 'Third Ltd' }), await world({ db, name: 'Fourth Ltd' }), await world({ db, name: 'Fifth Ltd' })];
    f.script = Array.from({ length: 4 }, () => say('Nothing to report.')); const t = []; for (const o of others) t.push(await ask(withAi(o.as('manager')), 'What is owed?'));
    expect(f.sent).toHaveLength(2); expect(t.map((x) => x.engine)).toEqual(['claude', 'claude', 'rules', 'rules']); expect(t[2]!.answer.note).toBe('Claude has been used as much as it may be today, so NewBooks answered this one with its own rules.');
    // Whoever runs the server is told once. An organisation that got nothing keeps its own allowance.
    expect(quiet).toHaveBeenCalledTimes(1); expect(await db.q("select n from tries where what = 'claude' and who = $1", [`org:${others[3]!.org.id}`])).toEqual([{ n: 0 }]);
  });
  it('answers sixty questions an hour, even when they all come at once', async () => {
    f.script = Array.from({ length: 80 }, () => say('Nothing to report.')); const all = await Promise.all(Array.from({ length: 80 }, (_, i) => ask(ai('director'), `What is owed? ${i}`)));
    expect(f.sent).toHaveLength(60); expect(all.filter((x) => x.engine === 'rules').map((x) => x.answer.note)).toEqual(Array(20).fill('Your organisation has asked Claude a lot of questions in the last hour, so NewBooks answered this one with its own rules.'));
  });
});

describe('how much can be emailed in a day', () => {
  let db: Db, w: World;
  beforeAll(async () => { db = await freshDb(); w = await world({ db }); });
  afterEach(async () => { await db.q('delete from tries'); await db.q('delete from messages'); });
  afterAll(() => db.close());
  const write = (to: World, n: number, status = 'queued') => db.q("insert into messages (org_id, direction, kind, from_addr, to_addr, subject, body, status, prepared_by, on_date, queued_at) select $1, 'out', 'enquiry_reply', 'x@y.example', 'to@y.example', 'Number ' || lpad(i::text, 3, '0'), 'Hello', $3, 'rules', $4, nb_now() from generate_series(1, $2::int) i returning id", [to.org.id, n, status, to.as('manager').today]);
  const said = () => db.q<{ status: string; error: string | null; n: number }>('select status, error, count(*) as n from messages group by status, error order by status desc');

  it('sends its allowance, and keeps the rest to go by themselves', async () => {
    vi.stubEnv('NEWBOOKS_MAIL_DAILY', '3'); await write(w, 7); const out: string[] = [], t = { sendMail: async (m: { subject: string }) => { out.push(m.subject); } };
    // Two rounds at the same moment share one allowance.
    const both = await Promise.all([deliver(w.as('system'), undefined, t), deliver(w.as('system'), undefined, t)]); expect(both[0]! + both[1]!).toBe(3); expect(out).toHaveLength(3); expect(await said()).toEqual([{ status: 'sent', error: null, n: 3 }, { status: 'queued', error: TOO_MANY, n: 4 }]);
    expect(await deliver(w.as('system'), undefined, t)).toBe(0); await nextDay(db); expect(await deliver(w.as('system'), undefined, t)).toBe(3); await nextDay(db); expect(await deliver(w.as('system'), undefined, t)).toBe(1); expect(out).toHaveLength(7); expect(new Set(out).size).toBe(7); expect(await said()).toEqual([{ status: 'sent', error: null, n: 7 }]);
  });
  it('tells somebody who has just approved one that it is waiting', async () => {
    vi.stubEnv('NEWBOOKS_MAIL_DAILY', '0'); const [m] = await write(w, 1, 'draft'); expect(await sendDraft(w.as('assistant'), m!.id, 'Hello')).toBe(false); expect(await said()).toEqual([{ status: 'queued', error: TOO_MANY, n: 1 }]);
  });
  it('counts only what a mail server could take, and nothing from the demonstration', async () => {
    vi.stubEnv('NEWBOOKS_MAIL_DAILY', '2'); const quiet = vi.spyOn(console, 'error').mockImplementation(() => {}); await write(w, 2); const away = { sendMail: async () => { throw Object.assign(new Error('no answer'), { code: 'ETIMEDOUT' }); } };
    for (let i = 0; i < 5; i++) expect(await deliver(w.as('system'), undefined, away)).toBe(0); expect(quiet).toHaveBeenCalledTimes(5); expect(await said()).toEqual([{ status: 'queued', error: 'no answer', n: 1 }, { status: 'queued', error: null, n: 1 }]);
    expect(await deliver(w.as('system'), undefined, { sendMail: async () => {} })).toBe(2);
    const d = await world({ db, name: 'Demo Ltd' }), c = d.as('system'); await write(d, 5); expect(await deliver({ ...c, org: { ...c.org, settings: { demo: true } } })).toBe(5);
  });
  it('is shared by everybody as well', async () => {
    vi.stubEnv('NEWBOOKS_MAIL_DAILY_ALL', '4'); vi.spyOn(console, 'warn').mockImplementation(() => {}); const other = await world({ db, name: 'Other Ltd' }), t = { sendMail: async () => {} }; await write(w, 3); await write(other, 3); expect([await deliver(w.as('system'), undefined, t), await deliver(other.as('system'), undefined, t)]).toEqual([3, 1]);
  });
});

describe('counting', () => {
  it('ends a day at midnight in London, and minutes that long after the first', async () => {
    const db = await freshDb(); await within(db, 'a', 'day', 1, 'day'); await within(db, 'a', 'mins', 1, 15);
    const [d] = await db.q<{ midnight: string; day: number; mins: number }>("select (select (ends at time zone 'Europe/London')::time::text from tries where what = 'day') as midnight, (select extract(epoch from ends - now())::float8 from tries where what = 'day') as day, (select extract(epoch from ends - now())::float8 from tries where what = 'mins') as mins");
    expect(d!.midnight).toBe('00:00:00'); expect(d!.day).toBeGreaterThan(0); expect(d!.day).toBeLessThanOrEqual(25 * 3_600); expect(Math.abs(d!.mins - 900)).toBeLessThan(5); expect(await within(db, 'a', 'mins', 1, 15)).toBe(false); await nextDay(db); expect([await within(db, 'a', 'mins', 1, 15), await within(db, 'a', 'day', 1, 'day')]).toEqual([true, true]);
  });
  it('stops a supplier\'s login at forty a day, however quickly they come', async () => {
    const w = await world(), jo = (await ctxFor(w.db, w.org.id, await addMember(w.as('manager'), { name: 'Jo', email: 'jo@screens.example', role: 'supplier', supplierId: w.supplier.screens, password: 'only for the first time' }), w.as('manager').today))!;
    const all = await Promise.allSettled(Array.from({ length: 46 }, (_, i) => askAbout(jo, null, `Question number ${i}?`))); expect(all.filter((r) => r.status === 'fulfilled')).toHaveLength(40);
    expect(new Set(all.flatMap((r) => (r.status === 'rejected' ? [(r.reason as Error).message] : [])))).toEqual(new Set(['You have sent a lot today. Send the rest tomorrow, or in one email.'])); expect((await portal(jo)).talk).toHaveLength(8);
  });
});
