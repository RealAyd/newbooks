import type { TaxNote } from './accounts';
import { rule, type Worked } from './computation';
import { type Figures, totals } from './figures';
import { CT_RATES } from './rates';
import { sum } from '@/lib/money';

/**
 * Why the tax in a small company's accounts isn't simply the profit times the main rate. Every step is the tax on an amount that the
 * computation shows as well. Whatever rounding leaves over is shown by the note itself.
 */
export function taxNote(worked: Worked[], figures: Figures, o: { earlier: number; deferred: number }): TaxNote {
  const rate = CT_RATES[CT_RATES.length - 1].main / 100, at = (pounds: number) => Math.round((pounds * rate) / 100), one = worked[0], steps: TaxNote['steps'] = [];
  const add = (what: string, amount: number, tag?: string) => { if (amount) steps.push({ what, amount, ...(tag && { tag }) }); };
  // Accounts for more than a year have two computations, and both start from the same profit.
  const of = (...kinds: string[]) => sum(one.rows.filter((r) => kinds.includes(r.kind)), (r) => r.amount), added = sum(one.rows.filter((r) => rule(r.kind).part === 3), (r) => r.amount), swapped = of('depreciation', 'loss');
  const all = (n: (w: Worked) => number) => sum(worked, n);
  add('Costs that can\'t be deducted for tax', at(added - swapped - of('gifts', 'loan_cost', 'rent_cost')), 'TaxIncreaseDecreaseFromEffectExpensesNotDeductibleInDeterminingTaxableProfitOrLoss');
  add('Income that isn\'t taxed', -at(of('dividends', 'untaxed')));
  add('Other items taxed in a different period', at(sum(one.rows.filter((r) => rule(r.kind).part === 4), (r) => r.amount) - sum(one.rows.filter((r) => rule(r.kind).part === 5), (r) => r.amount)));
  add('Depreciation, less the tax allowances on equipment', at(swapped - of('sale') - all((w) => w.plant.total - w.plant.charges)), 'TaxIncreaseDecreaseFromEffectCapitalAllowancesDepreciation');
  add('Losses of earlier years used', -at(all((w) => w.early_used + w.later_used)), 'TaxDecreaseFromUtilisationTaxLosses');
  add('Losses kept for later years', at(all((w) => w.loss - w.loss_used + w.deficit - w.deficit_used)), 'TaxIncreaseDecreaseFromEffectUnrelievedTaxLossesCarriedForward');
  add('Gifts to charity beyond what the profit could cover', at(all((w) => w.gifts - w.gifts_used)));
  add('Lower rates for smaller profits', Math.round(all((w) => w.net - w.profit * rate) / 100), 'TaxIncreaseDecreaseFromEffectDifferentUKTaxRatesOnSomeEarnings');
  add('Tax on loans to directors', Math.round(all((w) => w.loans.due) / 100), 'TaxIncreaseDecreaseFromOtherTaxEffectsTaxReconciliation');
  add('Changes to the tax of earlier years', o.earlier);
  add('Deferred tax', o.deferred);
  return { rate, current: totals(figures.amounts).tax - o.earlier - o.deferred, earlier: o.earlier, deferred: o.deferred, steps };
}
