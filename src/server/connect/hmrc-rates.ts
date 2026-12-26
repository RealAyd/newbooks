import type { Ctx } from '../context';
import { UserError } from '../context';
import { Outside, reach } from './reach';
import { placeOf, practises } from './services';
import { addDays, addMonths, type Day, endOfMonth, parseDate, showMonth, startOfMonth, weekday } from '@/lib/dates';
import { isCurrency, isRate } from '@/lib/currency';
import { parseCsv } from '@/lib/csv';

export interface Published { currency: string; rate: number; from: Day; to: Day }

/** HMRC publishes a month's rates on the Thursday before the last one of the month before. */
export function publishedOn(month: Day): Day {
  const last = addDays(startOfMonth(month), -1);
  return addDays(last, -((weekday(last) + 3) % 7) - 7);
}
const at = (row: Record<string, string>, like: RegExp): string => { const k = Object.keys(row).find((x) => like.test(x)); return k ? row[k] : ''; };
/** Reads the file of monthly rates that HMRC publishes. Several countries share a currency, and each is listed once for every one of them. */
export function readRates(text: string): Published[] {
  if (/^\s*</.test(text)) throw new UserError('This is HMRC\'s XML file. Choose the CSV one, which is beside it on the same page.');
  const rows = parseCsv(text), out = new Map<string, Published>();
  for (const r of rows) {
    const currency = at(r, /code/).toUpperCase(), rate = Number(at(r, /units|rate/).replace(/,/g, '')), from = parseDate(at(r, /start|from/)), to = parseDate(at(r, /end|(^|_)to$/));
    if (!isCurrency(currency) || currency === 'GBP') continue;
    if (!isRate(rate) || !from || !to || to < from) throw new UserError(`The line for ${currency} doesn't have a rate and two dates that make sense, so nothing was taken from this file.`);
    const had = out.get(`${currency}|${from}`);
    if (had && had.rate !== rate) throw new UserError(`This file gives ${currency} two different rates from the same day, so nothing was taken from it.`);
    out.set(`${currency}|${from}`, { currency, rate, from, to });
  }
  if (!out.size) throw new UserError('No exchange rates were found in this file. It should be the CSV file of monthly rates from HMRC, with a currency code, a rate, a start date and an end date on each line.');
  return [...out.values()];
}

/** The rates for one month. Null when HMRC hasn't published them yet. */
export async function monthlyRates(ctx: Ctx, month: Day): Promise<Published[] | null> {
  const practice = practises(ctx.org), { api } = placeOf('hmrc_rates', practice), [y, m] = [month.slice(0, 4), Number(month.slice(5, 7))];
  const r = await reach(ctx, 'hmrc_rates', { what: `the rates for ${showMonth(month)}`, url: `${api}/files/monthly_csv_${y}-${m}.csv`, headers: { accept: 'text/csv, */*' }, practice });
  if (r.status === 404) return null;
  if (!r.ok) throw new Outside(`HMRC's exchange rates couldn't be read (${r.status}).`, r.status);
  const got = readRates(r.text), start = startOfMonth(month);
  // Only what was asked for: another month's file at this address would put the wrong rates in the books without anybody noticing.
  if (got.some((x) => x.from < start || x.to > endOfMonth(addMonths(start, 0)))) throw new Outside(`HMRC's file for ${showMonth(month)} has rates for other days in it, so nothing was taken from it.`, r.status);
  return got;
}
