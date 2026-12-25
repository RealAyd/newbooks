import { PensionOn, Relief } from './deductions';
import type { Frequency } from './calendar';
import type { Letter } from './papers';
import type { TaxYear } from './years';
import { Day, showDate } from '@/lib/dates';
import { money } from '@/lib/money';

// What an employer has to write to staff about their pension. The Occupational and Personal Pension Schemes (Automatic Enrolment)
// Regulations 2010 list, in Schedule 2, everything each letter has to say. The wording follows The Pensions Regulator's own templates.

export interface PensionLetter {
  from: Letter['from']; to: Letter['to']; date: Day; pension: TaxYear['pension']; frequency: Frequency;
  scheme: { name: string; /** How people reach the provider for an opt-out notice. */ contact: string | null; relief: Relief; on: PensionOn; employer: number; employee: number } | null;
  /** Put in because they earn enough, put back after leaving, joined because they asked, put off for a while, or not put in. */
  why: { kind: 'enrolled' | 'again' | 'asked'; since: Day } | { kind: 'waiting'; until: Day } | { kind: 'open' };
}
const PER: Record<Frequency, string> = { week: 'a week', fortnight: 'every two weeks', four_weeks: 'every four weeks', month: 'a month' };
const pounds = (p: number) => money(p, { round: p % 100 === 0 }), percent = (bp: number) => `${bp / 100}%`;
const SIGNED = 'Anything you write to us about this has to be signed by you. If you send it electronically, include the words "I confirm I personally submitted this notice to join a workplace pension scheme."';

export function pensionLetter(l: PensionLetter): Letter {
  const { week, month } = l.pension.period, trigger = `${pounds(week[0])} a week (${pounds(month[0])} a month)`, lower = `${pounds(week[1])} a week (${pounds(month[1])} a month)`, s = l.scheme, who = l.from.name;
  const done = (subject: string, body: string[]): Letter => ({ from: l.from, to: l.to, date: showDate(l.date), subject, body, sign: ['Yours sincerely', '', who] });
  /** What somebody who isn't in it can ask for. */
  const ask = ['You can ask us in writing at any time to put you in a pension, if you are aged at least 16 and under 75 and aren\'t already in one that we provide.', `- If you earn more than ${lower}, we also have to pay into it.`, `- If you earn ${lower} or less, we don't have to pay into it.`, SIGNED];
  if (l.why.kind === 'open' || l.why.kind === 'waiting') {
    const must = ['- are aged 22 or over', '- are under State Pension age', '- work, or usually work, in Great Britain', `- earn more than ${trigger}`];
    if (l.why.kind === 'waiting') return done(`Your workplace pension: we will look at this on ${showDate(l.why.until)}`, [
      `Employers have to provide a workplace pension for certain staff, and pay into it. The law lets us put this off for up to three months when somebody starts. We have put off enrolling you until ${showDate(l.why.until)}.`,
      `On that date we will enrol you in ${s ? s.name : 'our pension scheme'} automatically if you aren't already in a pension that we provide, and you:`, ...must, '# If you want to join before then', ...ask]);
    return done('Your workplace pension: you can ask to join', ['Employers have to provide a workplace pension, and to enrol staff who:', ...must,
      `You don't meet all of these at the moment, so we haven't enrolled you${s ? ` in ${s.name}` : ''}. If that changes, we will enrol you automatically and write to you again.`, '# If you want to join anyway', ...ask]);
  }
  if (!s) throw new Error('A letter about being enrolled needs a pension scheme.');
  const [, low, high] = l.pension.period[l.frequency], on = s.on === 'band' ? `your earnings between ${pounds(low)} and ${pounds(high)} ${PER[l.frequency]}` : s.on === 'basic' ? 'your basic pay' : 'your pay', since = showDate(l.why.since);
  const because = `you are aged 22 or over, are under State Pension age, and earn more than ${trigger}`;
  return done(l.why.kind === 'again' ? `You are back in our pension scheme from ${since}` : `You are in our pension scheme from ${since}`, [
    l.why.kind === 'enrolled' ? `Employers have to provide a workplace pension for certain staff, and pay into it. We have enrolled you in ${s.name} from ${since}, because ${because}.`
      : l.why.kind === 'again' ? `About every three years, employers have to put people who left the pension back in it. We have enrolled you in ${s.name} again from ${since}, because ${because}.` : `You asked to join, so we have enrolled you in ${s.name} from ${since}.`,
    'If you stay in, you will have a pension of your own when you retire. It belongs to you, even if you leave us.',
    '# What is paid in',
    ...(s.relief === 'sacrifice' ? [`- You give up ${percent(s.employee)} of ${on}, which comes off your pay each time you are paid. We pay that into the pension for you.`, `- We pay in another ${percent(s.employer)} ourselves.`]
      : [`- You pay ${percent(s.employee)} of ${on}. It is taken from your pay each time you are paid.`, `- We pay ${percent(s.employer)} of the same earnings.`]),
    s.relief === 'relief' ? `You get tax relief on what you pay in. We take ${percent(s.employee * 0.8)} from your pay, and the government adds the other ${percent(s.employee * 0.2)}.`
      : s.relief === 'net' ? 'You get tax relief on what you pay in, because it is taken from your pay before Income Tax is worked out. If you earn too little to pay Income Tax, you don\'t get any.'
        : 'There is no separate tax relief on this, because you pay no Income Tax or National Insurance on the pay you give up.',
    'These amounts go up and down with your earnings.',
    '# If you don\'t want to be in it',
    'You have the right to opt out. You have one month to do it. The month starts on the day you became a member or the day you are given this letter, whichever is later.',
    `To opt out, get an opt-out notice from ${s.name}, sign it, and give it to us before the month ends. If it is electronic, it has to say that you sent it yourself. We aren't allowed to give you the notice. ${s.contact ?? ''}`.trim(),
    'If you opt out in that month, you are treated as if you had never joined on this occasion, and we give you back whatever you paid in.',
    'After that month you can still stop paying in, under the rules of the scheme. What has already been paid in usually stays there until you retire.',
    '# If you change your mind',
    `If you opt out, you can ask us in writing to put you back in, and we have to do that once in any 12 months. We also pay in if you earn more than ${lower}.`, SIGNED,
    'Anybody who opts out or leaves is normally enrolled again automatically, about every three years. We will write to you when that happens, and you can opt out again.',
  ]);
}
