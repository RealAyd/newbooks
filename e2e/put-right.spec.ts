import { expect, test, type Page } from '@playwright/test';
import { DAY, WRITTEN } from './day';
import { as, bill as invoice, said } from './people';

// Something was recorded, and then turns out to have been wrong. What was first said stays, and everything that hangs on it follows.
const UUID = /[0-9a-f-]{36}/;

test.describe('a delivery that was counted wrong', () => {
  test.describe.configure({ mode: 'serial' });
  const what = 'Folding trestle table';
  let aisha: Page, marcus: Page, priya: Page, po = '', order = '', bill = '';
  test.beforeAll(async ({ browser }) => { [aisha, marcus, priya] = await Promise.all(['Aisha Rahman', 'Marcus Lee', 'Priya Nair'].map((n) => as(browser, n))); });

  test('six are ordered, recorded as here, and billed', async () => {
    await aisha.goto('/purchasing/requisitions/new'); await aisha.getByLabel('What you need').fill('Tables for the open evening'); await aisha.getByLabel('Supplier').selectOption({ label: 'Sternhaul Tool Hire Ltd' });
    await aisha.getByLabel('What it is').fill(what); await aisha.getByLabel('Quantity').fill('6'); await aisha.getByLabel('Price each').fill('45'); await aisha.locator('.line').getByLabel(/^Account/).selectOption({ label: 'IT equipment under £500' });
    await aisha.getByLabel('Why it is needed').fill('Somewhere to put the models.'); await aisha.getByRole('button', { name: 'Send for approval' }).click(); await aisha.waitForURL(UUID);
    await marcus.goto(aisha.url()); await marcus.getByRole('button', { name: 'Approve' }).click(); await said(marcus, /PO-\d+/);
    const link = marcus.locator('.slip a', { hasText: 'Purchase order' }); po = (await link.innerText()).match(/PO-\d+/)![0]; order = (await link.getAttribute('href'))!;
    await aisha.goto(order); await aisha.getByRole('button', { name: 'Everything came' }).click(); await aisha.getByRole('button', { name: 'Confirm delivery' }).click(); await said(aisha, /GRN-\d+/);
    await priya.goto('/payables/add'); await priya.getByLabel('Invoice files').setInputFiles(invoice({ from: 'Sternhaul Tool Hire Ltd', vat: 'GB 900 0010 10', ref: 'SH9931', po, date: WRITTEN, item: what, qty: 6, unit: 4_500 }));
    await priya.getByRole('link', { name: 'SH9931.pdf' }).click(); await priya.waitForURL(/payables\/[0-9a-f-]{36}/); bill = new URL(priya.url()).pathname;
    await expect(priya.locator('.doc-head')).toContainText('Approved'); await expect(priya.locator('main')).toContainText('6 received at £45.00');
  });
  test('one that went back is taken off the delivery, from the order', async () => {
    await priya.goto(order); await priya.getByRole('table', { name: 'Deliveries' }).getByRole('button', { name: 'Correct it' }).click();
    const box = priya.getByRole('dialog'); await box.getByLabel(`How many of ${what} to take off`).fill('1'); await box.getByLabel('They went back to the supplier').check(); await box.getByLabel('What was wrong').fill('A leg was cracked');
    await box.getByRole('button', { name: 'Take them off' }).click(); await expect(box.locator('.note.bad')).toContainText('day they went back');
    await box.getByLabel('The day they went back').fill(DAY); await box.getByRole('button', { name: 'Take them off' }).click(); await said(priya, new RegExp(`1 x ${what} sent back from GRN-`));
    await expect(priya.getByRole('table', { name: 'Deliveries' })).toContainText('A leg was cracked'); await expect(priya.locator('.note.hold')).toContainText(`Sternhaul Tool Hire Ltd has billed for 1 x ${what} that isn't here, so a credit note is due.`);
  });
  test('the bill stops until the supplier credits it', async () => {
    await priya.goto(bill); await expect(priya.locator('.doc-head')).toContainText('In dispute'); await expect(priya.locator('.note.hold')).toContainText(`6 x ${what} billed for ${po}, and 5 received`); await expect(priya.locator('main')).toContainText('Only 5 here now');
    await priya.getByRole('link', { name: 'Enter a credit note' }).click(); await priya.waitForURL(/payables\/add/);
    await priya.getByLabel('Credit note number').fill('SC-41'); await priya.getByLabel('Date on it').fill(DAY); await priya.getByLabel('Order number').fill(po);
    const line = priya.locator('fieldset.line').first(); await line.getByLabel('What it is').fill(what); await line.getByLabel('Price each').fill('45'); await priya.getByRole('button', { name: 'Enter the credit note' }).click(); await said(priya, 'It comes off what they are paid next.');
    await priya.goto(bill); await expect(priya.locator('.doc-head')).toContainText('Approved'); await priya.goto(order); await expect(priya.locator('main')).not.toContainText('a credit note is due');
  });
});

test.describe('something kept for years', () => {
  test.describe.configure({ mode: 'serial' });
  let priya: Page, grace: Page, bill = '';
  test.beforeAll(async ({ browser }) => { [priya, grace] = await Promise.all(['Priya Nair', 'Grace Okafor'].map((n) => as(browser, n))); });

  test('is asked for when its bill is posted to fixed assets', async () => {
    await priya.goto('/payables/add'); await priya.getByRole('button', { name: 'Type in an invoice' }).click();
    await priya.locator('[name=supplier]').selectOption({ label: 'Northlight Displays Ltd' }); await priya.getByLabel('Invoice number').fill('ND-3300'); await priya.getByLabel('Date on it').fill('2026-12-10');
    const line = priya.locator('fieldset.line').first(); await line.getByLabel('What it is').fill('Reception video wall'); await line.getByLabel('Price each').fill('6,000'); await line.getByLabel('Account').selectOption({ label: '0020 Computer equipment: cost' });
    await priya.getByRole('button', { name: 'Enter the invoice' }).click(); await priya.waitForURL(/payables\/[0-9a-f-]{36}/); bill = new URL(priya.url()).pathname;
    await grace.goto(bill); await grace.getByRole('button', { name: 'Approve for payment' }).click(); await said(grace, 'Approved.');
    await grace.goto('/assets'); await expect(grace.locator('.note.hold p').filter({ hasText: 'Reception video wall' })).toContainText('£6,000.00 from Northlight Displays Ltd was posted to fixed assets');
  });
  test('goes on the register from the bill, and a slip in its record is put right', async () => {
    await grace.locator('.note.hold p').filter({ hasText: 'Reception video wall' }).getByRole('link', { name: 'Add it now' }).click();
    await expect(grace.getByLabel('What it is')).toHaveValue('Reception video wall'); await expect(grace.getByLabel('Cost, before VAT')).toHaveValue('6,000.00'); await grace.getByLabel('Useful life (years)').fill('5'); await grace.getByRole('button', { name: 'Add to the register' }).click();
    await grace.waitForURL(/assets\/[0-9a-f-]{36}/); await expect(grace.locator('.lead')).toContainText('It loses £100.00 a month');
    await grace.getByRole('button', { name: 'Correct the record' }).click(); await grace.getByLabel('Useful life (years)').fill('4'); await grace.getByLabel('What was wrong').fill('The maker supports it for four years'); await grace.getByRole('button', { name: 'Put it right' }).click();
    await expect(grace.locator('.lead')).toContainText('It loses £125.00 a month'); await expect(grace.locator('main')).toContainText('useful life 48 months instead of 60 months');
    await grace.goto('/assets'); await expect(grace.locator('main')).not.toContainText('Add Reception video wall to the asset register');
  });
});
