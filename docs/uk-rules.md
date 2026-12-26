# UK rules in NewBooks

These are the tax and funding rules NewBooks works from, where each one comes from, and what it leaves to you.

**Every page linked here was read on 25 or 26 December 2026.** Rules change. Check them again before you rely on a figure, and at least every April and after each Budget. NewBooks gives estimates and working papers, not tax or accounting advice. It can send VAT returns and payroll reports to HMRC and yearly accounts to Companies House, once whoever runs it has [registered it there](connections.md). It prepares the company tax return, but [can't send a real one yet](connections.md#hmrc-for-corporation-tax). It sends nothing to the Department for Education.

- [VAT](#vat)
- [Other currencies and other countries](#other-currencies-and-other-countries)
- [Corporation tax estimate](#corporation-tax-estimate)
- [Yearly accounts](#yearly-accounts)
- [Company tax return](#company-tax-return)
- [Payroll](#payroll)
- [Academies and colleges in England](#academies-and-colleges-in-england)
- [Files for the bank](#files-for-the-bank)
- [Not handled](#not-handled)
- [Changing a rule](#changing-a-rule)

## VAT

| Rule | What NewBooks does | Source |
| --- | --- | --- |
| The standard rate is 20%, the reduced rate 5% and the zero rate 0%. Some sales are exempt. | Each line has one of these, or is outside VAT. | [VAT rates](https://www.gov.uk/vat-rates) |
| A return has nine boxes. Box 6 is all sales without VAT, including zero-rated and exempt ones. Box 7 is all purchases and expenses without VAT. | Works out boxes 1 and 3 to 7 by invoice date, and lists every document behind them. It checks them against the VAT accounts, and won't finalise a return that differs. Boxes 2, 8 and 9 are nil, unless you entered them from earlier software. | [Notice 700/12](https://www.gov.uk/guidance/how-to-fill-in-and-submit-your-vat-return-vat-notice-70012) |
| The return and payment are due one calendar month and seven days after the period ends. | Shows that date. | [Notice 700/12](https://www.gov.uk/guidance/how-to-fill-in-and-submit-your-vat-return-vat-notice-70012) |
| Something missed from an earlier return can go on the current one if the net error is £10,000 or less, or if it is between £10,000 and £50,000 and no more than 1% of box 6. Bigger errors are reported separately. | Puts an invoice that arrives late on the next return, and says how many there are. It warns when the VAT on late sales is over those limits, because that has to go to HMRC separately. A late purchase isn't an error. | [Notice 700/45](https://www.gov.uk/guidance/how-to-correct-vat-errors-and-make-adjustments-or-claims-vat-notice-70045) |
| Returns are sent through Making Tax Digital, with whole pounds in boxes 6 to 9 and HMRC's declaration confirmed each time. | Sends exactly the nine figures that were finalised, with the pence left off boxes 6 to 9, and keeps HMRC's receipt. It never sends the same return twice, and asks HMRC what it holds when an answer is lost. | [VAT (MTD) API](https://developer.service.hmrc.gov.uk/api-documentation/docs/api/service/vat-api/1.0) |
| Software has to tell HMRC about the device, address and person behind each request. | Sends what HMRC's specification asks for, and leaves out what it can't know. | [Fraud prevention](https://developer.service.hmrc.gov.uk/guides/fraud-prevention/) |
| A late return adds a penalty point, and enough points bring a £200 penalty. | Raises a task to finalise each return the day after its period ends, and another to send it. | [Penalty points](https://www.gov.uk/guidance/penalty-points-and-penalties-if-you-submit-your-vat-return-late) |
| A return covers the whole period, even if you changed software part-way through. | Asks for the figures from the earlier software, and won't finalise the return without them. | [Notice 700/12](https://www.gov.uk/guidance/how-to-fill-in-and-submit-your-vat-return-vat-notice-70012) |
| VAT on business entertainment can't normally be reclaimed. | Keeps the VAT on client entertaining in its cost. | [BIM31555](https://www.gov.uk/hmrc-internal-manuals/business-income-manual/bim31555) |
| Selling equipment the business owned is normally a sale with VAT on it. | Asks for the VAT in the price when an asset is sold, and puts the sale in boxes 1 and 6. | [Notice 700, section 9](https://www.gov.uk/guidance/vat-guide-notice-700) |
| Only someone registered for VAT can issue a VAT invoice or reclaim VAT. | Without a VAT number, sales can't have VAT on them. The VAT on purchases becomes part of what they cost, everywhere: budgets, orders, accruals and approval limits. | [Notice 700](https://www.gov.uk/guidance/vat-guide-notice-700) |
| You must register when taxable sales in the last 12 months go over £90,000, within 30 days of the end of that month. You must also register if you expect to go over it in the next 30 days alone. | Adds up the last 12 months every working day, leaving out exempt sales, and gives the finance director a task when they pass the limit. An academy's or charity's income accounts hold grants and donations too, so there it counts only what was invoiced. It can't know what you expect to sell, so watch the second test yourself. | [Register for VAT](https://www.gov.uk/register-for-vat) |
| HMRC can agree an exception if the limit was passed only for a time. | Records the reason, and asks again if sales fall back and pass the limit a second time. | [Register for VAT](https://www.gov.uk/register-for-vat) |
| You charge and reclaim VAT from your effective date of registration. | When you enter the number and that date, VAT on purchase invoices since then moves out of the cost and onto the first return. The return points out sales invoices sent without VAT, and payments coded from the bank, since then. | [How to register](https://www.gov.uk/register-for-vat/how-register-for-vat) |
| An academy that isn't registered claims VAT back on form VAT126. A claim covers whole calendar months, and one under £100 has to cover at least 12 months. | Prepares a claim instead of a return, with the list of invoices the form asks for. | [Claim a VAT refund if you aren't registered](https://www.gov.uk/guidance/claim-a-vat-refund-as-an-organisation-not-registered-for-vat) |
| VAT you reclaimed on a bill has to go back if the bill is still unpaid six months after it was due. You reclaim it when you pay. | **Warns only.** The return says how many bills there are and what the VAT comes to. Someone checks the facts and posts a journal. | [Notice 700/18, section 4](https://www.gov.uk/guidance/relief-from-vat-on-bad-debts-notice-70018) |
| VAT on a debt you have written off can be claimed once it is six months past due. | **Warns only**, in the same way. | [Notice 700/18, section 2](https://www.gov.uk/guidance/relief-from-vat-on-bad-debts-notice-70018) |
| Making exempt sales can limit the VAT you reclaim. | **Warns only.** The return says what the exempt sales come to. | [Notice 706](https://www.gov.uk/guidance/partial-exemption-vat-notice-706) |

## Other currencies and other countries

The books are kept in pounds. A bill, an invoice or a bank account in another currency keeps its own amounts beside the pounds, and the pounds are never worked out again.

| Rule | What NewBooks does | Source |
| --- | --- | --- |
| Amounts on a VAT return are in pounds. They can be worked out at the market selling rate on the day, or at the rate HMRC publishes for the month if you use it for everything of the same kind. You can't go back from HMRC's rate without its agreement. | Reads HMRC's rates each month and uses them, by the date on the document. Somebody can type another rate, which counts from its day to the end of that month. **It's for you to keep to one method.** | [Notice 700, 7.6](https://www.gov.uk/guidance/vat-guide-notice-700), [HMRC's exchange rates](https://www.trade-tariff.service.gov.uk/exchange_rates) |
| An invoice in another currency for something sold in the UK has to show the total VAT in pounds. | Shows it on the invoices you send. When a supplier's invoice says what its VAT is in pounds, that amount is used. | [Notice 700, 16.4](https://www.gov.uk/guidance/vat-guide-notice-700) |
| Most services a business buys from abroad fall under the reverse charge. The buyer owes the VAT as if it had sold them to itself, and reclaims it under the usual rules. | Works it out at 20%, whatever the service, and enters it in boxes 1 and 4, with the value in boxes 6 and 7. If the VAT can't be reclaimed, it becomes part of the cost. | [Notice 741A, section 5](https://www.gov.uk/guidance/vat-place-of-supply-of-services-notice-741a), [Notice 700/12](https://www.gov.uk/guidance/how-to-fill-in-and-submit-your-vat-return-vat-notice-70012) |
| Services from abroad count towards the limit for registering. | Adds them to the last 12 months. | [Notice 741A, 5.7](https://www.gov.uk/guidance/vat-place-of-supply-of-services-notice-741a) |
| Most services sold to a business abroad are outside UK VAT. | Charges none, says on the invoice that the customer accounts for it, and puts the value in box 6. | [Notice 741A](https://www.gov.uk/guidance/vat-place-of-supply-of-services-notice-741a), [Notice 700/12](https://www.gov.uk/guidance/how-to-fill-in-and-submit-your-vat-return-vat-notice-70012) |
| Goods sent abroad are zero-rated if they leave in time, usually within three months, and you keep the evidence. | Starts these lines at the zero rate. **It doesn't ask for the evidence or follow the dates.** | [Notice 703, section 3](https://www.gov.uk/guidance/vat-on-goods-exported-from-the-uk-notice-703) |
| VAT on imported goods can be postponed. It then goes in boxes 1 and 4 of the return, from HMRC's monthly statement, and the value of the goods goes in box 7. | Asks for the figure on each month's statement and enters it on both sides. The return warns when goods from abroad were bought and no figure is there. | [Accounting for import VAT](https://www.gov.uk/guidance/complete-your-vat-return-to-account-for-import-vat) |
| Money owed, due or held in another currency is shown at the closing rate, and the difference goes to profit or loss. | Works it out at each month end and posts it when you ask. Without a rate for the last day, it uses HMRC's for the month after, which is set about a week earlier. For bills and invoices it comes out again the next day. | FRS 102, sections 30.7 to 30.10; FRS 105, sections 25.3 to 25.6 |
| A rate that is close to the one on the day can be used, such as an average for the month, unless rates are moving a lot. | Uses the month's rate until somebody types one. **It doesn't judge whether rates are moving too much.** | FRS 102, section 30.8; FRS 105, section 25.4 |

## Corporation tax estimate

For companies only. It starts from the profit in the ledger, plus the budget for the months still to come, and shows each step with the accounts behind it.

| Rule | What NewBooks does | Source |
| --- | --- | --- |
| 19% on profits up to £50,000 and 25% above £250,000. Between them, 25% less marginal relief of 3/200 of the distance to £250,000. | The same, for every year from 1 April 2023. | [Rates and allowances](https://www.gov.uk/government/publications/rates-and-allowances-corporation-tax/rates-and-allowances-corporation-tax) |
| Those limits are divided by the number of associated companies plus one. | The same, once you say how many there are. | [Marginal relief](https://www.gov.uk/guidance/corporation-tax-marginal-relief) |
| If the rates change part-way through a year, the profit is shared out by days. | The same. | [CTM01405](https://www.gov.uk/hmrc-internal-manuals/company-taxation-manual/ctm01405) |
| Tax is due nine months and one day after the year ends, and the return 12 months after. | Shows both dates. | [Pay corporation tax](https://www.gov.uk/pay-corporation-tax), [company tax returns](https://www.gov.uk/company-tax-returns) |
| Above £1.5 million of profit, shared with associated companies, tax is normally paid in instalments. | **Says so, and gives no dates or amounts.** | [Large companies](https://www.gov.uk/guidance/corporation-tax-paying-in-instalments) |
| Depreciation isn't an allowable cost. | Adds it back, with profits and losses on assets sold. | [BIM42215](https://www.gov.uk/hmrc-internal-manuals/business-income-manual/bim42215) |
| Business entertainment and fines aren't allowable. Entertaining your own staff can be. | Adds back client entertaining, fines, and any other account you mark this way. | [BIM45000](https://www.gov.uk/hmrc-internal-manuals/business-income-manual/bim45000), [BIM45033](https://www.gov.uk/hmrc-internal-manuals/business-income-manual/bim45033), [BIM42515](https://www.gov.uk/hmrc-internal-manuals/business-income-manual/bim42515) |
| The annual investment allowance covers up to £1 million of equipment a year. Cars don't qualify. | Takes off what was spent on equipment and furniture. It assumes there are no cars, and says so. | [Annual investment allowance](https://www.gov.uk/capital-allowances/annual-investment-allowance) |
| The main pool is written down by 18% a year before 1 April 2026 and 14% from then. A year that includes both uses a mixture, rounded up to two decimal places. The Budget of autumn 2026 announced 12% from 1 April 2027, which isn't law yet. | The same, once you enter the pool from your last return. An estimate for a year that goes past 31 March 2027 uses the 12%, and says that it was only announced. | [Rates and pools](https://www.gov.uk/work-out-capital-allowances/rates-and-pools), [hybrid rate](https://www.gov.uk/guidance/calculate-your-hybrid-rate-of-writing-down-allowance), [the cut to 12%](https://www.gov.uk/government/publications/reduce-the-main-rate-writing-down-allowance-and-increase-the-main-rate-first-year-allowance) |

**Not settled:** whether spending on leasehold improvements qualifies for the annual investment allowance. Some of it may, so NewBooks leaves it out and says so on the estimate.

## Yearly accounts

For private limited companies that are small enough to need no audit. NewBooks makes the accounts from the ledger, asks what the ledger can't know, and keeps them exactly as the directors approved them. Nobody at NewBooks is an accountant looking at your figures: the directors are responsible for the accounts, and should have them read by one if anything in them is unusual.

| Rule | What NewBooks does | Source |
| --- | --- | --- |
| A company is a micro-entity if it meets two of these: turnover up to £1 million, assets up to £500,000 before anything is taken off, and up to 10 people. It is small with two of: £15 million, £7.5 million and 50 people. Years that began before 6 April 2025 have lower limits. | Works out which the company is, and says so. The turnover limit is shared out by days when the period isn't a year. | Companies Act 2006, sections [382](https://www.legislation.gov.uk/ukpga/2006/46/section/382) and [384A](https://www.legislation.gov.uk/ukpga/2006/46/section/384A); [SI 2024/1303](https://www.legislation.gov.uk/uksi/2024/1303/made) |
| A company keeps the size it had until it has been the other side of the limits two years running. | The same. When the limits change, last year is judged by the new ones as well. | The same sections |
| Some companies can't use these rules whatever their size, such as public companies and those in banking or insurance. | Asks. It makes no accounts for them, or for a charity or any company in a group. | Sections [384](https://www.legislation.gov.uk/ukpga/2006/46/section/384) and [384B](https://www.legislation.gov.uk/ukpga/2006/46/section/384B) |
| A micro-entity's accounts follow FRS 105. A small company's follow Section 1A of FRS 102. | Makes either. A micro-entity gets a balance sheet with its notes at the foot, and a profit and loss account. A small company also gets a directors' report, its accounting policies, and notes on people, tax, dividends, fixed assets, debtors, creditors, share capital, leases, loans to directors, commitments and related parties. | [FRS 105](https://www.frc.org.uk/documents/7662/FRS_105_September_2024_V7owJHN.pdf), [FRS 102](https://www.frc.org.uk/documents/7668/FRS_102_September_2024_tmKYWO6.pdf); [SI 2008/409](https://www.legislation.gov.uk/uksi/2008/409) for the layouts |
| A small company puts most leases in its balance sheet, for periods that begin on or after 1 January 2026. Before that, and always for a micro-entity, only finance leases go there. | **Asks which kind of lease there is, and stops if one belongs in the balance sheet.** It doesn't work out the figures. Short leases and leases of cheap things are shown in a note. | The same editions of FRS 102 and FRS 105 |
| Stock is shown at what it cost, or at what it would sell for less the cost of selling it, if that is lower. | Costs every item at the average of what was paid. Somebody has to say when it would fetch less. NewBooks writes the difference off, remembers it, and lets no more than that be put back. | FRS 102, sections 13.4, 13.18 and 27.2 to 27.4; FRS 105, sections 10.3 and 10.17 |
| A small company's accounts say how the cost of stock was worked out. | Puts it in the accounting policies, where NewBooks keeps the stock. | FRS 102, section 13.22 |
| A small company shows deferred tax. A micro-entity can't. | Works out the tax on the difference between capital allowances and depreciation, and posts it when you ask. | FRS 102, section 29; FRS 105, section 24 |
| A small company needs no audit unless its shareholders ask for one. The balance sheet has to say so, in set words. | Puts the statements in. It makes no accounts for a company that needs an audit. | Sections [475](https://www.legislation.gov.uk/ukpga/2006/46/section/475), [476](https://www.legislation.gov.uk/ukpga/2006/46/section/476) and [477](https://www.legislation.gov.uk/ukpga/2006/46/section/477) |
| A company with nothing to account for in the year is dormant, and has its own audit exemption. | Makes dormant accounts when you say nothing happened, and warns if the books say otherwise. | Sections [480](https://www.legislation.gov.uk/ukpga/2006/46/section/480) and [1169](https://www.legislation.gov.uk/ukpga/2006/46/section/1169) |
| Every loan to a director is shown, even one that was paid back in the year. | Finds them in the ledger, and checks them against what you say. | Section [413](https://www.legislation.gov.uk/ukpga/2006/46/section/413) |
| The board approves the accounts and a director signs the balance sheet. | Records the day and the director. From then on the accounts can't change, unless somebody takes the approval back and says why. Months of that year with nothing in them are closed at the same time. | Section [414](https://www.legislation.gov.uk/ukpga/2006/46/section/414) |
| A private company's accounts reach Companies House within nine months of the year end. First accounts for more than a year have 21 months from the day the company was formed, or three months from their end if that is later. | Shows the day, and keeps the work on somebody's list until Companies House has the accounts. | Section [442](https://www.legislation.gov.uk/ukpga/2006/46/section/442); [Companies House's guide](https://www.gov.uk/government/publications/filing-your-companies-house-accounts/life-of-a-company-part-1-accounts) |
| Accounts that Companies House rejects after that day are late, and there is a penalty. | Says so where the accounts are sent. It doesn't work out the penalty. | The same guide |
| A small company or a micro-entity can leave its profit and loss account, and its directors' report, off the public record. | Leaves them out of the copy for Companies House unless you ask for them to be there. That copy says how it was delivered, in the words the law asks for. | Section [444](https://www.legislation.gov.uk/ukpga/2006/46/section/444); [Companies House on its plans](https://www.gov.uk/government/news/companies-house-update-to-accounts-filing-from-april-2028) |
| Companies House and HMRC take accounts as pages that computers can read as well as people, tagged with names from the Financial Reporting Council's list. | Tags them with the list for 2026. Sample accounts of every kind go through an independent checker with both sets of rules switched on, and [tests/accounts](../tests/accounts/README.md) says how. | [The taxonomies](https://www.frc.org.uk/library/standards-codes-policy/accounting-and-reporting/frc-taxonomies/); [what HMRC accepts](https://www.gov.uk/government/publications/taxonomies-accepted-by-hm-revenue-and-customs) |
| From April 2028, Companies House takes accounts from software only. | [Sends them](connections.md#companies-house), once whoever runs NewBooks has been through Companies House's tests. Until then it records that they were filed another way. | [Companies House on its plans](https://www.gov.uk/government/news/companies-house-update-to-accounts-filing-from-april-2028) |

**Not settled:** which kinds of company Companies House's own checks will turn away. The pages pass the published rules, and only its test service can show the rest.

## Company tax return

For the same companies. The return starts from the profit in the approved accounts, so the two always agree. NewBooks shows each step, the accounts behind it, and form CT600 box by box, and somebody at the company declares it before it can go anywhere.

| Rule | What NewBooks does | Source |
| --- | --- | --- |
| A return covers no more than 12 months. Accounts for longer need two: the first 12 months, and the rest. | Makes both. Trading profit is shared between them by days, and each has its own allowances, limits and dates. | [Company tax returns](https://www.gov.uk/company-tax-returns); [the guide to the return](https://www.gov.uk/guidance/the-company-tax-return-guide) |
| What the accounts call a cost isn't always one for tax. | Takes each account for what its name and place in the chart say it is, and you change any it has wrong, with a reason. It knows depreciation, entertaining, fines, gifts to charity, leased cars, fees that can't be deducted, pay and pension contributions that weren't paid in time, and the costs of letting property. | [BIM42215](https://www.gov.uk/hmrc-internal-manuals/business-income-manual/bim42215), [BIM45000](https://www.gov.uk/hmrc-internal-manuals/business-income-manual/bim45000) |
| Interest, rent and the trade are taxed apart, and gifts to charity come off the total. | The same. Dividends from other companies aren't taxed, but count when the rate is chosen. | [The guide to the return](https://www.gov.uk/guidance/the-company-tax-return-guide); [gifts to charity](https://www.gov.uk/tax-limited-company-gives-to-charity); [CTM03915](https://www.gov.uk/hmrc-internal-manuals/company-taxation-manual/ctm03915) |
| The limits for the small rate and marginal relief are shared with associated companies, and shrink for a short period. | The same, once you say how many there are. | [CTM03930](https://www.gov.uk/hmrc-internal-manuals/company-taxation-manual/ctm03930), [CTM03935](https://www.gov.uk/hmrc-internal-manuals/company-taxation-manual/ctm03935) |
| Up to £1 million of equipment a year can be claimed in one go. The limit is shared with companies under the same control, and shrinks for a short period. | Claims it for what the asset register says was bought. You say what each thing is: ordinary equipment, something for the special rate, a car, or nothing that qualifies. | [Annual investment allowance](https://www.gov.uk/capital-allowances/annual-investment-allowance); [CA23085](https://www.gov.uk/hmrc-internal-manuals/capital-allowances-manual/ca23085) |
| The main pool is written down by 18% a year before 1 April 2026 and 14% from then, and the special rate pool by 6%. A pool of £1,000 or less can be written off. What is sold comes off its pool, up to what it cost. | The same, with the rates mixed by days where they change. The pools carry from one return to the next. No return can be finished for a period that goes past 31 March 2027, because [the cut to 12%](https://www.gov.uk/government/publications/reduce-the-main-rate-writing-down-allowance-and-increase-the-main-rate-first-year-allowance) isn't law yet. | [CA23220](https://www.gov.uk/hmrc-internal-manuals/capital-allowances-manual/ca23220), [CA23225](https://www.gov.uk/hmrc-internal-manuals/capital-allowances-manual/ca23225), [CA23250](https://www.gov.uk/hmrc-internal-manuals/capital-allowances-manual/ca23250), [the mixed rate](https://www.gov.uk/guidance/calculate-your-hybrid-rate-of-writing-down-allowance) |
| A new car with no emissions is written off in full. Other cars go in the main pool or the special rate pool by their emissions. | The same, once you say which the car is. | [Business cars](https://www.gov.uk/capital-allowances/business-cars) |
| A trading loss goes forward against later profits. Up to £5 million a year of earlier losses can be used without limit. | Carries the loss forward and uses it, when you ask. **It stops above the £5 million**, and doesn't carry a loss back. | [Carrying losses forward](https://www.gov.uk/guidance/carry-forward-corporation-tax-losses); [CTM05130](https://www.gov.uk/hmrc-internal-manuals/company-taxation-manual/ctm05130) |
| A company controlled by a few people pays tax on money its directors or owners still owe it nine months after the period ends: 33.75%, or 35.75% for money lent from 6 April 2026. | Works it out from what you say was lent and repaid, on the extra page CT600A. | [Directors' loans](https://www.gov.uk/directors-loans/you-owe-your-company-money); [CTM61505](https://www.gov.uk/hmrc-internal-manuals/company-taxation-manual/ctm61505) |
| HMRC's service doesn't know the 35.75% rate until 6 April 2027. | Holds a return with such a loan back until that day, and says why. | [Changes to HMRC's service](https://www.gov.uk/guidance/changes-and-issues-affecting-the-corporation-tax-online-service) |
| For periods that begin on or after 1 April 2026, HMRC's service wants the allowance for cars with no emissions in a different box of the form. | Uses the box HMRC says to. | The same page |
| The return goes with the accounts and a computation, both tagged for computers. | Attaches the accounts the directors approved, and a computation in the format HMRC prescribes. **The computation's tags haven't been checked against HMRC's list**, so a real return can't be sent. | [Computations](https://www.gov.uk/government/publications/hmrc-prescription-of-computations) |
| Somebody declares that the return is right. | Shows HMRC's words, takes the name of whoever declared it and what they are, and keeps the return exactly as it then was. | [The guide to the return](https://www.gov.uk/guidance/the-company-tax-return-guide) |

Every sample return is checked against [HMRC's own layout and rules](https://www.gov.uk/government/publications/corporation-tax-technical-specifications-ct600-rim-artefacts) for form CT600, with `npm run check:hmrc`, and returns that are wrong on purpose have to be refused for the right reason.

## Payroll

NewBooks holds HMRC's figures for whole tax years. It has the one from 6 April 2026 to 5 April 2027, and won't work out pay for a day after that until the next year's have been added.

### Tax and National Insurance

| Rule | What NewBooks does | Source |
| --- | --- | --- |
| Income Tax depends on the tax code and on pay so far in the year, or on this week or month alone. | Follows HMRC's own method for software step by step, with its rounding, for UK, Scottish and Welsh codes. The tests compare it with HMRC's published tables and worked examples. | [Tax table routines](https://www.gov.uk/government/publications/payroll-technical-specifications-income-tax), [Tables A](https://www.gov.uk/government/publications/tables-a-pay-adjustment-tables), [rates and thresholds](https://www.gov.uk/guidance/rates-and-thresholds-for-employers-2026-to-2027) |
| No more than half of what somebody is paid can go in tax. | The same. | [Employer further guide, CWG2](https://www.gov.uk/government/publications/cwg2-further-guide-to-paye-and-national-insurance-contributions) |
| National Insurance is worked out on each pay period by itself, by category letter. | Chooses the letter from why they aren't on the usual rate and their age, and changes it when they reach 21, 25 or State Pension age. Half a penny or less is dropped. | [National Insurance specification](https://www.gov.uk/government/publications/payroll-technical-specifications-national-insurance), [State Pension age](https://www.gov.uk/government/publications/state-pension-age-timetable/state-pension-age-timetable) |
| A director's National Insurance is worked out on the year so far. It can be worked out like other people's until the last payment of the year, if they agree. | Both ways. For a director appointed with one week of the year left, HMRC's leaflet CA44 and its software specification differ by £1 on one threshold. NewBooks follows the specification. | [CA44](https://www.gov.uk/government/publications/ca44-national-insurance-for-company-directors) |
| Pay that falls due on a day the banks are closed counts as paid on the usual day. | Sends the money on the last working day before, and works out the tax for the usual day. One-off bank holidays aren't known. | [CWG2](https://www.gov.uk/government/publications/cwg2-further-guide-to-paye-and-national-insurance-contributions) |
| Employment Allowance takes up to £10,500 a year off the employer's National Insurance. It is claimed again each tax year, and some employers can't have it. An employer who stops the claim loses all of it since 6 April. | Uses it as the year goes on, once you say that you qualify, and claims it once in each tax year. If you stop, the next pay run adds back what the year has had. HMRC's layout for the claim no longer asks about state aid. | [Employment Allowance](https://www.gov.uk/claim-employment-allowance), [how to claim](https://www.gov.uk/claim-employment-allowance/how-to-claim) |
| The Apprenticeship Levy is 0.5% of the pay bill so far in the tax year, less an allowance of £15,000 a year that builds up month by month. | Works it out the way HMRC tells software to: the 0.5% and the levy are cut to the pound, and each month's share of the allowance to the penny. You say that you pay it, and how much of the allowance is yours if you share it. | [Rates and thresholds](https://www.gov.uk/guidance/rates-and-thresholds-for-employers-2026-to-2027), [guidance for software](https://www.gov.uk/government/publications/payroll-technical-specifications-apprenticeship-levy/apprenticeship-levy-guidance-for-software-developers) |
| PAYE has to reach HMRC by the 22nd after each tax month, or each quarter if HMRC agrees. | Says how much, when and which reference to use. | [Paying HMRC](https://www.gov.uk/running-payroll/paying-hmrc), [pay employers' PAYE](https://www.gov.uk/pay-paye-tax) |
| There is a minimum wage for each age. It covers a director only if they have a contract of employment. | Points out anybody whose pay for the hours they work comes to less, and says when that depends on a director's contract. It can't know about unpaid time. | [Rates and thresholds](https://www.gov.uk/guidance/rates-and-thresholds-for-employers-2026-to-2027), [HMRC's manual on directors](https://www.gov.uk/hmrc-internal-manuals/national-minimum-wage-manual/nmwm05140) |

### Starting, leaving and the year end

| Rule | What NewBooks does | Source |
| --- | --- | --- |
| Somebody new is taxed from their P45, or from the statement they choose on HMRC's starter checklist. | Asks for one or the other, and sets the code HMRC says to use. | [New employees](https://www.gov.uk/new-employee/employee-information), [starter checklist](https://www.gov.uk/guidance/starter-checklist-for-paye) |
| Everybody who leaves is given a P45, once. Pay after that is taxed on code 0T. | Makes the P45 in HMRC's layout, on three pages, and won't make a second one. HMRC's logo has to be on it. You ask HMRC for the picture, and name the file in `NEWBOOKS_HMRC_LOGO`. | [Leaving](https://www.gov.uk/employee-leaving), [P45 specification](https://www.gov.uk/government/publications/paye-draft-forms-p45), [CWG2](https://www.gov.uk/government/publications/cwg2-further-guide-to-paye-and-national-insurance-contributions) |
| Somebody who died has no P45, and no National Insurance is due on what is paid afterwards. | The same, once you say what happened. | [CWG2](https://www.gov.uk/government/publications/cwg2-further-guide-to-paye-and-national-insurance-contributions) |
| Everybody working for you on 5 April is given a P60 by 31 May. A corrected one is marked "Replacement". | Makes them from 6 April, sends them to people it can reach and lists the rest to print. | [Payslips and P60s](https://www.gov.uk/payroll-annual-reporting), [P60 specification](https://www.gov.uk/government/publications/paye-draft-forms-specifications-for-substitute-forms-p60) |
| A payslip shows pay before and after deductions, each deduction, and the hours when pay depends on them. It is given on or before pay day. | The same. Each figure also shows how it was worked out. | [Payslips](https://www.gov.uk/payslips) |

The words on the P45 and P60 are Crown copyright.

### Reporting pay to HMRC

| Rule | What NewBooks does | Source |
| --- | --- | --- |
| Every payment is reported on or before pay day. A report that goes later says why. | Has the report ready once pay is approved, and puts sending it on somebody's list. After pay day it asks for the reason. | [Reporting to HMRC](https://www.gov.uk/running-payroll/reporting-to-hmrc), [what to report](https://www.gov.uk/guidance/what-payroll-information-to-report-to-hmrc) |
| Reports that are late or missing can cost £100 to £400 a month, by how many people you employ. HMRC charges nothing the first time in a tax year, or when a new employer reports within 30 days. A report within three days of pay day costs nothing unless that happens often. | Says when each report is due. | [Not reporting on time](https://www.gov.uk/guidance/what-happens-if-you-dont-report-payroll-information-on-time) |
| HMRC wants a summary by the 19th after a tax month in which nobody was paid. The summary also reclaims family pay, claims Employment Allowance and gives the Apprenticeship Levy. | Works out what each month needs, and puts all of it in one summary. | [Reporting to HMRC](https://www.gov.uk/running-payroll/reporting-to-hmrc) |
| A mistake is put right with the difference, and with the right totals since 6 April. Once the tax year is over, only the totals change. | When a run HMRC knows about is cancelled, the next report gives the difference, and only for the people it touches. Nothing goes if the new run comes to the same. | [Payroll errors](https://www.gov.uk/payroll-errors) |
| Only one thing about somebody, such as their name or date of birth, can change in each report. | Sends one change, and the next one with the next report. | [Payroll errors](https://www.gov.uk/payroll-errors) |
| Somebody's first day and starter statement go in the first report that includes them. Their last day goes with their last pay. | The same. If no pay day is coming that would say somebody has left, it makes a report for that. Anybody who started in a tax year before your first pay day here is taken as reported already by the software you had then. | [New employees](https://www.gov.uk/new-employee), [when an employee leaves](https://www.gov.uk/employee-leaving) |
| The first payment after somebody has left is marked as one. From the second, only the totals change. | The same. | [Preventing payroll errors, GfC22](https://www.gov.uk/government/publications/help-to-prevent-payroll-errors-and-paye-rti-disputed-charges-gfc22/help-to-prevent-payroll-errors-and-paye-rti-disputed-charges-gfc22) |
| Somebody paid once for one piece of work is taxed on code 0T, and has no P45. | The same, under **Pay them** on a person marked as paid only once. | [CWG2, 1.7](https://www.gov.uk/government/publications/cwg2-further-guide-to-paye-and-national-insurance-contributions) |
| The last report of a tax year says that it is. HMRC also wants to know when you stop employing people, or will pay nobody for whole months. | Says it by itself with the year's last pay. You choose the other two, once everybody's last day is entered and every report that is due has gone. | [Annual reporting](https://www.gov.uk/payroll-annual-reporting), [stopping being an employer](https://www.gov.uk/stop-employing-staff) |
| Each report follows HMRC's layout and passes its checks, and carries a mark worked out from what is in it. | The tests put every kind of report through both, with `npm run check:hmrc`. The mark on HMRC's receipt is compared with the one that was sent, so you know that HMRC has exactly what NewBooks shows. | [Specifications for 2026 to 2027](https://www.gov.uk/government/publications/real-time-information-internet-submissions-2026-to-2027-technical-specifications), [IRmark](https://www.gov.uk/government/publications/hmrc-irmark-for-gateway-protocol-services) |

### Student loans and pensions

| Rule | What NewBooks does | Source |
| --- | --- | --- |
| Student loans take 9% of pay above a threshold for each plan, and postgraduate loans 6%. | Takes whole pounds, and nothing after you record HMRC's notice to stop. | [Collection of student loans](https://www.gov.uk/government/publications/payroll-technical-specifications-student-loans) |
| Anybody from 22 to State Pension age who earns more than £10,000 a year has to be put into a workplace pension. Others can ask to join. | Checks everybody each time they are paid, and enrols them. The least is 8% of pay between £6,240 and £50,270, of which 3% is yours. If your scheme goes by other pay, its percentages aren't checked. | [Workplace pensions](https://www.gov.uk/workplace-pensions-employers), [earnings thresholds](https://www.thepensionsregulator.gov.uk/employers/new-employers/im-an-employer-who-has-to-provide-a-pension/declare-your-compliance/ongoing-duties-for-employers/earnings-thresholds) |
| They have to be told in writing within six weeks. An email with the letter attached counts. A link doesn't. | Writes the letter with what the regulations ask for, and emails it or gives it to you to post. | [SI 2010/772, schedule 2](https://www.legislation.gov.uk/uksi/2010/772/schedule/2), [detailed guidance 10](https://www.thepensionsregulator.gov.uk/en/document-library/automatic-enrolment-detailed-guidance/10-information-to-workers-the-workplace-pension-duties) |
| Somebody who opts out within a month gets their contributions back. Those who left are enrolled again every three years. | The same. You make the declaration to the Pensions Regulator, and NewBooks reminds you. | [Workplace pensions](https://www.gov.uk/workplace-pensions-employers) |

### Time away

| Rule | What NewBooks does | Source |
| --- | --- | --- |
| Sick pay is £123.25 a week, or 80% of average earnings if that is less, for up to 28 weeks. Spells no more than eight weeks apart are linked. | The same. Average earnings are never rounded, so an answer can differ by a penny from an example that rounds a day's pay first. | [Sick pay](https://www.gov.uk/employers-sick-pay), [working it out by hand](https://www.gov.uk/guidance/statutory-sick-pay-manually-calculate-your-employees-payments) |
| Somebody already off sick and paid by the old rules on 6 April 2026 can keep the flat rate until they are back. | The same. | [Sickness that began before 6 April 2026](https://www.gov.uk/guidance/sickness-absences-that-start-before-and-end-on-or-after-6-april-2026) |
| Somebody who can't have sick pay is given form SSP1 within seven days. | Says when it is due and why, in the form's own words. You fill it in. | [Sick pay](https://www.gov.uk/employers-sick-pay) |
| Maternity and adoption pay last 39 weeks: 90% of average earnings for six weeks, then £194.32 or 90% if that is less. Paternity, shared parental, bereavement and neonatal care pay have limits of their own. | The same, for whole weeks. A week in which they work is lost. | [Maternity](https://www.gov.uk/employers-maternity-pay-leave), [adoption](https://www.gov.uk/employers-adoption-pay-leave), [paternity](https://www.gov.uk/employers-paternity-pay-leave), [shared parental](https://www.gov.uk/shared-parental-leave-and-pay-employer-guide), [bereavement](https://www.gov.uk/employers-parental-bereavement-pay-leave), [neonatal care](https://www.gov.uk/employers-neonatal-care-pay-leave), [HMRC's manual](https://www.gov.uk/hmrc-internal-manuals/statutory-payments-manual) |
| Somebody has to have earned enough, on average, to have family pay. It is National Insurance's lower earnings limit in the week that decides it, which can be in the tax year before the leave: £129 a week from 6 April 2026, £125 in the year before and £123 in the one before that. | The same. It says what they earned and what they needed. | [Working out maternity pay by hand](https://www.gov.uk/guidance/statutory-maternity-pay-manually-calculate-your-employees-payments), limits for [2026 to 2027](https://www.gov.uk/guidance/rates-and-thresholds-for-employers-2026-to-2027), [2025 to 2026](https://www.gov.uk/guidance/rates-and-thresholds-for-employers-2025-to-2026) and [2024 to 2025](https://www.gov.uk/guidance/rates-and-thresholds-for-employers-2024-to-2025) |
| Average earnings are what was paid after one normal pay day and up to another, at least eight weeks later. Weekly pay is divided by the weeks, or by the days and multiplied by 7 when they aren't whole weeks. Monthly pay is divided by the months, to the nearest whole one. | The same, also when somebody's pay days have changed in that time. | [Maternity pay regulations, 21](https://www.legislation.gov.uk/uksi/1986/1960/regulation/21), [sick pay regulations, 19](https://www.legislation.gov.uk/uksi/1982/894/regulation/19) |
| Employers reclaim 92% of family pay, or 109% if their National Insurance was £45,000 or less last year. | The same. Sick pay can't be reclaimed. | [Statutory payments](https://www.gov.uk/recover-statutory-payments) |

### Orders to take money from pay

These are for England and Wales. Scotland and Northern Ireland have their own.

| Rule | What NewBooks does | Source |
| --- | --- | --- |
| Child maintenance is a fixed amount that leaves at least 60% of take-home pay. | The same, and what couldn't be taken is carried forward. | [Child maintenance](https://www.gov.uk/child-maintenance-for-employers) |
| Benefit debts go by a table, or by a fixed amount, and leave at least 60%. | The same. | [Direct earnings attachments](https://www.gov.uk/government/publications/direct-earnings-attachment-an-employers-guide) |
| Council tax and unpaid fines go by tables of percentages. A payment outside the usual pay days has 20% taken. | The same. The rules don't say how to round, so NewBooks rounds to the nearest penny as it does for benefit debts. | [SI 1992/613](https://www.legislation.gov.uk/uksi/1992/613/regulation/38), [SI 2006/501](https://www.legislation.gov.uk/uksi/2006/501/part/3) |
| A court sets how much to take and what somebody has to be left with. | The same. Shortfalls carry forward for maintenance and fines, but not for other debts. | [Attachment of Earnings Act 1971](https://www.legislation.gov.uk/ukpga/1971/32/schedule/3) |
| Some orders come before others, and the oldest first. | The same. | [Deductions from pay](https://www.gov.uk/debt-deductions-from-employee-pay) |
| Child maintenance and benefit debts have to arrive by the 19th of the next month. | Reminds you. No law gives a day for council tax and court orders, so the 19th there is only a reminder. | [Child maintenance](https://www.gov.uk/child-maintenance-for-employers), [benefit debts](https://www.gov.uk/make-benefit-debt-deductions) |

## Academies and colleges in England

| Rule | What NewBooks does | Source |
| --- | --- | --- |
| A trust must prepare management accounts every month, with income and expenditure against the budget, a cash flow forecast and a balance sheet, and share them with the chair of trustees every month. | The monthly pack has all three. Sharing it is up to you. | [Academy Trust Handbook 2026, 2.18 and 2.19](https://www.gov.uk/government/publications/academy-trust-handbook/academy-trust-handbook-2026-effective-from-1-october-2026) |
| A 16 to 19 bursary for a student in a defined vulnerable group can be up to £1,200 a year. It must follow what the student needs, and can't be a flat rate. | Asks for each cost, won't award more than they come to, and stops at £1,200 a year for each student. A second person approves it. | [Bursary fund guide, 2026 to 2027](https://www.gov.uk/government/publications/16-to-19-bursary-fund-provider-guide/16-to-19-bursary-fund-guide-2026-to-2027) |
| Evidence that a student was eligible has to be kept for six years. | Files stay with the award. NewBooks has no way to delete one. | [The same guide](https://www.gov.uk/government/publications/16-to-19-bursary-fund-provider-guide/16-to-19-bursary-fund-guide-2026-to-2027) |

## Files for the bank

Banks take many payments at once from a file, each to a layout of its own. Choose which under **Settings** for each bank account. NewBooks makes the file for an approved payment run or pay run, and somebody uploads it and agrees it at the bank.

| Layout | What NewBooks makes | Source |
| --- | --- | --- |
| NatWest, Royal Bank of Scotland and Ulster Bank, for Bankline | Faster Payments, one amount on the statement for each payment or one for them all. The bank has to switch on one for them all, and paying on a later day. It refuses two files with one name, so each has its own. | [Faster Payments](https://www.rbs.co.uk/content/dam/rbs_co_uk/Business_and_Content/PDFs/2025-08-14RBSFullFasterPaymentsCSVGuide.pdf), [one amount](https://www.rbs.co.uk/content/dam/rbs_co_uk/Business_and_Content/PDFs/RBSAdHocBulkPaymentsCSVGuide.pdf), [every field](https://tools.natwest.com/content/dam/natwest_com/Business_and_Content/PDFs/774794RBS_Bankline-import-file-guide-CSV-NW.pdf) |
| Santander Connect | Faster Payments, either way. | [Import specification](https://www.santander.co.uk/content/dam/sites/santander-uk-cb/resources/documents/Santander_Connect_Standard_payment_import_specification_6020236JUN25IPGCDT%20.pdf) |
| HSBCnet | Faster Payments, either way. It only takes a file on the day it is to be paid, and has to switch on uploading first. | [File upload specification](https://www.hsbcnet.com/-/media/hsbcnet/client-transition/hinv-hsbcnet-file-upload-specification-guide.pdf) |
| Bacs Standard 18, for any bank or software that takes it | Bacs payments, which take three working days and leave as one amount. It needs your own service user number, from your bank. | [Standard 18 guide](https://www.hsbcnet.com/-/media/hsbcnet/client-transition/bacs-standard-18-mig-feb-2022.pdf), [another bank's description of it](https://assets.ing.com/m/73ce90a25effd680/original/Domestic-UK-payments-file-format-description.pdf) |
| A plain list | Name, sort code, account number, amount and reference, to type in or to turn into something else. | |

- **No bank has taken one of these files yet.** They were written from the banks' own guides. Upload a first one with a single small payment in it.
- Barclays and Lloyds don't publish theirs where anybody can read them, so they get the plain list.
- Bankline doesn't check the names on imported payments against the accounts by itself.
- Faster Payments carries up to £1,000,000 at a time and Bacs up to £20,000,000. A run with more than that in one payment gets the plain list, and says why.
- Banks take fewer letters than names have. Accents are dropped, and other marks become spaces.

## Not handled

NewBooks doesn't work these out. Where it can tell that one might apply, it says so on the page.

**VAT**

- The Flat Rate Scheme, cash accounting, annual accounting and margin schemes. Returns go by invoice date.
- The reverse charge for construction, and the ones for goods such as mobile phones.
- Services from abroad that aren't taxed at 20%, and the kinds that follow rules of their own, such as work on land and buildings or admission to events. Check the [special rules](https://www.gov.uk/guidance/vat-place-of-supply-of-services-notice-741a).
- Import VAT paid at the border, which is reclaimed from certificate C79. Post it with a journal.
- Goods moving between Northern Ireland and the EU, and VAT or sales tax in other countries.
- Restricting what is reclaimed because of exempt sales or non-business activity. [Charities](https://www.gov.uk/guidance/how-vat-affects-charities-notice-7011) and colleges often need this.
- Stock that somebody takes for themselves or gives away, which [normally needs VAT](https://www.gov.uk/guidance/vat-guide-notice-700#section9). Put it on an invoice. Stock that was lost or broken before it was sold needs none, and is written off without any.
- VAT from before an organisation registered, which can sometimes be reclaimed.
- Claims on form VAT126 by anyone except academies. Some charities can make them.
- The time limits on claims, such as four years for form VAT126.

**Corporation tax**

- Companies that pay in instalments, which is most with profits above £1.5 million. NewBooks says so and makes no return for them.
- Companies that mainly hold investments, and periods that began before 1 April 2023.
- More equipment in a year than can be claimed in one go, full expensing and the other first-year allowances, and structures and buildings.
- Research and development, group relief, capital gains, and carrying a loss back.
- A loss on letting property, and using more than £5 million of earlier losses.
- Tax from other countries, and income taxed before the company gets it.
- The estimate, unlike the return, still takes every year for 12 months and leaves cars and the special rate pool out.

**Yearly accounts**

- Groups, charities, partnerships, public companies, and any company that needs an audit.
- Abridged accounts.
- Putting a lease in the balance sheet. NewBooks says when one belongs there, and an accountant has to post it.
- Assets carried at more than they cost, investment property, pay in shares, and pension schemes that promise a pension.
- Revised accounts, and accounts in Welsh.
- The penalty when accounts are late.
- The Annual Accounts Return and the accounts of academy trusts, which follow the Academies Accounts Direction.

**Payroll**

- Reports about people who work through a company of their own, people paid a pension, people sent here by an employer abroad, and several jobs whose pay has to be added together. The same goes for money kept back from you under the Construction Industry Scheme.
- Company cars taxed through pay, because HMRC wants details of the car with each report.
- Notices from HMRC. Enter new tax codes and student loan notices from its letters or your online account. NewBooks can't ask HMRC for somebody's National Insurance number either.
- National Insurance reported under the wrong letter in an earlier tax year.
- Tax on benefits such as cars and medical cover, unless you enter a value to be taxed through pay. Forms P11D and P11D(b), and the employer's National Insurance on benefits, aren't worked out. From 6 April 2027 most benefits [have to be taxed through pay](https://www.gov.uk/guidance/payrolling-tax-employees-benefits-and-expenses-through-your-payroll).
- Teachers' Pensions and the Local Government Pension Scheme, whose contributions go by bands of salary.
- Orders made in Scotland or Northern Ireland.
- Holiday that has built up. Enter what somebody is owed when they leave.
- People who work abroad, share schemes, and several jobs with one employer that have to be added together.

**Other currencies**

- Books kept in any currency but the pound, and branches or companies abroad.
- Contracts that fix a rate in advance. Type the rate that was agreed instead.
- Budgets, contracts and approval limits in other currencies. They are in pounds, and an order in another currency counts against them at the rate for the day it was asked for.

**Everything else**

- The Construction Industry Scheme.
- The Academies Accounts Return and other returns to the Department for Education.

## Changing a rule

Each figure is kept in one place, and the tests that use it are named beside it.

| What | Where | Tests |
| --- | --- | --- |
| VAT rates | `TAX` in [`src/server/domain/tax-codes.ts`](../src/server/domain/tax-codes.ts) | `tests/vat.test.ts` |
| The registration limit, and the smallest VAT126 claim | `VAT_LIMIT` and `CLAIM_LEAST` in [`src/server/domain/tax.ts`](../src/server/domain/tax.ts) | `tests/unregistered.test.ts` |
| Corporation tax rates and limits | `CT_RATES` in [`src/server/filing/rates.ts`](../src/server/filing/rates.ts). Add a row with the date the new rates start, and leave the earlier rows for the years they cover. | `tests/computation.test.ts`, `tests/close-tax.test.ts` |
| The last day those rules were checked for | `CT_CHECKED_TO` in the same file. The estimate warns about any year that runs past it, and a tax return for such a year can't be finished. | |
| Writing-down allowance, and the tax on loans to directors | `WDA_RATES` and `LOAN_RATES` in the same file | `tests/computation.test.ts` |
| The limits for a micro-entity and a small company | `LIMITS` in [`src/server/filing/figures.ts`](../src/server/filing/figures.ts). Add a row with the day the new limits start. | `tests/yearly-figures.test.ts` |
| HMRC's layout and rules for form CT600 | The files in [`tests/hmrc`](../tests/hmrc/README.md). HMRC publishes a new set most years, and the check picks one by the day a return is for. | `npm run check:hmrc` |
| The list of names the accounts are tagged with | `tests/accounts/dictionary.json`, which [`tests/accounts/README.md`](../tests/accounts/README.md) says how to make again from the Financial Reporting Council's files | `tests/yearly-pages.test.ts` |
| Companies House's layouts | The files in [`tests/companies-house`](../tests/companies-house/README.md) | `npm run check:house` |
| Payroll figures for a tax year | `YEARS` in [`src/server/payroll/years.ts`](../src/server/payroll/years.ts). Copy the last year, change what HMRC has changed, and give the new minimum wage the date it starts. Check the P45 and P60 against HMRC's new editions. | `tests/payroll-rules.test.ts` |
| Tables for council tax, fines and benefit debts | `WEEK`, `MONTH` and the tables beside them in [`src/server/payroll/deductions.ts`](../src/server/payroll/deductions.ts) | `tests/payroll-rules.test.ts` |
| What the pension letters say | [`src/server/payroll/letters.ts`](../src/server/payroll/letters.ts) | `tests/pay-papers.test.ts` |
| The bursary limit | `VULNERABLE_CAP` in [`src/server/domain/education.ts`](../src/server/domain/education.ts) | `tests/access.test.ts` |

VAT rates apply to every date, so a change of rate needs more than a new number: invoices dated before the change must keep the old one.
