'use server';
import { Fields, act, inWords, send, type Said } from '@/server/act';
import { UserError } from '@/server/context';
import { attach, openFile } from '@/server/domain/documents';
import * as staff from '@/server/domain/employees';
import { type Owes, payEach, payOwed, undoOwed } from '@/server/domain/pay-owed';
import { dropP45, gaveForms, gaveSsp1, makeP45, makeP60s, sendPension, toldPension } from '@/server/domain/pay-papers';
import { type Imported, importPeople } from '@/server/domain/pay-import';
import { employer } from '@/server/domain/pay-records';
import { wageFile } from '@/server/domain/paying';
import { approvePay, bringHours, cancelPay, clearLine, payOnce, prepareExtra, prepareRun, recordPaid, returnPay, sendBack, submitPay, typeHours, typeLine, undoPaid } from '@/server/domain/payroll';
import type { OrderKind, PensionOn, Relief } from '@/server/payroll/deductions';
import type { Frequency } from '@/server/payroll/calendar';
import { LEAVE, type Leave } from '@/server/payroll/leave';
import type { Letter, NiBasis } from '@/server/payroll/ni';
import type { LineKind } from '@/server/payroll/slip';
import type { Plan } from '@/server/payroll/years';
import { isId, me } from '@/server/session';
import { textOf } from '@/lib/csv';
import { showDate } from '@/lib/dates';
import { money, parseHours } from '@/lib/money';
import { few } from '@/lib/words';
import { oneOf } from '@/lib/pick';

const hours = (v: Fields, k: string, label: string): number | null => { const t = v.text(k); if (!t) return null; const n = parseHours(t); if (n === null) throw new UserError(`${label} needs a number of hours, such as 37.5 or 37:30.`); return n; };
const percent = (v: Fields, k: string, label: string): number => { const n = Number(v.text(k).replace(/[%\s]/g, '')); if (!v.text(k) || !Number.isFinite(n)) throw new UserError(`${label} needs a percentage, such as 5.`); return n; };
const count = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
/** Goes back to the part of somebody's page that a form belongs to. */
const page = (id: string) => `/payroll/people/${id}`;

// Setting up ----------------------------------------------------------------------------------------

export async function employerForm(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    const paye = v.text('paye'), m = /^(\d{3})\s*\/?\s*([A-Za-z0-9]{1,10})$/.exec(paye), first = !(await employer(c)), owed = (k: string, label: string) => v.moneyOr(k, label, 0);
    if (paye && !m) throw new UserError('An employer PAYE reference is three figures, a slash, and up to ten letters and figures, such as 123/AB456.');
    await staff.saveEmployer(c, {
      payeOffice: m?.[1] ?? null, payeReference: m?.[2] ?? null, accountsReference: v.maybe('accounts'), startsOn: v.day('starts', 'The first pay day here'), small: v.yes('small'), allowance: v.yes('allowance'), levy: v.yes('levy'), levyShare: v.text('levy_share') ? v.money('levy_share', 'Your share of the levy allowance') : null, quarterly: v.text('often') === 'quarter', bankAccountId: v.idOrNone('bank'), eachPerson: v.text('each') === 'each', emailSlips: v.yes('email'),
      before: { allowance: owed('had_allowance', 'Employment Allowance used'), recovered: owed('had_recovered', 'Family leave pay reclaimed'), compensation: owed('had_compensation', 'Compensation for employer National Insurance'), levy: owed('had_levy', 'Apprenticeship Levy paid'), paybill: owed('had_paybill', 'Pay the levy was worked out on') },
    });
    return first ? { go: '/payroll/settings', said: 'Payroll is set up. Next, say when people are paid.' } : 'Payroll settings saved.';
  });
}
export async function schemeForm(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    if (v.text('do') === 'remove') { await staff.savePension(c, null); return 'The pension has been taken out. Nobody will be enrolled.'; }
    await staff.savePension(c, { name: v.text('name'), reference: v.maybe('reference'), contact: v.maybe('contact'), relief: v.text('relief') as Relief, on: v.text('on') as PensionOn, employer: percent(v, 'employer', 'Your contribution'), employee: percent(v, 'employee', 'Their contribution'), occupational: v.yes('occupational'), wait: Number(v.text('wait')) || 0, reenrolOn: v.dayOr('reenrol') });
    return 'Pension saved. Pay that is still being checked has been worked out again.';
  });
}
export async function scheduleForm(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    const id = v.idOrNone('id'), frequency = v.text('frequency') as Frequency, month = frequency === 'month';
    await staff.saveSchedule(c, { name: v.text('name'), frequency, anchor: month ? null : v.day('anchor', 'The first day of a pay period'), payDay: month ? v.number('day', 'The day of the month') : v.number('after', 'Days until they are paid'), inArrears: v.text('covers') === 'before' }, id);
    return id ? 'Pay day saved.' : 'Pay day added.';
  });
}
export async function useDay(f: FormData): Promise<Said> { return act(f, async (c, v) => { const on = v.yes('on'); await staff.useSchedule(c, v.id(), on); return on ? 'It can be used again.' : 'It won\'t be offered for anybody new, and no more pay is worked out for it.'; }); }

