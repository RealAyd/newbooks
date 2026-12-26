# Connecting NewBooks to other services

NewBooks can work with services outside it. None is connected until someone in the organisation agrees to it, under **Settings, Connections**. This page is for whoever runs the server, because most services want to know who that is first.

- [Before any service](#before-any-service)
- [HMRC for VAT](#hmrc-for-vat)
- [HMRC for payroll](#hmrc-for-payroll)
- [HMRC for corporation tax](#hmrc-for-corporation-tax)
- [Companies House](#companies-house)
- [Bank feed](#bank-feed)
- [Payments at the bank](#payments-at-the-bank)
- [Xero](#xero)
- [Stripe](#stripe)
- [Exchange rates](#exchange-rates)
- [What is kept](#what-is-kept)
- [The practice copies](#the-practice-copies)

## Before any service

Set these in `.env`:

| Setting | What it is for |
| --- | --- |
| `NEWBOOKS_KEY` | Locks the keys other services give out before they are stored. `openssl rand -base64 32` makes one. Keep a copy somewhere safe: without it, every service has to be connected again. |
| `NEWBOOKS_URL` | The address people open NewBooks at. Services send people back to `/api/connect/back` on it, and it has to start with `https://`. |
| `NEWBOOKS_HOPS` | How many proxies of yours a request passes through, if there is more than one. HMRC and banks are told which address a person is at. |

To change `NEWBOOKS_KEY`, put the old one in `NEWBOOKS_KEY_BEFORE` and leave it there for a few days. The daily round locks everything again with the new one.

## HMRC for VAT

Gets the dates returns are due, sends each return once someone confirms it, and shows what HMRC says is owed and has been paid.

**NewBooks hasn't been tested or approved by HMRC.** Until HMRC gives you production access, you can only use its test service. These are the steps:

1. Register on the [HMRC Developer Hub](https://developer.service.hmrc.gov.uk/developer/registration) and add an application for the sandbox. Subscribe it to **VAT (MTD)** and **Test Fraud Prevention Headers**.
2. Add `https://your-address/api/connect/back` to the application as a redirect URI.
3. Set `HMRC_CLIENT_ID` and `HMRC_CLIENT_SECRET` to the application's own, and `HMRC_SANDBOX=on`.
4. Set `NEWBOOKS_PUBLIC_IP` to this server's internet address.
5. Under **Settings, Connections**, choose **Check what HMRC is told**. HMRC says whether everything it has to know about each device is there.
6. Connect with one of HMRC's [test users](https://developer.service.hmrc.gov.uk/guides/vat-mtd-end-to-end-service-guide/), get the dates and send a return.
7. Write to HMRC at SDSTeam@hmrc.gov.uk within two weeks of testing. It sends two questionnaires, and then decides about production access.
8. With production access, change the two keys to the live ones and leave `HMRC_SANDBOX` empty.

HMRC's [terms of use](https://developer.service.hmrc.gov.uk/api-documentation/docs/terms-of-use) say what it expects of you. Among other things, you need a privacy policy, terms of your own, a test of your security by someone independent, and a named person who is responsible. You also have to tell HMRC within 72 hours if somebody gets at the data. You can't call the software approved by HMRC.

The law has software tell HMRC [which device, address and person](https://developer.service.hmrc.gov.uk/guides/fraud-prevention/) each request comes from. NewBooks sends all of it, except what it can't find out. Tell HMRC which of these you leave out, and why.

| What | When it is left out |
| --- | --- |
| The person's internet address | When they use NewBooks over a private network |
| The port they used | Unless a proxy passes it on in a header, which you name in `NEWBOOKS_PORT_HEADER` |
| Two-step sign-in | Always, because NewBooks doesn't have it |

## HMRC for payroll

Sends HMRC a report for each pay day and each tax month that needs one, and follows its answer.

**NewBooks hasn't been tested or recognised by HMRC for this either.** Payroll reports go to an older service than VAT returns, so it needs an arrangement of its own:

1. Write to HMRC at SDSTeam@hmrc.gov.uk [as a software developer](https://www.gov.uk/government/collections/register-as-a-software-developer). Give your company's name, who to contact and their email address, and say that you want to send PAYE reports in XML. It gives you a vendor ID, and sign-in details for its [test service](https://www.gov.uk/guidance/basic-guide-for-xml-software-developers).
2. Set `HMRC_VENDOR_ID` to the vendor ID and `HMRC_ONLINE_TEST=on`.
3. Set up an organisation with invented people in it, pay them, and send each report with HMRC's test sign-in.
4. When all of them are accepted, leave `HMRC_ONLINE_TEST` empty. Reports that went to the test service no longer count, so anything real is still waiting to be sent.
5. After that, you can ask HMRC to [recognise the software](https://www.gov.uk/government/publications/real-time-information-internet-submissions-generic-technical-specifications). Don't call it recognised before HMRC does.

Without a vendor ID, NewBooks still works out every report. Somebody can send the same figures from other software and record that HMRC has them.

There is nothing to connect. Whoever sends a report types the user ID and password of the HMRC online account each time. NewBooks passes them on and never keeps them, because HMRC [tells software not to](https://developer.service.hmrc.gov.uk/api-documentation/docs/terms-of-use). It can ask for HMRC's answer without them, and goes on asking every ten minutes until it comes.

If the connection fails before HMRC answers, NewBooks doesn't send the report again. It asks HMRC what it has, the next time somebody signs in.

## HMRC for corporation tax

Sends a company tax return with its computation and the accounts, once somebody at the company has declared it, and follows HMRC's answer.

**NewBooks can't send a real company tax return yet, and says so on the return.** The return goes with a computation that has to use tags from a list HMRC publishes. NewBooks writes the computation in [the format HMRC prescribes](https://www.gov.uk/government/publications/hmrc-prescription-of-computations), but its tags haven't been checked against [HMRC's list](https://www.gov.uk/government/publications/taxonomies-accepted-by-hm-revenue-and-customs), because the site that holds the list wasn't answering when this was written. [tests/ct/README.md](../tests/ct/README.md) says how to finish that check and switch sending on.

Until then:

- Every return is worked out, shown box by box, and declared in NewBooks.
- Its form, computation and accounts download together, for filing with other software. Recording that it went that way settles it.
- The demonstration and trial copies send to the practice copy of HMRC, which checks the return against HMRC's own published rules.

What NewBooks sends has been put through [HMRC's layout and rules for form CT600](https://www.gov.uk/government/publications/corporation-tax-technical-specifications-ct600-rim-artefacts), both the set in force now and the set for April 2027. HMRC itself has seen none of it.

When sending is switched on, it uses the same arrangement as payroll: `HMRC_VENDOR_ID`, and `HMRC_ONLINE_TEST=on` for HMRC's test service. Whoever sends a return types an HMRC user ID and password that can file for the company, and NewBooks never keeps them. An accountant in practice is sent as an agent, and anybody else as the company.

## Companies House

Sends the yearly accounts once the directors have approved them, and asks until Companies House has accepted or rejected them.

**NewBooks hasn't been tested by Companies House, and Companies House hasn't authorised it.** Software has to pass Companies House's tests before it gets a reference of its own, and a real filing has to carry that reference. These are the steps:

1. Read Companies House's [notes for software developers](https://www.gov.uk/government/publications/technical-interface-specifications-for-companies-house-software/important-information-for-software-developers-read-first) and apply for a test account with the form linked there. It asks who the main contact is and which filings you want to test, which is accounts.
2. Set `COMPANIES_HOUSE_TEST=on`. NewBooks then marks everything as a test and uses the package reference `0012`, as the test service wants.
3. In an organisation with invented figures, approve a set of accounts. Under **Yearly accounts**, connect with the test presenter ID and code, and send them.
4. Tell Companies House by email, at xml@companieshouse.gov.uk, that you have sent tests. It reviews them by hand, and they stay pending until it has.
5. When it is satisfied, it gives the software a package reference. Set `COMPANIES_HOUSE_PACKAGE` to it and leave `COMPANIES_HOUSE_TEST` empty.

Each organisation then needs three things, which [Companies House explains](https://www.gov.uk/guidance/using-software-to-file-your-companys-information):

| What | Who has it | What NewBooks does with it |
| --- | --- | --- |
| A presenter ID and its authentication code | Whoever files for the company: the company itself, or its accountants. Companies House gives them out with a presenter account. | Asks Companies House whether it knows them, then keeps them locked with `NEWBOOKS_KEY`. They go with every message. |
| The company's authentication code | The company. Companies House sends it to the registered office. | Asks for it each time accounts are sent, passes it on and never keeps it. It stands for the company's signature. |
| An email address, if you want to give one | The presenter | Passes it on. Companies House writes to it when an answer has been waiting to be collected. |

What goes is the copy for the public record, exactly as the directors approved it. A small company or micro-entity can leave its profit and loss account out of that copy, and NewBooks does unless the directors ask for it to be there.

Companies House takes a filing at once or turns it away at once, and what it turns away was never delivered. It then examines what it took, which it says can take up to five days. NewBooks asks about each filing every half hour until there is an answer, and puts a rejection on somebody's list with Companies House's own reason.

If the connection fails before Companies House answers, NewBooks doesn't send the accounts again. It asks Companies House what it has first. Companies House only remembers an outcome for 90 days, so after that somebody has to look on the register and say.

Three things to know before relying on this:

- Companies House says it plans to replace this gateway with a newer service, and has no date for that yet.
- The name of the message is `Accounts`, as in Companies House's own example. Its specification lists the form's name, `AA`, where the others have the message's name. Only the test service can settle which it takes.
- From April 2028, Companies House [will only take accounts from software](https://www.gov.uk/government/news/companies-house-update-to-accounts-filing-from-april-2028). Until then, accounts can also be filed on its website or on paper, and NewBooks can record that they went that way.

## Bank feed

Brings each bank account's lines in every morning, matches what it can, and leaves only the lines it can't explain for a person. A feed only reads, and can't move money.

A bank only lets a firm that the Financial Conduct Authority has authorised read an account. NewBooks reads through [TrueLayer](https://docs.truelayer.com/docs/data-api-basics), which is one. **TrueLayer hasn't tested or approved NewBooks. Until it gives you live access you can only use its sandbox, where the bank is a mock one.** These are the steps:

1. [Create an account in TrueLayer's Console](https://docs.truelayer.com/docs/quickstart-create-a-console-account) and an application in it. It starts in the sandbox.
2. Add `https://your-address/api/connect/back` to the application as a redirect URI.
3. Set `TRUELAYER_CLIENT_ID` and `TRUELAYER_CLIENT_SECRET` to the application's own, and `TRUELAYER_SANDBOX=on`.
4. In Console, [say what the data is used for](https://docs.truelayer.com/docs/data-api-in-console). People read that on TrueLayer's page when they connect a bank.
5. Under **Bank accounts, Bank feeds**, connect a bank. In the sandbox, choose Mock Bank and sign in with one of its [made-up people](https://docs.truelayer.com/docs/mock-users).
6. Ask TrueLayer for live access. With it, change the two keys to the live ones and leave `TRUELAYER_SANDBOX` empty.
7. Ask TrueLayer to look at the page where somebody agrees again, which is **Bank feeds, Let it carry on**. It [has to see that page](https://docs.truelayer.com/docs/ux-for-reconfirmation-of-consent) before it lets an application use it for real. Until it has, each bank has to be connected from the start again every 90 days.

Two more settings, which most servers can leave alone:

| Setting | What it is for |
| --- | --- |
| `TRUELAYER_CLIENT_NAME` | The name TrueLayer knows you by. The page for agreeing again has to say it, and says NewBooks without it. |
| `TRUELAYER_PROVIDERS` | Which banks people are offered. Without it, every UK bank that TrueLayer reaches through open banking, and the mock bank as well in the sandbox. |

What to know before relying on it:

- **A bank lets its accounts be read for 90 days at a time.** NewBooks puts agreeing again on somebody's list two weeks before the end. If nobody does, nothing is asked for after the last day, and the agreement can still be carried on later. The lines from the days between then come at once.
- **When somebody agrees again, TrueLayer is given their name and email address**, because it has to know who agreed. The page says so before they press the button.
- **A bank only lets an account be read a few times a day when nobody is at a screen.** NewBooks reads once each morning. When a person presses **Fetch the latest lines**, the bank is told their internet address, which is how it knows that somebody asked.
- **Each day's lines come one way only.** A bank words a line differently in a file than in a feed, so the same line would be taken twice. Once a bank account has a feed, a statement file only fills in days before the feed began.
- **A bank only gives lines from more than about 90 days back in the first few minutes after somebody signs in to it.** If a feed is asked to start earlier than that and those minutes have passed, NewBooks takes what the bank will give and asks somebody to import a statement file for the rest.
- **Every morning NewBooks compares what the bank says is in the account with what the lines here come to.** If they still differ after three days, it asks somebody to look, because lines are missing or the balance the account began with is wrong.
- Only accounts in pounds are read.
- Pending lines aren't taken, because a bank can still change or drop them.
- NewBooks uses version 1 of TrueLayer's Data API. TrueLayer recommends version 3 for new work, but when this was written version 3 had no way yet to carry an agreement on after 90 days.
- If TrueLayer appoints you as its agent, it wants [a sentence saying so](https://docs.truelayer.com/docs/collect-user-consent) on your website.

## Payments at the bank

Sets up each payment in an approved run at the bank, with the supplier's details filled in. Somebody signs in to the bank and agrees it there, and NewBooks records it once the bank says it has been made. **Nobody needs this to pay suppliers.** Without it they upload a file or type the payments in, and [the files are made without any setting up](uk-rules.md#files-for-the-bank).

These payments also go through [TrueLayer](https://docs.truelayer.com/docs/payments-api-basics), and use the same application as the bank feed. **TrueLayer hasn't tested or approved NewBooks, and live access to payments is for it to give.** These are the steps, after steps 1 to 3 of [the bank feed](#bank-feed):

1. Make a pair of signing keys. TrueLayer [wants every payment signed](https://docs.truelayer.com/docs/sign-your-payments-requests).

   ```
   openssl ecparam -genkey -name secp521r1 -noout -out private.pem
   openssl ec -in private.pem -pubout -out public.pem
   ```

2. In Console, under **Payments, Settings**, upload `public.pem`. Console shows a number for it, called the KID.
3. Set `TRUELAYER_SIGNING_KID` to that number, and `TRUELAYER_SIGNING_KEY` to all of `private.pem`. It can go on one line, with `\n` for each line's end. Keep it out of anything that is shared, because whoever has it can ask for payments in your name.
4. Open an approved run on the day it is to be paid and press **Agree it at the bank**. In the sandbox, choose Mock UK Payments and sign in with one of its [made-up people](https://docs.truelayer.com/docs/test-payments-in-sandbox): `test_executed` pays, and `test_authorisation_failed` doesn't.
5. Ask TrueLayer for live access to payments that go to somebody else's bank account, which it calls single payments to an external account. It will want to know that your organisations pay their suppliers this way. With it, change the keys, upload a public key to the live side as well, and leave `TRUELAYER_SANDBOX` empty.

What to know before relying on it:

- **Only an approved run can be paid**, for the amount and to the account that were approved. A person agrees every payment at the bank. NewBooks can't agree one.
- **Each supplier is agreed separately.** For a long run, a file is quicker.
- **TrueLayer is given the person's name and email address** with each payment, because it has to know who asked. **Settings, Connections** says so.
- **A payment is never asked for twice.** If the connection fails before TrueLayer answers, NewBooks asks again with the same words and the same key, and TrueLayer gives back the payment it already has.
- **While a payment is at the bank, that run can't be paid any other way.** One that nobody agrees ends by itself after fifteen minutes. It can also be stopped until somebody agrees it.
- If somebody pays from another of the organisation's accounts, it is recorded from that one.
- When the bank has paid but NewBooks can't record it, because the month is closed for example, it says so on somebody's list and tries again each day.
- It is for payments in pounds to a sort code and account number. Wages go by file, and payments abroad are made at the bank.

## Xero

For moving in. When a move says it leaves Xero, NewBooks can read the closing trial balance, the suppliers and customers, and each item that was unpaid on the closing day from Xero itself, so that nobody exports files. It only reads. The connection is ended when the balances are loaded.

**Xero hasn't tested or certified NewBooks, and this has only been tried against a practice copy made from [Xero's documentation](https://developer.xero.com/documentation/api/accounting/overview).** Try it with Xero's demo company before a real organisation. These are the steps:

1. Create an app on [Xero's developer site](https://developer.xero.com/app/manage), of the kind for a web app.
2. Give it the redirect URI `https://your-address/api/connect/back`. Xero only takes an https address, apart from `http://localhost` for testing.
3. Set `XERO_CLIENT_ID` and `XERO_CLIENT_SECRET` to the app's own.
4. Start a move under **Move records in**, with Xero as the system that is being left. The move then offers **Connect to Xero**.

What to know before relying on it:

- **It asks Xero for these permissions and no others:** `accounting.reports.trialbalance.read`, `accounting.settings.read`, `accounting.contacts.read`, `accounting.invoices.read`, `accounting.payments.read`, and `offline_access`, which lets it go on reading for a while without the person there. None of them lets anything be changed.
- **Whoever connects has to be able to see reports in Xero.** Xero refuses the trial balance to a standard user without reports, and NewBooks says so.
- **Figures are as they stood at the end of the closing day, not as they are today.** Xero says what is owed now. An invoice that has been paid or credited since the closing day was still owed on it, so NewBooks puts that back from the dates of the payments and credits. The move then checks the unpaid items against the trial balance of the same day, as it does for files. Where Xero's own figures for an item don't add up, the item is named and nothing is guessed.
- **Only an organisation that keeps its books in pounds can be read.** An unpaid item in another currency comes across in pounds at the rate on its invoice. Xero's own reports may value it at the closing day's rate instead, and then the unpaid items differ from the trial balance by that much. Any set of rows can be downloaded from the move, put right and added again as a file, and a file that somebody added is never replaced by a later reading.
- **Not everything is read.** Open orders, uncleared bank items, fixed assets, items in stock, amounts paid in advance, contracts and past transactions are still added as files. Drafts and invoices waiting for approval aren't in Xero's ledger, so they stay behind. A contact who is asked to pay by a rule about the month, such as the 20th of the month after, comes across with 30 days.
- **Xero limits how often an organisation can be read:** sixty questions a minute, and a number each day that depends on [your plan with Xero](https://developer.xero.com/documentation/guides/oauth2/limits/), which also limits how many organisations can connect. A small business takes about twenty questions. NewBooks waits when Xero says to, and says when a day's turns are used up.
- **The connection ends by itself.** When the balances are loaded, when somebody presses **Disconnect**, or when nothing has been read for a month, NewBooks tells Xero to take back the keys and forgets them.
- Reading from QuickBooks, Sage or any other system isn't built. Their figures come in as files.

## Stripe

Brings in everything that changes the balance at Stripe: each card payment, each fee and each payout. An invoice that was paid by card is then marked paid in full, the fee is a cost, and the payout is matched to the line it makes at the bank, so nobody runs a report to explain a payout.

Whoever runs the server registers nothing for this, beyond `NEWBOOKS_KEY`. Each organisation uses a key of its own:

1. At Stripe, [make a restricted key](https://docs.stripe.com/keys/restricted-api-keys) with read access to the balance, balance transactions and charges, and no access to anything else.
2. Under **Bank accounts, Bank feeds**, paste it into **Card payments through Stripe**, and say which bank account Stripe pays out to and the first day to bring in.

**Stripe hasn't reviewed this, and it has only been tried against a practice copy made from [Stripe's API documentation](https://docs.stripe.com/api/balance_transactions).** Try it with a key from a Stripe sandbox first, which starts `rk_test_`.

What to know before relying on it:

- **NewBooks only reads, and won't take a secret key**, which starts `sk_` and could do anything in the account. It can't see what a restricted key was allowed, so give the key no more than read access. The key is kept locked, is never shown again, and is forgotten when Stripe is stopped. Deleting it at Stripe as well makes it worth nothing anywhere.
- **The balance at Stripe is kept as an account of its own**, called Stripe balance, beside the bank accounts. Stripe gives a payment with its fee inside it. Here they are two lines, so that the customer's invoice is paid in full and the fee goes to bank charges by a rule. A payout is a move from that account to the bank account you named, and the bank's own line is matched to it when it arrives, whichever comes first.
- **A payment pays an invoice by itself when it says which.** NewBooks reads the payment's description, and anything filed with it under a name that contains invoice, order or ref, for an invoice number. Failing that it goes by the customer's name and what they owe. Anything else waits for a person, as a line from a bank does, and so do disputed payments. A refund arrives as money out. NewBooks suggests who it went back to when that customer is owed something, so raise a credit note on the invoice it was for first.
- Fees are posted to bank charges with no VAT. Change the rule under **Bank accounts** if yours should go elsewhere.
- Each morning NewBooks compares what Stripe says the balance holds with what the lines here come to, and asks somebody to look if they still differ after three days.
- Only the balance in pounds is read.
- NewBooks doesn't take payments. It makes no payment links and no charges, and the link to Stripe can't move money.
- If the key is deleted at Stripe, NewBooks asks for a new one. With the new one it carries on from the last line it had.
- It was written for the version of Stripe's API dated `2026-12-16.endive`, and says so with every question.

## Exchange rates

There is nothing to set up. Once an organisation switches on another currency, NewBooks asks HMRC each month for the [rates it publishes](https://www.trade-tariff.service.gov.uk/exchange_rates), from `www.trade-tariff.service.gov.uk`. It asks for the whole month's file, so HMRC isn't told which currencies are used or by whom. It does see this server's address and the name NewBooks.

A server that can't reach HMRC asks somebody in finance instead. They can download the file and give it to NewBooks under **Exchange rates**, or type a rate.

## What is kept

- Each payment set up at a bank, as it was asked for, with what became of it. Nobody can change or delete these.
- The keys a service gives out, locked with `NEWBOOKS_KEY`. Disconnecting deletes them. For VAT, people sign in on HMRC's own page and NewBooks never sees their password. For payroll reports and company tax returns they type it into NewBooks, which passes it on and doesn't keep it. The same goes for the company's authentication code at Companies House. For a bank, people sign in on TrueLayer's page and at the bank itself, and NewBooks never sees what they sign in with. The same goes for Xero. A key from Stripe is pasted in once, kept locked with `NEWBOOKS_KEY`, and never shown again.
- One line for each call to a service: when, what for, who asked and whether it worked. Lines are deleted after 400 days.
- Each VAT return, payroll report, company tax return and set of accounts exactly as it was sent, with the receipt or the answer. Nobody can change or delete these. The accounts are kept with the company's authentication code struck out.

## The practice copies

The demonstration and trial copies never reach a real service. NewBooks has a small copy of each one inside it, which answers in the same way and forgets nothing it was sent. The tests use the same copies over a real network connection. They were written from each service's published specification, and are no substitute for its own test service.
