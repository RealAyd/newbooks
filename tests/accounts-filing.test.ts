import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { World } from './world';
import { firstYear, joinery } from './company';
import { settings, standIns } from './stand-in';
import { readStatus } from '@/server/connect/companies-house';
import { connectWith } from '@/server/connect/links';
import { at, readXml, wordsAt } from '@/server/connect/xml';
import { accountsElsewhere, accountsSent, askHouse, connectHouse, houseClosed, isLost, sayHouseHas, sendAccounts, tendAccounts } from '@/server/domain/accounts-filing';
import { sweep } from '@/server/domain/automation';
import { document, undoApproval } from '@/server/domain/yearly';

const md5 = (s: string) => createHash('md5').update(s).digest('hex'), CODE = { code: ' a1b 2c3 ', wait: 2 }, WHO = { presenter: '123 4567 8901', code: 'pr3s3nt3r', email: 'accounts@marlow.example' };
let near: Awaited<ReturnType<typeof standIns>>, back: () => void;
/** Messages that were meant to be wrong, by their place in what the stand-in saw. */
const meantWrong = new Set<number>();
beforeAll(async () => { near = await standIns({ companies_house: { filed: [], last: {} } }, '2026-04-20'); back = settings({ NEWBOOKS_STAND_IN: near.url, NEWBOOKS_KEY: 'a-key-for-tests-that-is-long-enough-0002' }); });
afterAll(async () => {
  back(); await near.close();
  // `npm run check:house` puts what was really sent through Companies House's own layouts.
  if (process.env.KEEP_MESSAGES) near.seen.forEach((m, i) => { if (!meantWrong.has(i)) writeFileSync(join(process.env.KEEP_MESSAGES!, `sent-house-${String(i + 1).padStart(3, '0')}.xml`), m.body); });
});
const cls = (body: string) => /<Class>(\w+)<\/Class>/.exec(body)![1], filings = () => near.seen.filter((s) => cls(s.body) === 'Accounts');
const tasks = (w: World) => w.db.q<{ title: string; detail: string; due_on: string | null; priority: string }>("select title, detail, due_on, priority from tasks where org_id = $1 and kind = 'send_accounts' and status = 'open'", [w.org.id]);
const trail = async (w: World) => (await w.db.q<{ summary: string }>("select summary from audit_log where org_id = $1 and entity_type = 'filing' order by at, id", [w.org.id])).map((a) => a.summary);
/** Another company with its first year approved and Companies House connected. */
async function ready(number: string, o: { declare?: boolean } = { declare: false }): Promise<{ w: World; accounts: string }> {
  const w = await joinery('2026-04-20');
  await w.db.q('update organisations set company_number = $2 where id = $1', [w.org.id, number]);
  for (const who of ['manager', 'accountant', 'auditor', 'system']) w.as(who).org.company_number = number;
  const { accounts } = await firstYear(w, o);
  await connectHouse(w.as('manager'), WHO);
  return { w, accounts };
}

