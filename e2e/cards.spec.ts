import { expect, test, type Page } from '@playwright/test';
import { as, atTheBank, said } from './people';

// A customer pays two invoices by card through Stripe. Grace connects it with a key that can only read, and the payments, the fees and
// the payout explain themselves: nobody runs a report to find out what a payout was for.
test.describe.configure({ mode: 'serial' });
let grace: Page, paidOut = '';
const sent: string[] = [];
test.beforeAll(async ({ browser }) => { grace = await as(browser, 'Grace Okafor'); });
const cards = () => grace.locator('section', { has: grace.getByRole('heading', { name: 'Card payments through Stripe' }) });

test('two invoices go to a customer who pays by card', async () => {
  await grace.goto('/receivables/customers'); await grace.getByRole('link', { name: 'Add a customer' }).click();
  await grace.getByLabel('Name', { exact: true }).fill('Cardwell Interiors'); await grace.getByLabel('Email for invoices and reminders').fill('accounts@cardwell.example');
  await grace.getByRole('button', { name: 'Add the customer' }).click(); await said(grace, 'Customer added.');
  const customer = new URL(grace.url()).pathname;
  for (const [what, price] of [['Shelving, supplied', '480'], ['Shelving, fitted', '120']]) {
    await grace.goto(customer); await grace.getByRole('link', { name: 'New invoice' }).click();
    const line = grace.locator('fieldset.line').nth(0);
    await line.getByLabel('What it is').fill(what); await line.getByLabel('Price each').fill(price); await line.getByLabel('Account').selectOption({ label: '4010 Design fees' }); await line.getByLabel('Department').selectOption({ label: 'Design studio' });
    await grace.getByRole('button', { name: 'Save as a draft' }).click(); await said(grace, 'saved as a draft');
    await grace.getByRole('button', { name: 'Send the invoice' }).click(); await said(grace, 'Posted and sent.');
    sent.push((await grace.locator('.doc-head').innerText()).match(/INV-\d+/)![0]);
  }
});

test('a key that could do anything is refused before it goes anywhere', async () => {
  await grace.goto('/banking/feeds');
  await expect(cards()).toContainText('This is a demonstration, so Stripe is a practice copy that is part of NewBooks.');
  await cards().getByLabel('Restricted key from Stripe').fill('sk_live_51AbCdEfGhIjKlMnOp'); await cards().getByRole('button', { name: 'Connect Stripe' }).click();
  await expect(cards().getByRole('alert')).toContainText('That is a secret key, which can do anything in your Stripe account. NewBooks only reads, so make a restricted key there with read access and nothing more.');
});

test('with a key that only reads, the payments pay their invoices and the fees go to bank charges', async () => {
  await cards().getByLabel('Restricted key from Stripe').fill('rk_test_practice123'); await cards().getByRole('button', { name: 'Connect Stripe' }).click();
  await said(grace, 'Connected to Stripe. 5 lines came, and all were matched.');
  await expect(cards()).toContainText('Connected to the practice copy of Stripe'); await expect(cards().locator('.facts > div', { hasText: 'Kept here as' })).toContainText('Stripe balance');
  await expect(cards().locator('.facts > div', { hasText: 'Stripe says it holds' })).toContainText(/£[\d,]+\.\d\d/);
  // The balance has a statement of its own, where every line has been explained.
  await cards().getByRole('link', { name: /Stripe balance/ }).click();
  await expect(grace.getByText('Lines for Stripe balance come from Stripe by themselves')).toBeVisible();
  const done = grace.getByRole('table', { name: /matched/i });
  // Both of the customer's invoices are paid in full, though less than that will reach the bank.
  for (const number of sent) await expect(done.getByRole('row', { name: `Card payment from Cardwell Interiors, Invoice ${number}` }).filter({ hasNotText: 'Stripe fee' })).toContainText(new RegExp(`received as REC-\\d+, quoting ${number}`));
  await expect(done.getByRole('row', { name: /Stripe fee on card payment/ }).first()).toContainText('posted to 7500 Bank charges by the rule "Stripe fee"');
  const out = done.getByRole('row', { name: /Paid out to your bank by Stripe/ });
  await expect(out).toContainText('posted to 1200 Current account by the rule');
  paidOut = (await out.innerText()).match(/\(?([\d,]+\.\d\d)\)?/)![1].replace(/,/g, '');
});

test('the payout is matched when it reaches the bank', async () => {
  await atTheBank(grace, [{ text: 'STRIPE PAYMENTS UK', amount: paidOut }]);
  await said(grace, '1 line came from the bank and 1 was matched.');
  await expect(grace.getByRole('table', { name: /matched/i }).getByRole('row', { name: /STRIPE PAYMENTS UK/ })).toContainText(/matched to JNL-\d+, Paid out to your bank by Stripe/);
});

test('it is listed among the connections, and can be stopped', async () => {
  await grace.goto('/settings/connections');
  const s = grace.locator('section', { has: grace.getByRole('heading', { name: 'Stripe', exact: true }) });
  await expect(s).toContainText('Connected to the practice copy');
  await grace.goto('/banking/feeds'); await cards().getByRole('button', { name: 'Stop reading Stripe' }).click(); await grace.getByRole('dialog').getByRole('button', { name: 'Stop reading Stripe' }).click();
  await said(grace, 'Stopped, and NewBooks has forgotten the key.');
  await expect(cards().getByRole('button', { name: 'Connect Stripe' })).toBeVisible();
});
