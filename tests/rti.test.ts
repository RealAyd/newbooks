import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DAY, NOBODY, REFS, person } from './hmrc/samples';
import { settings, standIns } from './stand-in';
import { type World, world } from './world';
import { type Heard, type Message, clear, envelope, held, newTransaction, poll, submit } from '@/server/connect/engine';
import { calls } from '@/server/connect/links';
import { Outside } from '@/server/connect/reach';
import { at, base32, el, every, markOf, opt, readXml, words, wordsAt, write } from '@/server/connect/xml';
import { Reported, amount, codeFor, eps, fps, hmrcName, hoursBand, keysOf, lacks, lacksRefs, levyDue, statementFor } from '@/server/payroll/rti';
import { work } from '@/server/payroll/slip';
import { YEARS } from '@/server/payroll/years';
import { limitsOver } from '@/server/payroll/ni';

const file = (n: string) => readFileSync(`tests/hmrc/${n}`, 'utf8');

describe('XML', () => {
  it('gives HMRC\'s own example the mark HMRC gives it', () => {
    const m = readXml(file('irmark-submission.xml')), body = at(m, 'Body')!, theirs = wordsAt(body, 'IRenvelope/IRheader/IRmark')!, receipt = readXml(file('irmark-response.xml'));
    expect(markOf(body)).toBe(theirs); expect(every(receipt, 'DigestValue').map(words)).toEqual([theirs]);
    expect(words(every(receipt, 'Message')[0])).toContain(base32(Buffer.from(theirs, 'base64')));
  });
  it('is written in one form, with attributes in order and nothing that can break out of its place', () => {
    expect(el('A', { b: '2', a: '<"&>', xmlns: 'x' }, 'a < b & c > d', null, false, el('B'), [el('C', 0)]).text).toBe('<A xmlns="x" a="&lt;&quot;&amp;>" b="2">a &lt; b &amp; c &gt; d<B></B><C>0</C></A>');
    expect(opt('A', '')).toBeNull(); expect(opt('A', 0)!.text).toBe('<A>0</A>'); expect(el('A', 'one\u0000\u0007two').text).toBe('<A>onetwo</A>');
    const odd = '<A b="1">x &amp; y<B></B>&lt;z&gt;</A>'; expect(write(readXml(odd)).text).toBe(odd);
  });
  it('is only read when it is whole and defines nothing of its own', () => {
    expect(wordsAt(readXml('<?xml version="1.0"?><!-- hello --><a:X xmlns:a="u"><Y><![CDATA[1 < 2]]></Y></a:X>'), 'Y')).toBe('1 < 2');
    for (const x of ['<A><B></A></B>', '<A>', '<A/><B/>', 'text', '<!DOCTYPE A [<!ENTITY e "boom">]><A>&e;</A>', '<A>&e;</A>', '<A>&#0;</A>', '']) expect(() => readXml(x), x).toThrow();
  });
});

