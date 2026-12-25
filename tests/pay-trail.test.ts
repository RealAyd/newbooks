import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { World, world } from './world';
import { addStaff, openTasks, passPay, payMonth, soundBooks, startPayroll } from './payroll-world';
import { settings, standIns } from './stand-in';
import { unzip } from './unzip';
import { ask } from '@/server/assistant';
import { auditEvidence, look, trace } from '@/server/assistant/tools';
import { createRequest, evidencePack, findRecord, findRecords, populations, sample, sampleChoice, samplePack } from '@/server/domain/auditing';
import { importStatement, matchTo, payLine, payWays, unmatch } from '@/server/domain/banking';
import { attach, docsFor, search } from '@/server/domain/documents';
import { addOrder, savePension } from '@/server/domain/employees';
import { owedOf, payEach } from '@/server/domain/pay-owed';
import { sendReports } from '@/server/domain/paye-filing';
import { approvePay, prepareRun, recordPaid, submitPay, typeLine, wageList } from '@/server/domain/payroll';
import { trail } from '@/server/domain/trail';
import { parseCsv } from '@/lib/csv';
import { sum } from '@/lib/money';
import type { Day } from '@/lib/dates';

let w: World, monthly: string;
const NEST = { name: 'Nest', reference: 'EMP001234567', relief: 'relief' as const, on: 'band' as const, employer: 3, employee: 5, occupational: false, wait: 0, reenrolOn: null };
const line = async (date: Day, description: string, amount: number) => { await importStatement(w.as('assistant'), w.bank, [{ date, description, amount }]); return (await w.db.q('select id, date, description, amount, journal_id, match_note, suggestion from bank_transactions where org_id = $1 and description = $2 and date = $3', [w.org.id, description, date]))[0] as { id: string; date: Day; description: string; amount: number; journal_id: string | null; match_note: string | null; suggestion: { kind: string; text: string } | null }; };
const file = (name: string, text: string) => ({ name, bytes: new TextEncoder().encode(text) });
const slipOf = async (run: string, id: string): Promise<string> => (await w.db.q('select id from payslips where run_id = $1 and employee_id = $2', [run, id]))[0].id;

