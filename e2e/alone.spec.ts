import { expect, test, type Page } from '@playwright/test';
import { said } from './people';

// Somebody who runs a business by themself says so when they sign up. They can then approve what they prepared, and every time it is written down.
test.describe.configure({ mode: 'serial' });
let sole: Page, bill = '';
const today = process.env.NEWBOOKS_TODAY ?? '2026-12-25';
test.beforeAll(async ({ browser }) => { sole = await (await browser.newContext()).newPage(); });

test('somebody who works alone says so when they sign up', async () => {
  await sole.goto('/signup');
  await sole.getByLabel('Your name').fill('Ada Birch'); await sole.getByLabel('Email').fill(`ada.${Date.now()}@birch.example`); await sole.getByLabel('Password', { exact: true }).fill('a long and private password');
  await sole.getByLabel('Name of the organisation').fill('Birch Pottery'); await sole.getByLabel(/^I will, because I run everything by myself/).check();
  await sole.getByRole('button', { name: 'Set up the organisation' }).click(); await sole.waitForURL((u) => u.pathname === '/');
  await expect(sole.getByRole('heading', { name: 'Getting started' })).toBeVisible(); await expect(sole.getByRole('link', { name: 'Invite a second person' })).toHaveCount(0);
  await sole.goto('/settings'); await expect(sole.getByLabel(/^One person runs everything here/)).toBeChecked();
});
test('new bank details still have to be checked with the supplier', async () => {
  await sole.goto('/payables/suppliers/new');
  await sole.getByLabel('Name', { exact: true }).fill('Clay and Kiln Ltd'); await sole.locator('[name=sort]').fill('99-00-07'); await sole.locator('[name=account]').fill('10000070'); await sole.getByRole('button', { name: 'Add the supplier' }).click();
  await expect(sole.getByRole('heading', { level: 1 })).toHaveText('Clay and Kiln Ltd'); await expect(sole.locator('.note.hold')).toContainText('stopped until the bank details have been checked with them');
  await expect(sole.locator('main')).toContainText('You entered these bank details. Nobody else here can check them, so it is recorded that you did both.'); await sole.getByLabel(/^I called on a number we already held/).check(); await sole.getByLabel('Who you spoke to, and the number you called').fill('Rory, on the number on their van'); await sole.getByRole('button', { name: 'They match. Allow payments' }).click();
  await expect(sole.locator('.note.hold')).toHaveCount(0);
});
test('a bill they type in waits for them to approve it', async () => {
  await sole.goto('/payables/add'); await sole.getByRole('button', { name: 'Type in an invoice' }).click();
  await sole.locator('[name=supplier]').selectOption({ label: 'Clay and Kiln Ltd' }); await sole.getByLabel('Invoice number').fill('CK-88'); await sole.getByLabel('Date on it').fill(today); await sole.locator('[name=due]').fill(today);
  const line = sole.locator('fieldset.line').first(); await line.getByLabel('What it is').fill('Stoneware clay, 25kg'); await line.getByLabel('Quantity').fill('4'); await line.getByLabel(/^Price each/).fill('18.50'); await line.getByLabel('Account').selectOption({ label: '5000 Materials' });
  await sole.getByRole('button', { name: 'Enter the invoice' }).click(); await sole.waitForURL(/payables\/[0-9a-f-]{36}/); bill = sole.url();
  await sole.goto('/work'); await sole.getByRole('link', { name: 'Approve Clay and Kiln Ltd invoice CK-88' }).click(); await expect(sole.locator('main')).toContainText('You entered this invoice. Nobody else here can approve it, so it is recorded that you did both.');
  await sole.getByRole('button', { name: 'Approve for payment' }).click(); await expect(sole.locator('.doc-head')).not.toContainText('Waiting for approval');
});
test('and so does the payment', async () => {
  await sole.goto('/payables/runs'); await sole.getByRole('button', { name: 'Prepare a payment run' }).click(); await sole.waitForURL(/runs\/[0-9a-f-]{36}/);
  await expect(sole.locator('.note.hold')).toContainText('it is recorded that you did both'); await sole.getByRole('button', { name: /^Approve £/ }).click();
  sole.once('dialog', (d) => d.accept()); await sole.getByRole('button', { name: 'Record it as paid' }).click(); await expect(sole.locator('.doc-head')).toContainText('Paid on');
  await sole.goto(bill); await expect(sole.locator('.doc-head')).toContainText('Paid'); await expect(sole.locator('main')).toContainText('Ada Birch did both');
});
test('the report for the auditor shows each time', async () => {
  await sole.goto('/reports/approvals'); await expect(sole.getByRole('row', { name: /Payment run/ })).toContainText('Ada Birch, who prepared it'); await expect(sole.locator('main')).toContainText('because nobody else at Birch Pottery could');
});
test('once somebody else can approve, they have to', async ({ browser }) => {
  await sole.goto('/settings/people'); await sole.getByRole('button', { name: 'Invite a person' }).click();
  await sole.getByLabel('Name', { exact: true }).fill('Theo Marsh'); await sole.getByLabel('Email').fill(`theo.${Date.now()}@birch.example`); await sole.locator('[name=role]').selectOption('finance_manager'); await sole.locator('[name=limit]').fill('5,000');
  await sole.getByRole('button', { name: 'Make the invitation' }).click(); const link = await sole.getByLabel('Their link').inputValue();
  // Being invited isn't enough. They have to be there.
  await sole.goto('/settings/people'); await expect(sole.locator('header.top')).toContainText('You can approve what you prepare until someone else is able to.');
  const theo = await (await browser.newContext()).newPage(); await theo.goto(link); await theo.locator('[name=password]').fill('a password that Theo chose'); await theo.getByRole('button', { name: 'Join Birch Pottery' }).click(); await theo.waitForURL((u) => u.pathname === '/');
  await sole.goto('/ledger/journals/new'); await sole.getByLabel('Date').fill(today); await sole.getByLabel('What it is for').fill('Clay used at the open day');
  const [a, b] = [0, 1].map((i) => sole.locator('fieldset.line').nth(i)); await a!.locator('select').first().selectOption({ label: '7600 Office supplies' }); await a!.getByLabel('Debit').fill('20'); await b!.locator('select').first().selectOption({ label: '5000 Materials' }); await b!.getByLabel('Credit').fill('20');
  await sole.getByRole('button', { name: 'Send for approval' }).click(); await sole.waitForURL(/journals\/[0-9a-f-]{36}/);
  await expect(sole.locator('.note.hold')).toContainText('You prepared this, so someone else needs to approve it.'); await expect(sole.getByRole('button', { name: 'Approve and post' })).toHaveCount(0);
});
