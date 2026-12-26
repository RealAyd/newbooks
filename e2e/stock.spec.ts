import { expect, test, type Page } from '@playwright/test';
import { as, said } from './people';

// The maintenance team keeps spares. Yesterday's sale left nine LED panels, one below the level to ask for more at. Asking, selling,
// receiving, counting and writing off all keep the ledger in step, and nobody posts a journal for any of it.
test.describe.configure({ mode: 'serial' });
let priya: Page, grace: Page, order = '';
test.beforeAll(async ({ browser }) => { priya = await as(browser, 'Priya Nair'); grace = await as(browser, 'Grace Okafor'); });
const row = (p: Page, name: string) => p.getByRole('row', { name: new RegExp(name) });
const agrees = async (p: Page) => { await p.goto('/stock'); await expect(p.locator('.lead')).toContainText('The ledger agrees.'); };

test('what has run low is on somebody\'s list, and one press asks for more', async ({ browser }) => {
  await priya.goto('/work'); await priya.getByRole('link', { name: /Running low: LED panel, 600 x 600, 9 left/ }).first().click();
  await expect(priya.getByRole('heading', { level: 1 })).toHaveText('LED-600 LED panel, 600 x 600');
  await agrees(priya); await expect(priya.locator('main')).toContainText('24 x LED-600 LED panel, 600 x 600');
  await priya.getByRole('link', { name: 'Ask for it' }).click();
  const line = priya.locator('fieldset.line').first();
  await expect(line.getByLabel('Quantity')).toHaveValue('24'); await expect(line.getByLabel('Price each')).toHaveValue('38.00'); await expect(line).toContainText('Goes into stock');
  await expect(priya.getByLabel('Supplier')).toContainText('Copperline Electrical Ltd'); await priya.getByLabel('Department').selectOption({ label: 'Operations' });
  await priya.getByRole('button', { name: 'Send for approval' }).click(); await said(priya, 'sent for approval');
  // It has been asked for, so it is on nobody's list any more.
  await priya.goto('/stock'); await expect(priya.locator('main')).not.toContainText('Running low'); await expect(row(priya, 'LED-600')).toContainText('24');
  const ben = await as(browser, 'Ben Carter');
  await ben.goto('/work'); await ben.getByRole('link', { name: /More stock from Copperline Electrical Ltd/ }).first().click(); await ben.getByRole('button', { name: 'Approve' }).click(); await said(ben, 'Approved');
  await grace.goto('/work'); await grace.getByRole('link', { name: /More stock from Copperline Electrical Ltd/ }).first().click(); await grace.getByRole('button', { name: 'Approve' }).click(); await said(grace, /PO-\d+ has been raised/);
  order = (await grace.locator('.notices').innerText()).match(/PO-\d+/)![0];
});

test('a sale takes stock out at the average of what was paid, and never more than is there', async () => {
  await priya.goto('/receivables/new'); await priya.locator('select[name=customerId], select[name=customer]').first().selectOption({ label: 'Marlowe House Care Ltd' });
  const line = priya.locator('fieldset.line').first();
  await line.getByLabel('From stock').selectOption({ label: 'LED-600 LED panel, 600 x 600, 9 held' });
  await expect(line.getByLabel('What it is')).toHaveValue('LED panel, 600 x 600'); await expect(line.getByLabel('Price each')).toHaveValue('62.00'); await expect(line.getByLabel('Account')).toContainText('4020 Maintenance contracts');
  await line.getByLabel('Quantity').fill('10'); await priya.getByRole('button', { name: 'Send the invoice' }).click();
  await expect(priya.getByRole('alert').first()).toContainText('Only 9 of LED panel, 600 x 600 are in stock, so 10 can\'t be sold. Record the delivery first, or count the stock.');
  await line.getByLabel('Quantity').fill('4'); await priya.getByRole('button', { name: 'Send the invoice' }).click(); await said(priya, 'posted and sent');
  await agrees(priya); await expect(row(priya, 'LED-600').getByRole('cell').nth(1)).toHaveText('5');
});

test('the delivery puts it into stock', async () => {
  await priya.goto('/work'); await priya.getByRole('link', { name: new RegExp(`Confirm what has arrived on ${order}`) }).first().click();
  await priya.getByRole('button', { name: 'Everything came' }).click(); await priya.getByRole('button', { name: 'Confirm delivery' }).click(); await said(priya, /GRN-\d+/);
  await agrees(priya); await expect(row(priya, 'LED-600').getByRole('cell').nth(1)).toHaveText('29');
});