describe('the report for a pay day', () => {
  const read = (p: Partial<Reported>) => at(readXml(fps({ ...REFS, year: 2027, people: [person(p)], final: null }).xml), 'FullPaymentSubmission')!, one = (p: Partial<Reported>, path: string) => wordsAt(at(read(p), 'Employee'), path);
  it('says who somebody is in the letters HMRC takes', () => {
    expect(one({ firstNames: 'Zoë Anne-Marie Louise', lastName: 'O’Brien-Núñez' }, 'EmployeeDetails/Name/Fore')).toBe('Zoe'); expect(every(read({ firstNames: 'Zoë Anne-Marie Louise' }), 'Fore').map(words)).toEqual(['Zoe', 'Anne-Marie']);
    expect(one({ lastName: 'O’Brien-Núñez' }, 'EmployeeDetails/Name/Sur')).toBe('O\'Brien-Nunez'); expect(one({ firstNames: 'J M' }, 'EmployeeDetails/Name/Initials')).toBe('JM');
    expect(hmrcName('  2nd Łukasz ')).toBe('nd Lukasz'); expect(one({ postcode: 'LS1 4AB', country: 'France' }, 'EmployeeDetails/Address/UKPostcode')).toBeNull(); expect(one({ country: 'France' }, 'EmployeeDetails/Address/ForeignCountry')).toBe('France');
  });
  it('gives money, codes and hours the way HMRC writes them', () => {
    expect([0, -0, 5, 123_456, -99].map(amount)).toEqual(['0.00', '0.00', '0.05', '1234.56', '-0.99']);
    expect(['1257L', 'S1257L', 'SK100', 'CBR', 'C900T', 'BR', 'SD2', 'NT', 'S0T'].map((c) => { const k = codeFor(c); return `${k.regime ?? ''} ${k.text}`.trim(); })).toEqual(['1257L', 'S 1257L', 'S K100', 'C BR', 'C 900T', 'BR', 'S D2', 'NT', 'S 0T']);
    expect([0, 15.99, 16, 23.99, 24, 29.99, 30, null].map(hoursBand)).toEqual(['A', 'A', 'B', 'B', 'C', 'C', 'D', 'E']);
  });
  it('gives what is left after tax and National Insurance, with taxed benefits still in it', () => {
    // £4,123.45 taxable with £100.50 of benefits in it, less £800.01 tax, £156.16 National Insurance, £123 and £60 of loans.
    expect(one({ now: { ...NOBODY, taxable: 412_345, tax: 80_001, student: 12_300, postgrad: 6_000, benefits: 10_050, nonTax: 3_456, fromNet: 7_500 }, plan: '2' }, 'Employment/Payment/PayAfterStatDedns')).toBe('2984.28');
  });
  it('gives somebody paid once no first or last day, and says that no more will follow', () => {
    const p = read({ once: true, frequency: 'week', period: 38, starter: { on: '2026-12-21', statement: 'C', student: false, postgrad: false }, left: '2026-12-23', irregular: true });
    expect(['PayFreq', 'WeekNo', 'StartDate', 'LeavingDate', 'IrrEmp'].map((x) => every(p, x).map(words).join())).toEqual(['IO', '38', '', '', '']);
  });
  it('names the other parent only with shared parental pay', () => {
    const partner = { firstNames: 'Sam', lastName: 'Lee', nino: null }, y = person().year;
    expect(every(read({ partner }), 'PartnerDetails')).toHaveLength(0); expect(every(read({ partner, year: { ...y, statutory: { shpp: 1 } } }), 'PartnerDetails')).toHaveLength(1);
  });
  it('takes the statement about other work from HMRC\'s own rule', () => {
    const p45 = { p45: true, statement: 'B' as const }, none = { p45: false, statement: null };
    expect(['1257L', 'K100', 'BR', '0T', 'D0', 'SD1', 'S0T'].map((tax_code) => statementFor({ ...p45, tax_code }))).toEqual(['B', 'B', 'C', 'C', 'C', 'C', 'C']);
    expect(['0T', 'BR', '1257L'].map((tax_code) => statementFor({ ...none, tax_code }))).toEqual(['C', 'C', null]); expect(statementFor({ p45: false, statement: 'A', tax_code: 'BR' })).toBe('A');
  });
  it('carries a mark that covers everything in it', () => {
    const m = fps({ ...REFS, year: 2027, people: [person()], final: { year: true } }), body = readXml(`<Body>${m.xml}</Body>`);
    expect(markOf(body)).toBe(m.mark); expect(m.shown).toMatch(/^[A-Z2-7]{32}$/); expect(markOf(readXml(`<Body>${m.xml.replace('3000.00', '3000.01')}</Body>`))).not.toBe(m.mark);
  });
});

