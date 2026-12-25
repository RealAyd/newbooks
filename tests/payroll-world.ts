import { expect } from 'vitest';
import { World, invariants } from './world';
import { NewPerson, addPerson, person, saveBefore, saveEmployer, saveSchedule } from '@/server/domain/employees';
import { cameWithPay, theEmployer } from '@/server/domain/pay-records';
import { approvePay, prepareRun, submitPay } from '@/server/domain/payroll';
import { taxYear } from '@/server/payroll/calendar';
import type { Day } from '@/lib/dates';

// An organisation that runs its payroll in NewBooks, and people to pay.
export type Different = { details?: Partial<NewPerson['details']>; pay?: Partial<NewPerson['pay']>; tax?: Partial<NewPerson['tax']>; bank?: NewPerson['bank']; paidFrom?: Day; /** Leaves out what they were paid earlier in the year, which NewBooks then asks for. */ unknown?: true };
/** Adds somebody on £36,000 a year, with whatever is different about them. Anybody who was here before payroll was had no pay earlier in the year, until a test says otherwise. */
export const addStaff = async (w: World, scheduleId: string, first: string, o: Different = {}): Promise<string> => {
  const id = await justAdd(w, scheduleId, first, o), e = await theEmployer(w.as('accountant')), p = await person(w.as('accountant'), id);
  if (!o.unknown && cameWithPay(e, p.row)) await saveBefore(w.as('accountant'), id, { year: taxYear(e.starts_on), taxable: 0, tax: 0, student: 0, postgrad: 0, pensionNet: 0, pensionOther: 0, ni: [] });
  return id;
};
const justAdd = async (w: World, scheduleId: string, first: string, o: Different): Promise<string> => (await addPerson(w.as('accountant'), {
  details: { firstNames: first, lastName: 'Tester', nino: null, born: '1985-05-05', gender: 'F', address: '1 High Street\nLeeds', postcode: 'LS1 1AA', scheduleId, startedOn: '2020-01-06', ...o.details },
  pay: { from: o.details?.startedOn ?? '2020-01-06', basis: 'salary', amount: 3_600_000, hours: 37.5, departmentId: w.dept('IT'), ...o.pay }, tax: { from: 'code', code: '1257L', ...o.tax }, bank: o.bank === undefined ? { sortCode: '20-00-00', accountNumber: '11112222' } : o.bank, paidFrom: o.paidFrom,
})).id;
/** Sets payroll up from a day, with everybody paid on the 28th. Gives back the schedule. */
export const startPayroll = async (w: World, startsOn: Day, o: Partial<Parameters<typeof saveEmployer>[1]> = {}): Promise<string> => {
  await saveEmployer(w.as('accountant'), { payeOffice: '123', payeReference: 'AB456', accountsReference: '123PA00012345', startsOn, small: false, allowance: true, levy: false, quarterly: false, bankAccountId: w.bank, eachPerson: false, ...o });
  return saveSchedule(w.as('accountant'), { name: 'Monthly staff', frequency: 'month', anchor: null, payDay: 28, inArrears: false });
};
export const passPay = async (w: World, run: string): Promise<void> => { await submitPay(w.as('accountant'), run); await approvePay(w.as('manager'), run); };
/** Works out and approves the pay that is next, on a day. */
export const payMonth = async (w: World, scheduleId: string, on: Day): Promise<string> => { w.at(on); const { id } = await prepareRun(w.as('accountant'), scheduleId); await passPay(w, id); return id; };
export const openTasks = async (w: World, kind: string): Promise<{ title: string; detail: string | null; entity_id: string; due_on: Day }[]> => (await w.db.q("select title, detail, entity_id, due_on from tasks where org_id = $1 and kind = $2 and status = 'open'", [w.org.id, kind])).sort((a, b) => (a.title < b.title ? -1 : 1));
export const soundBooks = async (w: World): Promise<void> => expect(await invariants(w)).toEqual({ ok: true, why: [] });