describe('sending accounts to Companies House', () => {
  let w: World, accounts: string;
  const mgr = () => w.as('manager'), acc = () => w.as('accountant');
  beforeAll(async () => { w = await joinery('2026-04-20'); ({ accounts } = await firstYear(w, { declare: false })); }, 60_000);

  it('is on somebody\'s list from the day the directors approve them', async () => {
    expect(await tasks(w)).toEqual([{ title: 'Send the accounts to 31 Mar 2026 to Companies House', detail: 'The directors have approved them. Companies House needs them by 31 Dec 2026, and charges a penalty when they are late.', due_on: '2026-12-31', priority: 'normal' }]);
    await sweep(w.as('system')); expect(await tasks(w)).toHaveLength(1);
    expect(houseClosed(mgr())).toBeNull();
    await expect(sendAccounts(mgr(), accounts, CODE)).rejects.toThrow('Connect to Companies House first, with the presenter ID and code it gave you.'); await expect(sendAccounts(acc(), accounts, CODE)).rejects.toThrow(/role/);
    expect(await accountsSent(acc(), accounts)).toMatchObject({ all: [], last: null, closed: null, link: null, practice: false });
  });
  it('needs somewhere safe for the presenter\'s code, and a reference for the software, before anything real can go', () => {
    const put = settings({ NEWBOOKS_STAND_IN: '', NEWBOOKS_KEY: '', COMPANIES_HOUSE_PACKAGE: '', COMPANIES_HOUSE_TEST: '' });
    try {
      expect(houseClosed(mgr())).toBe('Whoever runs this server has to set NEWBOOKS_KEY and COMPANIES_HOUSE_PACKAGE first.');
      Object.assign(process.env, { NEWBOOKS_KEY: 'a-key-for-tests-that-is-long-enough-0002' }); expect(houseClosed(mgr())).toBe('Whoever runs this server has to set COMPANIES_HOUSE_PACKAGE first.');
      // Companies House's test service takes software that has no reference of its own yet.
      Object.assign(process.env, { COMPANIES_HOUSE_TEST: 'on' }); expect(houseClosed(mgr())).toBeNull();
    } finally { put(); }
  });
  it('keeps the presenter\'s ID and code sealed, once Companies House has said it knows them', async () => {
    await expect(connectHouse(acc(), WHO)).rejects.toThrow(/role/); await expect(connectHouse(mgr(), { ...WHO, presenter: ' ' })).rejects.toThrow('Enter the presenter ID and the presenter authentication code that Companies House gave you.');
    await expect(connectHouse(mgr(), { ...WHO, email: 'ines+accounts@marlow.example' })).rejects.toThrow(/only takes an email address made of letters, digits, full stops, hyphens and underscores/);
    await expect(connectHouse(mgr(), { ...WHO, code: 'wrong' })).rejects.toThrow('Companies House doesn\'t know that presenter ID and code. Check them against what it sent you. Nothing was kept.');
    expect(await w.db.q('select 1 from connections where org_id = $1', [w.org.id])).toEqual([]);
    const l = await connectHouse(mgr(), WHO);
    expect(l).toMatchObject({ service: 'companies_house', name: 'Companies House', status: 'on', practice: false, settings: { email: 'accounts@marlow.example' }, by: 'manager' });
    const [{ secret }] = await w.db.q<{ secret: string }>('select secret from connections where id = $1', [l.id]);
    expect(secret).not.toMatch(/12345678901|pr3s3nt3r/); expect((await accountsSent(acc(), accounts)).link?.id).toBe(l.id);
    // It was asked about a filing that doesn't exist, which changes nothing there.
    expect(near.seen.map((s) => cls(s.body))).toEqual(['GetSubmissionStatus', 'GetSubmissionStatus']); expect(near.state.companies_house.filed).toEqual([]);
  });
  it('wants the company\'s own code each time', async () => {
    for (const code of ['', 'A1B2C', 'A1B2C3D', 'A1-2C3']) await expect(sendAccounts(mgr(), accounts, { code })).rejects.toThrow('Enter the company\'s authentication code: the six letters and digits that Companies House sent to its registered office.');
    expect(filings()).toHaveLength(0);
  });
  it('go once, as Companies House lays a filing out, and are followed until it accepts them', async () => {
    const f = await sendAccounts(mgr(), accounts, CODE), [m] = filings(), g = readXml(m.body), d = at(g, 'Header/MessageDetails'), head = at(g, 'Body/FormSubmission/FormHeader'), doc = at(g, 'Body/FormSubmission/Document'), get = (k: string) => wordsAt(head, k);
    expect(f).toMatchObject({ status: 'accepted', practice: false, test: true, elsewhere: false, problem: null, title: 'accounts to 31 Mar 2026', by: 'manager', said: { number: '99055512', from: '2025-04-01', to: '2026-03-31', signed: '2026-04-18' } });
    expect([wordsAt(d, 'Class'), wordsAt(d, 'Qualifier'), wordsAt(d, 'GatewayTest'), wordsAt(g, 'Header/SenderDetails/IDAuthentication/SenderID'), wordsAt(g, 'Header/SenderDetails/IDAuthentication/Authentication/Method'), wordsAt(g, 'Header/SenderDetails/IDAuthentication/Authentication/Value'), wordsAt(g, 'Header/SenderDetails/EmailAddress')])
      .toEqual(['Accounts', 'request', '1', md5('12345678901'), 'clear', md5('pr3s3nt3r'), 'accounts@marlow.example']);
    expect(wordsAt(d, 'TransactionID')).toMatch(/^\d{13}$/); expect(f.follow.transaction).toBe(wordsAt(d, 'TransactionID'));
    expect(['CompanyNumber', 'CompanyType', 'CompanyName', 'CompanyAuthenticationCode', 'PackageReference', 'Language', 'FormIdentifier', 'SubmissionNumber'].map(get)).toEqual(['99055512', 'EW', 'MARLOW JOINERY LTD', 'A1B2C3', '0012', 'EN', 'Accounts', f.reference]);
    expect(f.reference).toMatch(/^[0-9A-Z]{6}$/); expect(wordsAt(g, 'Body/FormSubmission/DateSigned')).toBe('2026-04-18');
    expect([wordsAt(doc, 'Date'), wordsAt(doc, 'Filename'), wordsAt(doc, 'ContentType'), wordsAt(doc, 'Category')]).toEqual(['2026-04-18', `accounts-${f.reference}.html`, 'application/xml', 'ACCOUNTS']);
    // What goes is the copy for the public record, exactly as the directors approved it.
    const page = Buffer.from(wordsAt(doc, 'Data')!, 'base64').toString('utf8');
    expect(page).toBe((await document(acc(), accounts, 'public')).html); expect(page.startsWith('<?xml version="1.0"?>\n<html')).toBe(true); expect(page).not.toContain('Draft');
    expect(f.answer.at).toMatch(/^2026-04-20T/); expect(near.seen.slice(2).map((s) => cls(s.body))).toEqual(['Accounts', 'GetSubmissionStatus']);
    expect(await trail(w)).toEqual(['Accounts to 31 Mar 2026 sent to Companies House (its test service)', 'Companies House received the accounts to 31 Mar 2026 (its test service)', 'Companies House accepted the accounts to 31 Mar 2026']);
    expect(await tasks(w)).toEqual([]);
  });
  it('keeps what was sent without the company\'s code, and the code nowhere', async () => {
    const [{ body }] = await w.db.q<{ body: string }>("select body from filings where org_id = $1 and kind = 'accounts'", [w.org.id]), m = filings()[0].body, form = m.slice(m.indexOf('<Body>') + 6, m.indexOf('</Body>'));
    expect(body).toBe(form.replace('<CompanyAuthenticationCode>A1B2C3</CompanyAuthenticationCode>', '<CompanyAuthenticationCode>******</CompanyAuthenticationCode>')); expect(body).toContain('******');
    for (const [table, cols] of [['filings', 'body || answer::text || follow::text || said::text || coalesce(problem, \'\')'], ['outside_calls', 'to_jsonb(outside_calls)::text'], ['audit_log', 'summary || coalesce(detail::text, \'\')'], ['tasks', 'title || coalesce(detail, \'\')'], ['connections', 'to_jsonb(connections)::text']] as const) {
      const [{ n }] = await w.db.q<{ n: number }>(`select count(*)::int as n from ${table} where org_id = $1 and (${cols} ilike '%A1B2C3%' or ${cols} like '%pr3s3nt3r%' or ${cols} like '%12345678901%' or ${cols} like '%${md5('pr3s3nt3r')}%')`, [w.org.id]); expect([table, n]).toEqual([table, 0]);
    }
    expect(await w.db.q<{ what: string }>('select distinct what from outside_calls where org_id = $1 order by what', [w.org.id])).toEqual([{ what: 'a check of the presenter\'s ID and code' }, { what: 'the accounts' }, { what: 'what became of the accounts' }]);
  });
  it('go once, and can\'t be changed afterwards', async () => {
    await expect(sendAccounts(mgr(), accounts, CODE)).rejects.toThrow('Companies House already has these accounts.'); await expect(accountsElsewhere(mgr(), accounts)).rejects.toThrow('Companies House already has these accounts.');
    await expect(undoApproval(mgr(), accounts, 'A figure was wrong')).rejects.toThrow('These accounts have been sent, so they can\'t be changed.'); expect(filings()).toHaveLength(1);
    const s = await accountsSent(w.as('auditor'), accounts); expect([s.all.length, s.last?.status]).toEqual([1, 'accepted']);
    await sweep(w.as('system')); expect(await tasks(w)).toEqual([]);
  });
});