describe('what HMRC would refuse a report for', () => {
  const said = (p: Partial<Reported>) => lacks({ ...REFS, people: [person(p)] }, DAY).map((x) => `${x.where}: ${x.text}`);
  it('is nothing for somebody whose record is complete', () => expect(said({})).toEqual([]));
  it.each<[string, Partial<Reported>, string]>([
    ['a name in other letters', { lastName: '李' }, 'details: Enter Amira 李\'s name in the letters A to Z.'], ['no sex', { gender: null }, 'details: Enter Amira Khan\'s sex as HMRC has it.'],
    ['one line of an address for somebody with no number', { nino: null, address: ['12 High Street'] }, 'anybody without a National Insurance number'], ['the same for somebody new', { address: [], starter: { on: DAY, statement: 'A', student: false, postgrad: false } }, 'somebody new'],
    ['no statement with a code from HMRC', { starter: { on: DAY, statement: null, student: false, postgrad: false } }, 'A, B or C'], ['no hours for a salary', { hours: null }, 'pay: Enter the hours Amira Khan works in a week.'],
    ['a freeport letter with nowhere to work', { insurance: [{ ...person().insurance[0], letter: 'F' }] }, 'Enter the postcode where Amira Khan works.'], ['the reduced rate for somebody too young', { insurance: [{ ...person().insurance[0], letter: 'B' }] }, 'The reduced rate is only for women born before 6 April 1961.'],
    ['Northern Ireland bereavement pay without a postcode there', { year: { ...person().year, ni: { amount: 100, postcode: 'LS1 4AB', miscarriage: false } } }, 'away: Enter the Northern Ireland postcode'], ['a last day too far ahead', { left: '2027-03-01' }, 'HMRC takes this up to 30 days before.'],
  ])('%s', (_, p, text) => { expect(said(p).join(' ')).toContain(text); });
  it('and an employer\'s missing references', () => {
    expect(lacksRefs({ office: null, reference: null, accounts: null })[0].text).toContain('PAYE reference and Accounts Office reference'); expect(lacksRefs({ office: '123', reference: 'AB456', accounts: null })[0].text).toContain('Accounts Office reference. HMRC\'s letter that set you up as an employer has it.'); expect(lacksRefs(REFS)).toEqual([]);
  });
});

describe('the Apprenticeship Levy, with the figures in HMRC\'s own examples', () => {
  const pounds = (n: number) => Math.round(n * 100), whole = 1_500_000, all = (bills: number[], allowance = whole) => bills.map((_, i) => levyDue(pounds(bills.slice(0, i + 1).reduce((a, b) => a + b, 0)), 50, allowance, i + 1) / 100);
  it('rounds the levy down to a pound', () => { expect(levyDue(pounds(467_487), 50, 0, 1)).toBe(233_700); expect(levyDue(pounds(467_523), 50, 0, 1)).toBe(233_700); });
  it('for the same pay bill every month', () => {
    const m = all(Array(12).fill(353_410.56)); expect([m[0], m[1], m[11]]).toEqual([517, 1034, 6204]);
    expect(all(Array(12).fill(250_000))).toEqual(Array(12).fill(0)); expect(all(Array(12).fill(300_000))).toEqual(Array.from({ length: 12 }, (_, i) => 250 * (i + 1)));
  });
  it('for a business with two busy months, which gets some of it back', () => expect(all([200, 200, 500, 500, 200, 200, 200, 200, 200, 200, 200, 200].map((n) => n * 1000))).toEqual([0, 0, 750, 2000, 1750, 1500, 1250, 1000, 750, 500, 250, 0]));
  it('for an allowance shared with a connected company, cut to the penny each month', () => {
    expect(all(Array(12).fill(250_000), 750_000)).toEqual(Array.from({ length: 12 }, (_, i) => 625 * (i + 1))); expect(all(Array(12).fill(100_000), 0)).toEqual(Array.from({ length: 12 }, (_, i) => 500 * (i + 1)));
    // Example 5: £5,000 comes to £416.66 a month, which is 8 pence short over the year.
    const m = all(Array(12).fill(250_000), 500_000); expect([m[0], m[1], m[11]]).toEqual([833, 1666, 10_000]);
  });
});

