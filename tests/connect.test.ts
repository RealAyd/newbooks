import { createServer } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { agree, settings, standIns } from './stand-in';
import { type World, world } from './world';
import { deviceFrom, isPublic, serverHeaders, webHeaders } from '@/server/connect/hmrc';
import { begin, call, calls, disconnect, finish, linkTo, links, occasions, tendLinks } from '@/server/connect/links';
import { Outside, reach } from '@/server/connect/reach';
import { lock, seal, stale, unlock, unseal } from '@/server/connect/seal';
import { missing } from '@/server/connect/services';
import { inTx } from '@/server/context';

const KEY = 'a-key-for-tests-that-is-long-enough-0001', DAY = '2026-10-14';
let w: World, s: Awaited<ReturnType<typeof standIns>>, back: () => void;
beforeAll(async () => {
  w = await world({ today: DAY });
  s = await standIns({ hmrc_vat: { vrn: '123456789', obligations: [], returns: {}, liabilities: [], payments: [] } }, DAY);
  back = settings({ NEWBOOKS_STAND_IN: s.url, NEWBOOKS_KEY: KEY, NEWBOOKS_URL: 'https://books.example', HMRC_CLIENT_ID: 'our-id', HMRC_CLIENT_SECRET: 'our-secret' });
});
afterAll(async () => { back(); await s.close(); });
const connect = async (who = 'manager') => finish(w.as(who), await agree(await begin(w.as(who), 'hmrc_vat', { account: '123456789', name: 'HMRC for VAT GB123456789', back: '/tax/vat' })));
const raw = () => w.db.q<{ secret: string; expires_at: string }>("select secret, expires_at from connections where org_id = $1 and status = 'on'", [w.org.id]);
const HEADERS = async () => ({ accept: 'application/vnd.hmrc.1.0+json', ...(await serverHeaders(w.as('manager'))) });
const ask = async () => call(w.as('manager'), (await linkTo(w.as('manager'), 'hmrc_vat'))!.id, { what: 'Ask', path: '/organisations/vat/123456789/obligations?status=O', headers: await HEADERS() });

describe('keys that are kept', () => {
  it('can be opened again, and only for the record they belong to', () => {
    const text = 'a secret with £ and é in it', sealed = seal(text, 'org/one');
    expect(sealed).not.toContain('secret'); expect(unseal(sealed, 'org/one')).toBe(text); expect(seal(text, 'org/one')).not.toBe(sealed);
    expect(() => unseal(sealed, 'org/two')).toThrow('couldn\'t be opened');
    const [v, id, data] = sealed.split('.'); expect(() => unseal([v, id, `${data.slice(0, -3)}AAA`].join('.'), 'org/one')).toThrow('couldn\'t be opened');
  });
  it('still open after the server\'s key is changed, while the old one is there', () => {
    const sealed = seal('kept', 'x'), put = settings({ NEWBOOKS_KEY: 'another-key-for-tests-that-is-long-enough', NEWBOOKS_KEY_BEFORE: KEY });
    expect(unseal(sealed, 'x')).toBe('kept'); expect(stale(sealed)).toBe(true); expect(stale(seal('kept', 'x'))).toBe(false); put();
    const gone = settings({ NEWBOOKS_KEY: 'another-key-for-tests-that-is-long-enough' });
    expect(() => unseal(sealed, 'x')).toThrow('no longer has'); gone();
  });
  it('are refused by a server that has no key of its own, or one too short to be safe', () => {
    for (const k of ['', 'short']) { const put = settings({ NEWBOOKS_KEY: k }); expect(() => seal('x', 'y')).toThrow('NEWBOOKS_KEY'); expect(missing('hmrc_vat', w.org)).toContain('NEWBOOKS_KEY'); put(); }
    expect(missing('hmrc_vat', w.org)).toBeNull();
  });
  it('are not locked for the practice copies, which have nothing to protect', () => { const put = settings({ NEWBOOKS_KEY: '' }); expect(unlock(lock('x', 'y', true), 'y')).toBe('x'); put(); });
});

