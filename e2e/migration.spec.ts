import { expect, test, type Page } from '@playwright/test';
import { as, said } from './people';

/** Moving a bakery's books in: one bill is missing, the checks find it, and the figures are tried out before anything is final. */
test.describe.configure({ mode: 'serial' });
const csv = (name: string, rows: string[]) => ({ name, mimeType: 'text/csv', buffer: Buffer.from(rows.join('\r\n')) });
const bills = ['Supplier,Reference,Date,Due date,Amount,Type', 'Millstone Flour Ltd,MF-9917,12/11/2026,12/12/2026,3120.00,invoice', 'Dale Dairy Ltd,DD4471,21/11/2026,05/12/2026,1754.20,invoice'];
let martha: Page, move: string;
test.beforeAll(async ({ browser }) => { martha = await as(browser, 'Martha Hollin'); });

test('the checks say exactly what is missing', async () => {
  await martha.goto('/migration');
  await martha.getByRole('link', { name: 'Move from ShopLedger' }).click();
  await expect(martha.getByText('One thing needs putting right').first()).toBeVisible();
  await expect(martha.getByText('a difference of £612.00')).toBeVisible();
  await expect(martha.getByRole('button', { name: 'Load the opening balances' })).toHaveCount(0);
  move = new URL(martha.url()).pathname;
});
test('adding the missing bill puts it right, and the file is recognised from its columns', async () => {
  await martha.getByLabel('Files from the old system').setInputFiles([csv('Unpaid bills.csv', [...bills, 'Corner Packaging Ltd,CP-204,24/11/2026,24/12/2026,612.00,invoice']), csv('notes.csv', ['Thing,Colour', 'Oven,Red'])]);
  await expect(martha.getByText('Unpaid supplier items, 3 rows.')).toBeVisible();
  await expect(martha.getByText('NewBooks couldn\'t tell what this holds')).toBeVisible();
  await expect(martha.getByText('a difference of £612.00')).toHaveCount(0);
  await expect(martha.getByText('Something has changed since the last rehearsal')).toBeVisible();
});
test('a rehearsal compares every account and keeps nothing', async () => {
  await martha.getByRole('button', { name: /Rehearse/ }).click();
  await said(martha, 'Every check passed. Nothing was kept');
  await expect(martha.getByText('Every check passed, so the balances can be loaded.')).toBeVisible();
  await expect(martha.getByText('14 accounts, none different')).toBeVisible();
  const [file] = await Promise.all([martha.waitForEvent('download'), martha.getByRole('link', { name: 'Download the rehearsal' }).click()]);
  expect(file.suggestedFilename()).toBe('Move from ShopLedger 2026-11-30.xlsx');
  await martha.goto('/payables?view=all'); await expect(martha.getByText('MF-9917')).toHaveCount(0);
});
test('a trial copy holds the same figures, and is told apart from the real books', async () => {
  await martha.goto(move);
  await martha.getByRole('button', { name: 'Open a trial copy' }).click();
  await martha.waitForURL('**/');
  await expect(martha.getByText('Trial copy. No email leaves it.')).toBeVisible();
  await martha.goto('/payables?view=all'); await expect(martha.getByRole('row', { name: /CP-204/ })).toContainText('612.00');
  await martha.locator('select[name=org]').selectOption({ label: 'Hollin Bakery Ltd' });
  await expect(martha.getByText('Trial copy. No email leaves it.')).toHaveCount(0);
});
test('the balances are loaded for good, and old papers find their invoice', async () => {
  await martha.goto(move);
  martha.once('dialog', (d) => d.accept());
  await martha.getByRole('button', { name: 'Load the opening balances' }).click();
  await said(martha, 'Loaded. All 14 accounts match the old system to the penny.');
  await expect(martha.getByRole('row', { name: /Unpaid supplier items/ })).toContainText('5,486.20');
  await martha.getByLabel('Documents from the old system').setInputFiles([csv('CP-204 delivery.csv', ['Item,Qty', 'Cake boxes,400']), csv('holiday rota.csv', ['Name,Week', 'Someone,32'])]);
  await expect(martha.getByText('Linked to the item it belongs to.')).toBeVisible();
  await expect(martha.getByText('no open item\'s reference was found in it')).toBeVisible();
});
