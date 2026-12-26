import { expect, test, type Page } from '@playwright/test';
import { as, said } from './people';

// Short jobs that belong to no longer story, each done by the person who would do it.
// Every file here can run on the same data, so no two of them change the same record.
test.describe('whoever looks after a contract', () => {
  test.describe.configure({ mode: 'serial' });
  let marcus: Page, tom: Page, contract = '';
  test.beforeAll(async ({ browser }) => { [marcus, tom] = await Promise.all(['Marcus Lee', 'Tom Ashworth'].map((n) => as(browser, n))); });

  test('opens it from their own work, outside finance', async () => {
    await expect(marcus.getByRole('table', { name: 'Contracts you look after' })).toContainText('Design software, 40 licences');
    await marcus.getByRole('link', { name: /Decide on Design software/ }).click();
    await expect(marcus.getByRole('heading', { level: 1 })).toHaveText('Design software, 40 licences'); contract = new URL(marcus.url()).pathname;
    await marcus.goto('/contracts'); expect(new URL(marcus.url()).pathname).toBe('/not-allowed');
  });
  test('counts the licences, decides, and says the supplier has been told', async () => {
    await marcus.goto(contract); await expect(marcus.locator('main')).toContainText('26 of 40 are in use');
    await marcus.getByRole('button', { name: 'Update how many are in use' }).click(); await marcus.getByLabel('Licences in use today').fill('24'); await marcus.getByRole('button', { name: 'Record the count' }).click(); await said(marcus, 'Licence count recorded.');
    await expect(marcus.locator('main')).toContainText('The other 16 cost £4,608.00 a year.');
    await marcus.getByLabel('Ask for better terms first').check(); await marcus.getByLabel('Why', { exact: true }).fill('Sixteen licences are not used'); await marcus.getByRole('button', { name: 'Record the decision' }).click(); await said(marcus, 'Decision recorded.');
    await marcus.getByLabel('How the supplier was told').fill('Emailed their account manager'); await marcus.getByRole('button', { name: 'This has been done' }).click(); await said(marcus, 'Nobody will be reminded again.');
    await marcus.goto('/'); await expect(marcus.locator('main')).not.toContainText('Open negotiations on Design software');
  });
  test('and finance sees who decided', async () => {
    await tom.goto(contract); await expect(tom.locator('main')).toContainText('Marcus Lee decided to renegotiate: Sixteen licences are not used'); await expect(tom.getByRole('button', { name: 'Edit this contract' })).toBeVisible();
    await tom.goto('/contracts'); await expect(tom.getByRole('row', { name: /Design software, 40 licences/ })).toContainText('Renegotiate');
  });
});

test('money that came some other way is recorded from the invoice it pays', async ({ browser }) => {
  const priya = await as(browser, 'Priya Nair'); await priya.goto('/receivables');
  await priya.getByLabel('Find by customer, number or what was sold').fill('marlowe'); await priya.getByRole('button', { name: 'Find', exact: true }).click(); await priya.getByRole('row', { name: /2,340\.00/ }).getByRole('link').first().click();
  await expect(priya.locator('.doc-head')).toContainText('£2,340.00'); await priya.getByRole('button', { name: 'Record money received' }).click();
  await expect(priya.getByLabel('Amount')).toHaveValue('2,340.00'); await priya.getByLabel('Amount').fill('1,500'); await priya.getByRole('button', { name: 'Record it' }).click(); await said(priya, /REC-\d+/);
  await expect(priya.locator('.doc-head')).toContainText('£840.00 is still owed.');
});

test('an account can be read for one department, and the total follows', async ({ browser }) => {
  const tom = await as(browser, 'Tom Ashworth'), closing = async () => (await tom.locator('.lead').innerText()).match(/£[\d,.]+/)![0];
  await tom.goto('/ledger'); await tom.getByRole('link', { name: /6000|Salaries/ }).first().click(); await expect(tom.getByRole('heading', { level: 1 })).toHaveText('6000 Salaries'); const all = await closing();
  await tom.locator('main').getByLabel('Department').selectOption({ label: 'Projects' }); await tom.waitForURL(/department=/); await expect(tom.locator('.lead')).toContainText('for Projects');
  expect(await closing()).not.toBe(all); expect(await tom.locator('main tbody .sub', { hasText: /Design studio|Operations/ }).count()).toBe(0);
});

test('a fund\'s purpose is corrected, and the statement shows it', async ({ browser }) => {
  const kwame = await as(browser, 'Kwame Boateng'); await kwame.goto('/education'); await kwame.getByRole('link', { name: 'Pupil premium' }).click();
  await kwame.getByRole('button', { name: 'Change this fund' }).click(); await kwame.getByLabel('What it is for').fill(''); await kwame.getByRole('button', { name: 'Save changes' }).click(); await expect(kwame.locator('.note.bad')).toContainText('what');
  await kwame.getByLabel('What it is for').fill('Raising what disadvantaged pupils achieve'); await kwame.getByRole('button', { name: 'Save changes' }).click(); await said(kwame, 'Fund changed.');
  await kwame.goto('/education'); await expect(kwame.getByRole('row', { name: /Pupil premium/ })).toContainText('Raising what disadvantaged pupils achieve');
});

test('every link on every person\'s home and work list opens', async ({ browser }) => {
  test.setTimeout(240_000);
  for (const name of ['Ben Carter', 'Imran Sadiq', 'Aisha Rahman', 'Helen Calder', 'Sam Whitlock', 'Rowan Pike', 'Dr Ruth Adeyemi', 'Owen Hart']) {
    const p = await as(browser, name), seen = new Set<string>();
    for (const from of ['/', '/work']) {
      await p.goto(from);
      for (const href of await p.locator('main a[href^="/"]').evaluateAll((l) => [...new Set(l.map((a) => a.getAttribute('href')!))])) { if (seen.has(href) || href.startsWith('/api')) continue; seen.add(href); const r = await p.goto(href); expect([name, href, new URL(p.url()).pathname === '/not-allowed', r!.status()]).toEqual([name, href, false, 200]); }
    }
    expect(seen.size, name).toBeGreaterThan(1); await p.context().close();
  }
});
