import { expect, test, type Locator, type Page } from '@playwright/test';
import { as, atTheBank, said } from './people';

// December's pay is worked out but can't go yet, because nobody has entered the hours of the one person paid by the hour.
test.describe.configure({ mode: 'serial' });
let tom: Page, grace: Page, priya: Page, aisha: Page, helen: Page, sam: Page, run = '';
test.beforeAll(async ({ browser }) => { [tom, grace, priya, aisha, helen, sam] = await Promise.all(['Tom Ashworth', 'Grace Okafor', 'Priya Nair', 'Aisha Rahman', 'Helen Calder', 'Sam Whitlock'].map((n) => as(browser, n))); });

type View = 'Pay' | 'Time away' | 'Details' | 'Forms and letters';
/** Opens a part of somebody's payroll record. */
async function record(p: Page, name: string, view: View = 'Pay'): Promise<void> {
  await p.goto(`/payroll/people?q=${encodeURIComponent(name)}`); const at = p.getByRole('row', { name: new RegExp(name) }).getByRole('link').first();
  if (!(await at.count())) await p.goto(`/payroll/people?view=left&q=${encodeURIComponent(name)}`);
  await at.click(); await expect(p.getByRole('heading', { level: 1 })).toHaveText(name);
  if (view !== 'Pay') { await p.locator('.tabs').getByRole('link', { name: view }).click(); await expect(p.locator('.tabs [aria-current]')).toHaveText(view); }
}
const open = (p: Page | Locator, name: string) => p.getByRole('button', { name, exact: true }).click();
const box = (p: Page) => p.getByRole('dialog');
const file = (name: string, text: string) => ({ name, mimeType: 'text/csv', buffer: Buffer.from(text) });
const yes = (p: Page) => p.once('dialog', (d) => void d.accept());

test('pay waits for somebody\'s hours, and can\'t be sent for approval without them', async () => {
  await tom.goto('/work'); await tom.getByRole('link', { name: 'Check pay for December 2026' }).click(); await expect(tom.locator('.doc-head')).toContainText('PYR-00009'); run = new URL(tom.url()).pathname;
  await expect(tom.locator('main')).toContainText('Put these right first'); await expect(tom.getByRole('button', { name: /for approval$/ })).toHaveCount(0);
  await tom.getByLabel('Hours for Maya Fenwick').fill('97.5'); await tom.getByLabel('Overtime for Maya Fenwick').fill('4'); await tom.getByRole('button', { name: 'Save these hours' }).click();
  await said(tom, 'Hours saved for 1 person, and their pay worked out again.'); await expect(tom.locator('.doc-head')).toContainText('22 people, £44,337.74'); await expect(tom.getByText('Put these right first')).toHaveCount(0);
});

test('the hours can come from a file instead, and the file stays with the pay run', async () => {
  await open(tom, 'Read them from a file'); await tom.locator('input[type=file][name=file]').first().setInputFiles(file('December hours.csv', 'Payroll number,Name,Hours,Overtime hours\n112,Maya Fenwick,60,\n112,Maya Fenwick,37.5,4\n'));
  await tom.getByRole('button', { name: 'Read the hours' }).click(); await said(tom, /1 person/); await expect(tom.locator('.doc-head')).toContainText('£44,337.74');
  await tom.goto(run); await expect(tom.locator('.papers')).toContainText('December hours.csv');
});

test('a payslip can be added to, changed and put back, and says who did it', async () => {
  await tom.goto(run); await tom.getByRole('row', { name: /^Owen Pryce/ }).last().getByRole('link').click(); await expect(tom.locator('.doc-head')).toContainText('Owen Pryce');
  const before = await tom.locator('.doc-head').innerText();
  await open(tom, 'Add to this payslip'); await tom.getByLabel('What it is for').selectOption({ label: 'Bonus' }); await tom.getByLabel('Amount', { exact: true }).fill('250'); await tom.getByLabel(/^Why/).fill('Finished the Tarn Valley job early'); await tom.getByRole('button', { name: 'Add it', exact: true }).click();
  await said(tom, 'Added, and the payslip worked out again.'); const bonus = tom.getByRole('row', { name: /^Bonus/ }); await expect(bonus).toContainText('250.00'); await expect(bonus).toContainText('Added by Tom Ashworth. Finished the Tarn Valley job early.');
  await open(bonus, 'Change'); await box(tom).getByLabel('Amount').fill('300'); await box(tom).getByRole('button', { name: 'Save' }).click(); await said(tom, 'Changed, and the payslip worked out again.'); await expect(bonus).toContainText('300.00');
  await open(bonus, 'Take away'); await said(tom, 'Taken away.'); await expect(bonus).toHaveCount(0);
  const salary = tom.getByRole('row', { name: /^Salary/ }); await open(salary, 'Change'); await box(tom).getByLabel('Amount').fill('3500'); await box(tom).getByLabel('Why').fill('A day taken as unpaid'); await box(tom).getByRole('button', { name: 'Save' }).click();
  await expect(salary).toContainText('3,500.00'); await open(salary, 'Undo'); await said(tom, 'Back to what NewBooks worked out.'); await expect(salary).toContainText('3,600.00'); await expect.poll(() => tom.locator('.doc-head').innerText()).toBe(before);
});

