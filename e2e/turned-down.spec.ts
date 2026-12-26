import { expect, test, type Page } from '@playwright/test';
import { as, said } from './people';

// Someone says no. Whoever asked hears why without looking for it, and can put it right from what they sent before.
test.describe.configure({ mode: 'serial' });
const stamp = Date.now().toString().slice(-6), boxes = `Light boxes ${stamp}`, stools = `Workshop stools ${stamp}`, record = /\/[0-9a-f-]{36}$/;
let tom: Page, grace: Page, marcus: Page, aisha: Page, priya: Page, fee = '', journal = '';
test.beforeAll(async ({ browser }) => { [tom, grace, marcus, aisha, priya] = await Promise.all(['Tom Ashworth', 'Grace Okafor', 'Marcus Lee', 'Aisha Rahman', 'Priya Nair'].map((n) => as(browser, n))); });
const line = (p: Page, n: number) => p.locator('fieldset.line').nth(n), number = async (p: Page, kind: string) => (await p.locator('.doc-head').innerText()).match(new RegExp(`${kind}-\\d+`))![0];
const list = (p: Page) => p.locator('main'), details = (p: Page, text: string) => p.locator('.facts > div', { hasText: text });

test('last month\'s journal is filled in for this month, and nothing in it has to be typed', async () => {
  await tom.goto('/ledger/journals/new'); await tom.locator('.starts').getByRole('link', { name: /^Audit fee, one month's share/ }).click(); await tom.waitForURL(/from=/);
  await expect(tom.locator('.note')).toContainText(/Filled in from JNL-\d+, dated 30 Nov 2026\. Check the date and every amount before you send it\./);
  await expect(tom.getByLabel('Date')).toHaveValue('2026-12-31'); await expect(tom.getByLabel('What it is for')).toHaveValue('Audit fee, one month\'s share for December 2026');
  await expect(line(tom, 0).getByLabel('Debit', { exact: true })).toHaveValue('575.00'); await expect(line(tom, 1).getByLabel('Credit', { exact: true })).toHaveValue('575.00'); await expect(tom.getByText('Balanced')).toBeVisible();
  await tom.getByLabel('Reverse it on the first day of the next month').check(); await tom.getByRole('button', { name: 'Send for approval' }).click(); await tom.waitForURL(record);
  journal = tom.url(); fee = await number(tom, 'JNL'); await expect(tom.locator('.doc-head')).toContainText('Waiting for approval'); await expect(list(tom)).toContainText('1 Jan 2027');
});
test('whoever approves it sees that nothing changed, and has to say why they decline', async () => {
  await grace.goto(journal); await expect(list(grace)).toContainText(/Filled in from JNL-\d+, dated 30 Nov 2026, which came to £575\.00\. Every amount is the same\./);
  await grace.getByRole('button', { name: 'Decline' }).click(); await expect(grace.locator('.note.bad')).toBeVisible(); await expect(grace.locator('.doc-head')).toContainText('Waiting for approval');
  await grace.getByLabel('Comment').fill('The fee went up in September, so a month is £800'); await grace.getByRole('button', { name: 'Decline' }).click();
  await said(grace, 'Declined. Your reason is on Tom Ashworth\'s list of work.'); await expect(grace.locator('.doc-head')).toContainText('Declined');
});
test('the reason is waiting on the first page, and one amount is all that has to change', async () => {
  await tom.goto('/'); await expect(list(tom)).toContainText('Grace Okafor: The fee went up in September, so a month is £800'); await tom.getByRole('link', { name: new RegExp(`^${fee} was turned down`) }).click();
  await expect(tom.locator('.note.bad')).toContainText('Grace Okafor turned this down: The fee went up in September, so a month is £800.'); await tom.getByRole('link', { name: 'Correct it and send it again' }).click(); await tom.waitForURL(/instead=/);
  await expect(tom.getByRole('heading', { level: 1 })).toHaveText(`Correct ${fee}`); await expect(tom.getByLabel('Reverse it on the first day of the next month')).toBeChecked();
  await line(tom, 0).getByLabel('Debit', { exact: true }).fill('800'); await line(tom, 1).getByLabel('Credit', { exact: true }).fill('800'); await tom.getByRole('button', { name: 'Send for approval' }).click(); await tom.waitForURL(record);
  await expect(list(tom)).toContainText(`This takes the place of ${fee}, for £575.00, which Grace Okafor turned down: The fee went up in September, so a month is £800.`); await tom.goto('/work'); await expect(list(tom)).not.toContainText(fee);
});
test('a journal that is only for this month takes itself out on the first day of the next', async () => {
  await grace.goto(journal); await grace.locator('.note').getByRole('link', { name: /JNL-\d+/ }).click(); await expect(grace.locator('.doc-head')).toContainText('£800.00 on 31 Dec 2026.');
  await grace.getByRole('button', { name: 'Approve and post' }).click(); await said(grace, /Approved and posted\. It comes out again on 1 Jan 2027, in JNL-\d+\./); const kept = await number(grace, 'JNL');
  await grace.locator('.note', { hasText: 'It comes out again on 1 Jan 2027' }).getByRole('link').click(); await expect(grace.locator('.doc-head')).toContainText('£800.00 on 1 Jan 2027.'); await expect(details(grace, 'Reverses')).toContainText(kept);
  await expect(grace.getByRole('row', { name: /2120 Accruals/ })).toContainText('800.00');
});
test('a request that was declined is changed and asked for again, without starting over', async () => {
  const ask = async (what: string, qty: string) => {
    await aisha.goto('/purchasing/requisitions/new'); await aisha.getByLabel('What you need').fill(what); await aisha.getByLabel('Supplier').selectOption({ label: 'Northlight Displays Ltd' });
    await aisha.getByLabel('What it is').fill(what); await aisha.getByLabel('Quantity').fill(qty); await aisha.getByLabel('Price each').fill('90'); await aisha.locator('.line').getByLabel(/^Account/).selectOption({ label: 'IT equipment under £500' });
    await aisha.getByLabel('Why it is needed').fill('For the studio.'); await aisha.getByRole('button', { name: 'Send for approval' }).click(); await aisha.waitForURL(record); return aisha.url();
  };
  const decline = async (url: string, why: string) => { await marcus.goto(url); await marcus.getByLabel('Comment').fill(why); await marcus.getByRole('button', { name: 'Decline' }).click(); await said(marcus, 'Declined. Your reason is on Aisha Rahman\'s list of work.'); };
  await decline(await ask(boxes, '6'), 'Two would be enough to start with'); await decline(await ask(stools, '1'), 'Projects has spare ones');
  await aisha.goto('/'); await aisha.getByRole('link', { name: new RegExp(`was turned down: ${boxes}`) }).click(); const first = await number(aisha, 'REQ'); await expect(aisha.locator('.slip.blank')).toHaveCount(0);
  await aisha.getByRole('link', { name: 'Change it and ask again' }).click(); await expect(aisha.locator('.note.bad')).toContainText('It was turned down: Two would be enough to start with.'); await expect(aisha.getByLabel('Why it is needed')).toHaveValue('For the studio.');
  await aisha.getByLabel('Quantity').fill('2'); await aisha.getByRole('button', { name: 'Send for approval' }).click(); await aisha.waitForURL(record); const second = await number(aisha, 'REQ'); expect(second).not.toBe(first);
  await marcus.goto('/work'); await marcus.getByRole('link', { name: new RegExp(`${second}: ${boxes}`) }).click(); await expect(list(marcus)).toContainText(`This takes the place of ${first}, for £540.00 before VAT, which Marcus Lee turned down: Two would be enough to start with.`); await expect(marcus.locator('.doc-head')).toContainText('£180.00');
});
test('what somebody has read can be taken off their list, and stays on the record', async () => {
  await aisha.goto('/work'); await expect(list(aisha)).not.toContainText(`was turned down: ${boxes}`); await expect(list(aisha)).toContainText('Marcus Lee: Projects has spare ones');
  await aisha.getByRole('listitem').filter({ hasText: stools }).getByRole('button', { name: 'Take it off my list' }).click(); await said(aisha, 'Taken off your list. The record stays as it is.'); await expect(list(aisha)).not.toContainText(stools);
  await aisha.goto('/purchasing/requisitions?view=declined'); await expect(aisha.getByRole('row', { name: new RegExp(stools) })).toContainText('Declined');
  // It is between the two of them, so nobody else is told that anybody is waiting for it.
  await grace.goto('/work?show=everyone'); await expect(list(grace)).not.toContainText('was turned down');
});
test('a budget transfer is asked for again with a smaller amount', async () => {
  await grace.goto('/budgets/transfers'); const item = grace.getByRole('listitem').filter({ hasText: 'VIR-00002' }); await item.getByRole('button', { name: 'Decline', exact: true }).click();
  await item.getByLabel('Why').fill('Half now, and the rest once the licences have ended'); await item.getByRole('button', { name: 'Decline the transfer' }).click(); await said(grace, 'Declined. Nothing has moved. Your reason is on Marcus Lee\'s list of work.');
  await marcus.goto('/budgets/transfers'); await expect(marcus.locator('.note.bad')).toContainText('Half now, and the rest once the licences have ended'); await marcus.getByRole('link', { name: 'Change it and ask again' }).click(); await marcus.waitForURL(/again=/);
  await expect(marcus.getByLabel('Amount')).toHaveValue('1,200.00'); await marcus.getByLabel('Amount').fill('600'); await marcus.getByRole('button', { name: 'Ask for the transfer' }).last().click();
  await expect(marcus.getByRole('listitem').filter({ hasText: '£600.00' })).toBeVisible(); await expect(marcus.locator('.note.bad')).toHaveCount(0);
  await grace.goto('/budgets/transfers'); await expect(list(grace)).toContainText('This takes the place of VIR-00002, for £1,200.00, which Grace Okafor turned down: Half now, and the rest once the licences have ended.');
});
test('new bank details the supplier knows nothing about are refused, and the ones checked before come back', async () => {
  await grace.goto('/payables/suppliers'); await grace.getByRole('link', { name: 'Sternhaul Tool Hire Ltd' }).click(); await grace.waitForURL(record); const url = grace.url();
  await grace.getByRole('button', { name: 'They don\'t match' }).click(); await grace.getByLabel('They haven\'t changed their bank').check(); await grace.getByLabel('Who you spoke to, and what they said').fill('Dana in accounts, who knew nothing about a change');
  await grace.getByRole('button', { name: 'Refuse these details' }).click(); await said(grace, 'Refused. Payments go to the details that were checked before.'); await expect(list(grace)).toContainText('1533'); await expect(grace.getByRole('button', { name: 'They match. Allow payments' })).toHaveCount(0);
  await priya.goto('/work'); await expect(list(priya)).toContainText('Dana in accounts, who knew nothing about a change'); await priya.goto(url); await expect(list(priya)).toContainText('1533');
});