describe('following pay from the hours to the bank', () => {
  let anna: string, ben: string, april: string, journal: string, tx: string, near: Awaited<ReturnType<typeof standIns>>, back: () => void;
  const steps = async (type: string, id: string) => (await trail(w.as('auditor'), type, id)).slips.map((s) => `${s.title}: ${s.state}`), checks = async (type: string, id: string) => Object.fromEntries((await trail(w.as('auditor'), type, id)).evidence.map((e) => [e.what, [e.ok, e.detail]]));
  beforeAll(async () => {
    near = await standIns({ hmrc_online: { taken: [] } }, '2026-04-29'); back = settings({ NEWBOOKS_STAND_IN: near.url });
    w = await world({ today: '2026-04-20' });
    monthly = await startPayroll(w, '2026-04-28', { allowance: false });
    await savePension(w.as('accountant'), NEST);
    anna = await addStaff(w, monthly, 'Anna'); ben = await addStaff(w, monthly, 'Ben', { pay: { amount: 3_000_000 } });
    april = (await prepareRun(w.as('accountant'), monthly)).id;
    await typeLine(w.as('accountant'), { runId: april, employeeId: ben, kind: 'bonus', name: 'Referral bonus', amount: 20_000, note: 'Brought in Harbour Hotels' });
  });
  afterAll(async () => { back(); await near.close(); await w.db.close(); });

  it('says what has still to happen', async () => {
    expect(await steps('pay_run', april)).toEqual(['Pay run: waiting', 'In the ledger: waiting', 'Still to pay: waiting', 'Bank: waiting']);
    expect(await checks('pay_run', april)).toEqual({ 'Checked and approved by different people': [false, 'Not approved yet'] });
    await submitPay(w.as('accountant'), april);
    expect((await trail(w.as('auditor'), 'pay_run', april)).slips[0].lines).toEqual(['2 people', 'Waiting for approval']);
  });
  it('proves the entry in the ledger against the payslips', async () => {
    await approvePay(w.as('manager'), april);
    expect(await steps('pay_run', april)).toEqual(['Pay run: done', 'In the ledger: done', 'Still to pay: held', 'Bank: waiting']);
    const c = await checks('pay_run', april);
    expect(c['Checked and approved by different people']).toEqual([true, 'accountant and manager']);
    expect(c['The ledger agrees with the payslips'][0]).toBe(true);
    expect(c['Everybody has been paid'][0]).toBe(false);
    expect(c['Tax and National Insurance sent to HMRC']).toEqual([false, expect.stringMatching(/^£[\d,.]+ for 6 Apr 2026 to 5 May 2026 is due by 22 May 2026$/)]);
    // Nothing can change a payslip once it has been approved, so this gets round the guard to show that the check would notice.
    await w.db.q('alter table payslips disable trigger user');
    await w.db.q('update payslips set tax = tax + 1, net = net - 1 where run_id = $1 and employee_id = $2', [april, anna]);
    expect((await checks('pay_run', april))['The ledger agrees with the payslips']).toEqual([false, expect.stringMatching(/^JNL-\d+ is different from the payslips$/)]);
    await w.db.q('update payslips set tax = tax - 1, net = net + 1 where run_id = $1 and employee_id = $2', [april, anna]);
    await w.db.q('alter table payslips enable trigger user');
    expect((await checks('pay_run', april))['The ledger agrees with the payslips'][0]).toBe(true);
  });
  it('ends at the bank statement, wherever it is started from', async () => {
    w.at('2026-04-29');
    const { lines } = await wageList(w.as('accountant'), april), paid = await line('2026-04-28', 'SALARIES BACS', -sum(lines, (l) => l.amount));
    tx = paid.id; journal = (await w.db.q('select journal_id from pay_runs where id = $1', [april]))[0].journal_id;
    const whole = ['Pay run: done', 'In the ledger: done', 'Paid: done', 'Bank: done'];
    for (const [type, id] of [['pay_run', april], ['journal', journal], ['journal', paid.journal_id!], ['bank_transaction', tx]] as const) expect(await steps(type, id), type).toEqual(whole);
    const c = await checks('pay_run', april);
    expect(c['Pay for April 2026 seen on the bank statement']).toEqual([true, '28 Apr 2026, SALARIES BACS']);
    expect(c['Everybody has been paid'][0]).toBe(true);
  });
  it('shows one person\'s part, and what was entered by hand', async () => {
    const t = await trail(w.as('auditor'), 'payslip', await slipOf(april, ben)), said = Object.fromEntries(t.evidence.map((e) => [e.what, [e.ok, e.detail]]));
    expect([t.title, t.party]).toEqual(['Payslip for Ben Tester', 'Pay for April 2026']);
    expect(t.slips.map((s) => s.title)).toEqual(['Payslip', 'Pay run', 'In the ledger', 'Paid', 'Bank']);
    expect(said['What was entered by hand']).toEqual([true, 'Referral bonus by accountant, Brought in Harbour Hotels']);
    expect(said['Bank details on the pay run']).toEqual([true, 'The account ending 2222. Their details were last entered by accountant on 20 Apr 2026']);
    expect(said['Their pay seen on the bank statement'][0]).toBe(true);
    expect((await trail(w.as('auditor'), 'payslip', await slipOf(april, anna))).evidence[0]).toEqual({ what: 'Worked out from their record', ok: true, detail: 'Nothing on this payslip was entered by hand' });
  });
  it('is closed to people who don\'t look after payroll', async () => {
    for (const who of ['assistant', 'holder', 'staff']) for (const [type, id] of [['pay_run', april], ['payslip', await slipOf(april, ben)], ['journal', journal], ['bank_transaction', tx]] as const) await expect(trail(w.as(who), type, id), `${who} ${type}`).rejects.toThrow();
    // A match is undone by whoever looks after the bank, and the run is owed again. After that it waits for somebody to match it.
    await unmatch(w.as('assistant'), tx, 'Wrong month'); expect(await steps('pay_run', april)).toEqual(['Pay run: done', 'In the ledger: done', 'Still to pay: held', 'Bank: waiting']);
    const { journals } = await recordPaid(w.as('accountant'), april, { date: '2026-04-28' }); expect((await steps('pay_run', april)).slice(2)).toEqual(['Paid: done', 'Bank: waiting']);
    await matchTo(w.as('assistant'), tx, journals[0].id); expect((await steps('pay_run', april)).slice(2)).toEqual(['Paid: done', 'Bank: done']);
    await soundBooks(w);
  });

  it('shows whether HMRC knows, and what it was told', async () => {
    const says = async (type: string, id: string) => (await checks(type, id))['Reported to HMRC'];
    expect(await says('pay_run', april)).toEqual([false, 'HMRC should have been told about it by 28 Apr 2026']);
    expect(await sendReports(w.as('accountant'), { user: 'x', password: 'y', wait: 5, late: { [`1.${april}.2027`]: 'G' } })).toMatchObject({ stopped: null, filings: [{ kind: 'fps', status: 'accepted' }] });
    for (const [type, id] of [['pay_run', april], ['payslip', await slipOf(april, ben)]] as const) expect(await says(type, id), type).toEqual([true, expect.stringMatching(/^HMRC has been told\. The report was accepted on \d+ \w+ \d{4}$/)]);
    // One payslip's evidence has that person's part of the report, and nobody else's.
    const report = async (type: string, id: string) => parseCsv(unzip((await evidencePack(w.as('auditor'), type, id)).data).get('HMRC report of pay on 28 Apr 2026.csv')!.toString('utf8')).map((r) => [r.name, r.taxable_pay]);
    expect(await report('pay_run', april)).toEqual([['Anna Tester', '3000'], ['Ben Tester', '2700']]); expect(await report('payslip', await slipOf(april, ben))).toEqual([['Ben Tester', '2700']]);
  });
  it('can be asked for by an auditor, by the number of a run or of one payslip', async () => {
    const [n] = await w.db.q("select number from employees where id = $1", [ben]);
    expect(await findRecord(w.as('auditor'), 'pyr 1', true)).toBeNull();
    expect(await findRecord(w.as('auditor'), 'pyr 00001', true)).toMatchObject({ type: 'pay_run', id: april });
    expect(await findRecord(w.as('auditor'), `PYR-00001 ${n.number}`, true)).toMatchObject({ type: 'payslip', id: await slipOf(april, ben) });
    // The search leaves pay out unless it is asked for, and for anybody who may not see it.
    expect(await findRecords(w.as('auditor'), 'PYR-00001')).toEqual([]); expect(await findRecords(w.as('assistant'), 'PYR-00001', true)).toEqual([]);
    const id = await createRequest(w.as('auditor'), { title: 'Support for April pay', reference: `PYR-00001 ${n.number}` }), [r] = await w.db.q('select entity_type, response from audit_requests where id = $1', [id]);
    expect(r.entity_type).toBe('payslip'); expect(r.response).toContain('Payslip for Ben Tester, Pay for April 2026'); expect(r.response).toContain('Every document and approval is present.');
  });
  it('puts the payslips and the working in the evidence', async () => {
    const run = unzip((await evidencePack(w.as('auditor'), 'pay_run', april)).data), csv = run.get('Pay by person.csv')!.toString('utf8').trim().split(/\r?\n/);
    expect([...run.keys()]).toEqual(['Summary.txt', 'Records.csv', 'History.csv', 'Pay by person.csv', 'Payslips.pdf', 'HMRC report of pay on 28 Apr 2026.csv']);
    expect(csv).toHaveLength(4); expect(csv[1]).toContain('Anna Tester'); expect(csv[3]).toMatch(/^Total,,,,,5700,5700,/);
    expect(run.get('Payslips.pdf')!.subarray(0, 5).toString()).toBe('%PDF-');
    const one = unzip((await evidencePack(w.as('auditor'), 'payslip', await slipOf(april, anna))).data), how = one.get('How it was worked out.csv')!.toString('utf8');
    expect([...one.keys()]).toEqual(['Summary.txt', 'Records.csv', 'History.csv', 'Payslip.pdf', 'How it was worked out.csv', 'HMRC report of pay on 28 Apr 2026.csv']);
    expect(how).toContain('Income Tax,Taxable pay,3000,'); expect(how).toMatch(/National Insurance,National Insurance,156\.16,/);
    await expect(evidencePack(w.as('assistant'), 'pay_run', april)).rejects.toThrow();
  });
  it('can be sampled', async () => {
    const c = w.as('auditor'), choice = sampleChoice(c, { of: 'pay', size: '5' });
    expect(populations(c).map(([k]) => k)).toContain('pay'); expect(choice.population).toBe('pay');
    const s = await sample(c, choice); expect(s).toMatchObject({ count: 2, value: 570_000 }); expect(s.items.map((i) => [i.party, i.amount, i.complete])).toEqual([['Anna Tester', 300_000, true], ['Ben Tester', 270_000, true]]);
    const files = [...unzip((await samplePack(c, choice)).data).keys()]; expect(files.filter((f) => f.endsWith('Payslip.pdf'))).toHaveLength(2);
    const without = { ...c, org: { ...c.org, modules: c.org.modules.filter((m) => m !== 'payroll') } };
    expect(populations(without).map(([k]) => k)).not.toContain('pay'); expect(sampleChoice(without, { of: 'pay' }).population).toBe('purchases'); await expect(sample(without, choice)).rejects.toThrow('Choose what to sample');
  });
  it('never reaches the assistant', async () => {
    const c = w.as('director'), [j] = await w.db.q('select number from journals where id = $1', [journal]);
    await expect(trace(c, { reference: 'PYR-00001' })).rejects.toThrow('Nothing has the reference');
    const told = await trace(c, { reference: j.number }); expect(told.said).toContain('came from payroll'); expect(JSON.stringify(told)).not.toMatch(/Tester|Pay run|5,?700/);
    expect((await ask(c, `What happened to ${j.number}?`)).answer.text).toContain('The assistant doesn\'t read anybody\'s pay');
    const asked = await auditEvidence(w.as('auditor')); expect(asked.said).toContain('It is about somebody\'s pay, which the assistant doesn\'t read.'); expect(JSON.stringify(asked)).not.toMatch(/Tester|£/);
  });
});

