import { expect, test, type Page } from '@playwright/test';
import { as, said } from './people';
import { unzip } from '../tests/unzip';

// What auditors, trustees and directors rely on: evidence, restricted money, tax, the monthly pack and straight answers.
const href = async (p: Page, name: string | RegExp) => (await p.getByRole('link', { name }).first().getAttribute('href'))!;
const files = async (p: Page, path: string) => { const r = await p.request.get(path); expect(r.status(), path).toBe(200); return unzip(Buffer.from(await r.body())); };
const inside = (all: Map<string, Buffer>, part: RegExp) => [...all].filter(([n]) => part.test(n)).map(([, b]) => b.toString('utf8')).join('\n');

test.describe('an audit', () => {
  test.describe.configure({ mode: 'serial' });
  let sam: Page, grace: Page, about = '', url = '';
  test.beforeAll(async ({ browser }) => { [sam, grace] = await Promise.all(['Sam Whitlock', 'Grace Okafor'].map((n) => as(browser, n))); });
  test('chooses a sample, takes the evidence away and asks about one item', async () => {
    await sam.goto('/audit/samples?by=random&size=5&seed=11&of=purchases'); await expect(sam.locator('main tbody tr')).toHaveCount(5);
    const zip = await files(sam, await href(sam, /Download the evidence for all 5/)); expect([...zip.keys()].filter((n) => /Records\.csv$/.test(n))).toHaveLength(5);
    await sam.getByRole('link', { name: 'Ask about this' }).first().click(); about = await sam.getByLabel('The record it is about').inputValue();
    await sam.getByLabel('Anything else finance should know').fill('Who agreed the price?'); await sam.getByRole('button', { name: 'Send the request' }).click(); await said(sam, 'The evidence has already been gathered');
    url = new URL(sam.url()).pathname; await expect(sam.getByText('Finance is checking the evidence.')).toBeVisible(); await expect(sam.getByRole('button', { name: 'Send to the auditors' })).toHaveCount(0);
  });
  test('finance checks the drafted answer, sends it, and is asked for more', async () => {
    await grace.goto('/audit'); await grace.locator(`main a[href="${url}"]`).first().click(); await grace.waitForURL(`**${url}`);
    const box = grace.getByLabel('Answer'); expect((await box.inputValue()).length).toBeGreaterThan(80); await box.fill(`${await box.inputValue()}\n\nThe price was agreed on the order.`);
    await grace.getByRole('button', { name: 'Send to the auditors' }).click(); await said(grace, 'Answer sent to the auditor.');
    await sam.reload(); await expect(sam.locator('.letter')).toContainText('The price was agreed on the order.');
    await sam.getByRole('button', { name: 'Something is missing' }).click(); await sam.getByLabel('What is still missing').fill('The signed quote'); await sam.getByRole('button', { name: 'Send it back to finance' }).click(); await said(sam, 'Sent back to finance');
    await grace.goto('/work'); await expect(grace.getByRole('main')).toContainText('The signed quote');
  });
  test('a file is added, and the auditor closes the request', async () => {
    await grace.goto(url); await grace.getByRole('button', { name: 'Add a file' }).click(); await grace.getByLabel('Files').setInputFiles({ name: 'Signed quote.txt', mimeType: 'text/plain', buffer: Buffer.from('Quote accepted and signed.') }); await grace.getByRole('button', { name: 'Add to this record' }).click();
    await expect(grace.getByRole('link', { name: /Signed quote/ })).toBeVisible(); await grace.getByLabel('Answer').fill('The signed quote is attached.'); await grace.getByRole('button', { name: 'Send to the auditors' }).click(); await said(grace, 'Answer sent to the auditor.');
    await sam.reload(); await sam.getByRole('button', { name: 'Yes, close the request' }).click(); await said(sam, 'Request closed.'); await expect(sam.locator('.lead')).toContainText('Closed');
  });
  test('the auditor can look at everything and change nothing', async () => {
    for (const path of ['/payables/add', '/ledger/journals/new', '/receivables/new', '/settings']) { await sam.goto(path); expect(new URL(sam.url()).pathname, path).toBe('/not-allowed'); }
    await sam.goto('/payables'); await sam.locator('main tbody a').first().click(); await expect(sam.locator('.doc-head')).toBeVisible(); await expect(sam.locator('main form button')).toHaveCount(0);
  });
});

