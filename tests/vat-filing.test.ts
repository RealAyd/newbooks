import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { agree, settings, standIns } from './stand-in';
import { type World, freshDb, invariants, world } from './world';
import { serverHeaders, webHeaders } from '@/server/connect/hmrc';
import { begin, finish, linkTo } from '@/server/connect/links';
import type { Ctx } from '@/server/context';
import { sweep } from '@/server/domain/automation';
import { captureInvoice } from '@/server/domain/payables';
import { createSale } from '@/server/domain/receivables';
import { finaliseVat, nextVatPeriod, pastReturns } from '@/server/domain/tax';
import { type Filing, askAfter, askHmrc, atHmrc, checkHeaders, connectVat, dueOf, fileVat, vatBody, vatFilings, vatLink } from '@/server/domain/vat-filing';

const DAY = '2026-10-14', QUARTER = { start: '2026-07-01', end: '2026-09-30' };
const period = (start: string, end: string, due: string, key: string, status = 'O') => ({ start, end, due, status, periodKey: key, ...(status === 'F' ? { received: '2026-07-20' } : {}) });
const fresh = () => ({ vrn: '123456789', returns: {}, liabilities: [{ taxPeriod: { from: '2026-04-01', to: '2026-06-30' }, type: 'VAT Return Debit Charge', originalAmount: 1200.5, outstandingAmount: 200.5, due: '2026-08-07' }], payments: [{ amount: 1000, received: '2026-08-05' }], obligations: [period('2026-04-01', '2026-06-30', '2026-08-07', '26A2', 'F'), period(QUARTER.start, QUARTER.end, '2026-11-07', '#003'), period('2026-10-01', '2026-12-31', '2027-02-07', '26A4')] });
let s: Awaited<ReturnType<typeof standIns>>, back: () => void, db: Awaited<ReturnType<typeof freshDb>>;
beforeAll(async () => { db = await freshDb(); s = await standIns({ hmrc_vat: fresh() }, DAY); back = settings({ NEWBOOKS_STAND_IN: s.url, NEWBOOKS_KEY: 'a-key-for-tests-that-is-long-enough-0001', NEWBOOKS_URL: 'https://books.example', HMRC_CLIENT_ID: 'our-id', HMRC_CLIENT_SECRET: 'our-secret' }); });
afterAll(async () => { back(); await s.close(); });

const headers = (c: Ctx) => webHeaders(c, { device: { id: 'beec798b-b366-47fa-b1f8-92cede14a1ce', agent: 'Mozilla/5.0', screens: [{ w: 1920, h: 1080, scale: 1, depth: 24 }], window: { w: 1200, h: 800 }, zone: 60 }, ip: '198.51.100.7', port: null, at: new Date(), email: 'a@b.example' });
const send = (w: World, id: string, who = 'manager'): Promise<Filing> => fileVat(w.as(who), id, { headers: headers(w.as(who)), confirmed: true });
/** A quarter with a sale of £1,000.99 and a purchase of £400.50, both with VAT, finalised and with HMRC connected. */
async function ready(o: { connect?: boolean; finalise?: boolean } = {}): Promise<{ w: World; id: string }> {
  Object.assign(s.state.hmrc_vat, fresh()); delete s.state.hmrc_vat.grants;
  const w = await world({ today: DAY, db });
  await createSale(w.as('assistant'), { customerId: w.customer.main ?? Object.values(w.customer)[0], date: '2026-09-10', lines: [{ description: 'Design', qty: 1, unitPrice: 100_099, taxCode: 'S', accountId: w.acc('4000') }] });
  await captureInvoice(w.as('assistant'), { supplierId: w.supplier.clean, supplierRef: 'BW-1', invoiceDate: '2026-09-28', departmentId: w.dept('OPS'), lines: [{ description: 'Cleaning', qty: 1, unitPrice: 40_050, taxCode: 'S', accountId: w.acc('7100') }] });
  await w.db.q("update ap_invoices set status = 'posted' where org_id = $1 and status = 'posted'", [w.org.id]);
  if (o.connect !== false) await finish(w.as('manager'), await agree(await connectVat(w.as('manager'))));
  return { w, id: o.finalise === false ? '' : await finaliseVat(w.as('manager'), QUARTER.start, QUARTER.end) };
}
const tasks = (w: World) => w.db.q<{ kind: string; title: string; assignee_role: string; due_on: string }>("select kind, title, assignee_role, due_on from tasks where org_id = $1 and status = 'open' and kind in ('finish_vat','file_vat') order by kind, title", [w.org.id]);