test('one person checks it, another sends it back with a reason, and then approves it', async () => {
  await tom.goto(run); await tom.getByRole('button', { name: 'Send £44,337.74 for approval' }).click(); await expect(tom.locator('.doc-head')).toContainText('Waiting for approval'); await expect(tom.getByRole('button', { name: /^Approve/ })).toHaveCount(0);
  await grace.goto('/work'); await grace.getByRole('link', { name: 'Approve pay for December 2026' }).click(); await grace.getByLabel('Comment').fill('Check that Maya worked on the 24th.'); await grace.getByRole('button', { name: 'Send it back' }).click(); await expect(grace.locator('.doc-head')).toContainText('Being checked');
  await tom.goto('/work'); await tom.getByRole('link', { name: /^Pay for December 2026 was sent back/ }).click(); await expect(tom.locator('main')).toContainText('Check that Maya worked on the 24th.');
  await tom.getByRole('button', { name: 'Send £44,337.74 for approval' }).click(); await expect(tom.locator('.doc-head')).toContainText('Waiting for approval');
  await tom.getByRole('button', { name: 'Take it back' }).click(); await expect(tom.locator('.doc-head')).toContainText('Being checked'); await tom.getByRole('button', { name: 'Send £44,337.74 for approval' }).click(); await expect(tom.locator('.doc-head')).toContainText('Waiting for approval');
  await grace.goto(run); await grace.getByRole('button', { name: 'Approve £44,337.74' }).click(); await expect(grace.locator('.doc-head')).toContainText('Approved, not paid yet'); await expect(grace.locator('.slips')).toContainText('In the ledger');
});

test('the list for the bank has everybody on it, and a payment recorded by mistake is taken back by somebody who can approve pay', async () => {
  await tom.goto(run); const [got] = await Promise.all([tom.waitForEvent('download'), tom.getByRole('button', { name: 'Download the file for the bank' }).click()]); const rows = (await (await got.createReadStream()).toArray()).join('').trim().split(/\r?\n/);
  // The bank's own layout: a line for the whole of it, then one for each person, that together come to what was approved.
  expect(rows).toHaveLength(23); expect(rows.join('\n')).toContain('Maya Fenwick'); expect(rows.reduce((n, r) => n + Math.round(Number(r.split(',')[16] || 0) * 100), 0)).toBe(4_433_774);
  await tom.getByRole('button', { name: 'Record as paid' }).click(); await expect(tom.locator('.doc-head')).toContainText('paid on 25 Dec 2026'); await expect(tom.getByRole('button', { name: 'It was never paid' })).toHaveCount(0);
  await grace.goto(run); await open(grace, 'It was never paid'); await grace.getByLabel('What happened').fill('Recorded before the bank had sent it'); await grace.getByRole('button', { name: 'Take back the record of payment' }).click(); await expect(grace.locator('.doc-head')).toContainText('Approved, not paid yet');
});

test('people can be paid a few at a time, and pay that comes back is paid again', async () => {
  await tom.goto(run); await tom.getByLabel(/^Only some of them/).check(); for (const n of ['Aisha Rahman', 'Owen Pryce']) await tom.getByLabel(n, { exact: false }).check(); await tom.getByRole('button', { name: 'Record as paid' }).click(); await said(tom, 'Recorded as paid: £4,907.88. £39,429.86 is still to be paid.'); await expect(tom.locator('.doc-head')).toContainText('Approved, not paid yet'); await expect(tom.getByText('20 people', { exact: true })).toBeVisible();
  await tom.getByRole('button', { name: 'Record as paid' }).click(); await expect(tom.locator('.doc-head')).toContainText('paid on 25 Dec 2026');
  await open(tom, 'Somebody\'s pay came back'); const whose = tom.getByLabel('Whose pay came back'); await whose.selectOption({ label: await whose.locator('option', { hasText: 'Owen Pryce' }).innerText() }); await tom.getByLabel('Why').fill('Account closed'); await tom.getByRole('button', { name: 'Record it' }).click();
  await expect(tom.locator('.doc-head')).toContainText('Approved, not paid yet'); await expect(tom.locator('.slips')).toContainText('Sent back by the bank');
  await tom.getByRole('button', { name: 'Record as paid' }).click(); await expect(tom.locator('.doc-head')).toContainText('paid on 25 Dec 2026');
});