describe('connecting', () => {
  it('is only for people who may', async () => { await expect(begin(w.as('accountant'), 'hmrc_vat', { back: '/' })).rejects.toThrow('doesn\'t allow'); await expect(begin(w.as('assistant'), 'hmrc_vat', { back: '/' })).rejects.toThrow('doesn\'t allow'); });
  it('sends the person to the other service with everything it asks for, and never the secret', async () => {
    const u = new URL(await begin(w.as('manager'), 'hmrc_vat', { account: '123456789', back: '/tax/vat' })), q = u.searchParams;
    expect(u.pathname).toBe('/hmrc_vat/agree'); expect(q.get('client_id')).toBe('our-id'); expect(q.get('scope')).toBe('read:vat write:vat'); expect(q.get('redirect_uri')).toBe('https://books.example/api/connect/back'); expect(q.get('code_challenge_method')).toBe('S256'); expect(u.href).not.toContain('our-secret');
  });
  it('keeps the keys locked, and notes who did it', async () => {
    const { link, back: to } = await connect();
    expect(to).toBe('/tax/vat'); expect(link).toMatchObject({ status: 'on', account: '123456789', practice: false, by: 'manager', ends_on: '2028-04-14' });
    const [{ secret }] = await raw(), g = s.state.hmrc_vat.grants, known = [...Object.keys(g.access), ...g.renew];
    expect(known).toHaveLength(2); for (const k of known) expect(secret).not.toContain(k);
    const all = JSON.stringify(await w.db.q('select * from outside_calls')) + JSON.stringify(await w.db.q('select * from audit_log')) + JSON.stringify(await links(w.as('manager')));
    for (const k of [...known, 'our-secret']) expect(all).not.toContain(k);
    expect((await w.db.q("select summary from audit_log where action = 'connected'"))[0].summary).toBe('Connected to HMRC for VAT GB123456789, for testing');
  });
  it('works once, for the person and organisation that started it', async () => {
    const q = await agree(await begin(w.as('manager'), 'hmrc_vat', { back: '/' })); await expect(finish(w.as('director'), q)).rejects.toThrow('started by someone else');
    await expect(finish(w.as('manager'), q)).rejects.toThrow('used already'); await expect(finish(w.as('manager'), { state: 'made-up', code: 'x' })).rejects.toThrow('used already');
    const other = await world({ db: w.db, name: 'Other Ltd' }), r = await agree(await begin(w.as('manager'), 'hmrc_vat', { back: '/' }));
    await expect(finish({ ...w.as('manager'), org: other.org }, r)).rejects.toThrow('another organisation');
  });
  it('says so when the person didn\'t agree, and connects nothing', async () => {
    await expect(finish(w.as('manager'), await agree(await begin(w.as('manager'), 'hmrc_vat', { account: '999999999', back: '/' }), 'no'))).rejects.toThrow('You didn\'t agree on HMRC\'s page, so nothing has been connected.');
    expect(await linkTo(w.as('manager'), 'hmrc_vat', '999999999')).toBeNull();
  });
  it('is one link for each account, however often it is done', async () => { await connect('director'); expect(await links(w.as('manager'), 'hmrc_vat')).toHaveLength(1); });
});

