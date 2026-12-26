import { expect, test, type Page } from '@playwright/test';
import { as, said } from './people';

// November is finished but still open: one bank line, one journal, the depreciation and a change in exchange rates stand between it and closing. An insurance premium covers December too.
test.describe.configure({ mode: 'serial' });
let priya: Page, tom: Page, grace: Page, daniel: Page;
test.beforeAll(async ({ browser }) => { [priya, tom, grace, daniel] = await Promise.all(['Priya Nair', 'Tom Ashworth', 'Grace Okafor', 'Daniel Reeve'].map((n) => as(browser, n))); });
const line = (p: Page, text: string) => p.locator('.bank-lines > li', { hasText: text });

test('month end says what is left, and will not close until it is done', async () => {
  await grace.goto('/close');
  await expect(grace.locator('.lead')).toContainText('November 2026 has 4 things left');
  await expect(grace.getByRole('button', { name: 'Close November 2026' })).toHaveCount(0);
});

test('a card payment is coded from the bank statement', async () => {
  await priya.goto('/banking');
  const card = line(priya, 'TOOL COUNTER');
  await card.getByRole('button', { name: 'Say what it was' }).click();
  await card.locator('[name=account]').selectOption({ label: '5000 Materials' });
  await card.locator('[name=department]').selectOption({ label: 'Projects' });
  await card.locator('[name=tax]').selectOption({ index: 0 });
  await card.getByRole('button', { name: 'Post it' }).click();
  await expect(line(priya, 'TOOL COUNTER').getByRole('button', { name: 'Post it' })).toHaveCount(0);
});

test('a second person approves the journal for the roof', async () => {
  const roof = (p: Page) => p.getByRole('row', { name: /Charge half of the storm roof repair to Projects/ }).getByRole('link').first();
  await tom.goto('/ledger/journals'); await roof(tom).click();
  await expect(tom.locator('.doc-head')).toContainText('Waiting for approval'); await expect(tom.getByRole('button', { name: 'Approve and post' })).toHaveCount(0);
  await grace.goto('/ledger/journals'); await roof(grace).click();
  await grace.getByRole('button', { name: 'Approve and post' }).click();
  await said(grace, 'Approved and posted.');
  await expect(grace.locator('.doc-head')).toContainText('Posted');
});

test('depreciation and a missing bill are posted from the same page', async () => {
  await tom.goto('/close');
  await tom.getByRole('button', { name: /^Post £1,738\.87/ }).click();
  await said(tom, '£1,738.87 of depreciation posted on 7 assets.');
  await tom.getByLabel(/Amount for Swift Fibre Telecom/).fill('325.00');
  await tom.getByRole('button', { name: 'Accrue the ticked costs' }).click();
  await said(tom, '1 accrual posted.');
  await expect(tom.getByText('Costs that may be missing')).toHaveCount(0);
});

test('what is owed and held in dollars and euros is brought to its worth on the last day, with one press', async () => {
  await tom.goto('/close'); await expect(tom.getByRole('table', { name: 'What is owed or held in other currencies' })).toContainText('138.31');
  await tom.getByRole('button', { name: 'Post the change' }).click(); await said(tom, 'A gain of £138.31 posted.');
  await tom.goto('/reports/other-currencies?at=2026-11-30'); await expect(tom.locator('.lead')).toContainText('Everything is in the books at what it is worth');
});

test('NewBooks notices a premium that covers December, and keeps that part back', async () => {
  await tom.goto('/advance'); await expect(tom.locator('.note')).toContainText('covers months after November 2026, and £820.00 belongs to them');
  await tom.getByRole('link', { name: 'Share it out' }).click(); await expect(tom.getByLabel(/^First day covered by Business insurance/)).toHaveValue('2026-10-01'); await expect(tom.getByLabel(/^Last day covered by Business insurance/)).toHaveValue('2026-12-31');
  await tom.getByRole('button', { name: 'Share out the ticked ones' }).click(); await said(tom, '£820.00 put aside for later months.');
  await tom.goto('/advance'); const premium = tom.getByRole('row', { name: /Business insurance premium, quarter from October/ });
  await expect(premium).toContainText('October to December 2026'); await expect(premium).toContainText('820.00');
  await premium.getByRole('link').first().click(); await expect(tom.locator('.lead')).toContainText('£820.00 is still waiting.');
  await expect(tom.getByRole('row', { name: /^November 2026/ })).toContainText('£820.00 put aside'); await expect(tom.getByRole('row', { name: /^December 2026/ })).toContainText('At month end');
  await tom.getByRole('link', { name: 'FI5531' }).click(); await expect(tom.locator('main')).toContainText('Shared over October to December 2026');
});

test('then the month closes, and nothing more can be posted to it', async () => {
  await grace.goto('/close');
  await expect(grace.locator('.lead')).toContainText('ready to close');
  grace.once('dialog', (d) => d.accept());
  await grace.getByRole('button', { name: 'Close November 2026' }).click();
  await expect(grace.locator('.lead')).toContainText('was closed by Grace Okafor');
  await tom.goto('/ledger/journals/new');
  await tom.getByLabel('Date').fill('2026-11-30');
  await tom.getByLabel('What it is for').fill('A late correction');
  const [a, b] = [tom.locator('fieldset.line').nth(0), tom.locator('fieldset.line').nth(1)];
  await a.locator('select').first().selectOption({ label: '7030 Building maintenance' }); await a.getByLabel('Debit', { exact: true }).fill('50');
  await b.locator('select').first().selectOption({ label: '7040 Cleaning' }); await b.getByLabel('Credit', { exact: true }).fill('50');
  await expect(tom.getByText('Balanced')).toBeVisible();
  await tom.getByRole('button', { name: 'Send for approval' }).click();
  await expect(tom.locator('form [role=alert]')).toContainText('November 2026 is closed');
  await expect(tom.getByLabel('What it is for')).toHaveValue('A late correction');
});