test('HMRC is told about December\'s pay, and what it was told can be read back', async () => {
  await tom.goto('/work'); await tom.getByRole('link', { name: 'Tell HMRC about pay on 31 Dec 2026' }).click(); await expect(tom.getByRole('heading', { level: 1 })).toHaveText('Reports to HMRC');
  await tom.getByRole('link', { name: 'Report of pay on 31 Dec 2026' }).click(); await expect(tom.locator('main .lead')).toContainText('This is what it says if it goes now.'); await expect(tom.locator('.told > details')).toHaveCount(22);
  await sam.goto('/payroll/hmrc'); await expect(sam.getByRole('link', { name: 'Report of pay on 31 Dec 2026' })).toBeVisible(); await expect(sam.getByRole('button', { name: 'Send it' })).toHaveCount(0);
  await tom.getByRole('link', { name: 'Send it' }).click(); await expect(tom.getByRole('row', { name: /^Summary for 6 Dec 2026/ })).toContainText('reclaimed of statutory pay'); await open(tom, 'Send 2 reports'); await said(tom, 'HMRC has accepted 2 reports.'); await expect(tom.locator('main .lead')).toHaveText('HMRC has everything it needs so far.');
  await tom.getByRole('link', { name: 'Report of pay on 31 Dec 2026' }).click(); await tom.waitForURL(/hmrc\/[0-9a-f-]{36}$/); await expect(tom.locator('main')).toContainText('HMRC\'s receipt has the same mark'); const owen = tom.locator('.told > details', { hasText: 'Owen Pryce' }); await owen.locator('summary').click(); await expect(owen).toContainText('National Insurance number'); await expect(owen).toContainText('3,600.00');
  const [got] = await Promise.all([tom.waitForEvent('download'), tom.getByRole('link', { name: 'Download it' }).click()]), rows = (await (await got.createReadStream()).toArray()).join('').trim().split(/\r?\n/); expect(rows).toHaveLength(23);
  await tom.goto(run); await expect(tom.locator('main')).toContainText('HMRC has been told. The report was accepted'); await tom.goto('/work'); await expect(tom.getByRole('link', { name: /^Tell HMRC/ })).toHaveCount(0);
});

test('what December owes to HMRC and the pension is paid on, and can be taken back', async () => {
  await tom.goto('/payroll/owed'); await expect(tom.locator('main')).toContainText('£15,480.06'); await expect(tom.locator('main')).toContainText('900PC00441012');
  await tom.getByRole('button', { name: 'Record a payment' }).first().click(); await tom.getByRole('button', { name: 'Record it' }).click(); await said(tom, /15,480\.06/);
  const sent = tom.getByRole('row', { name: /15,480\.06/ }).last(); await open(sent, 'Undo'); await box(tom).getByLabel('What happened').fill('The bank sent it back'); await box(tom).getByRole('button', { name: 'Take it back' }).click();
  await expect(tom.getByRole('button', { name: 'Record a payment' })).toHaveCount(2);
  await tom.getByRole('row', { name: /^Child Maintenance Service/ }).getByRole('checkbox').first().check(); await open(tom, 'Record the ticked ones as paid'); await said(tom, /164\.00/);
  await open(tom.getByRole('row', { name: /^25 Dec 2026.*Child Maintenance Service|Child Maintenance Service.*25 Dec 2026/ }), 'Undo'); await box(tom).getByLabel('What happened').fill('Recorded too soon'); await box(tom).getByRole('button', { name: 'Take it back' }).click(); await expect(tom.getByRole('button', { name: 'Record the ticked ones as paid' })).toBeVisible();
});

test('a bank line that paid child maintenance is settled with one press, by somebody who can\'t see pay', async () => {
  await priya.goto('/payroll'); await expect(priya.getByRole('heading', { level: 1 })).toContainText('isn\'t open to you');
  await atTheBank(priya, [{ text: 'FASTER PAYMENT 5512', amount: '164.00', out: true, on: '2026-12-24' }]); await said(priya, '1 line came from the bank');
  const line = priya.locator('.bank-lines > li', { hasText: 'FASTER PAYMENT 5512' }); await expect(line).toContainText('This is the amount owed for Child Maintenance Service, December 2026.');
  await line.getByRole('button', { name: 'Yes, that is what it paid' }).click(); await said(priya, 'Recorded as paid: Child Maintenance Service, December 2026.');
  await tom.goto('/payroll/owed'); await expect(tom.getByRole('button', { name: 'Record the ticked ones as paid' })).toHaveCount(0);
  await priya.goto('/banking'); await open(priya.getByRole('row', { name: /FASTER PAYMENT 5512/ }), 'Undo'); await expect(box(priya)).toContainText('The payment will be reversed, and what it paid will be owed again.'); await box(priya).getByLabel('Why it is wrong').fill('Not ours'); await box(priya).getByRole('button', { name: 'Undo the match' }).click(); await said(priya, 'Undone. The line is back with the ones to explain.');
  await tom.reload(); await expect(tom.getByRole('button', { name: 'Record the ticked ones as paid' })).toBeVisible();
});

test('the auditor can follow one payslip from the hours to the bank, and take the evidence away', async () => {
  await sam.goto('/documents?q=PYR-00009'); await sam.getByRole('link', { name: /PYR-00009/ }).first().click(); await expect(sam.locator('.slips')).toContainText('In the ledger'); await expect(sam.locator('main')).toContainText('The ledger agrees with the payslips');
  const [got] = await Promise.all([sam.waitForEvent('download'), sam.getByRole('link', { name: 'Download the evidence' }).first().click()]); expect(got.suggestedFilename()).toBe('Evidence Pay for December 2026 Monthly staff.zip');
  await sam.goto('/payroll/settings'); await expect(sam.getByRole('heading', { level: 1 })).toContainText('isn\'t open to you');
});