describe('when Companies House says no', () => {
  it('puts a rejection back on somebody\'s list with its reason, and lets the accounts go again', async () => {
    const { w, accounts } = await ready('99055513'), mgr = w.as('manager');
    near.state.companies_house.next = 'reject';
    const f = await sendAccounts(mgr, accounts, CODE);
    expect(f).toMatchObject({ status: 'refused', problem: 'Companies House rejected them. Rejected for a test.' }); expect(f.answer).toMatchObject({ rejects: [{ code: '0', text: 'Rejected for a test.' }], comment: 'See reject reason' }); expect(f.answer.at).toMatch(/^2026-04-20T/);
    expect(await tasks(w)).toEqual([{ title: 'Send the accounts to 31 Mar 2026 to Companies House again', detail: 'Companies House rejected them. Rejected for a test.', due_on: '2026-12-31', priority: 'high' }]);
    expect((await accountsSent(mgr, accounts)).last).toBeNull();
    // A rejection lets them be put right, which a filing that was taken doesn't.
    await undoApproval(mgr, accounts, 'Companies House rejected them'); expect(await tasks(w)).toEqual([]);
    const { approveAccounts } = await import('@/server/domain/yearly'), { officers } = await import('@/server/domain/company');
    await approveAccounts(mgr, accounts, { on: '2026-04-19', by: (await officers(mgr))[0].id });
    const again = await sendAccounts(mgr, accounts, CODE);
    expect(again).toMatchObject({ status: 'accepted', said: { signed: '2026-04-19' } }); expect(again.reference).not.toBe(f.reference); expect(await tasks(w)).toEqual([]);
    expect((await accountsSent(mgr, accounts)).all.map((x) => x.status)).toEqual(['refused', 'accepted']);
    expect((await trail(w)).slice(1, 3)).toEqual(['Companies House received the accounts to 31 Mar 2026 (its test service)', 'Companies House rejected the accounts to 31 Mar 2026']);
  });
  it('says so when they are turned away at the door, where nothing was delivered', async () => {
    const { w, accounts } = await ready('99055514'), mgr = w.as('manager');
    // The company number was corrected in Settings after the directors approved accounts that carry the old one.
    await w.db.q('update organisations set company_number = $2 where id = $1', [w.org.id, '99055515']); mgr.org.company_number = '99055515';
    const from = near.seen.length, f = await sendAccounts(mgr, accounts, CODE);
    for (let i = from; i < near.seen.length; i++) meantWrong.add(i);
    expect(f).toMatchObject({ status: 'refused', problem: 'Companies House turned them away at the door, so it never received them. Invalid Request - Request XML contains missing fields or invalid data: the same company number in the accounts as in the form. (604)' });
    expect(f.answer).toMatchObject({ faults: [{ number: 604 }] }); expect(f.answer.at).toBeUndefined(); expect((await tasks(w))[0]).toMatchObject({ title: 'Send the accounts to 31 Mar 2026 to Companies House again', priority: 'high' });
    expect((await trail(w)).at(-1)).toBe('Companies House turned the accounts to 31 Mar 2026 away'); expect(near.state.companies_house.filed.some((x: { company: string }) => x.company === '99055515')).toBe(false);
  });
  it('says what to do when it no longer knows the presenter', async () => {
    const { w, accounts } = await ready('99055516'), mgr = w.as('manager');
    // Companies House gave the presenter a new code, and the old one is still kept here.
    await connectWith(mgr, 'companies_house', { keys: { user: '12345678901', password: 'wrong' } });
    const f = await sendAccounts(mgr, accounts, CODE);
    expect(f).toMatchObject({ status: 'refused', problem: 'Companies House doesn\'t know the presenter ID and code that are kept here. Connect to Companies House again with the right ones, then send the accounts.' });
    expect((await accountsSent(mgr, accounts)).link).toMatchObject({ status: 'on', problem: 'Companies House no longer knows the presenter ID and code that are kept here. Disconnect, then connect again with the right ones.' });
    await connectHouse(mgr, WHO); expect((await accountsSent(mgr, accounts)).link?.problem).toBeNull();
    expect(await sendAccounts(mgr, accounts, CODE)).toMatchObject({ status: 'accepted' });
  });
});