// People --------------------------------------------------------------------------------------------

const detailsOf = (v: Fields): staff.DetailsIn => ({
  title: v.maybe('title'), firstNames: v.text('first'), lastName: v.text('last'), nino: v.maybe('nino'), born: v.day('born', 'Date of birth'), gender: (v.maybe('gender') as 'F' | 'M' | null), address: v.maybe('address'), postcode: v.maybe('postcode'), country: v.maybe('country'), email: v.maybe('email'), job: v.maybe('job'),
  scheduleId: v.id('schedule', 'when they are paid'), startedOn: v.day('started', 'Start date'), userId: v.idOrNone('user'), irregular: v.yes('irregular'), oldNumber: v.maybe('old_number'), once: v.yes('once'), lastDay: v.yes('once') ? v.day('last_day', 'The last day of the work') : null,
});
const rateOf = (v: Fields, from: string): staff.PayIn => {
  const basis = v.text('basis') === 'hourly' ? 'hourly' as const : 'salary' as const, works = v.all('works').map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n <= 6);
  if (!works.length) throw new UserError('Tick the days they usually work. Sick pay and pay for part of a month are worked out from them.');
  return { from, basis, amount: v.money('amount', basis === 'hourly' ? 'Hourly rate' : 'Salary'), hours: hours(v, 'hours', 'Hours a week'), works, departmentId: v.idOrNone('department'), fundId: v.idOrNone('fund') };
};
const taxOf = (v: Fields): staff.TaxIn => {
  const from = v.text('from') as staff.TaxIn['from'], p45 = from === 'p45', director = v.yes('director');
  return {
    from, code: v.maybe('code'), week1: v.yes('week1'), statement: (v.maybe('statement') as 'A' | 'B' | 'C' | null), earlierPay: p45 ? v.moneyOr('earlier_pay', 'Pay from the P45', 0) : undefined, earlierTax: p45 ? v.moneyOr('earlier_tax', 'Tax from the P45', 0) : undefined, on: v.dayOr('on'),
    niBasis: (v.maybe('ni') as NiBasis | null) ?? 'standard', niUntil: v.dayOr('ni_until'), apprenticeFrom: v.dayOr('apprentice'), directorFrom: director ? v.day('director_from', 'The day they became a director') : null, directorTo: director ? v.dayOr('director_to') : null, directorWay: v.text('director_way') === 'usual' ? 'usual' : 'yearly', plan: (v.maybe('plan') as Plan | null), postgrad: v.yes('postgrad'), workplace: v.maybe('workplace'),
  };
};
export async function hire(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    const d = detailsOf(v), sort = v.text('sort'), account = v.text('account');
    const p = await staff.addPerson(c, { details: d, pay: rateOf(v, d.startedOn), tax: taxOf(v), bank: sort || account ? { sortCode: sort, accountNumber: account, accountName: v.maybe('account_name') } : null, number: v.maybe('number'), paidFrom: v.dayOr('paid_from') });
    return { go: page(p.id), said: `${d.firstNames} ${d.lastName} has been added, with payroll number ${p.number}.` };
  });
}
export async function details(f: FormData): Promise<Said> { return act(f, async (c, v) => { const more = await staff.saveDetails(c, v.id(), detailsOf(v)); return `Details saved.${more ? ` ${more}` : ''}`; }); }
export async function tax(f: FormData): Promise<Said> { return act(f, async (c, v) => { await staff.saveTax(c, v.id(), taxOf(v)); return 'Tax and National Insurance saved. Pay that is still being checked has been worked out again.'; }); }
export async function payee(f: FormData): Promise<Said> {
  return act(f, async (c, v) => { await staff.savePayee(c, v.id(), v.text('do') === 'remove' ? null : { sortCode: v.text('sort'), accountNumber: v.text('account'), accountName: v.maybe('account_name') }); return v.text('do') === 'remove' ? 'Bank details taken off.' : 'Bank details saved. The next pay run says they changed, so that whoever checks it can make sure.'; });
}
export async function rate(f: FormData): Promise<Said> { return act(f, async (c, v) => { const p = rateOf(v, v.day('from', 'The first day at this pay')); await staff.setPay(c, v.id(), p); return `Pay saved from ${showDate(p.from)}.`; }); }
export async function dropRate(f: FormData): Promise<Said> { return act(f, async (c, v) => { await staff.dropPay(c, v.id(), v.day('from', 'That change')); return 'Taken off.'; }); }
export async function leaving(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    if (v.text('do') === 'undo') { await staff.setLeaving(c, v.id(), null); return 'They aren\'t leaving any more.'; }
    const died = v.text('why') === 'died', on = v.day('on', died ? 'The day they died' : 'Their last day'), more = await staff.setLeaving(c, v.id(), on, died);
    return `Saved. ${died ? 'Pay up to that day is worked out next time.' : `Their pay stops on ${showDate(on)}, and their P45 is made after their last pay day.`}${more ? ` ${more}` : ''}`;
  });
}
export async function toldThem(f: FormData): Promise<Said> { return act(f, async (c, v) => { await staff.toldOrders(c, v.id()); return 'Noted.'; }); }
export async function item(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    if (v.text('do') === 'stop') { await staff.stopItem(c, v.id('item'), v.day('on', 'The last day')); return 'Stopped.'; }
    await staff.addItem(c, v.id(), { kind: v.text('kind') as staff.ItemIn['kind'], name: v.text('name'), amount: v.money('amount', 'The amount'), from: v.day('from', 'The first day'), to: v.dayOr('to'), stopAt: v.text('stop_at') ? v.money('stop_at', 'The total') : null, accountId: v.idOrNone('account') });
    return 'Added. It is in every pay from then on.';
  });
}
export async function order(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    if (v.text('do') === 'stop') { await staff.stopOrder(c, v.id('order'), v.day('on', 'The last day')); return 'Stopped.'; }
    await staff.addOrder(c, v.id(), { kind: v.text('kind') as OrderKind, payee: v.text('payee'), reference: v.maybe('reference'), received: v.day('received', 'The day it arrived'), amount: v.moneyOr('amount', 'The amount', 0), protect: v.moneyOr('protect', 'What they must be left with', 0), owed: v.text('owed') ? v.money('owed', 'The total owed') : null, fee: v.yes('fee'), from: v.dayOr('from') });
    return 'Added. It is taken from their next pay.';
  });
}
export async function away(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    if (v.text('do') === 'remove') { await staff.dropAbsence(c, v.id('absence')); return 'Taken out. If it had been paid, their next pay puts that right.'; }
    const kind = oneOf(LEAVE, v.text('kind'));
    if (!kind) throw new UserError('Choose what kind of time away it is.');
    const k = LEAVE[kind];
    await staff.recordAbsence(c, v.id(), { kind, from: v.day('from', 'The first day away'), to: v.dayOr('to'), about: k.asks ? v.day('about', k.asks) : null, fullPay: v.yes('full'), weeks: v.numberOr('weeks', 'Weeks'), whyNot: v.yes('not') ? v.need('why_not', 'The reason they can\'t have it') : null, average: v.text('average') ? v.money('average', 'Average weekly earnings') : null, settledTo: v.dayOr('settled'), had: v.numberOr('had', 'Days already paid') ?? 0,
      partner: { firstNames: v.maybe('partner_first'), lastName: v.maybe('partner_last'), nino: v.maybe('partner_nino') }, niPostcode: v.yes('north') ? v.need('ni_postcode', 'The postcode of the place they work') : null, miscarriage: v.yes('miscarriage') }, v.idOrNone('absence'));
    return v.idOrNone('absence') ? 'Saved.' : 'Recorded. It is in the next pay that covers it.';
  });
}
export async function ssp1(f: FormData): Promise<Said> { return act(f, async (c, v) => { await gaveSsp1(c, v.id('absence'), v.day('on', 'The day they had it')); return 'Recorded.'; }); }
export async function pension(f: FormData): Promise<Said> { return act(f, async (c, v) => staff.choosePension(c, v.id(), { choice: v.text('choice') as 'join' | 'leave' | 'assess' | 'none', on: v.text('choice') === 'join' || v.text('choice') === 'leave' ? v.day('on', 'The day') : c.today, why: v.maybe('why') })); }
export async function contribution(f: FormData): Promise<Said> {
  return act(f, async (c, v) => { const own = v.text('own') === 'own'; await staff.setContribution(c, v.id(), own ? { employee: percent(v, 'employee', 'Their contribution'), employer: percent(v, 'employer', 'Your contribution') } : { employee: null, employer: null }); return own ? 'Their own contributions are saved.' : 'They pay the same as everybody else.'; });
}
const EARLIER = ['earned', 'at_lel', 'to_pt', 'to_uel', 'employee', 'employer'] as const, FAMILY = ['smp', 'sap', 'spp', 'shpp', 'spbp', 'sncp'] as const;
export async function before(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    const m = (k: string, label: string) => v.moneyOr(k, label, 0), ni: staff.BeforeIn['ni'] = [];
    for (const n of ['', '2']) {
      const letter = v.text(`letter${n}`), [earned, atLel, toPt, toUel, employee, employer2] = EARLIER.map((k) => m(`${k}${n}`, 'National Insurance so far'));
      if (letter && (earned || employee || employer2)) ni.push({ letter: letter as Letter, earned, atLel, toPt, toUel, employee, employer: employer2 });
    }
    await staff.saveBefore(c, v.id(), { year: v.number('year', 'The tax year'), taxable: m('taxable', 'Taxable pay'), tax: m('tax', 'Tax'), student: m('student', 'Student loan'), postgrad: m('postgrad', 'Postgraduate loan'), pensionNet: m('pension_net', 'Pension before tax'), pensionOther: m('pension_other', 'Other pension'), ni, statutory: Object.fromEntries(FAMILY.map((k) => [k, m(k, 'Family leave pay')]).filter(([, n]) => n)) });
    return 'Saved. Tax and National Insurance carry on from these figures.';
  });
}
/** Reads a file of people. The first time nothing is kept, so that the totals can be checked against the old system. */
export async function bring(f: FormData): Promise<{ error?: string; read?: Imported }> {
  const c = await me(), v = new Fields(f);
  try {
    const [file] = await v.files('file');
    if (!file) throw new UserError('Choose a file.');
    const read = await importPeople(c, textOf(file.bytes), v.yes('keep'));
    if (read.kept) await send(c);
    return { read };
  } catch (e) { return { error: inWords(e) }; }
}

