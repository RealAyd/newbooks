import { payList } from '@/server/domain/payables';
import { file, forMe } from '@/server/serve';
import { isId } from '@/server/session';
import { dashed } from '@/lib/bank';
import { toCsv } from '@/lib/csv';
import { HOME } from '@/lib/currency';

/** The list of payments to make at the bank for an approved run. */
export async function GET(_q: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await params;
  return forMe(async (c) => {
    if (!isId(id)) return null;
    const { number, currency, lines } = await payList(c, id), abroad = currency !== HOME || lines.some((l) => l.iban);
    // Only a run that goes abroad has the extra columns, because a bank's own upload may count them.
    return file(`${number} payments.csv`, 'text/csv', toCsv([['Name', 'Sort code', 'Account number', ...(abroad ? ['IBAN or account abroad', 'BIC', 'Currency'] : []), 'Amount', 'Reference'], ...lines.map((l) => [l.name, dashed(l.sort_code), l.account, ...(abroad ? [l.iban, l.bic, currency] : []), (l.amount / 100).toFixed(2), l.reference])]));
  });
}