test('whoever counts writes down what is there, and somebody else accepts what differs', async ({ browser }) => {
  await priya.goto('/stock'); await priya.getByRole('button', { name: 'Count the stock' }).click(); await said(priya, 'Count started.');
  const url = priya.url(); await expect(priya.locator('main')).toContainText('NewBooks doesn\'t show whoever counts what it expects'); await expect(priya.getByRole('columnheader', { name: 'Expected' })).toHaveCount(0);
  await priya.getByLabel('How many of LED panel, 600 x 600 were found').fill('28'); await priya.getByLabel('How many of Overhead door closer were found').fill('7');
  await priya.getByRole('button', { name: 'Save, and ask somebody to accept it' }).click(); await said(priya, 'somebody has been asked to look at it');
  const tom = await as(browser, 'Tom Ashworth');
  await tom.goto('/work'); await tom.getByRole('link', { name: /Look at the stock count CNT-\d+/ }).first().click(); await tom.waitForURL(url);
  await expect(row(tom, 'LED-600')).toContainText('-1'); await expect(row(tom, 'CPT-SL')).toContainText('Not counted');
  tom.once('dialog', (d) => d.accept()); await tom.getByRole('button', { name: 'Accept the count' }).click(); await said(tom, /One difference, £\d+\.\d\d written off\. 1 item wasn't counted/);
  await agrees(grace); await expect(row(grace, 'LED-600').getByRole('cell').nth(1)).toHaveText('28');
});

test('stock that would fetch less than it cost is written down, and broken stock is written off', async () => {
  await grace.goto('/stock'); await grace.getByRole('link', { name: /CPT-SL/ }).click(); await expect(grace.locator('.lead')).toContainText('5 boxes held, which cost £320.00.');
  await grace.getByRole('button', { name: 'Write the cost down' }).click(); let box = grace.getByRole('dialog');
  await box.getByLabel('What all of it is worth now').fill('400'); await box.getByLabel('Why').fill('A colour nobody asks for'); await box.getByRole('button', { name: 'Save' }).click(); await expect(box.getByRole('alert')).toContainText('stock can\'t be held at more than it cost');
  await box.getByLabel('What all of it is worth now').fill('200'); await box.getByRole('button', { name: 'Save' }).click(); await said(grace, 'What is held is now in the books at £200.00.');
  await expect(grace.locator('.facts > div', { hasText: 'Written down by' })).toContainText('£120.00');
  await grace.getByRole('button', { name: 'Write off, or bring in' }).click(); box = grace.getByRole('dialog');
  await box.getByLabel('By how many').fill('1'); await box.getByLabel('Why').fill('Soaked by the leak'); await box.getByRole('button', { name: 'Save' }).click(); await said(grace, 'Written off.');
  await expect(grace.locator('.lead')).toContainText('4 boxes held, which cost £160.00.'); await expect(row(grace, 'Soaked by the leak')).toContainText('(40.00)');
  await agrees(grace);
});

test('a new item starts with what is already held, and the month still agrees', async () => {
  await grace.goto('/stock'); await grace.getByRole('button', { name: 'Add an item' }).click();
  await grace.getByLabel('Code').fill('hng-1'); await grace.getByLabel('Name', { exact: true }).fill('Cabinet hinge, pair'); await grace.getByLabel('Counted in').fill('pair'); await grace.getByRole('button', { name: 'Add the item' }).click(); await said(grace, 'Added.');
  await expect(grace.getByRole('heading', { level: 1 })).toHaveText('HNG-1 Cabinet hinge, pair');
  await grace.getByLabel('How many are held').fill('40'); await grace.getByLabel('What they cost in all').fill('96'); await grace.getByRole('button', { name: 'Record what is held' }).click(); await said(grace, 'Recorded, at £96.00. The other side is in suspense');
  await agrees(grace); await grace.goto('/reports/stock-valuation'); await expect(grace.locator('main')).toContainText('The ledger\'s stock account had the same on');
});

test('the stock pages fit a phone', async () => {
  await grace.setViewportSize({ width: 390, height: 844 });
  for (const path of ['/stock', '/reports/stock-movements']) { await grace.goto(path); expect(await grace.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), path).toBe(0); }
  await grace.goto('/stock'); await grace.getByRole('link', { name: /LED-600/ }).click(); await expect(grace.getByRole('heading', { level: 1 })).toContainText('LED-600');
  expect(await grace.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
});