// Forms and letters ---------------------------------------------------------------------------------

export async function p45(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    if (v.text('do') === 'drop') { await dropP45(c, v.id('form')); return 'Taken back. Make it again once their record is right.'; }
    const { how } = await makeP45(c, v.id());
    return how === 'online' ? 'Their P45 is ready, and they have been told where to find it.' : how === 'email' ? 'Their P45 is on its way to them by email.' : 'Their P45 is ready. Print it, give it to them, and record the day.';
  });
}
export async function p60s(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    const r = await makeP60s(c, v.number('year', 'The tax year'));
    if (!r.made && !r.replaced) return 'Everybody already has theirs.';
    return `${[r.made && `${count(r.made, 'P60')} made`, r.replaced && `${r.replaced} replaced`].filter(Boolean).join(' and ')}. ${r.paper ? `Print ${r.paper === 1 ? 'one' : count(r.paper, 'of them', 'of them')} for people who can't be reached by email.` : 'Everybody has been told.'}`;
  });
}
export async function gave(f: FormData): Promise<Said> { return act(f, async (c, v) => { const ids = v.all('form').flatMap((x) => x.split(',')).filter(isId), n = await gaveForms(c, { ids, on: v.day('on', 'The day') }); return n === 1 ? 'Recorded.' : `${n} recorded.`; }); }
export async function pensionLetter(f: FormData): Promise<Said> {
  return act(f, async (c, v) => { if (v.text('do') === 'email') { await sendPension(c, v.id()); return 'The letter is on its way.'; } await toldPension(c, v.id(), v.day('on', 'The day they had it')); return 'Recorded.'; });
}

