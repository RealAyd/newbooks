import { expect, type Page, test } from '@playwright/test';
import { as, said } from './people';
import { DAY } from './day';

// Two people at the school trust pay its suppliers: one payment agreed at the bank from here, one called off and paid by a file instead.
test.describe.configure({ mode: 'serial' });
let tessa: Page, naomi: Page, wrong = '', run = '';
const row = (name: string) => tessa.locator('main tbody tr', { hasText: name }).first();
/** Tessa enters a bill from the gardeners that is due today, and Naomi approves it. */
async function bill(ref: string, price: string): Promise<string> {
  await tessa.goto('/payables/add'); await tessa.getByRole('button', { name: 'Type in an invoice' }).click();
  await tessa.locator('[name=supplier]').selectOption({ label: 'Parkside Grounds Care Ltd' }); await tessa.getByLabel('Invoice number').fill(ref); await tessa.getByLabel('Date on it').fill(DAY); await tessa.locator('[name=due]').fill(DAY);
  const line = tessa.locator('fieldset.line').first(); await line.getByLabel('What it is').fill('Clearing the storm damage'); await line.getByLabel('Quantity').fill('1'); await line.getByLabel(/^Price each/).fill(price); await line.getByLabel('Account').selectOption({ index: 5 });
  await tessa.getByRole('button', { name: 'Enter the invoice' }).click(); await tessa.waitForURL(/payables\/[0-9a-f-]{36}/); const url = tessa.url();
  await naomi.goto(url); await naomi.getByRole('button', { name: 'Approve for payment' }).click(); await expect(naomi.locator('.doc-head')).not.toContainText('Waiting for approval');
  return url;
}
test.beforeAll(async ({ browser }) => { [tessa, naomi] = await Promise.all(['Tessa Lowe', 'Naomi Field'].map((n) => as(browser, n))); });

test('the bank account says which file its bank takes', async () => {
  await naomi.goto('/settings'); const form = naomi.locator('form', { has: naomi.locator('[name=file]') }).first();
  await form.getByLabel('File for many payments at once').selectOption({ label: 'NatWest, Royal Bank of Scotland and Ulster Bank (Bankline)' }); await form.getByRole('button', { name: 'Save this account' }).click(); await said(naomi, 'Bank account saved.');
});
test('once a run is approved, somebody is asked to pay it', async () => {
  await bill('PG-771', '400'); wrong = await bill('PG-772', '250');
  await tessa.goto('/payables/runs?by=2027-01-31'); await tessa.getByRole('button', { name: 'Prepare a payment run' }).click(); await tessa.waitForURL(/runs\/[0-9a-f-]{36}/); run = tessa.url();
  await expect(tessa.getByRole('heading', { name: 'Pay it at your bank' })).toHaveCount(0);
  await naomi.goto(run); await naomi.getByRole('button', { name: /^Approve £/ }).click(); await said(naomi, 'Approved');
  await tessa.goto('/work'); await tessa.getByRole('link', { name: /^Pay RUN-/ }).click(); await tessa.waitForURL(run); await expect(tessa.getByRole('heading', { name: 'Pay it at your bank' })).toBeVisible();
});
test('a bill that turns out to be wrong comes out of the run by itself, and isn\'t paid', async () => {
  await expect(row('Parkside')).toContainText('780.00');
  await tessa.goto(wrong); await tessa.getByText('Dispute it').first().click(); await tessa.locator('[name=reason]').first().fill('Half of the work was not done'); await tessa.getByRole('button', { name: 'Mark as in dispute' }).click(); await said(tessa, /PG-772 .*taken out of RUN-/);
  await tessa.goto(run); await expect(row('Parkside')).toContainText('480.00'); await expect(tessa.locator('main tbody tr', { hasText: 'PG-772' }).getByRole('button', { name: 'Take out' })).toHaveCount(0);
});
test('a payment is agreed at the bank, and records itself', async () => {
  await row('Greenacre').getByRole('button', { name: 'Agree it at the bank' }).click();
  await expect(tessa.getByRole('heading', { level: 1 })).toHaveText('Your bank would ask you to agree this'); await expect(tessa.locator('main')).toContainText('£16,560.00');
  await tessa.getByRole('button', { name: 'Agree to pay £16,560.00' }).click(); await tessa.waitForURL(run);
  await said(tessa, 'The bank has paid Greenacre School Catering Ltd £16,560.00, and it has been recorded.');
  await expect(tessa.locator('main')).toContainText('PAY-'); await expect(tessa.getByRole('button', { name: 'Finish without the rest' })).toBeVisible(); await expect(tessa.getByRole('button', { name: 'Cancel this run' })).toHaveCount(0);
});
test('one that is called off can be paid another way, and never twice without a warning', async () => {
  await row('Parkside').getByRole('button', { name: 'Agree it at the bank' }).click(); await tessa.getByRole('button', { name: 'Cancel', exact: true }).click(); await tessa.waitForURL(run);
  await said(tessa, 'wasn\'t made. It was called off.');
  const [got] = await Promise.all([tessa.waitForEvent('download'), tessa.getByRole('button', { name: 'Download the file for the bank' }).click()]), text = (await (await got.createReadStream()).toArray()).join('');
  expect(got.suggestedFilename()).toMatch(/^RUN-\d+/); expect(text).toContain('480.00'); expect(text).not.toContain('16560.00');
  await said(tessa, 'The file is in your downloads. Upload it at your bank once.');
  await expect(tessa.locator('main')).toContainText('A file has been made for this already, last by Tessa Lowe'); await expect(tessa.locator('main')).toContainText('Uploading more than one would pay everyone twice.');
  // Paying it another way, or making another file, asks first and does nothing when the answer is no.
  for (const go of [tessa.getByRole('button', { name: 'Download the file for the bank' }), row('Parkside').getByRole('button', { name: 'Agree it at the bank' })]) {
    const asked = new Promise<string>((done) => tessa.once('dialog', (d) => { done(d.message()); void d.dismiss(); })); await go.click(); expect(await asked).toMatch(/A file has been made for this.*twice/); await expect(tessa).toHaveURL(run);
  }
});
test('what the bank paid from the file is recorded, and the run is done', async () => {
  tessa.once('dialog', (d) => d.accept()); await tessa.getByRole('button', { name: 'Record it as paid' }).click(); await said(tessa, '£480.00 recorded as paid to 1 supplier.');
  await expect(tessa.locator('.doc-head')).toContainText('Paid on'); await expect(tessa.getByRole('heading', { name: 'Pay it at your bank' })).toHaveCount(0);
  await tessa.goto('/work'); await expect(tessa.getByRole('link', { name: /^Pay RUN-/ })).toHaveCount(0);
});
