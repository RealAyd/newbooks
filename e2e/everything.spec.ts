import { expect, test, type Page } from '@playwright/test';
import { as } from './people';

// Every page that anybody can reach from the sidebar, and every report, opens for real. Figures are checked elsewhere:
// this finds the page that works out its answer and then fails to draw it.
const opens = async (p: Page, path: string) => {
  const r = await p.goto(path); expect.soft(r!.status(), path).toBe(200);
  await expect.soft(p.locator('h1').first(), path).toBeVisible(); expect.soft(new URL(p.url()).pathname, path).not.toMatch(/not-allowed|login/);
};
const paths = (p: Page, within: string) => p.locator(`${within} a[href^="/"]`).evaluateAll((as) => [...new Set(as.map((a) => a.getAttribute('href')!))].filter((h) => !h.startsWith('/api/')));

const EVERYONE = ['Priya Nair', 'Tom Ashworth', 'Grace Okafor', 'Daniel Reeve', 'Helen Calder', 'Marcus Lee', 'Aisha Rahman', 'Sam Whitlock', 'Rowan Pike', 'Jo Lindqvist', 'Naomi Field', 'Kwame Boateng', 'Dr Ruth Adeyemi', 'Owen Hart', 'Martha Hollin'];
for (const name of EVERYONE) test(`${name} can open everything in the sidebar`, async ({ browser }) => {
  const p = await as(browser, name), all = await paths(p, 'nav'); expect(all.length).toBeGreaterThan(name === 'Jo Lindqvist' ? 0 : 2);
  for (const path of all) await opens(p, path);
});

for (const [name, least] of [['Grace Okafor', 45], ['Naomi Field', 45], ['Martha Hollin', 40]] as const) test(`every report opens for ${name}`, async ({ browser }) => {
  test.setTimeout(120_000);
  const p = await as(browser, name); await p.goto('/reports');
  const all = (await paths(p, 'main')).filter((h) => /^\/reports\/[a-z-]+$/.test(h)); expect(all.length).toBeGreaterThanOrEqual(least);
  for (const path of all) {
    await opens(p, path);
    // Some need to be told whose record to show. The first in the list will do.
    if (await p.locator('main .empty').filter({ hasText: 'to see this report' }).count()) {
      const pick = p.locator('main form select').first(); await pick.selectOption({ index: 1 }); const v = await pick.inputValue(), key = await pick.getAttribute('name');
      await opens(p, `${path}?${key}=${v}`); await expect.soft(p.locator('main .empty').filter({ hasText: 'to see this report' }), path).toHaveCount(0);
    }
    expect.soft(await p.locator('main table, main .empty').count(), `${path} shows a table or says why not`).toBeGreaterThan(0);
  }
});
