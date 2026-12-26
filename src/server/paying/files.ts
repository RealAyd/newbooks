import { UserError } from '../context';
import { isWorkingDay, workingDay } from '../payroll/calendar';
import { type Day, addDays, daysBetween, showDate } from '@/lib/dates';
import { toCsv } from '@/lib/csv';
import { dashed } from '@/lib/bank';
import { money, sum } from '@/lib/money';
import { listed } from '@/lib/words';

// The files that banks take in to make many payments at once, each to the layout its bank publishes. Where every layout came from is in
// docs/uk-rules.md. Nothing here moves money: somebody uploads the file at the bank and agrees it there.

export const LAYOUTS = {
  list: { name: 'A plain list', what: 'Name, sort code, account number, amount and reference, for a bank whose own layout isn\'t here.' },
  natwest: { name: 'NatWest, Royal Bank of Scotland and Ulster Bank (Bankline)', what: 'Faster Payments, imported into Bankline.' },
  santander: { name: 'Santander (Connect)', what: 'Faster Payments, imported into Santander Connect.' },
  hsbc: { name: 'HSBC (HSBCnet)', what: 'Faster Payments, uploaded to HSBCnet as Dynamic CSV. It only takes a file on the day it is to be paid.' },
  bacs: { name: 'Bacs, Standard 18', what: 'For a bank or Bacs software that takes this layout. It needs your own service user number, takes three working days and always leaves the account as one amount.' },
} as const;
export type Layout = keyof typeof LAYOUTS;
export const isLayout = (s: string): s is Layout => Object.hasOwn(LAYOUTS, s);

export interface Payee { name: string; sort: string; account: string; /** Pence. */ amount: number; /** What the payee sees. */ reference: string }
export interface Asked {
  layout: Layout; /** The number of the run, which the bank shows on our own statement. */ number: string; /** One amount leaves the account, not one for each payee. */ asOne: boolean;
  from: { name: string; sort: string; account: string; serviceUser?: string | null };
  /** The day it should arrive. */ day: Day; today: Day; /** Pay, which banks can hide from people who shouldn't see it. */ wages?: boolean; payees: Payee[];
  /** How many files this run has had before, so that no two have the same name. */ before?: number;
  /** Letters and numbers picked at random, for the marks that Bacs wants to be different each time. */ random: (n: number) => string;
}
export interface Made { name: string; type: string; text: string; /** When it reaches the payees. */ day: Day; asOne: boolean }

