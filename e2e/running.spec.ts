import { expect, test, type Page } from '@playwright/test';
import { WRITTEN } from './day';
import { as, bill, said } from './people';

// What happens when a supplier gets in touch, when people join and leave, and when the rules are changed.
test.describe.configure({ mode: 'serial' });
const secret = process.env.INBOUND_SECRET ?? 'e2e-inbound-secret-0000', cron = process.env.CRON_SECRET ?? 'e2e-cron-secret-0000', stamp = Date.now().toString().slice(-6);
let inbox = '';

test.describe('a supplier gets in touch', () => {
  let priya: Page, jo: Page, aisha: Page, grace: Page;
  test.beforeAll(async ({ browser }) => { [priya, jo, aisha, grace] = await Promise.all(['Priya Nair', 'Jo Lindqvist', 'Aisha Rahman', 'Grace Okafor'].map((n) => as(browser, n))); });

  test('their email is let in only with the secret, and comes back as a reply to check', async ({ request }) => {
    await grace.goto('/settings');
    inbox = (await grace.getByText(/^[0-9a-f]{12}@in\.example$/).innerText());
    const mail = { from: 'Jo Lindqvist <jo@northlight.example>', to: inbox, subject: `Payment ${stamp}`, text: 'When will you pay invoice ND-2005?', id: `chase-${stamp}` };
    expect((await request.post('/api/inbound', { data: mail })).status()).toBe(403);
    expect((await request.post('/api/inbound', { data: { ...mail, to: '000000000000@in.example' }, headers: { authorization: `Bearer ${secret}` } })).status()).toBe(404);
    const r = await request.post('/api/inbound', { data: mail, headers: { authorization: `Bearer ${secret}` } });
    expect(r.status()).toBe(200); expect((await r.json()).said).toContain('A reply has been prepared');
    expect((await (await request.post('/api/inbound', { data: mail, headers: { authorization: `Bearer ${secret}` } })).json()).said).toContain('already arrived');
  });
  test('the reply explains what is missing, and goes once somebody has read it', async () => {
    await priya.goto('/messages'); await priya.getByRole('link', { name: `Re: Payment ${stamp}` }).click();
    const letter = priya.getByLabel('Your reply to Northlight Displays Ltd');
    await expect(letter).toHaveValue(/8 received out of the 10 you have invoiced/); await expect(letter).not.toHaveValue(/Aisha/);
    await letter.fill(`${await letter.inputValue()}\n\nCall us on ${stamp} if it is urgent.`); await priya.getByRole('button', { name: 'Send', exact: true }).click();
    await said(priya, /sent/i);
    await jo.goto('/portal'); await expect(jo.locator('.talk')).toContainText(`Call us on ${stamp} if it is urgent.`);
  });
  test('the person with the boxes has been reminded, without anybody asking them', async () => {
    await aisha.goto('/work'); await aisha.getByRole('link', { name: /Confirm what has arrived on PO-00049/ }).first().click();
    await expect(aisha.locator('.history')).toContainText('Northlight Displays Ltd has asked when invoice ND-2005 will be paid.');
  });
  test('they can hand in an invoice on their own page, and one that can\'t be placed goes to a person', async () => {
    await jo.getByLabel('Files to send').setInputFiles([bill({ from: 'Northlight Displays Ltd', vat: 'GB 900 0001 01', ref: `NL-${stamp}`, date: WRITTEN, item: 'Spare stands', qty: 2, unit: 4_000 })]);
    await expect(jo.getByRole('status').filter({ hasText: `NL-${stamp}.pdf` })).toContainText('Somebody will check it');
    await expect(jo.getByRole('table', { name: 'Files being checked' })).toContainText(`NL-${stamp}.pdf`);
    await priya.goto('/work'); await priya.getByRole('link', { name: 'Check an invoice from Northlight Displays Ltd' }).click(); await expect(priya.locator('.note.hold')).toContainText('Choose an account for Spare stands.');
    await priya.locator('main').getByLabel('Account').selectOption({ label: '7100 IT equipment under £500' }); await priya.getByRole('button', { name: /Enter/ }).click(); await said(priya, /PIN-\d+/);
    await jo.reload(); await expect(jo.getByRole('row', { name: new RegExp(`^NL-${stamp}`) })).toContainText('96.00');
  });
  test('and ask a question there', async () => {
    await jo.getByLabel('About').selectOption({ label: 'ND-2005, £2,220.00' }); await jo.getByLabel('Your question').fill('Has anybody found the last two?'); await jo.getByRole('button', { name: 'Send the question' }).click();
    await expect(jo.locator('.talk')).toContainText('Has anybody found the last two?'); await expect(jo.locator('.talk li').first()).toContainText('An answer is being prepared');
  });
  test('they can open their own papers, and nothing else', async () => {
    const own = await jo.getByRole('link', { name: /^PAY-/ }).first().getAttribute('href');
    expect((await jo.request.get(own!)).headers()['content-type']).toBe('application/pdf');
    for (const path of ['/payables', '/reports/aged-creditors', '/settings', '/work']) { await jo.goto(path); expect(new URL(jo.url()).pathname, path).toBe('/portal'); }
    expect((await jo.request.get('/api/reports/aged-creditors?format=csv')).status()).toBe(403);
  });
});

