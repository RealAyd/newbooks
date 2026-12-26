import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { World } from './world';
import { INES, answers, book, closeTo, firstYear, joinery, taxAnswers } from './company';
import { settings, standIns } from './stand-in';
import { unzip } from './unzip';
import { envelope, newTransaction } from '@/server/connect/engine';
import { Xml, at, inner, readXml, wordsAt } from '@/server/connect/xml';
import { sweep } from '@/server/domain/automation';
import { officers, saveCompany } from '@/server/domain/company';
import { ctClosed, returnElsewhere, returnFiles, returnSent, sendReturn } from '@/server/domain/ct-filing';
import { finalReturn, saveTaxQuestions, taxReturn, undoFinal } from '@/server/domain/ct-return';
import { isLost, sayHad } from '@/server/domain/online';
import { approveAccounts, beginAccounts, made, postTax, saveQuestions } from '@/server/domain/yearly';
import { CT_CLASS, ctKeys } from '@/server/filing/ct600';

const SIGN = { user: '1234 5678 9012', password: 'a & b <c>', wait: 5 };
let near: Awaited<ReturnType<typeof standIns>>, back: () => void;
const kept: { day: string; xml: string }[] = [];
beforeAll(async () => { near = await standIns({ hmrc_ct: { taken: [] } }, '2026-04-20'); back = settings({ NEWBOOKS_STAND_IN: near.url }); });
afterAll(async () => {
  back(); await near.close();
  // `npm run check:hmrc` puts what was really sent through HMRC's own layout and rules, as they were on the day it went.
  if (process.env.KEEP_MESSAGES) kept.forEach((m, i) => writeFileSync(join(process.env.KEEP_MESSAGES!, `sent-ct-${m.day}-${String(i + 1).padStart(3, '0')}.xml`), m.xml));
});
const sent = () => near.seen.filter((s) => s.body.includes('<Function>submit</Function>') && s.body.includes('<Qualifier>request</Qualifier>')), tasks = async (w: World) => w.db.q<{ title: string; detail: string; due_on: string | null }>("select title, detail, due_on from tasks where org_id = $1 and kind = 'send_return' and status = 'open'", [w.org.id]);
const utr = (w: World, to: string) => saveCompany(w.as('accountant'), { limited_by: 'shares', activity: 'Making and fitting wooden windows', formed_on: '2025-04-01', office: '', utr: to });

