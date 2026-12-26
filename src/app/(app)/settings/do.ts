'use server';
import { act, type Said } from '@/server/act';
import { MODULES, ROLES, type Role, UserError } from '@/server/context';
import { EFFORT, maybe, whose } from '@/server/core';
import { addMember, saveBank, saveDepartment, saveModules, saveOrg, saveSettings, setPassword, updateMember } from '@/server/org';
import { money } from '@/lib/money';

export async function organisation(f: FormData): Promise<Said> {
  return act(f, async (c, v) => { const r = await saveOrg(c, { name: v.text('name'), vatNumber: v.text('vat'), vatFrom: v.dayOr('from'), companyNumber: v.text('company'), address: v.text('address'), email: v.text('email') }); return `Details saved.${r.invoices ? ` ${money(r.vat)} of VAT on ${r.invoices} invoice${r.invoices === 1 ? '' : 's'} since then has moved out of your costs, to be reclaimed on your next return.` : ''}`; });
}
export async function bank(f: FormData): Promise<Said> {
  return act(f, async (c, v) => { const id = v.idOrNone('id'); await saveBank(c, id, { name: v.text('name'), sortCode: v.text('sort'), accountNumber: v.text('account'), currency: v.text('currency') || undefined, iban: v.text('iban'), bic: v.text('bic'), ...(id && v.text('file') ? { pays: { file: v.text('file'), asOne: v.text('one') === 'yes', serviceUser: v.text('su') } } : {}) }); return id ? 'Bank account saved.' : 'Bank account added.'; });
}
export async function modules(f: FormData): Promise<Said> {
  return act(f, async (c, v) => { await saveModules(c, v.all('module').filter((m) => m in MODULES)); return 'Saved. The menu has changed to match.'; });
}
export async function limits(f: FormData): Promise<Said> {
  return act(f, async (c, v) => { await saveSettings(c, { directorLimit: v.money('director', 'The amount a finance director approves'), priceTolerancePercent: v.number('percent', 'The percentage'), priceTolerancePence: v.money('pence', 'The amount'), advanceFrom: v.money('advance', 'The amount to share out'), quotes: v.text('quotes') ? { count: v.number('quotes', 'The number of quotes'), above: v.moneyOr('quotesAbove', 'The amount above which quotes are needed', 0) } : null, alone: v.yes('alone') }); return 'Limits saved. They apply from now on.'; });
}
export async function assistant(f: FormData): Promise<Said> {
  return act(f, async (c, v) => { const on = v.yes('ai'); await saveSettings(c, { ai: on }); return on ? 'Claude is on.' : 'Claude is off. Nothing is sent to it.'; });
}
export async function worth(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    const effort = Object.fromEntries(Object.keys(EFFORT).flatMap((k) => { const n = v.numberOr(`effort.${k}`, EFFORT[k]!.label); return n === null ? [] : [[k, Math.round(n * 60)]]; }));
    await saveSettings(c, { hourlyCost: v.moneyOr('hourly', 'The cost of an hour', 0), effort });
    return 'Saved. Work done from now on is counted this way.';
  });
}
const roleOf = (s: string): Role => { if (!(s in ROLES)) throw new UserError('Choose a role.'); return s as Role; };
export async function person(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    const email = v.need('email', 'Their email'), known = await maybe(c, 'select 1 from users where lower(email) = $1', [email.toLowerCase()]), name = v.text('name');
    const id = await addMember(c, { name, email, role: roleOf(v.text('role')), departmentId: v.idOrNone('department'), supplierId: v.idOrNone('supplier'), approvalLimit: v.moneyOr('limit', 'The limit', 0), password: v.text('password') });
    return { go: `/settings/people/${id}`, said: known ? 'Added. They already use NewBooks, so they sign in with the password they have.' : 'Added. Give them the password yourself. It works once, and then they choose their own.' };
  });
}
export async function access(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    const active = v.yes('active'), { handedOver: n } = await updateMember(c, v.id(), { role: roleOf(v.text('role')), departmentId: v.idOrNone('department'), approvalLimit: v.moneyOr('limit', 'The limit', 0), active });
    return `${active ? 'Access saved.' : 'Access removed. They have been signed out.'}${n ? ` ${n === 1 ? 'One task' : `${n} tasks`} waiting for them moved to ${await whose(c, 'finance_manager')}.` : ''}`;
  });
}
export async function password(f: FormData): Promise<Said> {
  return act(f, async (c, v) => { await setPassword(c, v.id(), v.text('password')); return 'Password set. Give it to them yourself. It works once, and then they choose their own.'; });
}
export async function department(f: FormData): Promise<Said> {
  return act(f, async (c, v) => { const old = v.idOrNone('id'); await saveDepartment(c, { code: v.text('code'), name: v.text('name'), managerId: v.idOrNone('manager') }, old ?? undefined); return old ? { go: '/settings/departments', said: 'Department saved.' } : 'Department added.'; });
}