test('a card payment for a year ahead is shared out by hand, then stopped', async () => {
  await tom.goto('/advance'); await tom.getByRole('link', { name: 'Add one by hand' }).click();
  await tom.getByLabel('What it is for').fill('Drawing software support, a year'); await tom.locator('[name=account]').selectOption({ label: '7110 Software licences' }); await tom.getByLabel('Department').selectOption({ label: 'Design studio' });
  await tom.getByLabel('Amount').fill('1,200'); await tom.getByLabel('First day it covers').fill('2026-12-01'); await tom.getByLabel('Last day it covers').fill('2027-11-30'); await tom.getByLabel('Day it went into the ledger').fill('2026-12-02');
  await tom.getByRole('button', { name: 'Add it' }).click(); await said(tom, 'Added. The part for later months is put aside at month end.');
  const line = (m: string) => tom.getByRole('row', { name: new RegExp(`^${m}`) }); await expect(line('December 2026')).toContainText('100.00'); await expect(line('November 2027')).toContainText('100.00');
  await tom.getByRole('button', { name: 'Change the dates or the amount' }).click(); await tom.getByLabel('Last day it covers').fill('2027-05-31'); await tom.getByLabel('Why it is changing').fill('It runs for six months'); await tom.getByRole('button', { name: 'Save the change' }).click();
  await said(tom, 'Changed.'); await expect(line('December 2026')).toContainText('200.00'); await expect(line('June 2027')).toHaveCount(0);
  await tom.getByRole('button', { name: 'Stop sharing it out' }).click(); await tom.getByLabel('Why it is stopping').fill('The supplier refunded it'); await tom.getByRole('button', { name: 'Stop it' }).click();
  await said(tom, 'Stopped.'); await expect(tom.locator('.note')).toContainText('Stopped on 25 Dec 2026: The supplier refunded it');
});

test('next year\'s budget is drafted, changed, sent and approved', async () => {
  await tom.goto('/budgets?year=2028');
  await tom.getByLabel('Change costs by (%)').fill('3');
  await tom.getByRole('button', { name: 'Draft the 2027/28 budget' }).click();
  await said(tom, /Draft ready, with \d+ budgets to check/);
  await tom.getByRole('link', { name: '7040 Cleaning' }).first().click();
  await tom.getByLabel('Total for the year').fill('9,000');
  await tom.getByRole('button', { name: 'Spread it evenly' }).click();
  await expect(tom.getByLabel('April 2027')).toHaveValue('750.00');
  await tom.getByRole('button', { name: 'Save the budget' }).click();
  await said(tom, 'Budget saved.');
  await tom.goto('/budgets?year=2028');
  await tom.getByRole('button', { name: 'Send it for approval' }).click();
  await said(tom, 'Sent for approval.');
  await daniel.goto('/work');
  await daniel.getByRole('link', { name: /Approve the 2027\/28 budget/ }).click();
  await daniel.getByRole('button', { name: 'Approve the budget' }).click();
  await said(daniel, 'Budget approved.');
});

test('a scenario shows what a change would do to the year', async () => {
  await tom.goto('/budgets/scenarios');
  await tom.getByRole('button', { name: 'Try a new scenario' }).click();
  await tom.locator('[name=name]').first().fill('Rent goes up in February');
  const change = tom.locator('fieldset.line').first(), [what, , unit, from] = [0, 1, 2, 3].map((i) => change.locator('select').nth(i));
  await what.selectOption({ label: '7000 Rent' }); await change.locator('input').fill('1,000'); await unit.selectOption('amount'); await from.selectOption({ label: 'Feb' });
  await tom.getByRole('button', { name: 'Save and see the result' }).first().click();
  await tom.waitForURL(/scenarios\?s=/);
  await expect(tom.getByRole('heading', { name: 'Rent goes up in February' })).toBeVisible();
  await expect(tom.locator('.sect-lead', { hasText: 'worse than the plan' })).toContainText('£2,000');
});

test('a contract decision leads to notice being given', async () => {
  await daniel.goto('/contracts');
  await daniel.getByRole('link', { name: 'Office and workshop cleaning' }).first().click();
  await daniel.getByLabel('Ask for better terms first').check();
  await daniel.getByLabel('Why').fill('Two other cleaners quoted less');
  await daniel.getByRole('button', { name: 'Record the decision' }).click();
  await said(daniel, 'Decision recorded.');
  await daniel.getByLabel('How the supplier was told').fill('Emailed their account manager today');
  await daniel.getByRole('button', { name: 'This has been done' }).click();
  await said(daniel, 'Recorded.');
});

test('a machine from an invoice joins the asset register', async () => {
  await tom.goto('/assets');
  await tom.getByRole('link', { name: 'Add it now' }).click();
  await expect(tom.getByLabel('Cost, before VAT')).toHaveValue('6,400.00');
  await tom.getByLabel('Useful life (years)').fill('8');
  await tom.getByLabel('Where it is').fill('Workshop');
  await tom.getByRole('button', { name: 'Add to the register' }).click();
  await tom.waitForURL(/assets\/[0-9a-f-]{36}/);
  await expect(tom.locator('.lead')).toContainText('It loses £66.67 a month');
});
