import { publishedOn } from '../hmrc-rates';
import type { StandIn } from './index';
import { type Day, endOfMonth, monthsBetween, showDate, startOfMonth } from '@/lib/dates';
import { CURRENCIES } from '@/lib/currency';

/** Roughly what £1 bought in 2026. These are made up for practice, so nothing should ever be reported at them. */
const AROUND: Record<string, number> = {
  EUR: 1.15, USD: 1.33, AED: 4.88, AUD: 2.02, BRL: 7.1, CAD: 1.85, CHF: 1.07, CNY: 9.45, CZK: 28.1, DKK: 8.58, HKD: 10.4, HUF: 448, ILS: 4.4, INR: 119, JPY: 205, KRW: 1925,
  MXN: 24.4, MYR: 5.5, NOK: 13.4, NZD: 2.3, PHP: 77.5, PLN: 4.88, RON: 5.85, SAR: 4.99, SEK: 12.6, SGD: 1.72, THB: 43.1, TRY: 56, TWD: 42.6, ZAR: 23,
};
export const practiceRate = (currency: string, month: Day): number => {
  const n = monthsBetween('2020-01-01', month), i = Object.keys(AROUND).indexOf(currency);
  return Number((AROUND[currency] * (1 + 0.014 * Math.sin(n * 0.8 + i) + 0.006 * Math.cos(n * 2.1 + i * 3))).toFixed(4));
};
const slashed = (d: Day): string => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;
export const ratesFile = (month: Day, only?: string[]): string => ['Country/Territories,Currency,Currency Code,Currency Units per £1,Start Date,End Date',
  ...Object.keys(AROUND).filter((c) => !only || only.includes(c)).flatMap((c) => (c === 'EUR' ? ['Austria', 'Eurozone', 'Ireland'] : [CURRENCIES[c].name]).map((where) => `${where},${CURRENCIES[c].name},${c},${practiceRate(c, month)},${slashed(startOfMonth(month))},${slashed(endOfMonth(month))}`))].join('\r\n');

/** HMRC's page of exchange rates: one file for each month, there from the Thursday before the last one of the month before. */
export const hmrcRates: StandIn = {
  async start() { return {} as any; },
  async answer(req, path, s, now) {
    const m = /\/files\/monthly_csv_(\d{4})-(\d{1,2})\.csv$/.exec(path), day = now.toISOString().slice(0, 10);
    if (req.method !== 'GET' || !m) return new Response('Not found', { status: 404 });
    if ((s as { down?: boolean }).down) return new Response('Forbidden', { status: 403 });
    const month = `${m[1]}-${m[2].padStart(2, '0')}-01`;
    if (publishedOn(month) > day) return new Response(`Not published until ${showDate(publishedOn(month))}`, { status: 404 });
    return new Response(ratesFile(month), { headers: { 'content-type': 'text/csv; charset=utf-8' } });
  },
};
