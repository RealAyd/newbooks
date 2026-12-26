import { expect, test, type Page } from '@playwright/test';
import { as, said } from './people';

// Owen runs a joinery that keeps its books in Xero. He connects it, and NewBooks reads the closing figures itself, as they stood on the
// closing day, checks them against each other like any files, and lets go of Xero once they are loaded.
test.describe.configure({ mode: 'serial' });
let owen: Page;
test.beforeAll(async ({ browser }) => { owen = await as(browser, 'Owen Fern'); });
const home = (name: string) => owen.getByLabel(new RegExp(`^Where \\d+ ${name} goes$`)), box = () => owen.locator('.source');

test('a move that leaves Xero offers to read the figures itself', async () => {
  await owen.goto('/migration'); await owen.getByRole('link', { name: 'Move from Xero' }).click();
  await expect(owen.getByRole('heading', { level: 1 })).toHaveText('Move from Xero');
  await expect(box()).toContainText('NewBooks can read the trial balance, suppliers, customers and what was unpaid on 30 Nov 2026 from Xero itself. It only reads, and it disconnects by itself once the balances are loaded.');
  await expect(box()).toContainText('This is a demonstration, so Xero is a practice copy that is part of NewBooks. It holds a made-up joinery business.');
  // Files can still be added, for what Xero isn't read for.
  await expect(owen.getByLabel('Files from the old system')).toBeAttached();
});

test('he agrees on Xero\'s own page, and comes back to the move', async () => {
  await owen.getByRole('button', { name: 'Connect to Xero' }).click();
  await expect(owen.getByRole('heading', { name: 'Xero would ask you here' })).toBeVisible();
  await owen.getByRole('button', { name: 'Agree', exact: true }).click();
  await said(owen, 'Connected to Xero. NewBooks can now read Fernhill Joinery Ltd.');
  await expect(box()).toContainText('Connected to Fernhill Joinery Ltd in Xero, the practice copy. NewBooks only reads from it.');
});

test('the figures come as they stood on the closing day, and agree with each other', async () => {
  await owen.getByRole('button', { name: 'Read the figures at 30 Nov 2026' }).click();
  // The reading goes on behind the page, which shows where it has got to and then what it found.
  await expect(box()).toContainText(/Read .+ by Owen Fern: 27 rows of trial balance, 9 rows of suppliers, 6 rows of customers, 8 rows of unpaid supplier items and 7 rows of unpaid customer items\./, { timeout: 40_000 });
  await expect(box().locator('.notes li')).toHaveText([/^2 contacts are asked to pay by a rule about the month/, /^Drafts, and invoices still waiting to be approved/, /^Open orders, uncleared bank items, fixed assets/]);
  await expect(owen.getByText('27 rows from Xero, read 25 Dec 2026', { exact: true })).toBeVisible();
  // Much of what was owed on 30 November has been paid since. The unpaid items are the ones of that day, so they agree with its trial balance.
  await owen.getByText(/\d+ checks passed/).click();
  const passed = owen.locator('.results details');
  await expect(passed.locator('li', { hasText: 'Unpaid supplier items agree' })).toContainText('Both are £4,534.00.'); await expect(passed.locator('li', { hasText: 'Unpaid customer items agree' })).toContainText('Both are £24,774.00.');
  await expect(owen.getByText('3 accounts with a balance still need a home.')).toBeVisible();
});

test('he says where three accounts go, and the rehearsal passes', async () => {
  // NewBooks matched Xero's usual accounts by name. It doesn't guess at the ones it isn't sure of.
  await owen.getByRole('button', { name: 'Check the other 24 accounts' }).click();
  await expect(home('Accounts Receivable')).toHaveValue('1100'); await expect(home('Business Bank Account')).toHaveValue('1200'); await expect(home('VAT')).toHaveValue('2202');
  await home('Motor Vehicle Expenses').selectOption('7200'); await home('Office Equipment').selectOption('0030'); await home('Less Accumulated Depreciation on Office Equipment').selectOption('0031');
  await expect(owen.getByText('Every account with a balance has a home.')).toBeVisible();
  await owen.getByRole('button', { name: 'Save where they go' }).click(); await said(owen, /saved/i);
  await owen.getByRole('button', { name: 'Rehearse the move' }).click(); await said(owen, 'Every check passed. Nothing was kept, because this was a rehearsal.');
});

test('what was read can be downloaded, to look through or put right', async () => {
  const r = await owen.request.get((await owen.getByRole('link', { name: 'Download the unpaid supplier items' }).getAttribute('href'))!), text = (await r.body()).toString('utf8');
  expect(r.headers()['content-type']).toContain('text/csv'); expect(text.split('\r\n')[0].replace('\uFEFF', '')).toBe('supplier,reference,date,due_date,amount,type');
  expect(text).toContain('Harrow Timber Supplies Ltd,HT-CR-118,2026-10-12,,180.00,credit'); expect(text).toContain('Northgate Tool Hire,Deposit for the long hire,2026-08-02,,188.00,payment');
});

test('reading again is one press, and a rehearsal of the same figures still stands', async () => {
  await owen.getByRole('button', { name: 'Read them again' }).click(); await said(owen, 'NewBooks is reading from Xero. This page changes as it goes.');
  await expect(owen.locator('.history li', { hasText: 'Read from Fernhill Joinery Ltd in Xero' })).toHaveCount(2, { timeout: 40_000 });
  await expect(owen.getByRole('button', { name: 'Read them again' })).toBeVisible();
  // Nothing in Xero had changed, so nothing here did, and the last rehearsal still describes what would be loaded.
  await expect(owen.locator('.history li', { hasText: 'Trial balance: 27 rows from Xero' })).toHaveCount(1);
  await expect(owen.locator('.lead')).toContainText('Every check passed, so the balances can be loaded.');
});

test('loading the balances ends the connection with Xero', async () => {
  owen.once('dialog', (d) => d.accept()); await owen.getByRole('button', { name: 'Load the opening balances' }).click();
  // Xero's two accounts for PAYE and National Insurance went to one here, so 27 balances became 26.
  await said(owen, 'Loaded. All 26 accounts match the old system to the penny.');
  await expect(owen.locator('.lead')).toContainText('All 26 accounts matched Xero to the penny.');
  await expect(owen.locator('.history')).toContainText('Disconnected from Xero');
  await owen.goto('/settings/connections');
  await expect(owen.getByRole('heading', { name: 'Xero', exact: true })).toHaveCount(0);
  await expect(owen.getByRole('table', { name: 'Calls to other services' }).getByRole('row', { name: /the trial balance, .+ and ending the agreement/ }).first()).toContainText('Owen Fern');
  // What came across is there to work with: a supplier to pay, and a customer who is late.
  await owen.goto('/payables/suppliers'); await expect(owen.getByRole('link', { name: 'Harrow Timber Supplies Ltd' })).toBeVisible();
  await owen.goto('/receivables'); await expect(owen.getByRole('row', { name: /Kestrel Property Management/ }).first()).toBeVisible();
});
