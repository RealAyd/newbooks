'use server';
import { act, type Said } from '@/server/act';
import { UserError, currenciesOf } from '@/server/context';
import { fetchRates, readRatesFile, saveCurrencies, saveRate } from '@/server/domain/currencies';
import { textOf } from '@/lib/csv';
import { nameOf } from '@/lib/currency';
import { isDay, showDate, showMonth } from '@/lib/dates';
import { listed, upper } from '@/lib/words';

/** Bills that came in before there was a rate are entered as soon as there is one. */
const entered = (n: number): string => (n ? ` ${n === 1 ? 'A bill that was waiting for it has' : `${n} bills that were waiting for it have`} been entered.` : '');
export async function add(f: FormData): Promise<Said> {
  return act(f, async (c, v) => { const x = v.need('currency', 'The currency'); await saveCurrencies(c, [...currenciesOf(c.org), x]); return `${upper(nameOf(x))} switched on. Suppliers, customers and bank accounts can now use them.`; });
}
export async function drop(f: FormData): Promise<Said> {
  return act(f, async (c, v) => { const x = v.need('currency', 'The currency'); await saveCurrencies(c, currenciesOf(c.org).filter((y) => y !== x)); return `${upper(nameOf(x))} switched off.`; });
}
export async function type(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    const currency = v.need('currency', 'The currency'), close = v.text('kind') === 'close', day = v.day('day', 'The day it is for');
    const n = await saveRate(c, { currency, day, rate: v.number('rate', 'The rate'), close });
    return `Saved ${close ? 'as the rate at the end of' : 'from'} ${showDate(day)}.${entered(n)}`;
  });
}
export async function read(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    const [file] = await v.files('file');
    if (!file) throw new UserError('Choose the file from HMRC.');
    const r = await readRatesFile(c, textOf(file.bytes));
    return r.added ? `HMRC's rates for ${listed(r.months)} added.${entered(r.entered)}` : `The rates for ${listed(r.months)} were already here.`;
  });
}
export async function ask(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    const m = `${v.text('month')}-01`;
    if (!isDay(m)) throw new UserError('Choose a month.');
    const r = await fetchRates(c, m);
    if (!r) throw new UserError(`HMRC hasn't published the rates for ${showMonth(m)}.`);
    return r.added ? `HMRC's rates for ${showMonth(m)} added.${entered(r.entered)}` : `The rates for ${showMonth(m)} were already here.`;
  });
}
