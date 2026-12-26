import { expect, test, type Page } from '@playwright/test';
import { as, atTheBank, said } from './people';

// Money coming in: a new customer, their invoice, the bank line that pays it, and putting a mistake right.
test.describe.configure({ mode: 'serial' });
let priya: Page, grace: Page, sale = '', saleUrl = '', today = '';
test.beforeAll(async ({ browser }) => { [priya, grace] = await Promise.all(['Priya Nair', 'Grace Okafor'].map((n) => as(browser, n))); });
const line = (text: string) => priya.locator('.bank-lines > li', { hasText: text });

test('a new customer is added, and their invoice is saved as a draft first', async () => {
  await priya.goto('/receivables/customers'); await priya.getByRole('link', { name: 'Add a customer' }).click();
  await priya.getByLabel('Name', { exact: true }).fill('Larkfield Studios'); await priya.getByLabel('Email for invoices and reminders').fill('accounts@larkfield.example'); await priya.getByLabel('Days they have to pay').fill('14');
  await priya.getByRole('button', { name: 'Add the customer' }).click(); await said(priya, 'Customer added.');
  await priya.getByRole('link', { name: 'New invoice' }).click();
  await expect(priya.getByText('Leave empty for their terms, 14 days.')).toBeVisible(); today = await priya.getByLabel('Date', { exact: true }).inputValue();
  await priya.getByLabel('Their reference').fill('LS-88');
  const first = priya.locator('fieldset.line').nth(0);
  await first.getByLabel('What it is').fill('Shopfit survey'); await first.getByLabel('Price each').fill('1,200'); await first.getByLabel('Account').selectOption({ label: '4010 Design fees' }); await first.getByLabel('Department').selectOption({ label: 'Design studio' });
  await priya.getByRole('button', { name: 'Add a line' }).click();
  const second = priya.locator('fieldset.line').nth(1);
  await second.getByLabel('What it is').fill('Drawings'); await second.getByLabel('Quantity').fill('8'); await second.getByLabel('Price each').fill('85'); await second.getByLabel('Account').selectOption({ label: '4010 Design fees' }); await second.getByLabel('Department').selectOption({ label: 'Design studio' });
  await expect(priya.locator('.sums')).toHaveText('Net £1,880.00VAT £376.00Total £2,256.00');
  await priya.getByRole('button', { name: 'Save as a draft' }).click(); await said(priya, 'saved as a draft');
  await expect(priya.locator('.note.hold')).toContainText('This is a draft. It isn\'t in the ledger and the customer hasn\'t seen it.');
  saleUrl = new URL(priya.url()).pathname;
});
test('sending it posts it, and gives them something to pay from', async () => {
  await priya.getByRole('button', { name: 'Send the invoice' }).click(); await said(priya, 'Posted and sent.');
  sale = (await priya.locator('.doc-head').innerText()).match(/INV-\d+/)![0];
  await expect(priya.locator('.doc-head')).toContainText('£2,256.00, including £376.00 VAT.');
  const pdf = await priya.request.get((await priya.getByRole('link', { name: 'Download the invoice' }).getAttribute('href'))!);
  expect(pdf.headers()['content-type']).toBe('application/pdf'); expect((await pdf.body()).subarray(0, 5).toString()).toBe('%PDF-');
  await priya.goto('/messages?view=sent'); await expect(priya.getByRole('row', { name: new RegExp(sale) })).toContainText('Larkfield Studios');
});
test('the payment comes from the bank by itself and is matched, once', async () => {
  await priya.goto('/banking'); await expect(priya.locator('.note').first()).toContainText('Lines for Current account come from Practice Bank by themselves');
  await atTheBank(priya, [{ text: `FASTER PAYMENT LARKFIELD ${sale}`, amount: '2256.00' }, { text: 'CARD 4471 CORNER CAFE', amount: '18.40', out: true }]);
  await said(priya, '2 lines came from the bank and 1 was matched. 1 line needs explaining.');
  await priya.goto(saleUrl); await expect(priya.locator('.doc-head .status')).toHaveText('Paid');
  // The bank gives the same lines again every time it is asked, and they are only taken once.
  await priya.goto('/banking'); await priya.getByRole('button', { name: 'Fetch the latest lines' }).click(); await said(priya, 'Nothing new at the bank.');
});
test('a statement file can\'t bring in days that the bank brings itself', async () => {
  await priya.goto('/banking'); await priya.getByRole('link', { name: 'Import a statement' }).click();
  await expect(priya.locator('.note').first()).toContainText('Lines for Current account come from the bank by themselves from 8 Oct 2026 on. A file can only fill in the days before that.');
  await priya.locator('[name=file]').setInputFiles({ name: 'statement.csv', mimeType: 'text/csv', buffer: Buffer.from(`Date,Description,Amount\n${today.split('-').reverse().join('/')},CARD 4471 CORNER CAFE,-18.40\n`) });
  await priya.getByRole('button', { name: 'Import and match' }).click(); await said(priya, 'Nothing was added. 1 line was left out, because the bank brings 8 Oct 2026 and later by itself.');
});
test('a receipt can be undone, and the bank line goes back to be explained', async () => {
  await priya.goto(saleUrl); await priya.locator('.slips a', { hasText: 'REC-' }).click(); await priya.getByRole('button', { name: 'Undo this receipt' }).click();
  await priya.getByLabel('Reason').fill('It was for something else'); await priya.getByRole('button', { name: 'Undo the receipt' }).click(); await said(priya, 'Undone. The invoices it paid are owed again.');
  await priya.goto(saleUrl); await expect(priya.locator('.doc-head .status')).toHaveText('Waiting to be paid');
  await priya.goto('/banking'); await expect(line('LARKFIELD')).toContainText('Someone undid the match');
});
test('a person says who it was from, and the invoice is paid again', async () => {
  const l = line('LARKFIELD'); await l.getByRole('button', { name: /Say what it was|It was something else/ }).click(); await l.getByLabel('A customer paying').check(); await l.getByLabel('Who paid').selectOption({ label: 'Larkfield Studios' });
  await l.getByRole('button', { name: 'Record the money' }).click(); await said(priya, 'Recorded as money from this customer.'); await expect(line('LARKFIELD')).toHaveCount(0);
  await priya.goto(saleUrl); await expect(priya.locator('.doc-head .status')).toHaveText('Paid');
});
test('a regular cost can be given a rule, which the next line like it uses', async () => {
  await priya.goto('/banking'); const l = line('CORNER CAFE'); await l.getByRole('button', { name: 'Say what it was' }).click();
  await l.locator('[name=account]').selectOption({ label: '7600 Office supplies' }); await l.getByLabel('Always do this for lines like it').check(); await expect(l.getByLabel('When the line contains')).toHaveValue('CORNER CAFE');
  await l.getByRole('button', { name: 'Post it' }).click(); await said(priya, 'Posted and matched.');
  await atTheBank(priya, [{ text: 'CARD 4471 CORNER CAFE', amount: '6.20', out: true }]); await said(priya, '1 line came from the bank and 1 was matched.');
});
test('what a customer paid for and didn\'t need goes back to them, and is found at the bank', async () => {
  await priya.goto(saleUrl); await priya.getByRole('link', { name: 'Raise a credit note' }).click(); await priya.getByLabel('Reason').fill('Two drawings were not needed');
  await priya.getByRole('button', { name: /^Remove line 1/ }).click(); const l = priya.locator('fieldset.line').first(); await expect(l.getByLabel('What it is')).toHaveValue('Drawings'); await l.getByLabel('Quantity').fill('2');
  await priya.getByRole('button', { name: 'Send the credit note' }).click(); await said(priya, 'posted and sent.'); const note = new URL(priya.url()).pathname;
  await expect(priya.locator('.doc-head .status')).toHaveText('Not used yet'); await expect(priya.locator('.doc-head')).toContainText('£204.00, including £34.00 VAT. It is still owed to them.');
  await atTheBank(priya, [{ text: 'FASTER PAYMENT LARKFIELD STUDIOS', amount: '204.00', out: true }]); await said(priya, '1 line came from the bank and 0 were matched. 1 line needs explaining.');
  const back = line('LARKFIELD STUDIOS'); await expect(back).toContainText('Larkfield Studios is owed £204.00 back, on CRN-'); await back.getByRole('button', { name: 'Yes, it went back to Larkfield Studios' }).click(); await said(priya, /Recorded as RFD-\d+\./); await expect(back).toHaveCount(0);
  await priya.goto(note); await expect(priya.locator('.doc-head .status')).toHaveText('Used'); await expect(priya.locator('.slips')).toContainText('FASTER PAYMENT LARKFIELD STUDIOS');
  // Said by mistake, so it is undone, and the same line is explained from the list this time.
  await priya.getByRole('table', { name: 'Paid back' }).getByRole('link', { name: /RFD-/ }).click(); await expect(priya.locator('h1')).toHaveText('£204.00 paid back to Larkfield Studios');
  await priya.getByRole('button', { name: 'Undo this refund' }).click(); await priya.getByLabel('Reason').fill('Wrong customer'); await priya.getByRole('button', { name: 'Undo the refund' }).click(); await said(priya, 'Undone. What it settled is owed back again.');
  await priya.goto(note); await expect(priya.locator('.doc-head .status')).toHaveText('Not used yet');
  await priya.goto('/banking'); await expect(back).toContainText('Someone undid the match'); await back.getByRole('button', { name: /Say what it was|It was something else/ }).click(); await back.getByLabel('Money given back to a customer').check();
  await back.getByLabel('Who it went back to').selectOption({ label: 'Larkfield Studios, owed £204.00' }); await back.getByRole('button', { name: 'Record it as paid back' }).click(); await said(priya, /Recorded as RFD-\d+\./); await expect(back).toHaveCount(0);
  await priya.goto(note); await expect(priya.locator('.doc-head .status')).toHaveText('Used');
});
test('money on account is spread over the invoices it pays', async () => {
  await priya.goto('/work'); await priya.getByRole('link', { name: /Tarn Valley/ }).first().click();
  await priya.getByRole('button', { name: 'Fill in, oldest first' }).click(); await expect(priya.getByText('All of it is matched.')).toBeVisible();
  await priya.getByRole('button', { name: 'Match these invoices' }).click(); await said(priya, 'Matched. The invoices are up to date.'); await expect(priya.locator('.lead')).toContainText('All of it is matched to invoices.');
});
test('a dispute stops the reminders, a credit note reduces what is owed, and only a manager can write off the rest', async () => {
  await priya.goto('/receivables?view=all&q=INV-00042'); await priya.getByRole('link', { name: 'INV-00042' }).click();
  await priya.getByRole('button', { name: 'Mark as in dispute' }).first().click(); await priya.getByLabel('What the customer says is wrong').fill('Two of the counters were scratched'); await priya.locator('form').getByRole('button', { name: 'Mark as in dispute' }).click(); await said(priya, 'Reminders have stopped.');
  await priya.getByRole('button', { name: 'The dispute is settled' }).click(); await said(priya, 'Settled.');
  await expect(priya.getByRole('button', { name: 'Write it off' })).toHaveCount(0);
  await priya.getByRole('link', { name: 'Raise a credit note' }).click(); await priya.getByLabel('Reason').fill('Two scratched counters');
  const l = priya.locator('fieldset.line').first(); await l.getByLabel('Quantity').fill('1'); await l.getByLabel('Price each').fill('200.00'); while (await priya.getByRole('button', { name: /^Remove line 2/ }).count()) await priya.getByRole('button', { name: /^Remove line 2/ }).click();
  await priya.getByRole('button', { name: 'Send the credit note' }).click(); await said(priya, 'posted and sent.'); await expect(priya.locator('.doc-head')).toContainText('£240.00, including £40.00 VAT.');
  await grace.goto('/receivables?view=all&q=INV-00042'); await grace.getByRole('link', { name: 'INV-00042' }).click(); await expect(grace.locator('.doc-head')).toContainText('£7,200.00 is still owed.');
  await grace.getByRole('button', { name: 'Write it off' }).click(); await grace.getByLabel('Why it can\'t be collected').fill('The company has closed'); grace.once('dialog', (d) => d.accept()); await grace.getByRole('button', { name: 'Write off £7,200.00' }).click(); await said(grace, 'Written off to bad debts.');
  await expect(grace.locator('.doc-head .status')).toHaveText('Written off');
});
test('after all that, the bank and the ledger still agree, and so do the customers', async () => {
  await grace.goto('/banking'); await expect(grace.locator('#agreed .sect-lead')).toContainText('Yes, at');
  await grace.goto('/reports/control-accounts'); await expect(grace.locator('main')).not.toContainText('Difference to look into');
  await grace.goto('/reports/trial-balance'); const [dr, cr] = await grace.locator('tfoot td.n').allInnerTexts(); expect(dr).toBe(cr);
});
