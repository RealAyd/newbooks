import { expect, test, type Page } from '@playwright/test';
import { as, said } from './people';
import { paper } from '../src/lib/pdf';

// The books are in pounds, and the client in the United States and the studio in Hamburg are not. Rates, VAT on what comes from abroad,
// and what is gained or lost on the way are worked out by themselves. A person says what a payment was for when the bank changed the money.
test.describe.configure({ mode: 'serial' });
let priya: Page, grace: Page;
test.beforeAll(async ({ browser }) => { priya = await as(browser, 'Priya Nair'); grace = await as(browser, 'Grace Okafor'); });
const row = (p: Page, name: string | RegExp) => p.getByRole('row', { name });

/** A bill as a studio abroad would send it, with no UK VAT on it. */
const euros = (ref: string, date: string, what: string, amount: string) => ({ name: `${ref}.pdf`, mimeType: 'application/pdf', buffer: paper({
  title: 'Invoice', from: { name: 'Fensterlicht Studios GmbH', lines: ['VAT number DE 000 000 022'] }, to: { name: 'Calder & Finch Ltd', lines: [] }, meta: [['Invoice number', ref], ['Invoice date', date]],
  columns: [{ label: 'Description', w: 245 }, { label: 'Quantity', w: 55, right: true }, { label: 'Unit price', w: 75, right: true }, { label: 'VAT', w: 50, right: true }, { label: 'Net', w: 74, right: true }],
  rows: [[what, '1', amount, '0%', amount]], totals: [['Net total', amount], ['VAT', '€0.00'], ['Total due', amount]] }) });

test('dollars that arrived as pounds settle the whole invoice, and the difference is a loss on the rate', async () => {
  await priya.goto('/banking');
  await expect(priya.locator('main')).toContainText('INV-00063 to Tamarack Point Hotels Inc is for US$14,250.00, which was worth £10,754.72.');
  await priya.getByRole('button', { name: 'Yes, it paid all of it' }).click(); await said(priya, 'Recorded, and the invoice is paid.');
  await priya.goto('/receivables/customers'); await priya.getByRole('link', { name: 'Tamarack Point Hotels Inc' }).click();
  await expect(row(priya, /INV-00063/)).toContainText('Paid'); await expect(row(priya, /INV-00063/)).toContainText('US$14,250.00');
  // £10,652.55 came for an invoice that was in the books at £10,754.72.
  await grace.goto('/reports/exchange-gains?from=2026-12-01&to=2026-12-31'); await expect(row(grace, /INV-00063/)).toContainText('(102.17)');
});

test('a customer abroad is billed in their own currency, with no VAT, and the invoice says why', async () => {
  await priya.goto('/receivables/new'); await priya.locator('select[name=customerId], select[name=customer]').first().selectOption({ label: 'Tamarack Point Hotels Inc' });
  await expect(priya.getByLabel('Currency')).toHaveValue('USD'); await expect(priya.getByLabel('Exchange rate')).toHaveAttribute('placeholder', '1.3132');
  const line = priya.locator('fieldset.line').first();
  await expect(line.locator('.rate select')).toHaveValue('F');
  await line.getByLabel('What it is').fill('Lobby at Tamarack Point, lighting'); await line.getByLabel('Price each').fill('3000'); await line.getByLabel('Account').selectOption({ label: '4010 Design fees' });
  await expect(priya.locator('main')).toContainText('Total US$3,000.00'); await expect(priya.locator('main')).toContainText('£2,284.50');
  await priya.getByRole('button', { name: 'Send the invoice' }).click(); await said(priya, 'posted and sent');
  await expect(priya.locator('main')).toContainText('US$3,000.00. It is in the books at £2,284.50.'); await expect(priya.locator('main')).toContainText('£1 = 1.3132 USD');
});

let bill = '';
test('a bill in euros is read and entered at the rate for its day, with the reverse charge on it', async ({ browser }) => {
  await priya.goto('/payables/add'); await priya.locator('input[type=file]').first().setInputFiles(euros('FL-3001', '22 Dec 2026', 'Pictures of the Tamarack terrace', '€1,150.00'));
  const go = priya.getByRole('button', { name: 'Read them' }); if (await go.isVisible()) await go.click();
  await priya.getByRole('link', { name: /FL-3001/ }).first().click(); await expect(priya.getByRole('heading', { level: 1 })).toHaveText('Fensterlicht Studios GmbH'); bill = priya.url();
  // €1,150.00 at 1.1429 is £1,006.21, and the VAT on it here would be £201.24.
  await expect(priya.locator('main')).toContainText('€1,150.00. That is £1,006.21.'); await expect(priya.locator('main')).toContainText('so you owe £201.24 of it yourself');
  const imran = await as(browser, 'Imran Sadiq');
  await imran.goto(bill); await imran.getByRole('button', { name: 'Approve' }).click(); await said(imran, 'pproved');
  await expect(imran.locator('main')).toContainText('€1,150.00. It is in the books at £1,006.21.');
});

