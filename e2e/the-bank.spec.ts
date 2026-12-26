import { expect, test, type Page } from '@playwright/test';
import { as, atTheBank, said } from './people';

// Grace connected the bank eleven weeks ago, and since then its lines have come by themselves. A bank only lets its accounts be read for
// 90 days at a time, so she is asked whether it may carry on before that runs out.
test.describe.configure({ mode: 'serial' });
let grace: Page, priya: Page;
test.beforeAll(async ({ browser }) => { [grace, priya] = await Promise.all(['Grace Okafor', 'Priya Nair'].map((n) => as(browser, n))); });
const bank = (p: Page) => p.locator('section', { has: p.getByRole('heading', { name: 'Practice Bank' }) });

test('the bank\'s lines come by themselves, and the page says where they come from', async () => {
  await priya.goto('/banking');
  await expect(priya.locator('.note').first()).toContainText(/Lines for Current account come from Practice Bank by themselves, and the last came .+\. The bank says £[\d,]+\.\d\d is in the account\./);
  await atTheBank(priya, [{ text: 'MONTHLY ACCOUNT CHARGE', amount: '38.50', out: true }]);
  // The charge has a rule from earlier months, so nobody has to say what it is.
  await said(priya, '1 line came from the bank and 1 was matched.'); await expect(priya.locator('.bank-lines > li', { hasText: 'MONTHLY ACCOUNT CHARGE' })).toHaveCount(0);
  // Who fetched them is in the audit trail, which the finance manager can read.
  await grace.goto('/reports/audit-trail?from=2026-12-25&to=2026-12-25'); await expect(grace.getByRole('row', { name: /1 line came from Practice Bank for Current account/ }).first()).toContainText('Priya Nair');
});

test('letting it carry on is on the finance manager\'s list before the 90 days end', async () => {
  await grace.goto('/work');
  await expect(grace.locator('.work li', { hasText: 'Let Practice Bank go on sharing with NewBooks' })).toContainText('Its 90 days end on 5 Jan 2027.');
  await grace.getByRole('link', { name: 'Let Practice Bank go on sharing with NewBooks' }).click();
  await expect(grace.getByRole('heading', { name: 'Bank feeds' })).toBeVisible();
  const b = bank(grace);
  await expect(b).toContainText('Connected to the practice bank'); await expect(b.locator('.facts > div', { hasText: 'May share until' })).toContainText('5 Jan 2027'); await expect(b.locator('.facts > div', { hasText: 'Days left' })).toContainText('11');
  await expect(b.locator('li', { hasText: 'Current account' })).toContainText('Its lines go to Current account, from 8 Oct 2026 on.'); await expect(b.locator('li', { hasText: 'Instant Saver' })).toContainText('Left alone, because it isn\'t kept here.');
});

test('the page where she agrees says who reads the account, what is shared, and how to stop', async () => {
  await bank(grace).getByRole('link', { name: 'Let it carry on' }).click();
  await expect(grace.locator('.lead')).toHaveText('NewBooks\'s partner, TrueLayer, would like 90 days access to your Practice Bank account details.');
  const page = grace.locator('main');
  await expect(page).toContainText('To bring your bank lines into your accounts, TrueLayer need permission to access the following information and share it with NewBooks.');
  for (const what of ['Account number and sort code', 'Balance', 'Transactions']) await expect(page.locator('ul.prose li', { hasText: what })).toHaveCount(1);
  await expect(page).toContainText('TrueLayer are FCA-regulated, and won\'t share or use your personal data for anything else.'); await expect(page).toContainText('TrueLayer is given your name and email address, because it has to know who agreed.');
  await expect(grace.getByRole('link', { name: 'Terms of Service' })).toHaveAttribute('href', 'https://truelayer.com/enduser_tos'); await expect(grace.getByRole('link', { name: 'Privacy Policy' })).toHaveAttribute('href', 'https://truelayer.com/privacy');
  await expect(page.locator('.facts > div', { hasText: 'Who is agreeing' })).toContainText('Grace Okafor'); await expect(grace.getByRole('button', { name: 'Stop sharing' })).toBeVisible(); await expect(grace.getByRole('link', { name: 'Not now' })).toBeVisible();
  await grace.getByRole('button', { name: 'Allow' }).click(); await said(grace, 'The bank may go on sharing until 24 Mar 2027.');
  await expect(bank(grace).locator('.facts > div', { hasText: 'May share until' })).toContainText('24 Mar 2027'); await expect(bank(grace).getByRole('link', { name: 'Let it carry on' })).toHaveCount(0);
  await grace.goto('/work'); await expect(grace.locator('.work li', { hasText: 'Practice Bank' })).toHaveCount(0);
});