/** The most that Faster Payments carries at once, and the most Bacs does. */
const FASTER = 1_000_000_00, BACS = 20_000_000_00;
const LETTERS: Record<Exclude<Layout, 'list'>, RegExp> = { natwest: /[^A-Za-z0-9.\-/& ]/g, santander: /[^A-Za-z0-9()\-+':?/. ]/g, hsbc: /[^A-Za-z0-9/\-?:().'& ]/g, bacs: /[^A-Z0-9.\-/& ]/g };
/** Writes a name in the letters a bank takes: accents go, and anything else it doesn't know becomes a space. */
export function lettersFor(layout: Exclude<Layout, 'list'>, s: string, most: number): string {
  let t = s.normalize('NFKD').replace(/\p{M}/gu, '').replace(/[‘’`]/g, '\'').replace(/[–—]/g, '-').replace(/ß/g, 'ss').replace(/[Øø]/g, (x) => (x === 'Ø' ? 'O' : 'o')).replace(/[Łł]/g, (x) => (x === 'Ł' ? 'L' : 'l')).replace(/Æ/g, 'AE').replace(/æ/g, 'ae');
  if (layout === 'bacs') t = t.toUpperCase();
  // An apostrophe that can't be written closes up, so that O'Neill doesn't become two words.
  if (!/'/.test(t.replace(LETTERS[layout], ''))) t = t.replace(/'/g, '');
  if (layout === 'santander') t = t.replace(/&/g, ' and ');
  return t.replace(LETTERS[layout], ' ').replace(/\s+/g, ' ').trim().slice(0, most).trim();
}
const pounds = (p: number): string => `${Math.floor(p / 100)}.${String(p % 100).padStart(2, '0')}`;
const ddmmyyyy = (d: Day): string => `${d.slice(8)}${d.slice(5, 7)}${d.slice(0, 4)}`;

/** The 85 fields that Bankline and Santander Connect share. A field that isn't used still has its comma. */
const FIELDS = 85;
const row = (at: Record<number, string | undefined>): string => Array.from({ length: FIELDS }, (_, i) => at[i + 1] ?? '').join(',');

/** The next day after this one that banks are open. */
const nextOpen = (d: Day): Day => { do d = addDays(d, 1); while (!isWorkingDay(d)); return d; };
/** Bacs takes three working days: it is sent, worked through, and paid. Given on or before the day asked for when there is time, and as soon as it can be otherwise. */
export function bacsDays(day: Day, today: Day): { sent: Day; worked: Day; paid: Day } {
  const first = isWorkingDay(today) ? today : nextOpen(today), soonest = nextOpen(nextOpen(first)), paid = workingDay(day) < soonest ? soonest : workingDay(day), worked = workingDay(addDays(paid, -1));
  return { sent: workingDay(addDays(worked, -1)), worked, paid };
}
/** A year and the number of a day in it, the way Bacs writes a date. */
const julian = (d: Day): string => ` ${d.slice(2, 4)}${String(daysBetween(`${d.slice(0, 4)}-01-01`, d) + 1).padStart(3, '0')}`;

function check(a: Asked): void {
  const who = (xs: Payee[]) => listed(xs.map((p) => p.name)), none = a.payees.filter((p) => !/^\d{6}$/.test(p.sort) || !/^\d{8}$/.test(p.account)), most = a.layout === 'bacs' ? BACS : FASTER;
  if (!a.payees.length) throw new UserError('There is nobody to pay.');
  if (none.length) throw new UserError(`${who(none)} ${none.length === 1 ? 'has' : 'have'} no UK sort code and account number, so ${none.length === 1 ? 'it' : 'they'} can't go in the bank's file.`);
  if (!/^\d{6}$/.test(a.from.sort) || !/^\d{8}$/.test(a.from.account)) throw new UserError('The account you pay from needs its sort code and account number first. Add them under Settings.');
  const wrong = a.payees.find((p) => !Number.isInteger(p.amount) || p.amount <= 0);
  if (wrong) throw new UserError(`${wrong.name} would be paid ${money(wrong.amount)}, which can't go in the bank's file.`);
  const over = a.payees.filter((p) => p.amount > most);
  if (over.length) throw new UserError(`${who(over)} ${over.length === 1 ? 'is' : 'are'} to be paid more than ${money(most, { round: true })}, the most that ${a.layout === 'bacs' ? 'Bacs' : 'a Faster Payment'} carries. Pay ${over.length === 1 ? 'it' : 'them'} at the bank another way.`);
  const blank = a.payees.filter((p) => !lettersFor(a.layout as 'bacs', p.name, 18));
  if (blank.length) throw new UserError(`The bank's file only takes plain letters and numbers, and nothing in the name ${who(blank)} is one. Add the name on the account in those letters.`);
}

export function makeFile(a: Asked): Made {
  const tag = `${a.number}${a.before ? `-${a.before + 1}` : ''}`;
  if (a.layout === 'list') return { name: `${tag} payments.csv`, type: 'text/csv', day: a.day, asOne: a.asOne, text: toCsv([['Name', 'Sort code', 'Account number', 'Amount', 'Reference'], ...a.payees.map((p) => [p.name, dashed(p.sort), p.account, pounds(p.amount), p.reference])]) };
  check(a);
  const l = a.layout, w = (s: string, n: number) => lettersFor(l, s, n), us = a.from.sort + a.from.account, day = a.day < a.today ? a.today : a.day;
  if (l === 'natwest' || l === 'santander') {
    const to = (p: Payee) => ({ 17: pounds(p.amount), 25: p.sort, 31: p.account, 33: w(p.name, l === 'natwest' ? 18 : 35), 37: w(p.reference, 18) || w(a.number, 18) }), ours = w(a.number, 18);
    const lines = a.asOne ? [row({ 4: '08', ...(a.wages && l === 'natwest' ? { 7: 'Y' } : {}), 9: ours, 13: us, 19: ddmmyyyy(day) }), ...a.payees.map((p) => row({ 4: '09', 16: 'GBP', ...to(p) }))]
      : a.payees.map((p) => row({ 4: '01', 9: ours, 13: us, 19: ddmmyyyy(day), ...to(p) }));
    return { name: `${tag}.txt`, type: 'text/plain', text: `${lines.join('\r\n')}\r\n`, day, asOne: a.asOne };
  }
  if (l === 'hsbc') {
    if (day > a.today) throw new UserError(`HSBC only takes a file on the day it is to be paid. Download this one on ${showDate(day)}.`);
    // Payments with the same reference for the batch leave as one amount. A reference of its own for each makes each a line of its own.
    const batch = (i: number) => w(a.asOne ? tag : `${tag}/${i + 1}`, 16);
    const lines = a.payees.map((p, i) => ['URNS', batch(i), w(p.reference, 16), a.from.sort, a.from.account, 'GB', w(p.name, 35), p.sort, p.account, pounds(p.amount), 'GBP', day.replace(/-/g, ''), w(p.reference, 140)]);
    return { name: `${tag}.csv`, type: 'text/csv', day, asOne: a.asOne, text: `${[['Transaction Type', 'Remitter Batch Reference', 'Customer Reference', 'DebtorAgent ClearingMmbrid', 'Debit Account Number', 'Debtor Country', 'Beneficiary Name', 'CreditorAgent ClearingMmbrid', 'Beneficiary Account Number', 'Transaction Amount', 'Payment Currency', 'Value Date (YYYYMMDD)', 'PAYMENT DETAILS 1'], ...lines].map((r) => r.join(',')).join('\r\n')}\r\n` };
  }
  const sun = a.from.serviceUser ?? '';
  if (!/^\d{6}$/.test(sun)) throw new UserError('A Bacs file needs your service user number, which your bank gives you. Add it to the account under Settings.');
  const { worked, paid } = bacsDays(a.day, a.today), total = sum(a.payees, (p) => p.amount), gap = (n: number) => ' '.repeat(n), pad = (s: string, n: number) => s.padEnd(n), num = (n: number, k: number) => String(n).padStart(k, '0');
  const serial = a.random(6), name = pad(w(a.from.name, 18), 18), /** One batch to a file, so its serial number is 1. */ file = `A${sun}S  1${sun}`, head = `${file}${serial}00010001${gap(6)}${julian(a.today)}${julian(addDays(worked, 1))} 000000${gap(20)}`;
  const text = [
    `VOL1${serial}${gap(31)}${sun}${gap(32)}1`, `HDR1${head}`, `HDR2F0200000100${gap(35)}00${gap(28)}`, `UHL1${julian(worked)}999999${gap(4)}000000001 DAILY  001${gap(40)}`,
    ...a.payees.map((p) => `${p.sort}${p.account}099${us}${a.wages ? `/${a.random(3)}` : gap(4)}${num(p.amount, 11)}${name}${pad(w(p.reference, 18), 18)}${pad(w(p.name, 18), 18)}`),
    `${us}017${us}${gap(4)}${num(total, 11)}${pad(w(a.number, 18), 18)}${pad('CONTRA', 18)}${name}`,
    `EOF1${head}`, `EOF2F0200000100${gap(35)}00${gap(28)}`, `UTL1${num(total, 13)}${num(total, 13)}${num(1, 7)}${num(a.payees.length, 7)}${gap(36)}`,
  ];
  return { name: `${tag}.txt`, type: 'text/plain', text: `${text.join('\r\n')}\r\n`, day: paid, asOne: true };
}