test('everybody who signs in finds their own payslips, and nobody else\'s', async () => {
  await aisha.goto('/payslips'); const latest = aisha.getByRole('row', { name: /December 2026/ }); await expect(latest).toContainText('2,166.44');
  const mine = (await latest.getByRole('link').first().getAttribute('href'))!; expect((await aisha.request.get(mine)).headers()['content-type']).toBe('application/pdf'); expect((await priya.request.get(mine)).status()).toBe(404);
  await aisha.goto('/payroll'); await expect(aisha.getByRole('heading', { level: 1 })).toContainText('isn\'t open to you'); await helen.goto(run); await expect(helen.locator('.doc-head')).toContainText('PYR-00009');
});

test('somebody new comes from their P45, and their record is kept up', async () => {
  await tom.goto('/payroll/people'); await tom.getByRole('link', { name: 'Add somebody' }).click();
  await tom.getByLabel('First names').fill('Wren'); await tom.getByLabel('Last name').fill('Abbott'); await tom.getByLabel('Date of birth').fill('1991-04-17'); await tom.getByLabel('Sex').selectOption({ label: 'Female' }); await tom.getByLabel('National Insurance number').fill('PZ 00 01 30 A');
  await tom.getByLabel('Address', { exact: false }).first().fill('3 Kiln Lane\nTarnwick'); await tom.getByLabel('Postcode', { exact: true }).fill('EM2 4AB'); await tom.getByLabel('Job', { exact: true }).fill('Fitter'); await tom.getByLabel('Start date').fill('2027-01-04');
  await tom.getByLabel('Salary for a year').fill('27,000'); await tom.getByLabel(/^Hours a week/).fill('37.5'); await tom.getByLabel(/^Department/).selectOption({ label: 'Projects' });
  await tom.getByLabel(/^Tax code/).fill('1257L'); await tom.getByLabel(/^Total pay to date/).fill('18,450.20'); await tom.getByLabel('Total tax to date').fill('1,650.00'); await tom.getByLabel('Email', { exact: false }).first().fill('wren.abbott@postbox.example'); await tom.getByLabel('Sort code').fill('00-00-15'); await tom.getByLabel('Account number').fill('12345678');
  await tom.getByRole('button', { name: 'Add them' }).click(); await said(tom, 'Wren Abbott has been added, with payroll number EMP-00001.'); await expect(tom.locator('main')).toContainText('£27,000 a year');

  await open(tom, 'Change what they are paid'); await tom.getByLabel('From', { exact: false }).first().fill('2027-02-01'); await tom.getByLabel('Salary for a year').fill('28000'); await open(tom, 'Save their pay'); await said(tom, 'Pay saved from 1 Feb 2027.');
  yes(tom); await open(tom, 'Take off'); await said(tom, 'Taken off.'); await expect(tom.locator('main')).not.toContainText('28,000');
  await open(tom, 'Add something regular'); await tom.getByLabel(/^Other pay/).check(); await tom.getByLabel(/^What it is for/).fill('Tool allowance'); await tom.getByLabel('Each pay day').fill('40'); await tom.getByRole('button', { name: 'Add it to their pay' }).click(); await said(tom, 'Added. It is in every pay from then on.');
  await tom.getByRole('row', { name: /Tool allowance/ }).getByRole('button', { name: 'Stop' }).click(); await box(tom).getByRole('button', { name: 'Stop it' }).click(); await said(tom, 'Stopped.');
  await open(tom, 'Add an order'); await tom.getByLabel('What kind of order it is').selectOption({ label: 'Council tax, England' }); await tom.getByLabel(/^Who the money goes to/).fill('Eastmere Council'); await tom.getByLabel(/^Total owed/).fill('640'); await tom.getByRole('button', { name: 'Add this order' }).click(); await said(tom, 'Added. It is taken from their next pay.');
  await tom.getByRole('row', { name: /Eastmere Council/ }).getByRole('button', { name: 'Stop' }).click(); await box(tom).getByRole('button', { name: 'Stop it' }).click(); await said(tom, 'Stopped.');

  await tom.locator('.tabs').getByRole('link', { name: 'Details' }).click(); await open(tom, 'Change these details'); await tom.getByLabel('Job', { exact: true }).fill('Senior fitter'); await tom.getByRole('button', { name: 'Save', exact: true }).click(); await said(tom, 'Details saved.'); await expect(tom.locator('main .lead')).toContainText('Senior fitter');
  await open(tom, 'Change their tax or National Insurance'); await tom.getByLabel(/^Tax code/).fill('BR'); await tom.getByRole('button', { name: 'Save', exact: true }).last().click(); await said(tom, /^Tax and National Insurance saved/);
  await open(tom, 'Change the bank details'); await tom.getByLabel('Account number').fill('87654321'); await open(tom, 'Save the bank details'); await said(tom, /^Bank details saved/); await expect(tom.locator('main')).toContainText('4321');
  yes(tom); await open(tom, 'Take them off'); await said(tom, 'Bank details taken off.'); await expect(tom.locator('main')).toContainText('They have no bank details yet.');
});

