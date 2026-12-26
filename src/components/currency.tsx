'use client';
import { Field } from './form';
import { Options, type Pick } from './lines';
import { HOME, isRate, nameOf, rateText } from '@/lib/currency';
import { showMonth } from '@/lib/dates';

/** What a form needs to know about trading abroad. A form is given none when nobody here does. */
export interface Trade { currencies: Pick[]; /** What each supplier or customer usually uses, where it isn't pounds and the UK. */ usual: Record<string, { currency: string; abroad: string | null }>; /** Newest first. */ rates: { currency: string; from: string; to: string; rate: number; hmrc: boolean }[] }
const at = (t: Trade | undefined, currency: string, day: string) => t?.rates.find((r) => r.currency === currency && r.from <= day && r.to >= day);
/** The rate a form works its rough pounds out at: what somebody typed, or the one for the day. */
export const rateAt = (t: Trade | undefined, currency: string, day: string, typed = ''): number | null => { const n = Number(typed); return currency === HOME ? null : typed.trim() && isRate(n) ? n : at(t, currency, day)?.rate ?? null; };

/** The currency of a document, and its rate when it isn't in pounds. `fixed` is for something that has to be in the currency of what it answers. */
export function CurrencyFields({ trade, currency, set, day, rate, setRate, fixed, noRate }: { trade?: Trade; currency: string; set: (c: string) => void; day: string; rate: string; setRate: (r: string) => void; fixed?: boolean; /** Where a rate is never typed. */ noRate?: boolean }) {
  if (!trade?.currencies.length && currency === HOME) return null;
  const known = at(trade, currency, day);
  return <>
    {fixed ? <input type="hidden" name="currency" value={currency} /> : <Field label="Currency"><select name="currency" value={currency} onChange={(e) => { set(e.target.value); setRate(''); }}><Options list={[{ id: HOME, label: 'Pounds' }, ...(trade?.currencies ?? [])]} /></select></Field>}
    {currency !== HOME && !fixed && !noRate && day && <Field label="Exchange rate" hint={known ? `Leave empty for ${known.hmrc ? `HMRC's rate for ${showMonth(day)}` : 'the rate on record'}.` : `There is none for ${showMonth(day)}. Enter how many ${nameOf(currency)} £1 buys.`}><input name="rate" className="n" inputMode="decimal" required={!known} value={rate} placeholder={known ? rateText(known.rate) : ''} onChange={(e) => setRate(e.target.value)} /></Field>}
  </>;
}
