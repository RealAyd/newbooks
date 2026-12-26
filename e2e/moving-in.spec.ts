import { expect, test, type Page } from '@playwright/test';
import { said } from './people';

// A new organisation moves in with the files in samples/, matching the accounts NewBooks didn't recognise, and carries straight on with its work.
test.describe.configure({ mode: 'serial' });
const all = ['trial-balance', 'suppliers', 'customers', 'unpaid-supplier-invoices', 'unpaid-customer-invoices', 'open-orders', 'uncleared-bank-items', 'equipment', 'items-in-stock', 'paid-in-advance', 'contracts', 'past-transactions'].map((n) => `samples/move/${n}.csv`);
let page: Page, move = '';
test.beforeAll(async ({ browser }) => { page = await (await browser.newContext()).newPage(); });
const home = (name: string) => page.getByLabel(new RegExp(`^Where \\d+ ${name} goes$`));

test('the move starts from an empty set of books', async () => {
  await page.goto('/signup');
  await page.getByLabel('Your name').fill('Robin Vale'); await page.getByLabel('Email').fill(`robin.${Date.now()}@juniper.example`); await page.getByLabel('Password', { exact: true }).fill('a long and private password');
  await page.getByLabel('Name of the organisation').fill('Juniper Catering Ltd'); await page.getByLabel('VAT number').fill('GB 900 0300 30'); await page.getByRole('button', { name: 'Set up the organisation' }).click(); await page.waitForURL((u) => u.pathname === '/');
  await page.goto('/migration');
  await page.getByLabel('The system you are leaving').fill('Old Ledger'); await page.getByLabel('Date of the closing balances').fill('2026-11-30'); await page.getByRole('button', { name: 'Start the move' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Move from Old Ledger'); move = new URL(page.url()).pathname;
});
test('each file is recognised, and what is wrong is named', async () => {
  await page.getByLabel('Files from the old system').setInputFiles(all);
  await expect(page.getByText('34 rows from trial-balance.csv', { exact: true })).toBeVisible(); await expect(page.getByText('14 rows from past-transactions.csv', { exact: true })).toBeVisible();
  await expect(page.getByText('a difference of £612.00')).toBeVisible();
  await expect(page.getByText('6 accounts with a balance still need a home.')).toBeVisible();
});
test('a person says where the other accounts go', async () => {
  await home('Kitchen equipment').selectOption({ label: '0040 Plant and machinery: cost' }); await home('Kitchen equipment depreciation').selectOption({ label: '0041 Plant and machinery: depreciation' });
  await home('Catering jobs').selectOption({ label: '4000 Sales' }); await home('Café takings').selectOption('new:turnover');
  await home('Ingredients').selectOption({ label: '5000 Materials' }); await expect(page.getByText('One account with a balance still needs a home.')).toBeVisible();
  await home('Boxes and napkins').selectOption('new:cost_of_sales'); await expect(page.getByText('Every account with a balance has a home.')).toBeVisible();
  await page.getByRole('button', { name: 'Save where they go' }).click(); await said(page, /saved/i);
  await page.getByLabel('Files from the old system').setInputFiles('samples/move/unpaid-supplier-invoices-complete.csv');
  await expect(page.getByText('a difference of £612.00')).toHaveCount(0); await expect(page.getByText('The files agree with each other.')).toBeVisible();
});
test('it is rehearsed, then loaded', async () => {
  await page.getByRole('button', { name: 'Rehearse the move' }).click(); await said(page, 'Every check passed');
  await expect(page.getByText('34 accounts, none different')).toBeVisible();
  page.once('dialog', (d) => d.accept()); await page.getByRole('button', { name: 'Load the opening balances' }).click(); await said(page, 'Loaded. All 34 accounts match');
  await page.goto('/ledger'); await expect(page.getByRole('row', { name: /Café takings/ })).toContainText('61,204.50');
});
test('the December statement matches the cheque, the takings and both customers', async () => {
  await page.goto('/banking'); await page.getByRole('link', { name: 'Import a statement' }).click();
  await page.locator('[name=file]').setInputFiles('samples/bank-statement-december.csv'); await page.getByRole('button', { name: 'Import and match' }).click();
  await expect(page.locator('.bank-lines > li')).toHaveCount(1); await expect(page.locator('.bank-lines > li')).toContainText('ACCOUNT CHARGES');
  await page.goto('/receivables'); await expect(page.locator('main')).toContainText('SI-1044'); await expect(page.locator('main')).not.toContainText('SI-1041');
});
test('an order the old system left half delivered holds the invoice for all of it', async () => {
  await page.goto('/payables/add'); await page.getByLabel('Invoice files').setInputFiles('samples/invoice-TP-219.pdf');
  await page.getByRole('link', { name: 'invoice-TP-219.pdf' }).click(); await page.waitForURL(/payables\/[0-9a-f-]{36}/); const invoice = page.url();
  await expect(page.locator('.doc-head')).toContainText('On hold'); await expect(page.locator('.note.hold').first()).toContainText('Invoiced for 10 x Takeaway boxes, case of 500, 8 received');
  await page.locator('main').getByRole('link', { name: 'PO-310' }).first().click();
  await page.getByRole('button', { name: 'Everything came' }).click(); await page.getByRole('button', { name: 'Confirm delivery' }).click(); await said(page, 'An invoice that was on hold now matches');
  await page.goto(invoice); await expect(page.locator('.doc-head')).not.toContainText('On hold');
});
test('the weeks of VAT that are in the old system go on the same return', async () => {
  await page.goto('/tax/vat'); await expect(page.locator('main')).toContainText('1 Oct 2026 to 30 Nov 2026 is in Old Ledger, so its VAT isn\'t in these figures yet.');
  const box = async (n: number) => Number((await page.locator('.boxes tr, .boxes li').nth(n - 1).innerText()).match(/[\d,]+\.\d\d/)![0].replace(/,/g, '')), was = [await box(1), await box(4)];
  await page.getByLabel(/^1\. /).fill('4914.30'); await page.getByLabel(/^4\. /).fill('2000'); await page.getByLabel(/^6\. /).fill('24571.50'); await page.getByLabel(/^7\. /).fill('10000'); await page.getByRole('button', { name: 'Add to the return' }).click(); await said(page, 'Added to the return.');
  await expect(page.locator('main')).toContainText('Also counted: 1 Oct 2026 to 30 Nov 2026 from Old Ledger, with £4,914.30 of VAT on £24,571.50 of sales'); expect([await box(1), await box(4)]).toEqual([was[0] + 4914.3, was[1] + 2000]); await expect(page.locator('.note.good')).toContainText('agree with the VAT accounts');
});
test('the old papers can still be found, and the move is closed for good', async () => {
  await page.goto('/documents?kind=archive&q=cold+room'); await expect(page.locator('main')).toContainText('CR-074');
  await page.goto(move); await expect(page.getByText('All 34 accounts matched Old Ledger to the penny.')).toBeVisible(); await expect(page.getByRole('button', { name: 'Load the opening balances' })).toHaveCount(0);
  await page.goto('/close'); await expect(page.locator('main')).toContainText('December 2026');
});