test.describe('a school trust', () => {
  test.describe.configure({ mode: 'serial' });
  let kwame: Page, naomi: Page, url = '';
  test.beforeAll(async ({ browser }) => { [kwame, naomi] = await Promise.all(['Kwame Boateng', 'Naomi Field'].map((n) => as(browser, n))); });
  test('a bursary starts from what the student has to pay', async () => {
    await kwame.goto('/education/bursaries/new'); await kwame.getByLabel('Student reference').fill('ST-7714'); await kwame.getByLabel('Kind of bursary').selectOption('discretionary');
    await kwame.getByLabel('Cost', { exact: true }).fill('Bus pass'); await kwame.getByLabel('Amount', { exact: true }).fill('180'); await kwame.getByRole('button', { name: 'Add another cost' }).click();
    await kwame.locator('.amount-row').nth(1).getByLabel('Cost').fill('Lab coat and goggles'); await kwame.locator('.amount-row').nth(1).getByLabel('Amount').fill('42.50'); await expect(kwame.getByText('Assessed need: £222.50')).toBeVisible();
    await kwame.getByLabel('How the need was assessed').fill('Saw the household income letter and the bus company quote.'); await kwame.locator('[name=files]').setInputFiles({ name: 'Bus quote.txt', mimeType: 'text/plain', buffer: Buffer.from('Annual pass 180.00') });
    await kwame.getByLabel('Award', { exact: true }).fill('300'); await kwame.getByRole('button', { name: 'Send for approval' }).click(); await expect(kwame.locator('form .note.bad')).toContainText('more than the assessed need of £222.50');
    await expect(kwame.getByLabel('Student reference')).toHaveValue('ST-7714');
    await kwame.getByLabel('Award', { exact: true }).fill('222.50'); await kwame.getByRole('button', { name: 'Send for approval' }).click(); await said(kwame, 'Someone else now needs to approve the award.');
    url = new URL(kwame.url()).pathname; await expect(kwame.getByRole('link', { name: /Bus quote/ })).toBeVisible(); await expect(kwame.getByRole('button', { name: 'Approve the award' })).toHaveCount(0);
  });
  test('somebody else approves it, and the fund pays', async () => {
    await naomi.goto(url); await naomi.getByRole('button', { name: 'Approve the award' }).click(); await said(naomi, 'Award approved.'); await expect(naomi.locator('.lead')).toContainText('Approved');
    await naomi.getByRole('link', { name: /bursary/i }).last().click(); await expect(naomi.locator('main')).toContainText('222.50');
  });
  test('a restricted fund has to say what it is for', async () => {
    await kwame.goto('/education'); await kwame.getByRole('button', { name: 'Add a fund' }).click(); await kwame.getByLabel('Code').fill('LIB'); await kwame.getByLabel('Name').fill('Library gift'); await kwame.getByRole('button', { name: 'Add the fund' }).click();
    await expect(kwame.locator('form .note.bad')).toContainText('Say what a restricted fund may be spent on.'); await kwame.getByLabel('What it is for').fill('Books for the new library'); await kwame.getByRole('button', { name: 'Add the fund' }).click(); await said(kwame, 'Fund added.'); await expect(kwame.getByRole('row', { name: /Library gift/ })).toContainText('Restricted');
  });
  test('the VAT return is finalised once its figures agree with the ledger', async () => {
    await naomi.goto('/tax/vat'); await expect(naomi.locator('.note.good')).toContainText('agree with the VAT accounts'); const due = (await naomi.locator('.lead').innerText()).match(/£[\d,.]+ to (pay|reclaim)/)![0];
    naomi.once('dialog', (d) => d.accept()); await naomi.getByRole('button', { name: 'Finalise this return' }).click(); await said(naomi, 'Making Tax Digital software'); await expect(naomi.locator('.lead')).toContainText(due); await expect(naomi.locator('.lead')).toContainText('Finalised by Naomi Field');
    await naomi.goto('/tax/vat'); await expect(naomi.getByRole('button', { name: 'Finalise this return' })).toHaveCount(0); await expect(naomi.getByRole('table', { name: 'Finalised returns' })).toContainText(due);
  });
  test('nothing is connected to HMRC unless somebody agrees to it', async () => {
    await naomi.getByRole('button', { name: 'Connect to HMRC' }).click(); await expect(naomi.getByRole('heading', { level: 1 })).toHaveText('HMRC would ask you here'); await expect(naomi.locator('main')).toContainText('Nothing leaves');
    await naomi.getByRole('button', { name: 'Don\'t agree' }).click(); await naomi.waitForURL(/settings\/connections/); await said(naomi, 'You didn\'t agree on HMRC\'s page, so nothing has been connected.');
    await naomi.getByRole('button', { name: 'Connect to HMRC' }).click(); await naomi.getByRole('button', { name: 'Agree', exact: true }).click(); await naomi.waitForURL(/tax\/vat/); await said(naomi, 'Connected to HMRC for VAT');
    // The dates come by themselves, and one of them is the return that was just finished.
    await expect(naomi.locator('.facts > div', { hasText: 'Due by' })).toContainText('7 Jan 2027');
  });
  test('the finished return goes to HMRC once somebody has declared that it is right', async () => {
    await naomi.getByRole('table', { name: 'Finalised returns' }).getByRole('link').first().click(); await naomi.waitForURL(/return=/); await expect(naomi.locator('main')).toContainText('When you submit this VAT information you are making a legal declaration');
    await naomi.getByRole('checkbox').check(); await naomi.getByRole('button', { name: 'Send it to the practice copy of HMRC' }).click(); await said(naomi, 'HMRC has accepted the return.');
    await expect(naomi.locator('main')).toContainText('Accepted by the practice copy of HMRC'); await expect(naomi.locator('.facts > div', { hasText: 'Receipt' })).toContainText(/[0-9a-f-]{36}/); await expect(naomi.locator('main')).toContainText('HMRC will pay it into your bank account.'); await expect(naomi.getByRole('button', { name: /^Send it to/ })).toHaveCount(0);
    await naomi.goto('/tax/vat'); await expect(naomi.getByRole('table', { name: 'Finalised returns' })).toContainText('Accepted');
    await naomi.goto('/settings/connections'); await expect(naomi.locator('main')).toContainText('Connected to the practice copy'); await expect(naomi.getByRole('table', { name: 'Calls to other services' })).toContainText('sending a VAT return');
    naomi.once('dialog', (d) => d.accept()); await naomi.getByRole('button', { name: 'Disconnect' }).click(); await said(naomi, 'NewBooks has forgotten the keys'); await expect(naomi.getByRole('button', { name: 'Connect to HMRC' })).toBeVisible();
  });
});

