import { type World, world } from './world';
import { addAsset, runDepreciation } from '@/server/domain/assets';
import { officers, saveCompany, saveOfficer } from '@/server/domain/company';
import { decideJournal, periodFor, submitJournal } from '@/server/domain/ledger';
import { type Answers, approveAccounts, beginAccounts, blank, type Made, made, postTax, saveQuestions } from '@/server/domain/yearly';
import { blankTax, finalReturn, saveTaxQuestions, type TaxQuestions } from '@/server/domain/ct-return';
import type { Day } from '@/lib/dates';

const EVERYBODY = ['assistant', 'accountant', 'manager', 'director', 'ceo', 'holder', 'staff', 'auditor', 'practice', 'system'];
/** A joinery company with one director, formed on the first day of a financial year unless the test says otherwise. */
export async function joinery(today: Day, o: { formed?: Day; details?: boolean } = {}): Promise<World> {
  const w = await world({ today, name: 'Marlow Joinery Ltd' }), about = { company_number: '99055512', address: '3 Saddler Row\nTarnwick TW3 1AB' };
  await w.db.q('update organisations set company_number = $2, address = $3 where id = $1', [w.org.id, about.company_number, about.address]);
  for (const who of EVERYBODY) Object.assign(w.as(who).org, about);
  if (o.details !== false) {
    await saveCompany(w.as('accountant'), { limited_by: 'shares', activity: 'Making and fitting wooden windows', formed_on: o.formed ?? '2025-04-01', office: '', utr: '99 01234 567' });
    await saveOfficer(w.as('accountant'), { name: 'Ines Marlow', role: 'director', starts_on: o.formed ?? '2025-04-01', ends_on: null });
  }
  return w;
}
/** A journal given as pounds by account code, with debits positive. Whatever is left over goes through the bank. */
export async function book(w: World, date: Day, description: string, lines: Record<string, number>): Promise<string> {
  const all = Object.entries(lines).map(([code, v]) => [code, Math.round(v * 100)] as const), left = -all.reduce((a, [, v]) => a + v, 0);
  const j = await submitJournal(w.as('accountant'), { date, description, lines: [...all, ...(left ? [['1200', left] as const] : [])].map(([code, v]) => ({ accountId: w.acc(code), ...(v > 0 ? { debit: v } : { credit: -v }) })) });
  await decideJournal(w.as('director'), j.id, true);
  return j.id;
}
/** Something bought from the bank account and put in the register. */
export async function buy(w: World, on: Day, name: string, code: string, cost: number, lifeMonths: number): Promise<string> {
  await book(w, on, `${name} bought`, { [code]: cost });
  return addAsset(w.as('accountant'), { name, costAccountId: w.acc(code), acquired: on, cost: Math.round(cost * 100), lifeMonths });
}
/** Closing a month has tests of its own, so here they are simply closed. */
export const closeTo = (w: World, day: Day): Promise<unknown> => w.db.q("update periods set status = 'closed', closed_at = nb_now(), closed_by = $3 where org_id = $1 and end_date <= $2 and status = 'open'", [w.org.id, day, w.as('manager').userId]);

/** What the questions page would send, with some of it changed. */
export async function answers(w: World, id: string, x: Partial<Omit<Answers, 'told' | 'small'>> & { told?: Partial<Answers['told']>; small?: Partial<Answers['small']> } = {}): Promise<Pick<Answers, 'ordinary' | 'leases' | 'soon' | 'tax_earlier' | 'told' | 'small'>> {
  const { answers: a } = (await made(w.as('accountant'), id)).row, all = { ...blank(), ...a, ordinary: true, ...x, told: { ...a.told, ...x.told }, small: { ...a.small, ...x.small } };
  return { ordinary: all.ordinary, leases: all.leases, soon: all.soon, tax_earlier: all.tax_earlier, told: all.told, small: all.small };
}
export const taxAnswers = (x: Partial<TaxQuestions> = {}): TaxQuestions => { const { done, kinds, extras, outside, ...rest } = blankTax(); return { ...rest, ...x }; };
export const states = (list: { key: string; state: string }[]): Record<string, string> => Object.fromEntries(list.map((c) => [c.key, c.state]));
export const todo = (list: { key: string; state: string }[]): string[] => list.filter((c) => c.state === 'todo').map((c) => c.key);
export const amounts = (m: Made) => m.figures.amounts;

export const BANK = { bank: 'Tarnwick & District Bank', sort: '40-11-22', account: '0012 3456', name: 'Marlow Joinery Ltd' }, INES = { name: 'Ines Marlow', as: 'Director' };
/** A first year that is over: its accounts approved on 18 April 2026 and, unless the test says otherwise, its tax return declared. Profit £29,400, tax £3,724. */
export async function firstYear(w: World, o: { declare?: boolean } = {}): Promise<{ accounts: string; ret: string }> {
  const acc = w.as('accountant'), mgr = w.as('manager');
  await book(w, '2025-04-01', 'Shares issued', { 3000: -100 }); await buy(w, '2025-05-10', 'Panel saw', '0040', 12_000, 60);
  await book(w, '2025-09-30', 'The year', { 4000: -96_400, 5000: 31_200, 6000: 24_000, 7000: 9_600 });
  await runDepreciation(acc, (await periodFor(mgr, '2026-03-31')).id); await closeTo(w, '2026-03-31');
  const accounts = await beginAccounts(acc, '2026-03-31'); await saveQuestions(acc, accounts, await answers(w, accounts, { told: { people: 2 } }));
  const ret = (await made(acc, accounts)).returns[0].id; await saveTaxQuestions(acc, ret, taxAnswers({ bank: BANK }));
  await postTax(mgr, accounts); await approveAccounts(mgr, accounts, { on: '2026-04-18', by: (await officers(acc))[0].id });
  if (o.declare !== false) await finalReturn(mgr, ret, INES);
  return { accounts, ret };
}
