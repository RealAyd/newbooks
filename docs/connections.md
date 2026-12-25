# Connecting NewBooks to other services

NewBooks can work with services outside it. None is connected until someone in the organisation agrees to it, under **Settings, Connections**. This page is for whoever runs the server, because most services want to know who that is first.

- [Before any service](#before-any-service)
- [HMRC for VAT](#hmrc-for-vat)
- [HMRC for payroll](#hmrc-for-payroll)
- [What is kept](#what-is-kept)
- [The practice copies](#the-practice-copies)

## Before any service

Set these in `.env`:

| Setting | What it is for |
| --- | --- |
| `NEWBOOKS_KEY` | Locks the keys other services give out before they are stored. `openssl rand -base64 32` makes one. Keep a copy somewhere safe: without it, every service has to be connected again. |
| `NEWBOOKS_URL` | The address people open NewBooks at. Services send people back to `/api/connect/back` on it, and it has to start with `https://`. |

To change `NEWBOOKS_KEY`, put the old one in `NEWBOOKS_KEY_BEFORE` and leave it there for a few days. The daily round locks everything again with the new one.

## HMRC for VAT

Gets the dates returns are due, sends each return once someone confirms it, and shows what HMRC says is owed and has been paid.

**NewBooks hasn't been tested or approved by HMRC.** Until HMRC gives you production access, you can only use its test service. These are the steps:

1. Register on the [HMRC Developer Hub](https://developer.service.hmrc.gov.uk/developer/registration) and add an application for the sandbox. Subscribe it to **VAT (MTD)** and **Test Fraud Prevention Headers**.
2. Add `https://your-address/api/connect/back` to the application as a redirect URI.
3. Set `HMRC_CLIENT_ID` and `HMRC_CLIENT_SECRET` to the application's own, and `HMRC_SANDBOX=on`.
4. Set `NEWBOOKS_PUBLIC_IP` to this server's internet address. If more than one proxy of yours stands in front of it, set `NEWBOOKS_HOPS` to how many.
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

## What is kept

- The keys a service gives out, locked with `NEWBOOKS_KEY`. Disconnecting deletes them. For VAT, people sign in on HMRC's own page and NewBooks never sees their password. For payroll reports they type it into NewBooks, which passes it on and doesn't keep it.
- One line for each call to a service: when, what for, who asked and whether it worked. Lines are deleted after 400 days.
- Each VAT return and payroll report exactly as it was sent, with HMRC's receipt. Nobody can change or delete these.

## The practice copies

The demonstration and trial copies never reach a real service. NewBooks has a small copy of each one inside it, which answers in the same way and forgets nothing it was sent. The tests use the same copies over a real network connection. They were written from each service's published specification, and are no substitute for its own test service.