describe('calling another service', () => {
  it('uses the key, and notes the call without it', async () => {
    const r = await ask(); expect(r.status).toBe(404); expect(r.body.code).toBe('NOT_FOUND');
    const [c] = await calls(w.as('manager'), 1); expect(c).toMatchObject({ what: 'Ask', status: 404, method: 'GET' }); expect(c.address).toContain('/organisations/vat/123456789/obligations?status=O');
  });
  it('renews a key that is running out, once, even when several people need it together', async () => {
    await w.db.q("update connections set expires_at = now() where org_id = $1", [w.org.id]);
    const before = s.seen.filter((x) => x.path.endsWith('/token')).length, all = await Promise.all([ask(), ask(), ask()]);
    expect(all.map((r) => r.status)).toEqual([404, 404, 404]); expect(s.seen.filter((x) => x.path.endsWith('/token')).length - before).toBe(1);
  });
  it('renews a key that stopped working early', async () => { s.state.hmrc_vat.grants.access = {}; expect((await ask()).status).toBe(404); });
  it('waits and tries again when it was asked too fast', async () => { s.state.hmrc_vat.next = 'busy'; expect((await ask()).status).toBe(404); expect((await calls(w.as('manager'), 2)).map((c) => c.status)).toEqual([404, 429]); });
  it('asks somebody to connect again when the other side has ended it, and stops trying', async () => {
    const id = (await linkTo(w.as('manager'), 'hmrc_vat'))!.id; s.state.hmrc_vat.grants = { codes: {}, access: {}, renew: [] };
    await expect(ask()).rejects.toThrow('no longer lets NewBooks in'); expect((await linkTo(w.as('manager'), 'hmrc_vat'))!.status).toBe('lapsed'); expect(await w.db.q('select secret from connections where id = $1', [id])).toEqual([{ secret: null }]);
    expect((await w.db.q("select title, assignee_role from tasks where kind = 'reconnect' and status = 'open'"))).toEqual([{ title: 'Connect to HMRC for VAT GB123456789 again', assignee_role: 'finance_manager' }]);
    const n = s.seen.length; await expect(ask()).rejects.toThrow('Connect to HMRC for VAT GB123456789 again'); expect(s.seen.length).toBe(n);
    await connect(); expect((await linkTo(w.as('manager'), 'hmrc_vat'))!.id).toBe(id); expect((await w.db.q("select 1 from tasks where kind = 'reconnect' and status = 'open'"))).toHaveLength(0);
  });
  it('is shown as one thing that happened, without the hiccups that were put right', () => {
    const c = (at: string, what: string, o = {}) => ({ at: `2026-10-14T${at}Z`, service: 'hmrc_vat' as const, what, method: 'GET', address: 'x', status: 200, ms: 5, problem: null, reference: null, by: 'Grace', ...o });
    const got = occasions([c('09:00:09', 'VAT paid'), c('09:00:08', 'VAT owed'), c('09:00:06', 'keys for this connection'), c('09:00:05', 'VAT owed', { status: 401, problem: 'No' }), c('08:00:00', 'VAT owed', { by: null, status: 503, problem: 'Away' }), c('07:59:59', 'keys for this connection', { by: 'Tom' })]);
    expect(got.map((o) => [o.at.slice(11, 19), o.by, o.what, o.problem, o.calls.length])).toEqual([['09:00:05', 'Grace', 'VAT owed and VAT paid', null, 4], ['08:00:00', null, 'VAT owed', 'Away', 1], ['07:59:59', 'Tom', 'Keys for this connection', null, 1]]);
  });
  it('leaves out what only followed something up', () => {
    const c = (at: string, what: string) => ({ at: `2026-10-14T${at}Z`, service: 'hmrc_online' as const, what, method: 'POST', address: 'x', status: 200, ms: 5, problem: null, reference: null, by: 'Tom' }), said = (...xs: string[]) => occasions(xs.map((x, i) => c(`09:00:0${i}`, x)).reverse()).map((o) => [o.what, o.calls.length]);
    expect(said('the report of pay on 28 Nov 2026', 'the answer to the report of pay on 28 Nov 2026', 'clearing away an answer')).toEqual([['The report of pay on 28 Nov 2026', 3]]);
    // Followed up by itself later, that is all there was.
    expect(said('the answer to the report of pay on 28 Nov 2026')).toEqual([['The answer to the report of pay on 28 Nov 2026', 1]]);
    expect(said('the answer to the report of pay on 28 Nov 2026', 'clearing away an answer')).toEqual([['The answer to the report of pay on 28 Nov 2026', 2]]);
    expect(said('clearing away an answer')).toEqual([['Clearing away an answer', 1]]);
  });
  it('is never done inside a change', async () => { await expect(inTx(w.as('manager'), async (c) => { await call(c, (await linkTo(c, 'hmrc_vat'))!.id, { what: 'x', path: '/' }); })).rejects.toThrow('inside a change'); });
  it('tells what surely didn\'t arrive from what might have', async () => {
    const slow = createServer((q) => { q.on('data', () => undefined).on('end', () => q.socket.destroy()); }); await new Promise<void>((d) => slow.listen(0, '127.0.0.1', d));
    const url = `http://127.0.0.1:${(slow.address() as { port: number }).port}/x`, send = (o: object) => reach(w.as('manager'), 'hmrc_vat', { what: 'Send', url, practice: false, ...o }).then(() => null, (e) => e as Outside);
    const lost = await send({ method: 'POST', json: {} }); expect(lost).toMatchObject({ unknown: true }); expect(lost!.message).toContain('isn\'t known whether this arrived');
    const n = (await calls(w.as('manager'), 50)).length; expect(await send({ method: 'POST', json: {}, again: true })).toMatchObject({ unknown: false }); expect((await calls(w.as('manager'), 50)).length - n).toBe(3);
    await new Promise<void>((d) => slow.close(() => d())); expect(await send({ method: 'POST', json: {} })).toMatchObject({ unknown: false, message: 'HMRC for VAT couldn\'t be reached. Try again in a few minutes.' });
  });
  it('refuses a stand-in that isn\'t on this computer', async () => { const put = settings({ NEWBOOKS_STAND_IN: 'http://elsewhere.example:80' }); await expect(begin(w.as('manager'), 'hmrc_vat', { back: '/' })).rejects.toThrow('on this computer'); put(); });
});

describe('the end of an agreement', () => {
  it('is announced a month before, and asks again when it comes', async () => {
    const l = (await linkTo(w.as('manager'), 'hmrc_vat'))!; await tendLinks(w.as('system')); expect(await w.db.q("select 1 from tasks where kind = 'reconnect' and status = 'open'")).toHaveLength(0);
    w.at('2028-03-20'); await tendLinks(w.as('system')); expect(await w.db.q("select detail, due_on from tasks where kind = 'reconnect' and status = 'open'")).toEqual([{ detail: 'The agreement ends on 14 Apr 2028. Agree again before then, and nothing stops.', due_on: '2028-04-14' }]);
    w.at('2028-04-14'); await tendLinks(w.as('system')); expect((await linkTo(w.as('manager'), 'hmrc_vat'))).toMatchObject({ id: l.id, status: 'lapsed' }); w.at(DAY);
  });
  it('can be brought about by a person, and the keys are forgotten', async () => {
    const { link } = await connect(); await expect(disconnect(w.as('assistant'), link.id)).rejects.toThrow('doesn\'t allow'); await disconnect(w.as('director'), link.id);
    expect(await w.db.q('select status, secret from connections where id = $1', [link.id])).toEqual([{ status: 'off', secret: null }]); await expect(call(w.as('manager'), link.id, { what: 'x', path: '/' })).rejects.toThrow('has ended'); await expect(disconnect(w.as('director'), link.id)).rejects.toThrow('already ended');
  });
});