describe('files about somebody on the payroll', () => {
  let anna: string, april: string;
  beforeAll(async () => {
    w = await world({ today: '2026-04-20' });
    monthly = await startPayroll(w, '2026-04-28', { allowance: false });
    anna = await addStaff(w, monthly, 'Anna'); april = (await prepareRun(w.as('accountant'), monthly)).id;
  });
  afterAll(() => w.db.close());
  const finds = async (who: string, words: string, pay?: boolean) => (await search(w.as(who), words, 60, { pay })).map((f) => f.title);

  it('are added by whoever runs payroll, and only seen by people who look after it', async () => {
    expect(await attach(w.as('accountant'), 'employee', anna, [file('Contract.txt', 'Terms of employment for Anna Tester, thirty six thousand')])).toBe(1);
    expect(await attach(w.as('accountant'), 'pay_run', april, [file('Hours.csv', 'Number,Hours\n1,150')])).toBe(1);
    for (const who of ['assistant', 'auditor', 'ceo', 'staff']) await expect(attach(w.as(who), 'employee', anna, [file('x.txt', 'x')]), who).rejects.toThrow();
    expect(await finds('accountant', 'terms employment', true)).toEqual(['Contract.txt']); expect(await finds('auditor', 'terms employment', true)).toEqual(['Contract.txt']);
    expect(await finds('assistant', 'terms employment', true)).toEqual([]); expect(await finds('assistant', 'hours.csv', true)).toEqual([]);
    expect((await docsFor(w.as('auditor'), 'employee', anna)).map((d) => d.filename)).toEqual(['Contract.txt']); expect(await docsFor(w.as('assistant'), 'employee', anna)).toEqual([]);
  });
  it('are never found by the assistant, whoever is asking', async () => {
    expect(await finds('director', 'terms employment')).toEqual([]);
    expect((await look(w.as('director'), { text: 'terms of employment' })).said).toContain('Nothing in the records mentions');
  });
  it('stay private when the same file is on something else as well', async () => {
    const [d] = await w.db.q("select id from documents where org_id = $1 and filename = 'Contract.txt'", [w.org.id]);
    await w.db.q("insert into document_links (org_id, document_id, entity_type, entity_id) values ($1, $2, 'supplier', $3)", [w.org.id, d.id, w.supplier.screens]);
    expect(await docsFor(w.as('assistant'), 'supplier', w.supplier.screens)).toEqual([]); expect((await docsFor(w.as('accountant'), 'supplier', w.supplier.screens)).map((x) => x.filename)).toEqual(['Contract.txt']);
  });
  it('go with the evidence for their pay', async () => {
    await passPay(w, april);
    expect([...unzip((await evidencePack(w.as('auditor'), 'payslip', await slipOf(april, anna))).data).keys()]).toEqual(expect.arrayContaining(['Documents/Payslip Contract.txt', 'Documents/Pay run Hours.csv']));
  });
});

