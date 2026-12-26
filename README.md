# NewBooks

**From requisition to audit, your finance work connected and automated.**

NewBooks is accounting and finance software for UK organisations. It does the work around each transaction: asking, reminding, matching, coding, posting and filing. People step in when something needs judgement.

![A finance manager's home page. It lists what is waiting for them, what is left before November can be closed, and the work NewBooks did for them this week.](docs/images/home.webp)

- [Ten monitors](#ten-monitors)
- [Try it](#try-it)
- [What it does](#what-it-does)
- [What it doesn't do](#what-it-doesnt-do)
- [Running it for real](#running-it-for-real)
- [Working on it](#working-on-it)

## Ten monitors

A department orders ten monitors. Eight arrive. The supplier invoices for ten, then starts chasing.

| When this happens | NewBooks does this |
| --- | --- |
| Someone asks for ten monitors | Checks the budget and suggests the account |
| Their manager approves | Sets the budget aside, raises the order and emails it to the supplier |
| The delivery is due | Reminds the person receiving it to say what arrived, until they do |
| They confirm eight | Moves the cost of eight from commitments to the accounts |
| An invoice for ten arrives by email | Reads it, matches each line, holds it and says why |
| The supplier asks when they'll be paid | Writes a reply that explains the wait, for someone in finance to read and send |
| The last two are confirmed | Matches the invoice again, releases it and posts it |
| Someone prepares a payment run | Picks every invoice that is due and ready. A second person approves the run. |
| The run is approved | Asks somebody to pay it, with a file for the bank to upload or each payment ready to agree there |
| The bank has paid | Records it, matches it on the statement and sends the remittance advice |
| An auditor asks about it | Gathers every document behind it into one download |

Nobody runs a report to find out whether a delivery was confirmed. Each transaction has a trail, and what is missing shows as a gap in it.

![The trail for the monitors: a requisition, an order, eight received, two still to arrive, and an invoice for ten that is held.](docs/images/trail.webp)

Whoever has to confirm the delivery is asked directly, and can answer from a phone.

<img src="docs/images/phone.webp" width="280" alt="Aisha Rahman's home page on a phone. The first thing on it is to confirm what has arrived, because the invoice can't be paid until they do.">

## Try it

You need [Node](https://nodejs.org) 22 or later.

```
npm install
npm run dev
```

Open <http://localhost:3000>. The first start takes about half a minute, because it creates four invented organisations with their books. Then choose whose day to see:

| Person | What to look at |
| --- | --- |
| Grace Okafor, finance manager | What is waiting, and what is left before November can be closed |
| Aisha Rahman, staff | The two missing monitors. Confirm them, and the invoice releases itself. |
| Leah Marsh, staff | A large request that needs one more quote before it goes for approval |
| Marcus Lee, budget holder | What is left to spend, and who has asked for what |
| Priya Nair, finance assistant | The four things that need somebody, out of a week's bills, bank lines and messages |
| Tom Ashworth, management accountant | December's pay, worked out and waiting for one person's hours |
| Helen Calder, chief executive | How the month went, and why |
| Sam Whitlock, auditor | Any transaction, with its evidence |
| Jo Lindqvist, supplier | Why an invoice hasn't been paid yet |
| Naomi Field, at an academy trust | Restricted funds and student bursaries |
| Martha Hollin, who runs a bakery alone | Halfway through moving in from another system |
| Owen Fern, who runs a joinery | About to move in from Xero. Connect it, and NewBooks reads the figures itself. |

Naomi, Martha and Owen are under **More people, a school trust, a bakery and a joiner**.

No email leaves the demonstration. `npm run db:reset` puts it back to the beginning. Stop NewBooks first, because only one program at a time can open its built-in database.

To see it with records of your own, choose **Set up a new organisation** on the sign-in page. [`samples/`](samples) has files for an invented caterer and the steps to move it in.

## What it does

| Area | |
| --- | --- |
| Accounts | Double-entry ledger, journals that can start from last month's and need a second person's approval, bills and income shared over the months they cover, month end with its checks, and financial statements |
| Purchasing | Requisitions, suppliers' quotes side by side, approval limits, orders, deliveries and commitments |
| Paying suppliers | Invoices read and matched line by line, payment runs, files for the bank, payments set up at the bank to be agreed there, remittances and answers to suppliers' questions |
| Getting paid | Invoices, reminders, disputes, credit notes, money given back and matching what customers pay |
| Other currencies | Orders, bills, invoices, payments and bank accounts in 30 other currencies. The books stay in pounds. Rates come from HMRC each month, exchange gains and losses are worked out, and the VAT on services from abroad is entered on both sides |
| Payroll | Pay, PAYE, National Insurance, workplace pensions, sick and family pay, student loans and court orders. Payslips, P45s and P60s go to people by themselves, and every figure shows how it was worked out. Each report for HMRC is ready as soon as pay is approved. |
| Bank | Lines that come from the bank by themselves each morning, or from a statement file. Card payments, fees and payouts from Stripe. Matching, and a cash forecast from what is already known |
| Planning | Budgets, transfers, commitments, forecasts and what-if scenarios |
| Contracts | Notice dates, renewal decisions and licences nobody uses |
| Stock | What is held and what it cost, kept in step with the accounts as goods arrive and are sold. Whatever runs low goes on somebody's list with the request filled in. Counts that a second person accepts |
| Assets | Register, depreciation, checks and disposals |
| Tax | VAT returns that go to HMRC once somebody confirms them, and a corporation tax estimate with every step shown |
| Year end | Yearly accounts for a micro-entity or a small company, made from the ledger and kept exactly as the directors approved them. The company tax return comes from the same figures, with every step and form CT600 box by box. Approved accounts go to Companies House, and NewBooks asks until it has accepted them. |
| Education | Restricted funds, and 16 to 19 bursaries assessed one by one |
| Audit | Evidence for any transaction, samples and requests |
| Moving in | Opening balances and unfinished business from another system, rehearsed until they agree, with a trial copy to use first. From Xero, NewBooks reads the figures itself |

There are 73 reports. All of them download as Excel or CSV. The monthly pack also comes as a PowerPoint presentation.

![The management accounts for November, with the main figures and a written summary that links to the detail.](docs/images/pack.webp)

Each person sees what they need: a budget holder their budget, a supplier their invoices, an auditor the evidence. When something is turned down, whoever asked finds the reason on their list of work. They can change what they sent and ask again without starting over, and whoever decides next sees what was said the first time.

NewBooks also counts the time it saves. The minutes allowed for each job are in Settings, where you can change them.

### Questions

Ask why spending is above budget, which invoices are waiting for a delivery to be confirmed, or what moved in accruals. The answer comes with the records behind it.

![The answer to "Why is expenditure above budget this month?", with the largest differences and the record they came from.](docs/images/ask.webp)

NewBooks answers common questions with its own rules. With Claude connected, people can ask in any wording, and photographed or scanned invoices can be read too. Claude looks things up and explains them. It can't change a record, it sees only what the person asking may see, and tested code works out every amount. If an answer contains a figure that nothing looked up contains, NewBooks points it out.

## What it doesn't do

- **Filing, until it has been registered.** VAT returns and payroll reports only reach HMRC, and accounts only reach Companies House, once whoever runs NewBooks has [registered it with each](docs/connections.md). Neither has tested or approved it. Until that is done, each pay day has to be reported from other software, and accounts filed another way.
- **Bank feeds, until it has been registered.** Lines come from a bank through TrueLayer, which has to give whoever runs NewBooks [live access](docs/connections.md#bank-feed) first. Until then, statements are imported as CSV files.
- **Sending a company tax return.** NewBooks prepares it and you declare it, but [a real one can't be sent yet](docs/connections.md#hmrc-for-corporation-tax). Its form, computation and accounts download together for other software. Nothing goes to the Department for Education.
- **Pensions for teachers and council staff.** Teachers' Pensions and the Local Government Pension Scheme go by bands of salary, which NewBooks doesn't hold. Schools can turn payroll off and keep posting a journal.
- **Moving money by itself.** A person at your bank always agrees a payment. NewBooks makes [a file to upload](docs/uk-rules.md#files-for-the-bank) for Bankline, Santander Connect, HSBCnet or Bacs, and a plain list for any other bank. No bank has taken one yet, so try a small one first. Setting up each payment at the bank needs [registering first](docs/connections.md#payments-at-the-bank). Wages go by file, and payments abroad are made by hand.
- **Direct links to other systems**, apart from a bank, [reading a move from Xero](docs/connections.md#xero) and [card payments from Stripe](docs/connections.md#stripe). The first two need whoever runs NewBooks to register first. Nothing comes straight from HR software, QuickBooks, Sage or any other payment provider. Their records come in as CSV files.
- **Taking payments.** NewBooks reads what Stripe has taken. It doesn't make payment links or charge cards.
- **Stock in more than one place**, batches, serial numbers, and things made from other things. Every item is costed at the average of what was paid. Goods sent back to a supplier are written off by hand.
- **Books in any currency but pounds.** You can buy, sell and hold money in other currencies, but budgets, contracts and the accounts themselves are in pounds.
- **Accounts for anything but a small private company.** Groups, charities, academy trusts and companies that need an audit follow other rules.

[UK rules in NewBooks](docs/uk-rules.md) lists every tax and funding rule it uses, with the source, and the ones it leaves out.

**Before you rely on it:** NewBooks is new. No finance team has run on it yet, no accountant or payroll specialist has reviewed it, and nobody outside the project has tested its security. Run it beside your present system for at least one month end first.

## Running it for real

You need Node 22 or later and PostgreSQL 15 or later. [`.env.example`](.env.example) explains every setting. Copy it to `.env` and fill in the ones you need.

1. Create an empty database and set `DATABASE_URL`.
2. Set `NEWBOOKS_URL` to the address people will use. Emailed links to join, or to choose a password, are only sent when it is set.
3. Build and start it. It creates its tables the first time.

   ```
   npm ci
   npm run build
   npm start
   ```

4. Open `/signup` and set up your organisation. Then set `NEWBOOKS_SIGNUP=off`, unless other organisations should be able to join. Payments, bills and journals need a second person's approval, so [invite one](#people-and-passwords) before you pay anyone. If you run everything by yourself, say so when you set up. You can then approve your own work, and NewBooks records each time you did.
5. Put it behind HTTPS. The sign-in cookie then only travels over HTTPS, and browsers use nothing else for your address for a year. Have your proxy pass on `X-Forwarded-Proto` and `X-Forwarded-For`, and set `NEWBOOKS_HOPS` if there is more than one.
6. Back up the database. Everything is in it, including the files.

If nobody can sign in, `npm run password -- someone@example.com` prints a new password that works once.

To show the demonstration from a database of your own, run `npm run db:migrate` and `npm run db:seed` on an empty one, and set `NEWBOOKS_DEMO=on`. Anyone who can open the page can then sign in as its people, so don't keep real records there.

### People and passwords

People join by a link, from **Settings, People**. It works once, for a week, and whoever opens it chooses a password that nobody else sees. NewBooks emails it when it can. Without email you get the link to pass on, so give it only to the person it is for: whoever has it can join in their place, and can see whether their address already has an account.

Only a finance director can choose who prepares and who approves payments and pay. A finance director on their own can still invite an approver, and a finance manager can invite a budget holder who approves up to the manager's own limit. Both are in the audit trail.

After five wrong passwords for an address, sign-in with it is refused for 15 minutes, except on a browser that person has used before. One place, meaning one internet address, gets 50 wrong passwords in that time. The second limit needs a proxy in front, because without one a visitor can make up where they are.

With email connected, signing up starts with a link sent to the address, and never says whether that address already has an account. Without it, sign-up has to say so.

### Other services

HMRC, Companies House, bank feeds, payments at the bank, Xero and Stripe each want to know who runs NewBooks before they let it in. [Connecting NewBooks to other services](docs/connections.md) has the steps for each. NewBooks works without any of them, and says what somebody has to do by hand instead. Before connecting one, set `NEWBOOKS_KEY`, which locks the keys that services give out.

### Sending email

Set `SMTP_URL` and `MAIL_FROM`. Until both are set, nothing is sent. NewBooks says so on each order, invoice and remittance, so you can download it, send it yourself and mark it as sent. Late customers go on somebody's list to chase. Connecting email later doesn't send what was written before. The demonstration and trial copies never send email.

### Receiving email

Suppliers can email invoices, quotes and questions straight in. You need a mail service that calls a web address for each message. Set `INBOUND_SECRET`, and `INBOUND_DOMAIN` to the domain it receives for. Settings then shows each organisation its own address.

NewBooks understands two formats at `/api/inbound`:

- [Postmark's inbound webhook](https://postmarkapp.com/developer/webhooks/inbound-webhook). Put the secret in the address you give Postmark: `https://any:SECRET@books.example.com/api/inbound`.
- Plain JSON from anything else, with the header `Authorization: Bearer SECRET`. Only `from` is required:

  ```json
  {
    "from": "accounts@supplier.example",
    "to": "a1b2c3d4e5f6@in.example.com",
    "subject": "Invoice 1042",
    "text": "Attached.",
    "id": "a reference, so that sending it twice does nothing",
    "attachments": [{ "name": "1042.pdf", "content": "base64" }]
  }
  ```

### The daily round

Each working day NewBooks reminds people, chases customers, watches contract notice dates and has another go at matching the bank. This runs by itself from Monday to Friday, soon after 7am in London, if the server is awake. If yours sleeps between visits, set `NEWBOOKS_DAILY=off` and `CRON_SECRET`, and have a timer call `/api/cron` each morning with the header `Authorization: Bearer SECRET`. Calling it twice does no harm.

### P45s

HMRC wants its logo on a P45, and sends the picture to software makers who ask for it at sdsteam@hmrc.gov.uk. Save it as a JPEG and set `NEWBOOKS_HMRC_LOGO` to where it is. Without it the forms have everything else on them.

### Claude

Set `ANTHROPIC_API_KEY`. Each organisation then decides in Settings whether to use it, because questions, the records that answer them and invoices are sent to Anthropic, which keeps them for 30 days. To use another model than the one in [`src/server/ai.ts`](src/server/ai.ts), set `NEWBOOKS_MODEL`.

On your own computer you can sign in instead of making a key. Then set `ANTHROPIC_PROFILE=default`, because NewBooks doesn't use a sign-in it hasn't been told about.

```
ant auth login   # or set ANTHROPIC_API_KEY, ant CLI: https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart
```

## Working on it

It is a [Next.js](https://nextjs.org) application in TypeScript. On your own computer it uses [PGlite](https://pglite.dev), which is Postgres inside the Node process, so there is nothing else to install.

| Folder | What is in it |
| --- | --- |
| `src/server/domain` | The rules: buying, paying, getting paid, bank, budgets, tax, month end and the rest |
| `src/server/payroll` | Pay, tax and National Insurance worked out from HMRC's figures, with nothing to do with the database |
| `src/server/filing` | Yearly accounts, the company tax return and its computation, worked out and written the same way |
| `src/server/paying` | The files that banks take in, each to its own layout |
| `src/server/connect` | Other services: their keys, every call to them, and a practice copy of each |
| `src/server/db/migrations` | The tables, and what the database itself refuses |
| `src/server/reports` | Reports, the monthly pack, and explanations of differences |
| `src/server/assistant` | Questions and answers, with and without Claude |
| `src/server/seed` | The demonstration |
| `src/app`, `src/components` | Pages and their parts |
| `tests`, `e2e` | Tests of the rules, and stories acted out in a browser |

```
npm run typecheck
npm test
npm run build && npm run e2e
npm run check:hmrc
npm run check:house
```

`check:hmrc` puts payroll reports and company tax returns through HMRC's own layouts and checks, and `check:house` does the same for what goes to Companies House. Both need [Python with `lxml`](tests/hmrc/README.md). The browser stories need Chromium, which `npx playwright install chromium` fetches. They run on 25 December 2026 whatever the date is, on records of their own.

`TEST_POSTGRES=postgres://user@localhost:5432/postgres npm test` runs the tests on a real server instead. Each file creates its own database there and removes it afterwards.

A few things to keep to:

- **The database has the last word.** It refuses a journal that doesn't balance, a change to a posted one, a posting to a closed month, and any edit to the audit trail. It also refuses a payment run approved by whoever prepared it, unless the run is marked as one person's work.
- **Money is a whole number of pence.** Use `src/lib/money.ts`, never decimals.
- **Changes go through `inTx`.** One organisation's changes happen one after another, so two people can't match or pay the same thing at the same moment. Don't send email or call Claude inside one.
- **Balances come from `ledger_totals`**, which the database keeps up to date for each day. `ledger_lines` is for lists. The tests check that both agree.
- **Claude explains and code calculates.** A new kind of answer needs a lookup that returns its figures.
- **Don't edit a migration that has been released.** Add another.