test('the pension follows what somebody asks for', async () => {
  await record(tom, 'Wren Abbott', 'Details'); await open(tom, 'They don\'t have to be checked'); await tom.getByLabel(/^Why/).fill('Has no contract of employment'); await tom.getByRole('button', { name: 'Leave them out' }).click(); await expect(tom.getByRole('button', { name: 'Check them again' })).toBeVisible(); await open(tom, 'Check them again');
  await open(tom, 'Put them in it'); await tom.getByLabel(/^First day/).fill('2027-01-04'); await tom.getByRole('button', { name: 'Put them in' }).click(); await expect(tom.getByRole('button', { name: 'They are leaving it' })).toBeVisible();
  await open(tom, 'Change what is paid in'); await tom.getByLabel(/^Their own percentages/).check(); await tom.getByLabel(/^From them/).fill('6'); await tom.getByLabel(/^From you/).fill('4'); await tom.getByRole('button', { name: 'Save', exact: true }).last().click(); await said(tom, 'Their own contributions are saved.');
  await record(tom, 'Kit Rowntree', 'Forms and letters'); await tom.getByRole('button', { name: /^Email it to kit/ }).click(); await said(tom, 'The letter is on its way.'); await expect(tom.locator('main')).toContainText('They were written to on 25 Dec 2026.');
});

test('somebody whose pay moves here part way through the year carries on from what they had', async () => {
  await tom.goto('/payroll/people/new'); await tom.getByLabel('First names').fill('Idris'); await tom.getByLabel('Last name').fill('Vane'); await tom.getByLabel('Date of birth').fill('1985-06-02'); await tom.getByLabel('Sex').selectOption({ label: 'Male' }); await tom.getByLabel('National Insurance number').fill('PZ 00 01 40 A'); await tom.getByLabel('Start date').fill('2025-09-01');
  await tom.getByLabel('Salary for a year').fill('36000'); await tom.getByLabel(/^Another payroll has paid them for this job/).check(); await tom.getByLabel('First day that NewBooks pays them for').fill('2027-01-01'); await tom.getByLabel(/^A code from HMRC/).check(); await tom.getByLabel(/^Tax code/).fill('1257L'); await tom.getByRole('button', { name: 'Add them' }).click(); await said(tom, /^Idris Vane has been added/);
  await expect(tom.locator('main')).toContainText('pay so far this year'); await record(tom, 'Idris Vane', 'Details'); await open(tom, 'Enter what they were paid'); await tom.getByLabel(/^Taxable pay/).fill('27,000.00'); await tom.getByLabel('Tax taken', { exact: true }).fill('3,512.60'); await open(tom, 'Save these figures'); await said(tom, 'Saved. Tax and National Insurance carry on from these figures.');
  await expect(tom.locator('main')).not.toContainText('pay so far this year yet');
});

