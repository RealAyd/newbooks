import { expect, test, type Page } from '@playwright/test';
import { as, said } from './people';

// Calder & Finch moved in at the end of March 2026, and the old software's trial balance came with it. Tom has made that year's accounts and
// tax return from it, and the tax is in the books. They wait for the directors, and Companies House needs them by the end of December.
test.describe.configure({ mode: 'serial' });
let tom: Page, grace: Page, marcus: Page, naomi: Page, accounts = '', ret = '';
test.beforeAll(async ({ browser }) => { [tom, grace, marcus, naomi] = await Promise.all(['Tom Ashworth', 'Grace Okafor', 'Marcus Lee', 'Naomi Field'].map((n) => as(browser, n))); });
const yes = (p: Page) => p.once('dialog', (d) => d.accept());

test('finishing the accounts is on the finance manager\'s list, with the day they are needed', async () => {
  await grace.goto('/work');
  await expect(grace.locator('.work li', { hasText: 'Finish the yearly accounts to 31 Mar 2026' })).toContainText('Companies House needs them by 31 Dec 2026');
  await grace.getByRole('link', { name: 'Finish the yearly accounts to 31 Mar 2026' }).click();
  await expect(grace.getByRole('heading', { name: 'Accounts to 31 March 2026' })).toBeVisible(); await expect(grace.locator('.lead')).toContainText('These are ready for the directors to approve.');
  accounts = new URL(grace.url()).pathname;
  await grace.goto('/yearly');
  const year = grace.getByRole('row', { name: /1 Apr 2025 to 31 Mar 2026/ });
  await expect(year).toContainText('Being prepared'); await expect(year).toContainText('Small company'); await expect(year).toContainText('31 Dec 2026');
  await expect(grace.getByRole('row', { name: /1 Apr 2026 to 31 Mar 2027/ })).toContainText('Hasn\'t ended yet'); await expect(grace.getByRole('button', { name: /^Start the accounts/ })).toHaveCount(0);
});

