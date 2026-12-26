'use server';
import { act, type Said } from '@/server/act';
import { UserError, usesCurrencies } from '@/server/context';
import { type Filed, accountsElsewhere, askHouse, connectHouse, isLost, sayHouseHas, sendAccounts } from '@/server/domain/accounts-filing';
import { type Before, POLICIES, type Start, approveAccounts, dropAccounts, postDeferred, postTax, rowOf, saveBefore, saveKind, saveQuestions, undoApproval } from '@/server/domain/yearly';
import type { Told } from '@/server/filing/accounts';
import type { Amounts } from '@/server/filing/figures';
import { HEADINGS, type Heading } from '@/server/filing/headings';
import { money } from '@/lib/money';
import { upper } from '@/lib/words';

/** Whole pounds as somebody typed them. An empty box is nothing. */
const whole = (typed: string | undefined, label: string, signed = false): number => {
  const s = (typed ?? '').replace(/[£,\s]/g, '');
  if (!s) return 0;
  const n = Number(s);
  if (!Number.isInteger(n) || (!signed && n < 0)) throw new UserError(`${label} needs a whole number of pounds${signed ? '' : ', or nothing'}.`);
  return n;
};
export async function kind(f: FormData): Promise<Said> {
  return act(f, async (c, v) => { const small = v.text('framework') === 'small'; await saveKind(c, v.id(), small ? 'small' : 'micro'); return `These are now ${small ? 'small company' : 'micro-entity'} accounts.`; });
}
export async function tax(f: FormData): Promise<Said> {
  return act(f, async (c, v) => { const j = await postTax(c, v.id()); return `${j.number} puts ${money(Math.abs(j.amount))} of corporation tax in the accounts.`; });
}
export async function deferred(f: FormData): Promise<Said> {
  return act(f, async (c, v) => { const j = await postDeferred(c, v.id()); return `${j.number} brings deferred tax to what it should be, with ${money(Math.abs(j.amount))}.`; });
}
export async function approve(f: FormData): Promise<Said> {
  return act(f, async (c, v) => { await approveAccounts(c, v.id(), { on: v.day('on', 'The day the directors approved them'), by: v.id('by', 'the director who signed') }); return 'The accounts are approved. They stay exactly as they are now.'; });
}
export async function unapprove(f: FormData): Promise<Said> {
  return act(f, async (c, v) => { await undoApproval(c, v.id(), v.text('why')); return 'The accounts are a draft again.'; });
}
export async function drop(f: FormData): Promise<Said> {
  return act(f, async (c, v) => { await dropAccounts(c, v.id()); return { go: '/yearly', said: 'Those accounts are removed. They can be started again.' }; });
}