describe('somebody taken on for one payment', () => {
  const y = YEARS[2027], base = { y, pays: '2026-12-24', frequency: 'month' as const, covers: 1, code: '0T', week1: true, letter: 'A' as const, plan: '2' as const, postgrad: false, scheme: null, orders: [], before: { taxable: 0, tax: 0, ni: [], leaving: 0 }, extra: true, lines: [{ kind: 'other' as const, name: 'Pay', amount: 100_000 }] };
  it('pays National Insurance, tax and loans on a week at least', () => {
    const s = work({ ...base, span: 7, weeks: 1 }), m = work(base);
    // £1,000 in a week: 8% from £242 to £967, then 2%. By the month there would be none at all.
    expect(s.ni.employee).toBe(5_866); expect(m.ni.employee).toBe(0);
    // A week of the basic rate band is £725, and the rest is taxed at 40%.
    expect(s.tax.tax).toBe(Math.floor((37_700 * 100 / 52) * 0.2 + (100_000 - 37_700 * 100 / 52) * 0.4)); expect(m.tax.tax).toBe(20_000); expect(s.student).toBeGreaterThan(m.student);
  });
  it('has the limits for the days of a job that isn\'t whole weeks', () => {
    // HMRC: a seventh of the weekly lower limit, and one 365th of the others, for each day, to the nearest penny.
    expect(limitsOver(y, 10)).toEqual({ lel: Math.round(y.ni.lelWeek * 10 / 7), st: Math.round(y.ni.st * 10 / 365), pt: Math.round(y.ni.pt * 10 / 365), fust: Math.round(y.ni.fust * 10 / 365), uel: Math.round(y.ni.uel * 10 / 365) });
    expect(limitsOver(y, 14)).toEqual(expect.objectContaining({ lel: y.ni.lelWeek * 2, pt: 48_400 }));
  });
});