describe('the nine boxes', () => {
  it('go in pounds and pence, with whole pounds in the last four', () => {
    const b = { box1: 20_020, box2: 0, box3: 20_020, box4: 8_010, box5: 12_010, box6: 100_099, box7: 40_050, box8: 0, box9: 0 };
    expect(vatBody('#003', b)).toEqual({ periodKey: '#003', vatDueSales: 200.2, vatDueAcquisitions: 0, totalVatDue: 200.2, vatReclaimedCurrPeriod: 80.1, netVatDue: 120.1, totalValueSalesExVAT: 1000, totalValuePurchasesExVAT: 400, totalValueGoodsSuppliedExVAT: 0, totalAcquisitionsExVAT: 0, finalised: true });
  });
  it('never send a minus for what comes back, and drop pence towards nothing', () => { const b = vatBody('26A1', { box1: 100, box2: 0, box3: 100, box4: 30_000, box5: -29_900, box6: -150, box7: 99, box8: 0, box9: 0 }); expect(b.netVatDue).toBe(299); expect(b.totalValueSalesExVAT).toBe(-1); expect(Object.is(b.totalValuePurchasesExVAT, 0)).toBe(true); });
});

describe('HMRC\'s dates', () => {
  it('come with what is owed and paid', async () => {
    const { w } = await ready({ finalise: false }), a = await askHmrc(w.as('manager'), headers(w.as('manager')));
    expect(a.periods.map((p) => [p.end, p.status, p.due])).toEqual([['2026-06-30', 'F', '2026-08-07'], ['2026-09-30', 'O', '2026-11-07'], ['2026-12-31', 'O', '2027-02-07']]);
    expect(a.owed).toEqual([{ from: '2026-04-01', to: '2026-06-30', what: 'VAT Return Debit Charge', amount: 120_050, left: 20_050, due: '2026-08-07' }]); expect(a.paid).toEqual([{ amount: 100_000, on: '2026-08-05' }]);
    expect(atHmrc(await vatLink(w.as('manager')))).toEqual(a); expect(dueOf(a, '2026-09-30')).toBe('2026-11-07'); expect(dueOf(null, '2026-09-30')).toBe('2026-11-07');
  });
  it('need a VAT number that could be one', async () => { const w = await world({ today: DAY, vat: null }); await expect(connectVat(w.as('manager'))).rejects.toThrow('Add your VAT number'); await w.db.q("update organisations set vat_number = 'GB123' where id = $1", [w.org.id]); await expect(connectVat({ ...w.as('manager'), org: { ...w.org, vat_number: 'GB123' } })).rejects.toThrow('nine digits'); });
  it('are refused for somebody else\'s number, in words', async () => { const { w } = await ready({ finalise: false }); s.state.hmrc_vat.vrn = '999999999'; await expect(askHmrc(w.as('manager'), headers(w.as('manager')))).rejects.toThrow('doesn\'t let this Government Gateway account see that VAT number'); });
  it('remind people to finish a return, and then to send it', async () => {
    const { w } = await ready({ finalise: false }); expect(await tasks(w)).toEqual([]);
    await sweep(w.as('system')); expect(await tasks(w)).toEqual([{ kind: 'finish_vat', title: 'Finalise the VAT return to 30 Sept 2026', assignee_role: 'management_accountant', due_on: '2026-11-07' }]);
    expect(s.seen.at(-1)!.headers['gov-client-connection-method']).toBe('BATCH_PROCESS_DIRECT');
    const id = await finaliseVat(w.as('accountant'), QUARTER.start, QUARTER.end); expect(await tasks(w)).toEqual([{ kind: 'file_vat', title: 'Send the VAT return to 30 Sept 2026 to HMRC', assignee_role: 'finance_manager', due_on: '2026-11-07' }]);
    await send(w, id); expect(await tasks(w)).toEqual([]); await sweep(w.as('system')); expect(await tasks(w)).toEqual([]);
  });
  it('aren\'t chased by the daily round when nothing is due and it asked this week', async () => {
    const { w, id } = await ready(); await send(w, id); s.state.hmrc_vat.obligations = s.state.hmrc_vat.obligations.filter((o: any) => o.end < DAY); await askHmrc(w.as('manager'), headers(w.as('manager')));
    const n = s.seen.length; await sweep(w.as('system')); expect(s.seen.length).toBe(n);
  });
});