test('the daily round can be started by a timer that knows the secret', async ({ request }) => {
  expect((await request.get('/api/cron')).status()).toBe(403);
  const r = await request.get('/api/cron', { headers: { authorization: `Bearer ${cron}` } });
  expect(r.status()).toBe(200); expect(await r.json()).toMatchObject({ failed: 0 });
});

test.describe('a new organisation', () => {
  let owner: Page, lee: Page, link = '';
  const mine = 'four plain words here', own = 'four other plain words', email = (n: string) => `${n}.${stamp}@corner.example`;
  test.beforeAll(async ({ browser }) => { [owner, lee] = await Promise.all([0, 1].map(async () => (await browser.newContext()).newPage())); });
  const signIn = async (p: Page, who: string, password: string) => { await p.goto('/login'); await p.getByLabel('Email').fill(who); await p.getByLabel('Password', { exact: true }).fill(password); await p.getByRole('button', { name: 'Sign in', exact: true }).click(); };

  test('is ready to use as soon as it is set up', async () => {
    await owner.goto('/signup');
    await owner.getByLabel('Your name').fill('Morgan Shaw'); await owner.getByLabel('Email').fill(email('morgan')); await owner.getByLabel('Password', { exact: true }).fill('a long and private password');
    await owner.getByLabel('Name of the organisation').fill(`Corner Shop ${stamp}`); await owner.getByRole('button', { name: 'Set up the organisation' }).click();
    await owner.waitForURL((u) => u.pathname === '/'); await expect(owner.locator('.side')).toContainText(`Corner Shop ${stamp}`);
    await owner.goto('/ledger'); await expect(owner.getByRole('table').first()).toContainText('1200');
  });
  test('invites a colleague, and hands them the link because there is no email', async () => {
    await owner.goto('/settings/people'); await owner.getByRole('button', { name: 'Invite a person' }).click();
    await owner.getByLabel('Name', { exact: true }).fill('Lee Marlow'); await owner.getByLabel('Email').fill(email('lee')); await owner.locator('[name=role]').selectOption('finance_assistant');
    await owner.getByRole('button', { name: 'Make the invitation' }).click(); await expect(owner.locator('.pass-on')).toContainText('Email isn\'t connected, so give Lee Marlow this link yourself. It lets them join once'); link = await owner.getByLabel('Their link').inputValue();
    await owner.getByRole('button', { name: 'Done' }).click(); await expect(owner.getByLabel('Their link')).toHaveCount(0); const row = owner.getByRole('table', { name: 'Invited, and not joined yet' }).getByRole('row', { name: /Lee Marlow/ }); await expect(row).toContainText('Finance assistant');
    // A new link takes the place of the first, which then lets nobody in.
    const old = link; await row.getByRole('button', { name: 'New link' }).click(); await owner.getByRole('dialog').getByRole('button', { name: 'Make a new link' }).click(); link = await owner.getByLabel('Their link').inputValue(); expect(link).not.toBe(old); await owner.getByRole('dialog').getByRole('button', { name: 'Done' }).click();
    await lee.goto(old); await expect(lee.getByRole('heading', { level: 1 })).toHaveText('That invitation doesn\'t work');
  });
  test('who chooses their own password as they join, once', async () => {
    const join = `Join Corner Shop ${stamp}`; await lee.goto(link); await expect(lee.getByRole('heading', { level: 1 })).toHaveText(join); await expect(lee.locator('.lead')).toContainText('Morgan Shaw has invited you to use NewBooks'); await expect(lee.getByLabel('Your name')).toHaveValue('Lee Marlow');
    const password = lee.locator('[name=password]'); await password.fill('short'); await lee.getByRole('button', { name: join }).click(); expect(await password.evaluate((e: HTMLInputElement) => e.validity.tooShort)).toBe(true); await expect(lee.getByRole('heading', { level: 1 })).toHaveText(join); await password.fill(mine); await lee.getByRole('button', { name: join }).click();
    await lee.waitForURL((u) => u.pathname === '/'); await lee.goto('/payables'); await expect(lee.getByRole('heading', { level: 1 })).toHaveText('Invoices');
    await lee.goto(link); await expect(lee.getByRole('heading', { level: 1 })).toHaveText('That invitation doesn\'t work'); await owner.goto('/settings/people'); await expect(owner.getByRole('table', { name: 'People' }).getByRole('row', { name: /Lee Marlow/ })).toContainText('Finance assistant'); await expect(owner.getByText('Invited, and not joined yet')).toHaveCount(0);
  });
  test('and who has to choose another before doing anything else, once somebody has set one for them', async () => {
    await owner.goto('/settings/people'); await owner.getByRole('link', { name: 'Lee Marlow' }).click(); await owner.getByRole('button', { name: 'Give them a new password' }).click(); await owner.getByRole('button', { name: 'Suggest one' }).click(); const first = await owner.locator('[name=password]').inputValue(); expect(first.length).toBeGreaterThan(11);
    await owner.locator('form').filter({ has: owner.locator('[name=password]') }).locator('button[type=submit]').click(); await said(owner, 'works once'); await lee.goto('/payables'); await lee.waitForURL(/login/);
    await signIn(lee, email('lee'), first); await expect(lee.getByRole('heading', { level: 1 })).toHaveText('Choose your own password');
    await lee.goto('/payables'); await expect(lee.getByRole('heading', { level: 1 })).toHaveText('Choose your own password'); expect((await lee.request.get('/api/reports/trial-balance?format=csv')).status()).toBe(403);
    await lee.locator('[name=now]').fill(first); await lee.locator('[name=password]').fill(own); await lee.getByRole('button', { name: 'Save and carry on' }).click();
    await lee.waitForURL((u) => u.pathname === '/'); await lee.goto('/payables'); await expect(lee.getByRole('heading', { level: 1 })).toHaveText('Invoices');
    await lee.getByRole('button', { name: 'Sign out' }).click(); await lee.waitForURL(/login/);
    await signIn(lee, email('lee'), first); await expect(lee.locator('.note.bad')).toContainText('don\'t match');
    await signIn(lee, email('lee'), own); await lee.waitForURL((u) => u.pathname === '/');
  });
  test('and who can do nothing once they have left', async () => {
    await owner.goto('/settings/people'); await owner.getByRole('link', { name: 'Lee Marlow' }).click(); await owner.getByLabel(/^Can sign in/).uncheck(); await owner.getByRole('button', { name: 'Save access' }).click(); await said(owner, 'Access removed');
    await lee.goto('/payables'); await lee.waitForURL(/login/);
    await signIn(lee, email('lee'), own); await expect(lee.locator('.note.bad')).toContainText('access has been removed');
  });
  test('sets its own rules', async () => {
    await owner.goto('/settings');
    await owner.getByLabel('A finance director also approves requests above').fill('10,000'); await owner.getByRole('button', { name: 'Save limits' }).click(); await said(owner, 'Limits saved'); await owner.reload(); await expect(owner.getByLabel('A finance director also approves requests above')).toHaveValue('10000.00');
    await owner.getByLabel(/^Assets/).uncheck(); await owner.getByRole('button', { name: 'Save parts in use' }).click(); await expect(owner.locator('.side').getByRole('link', { name: 'Assets' })).toHaveCount(0);
    await owner.goto('/assets'); expect(new URL(owner.url()).pathname).toBe('/not-allowed');
    await owner.goto('/settings'); await owner.getByRole('button', { name: 'Add a bank account' }).click(); const f = owner.getByRole('form', { name: 'New bank account' });
    await f.getByLabel('Name').fill('Savings'); await f.getByLabel('Sort code').fill('20-00-00'); await f.getByLabel('Account number').fill('12345678'); await f.getByRole('button', { name: 'Add the account' }).click(); await said(owner, 'Bank account added');
    await owner.goto('/banking'); await expect(owner.locator('main')).toContainText('Savings');
    await owner.goto('/settings/departments'); await owner.getByRole('button', { name: 'Add a department' }).click(); await owner.getByLabel('Name').fill('Bakery'); await owner.getByLabel('Code').fill('bak'); await owner.getByRole('button', { name: 'Add the department' }).click();
    await expect(owner.getByRole('row', { name: /Bakery/ })).toContainText('BAK');
  });
  test('charges no VAT until it registers, and is told when its sales mean it has to', async () => {
    await owner.goto('/tax/vat'); await expect(owner.locator('main')).toContainText('isn\'t registered for VAT, so it charges none and has no return to make'); await expect(owner.getByRole('row', { name: /Left before you have to/ })).toContainText('£90,000.00');
    await owner.goto('/receivables/customers/new'); await owner.getByLabel('Name', { exact: true }).fill('Harbour Hotel'); await owner.getByLabel('Email for invoices and reminders').fill('bills@harbour.example'); await owner.getByRole('button', { name: 'Add the customer' }).click(); await said(owner, 'Customer added.');
    await owner.getByRole('link', { name: 'New invoice' }).click(); const line = owner.locator('fieldset.line').first(), day = await owner.getByLabel('Date', { exact: true }).inputValue();
    expect(await line.locator('select').first().locator('option').allInnerTexts()).toEqual(['No VAT', 'Exempt']);
    await line.getByLabel('What it is').fill('Wedding cakes'); await line.getByLabel('Price each').fill('90,500'); await line.getByLabel('Account').selectOption({ label: '4000 Sales' }); await expect(owner.locator('.sums')).toHaveText('Total £90,500.00');
    await owner.getByRole('button', { name: 'Send the invoice' }).click(); await said(owner, 'posted, but not sent. Email isn\'t connected.');
    await owner.goto('/tax/vat'); await expect(owner.getByRole('row', { name: /Over the limit by/ })).toContainText('£500.00'); await expect(owner.getByRole('button', { name: 'We don\'t have to register' })).toBeVisible();
    await owner.getByRole('link', { name: 'Add your VAT number' }).click(); await owner.getByLabel('VAT number').fill('GB 900 0500 50'); await owner.getByRole('button', { name: 'Save details' }).click(); await expect(owner.locator('.note.bad')).toContainText('Enter the day your VAT registration began');
    await owner.getByLabel('Registered from').fill(day); await owner.getByRole('button', { name: 'Save details' }).click(); await said(owner, 'Details saved');
    await owner.goto('/receivables/new'); await expect(owner.locator('fieldset.line').first().locator('select').first()).toHaveValue('S');
    await owner.goto('/tax/vat'); await expect(owner.getByRole('heading', { level: 1 })).toHaveText('VAT return'); await expect(owner.locator('main')).toContainText('1 sales invoice dated from'); await expect(owner.locator('main')).toContainText('credit it and send it again');
  });
  test('never says it sent something when there is no email, and keeps to what somebody says they sent', async () => {
    await owner.goto('/receivables'); await owner.getByRole('link', { name: /^All/ }).click(); await owner.getByRole('link', { name: /^INV-/ }).first().click();
    await expect(owner.locator('.doc-head .status')).toHaveText('Waiting to be paid'); await expect(owner.locator('.note.hold')).toContainText('This invoice hasn\'t been sent to the customer. Email isn\'t connected. Download it and send it yourself.');
    await owner.goto('/messages'); await expect(owner.locator('.note.hold')).toContainText('Email isn\'t connected, so 1 invoice hasn\'t been sent.');
    await owner.getByRole('link', { name: /^Invoice INV-/ }).click(); await expect(owner.locator('.note.hold')).toContainText('Copy it and send it yourself'); await expect(owner.getByRole('button', { name: 'Send it now' })).toHaveCount(0);
    const paper = owner.getByRole('link', { name: 'The invoice', exact: true }), file = await owner.request.get(await paper.getAttribute('href') as string); expect(file.headers()['content-type']).toBe('application/pdf');
    await owner.getByRole('button', { name: 'I\'ve sent it myself' }).click(); await said(owner, 'Marked as sent by you.'); await expect(owner.locator('.note.hold')).toHaveCount(0);
    await owner.goto('/messages'); await expect(owner.locator('.note.hold')).toHaveCount(0);
  });
  test('lists who to chase when it can\'t remind them, and counts what was said', async () => {
    await owner.goto('/receivables/customers/new'); await owner.getByLabel('Name', { exact: true }).fill('Village Hall Trust'); await owner.getByRole('button', { name: 'Add the customer' }).click(); await said(owner, 'Customer added.'); const theirs = owner.url();
    await owner.getByRole('link', { name: 'New invoice' }).click(); const line = owner.locator('fieldset.line').first(), day = await owner.getByLabel('Date', { exact: true }).inputValue(), ago = (n: number) => new Date(Date.parse(day) - n * 86_400_000).toISOString().slice(0, 10);
    await owner.getByLabel('Date', { exact: true }).fill(ago(20)); await owner.locator('[name=due]').fill(ago(10)); await line.getByLabel('What it is').fill('Bread for the fair'); await line.getByLabel('Price each').fill('40'); await line.locator('select').first().selectOption({ label: 'Outside VAT' }); await line.getByLabel('Account').selectOption({ label: '4000 Sales' });
    await owner.getByRole('button', { name: 'Send the invoice' }).click(); await said(owner, 'posted, but not sent.'); await expect(owner.locator('main')).toContainText('10 days late. Not chased yet. Email isn\'t connected, so NewBooks can\'t remind them.');
    await owner.goto(theirs); await owner.getByRole('button', { name: 'Record that you chased them' }).click(); await owner.getByLabel('How, and what they said').fill('Rang the secretary, who will pay on Friday'); await owner.getByRole('button', { name: 'Save', exact: true }).click(); await said(owner, 'Recorded against everything they owe that is late.');
    await expect(owner.locator('.history')).toContainText('Rang the secretary, who will pay on Friday.'); await owner.getByRole('link', { name: /^INV-/ }).first().click(); await expect(owner.locator('main')).toContainText('Last chased on');
  });
  test('says who to ask when a password is forgotten and email isn\'t set up', async ({ page }) => { await page.goto('/login'); await page.getByRole('link', { name: 'I\'ve forgotten my password' }).click(); await expect(page.getByRole('heading', { level: 1 })).toHaveText('Get back in'); await expect(page.locator('main')).toContainText('Ask whoever manages settings'); });
});
