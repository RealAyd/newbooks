import { connect } from 'node:net';
import { expect, type Page, test } from '@playwright/test';
import { as, said } from './people';

/** The start of a large upload from somebody who hasn't signed in, and the first line of the answer. The rest is never sent, so only a server that decides early can answer. */
const begin = (base: string, path: string): Promise<string> => new Promise((done, fail) => {
  const at = new URL(base), s = connect(Number(at.port) || 80, at.hostname), late = setTimeout(() => { s.destroy(); fail(new Error('No answer in ten seconds')); }, 10_000);
  let text = '';
  s.on('error', fail);
  s.on('data', (b) => { text += b; if (text.includes('\r\n')) { clearTimeout(late); s.destroy(); done(text.split('\r\n')[0]!); } });
  s.write(`POST ${path} HTTP/1.1\r\nHost: ${at.host}\r\nContent-Type: multipart/form-data; boundary=x\r\nContent-Length: 46000000\r\n\r\n`);
  s.write(Buffer.alloc(100_000, 'x'));
});

test.describe('whoever isn\'t signed in', () => {
  for (const how of ['has been signed out here', 'has been signed out somewhere else']) test(`keeps what they typed when a form goes in after they ${how.replace('has been', 'were')}`, async ({ browser }) => {
    const priya = await as(browser, 'Priya Nair'), name = priya.getByLabel('Name', { exact: true }), web = priya.context(), typed = `Typed before being ${how.slice(16)}`;
    await priya.goto('/receivables/customers/new'); await name.fill(typed);
    const held = (await web.cookies()).find((c) => c.name === 'newbooks')!;
    await (how.endsWith('here') ? web.clearCookies({ name: 'newbooks' }) : web.addCookies([{ ...held, value: 'ended-long-ago' }]));
    await priya.getByRole('button', { name: 'Add the customer' }).click();
    await expect(priya.locator('.note.bad')).toContainText('You have been signed out, so nothing was saved. Sign in again in another tab, then send this again.'); await expect(name).toHaveValue(typed);
    // Doing as it says works, without typing anything again.
    await web.addCookies([held]); await priya.getByRole('button', { name: 'Add the customer' }).click(); await said(priya, 'Customer added.'); await expect(priya.getByRole('heading', { level: 1 })).toHaveText(typed);
  });
  test('can\'t make NewBooks take in a large file', async ({ baseURL }) => { for (const path of ['/documents', '/login', '/api/ask']) expect(await begin(baseURL!, path), path).toMatch(/^HTTP\/1\.1 401 /); });
  test('is never led to another site by a link to the sign-in page', async ({ browser, baseURL }) => {
    const p = await (await browser.newContext()).newPage(); await p.goto(`/login?next=${encodeURIComponent('/\t/evil.example/x')}`); await p.getByRole('button', { name: 'Priya Nair' }).first().click();
    await p.waitForURL((u) => u.pathname !== '/login'); expect(p.url()).toBe(new URL('/', baseURL).href);
    await p.context().clearCookies({ name: 'newbooks' }); await p.goto('/payables?view=held'); await p.waitForURL(/\/login\?next=/); await p.getByRole('button', { name: 'Priya Nair' }).first().click(); await p.waitForURL((u) => u.pathname === '/payables');
  });
  test('can\'t keep somebody else out by guessing their password', async ({ browser }) => {
    const email = `rowan.${Date.now()}@hale.example`, mine = 'a password that Rowan chose', [rowan, stranger] = await Promise.all([0, 1].map(async () => (await browser.newContext()).newPage())) as [Page, Page];
    await rowan.goto('/signup'); await rowan.getByLabel('Your name').fill('Rowan Hale'); await rowan.getByLabel('Email').fill(email); await rowan.getByLabel('Password', { exact: true }).fill(mine); await rowan.getByLabel('Name of the organisation').fill('Hale Bindery'); await rowan.getByRole('button', { name: 'Set up the organisation' }).click();
    await rowan.waitForURL((u) => u.pathname === '/'); await rowan.getByRole('button', { name: 'Sign out' }).click(); await rowan.waitForURL(/login/);
    const signIn = async (p: Page, password: string): Promise<void> => { await p.goto('/login'); await p.getByLabel('Email').fill(email); await p.getByLabel('Password', { exact: true }).fill(password); await p.getByRole('button', { name: 'Sign in', exact: true }).click(); };
    for (let i = 0; i < 6; i++) { await signIn(stranger, `a guess, number ${i}`); await expect(stranger.locator('.note.bad')).toContainText('don\'t match'); }
    // Even the right password is turned away from the stranger's browser now, and the one Rowan always uses is let in.
    await signIn(stranger, mine); await expect(stranger.locator('.note.bad')).toContainText('don\'t match'); await signIn(rowan, mine); await rowan.waitForURL((u) => u.pathname === '/');
  });
});

