import { envelope, newTransaction } from '@/server/connect/engine';
import { Xml } from '@/server/connect/xml';
import { CT_CLASS, ctKeys, formOf, returnMessage, type FormIn } from '@/server/filing/ct600';
import { workingsPage } from '@/server/filing/workings';
import { pages } from '../accounts/samples';
import { SAMPLES, workings, type Sample } from './samples';

/** The day the sample returns are made on, which is after every date in them. HMRC's rules are asked as if it were this day. */
export const DAY = '2027-06-30';
/** A day before HMRC changes its service in April 2027, when the rules it applies are the ones from the year before. */
export const EARLY = '2027-01-15';
export const sample = (name: string): Sample => { const s = SAMPLES.find((x) => x.name === name); if (!s) throw new Error(`There is no sample called ${name}.`); return s; };
const long = (s: Sample): boolean => s.worked.share !== null;
/** What the form needs besides the figures, for one of the made-up companies. */
export const formIn = (s: Sample, over: Partial<FormIn> = {}): FormIn => ({
  company: { ...s.company, utr: s.utr }, worked: s.worked, accounts: long(s) ? 'different' : 'same', more: long(s), released: false,
  bank: { bank: 'Tarnwick & District Bank', sort: '401122', account: '00123456', name: s.company.name }, declared: { name: 'Zoë Núñez-O’Brien', as: 'Director' }, ...over,
});
/** A whole message to HMRC, the way the engine sends it. The accounts with it are any sample set, because HMRC's rules for the form don't read them. */
export function message(s: Sample, over: Partial<FormIn> = {}, sender: 'Company' | 'Agent' = 'Company', spoil: (form: string) => string = (f) => f): string {
  const m = returnMessage({ form: spoil(formOf(formIn(s, over))), utr: s.utr, to: s.worked.to, sender, computation: { name: `computation-${s.worked.to}.html`, html: workingsPage(workings(s)) }, accounts: { name: `accounts-${s.worked.to}.html`, html: pages()['micro-members'] } });
  return envelope({ cls: CT_CLASS, qualifier: 'request', fn: 'submit', transaction: newTransaction(), signIn: { user: '123456789012', password: 'practice & <practice>' }, keys: ctKeys(s.utr), body: new Xml(m.xml) });
}
/** Sample returns, by the name of the file each is written to. A day in the name is the day HMRC's rules are asked as. */
export const returns = (): Record<string, string> => ({
  ...Object.fromEntries(SAMPLES.map((s) => [`ct-${DAY}-${s.name}`, message(s)])),
  [`ct-${DAY}-agent-no-bank`]: message(sample('bakery'), { bank: null }, 'Agent'),
  [`ct-${DAY}-builders-released`]: message(sample('builders'), { released: true }),
  // Years that have ended can go in before April 2027, when HMRC still applies the rules of the year before.
  [`ct-${EARLY}-cafe`]: message(sample('cafe')),
  [`ct-${EARLY}-studio-first`]: message(sample('studio-first')),
  [`ct-${EARLY}-garage-no-loan`]: message(sample('garage-no-loan')),
});
const swap = (form: string, from: string, to: string): string => { if (!form.includes(from)) throw new Error(`The sample form has no ${from} in it.`); return form.replace(from, to); };
/** Returns with something wrong in them, to show that HMRC's rules are really being asked. */
export const wrong = (): Record<string, string> => ({
  [`bad-ct-${DAY}-tax-not-the-rate`]: message(sample('bakery'), {}, 'Company', (f) => swap(f, '<Tax>7895.64</Tax>', '<Tax>7895.65</Tax>')),
  [`bad-ct-${DAY}-reference-not-the-key`]: message(sample('bakery'), {}, 'Company', (f) => swap(f, '<Reference>8596148860</Reference>', '<Reference>8596148861</Reference>')),
  // Until 6 April 2027 HMRC's service only knows the old rate of tax on loans, so NewBooks keeps such a return back until then.
  [`bad-ct-${EARLY}-loan-at-the-new-rate`]: message(sample('garage')),
  [`bad-ct-${DAY}-amount-with-pence`]: message(sample('bakery'), {}, 'Company', (f) => swap(f, '<Total>318260.00</Total>', '<Total>318260.50</Total>')),
  [`bad-ct-${DAY}-repaid-after-today`]: message(sample('builders'), {}, 'Company', (f) => swap(f, '<Date>2027-05-14</Date>', '<Date>2027-08-14</Date>')),
});