describe('saying what a bank line paid', () => {
  it('settles a deduction the bank didn\'t name, and can be undone', async () => {
    w = await world({ today: '2026-04-20' });
    monthly = await startPayroll(w, '2026-04-28', { allowance: false });
    const anna = await addStaff(w, monthly, 'Anna');
    await addOrder(w.as('accountant'), anna, { kind: 'council', payee: 'Leeds City Council', reference: 'CT5512', received: '2026-04-05', owed: 50_000 });
    await payMonth(w, monthly, '2026-04-20'); w.at('2026-05-11');
    const [o] = (await owedOf(w.as('accountant'), 'pay_other')).rows, tx = await line('2026-05-11', 'CARD PAYMENT 5512', -o.left), other = await line('2026-05-11', 'CARD PAYMENT 7', -(o.left + 1));
    const ways = await payWays(w.as('assistant'), [tx, other]); expect(ways[tx.id].map((x) => x.text)).toEqual(['Leeds City Council, April 2026']); expect(ways[other.id]).toEqual([]);
    await expect(payLine(w.as('auditor'), tx.id, ways[tx.id][0].key)).rejects.toThrow(); await expect(payLine(w.as('assistant'), other.id, ways[tx.id][0].key)).rejects.toThrow('Nothing payroll is waiting to pay is for this amount any more.');
    expect(await payLine(w.as('assistant'), tx.id, ways[tx.id][0].key)).toBe('Leeds City Council, April 2026');
    expect((await owedOf(w.as('accountant'), 'pay_other')).left).toBe(0); await expect(payLine(w.as('assistant'), tx.id, ways[tx.id][0].key)).rejects.toThrow('already matched');
    await soundBooks(w);
    await unmatch(w.as('assistant'), tx.id, 'That was the stationery'); expect((await owedOf(w.as('accountant'), 'pay_other')).left).toBe(o.left);
    await soundBooks(w); await w.db.close();
  });
  it('pays whoever the line names when two people are paid the same', async () => {
    w = await world({ today: '2026-04-20' });
    monthly = await startPayroll(w, '2026-04-28', { allowance: false, eachPerson: true });
    const anna = await addStaff(w, monthly, 'Anna'), ben = await addStaff(w, monthly, 'Ben'), cara = await addStaff(w, monthly, 'Cara', { pay: { amount: 2_400_000 } }), april = await payMonth(w, monthly, '2026-04-20');
    w.at('2026-04-30');
    const { lines, run } = await wageList(w.as('accountant'), april), due = (id: string) => lines.find((l) => l.employeeId === id)!.amount, left = async () => (await wageList(w.as('accountant'), april)).lines.filter((l) => l.amount).map((l) => l.name);
    const tx = await line('2026-04-28', 'FP B TESTER', -due(ben)), ways = (await payWays(w.as('assistant'), [tx]))[tx.id];
    // One person's pay is offered, never taken for granted, and the page doesn't say whose it is.
    expect(tx.journal_id).toBeNull(); expect(ways.map((x) => x.text)).toEqual([`${run.number}, pay for April 2026, to one person`]);
    await payLine(w.as('assistant'), tx.id, ways[0].key); expect(await left()).toEqual(['Anna Tester', 'Cara Tester']);
    await soundBooks(w);
    // Once the other two are there, they are matched without asking.
    await line('2026-04-28', 'FP ANNA TESTER', -due(anna)); expect(await left()).toEqual(['Anna Tester', 'Cara Tester']);
    await line('2026-04-29', 'FP CARA TESTER', -due(cara)); expect(await left()).toEqual([]);
    expect(await openTasks(w, 'pay_people')).toEqual([]);
    const said = await trail(w.as('auditor'), 'payslip', await slipOf(april, ben)); expect(said.slips.map((s) => s.title)).toEqual(['Payslip', 'Pay run', 'In the ledger', 'Paid', 'Bank']); expect(said.slips.at(-1)!.lines.join(' ')).toContain('FP B TESTER');
    await soundBooks(w); await w.db.close();
  });
  it('pairs each line with the person it names, in whatever order they come', async () => {
    w = await world({ today: '2026-04-20' });
    monthly = await startPayroll(w, '2026-04-28', { allowance: false, eachPerson: true });
    const ids = [await addStaff(w, monthly, 'Anna'), await addStaff(w, monthly, 'Ben'), await addStaff(w, monthly, 'Cara'), await addStaff(w, monthly, 'Dev')], april = await payMonth(w, monthly, '2026-04-20');
    w.at('2026-04-30');
    const { lines } = await wageList(w.as('accountant'), april), each = lines[0].amount, words = ['FP D TESTER', 'FASTER PAYMENT 81', 'FP TESTER ANNA', 'FP MR B TESTER'];
    for (const x of words) await line('2026-04-28', x, -each);
    const by = async (id: string) => (await w.db.q('select t.description as d from bank_transactions t join pay_payments p on p.journal_id = t.journal_id where p.run_id = $1 and p.employee_id = $2', [april, id]))[0].d;
    expect(await Promise.all(ids.map(by))).toEqual(['FP TESTER ANNA', 'FP MR B TESTER', 'FASTER PAYMENT 81', 'FP D TESTER']);
    const t = await trail(w.as('auditor'), 'pay_run', april); expect(t.slips.map((s) => s.title)).toEqual(['Pay run', 'In the ledger', 'Paid', 'Bank']); expect(t.slips[2].lines).toEqual(['4 payments, one for each person']); expect(t.evidence.find((e) => e.what.includes('bank statement'))).toMatchObject({ ok: true, detail: '4 of 4 payments' });
    await soundBooks(w); await w.db.close();
  });
});

