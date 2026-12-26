# Files to try NewBooks with

These belong to an invented caterer, Juniper Catering Ltd, whose old system closed its last month on 30 November 2026. Every name, reference and bank detail in them is made up.

Start NewBooks, choose **Set up a new organisation** on the sign-in page, and call it `Juniper Catering Ltd`.

1. Open **Move records in**. Enter any name for the old system and `30/11/2026` as the date of the closing balances.
2. Add every file in [`move/`](move) except `unpaid-supplier-invoices-complete.csv`. NewBooks works out what each one holds.
3. Two things are wrong on purpose. The unpaid supplier invoices come to £612.00 less than the trial balance says, and six accounts have names NewBooks doesn't recognise.
4. Say where the six accounts go. For example:

   | In the old system | In NewBooks |
   | --- | --- |
   | Kitchen equipment | 0040 Plant and machinery: cost |
   | Kitchen equipment depreciation | 0041 Plant and machinery: depreciation |
   | Catering jobs | 4000 Sales |
   | Café takings | A new account under Turnover |
   | Ingredients | 5000 Materials |
   | Boxes and napkins | A new account under Cost of sales |

5. Add `unpaid-supplier-invoices-complete.csv`. It has the missing invoice, TP-204 from Tidy Packaging.
6. Rehearse the move. All 34 accounts should match, and nothing is kept. You can open a trial copy at this point, or load the balances for good.
7. In **Bank accounts**, import `bank-statement-december.csv` into the current account. The old cheque, the card takings and both customers' payments are matched. Only the bank's charge is left to explain.
8. In **Invoices**, add `invoice-TP-219.pdf`. It asks for ten cases of boxes, but the old system recorded eight as delivered, so it is held. Confirm the other two on order PO-310 and the invoice releases itself.
9. In **Stock**, the wine and the coffee are ready to sell or count. Nothing more was posted for them, because the opening balances already have what they cost.
10. In **Paid in advance**, the insurance and the rota software start from what the old system had left. December takes £179.00 of the £620.00 at its month end.

`tests/samples.test.ts` and `e2e/moving-in.spec.ts` do the same, so these steps are checked whenever the tests run.