test('the figures come from the ledger, beside last year\'s, and lead back to it', async () => {
  await grace.goto(accounts);
  await expect(grace.locator('.facts > div', { hasText: 'Turnover' })).toContainText('£1,624,500 (£1,486,300 the year before)');
  await expect(grace.getByRole('table', { name: 'Profit and loss account' }).getByRole('row', { name: /Cost of sales/ })).toContainText('£561,600');
  await expect(grace.getByRole('table', { name: 'Balance sheet' }).getByRole('row', { name: /Deferred tax/ })).toContainText('£6,666');
  await expect(grace.locator('.facts > div', { hasText: 'On the tax return' })).toContainText('£44,701.01'); await expect(grace.locator('.facts > div', { hasText: 'In the accounts' })).toContainText('£44,701.01');
  await grace.getByText('Which ledger accounts are in each line').click(); await grace.getByRole('link', { name: '4000 Project income' }).click();
  await expect(grace).toHaveURL(/\/ledger\/accounts\//); await expect(grace.getByRole('heading', { name: /Project income/ })).toBeVisible();
});

test('the accounts can be read as a draft before anybody signs them', async () => {
  const r = await grace.request.get(`/api${accounts}/members?see`), page = await r.text();
  expect([r.status(), r.headers()['content-type'], r.headers()['content-security-policy']]).toEqual([200, 'text/html; charset=utf-8', 'default-src \'none\'; style-src \'unsafe-inline\'; img-src data:; frame-ancestors \'none\'; base-uri \'none\'; form-action \'none\'']);
  expect(page).toContain('Draft'); expect(page).toContain('Calder &amp; Finch Ltd'); expect(page).toContain('small companies regime'); expect(page).not.toMatch(/undefined|NaN|\[object/);
  const open = await (await grace.request.get(`/api${accounts}/public?see`)).text();
  // The copy for the public record leaves the profit and loss account out, because nobody asked for it to be there.
  expect(open).toContain('Balance sheet'); expect(open).not.toContain('1,624,500');
});

test('whoever prepares the accounts can change an answer, but can\'t record the approval', async () => {
  await tom.goto(`${accounts}/questions`);
  await expect(tom.getByLabel('People employed, on average')).toHaveValue('20'); await tom.getByLabel('People employed, on average').fill('21');
  await expect(tom.locator('fieldset.rows', { hasText: 'Shares in issue' }).getByLabel('How many')).toHaveValue('100');
  await tom.getByRole('button', { name: 'Save the answers' }).click(); await said(tom, 'The answers are saved.');
  await expect(tom).toHaveURL(new RegExp(`${accounts}$`)); await expect(tom.getByText('Somebody who may file returns records the approval.')).toBeVisible(); await expect(tom.getByRole('button', { name: 'Record the approval' })).toHaveCount(0);
});

test('the tax return shows how the tax is worked out, and the form box by box', async () => {
  await grace.goto(accounts); await grace.getByRole('link', { name: 'Open the tax return to 31 Mar 2026' }).click();
  await expect(grace.getByRole('heading', { name: 'Tax return to 31 March 2026' })).toBeVisible(); ret = new URL(grace.url()).pathname;
  await expect(grace.locator('.lead')).toContainText('One thing is left before it can be declared.'); await expect(grace.locator('.checks').first()).toContainText('The directors have to approve them first.');
  const working = grace.getByRole('table', { name: 'How the tax is worked out' });
  await expect(working.getByRole('row', { name: /Profit before tax in the accounts/ })).toContainText('£167,874'); await expect(working.getByRole('row', { name: /Less: allowances on equipment/ })).toContainText('-£7,416');
  await expect(working.getByRole('row', { name: /Profit that is taxed/ })).toContainText('£182,834'); await expect(working.getByRole('row', { name: /Tax for the period/ })).toContainText('£44,701.01');
  const form = grace.getByRole('table', { name: 'Form CT600' });
  await expect(form.getByRole('row', { name: /Profits chargeable to Corporation Tax/ })).toContainText('£182,834'); await expect(form.getByRole('row', { name: /Marginal relief/ })).toContainText('£1,007.49'); await expect(form.getByRole('row', { name: /Account number/ })).toContainText('00027731');
  await expect(grace.getByRole('button', { name: 'Record the declaration' })).toHaveCount(0); await expect(grace.getByText('The return goes to HMRC once somebody at the company has declared it.')).toBeVisible();
});

test('an account can be given another tax treatment, with the reason', async () => {
  await tom.goto(ret);
  const legal = tom.locator('.taxed li', { hasText: '7300 Legal and professional' });
  await legal.getByRole('combobox').selectOption({ label: 'Professional fees that can\'t be deducted' }); await legal.getByRole('textbox').fill('Fees for the new lease');
  await tom.getByRole('button', { name: 'Save what is taxed' }).click(); await said(tom, 'What is taxed and what can be deducted is saved.');
  // £3,900 more is taxed, so the accounts no longer hold the right tax and say so.
  await expect(tom.getByRole('table', { name: 'How the tax is worked out' }).getByRole('row', { name: /Profit that is taxed/ })).toContainText('£186,734');
  await tom.goto(accounts); await expect(tom.locator('.checks').first()).toContainText('The tax return comes to £45,734.51, and the accounts have £44,701.01.');
  await tom.goto(ret); await tom.locator('.taxed li', { hasText: '7300 Legal and professional' }).getByRole('combobox').selectOption({ label: 'A cost of the trade' }); await tom.locator('.taxed li', { hasText: '7300 Legal and professional' }).getByRole('textbox').fill('');
  await tom.getByRole('button', { name: 'Save what is taxed' }).click(); await said(tom, 'What is taxed and what can be deducted is saved.');
  await tom.goto(accounts); await expect(tom.locator('.lead')).toContainText('These are ready for the directors to approve.');
});

test('the directors\' approval is recorded, and from then on nothing in the accounts can change', async () => {
  await grace.goto(accounts);
  await grace.getByLabel('The director who signed').selectOption({ label: 'Helen Calder' });
  yes(grace); await grace.getByRole('button', { name: 'Record the approval' }).click(); await said(grace, 'The accounts are approved.');
  await expect(grace.locator('.lead')).toContainText('and Helen Calder signed them. They can\'t change now.'); await expect(grace.getByRole('link', { name: 'Read the accounts' })).toBeVisible();
  const page = await (await grace.request.get(`/api${accounts}/members?see`)).text(); expect(page).not.toContain('Draft'); expect(page).toContain('Helen Calder');
  await tom.goto(`${accounts}/questions`); await expect(tom.locator('.note')).toContainText('The directors have approved these accounts, so the answers can\'t change.');
  // The months of that year that nothing was posted to were closed with it.
  await grace.goto('/yearly'); await expect(grace.getByRole('row', { name: /1 Apr 2025 to 31 Mar 2026/ })).toContainText('Approved by the directors');
  // Getting them to Companies House is on her list from that moment, with the day they are needed.
  await grace.goto('/work'); await expect(grace.locator('.work li', { hasText: 'Send the accounts to 31 Mar 2026 to Companies House' })).toContainText('Companies House needs them by 31 Dec 2026');
});

test('the approved accounts go to the practice copy of Companies House, which accepts them', async () => {
  await tom.goto(accounts); await expect(tom.locator('#house')).toContainText('Somebody who may file returns sends them.'); await expect(tom.getByRole('button', { name: 'Send the accounts to Companies House' })).toHaveCount(0);
  await grace.goto('/work'); await grace.getByRole('link', { name: 'Send the accounts to 31 Mar 2026 to Companies House' }).click();
  const house = grace.locator('#house');
  await expect(house).toContainText('Companies House needs them by 31 Dec 2026. It charges a penalty when they are late, and accounts that it rejects after that day count as late, so send them in good time.'); await expect(house).toContainText('This is a demonstration, so the accounts go to a practice copy of Companies House');
  yes(grace); await grace.getByRole('button', { name: 'Send the accounts to Companies House' }).click(); await said(grace, 'Companies House has accepted the accounts to 31 Mar 2026.');
  await expect(house).toContainText('to the practice copy of Companies House'); await expect(house).toContainText('Accepted'); await expect(house).toContainText(/Companies House received them on 25 Dec 2026 at \d\d:\d\d and has accepted them\. Its submission number is [0-9A-Z]{6}, and the message that carried it was number \d+\./);
  // Nothing more is asked for, and what was filed can't be taken back.
  await expect(grace.getByRole('button', { name: 'Send the accounts to Companies House' })).toHaveCount(0); await expect(grace.getByRole('button', { name: 'They were filed another way' })).toHaveCount(0); await expect(grace.getByRole('button', { name: 'Take the approval back' })).toHaveCount(0);
  await grace.goto('/yearly'); await expect(grace.getByRole('row', { name: /1 Apr 2025 to 31 Mar 2026/ })).toContainText('Filed at Companies House');
  await grace.goto('/work'); await expect(grace.locator('.work li', { hasText: 'Companies House' })).toHaveCount(0);
});

test('the return is declared by a director and goes to the practice copy of HMRC', async () => {
  await grace.goto(ret);
  await expect(grace.locator('.lead')).toContainText('It is ready to be declared.'); await expect(grace.locator('.declare')).toContainText('I declare that the information I have given on this Company Tax Return');
  await grace.getByLabel('Who makes the declaration').fill('Helen Calder'); await grace.getByLabel('They have read the return and made this declaration').check();
  yes(grace); await grace.getByRole('button', { name: 'Record the declaration' }).click(); await said(grace, 'The return is declared and final.');
  await expect(grace.locator('.lead')).toContainText('Helen Calder, Director, declared it'); await expect(grace.getByRole('table', { name: 'Form CT600' }).getByRole('row', { name: /^975/ })).toContainText('Helen Calder');
  await expect(grace.getByText('This is a demonstration, so the return goes to a practice copy of HMRC')).toBeVisible();
  yes(grace); await grace.getByRole('button', { name: 'Send the return to HMRC' }).click(); await said(grace, 'HMRC has accepted the company tax return to 31 Mar 2026.');
  const sent = grace.locator('#sending');
  await expect(sent).toContainText('to the practice copy of HMRC'); await expect(sent).toContainText('Accepted'); await expect(sent).toContainText(/HMRC's receipt carries the mark [A-Z2-7]{32}\./);
  await expect(grace.getByRole('button', { name: 'Take it back to a draft' })).toHaveCount(0); await expect(grace.getByRole('button', { name: 'Send the return to HMRC' })).toHaveCount(0);
});

test('the return, its computation and the accounts can be taken away', async () => {
  const z = await grace.request.get(`/api${ret}/files`);
  expect([z.status(), z.headers()['content-type'], z.headers()['content-disposition']]).toEqual([200, 'application/zip', expect.stringContaining('tax-return-2026-03-31.zip')]); expect((await z.body()).length).toBeGreaterThan(20_000);
  const comp = await (await grace.request.get(`/api${ret}/computation?see`)).text();
  expect(comp).toContain('9901234567'); expect(comp).not.toContain('Draft');
  await grace.goto('/work'); await expect(grace.locator('.work li', { hasText: /yearly accounts|tax return/i })).toHaveCount(0);
});

test('corporation tax and Companies House are listed among the connections', async () => {
  await grace.goto('/settings/connections');
  const ct = grace.locator('section', { has: grace.getByRole('heading', { name: 'HMRC for corporation tax' }) });
  await expect(ct).toContainText('Ready to use'); await expect(ct.getByRole('link', { name: 'Yearly accounts' })).toBeVisible();
  // Sending the accounts connected the practice copy, and every call to it is in the list, without what was sent.
  const house = grace.locator('section', { has: grace.getByRole('heading', { name: 'Companies House', exact: true }) });
  await expect(house).toContainText('Connected to the practice copy'); await expect(house.getByRole('button', { name: 'Disconnect' })).toBeVisible();
  await expect(grace.getByRole('table', { name: 'Calls to other services' }).getByRole('row', { name: /Companies House/ }).first()).toContainText(/the accounts|what became of the accounts/);
});

test('somebody who has no business with the accounts can\'t see them', async () => {
  await marcus.goto('/'); await expect(marcus.getByRole('link', { name: 'Yearly accounts' })).toHaveCount(0);
  await marcus.goto(accounts); await expect(marcus).toHaveURL(/not-allowed/);
  expect((await marcus.request.get(`/api${accounts}/members`)).status()).toBe(403); expect((await marcus.request.get(`/api${ret}/files`)).status()).toBe(403);
});

test('a school trust is told plainly that its accounts aren\'t made here', async () => {
  await naomi.goto('/yearly');
  await expect(naomi.locator('.note')).toContainText('Academy trusts and charities follow other rules, so theirs aren\'t made here.');
});