describe('several deductions sent on together', () => {
  it('are all recorded, or none of them', async () => {
    w = await world({ today: '2026-04-20' });
    monthly = await startPayroll(w, '2026-04-28', { allowance: false });
    for (const [name, payee] of [['Anna', 'Leeds City Council'], ['Ben', 'York City Council']]) await addOrder(w.as('accountant'), await addStaff(w, monthly, name), { kind: 'council', payee, reference: `${name} 1`, received: '2026-04-05', owed: 50_000 });
    await payMonth(w, monthly, '2026-04-20'); w.at('2026-05-11');
    const { rows } = await owedOf(w.as('accountant'), 'pay_other'), all = rows.map((r) => ({ whose: r.whose, amount: r.left })), o = { date: '2026-05-11' };
    await expect(payEach(w.as('accountant'), [], o)).rejects.toThrow('Choose what was paid.');
    await expect(payEach(w.as('accountant'), [all[0], { ...all[1], amount: all[1].amount + 1 }], o)).rejects.toThrow('is owed'); expect((await owedOf(w.as('accountant'), 'pay_other')).left).toBe(sum(all, (x) => x.amount));
    expect(await payEach(w.as('accountant'), all, o)).toBe(sum(all, (x) => x.amount)); expect((await owedOf(w.as('accountant'), 'pay_other')).left).toBe(0);
    await soundBooks(w); await w.db.close();
  });
});