// Pay runs ------------------------------------------------------------------------------------------

export async function prepare(f: FormData): Promise<Said> { return act(f, async (c, v) => { const r = await prepareRun(c, v.id('schedule', 'when they are paid')); return { go: `/payroll/runs/${r.id}`, said: `${r.number} has been worked out.` }; }); }
export async function extra(f: FormData): Promise<Said> {
  return act(f, async (c, v) => { const r = await prepareExtra(c, { scheduleId: v.id('schedule', 'when they are usually paid'), payDay: v.day('day', 'The day they will be paid'), employeeIds: v.all('person').filter(isId) }); return { go: `/payroll/runs/${r.id}`, said: `${r.number} is ready. Open each person and add what they are being paid.` }; });
}
export async function paidOnce(f: FormData): Promise<Said> {
  return act(f, async (c, v) => { const r = await payOnce(c, { employeeId: v.id(), payDay: v.day('day', 'The day they will be paid'), amount: v.money('amount', 'What they are being paid'), name: v.text('name') }); return { go: `/payroll/runs/${r.id}`, said: `${r.number} is ready to check and send for approval.` }; });
}
export async function line(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    const at = { runId: v.id('run'), employeeId: v.id('person') }, key = v.maybe('key');
    if (v.text('do') === 'clear') { await clearLine(c, { ...at, key: v.text('key') }); return v.text('key').startsWith('own:') ? 'Taken away.' : 'Back to what NewBooks worked out.'; }
    const by = v.text('by') === 'hours';
    await typeLine(c, { ...at, key, kind: (v.maybe('kind') as LineKind | null) ?? undefined, name: v.text('name'), amount: by ? null : v.money('amount', 'The amount'), quantity: by ? hours(v, 'quantity', 'This') : null, rate: by && v.text('rate') ? v.money('rate', 'The rate') : null, accountId: v.idOrNone('account'), note: v.text('note') });
    return key ? 'Changed, and the payslip worked out again.' : 'Added, and the payslip worked out again.';
  });
}
export async function hoursForm(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    const all = v.all('person').filter(isId).filter((p) => v.text(`hours_${p}`) !== ''), rows = all.map((p) => ({ employeeId: p, hours: hours(v, `hours_${p}`, 'Hours')!, overtime: hours(v, `over_${p}`, 'Overtime') ?? 0, was: v.text(`was_${p}`) })).filter((r) => r.was !== `${r.hours} ${r.overtime} ${v.text('times')}`);
    if (!all.length) throw new UserError('Enter somebody\'s hours. Enter 0 for anybody who didn\'t work.');
    if (!rows.length) return 'Nothing has been changed.';
    const n = await typeHours(c, v.id('run'), rows, Number(v.text('times')) || 1.5);
    return `Hours saved for ${count(n, 'person', 'people')}, and their pay worked out again.`;
  });
}
export async function hoursFile(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    const [file] = await v.files('file');
    if (!file) throw new UserError('Choose a file.');
    await openFile(file);
    const r = await bringHours(c, v.id('run'), textOf(file.bytes), Number(v.text('times')) || 1.5), names = (xs: string[]) => few(xs, 5);
    // The file is what the hours came from, so it stays with the pay run.
    await attach(c, 'pay_run', v.id('run'), [file]);
    return [`Hours read for ${count(r.people, 'person', 'people')}, and their pay worked out again.`, r.missing.length && `${names(r.missing)} ${r.missing.length === 1 ? 'isn\'t' : 'aren\'t'} in the file, so their hours still have to be entered.`, r.split.length && `${names(r.split)} had more than one rate in this time, so enter those hours on the payslip.`, r.salaried.length && `${names(r.salaried)} ${r.salaried.length === 1 ? 'is' : 'are'} paid a salary, so those hours weren't used.`].filter(Boolean).join(' ');
  });
}
export async function submit(f: FormData): Promise<Said> { return act(f, async (c, v) => { await submitPay(c, v.id()); return 'Sent for approval.'; }); }
export async function decide(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    if (v.text('do') === 'back') { await sendBack(c, v.id(), v.text('comment')); return 'Sent back.'; }
    const r = await approvePay(c, v.id());
    return `Approved: ${money(r.net)} for ${count(r.people, 'person', 'people')}. The cost is in the ledger, and payslips are on their way.`;
  });
}
export async function cancelRun(f: FormData): Promise<Said> { return act(f, async (c, v) => { await cancelPay(c, v.id(), v.text('why'), v.count('seen')); return 'Cancelled.'; }); }
export async function bankFile(f: FormData): Promise<Said> {
  return act(f, async (c, v) => { const { name, type, text, upload } = await wageFile(c, v.id(), v.count('seen')); return { save: { name, type, text }, said: upload ? 'The file is in your downloads. Upload it at your bank once.' : 'The list is in your downloads.' }; });
}
export async function paid(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    const some = v.all('person').filter(isId);
    if (v.text('some') === 'yes' && !some.length) throw new UserError('Tick who has been paid.');
    const r = await recordPaid(c, v.id(), { date: v.day('date', 'The day they were paid'), bankAccountId: v.idOrNone('bank'), employeeIds: v.text('some') === 'yes' ? some : undefined });
    return `Recorded as paid: ${money(r.net)}.${r.left ? ` ${money(r.left)} is still to be paid.` : ''}`;
  });
}
export async function notPaid(f: FormData): Promise<Said> { return act(f, async (c, v) => { await undoPaid(c, v.id(), v.text('why')); return 'It is no longer recorded as paid.'; }); }
export async function cameBack(f: FormData): Promise<Said> {
  return act(f, async (c, v) => { const r = await returnPay(c, v.id(), { employeeId: v.id('person', 'whose pay came back'), date: v.day('date', 'The day it came back'), bankAccountId: v.idOrNone('bank'), why: v.text('why') }); return `${money(r.amount)} is owed to them again. Check their bank details, then pay them.`; });
}

// Sending on what was kept back ---------------------------------------------------------------------

export async function sentOn(f: FormData): Promise<Said> {
  return act(f, async (c, v) => { const amount = v.money('amount', 'What was paid'); await payOwed(c, { kind: v.text('kind') as Owes, whose: v.text('whose') || undefined, amount, date: v.day('date', 'The day it was paid'), bankAccountId: v.idOrNone('bank'), reference: v.maybe('reference') }); return `${money(amount)} recorded as paid.`; });
}
/** Each one ticked is recorded as paid in full. */
export async function sentAll(f: FormData): Promise<Said> {
  return act(f, async (c, v) => { const each = v.all('pick').map((n) => ({ whose: v.text(`whose_${n}`), amount: Number(v.text(`amount_${n}`)) })).filter((x) => x.whose && Number.isSafeInteger(x.amount)), paid = await payEach(c, each, { date: v.day('date', 'The day they were paid'), bankAccountId: v.idOrNone('bank') }); return `${count(each.length, 'payment')} recorded, ${money(paid)} in all.`; });
}
export async function notSent(f: FormData): Promise<Said> { return act(f, async (c, v) => { await undoOwed(c, v.id(), v.text('why')); return 'It is owed again.'; }); }
