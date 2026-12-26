# UK rules in NewBooks

These are the tax and funding rules NewBooks works from, where each one comes from, and what it leaves to you.

**Every page linked here was read on 25 December 2026.** Rules change. Check them again before you rely on a figure, and at least every April and after each Budget. NewBooks gives estimates and working papers, not tax advice. It can send VAT returns and payroll reports to HMRC, once whoever runs it has [registered it there](connections.md). It sends nothing else to HMRC, and nothing to the Department for Education or Companies House.

- [VAT](#vat)
- [Corporation tax estimate](#corporation-tax-estimate)
- [Payroll](#payroll)
- [Academies and colleges in England](#academies-and-colleges-in-england)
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
| The main pool is written down by 18% a year before 1 April 2026 and 14% from then. A year that includes both uses a mixture, rounded up to two decimal places. | The same, once you enter the pool from your last return. | [Rates and pools](https://www.gov.uk/work-out-capital-allowances/rates-and-pools), [hybrid rate](https://www.gov.uk/guidance/calculate-your-hybrid-rate-of-writing-down-allowance) |

**Not settled:** whether spending on leasehold improvements qualifies for the annual investment allowance. Some of it may, so NewBooks leaves it out and says so on the estimate.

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

## Not handled

NewBooks doesn't work these out. Where it can tell that one might apply, it says so on the page.

**VAT**

- The Flat Rate Scheme, cash accounting, annual accounting and margin schemes. Returns go by invoice date.
- Reverse charges, including the one for construction.
- Imports, and goods moving between Northern Ireland and the EU.
- Restricting what is reclaimed because of exempt sales or non-business activity. [Charities](https://www.gov.uk/guidance/how-vat-affects-charities-notice-7011) and colleges often need this.
- VAT from before an organisation registered, which can sometimes be reclaimed.
- Claims on form VAT126 by anyone except academies. Some charities can make them.
- The time limits on claims, such as four years for form VAT126.

**Corporation tax**

- The dates and amounts of instalments.
- The special rate pool, cars, full expensing and structures.
- Research and development, group relief, capital gains, and the limits on using losses.
- Periods that aren't 12 months long.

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

**Everything else**

- The Construction Industry Scheme.
- Statutory accounts in the format Companies House takes. The balance sheet and the profit and loss account are for managers.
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
| Payroll figures for a tax year | `YEARS` in [`src/server/payroll/years.ts`](../src/server/payroll/years.ts). Copy the last year, change what HMRC has changed, and give the new minimum wage the date it starts. Check the P45 and P60 against HMRC's new editions. | `tests/payroll-rules.test.ts` |
| Tables for council tax, fines and benefit debts | `WEEK`, `MONTH` and the tables beside them in [`src/server/payroll/deductions.ts`](../src/server/payroll/deductions.ts) | `tests/payroll-rules.test.ts` |
| What the pension letters say | [`src/server/payroll/letters.ts`](../src/server/payroll/letters.ts) | `tests/pay-papers.test.ts` |
| The bursary limit | `VULNERABLE_CAP` in [`src/server/domain/education.ts`](../src/server/domain/education.ts) | `tests/access.test.ts` |

VAT rates apply to every date, so a change of rate needs more than a new number: invoices dated before the change must keep the old one.