describe('when the answer is lost on the way', () => {
  it('doesn\'t know whether Companies House has them, says so, and finds out by asking', async () => {
    const { w, accounts } = await ready('99055517'), mgr = w.as('manager');
    near.state.companies_house.next = 'lost';
    const f = await sendAccounts(mgr, accounts, { ...CODE, wait: 0 });
    // It asked straight away, and Companies House had them.
    expect(f).toMatchObject({ status: 'accepted', problem: null }); expect(f.answer.at).toBeUndefined();
    expect(await trail(w)).toEqual(['Accounts to 31 Mar 2026 sent to Companies House (its test service)', 'It isn\'t known whether Companies House has the accounts to 31 Mar 2026', 'Companies House accepted the accounts to 31 Mar 2026']); expect(await tasks(w)).toEqual([]);
  });
  it('lets them go again once Companies House says they never arrived', async () => {
    const { w, accounts } = await ready('99055518'), mgr = w.as('manager');
    near.state.companies_house.next = 'never';
    const f = await sendAccounts(mgr, accounts, CODE);
    expect(f).toMatchObject({ status: 'refused', problem: 'They never reached Companies House, so they can be sent again.' });
    expect((await tasks(w))[0]).toMatchObject({ title: 'Send the accounts to 31 Mar 2026 to Companies House again', detail: 'They never reached Companies House, so they can be sent again.' });
    expect(await sendAccounts(mgr, accounts, CODE)).toMatchObject({ status: 'accepted' }); expect((await accountsSent(mgr, accounts)).all.map((x) => x.status)).toEqual(['refused', 'accepted']);
  });
  it('takes a busy answer for no answer, and finds out that nothing arrived', async () => {
    const { w, accounts } = await ready('99055519'), mgr = w.as('manager');
    near.state.companies_house.next = 'away';
    const f = await sendAccounts(mgr, accounts, { ...CODE, wait: 0 });
    expect(f).toMatchObject({ status: 'refused', problem: 'They never reached Companies House, so they can be sent again.' });
    expect((await trail(w)).slice(1)).toEqual(['It isn\'t known whether Companies House has the accounts to 31 Mar 2026', 'The accounts to 31 Mar 2026 never reached Companies House']);
  });
  it('sends nothing again while it can\'t find out, and puts finding out on somebody\'s list', async () => {
    const { w, accounts } = await ready('99055522'), mgr = w.as('manager'), house = near.state.companies_house;
    Object.assign(house, { next: 'lost', silent: true });
    try {
      const f = await sendAccounts(mgr, accounts, { ...CODE, wait: 0 }), before = filings().length;
      expect(f.status).toBe('unknown'); expect(isLost(f)).toBe(true); expect(f.problem).toMatch(/isn't known whether this arrived/);
      expect(await tasks(w)).toEqual([{ title: 'Find out whether Companies House has the accounts to 31 Mar 2026', detail: f.problem, due_on: '2026-12-31', priority: 'high' }]);
      await expect(sendAccounts(mgr, accounts, CODE)).rejects.toThrow('Companies House isn\'t answering just now. NewBooks will ask again later.'); await expect(undoApproval(mgr, accounts, 'x')).rejects.toThrow(/sent, so they can't be changed/);
      await expect(accountsElsewhere(mgr, accounts)).rejects.toThrow('These accounts were sent and it isn\'t known whether Companies House has them. Find that out before they go again.');
      house.silent = false;
      // Once Companies House can be asked, it turns out to have them, so nothing goes twice.
      await expect(sendAccounts(mgr, accounts, CODE)).rejects.toThrow('Companies House already has these accounts.'); expect(filings()).toHaveLength(before);
      expect((await accountsSent(mgr, accounts)).last).toMatchObject({ status: 'accepted', problem: null }); expect(await tasks(w)).toEqual([]);
    } finally { house.silent = false; }
  });
});

describe('while Companies House examines them', () => {
  it('waits without bothering anybody, and asks again later', async () => {
    const { w, accounts } = await ready('99055520'), mgr = w.as('manager');
    near.state.companies_house.next = 'pending';
    const f = await sendAccounts(mgr, accounts, { ...CODE, wait: 0 });
    expect(f).toMatchObject({ status: 'waiting', problem: null }); expect(f.answer.at).toMatch(/^2026-04-20T/); expect(isLost(f)).toBe(false); expect(await tasks(w)).toEqual([]);
    await expect(sendAccounts(mgr, accounts, CODE)).rejects.toThrow('These accounts have been sent, and Companies House hasn\'t finished examining them.'); await expect(undoApproval(mgr, accounts, 'x')).rejects.toThrow(/sent, so they can't be changed/);
    // The round that runs by itself leaves alone what it asked about in the last half hour.
    const before = near.seen.length; await tendAccounts(w.as('system')); expect(near.seen).toHaveLength(before);
    await w.db.q("update filings set follow = follow || '{\"asked\": \"2026-04-20T00:00:00.000Z\"}' where id = $1", [f.id]);
    await tendAccounts(w.as('system')); expect(near.seen).toHaveLength(before + 1);
    expect((await askHouse(mgr, accounts)).last).toMatchObject({ status: 'accepted' });
    expect((await trail(w)).slice(1)).toEqual(['Companies House received the accounts to 31 Mar 2026 (its test service)', 'Companies House accepted the accounts to 31 Mar 2026']);
  });
  it('tells somebody when Companies House sets them aside, or fails, and takes their word for what it then says', async () => {
    const { w, accounts } = await ready('99055521'), mgr = w.as('manager');
    near.state.companies_house.next = 'parked';
    const f = await sendAccounts(mgr, accounts, { ...CODE, wait: 0 });
    expect(f).toMatchObject({ status: 'waiting', answer: { parked: true }, problem: `Companies House has set these accounts aside until it hears from whoever sent them. Ring Companies House with submission number ${f.reference}.` });
    expect(await tasks(w)).toMatchObject([{ title: 'Find out what Companies House needs for the accounts to 31 Mar 2026', priority: 'high' }]);
    await expect(sayHouseHas(mgr, f.id, true)).rejects.toThrow('Companies House has these and hasn\'t finished examining them.');
    near.state.companies_house.filed.at(-1).code = 'INTERNAL_FAILURE';
    const g = (await askHouse(mgr, accounts)).last!;
    expect(g).toMatchObject({ status: 'unknown', problem: `Companies House couldn't finish examining these accounts because of a fault of its own. Ring Companies House with submission number ${f.reference}, then say here whether it has them.` }); expect(isLost(g)).toBe(true);
    expect(await tasks(w)).toMatchObject([{ title: 'Find out whether Companies House has the accounts to 31 Mar 2026', priority: 'high' }]);
    await expect(sayHouseHas(w.as('accountant'), f.id, true)).rejects.toThrow(/role/); await sayHouseHas(mgr, f.id, true);
    expect((await accountsSent(mgr, accounts)).last).toMatchObject({ status: 'accepted', answer: { byHand: true } }); expect(await tasks(w)).toEqual([]);
    expect((await trail(w)).slice(2)).toEqual(['Companies House set the accounts to 31 Mar 2026 aside until it hears more', 'It isn\'t known whether Companies House has the accounts to 31 Mar 2026', 'Recorded that Companies House has the accounts to 31 Mar 2026, after asking']);
  });
});

describe('where accounts can go', () => {
  it('can be recorded as filed another way, which settles it', async () => {
    const w = await joinery('2026-04-20'), { accounts } = await firstYear(w, { declare: false }), mgr = w.as('manager');
    await expect(accountsElsewhere(w.as('accountant'), accounts)).rejects.toThrow(/role/); await accountsElsewhere(mgr, accounts);
    expect((await accountsSent(mgr, accounts)).last).toMatchObject({ status: 'accepted', elsewhere: true, reference: null, by: 'manager' }); expect(await tasks(w)).toEqual([]);
    await expect(sendAccounts(mgr, accounts, CODE)).rejects.toThrow(/Connect to Companies House first/); await connectHouse(mgr, WHO);
    await expect(sendAccounts(mgr, accounts, CODE)).rejects.toThrow('These accounts are recorded as filed another way.'); await expect(undoApproval(mgr, accounts, 'x')).rejects.toThrow(/sent, so they can't be changed/);
    expect(await trail(w)).toEqual(['Recorded that the accounts to 31 Mar 2026 were filed at Companies House another way']);
  });
  it('go to the practice copy from a demonstration, without anybody being asked for anything', async () => {
    const demo = await joinery('2026-04-20'), { accounts } = await firstYear(demo, { declare: false });
    await demo.db.q("update organisations set settings = settings || '{\"demo\": true}' where id = $1", [demo.org.id]);
    for (const who of ['manager', 'accountant', 'system']) demo.as(who).org.settings = { ...demo.as(who).org.settings, demo: true };
    const put = settings({ NEWBOOKS_STAND_IN: '', NEWBOOKS_KEY: '' }), before = near.seen.length;
    try {
      expect(await accountsSent(demo.as('manager'), accounts)).toMatchObject({ closed: null, link: null, practice: true });
      const f = await sendAccounts(demo.as('manager'), accounts, { code: '' });
      expect(f).toMatchObject({ status: 'accepted', practice: true, test: false }); expect(near.seen).toHaveLength(before);
      expect(await trail(demo)).toEqual(['Accounts to 31 Mar 2026 sent to Companies House (the practice copy)', 'Companies House received the accounts to 31 Mar 2026 (the practice copy)', 'Companies House accepted the accounts to 31 Mar 2026']);
      expect((await accountsSent(demo.as('manager'), accounts)).link).toMatchObject({ practice: true, status: 'on' });
    } finally { put(); }
  });
});

describe('reading what Companies House says became of a filing', () => {
  const answer = (statuses: string) => readXml(`<GovTalkMessage xmlns="http://www.govtalk.gov.uk/CM/envelope"><EnvelopeVersion>1.0</EnvelopeVersion><Header><MessageDetails><Class>GetSubmissionStatus</Class><Qualifier>response</Qualifier></MessageDetails></Header><GovTalkDetails><Keys/></GovTalkDetails><Body><SubmissionStatus>${statuses}</SubmissionStatus></Body></GovTalkMessage>`);
  it('takes the entry for the filing that was asked about, in the layout of Companies House\'s own example', () => {
    // The first two entries are from the example on Companies House's site, which has no namespace on them.
    const m = answer(`<Status><SubmissionNumber>dp2872</SubmissionNumber><StatusCode>REJECT</StatusCode><CompanyNumber>05120000</CompanyNumber><Rejections><Reject><RejectCode>1</RejectCode><Description>Random Test mode rejection</Description><InstanceNumber>1</InstanceNumber></Reject></Rejections><Examiner><Telephone>Fred Blogs</Telephone><Comment>See reject reason</Comment></Examiner></Status>
      <Status><SubmissionNumber>dp1225</SubmissionNumber><StatusCode>ACCEPT</StatusCode><CompanyNumber>05120000</CompanyNumber><Rejections>\n</Rejections><Examiner><Telephone>Fred Blogs</Telephone><Comment>Accepted submission</Comment></Examiner></Status>
      <Status><SubmissionNumber>AB12CD</SubmissionNumber><StatusCode>PENDING</StatusCode></Status>`);
    expect(readStatus(m, 'dp2872')).toEqual({ code: 'REJECT', rejects: [{ code: '1', text: 'Random Test mode rejection' }], comment: 'See reject reason' });
    expect(readStatus(m, 'dp1225')).toEqual({ code: 'ACCEPT', rejects: [], comment: 'Accepted submission' }); expect(readStatus(m, 'AB12CD')).toEqual({ code: 'PENDING', rejects: [], comment: null });
  });
  it('knows when Companies House has nothing with that number', () => {
    expect(readStatus(answer(''), 'AB12CD')).toBeNull(); expect(readStatus(answer('<Status><SubmissionNumber>ZZ99ZZ</SubmissionNumber><StatusCode>ACCEPT</StatusCode></Status>'), 'AB12CD')).toBeNull();
    expect(readStatus(answer('<Status><SubmissionNumber>AB12CD</SubmissionNumber><StatusCode></StatusCode><Rejections><Reject><RejectCode>0</RejectCode><Description>No Transaction Found</Description></Reject></Rejections></Status>'), 'AB12CD')).toBeNull();
    // Anything it can't read is never taken for an answer.
    expect(() => readStatus(answer('<Status><SubmissionNumber>AB12CD</SubmissionNumber><StatusCode>SOMETHING</StatusCode></Status>'), 'AB12CD')).toThrow(/couldn't be read/);
  });
});