describe('what HMRC is told about a device', () => {
  it('can be checked by HMRC\'s test service, and only there', async () => {
    const { w } = await ready({ connect: false, finalise: false }), c = w.as('manager'), n = s.seen.length;
    expect(await checkHeaders(c, headers(c))).toEqual({ fine: true, said: [] }); expect(s.seen.slice(n).map((x) => x.path)).toEqual(['/hmrc_vat/token', '/hmrc_vat/api/test/fraud-prevention-headers/validate']);
    expect(new URLSearchParams(s.seen[n].body).get('grant_type')).toBe('client_credentials'); expect(s.seen[n + 1].headers['gov-client-connection-method']).toBe('WEB_APP_VIA_SERVER');
    const { 'Gov-Client-Timezone': _, ...without } = headers(c); expect(await checkHeaders(c, without)).toEqual({ fine: false, said: ['gov-client-timezone: Value is missing or not in the right form'] });
    await expect(checkHeaders(w.as('assistant'), headers(c))).rejects.toThrow('doesn\'t allow');
    const real = settings({ NEWBOOKS_STAND_IN: '' }); await expect(checkHeaders(c, headers(c))).rejects.toThrow('HMRC only checks this on its test service.'); real();
    expect(s.seen).toHaveLength(n + 4);
  });
});