describe('sending a company tax return', () => {
  let w: World, ret: string;
  const mgr = () => w.as('manager'), acc = () => w.as('accountant');
  beforeAll(async () => { w = await joinery('2026-04-20'); ({ ret } = await firstYear(w, { declare: false })); }, 60_000);

  it('waits until somebody has declared it, and puts sending it on somebody\'s list', async () => {
    expect(ctClosed(mgr())).toBeNull();
    await expect(sendReturn(mgr(), ret, SIGN)).rejects.toThrow('Somebody at the company has to declare the return before it can be sent.');
    await sweep(w.as('system'));
    expect(await tasks(w)).toEqual([{ title: 'Send the tax return to 31 Mar 2026 to HMRC', detail: 'Somebody at the company has to declare it first. HMRC needs it by 31 Mar 2027.', due_on: '2027-03-31' }]);
    await finalReturn(mgr(), ret, INES); await sweep(w.as('system'));
    expect((await tasks(w))[0].detail).toBe('It has been declared. HMRC needs it by 31 Mar 2027.');
    await expect(sendReturn(acc(), ret, SIGN)).rejects.toThrow(/role/); await expect(sendReturn(mgr(), ret, { user: ' ', password: '' })).rejects.toThrow(/user ID and password you use for HMRC/);
    expect(sent()).toHaveLength(0); expect((await returnSent(acc(), ret))).toMatchObject({ all: [], last: null, closed: null, wait: null });
  });
  it('goes with the sender\'s own sign-in, and is followed until HMRC has answered', async () => {
    const f = await sendReturn(mgr(), ret, SIGN), [m] = sent(), g = readXml(m.body);
    kept.push({ day: mgr().today, xml: m.body });
    expect(f).toMatchObject({ kind: 'ct', status: 'accepted', practice: false, test: true, elsewhere: false, problem: null, title: 'company tax return to 31 Mar 2026', by: 'manager', said: { utr: '9901234567', from: '2025-04-01', to: '2026-03-31', payable: 372_400 } });
    expect([wordsAt(g, 'Header/MessageDetails/Class'), wordsAt(g, 'Header/MessageDetails/GatewayTest'), wordsAt(g, 'Header/SenderDetails/IDAuthentication/SenderID'), wordsAt(g, 'Header/SenderDetails/IDAuthentication/Authentication/Value'), at(g, 'GovTalkDetails/Keys/Key')?.attrs.Type, wordsAt(g, 'GovTalkDetails/Keys/Key'), wordsAt(g, 'Body/IRenvelope/IRheader/Sender')])
      .toEqual(['HMRC-CT-CT600', '1', '123456789012', 'a & b <c>', 'UTR', '9901234567', 'Company']);
    expect(m.path).toBe('/hmrc_ct/api'); expect(f.body).toBe(inner(at(g, 'Body'), '*').length === 1 ? m.body.slice(m.body.indexOf('<Body>') + 6, m.body.indexOf('</Body>')) : '');
    // The receipt carries the mark of what was sent, and HMRC's answer is cleared away there once it has been read.
    expect(f.reference).toMatch(/^[A-Z2-7]{32}$/); expect(f.answer.said?.[0]).toContain(`The associated IRmark was: ${f.reference}`); expect(f.receipt).toMatch(/^[0-9A-F]{32}$/);
    expect(near.seen.map((s) => /<Qualifier>(\w+)<\/Qualifier><Function>(\w+)</.exec(s.body)!.slice(1).join(' '))).toEqual(['request submit', 'poll submit', 'request delete']);
    expect((await w.db.q("select follow->>'clear' as clear from filings where id = $1", [f.id]))[0].clear).toBe('false');
    expect((await w.db.q("select summary from audit_log where org_id = $1 and entity_type = 'filing' order by at, id", [w.org.id])).map((a) => a.summary)).toEqual(['Company tax return to 31 Mar 2026 sent to HMRC (its test service)', 'HMRC accepted the company tax return to 31 Mar 2026']);
    expect(await tasks(w)).toEqual([]);
  });
  it('keeps the sign-in nowhere', async () => {
    for (const [table, cols] of [['filings', 'body || answer::text || follow::text || said::text || coalesce(problem, \'\')'], ['outside_calls', 'to_jsonb(outside_calls)::text'], ['audit_log', 'summary || coalesce(detail::text, \'\')'], ['tasks', 'title || coalesce(detail, \'\')']] as const) {
      const [{ n }] = await w.db.q<{ n: number }>(`select count(*)::int as n from ${table} where org_id = $1 and (${cols} like '%123456789012%' or ${cols} like '%a & b%' or ${cols} like '%a &amp; b%')`, [w.org.id]); expect([table, n]).toEqual([table, 0]);
    }
    expect((await w.db.q<{ what: string; service: string }>('select distinct what, service from outside_calls where org_id = $1 order by what', [w.org.id]))).toEqual([{ what: 'clearing away an answer', service: 'hmrc_ct' }, { what: 'the answer to the company tax return to 31 Mar 2026', service: 'hmrc_ct' }, { what: 'the company tax return to 31 Mar 2026', service: 'hmrc_ct' }]);
  });
  it('goes once, and can\'t be taken back afterwards', async () => {
    await expect(sendReturn(mgr(), ret, SIGN)).rejects.toThrow('HMRC already has this return.'); await expect(returnElsewhere(mgr(), ret)).rejects.toThrow('HMRC already has this return.');
    await expect(undoFinal(mgr(), ret, 'To change it')).rejects.toThrow(/sent, so (it|they) can't be changed/); expect(sent()).toHaveLength(1);
    const s = await returnSent(w.as('auditor'), ret); expect([s.all.length, s.last?.status]).toEqual([1, 'accepted']);
    await sweep(w.as('system')); expect(await tasks(w)).toEqual([]);
  });
  it('can be taken away as files, with the boxes, the accounts and the computation', async () => {
    const z = await returnFiles(w.as('auditor'), ret), files = unzip(z.data), names = [...files.keys()].sort(), text = (n: string) => files.get(n)!.toString('utf8');
    expect([z.name, names]).toEqual(['tax-return-2026-03-31.zip', ['accounts-2026-03-31.html', 'computation-2026-03-31.html', 'ct600-boxes-2026-03-31.csv', 'read-me.txt']]);
    expect(text('ct600-boxes-2026-03-31.csv')).toContain('315,Profits chargeable to Corporation Tax,"£19,600"'); expect(text('read-me.txt')).toMatch(/Declared by Ines Marlow, Director\./); expect(text('read-me.txt')).toMatch(/have not been checked against HMRC's list, so it is for reading/);
    expect(text('accounts-2026-03-31.html')).toContain('Marlow Joinery Ltd'); expect(text('computation-2026-03-31.html')).not.toContain('Draft');
  });
});

describe('when HMRC says no, or says nothing', () => {
  let w: World, ret: string;
  const mgr = () => w.as('manager');
  beforeAll(async () => { w = await joinery('2026-04-20'); ({ ret } = await firstYear(w)); }, 60_000);

  it('refuses a second return for a company and period it already has', async () => {
    // The other company in this file has the same tax reference, and its return was taken.
    const f = await sendReturn(mgr(), ret, SIGN);
    expect(f).toMatchObject({ status: 'refused', problem: 'HMRC refused it. Original return already received for this period.' }); expect(f.answer.faults).toMatchObject([{ number: 3304 }]);
    expect(await tasks(w)).toEqual([{ title: 'Send the tax return to 31 Mar 2026 again', detail: 'HMRC refused it. Original return already received for this period.', due_on: null }]);
    expect((await returnSent(mgr(), ret)).last).toBeNull();
  });
  it('lets a refused return be put right and sent again', async () => {
    await undoFinal(mgr(), ret, 'The tax reference was another company\'s'); await utr(w, '8596148860');
    await finalReturn(mgr(), ret, INES);
    near.state.hmrc_ct.next = 'refused';
    expect(await sendReturn(mgr(), ret, SIGN)).toMatchObject({ status: 'refused', problem: 'HMRC refused it. The company tax return was refused for a test.' });
    const f = await sendReturn(mgr(), ret, SIGN); kept.push({ day: mgr().today, xml: sent().at(-1)!.body });
    expect(f).toMatchObject({ status: 'accepted', said: { utr: '8596148860' } }); expect(await tasks(w)).toEqual([]);
    expect((await returnSent(mgr(), ret)).all.map((x) => x.status)).toEqual(['refused', 'refused', 'accepted']);
  });
});

describe('when the answer is lost on the way', () => {
  let w: World, ret: string;
  const mgr = () => w.as('manager');
  beforeAll(async () => { w = await joinery('2026-04-20'); await utr(w, '1234567895'); ({ ret } = await firstYear(w)); }, 60_000);

  it('doesn\'t know whether HMRC has it, and says so', async () => {
    near.state.hmrc_ct.next = 'lost';
    const f = await sendReturn(mgr(), ret, SIGN);
    expect(f.status).toBe('unknown'); expect(isLost(f)).toBe(true); expect(f.problem).toMatch(/isn't known whether this arrived/);
    expect((await returnSent(mgr(), ret)).last?.id).toBe(f.id); await expect(undoFinal(mgr(), ret, 'x')).rejects.toThrow(/sent/);
  });
  it('asks HMRC what it has before anything goes again, and finds it there', async () => {
    const before = sent().length;
    await expect(sendReturn(mgr(), ret, SIGN)).rejects.toThrow('HMRC already has this return.');
    expect(sent()).toHaveLength(before); expect((await returnSent(mgr(), ret)).last).toMatchObject({ status: 'accepted', problem: null });
  });
  it('takes somebody\'s word for it when HMRC\'s own service can\'t say', async () => {
    const other = await joinery('2026-04-20'); await utr(other, '2233445566'); const { ret: r } = await firstYear(other), m = other.as('manager');
    near.state.hmrc_ct.next = 'never';
    const f = await sendReturn(m, r, SIGN); expect(f.status).toBe('unknown');
    await expect(sayHad(other.as('accountant'), f.id, false)).rejects.toThrow(/role/); await sayHad(m, f.id, false);
    expect((await returnSent(m, r)).last).toBeNull(); expect((await tasks(other))[0].title).toBe('Send the tax return to 31 Mar 2026 again');
    expect(await sendReturn(m, r, SIGN)).toMatchObject({ status: 'accepted' });
  });
});

describe('where a return can go', () => {
  let w: World, ret: string;
  const mgr = () => w.as('manager');
  beforeAll(async () => { w = await joinery('2026-04-20'); await utr(w, '4455667787'); ({ ret } = await firstYear(w)); }, 60_000);

  it('doesn\'t go to the real HMRC yet, and says why', async () => {
    const put = settings({ NEWBOOKS_STAND_IN: '' });
    try {
      expect(ctClosed(mgr())).toMatch(/^NewBooks can't send a real company tax return yet\. .* file it with other software\.$/);
      await expect(sendReturn(mgr(), ret, SIGN)).rejects.toThrow(/can't send a real company tax return yet/); expect((await returnSent(mgr(), ret)).closed).toMatch(/can't send a real/);
    } finally { put(); }
  });
  it('can be recorded as sent with other software, which settles it', async () => {
    await sweep(w.as('system')); expect(await tasks(w)).toHaveLength(1);
    await expect(returnElsewhere(w.as('accountant'), ret)).rejects.toThrow(/role/); await returnElsewhere(mgr(), ret);
    const s = await returnSent(mgr(), ret); expect(s.last).toMatchObject({ status: 'accepted', elsewhere: true, body: '', by: 'manager' }); expect(await tasks(w)).toEqual([]);
    await expect(sendReturn(mgr(), ret, SIGN)).rejects.toThrow('This return is recorded as sent with other software.'); await expect(undoFinal(mgr(), ret, 'x')).rejects.toThrow(/sent/);
    expect((await w.db.q("select summary from audit_log where org_id = $1 and entity_type = 'filing'", [w.org.id]))[0].summary).toBe('Recorded that the company tax return to 31 Mar 2026 went to HMRC from other software');
  });
  it('goes to the practice copy from a demonstration, without anybody signing in', async () => {
    const demo = await joinery('2026-04-20'); await utr(demo, '8765432106'); const { ret: r } = await firstYear(demo);
    await demo.db.q("update organisations set settings = settings || '{\"demo\": true}' where id = $1", [demo.org.id]);
    for (const who of ['manager', 'accountant', 'system']) demo.as(who).org.settings = { ...demo.as(who).org.settings, demo: true };
    const put = settings({ NEWBOOKS_STAND_IN: '' }), before = near.seen.length;
    try {
      const f = await sendReturn(demo.as('manager'), r, { user: '', password: '' });
      expect(f).toMatchObject({ status: 'accepted', practice: true, test: false }); expect(near.seen).toHaveLength(before);
      kept.push({ day: demo.as('manager').today, xml: envelope({ cls: CT_CLASS, qualifier: 'request', fn: 'submit', transaction: newTransaction(), signIn: { user: 'practice', password: 'practice' }, keys: ctKeys('8765432106'), body: new Xml(f.body) }) });
      expect((await demo.db.q("select summary from audit_log where org_id = $1 and entity_type = 'filing' order by at, id limit 1", [demo.org.id]))[0].summary).toBe('Company tax return to 31 Mar 2026 sent to HMRC (the practice copy)');
    } finally { put(); }
  });
});

describe('a return with a loan made since the tax on loans went up', () => {
  it('is kept back until HMRC\'s service knows the new rate', async () => {
    const w = await joinery('2027-04-03', { formed: '2026-04-01' }), acc = w.as('accountant'), mgr = w.as('manager');
    await saveCompany(acc, { limited_by: 'shares', activity: 'Making and fitting wooden windows', formed_on: '2026-04-01', office: '', utr: '1122334455' });
    await book(w, '2026-04-01', 'Shares issued', { 3000: -100 }); await book(w, '2026-07-01', 'Lent to Ines Marlow', { 2250: 3_000 }); await book(w, '2026-10-31', 'The year', { 4000: -80_000, 5000: 30_000, 6000: 20_000 });
    await closeTo(w, '2027-03-31');
    const id = await beginAccounts(acc, '2027-03-31'), m = await made(acc, id);
    await saveQuestions(acc, id, await answers(w, id, { told: { people: 1, loans: m.told.loans.map((l) => ({ ...l, terms: 'No interest, repayable on demand' })) } }));
    const ret = m.returns[0].id; await saveTaxQuestions(acc, ret, taxAnswers({ lent: [{ name: 'Ines Marlow', owed: 3_000, early: 0, back: [] }], owing: 3_000 }));
    await postTax(mgr, id); await approveAccounts(mgr, id, { on: '2027-04-02', by: (await officers(acc))[0].id });
    expect((await taxReturn(acc, ret)).mine.checks.find((c) => c.key === 'loan_rate')).toMatchObject({ state: 'note', detail: 'HMRC\'s service can\'t take the new rate of tax on these loans until 6 April 2027. The return can be finished now, and sent from that day.' });
    await finalReturn(mgr, ret, INES);
    expect((await returnSent(mgr, ret)).wait).toBe('HMRC\'s service can\'t take the new rate of tax on loans made since 6 April 2026 until 6 April 2027. This return can be sent from that day.');
    await expect(sendReturn(mgr, ret, SIGN)).rejects.toThrow(/until 6 April 2027/);
    // From that day it goes, to a copy of HMRC that is on the same day.
    w.at('2027-04-06');
    const later = await standIns({ hmrc_ct: { taken: [] } }, '2027-04-06'), put = settings({ NEWBOOKS_STAND_IN: later.url });
    try {
      expect((await returnSent(w.as('manager'), ret)).wait).toBeNull();
      const f = await sendReturn(w.as('manager'), ret, SIGN), body = later.seen.find((x) => x.body.includes('<Function>submit</Function>'))!.body;
      kept.push({ day: '2027-04-06', xml: body });
      // £3,000 at 35.75%.
      expect(f).toMatchObject({ status: 'accepted' }); expect(body).toContain('<TotalLoans>3000.00</TotalLoans><TaxChargeable>1072.50</TaxChargeable>');
    } finally { put(); await later.close(); }
  }, 60_000);
});