test('euros are paid in a run of their own, for what the bank really took', async () => {
  await priya.goto('/payables/runs?upto=2027-01-31'); await priya.locator('input[type=date]').first().fill('2027-01-31'); await priya.getByRole('button', { name: 'Show' }).click();
  await expect(priya.locator('main')).toContainText('Each currency needs a run of its own.');
  await priya.getByRole('button', { name: 'Prepare a run of €3,270.00' }).click(); await said(priya, /RUN-\d+/); const run = priya.url();
  await expect(priya.getByRole('heading', { level: 1 })).toHaveText('€3,270.00 to 1 supplier');
  await grace.goto(run); await grace.getByRole('button', { name: 'Approve' }).first().click(); await said(grace, 'pproved');
  await priya.goto(run); const took = priya.getByLabel('What the bank took for Fensterlicht Studios GmbH, €3,270.00');
  // €3,270.00 at the rate for December. The bank's own rate is a little worse.
  await expect(took).toHaveValue('2,861.14'); await took.fill('2899.90');
  priya.once('dialog', (d) => d.accept()); await priya.getByRole('button', { name: 'Record it as paid' }).click(); await said(priya, 'aid');
  await priya.goto(bill); await expect(priya.locator('main')).toContainText('Paid');
  await grace.goto('/reports/exchange-gains?from=2026-12-01&to=2026-12-31'); await expect(row(grace, /Fensterlicht Studios GmbH/).last()).toContainText('(38.76)');
});

test('the VAT return has the VAT on what came from abroad on both sides of it', async () => {
  await grace.goto('/tax/vat'); await expect(row(grace, /FL-3001/)).toContainText('201.24'); await expect(row(grace, /FL-3001/)).toContainText('You account for its VAT here and reclaim it under Purchases.');
  await grace.getByRole('link', { name: /^Purchases/ }).click(); await expect(row(grace, /FL-3001/)).toContainText('201.24');
  await expect(grace.locator('main')).toContainText('These documents agree with the VAT accounts in the ledger.');
});

test('month end asks for what is owed and held to be brought to its worth on the last day', async () => {
  await grace.goto('/close'); await expect(grace.locator('main')).toContainText('Other currencies at the month end rate'); await expect(row(grace, /Dollar account/).first()).toContainText('US$13,970.00');
  await grace.goto('/reports/other-currencies?at=2026-11-30'); await expect(grace.locator('.lead')).toContainText('there is a gain of £138.31 that isn\'t in the books yet');
});

test('a dollar account is loaded and agreed in dollars', async () => {
  await priya.goto('/banking'); await priya.getByRole('link', { name: /Dollar account/ }).click(); await expect(priya.locator('main')).toContainText('It is all in US dollars'); await priya.getByRole('link', { name: 'Import a statement' }).click(); await expect(priya.getByLabel('Bank account')).toContainText('Dollar account');
  await priya.locator('[name=file]').setInputFiles({ name: 'dollars.csv', mimeType: 'text/csv', buffer: Buffer.from('Date,Description,Amount\n22/12/2026,MONTHLY SERVICE FEE,-12.50\n') });
  await priya.getByRole('button', { name: 'Import and match' }).click(); await said(priya, '1 line');
  await priya.goto('/banking'); await priya.getByRole('link', { name: /Dollar account/ }).click();
  await expect(priya.locator('main')).toContainText('MONTHLY SERVICE FEE'); await expect(priya.locator('main')).toContainText('US$12.50');
  await priya.getByRole('button', { name: 'Say what it was' }).click(); await priya.locator('select[name=account]').selectOption({ label: '7500 Bank charges' }); await priya.getByRole('button', { name: 'Post it' }).click(); await said(priya, 'osted');
  await expect(priya.locator('main')).toContainText('The two balances are the same.'); await expect(row(priya, /Balance in the ledger/)).toContainText('13,957.50');
});

test('another currency is switched on, and a rate typed upside down is questioned', async () => {
  await grace.goto('/rates'); await grace.getByLabel('Use another currency').last().selectOption({ label: 'Swiss francs' }); await grace.getByRole('button', { name: 'Switch it on' }).click(); await said(grace, 'Swiss francs switched on.');
  await expect(row(grace, /Swiss francs \(CHF\)/)).toContainText(/1\.\d{4}/);
  await grace.getByRole('button', { name: 'Type a rate' }).click(); const box = grace.getByRole('form', { name: 'Type a rate' });
  await box.locator('select[name=currency]').selectOption({ label: 'US dollars' }); await box.getByLabel('£1 buys').fill('0.7615'); await box.getByLabel('Day', { exact: true }).fill('2026-12-24'); await box.getByRole('button').last().click();
  await expect(grace.getByRole('alert').first()).toContainText('is a long way from');
  // It stays on while something is owed in it.
  await row(grace, /US dollars \(USD\)/).getByRole('button', { name: 'Stop using them' }).click(); await expect(grace.getByRole('alert').first()).toBeVisible();
});