describe('sending a return', () => {
  it('sends what was finalised, once, and keeps HMRC\'s receipt', async () => {
    const { w, id } = await ready(), f = await send(w, id);
    expect(f).toMatchObject({ status: 'accepted', practice: false, test: true, by: 'manager', title: 'VAT return for 1 Jul 2026 to 30 Sept 2026' }); expect(f.reference).toMatch(/^\d{12}$/); expect(f.receipt).toMatch(/^[0-9a-f-]{36}$/); expect(f.answer.chargeRefNumber).toBeTruthy();
    const [r] = await pastReturns(w.as('manager')), had = s.state.hmrc_vat.returns['#003'];
    expect([had.vatDueSales, had.vatReclaimedCurrPeriod, had.netVatDue, had.totalValueSalesExVAT]).toEqual([r.boxes.box1 / 100, r.boxes.box4 / 100, r.boxes.box5 / 100, 1000]);
    await expect(send(w, id)).rejects.toThrow('HMRC already has this return'); expect(atHmrc(await vatLink(w.as('manager')))!.periods.find((p) => p.end === '2026-09-30')!.status).toBe('F');
    const said = (await w.db.q<{ summary: string }>("select summary from audit_log where org_id = $1 and entity_type = 'vat_return' order by id", [w.org.id])).map((x) => x.summary); expect(said[0]).toContain('Not sent to HMRC yet'); expect(said[1]).toBe('VAT return for 1 Jul 2026 to 30 Sept 2026 sent to HMRC'); expect(said[2]).toContain('HMRC accepted the VAT return');
    expect((await w.db.q("select seconds_saved from automation_log where org_id = $1 and kind = 'vat_filed'", [w.org.id]))).toEqual([{ seconds_saved: 900 }]); expect(await invariants(w)).toEqual({ ok: true, why: [] });
  });
  it('needs the declaration, the right role and a connection', async () => {
    const { w, id } = await ready(), c = w.as('manager'); await expect(fileVat(c, id, { headers: headers(c), confirmed: false })).rejects.toThrow('Confirm the declaration'); await expect(send(w, id, 'accountant')).rejects.toThrow('doesn\'t allow'); expect(s.state.hmrc_vat.returns).toEqual({});
    const v = await ready({ connect: false }); await expect(send(v.w, v.id)).rejects.toThrow('Connect to HMRC first');
  });
  it('can be done by an accountant in practice', async () => { const { w, id } = await ready(); expect((await send(w, id, 'practice')).status).toBe('accepted'); });
  it('goes once when two people press the button together', async () => {
    const { w, id } = await ready(), r = await Promise.allSettled([send(w, id), send(w, id, 'director')]);
    expect(r.map((x) => x.status).sort()).toEqual(['fulfilled', 'rejected']); expect(s.seen.filter((x) => x.method === 'POST' && x.path.endsWith('/returns') && x.body.includes('#003')).length).toBeGreaterThan(0); expect((await vatFilings(w.as('manager'))).size).toBe(1);
    expect(await w.db.q("select status from filings where org_id = $1", [w.org.id])).toEqual([{ status: 'accepted' }]);
  });
  it('isn\'t sent for dates HMRC doesn\'t expect, and says which it does', async () => { const { w, id } = await ready(); s.state.hmrc_vat.obligations = [period('2026-08-01', '2026-10-31', '2026-12-07', '26B1')]; await expect(send(w, id)).rejects.toThrow('HMRC isn\'t expecting a return for 1 Jul 2026 to 30 Sept 2026. It is waiting for 1 Aug 2026 to 31 Oct 2026.'); expect((await vatFilings(w.as('manager'))).size).toBe(0); });
  it('goes by HMRC\'s own dates, whatever quarters the year suggests', async () => {
    const { w } = await ready({ finalise: false }), c = w.as('manager'); expect(await nextVatPeriod(c)).toEqual(QUARTER); s.state.hmrc_vat.obligations = [period('2026-05-01', '2026-07-31', '2026-09-07', '26A9', 'F'), period('2026-08-01', '2026-10-31', '2026-12-07', '26B1')];
    await askHmrc(c, headers(c)); expect(await nextVatPeriod(c)).toEqual({ start: '2026-08-01', end: '2026-10-31' });
    // A return that other software sent, for dates these books cover, is finished here first so that its invoices aren't counted twice.
    s.state.hmrc_vat.obligations = [period('2026-07-01', '2026-09-30', '2026-11-07', '26A3', 'F'), period('2026-10-01', '2026-12-31', '2027-02-07', '26A4')]; await askHmrc(c, headers(c)); expect(await nextVatPeriod(c)).toEqual(QUARTER);
    await sweep(w.as('system')); expect(await tasks(w)).toEqual([]);
  });
  it('isn\'t sent when HMRC already has one from somewhere else', async () => { const { w, id } = await ready(); s.state.hmrc_vat.obligations[1].status = 'F'; s.state.hmrc_vat.obligations[1].received = '2026-10-02'; await expect(send(w, id)).rejects.toThrow('received on 2 Oct 2026. It wasn\'t sent from here.'); });
  it('can\'t be changed or removed once it was sent', async () => {
    const { w, id } = await ready(), f = await send(w, id);
    for (const q of ["update filings set body = '{}' where id = $1", "update filings set status = 'refused' where id = $1", "update filings set receipt = 'x' where id = $1", 'delete from filings where id = $1']) await expect(w.db.q(q, [f.id])).rejects.toThrow('NB:');
  });
});