test('somebody who doesn\'t manage settings can read the page and fetch lines, and nothing more', async () => {
  await priya.goto('/banking/feeds');
  await expect(bank(priya)).toContainText('Connected to the practice bank'); await expect(priya.getByRole('button', { name: 'Fetch the latest lines' })).toBeVisible();
  for (const name of ['Connect a bank', 'Stop', 'Stop Practice Bank sharing']) await expect(priya.getByRole('button', { name, exact: true })).toHaveCount(0);
  await priya.goto(`/banking/feeds/${'00000000-0000-4000-8000-000000000000'}`); await expect(priya).toHaveURL(/not-allowed/);
});

test('an account the bank shares can be used after all, or left alone again', async () => {
  await grace.goto('/banking/feeds');
  await bank(grace).locator('li', { hasText: 'Instant Saver' }).getByRole('button', { name: 'Use it after all' }).click(); await said(grace, 'Nothing more comes from that account.');
  const form = grace.locator('form', { hasText: 'Instant Saver' }).last();
  // Both bank accounts here already have lines coming, so there is nowhere for this one to go.
  await expect(form.getByRole('combobox')).toHaveValue('none'); await form.getByRole('button', { name: 'Save' }).click(); await said(grace, 'That account is left alone.');
  await expect(bank(grace).locator('li', { hasText: 'Instant Saver' })).toContainText('Left alone, because it isn\'t kept here.');
});

test('the bank is listed among the connections, with every time it was asked', async () => {
  await grace.goto('/settings/connections');
  const feed = grace.locator('section', { has: grace.getByRole('heading', { name: 'Bank feed', exact: true }) });
  await expect(feed).toContainText('Connected to the practice copy'); await expect(feed).toContainText('Practice Bank'); await expect(feed.locator('.facts > div', { hasText: 'Lasts until' })).toContainText('24 Mar 2027');
  await expect(grace.getByRole('table', { name: 'Calls to other services' }).getByRole('row', { name: /Carrying the bank's permission on/ }).first()).toContainText('Grace Okafor');
});

test('sharing can be stopped, and started again from the bank\'s own page', async () => {
  await grace.goto('/banking/feeds');
  await grace.getByRole('button', { name: 'Stop Practice Bank sharing' }).click(); await grace.getByRole('dialog').getByRole('button', { name: 'Stop sharing' }).click();
  await said(grace, 'Practice Bank no longer shares anything with NewBooks. The lines that came stay.');
  await expect(grace.getByText('No bank is connected. Statements are imported as files until one is.')).toBeVisible();
  await grace.goto('/banking'); await expect(grace.getByRole('button', { name: 'Fetch the latest lines' })).toHaveCount(0); await expect(grace.getByText('come from Practice Bank')).toHaveCount(0);
  await grace.goto('/banking/feeds'); await grace.getByRole('button', { name: 'Connect a bank' }).click();
  await expect(grace.getByRole('heading', { name: 'Your bank would ask you here' })).toBeVisible(); await grace.getByRole('button', { name: 'Agree', exact: true }).click();
  await said(grace, 'Connected to Practice Bank. 2 accounts are ones that are kept here, and their lines now come by themselves. One account is waiting for you to say which bank account it is.');
  await expect(bank(grace).locator('.facts > div', { hasText: 'Days left' })).toContainText('89');
  // Not agreeing leaves everything as it was.
  await grace.getByRole('button', { name: 'Connect a bank' }).click(); await grace.getByRole('button', { name: 'Don\'t agree' }).click(); await said(grace, 'You didn\'t agree on your bank\'s page, so nothing has been connected.');
});
