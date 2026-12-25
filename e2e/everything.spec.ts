import { expect, test, type Page } from '@playwright/test';
import { as } from './people';

// Every page that anybody can reach from the sidebar, and every report, opens for real. Figures are checked elsewhere:
// this finds the page that works out its answer and then fails to draw it.
const opens = async (p: Page, path: string) => {
  const r = await p.goto(path); expect.soft(r!.status(), path).toBe(200);
  await expect.soft(p.locator('h1').first(), path).toBeVisible(); expect.soft(new URL(p.url()).pathname, path).not.toMatch(/not-allowed|login/);
};
/**
 * How far anything reaches past the edge of the paper it would be printed on. Wide reports print sideways.
 * Computers draw the same letters slightly wider or narrower, so this allows for text 2% of its size further apart.
 */
async function pastTheEdge(p: Page): Promise<number> {
  await p.emulateMedia({ media: 'print' }); await p.setViewportSize(await p.locator('.report.many').count() ? { width: 1039, height: 710 } : { width: 688, height: 1016 });
  const wider = await p.addStyleTag({ content: '* { letter-spacing: .02em !important; }' });
  const over = await p.locator('main').evaluate((m) => Math.max(0, ...[...m.querySelectorAll('*')].filter((e) => e.checkVisibility() && e.getBoundingClientRect().width > 1).map((e) => Math.round(e.getBoundingClientRect().right - document.documentElement.clientWidth))));
  await wider.evaluate((e) => (e as Element).remove()); await p.emulateMedia({ media: null }); await p.setViewportSize({ width: 1280, height: 720 }); return over;
}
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
    expect.soft(await pastTheEdge(p), `${path} fits on paper`).toBeLessThanOrEqual(1);
  }
});

test('the management accounts and an invoice print whole, without buttons', async ({ browser }) => {
  const p = await as(browser, 'Daniel Reeve'); await p.goto('/payables');
  const bill = await p.locator('main table a[href^="/payables/"]').first().getAttribute('href');
  for (const path of ['/pack', bill!, '/budgets', '/banking/forecast', '/tax/corporation']) {
    await p.goto(path); await p.waitForLoadState('networkidle'); expect.soft(await pastTheEdge(p), `${path} fits on paper`).toBeLessThanOrEqual(1);
    await p.emulateMedia({ media: 'print' }); for (const b of await p.locator('main :is(button, input, select, textarea, .btn)').all()) await expect.soft(b, path).toBeHidden(); await p.emulateMedia({ media: null });
  }
  const trust = await as(browser, 'Naomi Field'); await trust.goto('/budgets'); await trust.waitForLoadState('networkidle'); expect.soft(await pastTheEdge(trust), 'the trust\'s budgets fit on paper').toBeLessThanOrEqual(1);
});

test('a page that isn\'t there says so, inside the books and outside them', async ({ browser }) => {
  const p = await as(browser, 'Grace Okafor');
  for (const path of ['/payables/00000000-0000-4000-8000-000000000000', '/reports/nothing-like-this', '/nothing-like-this']) {
    await p.goto(path); await expect.soft(p.getByRole('heading', { name: 'That page or record isn\'t here' }), path).toBeVisible(); await expect.soft(p.getByRole('main'), `${path} has one main part`).toHaveCount(1);
  }
});