describe('what HMRC is told about the device', () => {
  const page = JSON.stringify({ agent: 'Mozilla/5.0 (X11) Tést', screens: [{ w: 1920, h: 1080, scale: 1.25, depth: 24 }], window: { w: 1256, h: 803 }, zone: 60 }), id = 'beec798b-b366-47fa-b1f8-92cede14a1ce';
  it('is written the way HMRC asks', () => {
    const put = settings({ NEWBOOKS_PUBLIC_IP: '203.0.113.6' }), at = new Date('2026-10-14T09:30:05.120Z'), c = w.as('manager');
    const h = webHeaders(c, { device: deviceFrom(page, id, 'x')!, ip: '198.51.100.7', port: '51234', at, email: 'grace+vat@example.com', second: { at: '2026-10-14T08:00:00.000Z', ref: 'abc' } }); put();
    expect(h).toEqual({
      'Gov-Client-Connection-Method': 'WEB_APP_VIA_SERVER', 'Gov-Client-Browser-JS-User-Agent': 'Mozilla/5.0 (X11) Tst', 'Gov-Client-Device-ID': id, 'Gov-Client-Multi-Factor': 'type=TOTP&timestamp=2026-10-14T08%3A00%3A00.000Z&unique-reference=abc',
      'Gov-Client-Public-IP': '198.51.100.7', 'Gov-Client-Public-IP-Timestamp': '2026-10-14T09:30:05.120Z', 'Gov-Client-Public-Port': '51234', 'Gov-Client-Screens': 'width=1920&height=1080&scaling-factor=1.25&colour-depth=24', 'Gov-Client-Timezone': 'UTC+01:00',
      'Gov-Client-User-IDs': `newbooks=grace%2Bvat%40example.com&newbooks-id=${c.userId}`, 'Gov-Client-Window-Size': 'width=1256&height=803', 'Gov-Vendor-Forwarded': 'by=203.0.113.6&for=198.51.100.7', 'Gov-Vendor-Public-IP': '203.0.113.6', 'Gov-Vendor-Product-Name': 'NewBooks', 'Gov-Vendor-Version': 'newbooks=1.0.0',
    });
  });
  it('leaves out what can\'t be known, and never makes it up', () => {
    const h = webHeaders(w.as('manager'), { device: deviceFrom(page, id, 'x')!, ip: '192.168.1.20', port: '443', at: new Date(), email: 'a@b.example' });
    for (const k of ['Gov-Client-Public-IP', 'Gov-Client-Public-IP-Timestamp', 'Gov-Client-Public-Port', 'Gov-Vendor-Forwarded', 'Gov-Vendor-Public-IP', 'Gov-Client-Multi-Factor']) expect(h[k]).toBeUndefined();
    for (const bad of ['', 'x', '{}', page.replace('1920', '0'), page.replace('"zone":60', '"zone":9999'), page.replace('803', '"803"')]) expect(deviceFrom(bad, id, 'x')).toBeNull();
  });
  it('knows a public address from a private one', () => {
    for (const ip of ['8.8.8.8', '198.51.100.0', '172.32.0.1', '::ffff:8.8.4.4', '2a00:1450::1']) expect([ip, isPublic(ip)]).toEqual([ip, true]);
    for (const ip of ['10.0.0.1', '127.0.0.1', '172.16.5.4', '192.168.0.1', '169.254.1.1', '100.64.0.1', '::1', 'fe80::1', 'fd00::1', '::ffff:10.0.0.1', '', null, '300.1.1.1', 'localhost']) expect([ip, isPublic(ip)]).toEqual([ip, false]);
  });
  it('says it was this server, with the same number each time, when nobody is there', async () => { const a = await serverHeaders(w.as('system')), b = await serverHeaders(w.as('system')); expect(a['Gov-Client-Connection-Method']).toBe('BATCH_PROCESS_DIRECT'); expect(a['Gov-Client-Device-ID']).toBe(b['Gov-Client-Device-ID']); expect(a['Gov-Client-User-IDs']).toContain(`newbooks=${w.org.id}`); });
});