test('time away is recorded, changed and taken out, and says when HMRC\'s form is owed', async () => {
  await record(tom, 'Nadia Petrov', 'Time away'); await open(tom, 'Record time away'); await tom.getByLabel('Why they are away').selectOption({ label: 'Sick' }); await tom.getByLabel('First day away').fill('2026-12-21'); await tom.getByRole('button', { name: 'Record it' }).click(); await said(tom, 'Recorded. It is in the next pay that covers it.');
  const sick = tom.getByRole('row', { name: /^Sick/ }); await open(sick, 'Change'); await box(tom).getByLabel(/^Last day away/).fill('2026-12-23'); await box(tom).getByLabel(/^They can't have statutory pay/).check(); await box(tom).getByLabel(/^Why not/).selectOption({ index: 1 }); await box(tom).getByRole('button', { name: 'Save the changes' }).click(); await said(tom, 'Saved.');
  await expect(sick).toContainText('to 23 Dec 2026'); await expect(tom.locator('main')).toContainText('SSP1'); await tom.getByRole('button', { name: 'I have given it to them' }).click(); await said(tom, 'Recorded.');
  yes(tom); await open(sick, 'Take it out'); await said(tom, 'Taken out. If it had been paid, their next pay puts that right.'); await expect(sick).toHaveCount(0);
});

test('somebody leaves, the court or agency is told, and their P45 is made once and given to them', async () => {
  await record(tom, 'Samuel Adeleke', 'Details'); await open(tom, 'They are leaving'); await tom.getByLabel('Last day they work here').fill('2027-01-15'); await tom.getByRole('button', { name: 'Save', exact: true }).last().click(); await said(tom, 'Their pay stops on 15 Jan 2027');
  await expect(tom.locator('main')).toContainText('Child Maintenance Service'); await open(tom, 'I have told them'); await said(tom, 'Noted.');
  yes(tom); await open(tom, 'They aren\'t leaving'); await said(tom, 'They aren\'t leaving any more.');
  await record(tom, 'Callum Reid', 'Details'); await open(tom, 'They are leaving'); await tom.getByLabel('Last day they work here').fill('2026-12-24'); await tom.getByRole('button', { name: 'Save', exact: true }).last().click(); await said(tom, 'Their pay stops on 24 Dec 2026');
  await record(tom, 'Callum Reid', 'Forms and letters'); await open(tom, 'Make their P45'); await said(tom, 'Their P45 is ready. Print it, give it to them, and record the day.'); yes(tom); await open(tom, 'Take it back'); await said(tom, 'Taken back. Make it again once their record is right.');
  await open(tom, 'Make their P45'); await expect(tom.getByRole('link', { name: 'Download the P45' })).toBeVisible(); await open(tom, 'I have given it to them'); await said(tom, 'Recorded.'); await expect(tom.locator('main')).toContainText('They were given it on paper on 25 Dec 2026. HMRC doesn\'t allow a second one.');
});

test('a pay run outside the usual days starts empty, and can be cancelled', async () => {
  await tom.goto('/payroll'); await open(tom, 'Pay somebody outside the usual days'); await expect(tom.getByLabel('Day they will be paid')).toHaveValue('2026-12-31'); await tom.getByLabel(/^Find/).last().fill('Imran'); await tom.getByLabel(/^Imran Sadiq/).check(); await tom.getByRole('button', { name: 'Start this pay run' }).click();
  await said(tom, 'PYR-00010 is ready. Open each person and add what they are being paid.'); await expect(tom.locator('main')).toContainText('Nothing has been entered yet.');
  await tom.getByRole('row', { name: /^Imran Sadiq/ }).last().getByRole('link').click(); await open(tom, 'Add to this payslip'); await tom.getByLabel('What it is for').selectOption({ label: 'Bonus' }); await tom.getByLabel('Amount', { exact: true }).fill('500'); await tom.getByRole('button', { name: 'Add it', exact: true }).click(); await expect(tom.getByRole('row', { name: /^Bonus/ })).toContainText('500.00');
  await tom.getByRole('link', { name: 'Extra pay run' }).click(); await open(tom, 'Cancel this run'); await tom.getByRole('button', { name: 'Cancel it' }).click(); await expect(tom.locator('.doc-head')).toContainText('Cancelled');
});

test('January can be worked out early, and thrown away', async () => {
  await tom.goto('/payroll'); await open(tom, 'Work it out now'); await said(tom, 'PYR-00011 has been worked out.'); await expect(tom.locator('.doc-head')).toContainText('Pay for January 2027'); await expect(tom.getByRole('row', { name: /^Wren Abbott/ }).last()).toBeVisible();
  await open(tom, 'Cancel this run'); await tom.getByRole('button', { name: 'Cancel it' }).click(); await expect(tom.locator('.doc-head')).toContainText('Cancelled'); await tom.goto('/payroll/years/2027'); await expect(tom.getByRole('heading', { level: 1 })).toContainText('2026 to 2027');
});

test('a run that HMRC knows about is taken back with it when it is cancelled', async () => {
  await tom.goto('/payroll'); await open(tom, 'Pay somebody outside the usual days'); await tom.getByLabel(/^Find/).last().fill('Imran'); await tom.getByLabel(/^Imran Sadiq/).check(); await tom.getByRole('button', { name: 'Start this pay run' }).click(); await tom.waitForURL(/payroll\/runs\/[0-9a-f-]{36}/); const extra = new URL(tom.url()).pathname;
  await tom.getByRole('row', { name: /^Imran Sadiq/ }).last().getByRole('link').click(); await open(tom, 'Add to this payslip'); await tom.getByLabel('What it is for').selectOption({ label: 'Bonus' }); await tom.getByLabel('Amount', { exact: true }).fill('500'); await open(tom, 'Add it'); await expect(tom.getByRole('row', { name: /^Bonus/ })).toContainText('500.00');
  await tom.goto(extra); await tom.getByRole('button', { name: /for approval$/ }).click(); await expect(tom.locator('.doc-head')).toContainText('Waiting for approval'); await grace.goto(extra); await grace.getByRole('button', { name: /^Approve £/ }).click(); await expect(grace.locator('.doc-head')).toContainText('Approved, not paid yet');
  await tom.goto('/payroll/hmrc'); await open(tom, 'Send it'); await said(tom, 'HMRC has accepted the report of pay on 31 Dec 2026.');
  await grace.goto(extra); await open(grace, 'Cancel this run'); await grace.getByLabel(/^Why/).last().fill('The bonus belongs to January'); await grace.getByRole('button', { name: 'Cancel it' }).click(); await expect(grace.locator('.doc-head')).toContainText('Cancelled');
  await tom.goto('/work'); await tom.getByRole('link', { name: /^Tell HMRC that nobody was paid from PYR-/ }).click(); await tom.getByRole('link', { name: 'Report taking back pay on 31 Dec 2026' }).click(); await expect(tom.locator('.told > details')).toHaveCount(1); await expect(tom.locator('main')).toContainText('which was cancelled since. The figures here are the difference');
  await tom.getByRole('link', { name: 'Send it' }).click(); await open(tom, 'Send it'); await said(tom, 'HMRC has accepted the report taking back pay on 31 Dec 2026.'); await expect(tom.locator('main .lead')).toHaveText('HMRC has everything it needs so far.');
});

test('pay days, the pension and the employer\'s details can all be changed', async () => {
  await tom.goto('/payroll/settings'); await open(tom, 'Add another pay day'); await tom.getByLabel(/^Name/).first().fill('Casual staff'); await tom.getByLabel('How often they are paid').selectOption({ label: 'Weekly' }); await tom.getByLabel(/^First day of a pay period/).fill('2026-12-28'); await tom.getByLabel(/^Days until they are paid/).fill('5'); await tom.getByRole('button', { name: 'Add this pay day' }).click(); await said(tom, 'Pay day added.');
  const day = tom.getByRole('row', { name: /^Casual/ }); await expect(day).toContainText('5 days after each period of a week, from Monday to Sunday'); await open(day, 'Change'); await box(tom).getByLabel(/^Name/).fill('Casual shop staff'); await box(tom).getByRole('button', { name: 'Save this pay day' }).click(); await said(tom, 'Pay day saved.'); await expect(day).toContainText('Casual shop staff');
  yes(tom); await open(day, 'Stop using it'); await said(tom, /^It won't be offered/); await open(day, 'Use it again'); await said(tom, 'It can be used again.'); yes(tom); await open(day, 'Stop using it'); await expect(day.getByRole('button', { name: 'Use it again' })).toBeVisible();
  await tom.getByLabel('Your reference with them').fill('QP-20418-B'); await open(tom, 'Save the pension'); await said(tom, /^Pension saved/); await tom.getByLabel(/^Every three months/).check(); await tom.getByRole('button', { name: 'Save', exact: true }).last().click(); await said(tom, 'Payroll settings saved.');
  await tom.reload(); await expect(tom.getByLabel('Your reference with them')).toHaveValue('QP-20418-B'); await expect(tom.getByLabel(/^Every three months/)).toBeChecked(); await tom.getByLabel(/^Every month/).check(); await tom.getByRole('button', { name: 'Save', exact: true }).last().click(); await said(tom, 'Payroll settings saved.');
});

test('somebody who moves to another pay day is told what they have had, and isn\'t paid for it again', async () => {
  await tom.goto('/payroll/settings'); await open(tom, 'Add another pay day'); await tom.getByLabel(/^Name/).first().fill('Office staff'); await tom.getByLabel('Day of the month').selectOption({ label: '15th' }); await tom.getByRole('button', { name: 'Add this pay day' }).click(); await said(tom, 'Pay day added.');
  await tom.goto('/payroll'); const next = tom.locator('.checks > li'); await expect(next.filter({ hasText: 'Office staff' })).toContainText('Nobody has any pay due on these days.'); await expect(next.filter({ hasText: 'Pay for January 2027, Monthly staff' })).toBeVisible();
  await record(tom, 'Owen Pryce', 'Details'); await open(tom, 'Change these details'); await tom.locator('select[name=schedule]').selectOption({ label: 'Office staff' }); await open(tom, 'Save'); await said(tom, 'Details saved. They have been paid up to 31 Dec 2026, so Office staff pays them for the days after that.');
  await tom.goto('/payroll'); await expect(next.filter({ hasText: 'Pay for January 2027, Office staff' })).toContainText('1 person to be paid on 15 Jan 2027.');
  await record(tom, 'Owen Pryce', 'Details'); await open(tom, 'Change these details'); await tom.locator('select[name=schedule]').selectOption({ label: 'Monthly staff' }); await open(tom, 'Save'); await said(tom, /^Details saved\./);
  await tom.goto('/payroll/settings'); const day = tom.getByRole('row', { name: /^Office staff/ }); yes(tom); await open(day, 'Stop using it'); await expect(day.getByRole('button', { name: 'Use it again' })).toBeVisible();
});

test('people come in from a file, but only once every one of them is right', async () => {
  await tom.goto('/payroll/people/import'); const head = 'First names,Last name,NI number,Date of birth,Sex,Start date,Tax code,Annual salary,Email', send = (rows: string[]) => tom.locator('input[type=file]').first().setInputFiles(file('people.csv', [head, ...rows].join('\n')));
  await send(['Ivo,Hale,PZ000131A,12/02/1990,M,04/01/2027,1257L,24000,ivo.hale@postbox.example', 'Mina,Cole,PZ000132A,,F,04/01/2027,1257L,25500,mina.cole@postbox.example']); await expect(tom.getByRole('heading', { name: 'One person can\'t be brought in yet' })).toBeVisible(); await expect(tom.locator('main')).toContainText('Mina Cole, row 3');
  await send(['Ivo,Hale,PZ000131A,12/02/1990,M,04/01/2027,1257L,24000,ivo.hale@postbox.example', 'Mina,Cole,PZ000132A,30/09/1996,F,04/01/2027,1257L,25500,mina.cole@postbox.example']); await tom.getByRole('button', { name: 'Bring in 2 people' }).click(); await tom.waitForURL(/\/payroll\/people$/); await expect(tom.getByRole('row', { name: /Mina Cole/ })).toContainText('£25,500 a year');
});

let martha: Page;
test('one person who runs everything sets payroll up from nothing, and pays somebody', async ({ browser }) => {
  martha = await as(browser, 'Martha Hollin'); await martha.goto('/payroll'); await martha.getByRole('link', { name: 'Set up payroll' }).click();
  await martha.getByLabel(/^Employer PAYE reference/).fill('900/HB0421'); await martha.getByLabel(/^Accounts Office reference/).fill('900PH00012340'); await martha.getByLabel(/^First pay day here/).fill('2026-12-31'); await martha.getByRole('button', { name: 'Set up payroll' }).click(); await said(martha, 'Payroll is set up. Next, say when people are paid.');
  await open(martha, 'Add a pay day'); await martha.getByLabel(/^Name/).first().fill('Bakery staff'); await martha.getByLabel('Day of the month').selectOption({ label: 'The last day' }); await martha.getByRole('button', { name: 'Add this pay day' }).click(); await said(martha, 'Pay day added.');
  await martha.getByLabel('Pension provider').fill('Nest'); await martha.getByLabel('Your reference with them').fill('EMP000000001'); await martha.getByLabel(/^How people reach them/).fill('Sign in at nestpensions.org.uk'); await open(martha, 'Set up the pension'); await said(martha, /^Pension saved/);
  await martha.goto('/payroll/people/new'); await martha.getByLabel('First names').fill('Ada'); await martha.getByLabel('Last name').fill('Blythe'); await martha.getByLabel('Date of birth').fill('1994-03-08'); await martha.getByLabel('Sex').selectOption({ label: 'Female' }); await martha.getByLabel('National Insurance number').fill('PZ 00 02 01 A');
  await martha.getByLabel('Job', { exact: true }).fill('Baker'); await martha.getByLabel('Start date').fill('2026-12-01'); await martha.getByLabel('How they are paid').selectOption({ label: 'By the hour' }); await martha.getByLabel('Pay for an hour').fill('13.20'); await martha.getByLabel(/^HMRC's starter checklist/).check(); await martha.getByLabel(/^Statement A/).check(); await martha.getByLabel('Sort code').fill('00-00-15'); await martha.getByLabel('Account number').fill('11223344');
  await martha.getByRole('button', { name: 'Add them' }).click(); await said(martha, 'Ada Blythe has been added, with payroll number EMP-00001.');
  await martha.goto('/payroll'); await open(martha, 'Work it out now'); await expect(martha.locator('.doc-head')).toContainText('Pay for December 2026'); await martha.getByLabel('Hours for Ada Blythe').fill('130'); await martha.getByRole('button', { name: 'Save these hours' }).click(); await expect(martha.locator('.doc-head')).toContainText('1 person, £');
  await martha.getByRole('button', { name: /for approval$/ }).click(); await martha.getByRole('button', { name: /^Approve £/ }).click(); await expect(martha.locator('.doc-head')).toContainText('Approved, not paid yet'); await expect(martha.locator('main')).toContainText('Martha Hollin, who also checked it');
  await martha.getByRole('button', { name: 'Record as paid' }).click(); await expect(martha.locator('.doc-head')).toContainText('paid on 25 Dec 2026'); await martha.goto('/payroll/owed'); await expect(martha.locator('main')).toContainText('900PH00012340');
});

test('HMRC gets their report once it says where somebody lives, and is told when they have left and nobody is employed any more', async () => {
  await martha.goto('/payroll/hmrc'); await expect(martha.getByRole('heading', { name: 'Put these right first' })).toBeVisible(); await expect(martha.getByRole('button', { name: 'Send it' })).toHaveCount(0);
  await record(martha, 'Ada Blythe', 'Details'); await open(martha, 'Change these details'); await martha.getByLabel('Address', { exact: false }).first().fill('8 Mill Row\nTarnwick'); await martha.getByLabel('Postcode', { exact: true }).fill('EM2 7QD'); await open(martha, 'Save'); await said(martha, 'Details saved.');
  await martha.goto('/payroll/hmrc'); await open(martha, 'Send it'); await said(martha, 'HMRC has accepted the report of pay on 31 Dec 2026.');

  // Nobody can say that the business employs no one while somebody still works there.
  await open(martha, 'You have stopped employing people'); yes(martha); await open(martha, 'Tell HMRC'); await expect(martha.locator('.note.bad')).toContainText('Ada Blythe still works here.');
  await record(martha, 'Ada Blythe', 'Details'); await open(martha, 'They are leaving'); await martha.getByLabel('Last day they work here').fill('2026-12-24'); await martha.getByRole('button', { name: 'Save', exact: true }).last().click(); await said(martha, 'Their pay stops on 24 Dec 2026');
  await martha.goto('/payroll/hmrc'); await expect(martha.getByRole('link', { name: 'Report of somebody leaving' })).toBeVisible(); await open(martha, 'Send it'); await said(martha, 'HMRC has accepted the report of somebody leaving.');
  await open(martha, 'Nobody will be paid for a while'); await martha.getByLabel(/^For how many months/).selectOption({ label: '3 months' }); await open(martha, 'Tell HMRC'); await said(martha, 'HMRC has accepted the notice that nobody will be paid until 5 Apr 2027.');
  await open(martha, 'You have stopped employing people'); yes(martha); await open(martha, 'Tell HMRC'); await said(martha, 'HMRC has accepted the notice that you have stopped employing people.'); await expect(martha.getByRole('heading', { name: 'When nobody is being paid' })).toHaveCount(0);
});
