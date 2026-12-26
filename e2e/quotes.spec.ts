import { expect, test, type Page } from '@playwright/test';
import { WRITTEN } from './day';
import { as, quotation, said } from './people';

// A large request waits for three prices. Suppliers answer by email or on paper, and it goes for approval by itself when there are enough.
test.describe.configure({ mode: 'serial' });
const secret = process.env.INBOUND_SECRET ?? 'e2e-inbound-secret-0000', stamp = Date.now().toString().slice(-6), what = `Workshop benches ${stamp}`;
let leah: Page, imran: Page, grace: Page, number = '', url = '';
test.beforeAll(async ({ browser }) => { [leah, imran, grace] = await Promise.all(['Leah Marsh', 'Imran Sadiq', 'Grace Okafor'].map((n) => as(browser, n))); });
const quotes = (p: Page) => p.getByRole('table', { name: 'Quotes' }), row = (p: Page, name: string) => quotes(p).getByRole('row', { name: new RegExp(name) });

test('a large request is saved, and waits for quotes before anyone is asked to approve it', async () => {
  await leah.goto('/purchasing/requisitions/new');
  await leah.getByLabel('What you need').fill(what); await leah.getByLabel('Supplier').selectOption({ label: 'Finlay Joinery Ltd' });
  await leah.getByLabel('What it is').fill('Oak workbench'); await leah.getByLabel('Quantity').fill('4');
  await leah.getByLabel('Price each').fill('1200'); await expect(leah.getByRole('button', { name: 'Send for approval' })).toBeVisible();
  await leah.getByLabel('Price each').fill('1500'); await expect(leah.getByText('Above £5,000 it needs 3 quotes, counting this one.')).toBeVisible();
  await leah.locator('.line').getByLabel(/^Account/).selectOption({ label: 'Materials' }); await leah.getByRole('button', { name: 'Save and get quotes' }).click();
  await said(leah, /It needs 2 more quotes before it goes for approval/); await leah.waitForURL(/requisitions\/[0-9a-f-]{36}/); url = leah.url().replace(/#.*/, '');
  number = (await leah.locator('.doc-head').innerText()).match(/REQ-\d+/)![0]; await expect(leah.locator('.doc-head')).toContainText('Waiting for quotes');
  await imran.goto('/work'); await expect(imran.locator('main')).not.toContainText(number);
  await imran.goto(url); await expect(imran.getByRole('button', { name: 'Approve' })).toHaveCount(0); await expect(imran.getByText('It needs 3 quotes and has 1, so it isn\'t ready for a decision.')).toBeVisible();
});
test('suppliers are asked for a price, and told nothing about anyone else\'s', async () => {
  await leah.getByRole('button', { name: 'Ask suppliers for a price' }).click(); const form = leah.locator('.open-box');
  await form.locator('select').nth(0).selectOption({ label: 'Castleton Flooring Ltd' }); await form.locator('select').nth(1).selectOption({ label: 'Ashdown Timber & Board Ltd' });
  await form.getByLabel('Anything to add').fill('They have to fit through a 90cm door.'); await form.getByRole('button', { name: 'Send the request' }).click();
  await said(leah, 'Asked Castleton Flooring Ltd and Ashdown Timber & Board Ltd.'); await expect(row(leah, 'Castleton Flooring Ltd')).toContainText('No answer yet.');
  await grace.goto('/messages?view=sent'); await grace.getByRole('link', { name: `Request for a quote, ${number}` }).first().click();
  const letter = grace.locator('.letter'); await expect(letter).toContainText('4 x Oak workbench'); await expect(letter).toContainText('90cm door'); await expect(letter).not.toContainText(/£|1,500|Finlay/);
});
test('an answer by email is read, and shown against the request', async ({ request }) => {
  await grace.goto('/settings'); const inbox = await grace.getByText(/^[0-9a-f]{12}@in\.example$/).innerText();
  const mail = { from: 'Castleton Flooring Ltd <accounts@castleton.example>', to: inbox, subject: `Re: Request for a quote, ${number}`, text: 'Hi Leah,\n\nWe can do these for £5,600 + VAT. Delivery is extra.\n\nKind regards,\nSam', id: `quote-${stamp}` };
  const r = await request.post('/api/inbound', { data: mail, headers: { authorization: `Bearer ${secret}` } }); expect((await r.json()).said).toBe(`Filed as their quote for ${number}, £5,600.00 before VAT.`);
  await leah.goto(url); await expect(row(leah, 'Castleton Flooring Ltd')).toContainText('We can do these for £5,600 + VAT. Delivery is extra.'); await expect(row(leah, 'Castleton Flooring Ltd')).toContainText('£400.00 less');
  await expect(leah.locator('.doc-head')).toContainText('Waiting for quotes');
});
test('the third is read from its PDF, and the request goes for approval by itself', async () => {
  await leah.getByRole('button', { name: 'Add a quote' }).click(); const form = leah.locator('.open-box');
  await form.getByLabel('File').setInputFiles(quotation({ from: 'Benchmark Workshops', ref: `BW-${stamp}`, date: WRITTEN, item: 'Oak workbench', qty: 4, unit: 158_000 })); await form.getByRole('button', { name: 'Add this quote' }).click();
  await said(leah, 'Benchmark Workshops\'s price of £6,320.00 added. It has gone for approval.');
  await expect(row(leah, 'Benchmark Workshops')).toContainText('Not one of your suppliers yet.'); await expect(leah.locator('.doc-head')).toContainText('Waiting for approval');
  await leah.goto('/work'); await expect(leah.locator('main')).not.toContainText(number);
});
test('choosing a dearer one needs a reason, and the reason stays with the order', async () => {
  await imran.goto('/work'); await imran.getByRole('link', { name: new RegExp(what) }).first().click();
  await expect(imran.getByText('Castleton Flooring Ltd is £400.00 cheaper, so say why Finlay Joinery Ltd is the better choice.')).toBeVisible();
  await imran.getByRole('button', { name: 'Approve' }).click(); await expect(imran.locator('.note.bad')).toContainText('Castleton Flooring Ltd is £400.00 cheaper');
  await imran.getByLabel('Comment').fill('Castleton would charge more than that for delivery.'); await imran.getByRole('button', { name: 'Approve' }).click(); await said(imran, /PO-\d+ has been raised/);
  await grace.goto(url); await grace.locator('.slip a', { hasText: 'Purchase order' }).click(); await expect(grace.locator('.checks', { hasText: 'At least 3 quotes compared' })).toContainText('Imran Sadiq: Castleton would charge more than that for delivery.');
  await grace.goto('/reports/quotes'); await expect(grace.getByRole('row', { name: new RegExp(number) })).toContainText('Castleton would charge more than that for delivery.');
});
test('taking somebody else\'s price instead keeps every quote gathered so far', async () => {
  await leah.goto('/purchasing/requisitions?view=quotes'); await leah.getByRole('link', { name: 'Oak panelling for the town hall entrance' }).click(); await leah.waitForURL(/requisitions\/[0-9a-f-]{36}/);
  await row(leah, 'Finlay Joinery Ltd').getByRole('link', { name: 'Buy from them instead' }).click(); await expect(leah.getByRole('heading', { level: 1 })).toHaveText('Buy from Finlay Joinery Ltd');
  await expect(leah.getByLabel('Price each')).toHaveValue('247.50'); await leah.getByRole('button', { name: 'Save and get quotes' }).click(); await said(leah, /It needs one more quote before it goes for approval/);
  await expect(quotes(leah)).toContainText('The price asked for in REQ-00056'); await expect(row(leah, 'Ashdown Timber & Board Ltd')).toContainText('£360.00 less'); await expect(row(leah, 'Castleton Flooring Ltd')).toContainText('No answer yet.');
  await leah.getByRole('button', { name: 'Go ahead without more quotes' }).click(); await leah.getByLabel('Why there can\'t be more').fill('Castleton have stopped making oak panels'); await leah.locator('.open-box').getByRole('button', { name: 'Send for approval' }).click();
  await said(leah, 'Sent for approval, with your reason.'); await expect(leah.locator('.doc-head')).toContainText('Waiting for approval'); await expect(leah.getByText('It needed 3 quotes and has 2. Leah Marsh said why: Castleton have stopped making oak panels')).toBeVisible();
});