describe('when no answer comes back', () => {
  it('HMRC is asked at once, and nothing is sent twice', async () => {
    const { w, id } = await ready(); s.state.hmrc_vat.next = 'lost'; const n = s.seen.length, f = await send(w, id);
    expect(f.status).toBe('accepted'); expect(f.receipt).toBeNull(); expect(s.seen.slice(n).filter((x) => x.method === 'POST' && x.path.endsWith('/returns'))).toHaveLength(1); await expect(send(w, id)).rejects.toThrow('already has this return');
  });
  it('it stays open while HMRC can\'t say, and can\'t be sent again meanwhile', async () => {
    const { w, id } = await ready(); s.state.hmrc_vat.next = 'away'; const f = await send(w, id); expect(f).toMatchObject({ status: 'unknown', answered_at: null });
    await expect(send(w, id)).rejects.toThrow('its answer isn\'t known yet'); expect((await askAfter(w.as('manager'), id, headers(w.as('manager')))).status).toBe('unknown');
    // HMRC can take until the next morning to show a return, so it is only given up on later.
    await w.db.q('alter table filings disable trigger filing_guard'); await w.db.q("update filings set sent_at = sent_at - interval '1 day' where id = $1", [f.id]); await w.db.q('alter table filings enable trigger filing_guard');
    const later = await askAfter(w.as('manager'), id, headers(w.as('manager'))); expect(later.status).toBe('refused'); expect(later.problem).toContain('it can be sent again'); expect((await send(w, id)).status).toBe('accepted');
  });
  it('the daily round asks by itself', async () => {
    const { w, id } = await ready(); s.state.hmrc_vat.next = 'away'; await send(w, id); s.state.hmrc_vat.returns['#003'] = Object.fromEntries(Object.entries(JSON.parse((await vatFilings(w.as('manager'))).get(id)!.body)).filter(([k]) => k !== 'finalised'));
    await sweep(w.as('system')); expect((await vatFilings(w.as('manager'))).get(id)!.status).toBe('accepted'); expect(await tasks(w)).toEqual([]);
  });
  it('a return with other figures there is not mistaken for this one', async () => {
    const { w, id } = await ready(); s.state.hmrc_vat.next = 'away'; const f = await send(w, id); s.state.hmrc_vat.returns['#003'] = { ...JSON.parse(f.body), netVatDue: 1, finalised: undefined };
    const r = await askAfter(w.as('manager'), id, headers(w.as('manager'))); expect(r.status).toBe('refused'); expect(r.problem).toContain('with different figures');
  });
});

describe('a demonstration', () => {
  it('only ever reaches the practice copy inside NewBooks', async () => {
    const w = await world({ today: DAY }); await w.db.q("update organisations set settings = settings || '{\"demo\":true}' where id = $1", [w.org.id]);
    await createSale(w.as('assistant'), { customerId: Object.values(w.customer)[0], date: '2026-09-10', lines: [{ description: 'Design', qty: 1, unitPrice: 100_000, taxCode: 'S', accountId: w.acc('4000') }] });
    const org = { ...w.org, settings: { ...w.org.settings, demo: true } }, c = { ...w.as('manager'), org }, n = s.seen.length;
    const put = settings({ NEWBOOKS_KEY: '', NEWBOOKS_URL: '' }), to = await begin(c, 'hmrc_vat', { account: '123456789', back: '/tax/vat' }); expect(to.startsWith('/connect/practice?service=hmrc_vat&')).toBe(true);
    const { practise } = await import('@/server/connect/practice'), r = await practise(c, 'hmrc_vat', new Request(`https://practice.invalid/hmrc_vat/agree?${to.split('?')[1]}&answer=yes`));
    const { link } = await finish(c, Object.fromEntries(new URL(r.headers.get('location')!, 'http://x').searchParams)); put(); expect(link).toMatchObject({ practice: true, status: 'on' });
    const a = await askHmrc(c, await serverHeaders(c)); expect(a.periods.at(-1)!.status).toBe('O'); const id = await finaliseVat(c, a.periods.find((p) => p.status === 'O')!.start, a.periods.find((p) => p.status === 'O')!.end);
    const f = await fileVat(c, id, { headers: headers(c), confirmed: true }); expect(f).toMatchObject({ status: 'accepted', practice: true, test: false }); expect(s.seen.length).toBe(n); expect((await linkTo(c, 'hmrc_vat'))!.practice).toBe(true);
  });
});