describe('sending a message to HMRC', () => {
  let w: World, s: Awaited<ReturnType<typeof standIns>>, back: () => void;
  beforeAll(async () => { w = await world({ today: DAY }); s = await standIns({ hmrc_online: { taken: [] } }, DAY); back = settings({ NEWBOOKS_STAND_IN: s.url, HMRC_VENDOR_ID: '4321' }); });
  afterAll(async () => { back(); await s.close(); });
  const signIn = { user: '123456789012', password: 'pass & <word>' }, message = (): Message => ({ cls: 'HMRC-PAYE-RTI-FPS', keys: keysOf(REFS), xml: fps({ ...REFS, year: 2027, people: [person()], final: null }).xml });
  const send = (o: Partial<Parameters<typeof submit>[2]> = {}, m = message()): Promise<Heard> => submit(w.as('accountant'), m, { signIn, transaction: newTransaction(), practice: false, what: 'the report for a pay day', ...o }), state = () => s.state.hmrc_online;

  it('takes it, says so later with the same mark, and is then cleared away', async () => {
    const a = await send(); expect(a.state).toBe('waiting'); expect(a.follow.correlation).toMatch(/^[0-9A-F]{32}$/); expect(a.follow.url).toBe(`${s.url}/hmrc_online/api/poll`);
    const b = await poll(w.as('accountant'), a.follow, false, 'the answer'); expect(b).toMatchObject({ state: 'done', mark: markOf(readXml(`<Body>${message().xml}</Body>`)) });
    expect(await clear(w.as('accountant'), b.follow, false)).toBe(true); expect(state().taken).toHaveLength(0);
    // Asking again after that is harmless.
    expect(await clear(w.as('accountant'), b.follow, false)).toBe(true); expect(await poll(w.as('accountant'), a.follow, false, 'the answer')).toMatchObject({ state: 'refused', gone: true });
  });
  it('sends the sign-in once, in the message alone, and keeps no trace of it', async () => {
    const from = s.seen.length, a = await send(), sent = s.seen.slice(from); await poll(w.as('accountant'), a.follow, false, 'the answer'); await clear(w.as('accountant'), a.follow, false);
    expect(sent[0].body).toContain('<SenderID>123456789012</SenderID>'); expect(sent[0].body).toContain('<Value>pass &amp; &lt;word&gt;</Value>'); expect(sent[0].body).toContain('<URI>4321</URI>');
    expect(s.seen.slice(from + 1).some((x) => x.body.includes('123456789012') || x.body.includes('pass'))).toBe(false);
    const log = JSON.stringify(await w.db.q('select * from outside_calls')); expect(log).not.toContain('123456789012'); expect(log).not.toContain('pass');
  });
  it('says when the sign-in is wrong, and nothing is taken', async () => {
    const a = await send({ signIn: { user: '1', password: 'wrong' } }); expect(a).toMatchObject({ state: 'refused', signIn: true, gone: false }); expect(state().taken).toHaveLength(0);
    expect((await calls(w.as('accountant'), 1))[0].problem).toContain('Authentication Failure');
  });
  it('gives HMRC\'s reasons, and where each belongs', async () => {
    state().next = 'refused'; const a = await send(), b = await poll(w.as('accountant'), a.follow, false, 'the answer');
    expect(b).toMatchObject({ state: 'refused', signIn: false, gone: false }); expect((b as Extract<Heard, { state: 'refused' }>).faults).toEqual([expect.objectContaining({ number: 7848, where: expect.stringContaining('Employee[1]') })]); await clear(w.as('accountant'), b.follow, false);
  });
  it.each(['lost', 'never', 'away', 'odd'])('never says that it failed when it can\'t know (%s)', async (next) => {
    state().next = next; const before = s.seen.length, e = await send().then(() => null, (x) => x as Outside);
    expect(e).toBeInstanceOf(Outside); expect(e!.unknown).toBe(true); expect(s.seen.length - before).toBe(1);
  });
  it('finds a message again after its answer was lost, and doesn\'t when it never got there', async () => {
    state().taken = []; const lost = newTransaction(), never = newTransaction();
    state().next = 'lost'; await send({ transaction: lost }).catch(() => null); state().next = 'never'; await send({ transaction: never }).catch(() => null);
    const list = await held(w.as('accountant'), 'HMRC-PAYE-RTI-FPS', signIn, false); expect(list).toEqual([expect.objectContaining({ transaction: lost, status: 'SUBMISSION_RESPONSE' })]);
    expect(await held(w.as('accountant'), 'HMRC-PAYE-RTI-FPS', { user: '1', password: 'wrong' }, false)).toMatchObject({ state: 'refused', signIn: true });
  });
  it('waits as long as HMRC asks, while the answer isn\'t ready', async () => {
    state().next = 'slow'; const a = await send(), b = await poll(w.as('accountant'), a.follow, false, 'the answer'); expect(b.state).toBe('waiting'); expect(b.follow.correlation).toBe(a.follow.correlation);
  });
  it('only ever asks HMRC\'s own address for the answer', async () => {
    const a = await send(), elsewhere = { ...a.follow, url: 'https://example.com/poll' }, from = s.seen.length; await poll(w.as('accountant'), elsewhere, false, 'the answer').catch(() => null);
    expect(s.seen[from].path).toBe('/hmrc_online/api');
  });
  it('is a test message only where the test service is used', () => {
    const say = () => readXml(envelope({ cls: 'X', qualifier: 'request', fn: 'submit' })), of = () => wordsAt(say(), 'Header/MessageDetails/GatewayTest'); expect(of()).toBe('1');
    const put = settings({ NEWBOOKS_STAND_IN: '', HMRC_ONLINE_TEST: '' }); expect(of()).toBe('0'); put(); expect(eps({ ...REFS, year: 2027, nobody: null, inactive: null, allowance: true, recovered: null, levy: null, final: null }).xml).toContain('<EmpAllceInd>yes</EmpAllceInd>');
  });
});