test.describe('a company', () => {
  test.describe.configure({ mode: 'serial' });
  let tom: Page, grace: Page;
  test.beforeAll(async ({ browser }) => { [tom, grace] = await Promise.all(['Tom Ashworth', 'Grace Okafor'].map((n) => as(browser, n))); });
  test('the corporation tax estimate follows what only the company knows', async () => {
    await tom.goto('/tax/corporation'); const before = await tom.locator('.lead').innerText(); await tom.getByRole('button', { name: 'Change these' }).click();
    await tom.getByLabel('What it is for').fill('Fines and penalties'); await tom.getByLabel('Amount', { exact: true }).fill('1,000'); await tom.getByLabel('Associated companies').fill('1'); await tom.getByRole('button', { name: 'Update the estimate' }).click(); await said(tom, 'Estimate updated.');
    await tom.reload(); await expect(tom.locator('.steps')).toContainText('Fines and penalties'); expect(await tom.locator('.lead').innerText()).not.toBe(before); await expect(tom.getByRole('button', { name: /^Post £/ })).toHaveCount(0);
  });
  test('a note on the pack goes into the presentation and the workbook', async () => {
    await tom.goto('/pack'); await tom.waitForURL(/\/pack\/.+/); const part = tom.locator('.pack-part').first(); await part.getByRole('button', { name: /Add a note|Edit this note/ }).click();
    await part.getByRole('textbox').fill('The two late projects are now on site & billing.'); await part.getByRole('button', { name: 'Save the note' }).click(); await said(tom, 'Note saved.'); await expect(part.locator('blockquote')).toContainText('on site & billing');
    const pptx = await href(tom, 'Download the presentation'); expect(inside(await files(tom, pptx), /slides\/slide\d+\.xml$/)).toContain('on site &amp; billing'); expect(inside(await files(tom, pptx.replace('pptx', 'xlsx')), /\.xml$/)).toContain('on site &amp; billing');
  });
  test('a question gets an answer with the records behind it', async () => {
    await grace.goto('/ask'); await grace.getByLabel('Your question').fill('Which invoices are outstanding because someone hasn\'t completed a GRN?'); await grace.getByRole('button', { name: 'Ask', exact: true }).click();
    const turn = grace.locator('.turn').first(); await expect(turn.locator('.founds')).toContainText('ND-2005'); await expect(turn).toContainText('Aisha Rahman');
    for (const [q, want] of [['', /Type a question|Ask a question|question/i], ['x'.repeat(1_001), /1,000/]] as const) expect(await (await grace.request.post('/api/ask', { data: { question: q } })).text()).toMatch(want);
  });
  test('every report and workbook can be taken away', async () => {
    await grace.goto('/reports'); const ids = [...new Set((await grace.locator('main a[href^="/reports/"]').evaluateAll((a) => a.map((x) => x.getAttribute('href')!))).map((h) => h.split('?')[0]))]; expect(ids.length).toBeGreaterThan(45);
    await grace.goto('/reports/aged-debtors'); for (const [as_, type] of [['csv', 'text/csv'], ['xlsx', 'spreadsheetml']]) { const r = await grace.request.get(`/api/reports/aged-debtors?format=${as_}`); expect(r.status()).toBe(200); expect(r.headers()['content-type']).toContain(type); }
    const set = await grace.locator('main').getByRole('link', { name: /Excel/ }).first().getAttribute('href').catch(() => null); expect(set).toBeTruthy();
  });
});

test('nothing is given to somebody who hasn\'t signed in', async ({ browser }) => {
  const p = await (await browser.newContext()).newPage();
  for (const path of ['/api/reports/aged-creditors?format=csv', '/api/evidence/sample?of=purchases', '/api/report-sets/month-end']) expect((await p.request.get(path)).status(), path).toBe(401);
  expect((await p.request.post('/api/ask', { data: { question: 'x' } })).status()).toBe(401);
  await p.goto('/ledger'); expect(new URL(p.url()).pathname).toBe('/login');
});
