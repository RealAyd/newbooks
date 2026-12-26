import { afterEach, describe, expect, it } from 'vitest';
import { freshDb } from './world';
import { dayOf, moment, today } from '@/lib/dates';

const pin = (d?: string) => { if (d) process.env.NEWBOOKS_TODAY = d; else delete process.env.NEWBOOKS_TODAY; };
const uk = (at: string | Date) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', hourCycle: 'h23', hour: '2-digit', minute: '2-digit' }).format(new Date(at));
const near = (a: string | Date, b: string | Date) => expect(Math.abs(new Date(a).getTime() - new Date(b).getTime())).toBeLessThan(5_000);

describe('the time that goes on records', () => {
  afterEach(() => pin());
  it('is the real one on an ordinary server', async () => {
    const db = await freshDb(), [{ at }] = await db.q('select nb_now() as at');
    near(at, new Date()); near(at, moment()); expect(dayOf(at)).toBe(today());
  });
  // Winter and summer, because the UK's clocks are an hour apart and one of the two always differs from the real date.
  it.each(['2026-12-25', '2027-06-30'])('stays on %s for a server that is kept there, at the time of day it is now', async (day) => {
    pin(day);
    const db = await freshDb(), [{ at, on }] = await db.q('select nb_now() as at, nb_day(nb_now()) as on');
    expect([on, dayOf(at), today()]).toEqual([day, day, day]); near(at, moment()); expect([uk(new Date()), uk(new Date(Date.now() - 60_000))]).toContain(uk(at));
    // Other transactions on the same server, and other connections, keep it too.
    expect((await db.tx((t) => t.q('select nb_day(nb_now()) as on')))[0].on).toBe(day);
    expect(await Promise.all([1, 2, 3, 4].map(async () => (await db.q('select nb_day(nb_now()) as on'))[0].on))).toEqual([day, day, day, day]);
  });
  it('gives way to the time an event sets for itself while the demonstration loads', async () => {
    pin('2026-12-25');
    const db = await freshDb();
    await db.tx(async (t) => { await t.q("select set_config('newbooks.now', '2026-05-01 09:30:00+00', true)"); expect((await t.q('select nb_now() as at'))[0].at).toBe('2026-05-01T09:30:00.000Z'); });
    expect((await db.q('select nb_day(nb_now()) as on'))[0].on).toBe('2026-12-25');
  });
  it('takes nothing but a date', async () => {
    pin("2026-12-25'; drop table users; --");
    const db = await freshDb(); near((await db.q('select nb_now() as at'))[0].at, new Date());
  });
});
