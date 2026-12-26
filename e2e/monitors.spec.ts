import { expect, test, type Page } from '@playwright/test';
import { addDays } from '../src/lib/dates';
import { DAY, WRITTEN } from './day';
import { as, bill, said } from './people';

// The story the product is built around: ten monitors ordered, eight arrive, and the supplier bills for ten.
test.describe.configure({ mode: 'serial' });
let aisha: Page, marcus: Page, priya: Page, grace: Page, po = '', order = '', invoice = '', run = '';
const ref = `ND-${Date.now().toString().slice(-6)}`;

test.beforeAll(async ({ browser }) => { [aisha, marcus, priya, grace] = await Promise.all(['Aisha Rahman', 'Marcus Lee', 'Priya Nair', 'Grace Okafor'].map((n) => as(browser, n))); });

test('someone asks for ten monitors, and sees what is left in the budget', async () => {
  await expect(aisha.locator('.work li', { hasText: 'PO-00049' })).toContainText('Late, needed by 15 Dec');
  await aisha.goto('/purchasing/requisitions/new');
  await aisha.getByLabel('What you need').fill('Monitors for the new starters');
  await aisha.getByLabel('Supplier').selectOption({ label: 'Northlight Displays Ltd' });
  await aisha.getByLabel('What it is').fill('27 inch monitor');
  await aisha.getByLabel('Quantity').fill('10');
  await aisha.getByLabel('Price each').fill('185.00');
  await aisha.getByLabel('Why it is needed').fill('Two people start in the studio in January.');
  await expect(aisha.locator('.why')).toBeVisible();
  await expect(aisha.locator('form .checks')).toContainText('left');
  await aisha.getByRole('button', { name: 'Send for approval' }).click();
  await aisha.waitForURL(/requisitions\/[0-9a-f-]{36}/);
  await expect(aisha.getByRole('heading', { level: 1 })).toHaveText('Monitors for the new starters');
  await expect(aisha.locator('.doc-head')).toContainText('Waiting for approval');
});

test('the budget holder approves it, and the order goes out', async () => {
  await marcus.goto(aisha.url());
  await marcus.getByRole('button', { name: 'Approve' }).click();
  await said(marcus, /PO-\d+/);
  const link = marcus.locator('.slip a', { hasText: 'Purchase order' });
  po = (await link.innerText()).match(/PO-\d+/)![0]; order = (await link.getAttribute('href'))!;
});

test('eight arrive, and that is what is recorded', async () => {
  await aisha.goto(order);
  await aisha.getByLabel(/How many of 27 inch monitor/).fill('8');
  await aisha.getByLabel('Anything to note').fill('Two boxes missing');
  await aisha.getByRole('button', { name: 'Confirm delivery' }).click();
  await said(aisha, /GRN-\d+/);
  await expect(aisha.locator('.doc-head')).toContainText('Partly delivered');
});

test('the invoice for ten is read, matched and held', async () => {
  await priya.goto('/payables/add');
  await priya.getByLabel('Invoice files').setInputFiles(bill({ from: 'Northlight Displays Ltd', vat: 'GB 900 0001 01', ref, po, date: WRITTEN, item: '27 inch monitor', qty: 10, unit: 18_500 }));
  await priya.getByRole('link', { name: `${ref}.pdf` }).click();
  await priya.waitForURL(/payables\/[0-9a-f-]{36}/); invoice = priya.url();
  await expect(priya.locator('.doc-head')).toContainText('On hold');
  await expect(priya.locator('.note.hold').first()).toContainText('Invoiced for 10 x 27 inch monitor, 8 received');
  await expect(priya.locator('.note.hold').first()).toContainText('Waiting for Aisha Rahman');
});

test('the last two arrive, and the invoice releases itself', async () => {
  await aisha.goto(order);
  await aisha.getByRole('button', { name: 'Everything came' }).click();
  await aisha.getByRole('button', { name: 'Confirm delivery' }).click();
  await said(aisha, 'An invoice that was on hold now matches');
  await priya.goto(invoice);
  await expect(priya.locator('.doc-head')).toContainText('Approved');
  await expect(priya.locator('.doc-head')).not.toContainText('On hold');
});

test('it is paid only after a second person approves', async () => {
  await priya.goto(`/payables/runs?by=${addDays(DAY, 40)}`);
  await expect(priya.getByRole('link', { name: ref })).toBeVisible();
  // With another currency due as well, each has a button of its own.
  await priya.getByRole('button', { name: /^Prepare a (payment run$|run of £)/ }).click();
  await priya.waitForURL(/runs\/[0-9a-f-]{36}/); run = priya.url();
  await expect(priya.getByRole('button', { name: /^Approve/ })).toHaveCount(0);
  await grace.goto(run);
  await grace.getByRole('button', { name: /^Approve £/ }).click();
  await said(grace, 'Approved');
  await priya.reload();
  const [list] = await Promise.all([priya.waitForEvent('download'), priya.getByRole('button', { name: 'Download the file for the bank' }).click()]);
  const lines = (await (await list.createReadStream()).toArray()).join('').trim().split(/\r?\n/).map((l) => l.split(','));
  // The bank's own layout: 85 fields to a payment, with the run's number on both statements.
  const theirs = lines.find((l) => l.some((f) => f.startsWith('Northlight')))!; expect(theirs).toHaveLength(85); expect(theirs.filter((f) => /^RUN-\d{5}$/.test(f))).toHaveLength(2);
  priya.once('dialog', (d) => d.accept());
  await priya.getByRole('button', { name: 'Record it as paid' }).click();
  await said(priya, 'recorded as paid');
  await priya.goto(invoice);
  await expect(priya.locator('.doc-head')).toContainText('Paid');
});