const TRADING = ['yes', 'stopped', 'never'] as const, LEASES = ['none', 'in', 'out'] as const, of = <T extends string>(list: readonly T[], v: string): T => (list.includes(v as T) ? (v as T) : list[0]);
/** What the directors say that the ledger can't. Whatever the page didn't ask stays as it was. */
export async function questions(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    const id = v.id(), row = await rowOf(c, id), was = row.answers, n = (k: string, label: string, signed = false) => whole(v.text(k), label, signed);
    const told: Omit<Told, 'small'> = {
      ...was.told, people: n('people', 'The number of people employed'), dormant: v.yes('dormant'), trading: of(TRADING, v.text('trading')), winding_up: v.yes('winding_up'), length: f.has('length') ? v.text('length') : was.told.length, security: v.text('security'), elsewhere: v.text('elsewhere'), show_profit: v.yes('show_profit'),
      loans: v.rows('loans').map((r) => ({ officer: r.officer, terms: r.terms, start: whole(r.start, 'What was owed at the start'), lent: whole(r.lent, 'What was lent'), repaid: whole(r.repaid, 'What was repaid'), dropped: whole(r.dropped, 'What was written off') })),
      guarantees: v.rows('guarantees').map((r) => ({ officer: r.officer, terms: r.terms, most: whole(r.most, 'The most a guarantee could cost'), paid: whole(r.paid, 'What has been paid under a guarantee') })),
      commitments: v.rows('commitments').map((r) => ({ what: r.what, amount: whole(r.amount, 'Each commitment'), before: whole(r.before, 'Each commitment a year earlier'), kind: of(['other', 'pension', 'group'] as const, r.kind) })),
    };
    const small = row.framework !== 'small' ? was.small : {
      ...was.small, doubts: v.text('doubts'), events: v.text('events'), exceptional: v.text('exceptional'), parent: v.text('parent'), secured: n('secured', 'The loans that are secured'), secured_on: v.text('secured_on'), five_years: n('five_years', 'What is due after five years'), late_debtors: n('late_debtors', 'What is due from debtors after a year'),
      short_leases: { cost: n('lease_cost', 'The rent charged this year'), within: n('lease_within', 'The rent due within a year'), between: n('lease_between', 'The rent due in two to five years'), after: n('lease_after', 'The rent due after five years') },
      policies: { ...Object.fromEntries((Object.keys(POLICIES) as (keyof typeof POLICIES)[]).map((k) => [k, v.text(`policy_${k}`) || POLICIES[k]])) as typeof POLICIES, ...(usesCurrencies(c.org) || v.text('policy_currency') ? { currency: v.text('policy_currency') } : {}) },
      lives: { ...was.small.lives, ...Object.fromEntries([...f.keys()].filter((k) => k.startsWith('life_')).map((k) => [k.slice(5), v.text(k)])) },
      related: v.rows('related').map((r) => ({ who: r.who, what: r.what, amount: whole(r.amount, 'What went between related parties'), owed: whole(r.owed, 'What is still owed between related parties'), terms: r.terms })),
      shares: v.rows('shares').map((r) => ({ kind: r.kind, number: whole(r.number, 'The number of shares'), nominal: whole(r.nominal, 'The nominal value of the shares') })),
      donations: v.rows('donations').map((r) => ({ to: r.to, amount: whole(r.amount, 'Each political donation') })),
    };
    await saveQuestions(c, id, { ordinary: v.yes('ordinary'), leases: of(LEASES, v.text('leases')), soon: n('soon', 'The part of the loans due within a year'), tax_earlier: n('tax_earlier', 'The change to the tax of earlier years', true), told, small });
    return { go: `/yearly/${id}`, said: 'The answers are saved.' };
  });
}
/** Last year's figures, typed in from accounts that were made somewhere else. */
export async function before(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    const id = v.id(), amounts: Amounts = {};
    for (const h of Object.keys(HEADINGS) as Heading[]) { const x = whole(v.text(`was_${h}`), HEADINGS[h].name, true); if (x) amounts[h] = x; }
    const b: Before = { amounts, dividends: whole(v.text('dividends'), 'Dividends'), people: v.text('people') ? whole(v.text('people'), 'The number of people employed') : null, checked: v.yes('checked') };
    const codes = [...new Set([...f.keys()].filter((k) => k.startsWith('start_')).map((k) => k.split('_')[1]))], part = (code: string, k: string, label: string) => whole(v.text(`start_${code}_${k}`), label);
    const start: Start | null = codes.length ? Object.fromEntries(codes.map((code) => [code, { cost: part(code, 'cost', 'What it had cost'), used: part(code, 'used', 'Its depreciation'), sold_cost: part(code, 'soldcost', 'The cost of what was sold'), sold_used: part(code, 'soldused', 'The depreciation of what was sold') }])) : null;
    await saveBefore(c, id, b, start);
    return { go: `/yearly/${id}`, said: 'Last year\'s figures are saved.' };
  });
}

/** What came of accounts that were sent, in a sentence. */
function came(f: Filed): string | { wrong: string } {
  if (f.status === 'accepted') return `Companies House has accepted the ${f.title}.`;
  if (f.status === 'refused') return { wrong: `${upper(f.title)}: ${f.problem}` };
  if (isLost(f)) return { wrong: `It isn't known yet whether Companies House has the ${f.title}. ${f.problem ?? ''}`.trim() };
  return f.answer.parked ? { wrong: f.problem ?? '' } : `Companies House has the ${f.title} and is examining them, which can take a few days. NewBooks goes on asking.`;
}
/** Keeps the presenter's ID and code that Companies House gave. The code is used exactly as it was typed. */
export async function house(f: FormData): Promise<Said> {
  return act(f, async (c, v) => { await connectHouse(c, { presenter: v.text('presenter'), code: String(f.get('presenter_code') ?? ''), email: v.text('email') }); return 'Companies House knows that presenter ID and code. They are kept sealed, and the accounts can be sent.'; });
}
export async function file(f: FormData): Promise<Said> {
  return act(f, async (c, v) => came(await sendAccounts(c, v.id(), { code: String(f.get('company_code') ?? '') })));
}
export async function filedElsewhere(f: FormData): Promise<Said> {
  return act(f, async (c, v) => { await accountsElsewhere(c, v.id()); return 'Recorded that the accounts were filed at Companies House another way.'; });
}
export async function houseAsk(f: FormData): Promise<Said> {
  return act(f, async (c, v) => { const { last, all } = await askHouse(c, v.id()), now = last ?? all.at(-1); return now ? came(now) : 'Nothing has been sent.'; });
}
/** Somebody has asked Companies House themselves whether it has accounts whose answer never came. */
export async function houseHas(f: FormData): Promise<Said> {
  return act(f, async (c, v) => { const yes = v.text('has') === 'yes'; await sayHouseHas(c, v.id('filing'), yes); return yes ? 'Recorded that Companies House has them.' : 'Recorded that Companies House doesn\'t have them. They can be sent again.'; });
}