test.describe('every page', () => {
  test('runs nothing that somebody has managed to put into it', async ({ browser }) => {
    // The page arrives with a script and an event of somebody else's in it, as it would if a name typed by a supplier were ever shown without care.
    const tried = async (page: Page): Promise<unknown> => {
      await page.route('**/payables', async (r) => { const response = await r.fetch(); await r.fulfill({ response, body: (await response.text()).replace('</body>', '<script>self.ran = ["script"]</script><img src="data:," onerror="self.ran = [...(self.ran ?? []), \'event\']"></body>') }); });
      await page.goto('/payables'); await expect(page.getByRole('heading', { level: 1 })).toHaveText('Invoices'); await expect(page.locator('img[onerror]')).toHaveCount(1); await page.waitForTimeout(500); return page.evaluate('self.ran ?? []');
    };
    expect(await tried(await as(browser, 'Priya Nair'))).toEqual([]);
    // The same two do run in a browser that is told to take no notice of the page's rules, so this would show a page without them.
    const open = await (await browser.newContext({ bypassCSP: true })).newPage(); await open.goto('/login'); await open.getByRole('button', { name: 'Priya Nair' }).first().click(); await open.waitForURL((u) => u.pathname !== '/login'); expect(await tried(open)).toEqual(['script', 'event']);
  });
  test('shows what it usually does when its address makes no sense', async ({ browser }) => {
    const [grace, jo] = await Promise.all([as(browser, 'Grace Okafor'), as(browser, 'Jo Lindqvist')]) as [Page, Page];
    for (const [p, path] of [[grace, '/payables?view=constructor'], [grace, '/documents?q=paper&n=25.5'], [grace, '/documents?q=a%00b'], [grace, '/reports/department-costs?department=__proto__&from=2026-13-45'], [grace, '/work?view=%E0%A4%A'], [jo, '/portal?n=-3.5']] as const) {
      const r = await p.goto(path); expect(r!.status(), path).toBe(200); await expect(p.getByRole('heading', { level: 1 }), path).not.toContainText('went wrong');
    }
    for (const path of ['/api/reports/department-costs?format=csv&department=constructor&q=%00', '/api/reports/constructor?format=csv', '/api/report-sets/__proto__']) expect((await grace.request.get(path)).status(), path).toBeLessThan(500);
    // A link that was cut off in the middle of a letter goes nowhere, and says so.
    for (const path of ['/payables/%E0%A4', '/reports/%']) { expect((await grace.goto(path))!.status(), path).toBe(404); await expect(grace.getByRole('heading', { level: 1 }), path).toContainText('isn\'t here'); }
    expect((await grace.request.get('/api/reports/%E0%A4?format=csv')).status()).toBe(400);
    // Only NewBooks says where the practice copies of other services lead back to.
    expect((await grace.goto(`/connect/practice?service=bank_feed&redirect_uri=${encodeURIComponent('https://evil.example/')}`))!.status()).toBe(404);
  });
  test('leaves the cursor where somebody is typing, however slowly it draws', async ({ browser }) => {
    const priya = await as(browser, 'Priya Nair');
    await priya.addInitScript(() => { const draw = window.requestAnimationFrame.bind(window); window.requestAnimationFrame = (f) => window.setTimeout(() => draw(f), 60); });
    await priya.goto('/receivables/new');
    for (let i = 1; i <= 6; i++) {
      await priya.getByRole('button', { name: 'Add a line' }).click(); const line = priya.locator('fieldset.line').nth(i), quantity = line.getByLabel('Quantity');
      await quantity.focus(); await quantity.press('ControlOrMeta+a'); await priya.keyboard.type('1234', { delay: 30 }); await expect(quantity).toHaveValue('1234'); await expect(line.getByLabel('What it is')).toHaveValue('');
    }
    // Whoever uses the keyboard starts in the new line.
    await priya.getByRole('button', { name: 'Add a line' }).click(); await expect(priya.locator('fieldset.line').nth(7).getByLabel('What it is')).toBeFocused();
  });
});
