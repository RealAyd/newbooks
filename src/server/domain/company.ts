import { type Ctx, UserError, inTx, need } from '../context';
import { audit, maybe, one } from '../core';
import type { Company, Officer } from '../filing/accounts';
import { type Day, isDay, showDate } from '@/lib/dates';
import { linesOf } from '@/lib/words';

// What a limited company is and who runs it. Its name, number and address are the ones in Settings.

const KINDS = { EW: 'England and Wales', SC: 'Scotland', NI: 'Northern Ireland' } as const;
export const registeredIn = (c: Pick<Company, 'registered_in'>): string => KINDS[c.registered_in];

/** The number as Companies House writes it: eight characters, starting with SC in Scotland and NI or R in Northern Ireland. Null for any other kind of organisation. */
export function companyNumber(typed: string): Pick<Company, 'number' | 'registered_in'> | null {
  const s = typed.replace(/[\s-]/g, '').toUpperCase(), m = /^(SC|NI|R|)(\d+)$/.exec(s);
  if (!m || !+m[2] || m[1].length + m[2].length > 8) return null;
  return { number: m[1] + m[2].padStart(8 - m[1].length, '0'), registered_in: m[1] === 'SC' ? 'SC' : m[1] ? 'NI' : 'EW' };
}

export interface Details extends Company { formed_on: Day | null; utr: string | null; /** The registered office, when it was typed in because it isn't the address in Settings. */ own_office: string | null }
export async function company(ctx: Ctx): Promise<Details> {
  const r = await maybe<{ limited_by: Company['limited_by']; activity: string; formed_on: Day | null; office: string | null; utr: string | null }>(ctx, 'select * from company where org_id = $1', [ctx.org.id]);
  const n = companyNumber(ctx.org.company_number ?? '');
  return { name: ctx.org.name, number: n?.number ?? '', registered_in: n?.registered_in ?? 'EW', limited_by: r?.limited_by ?? 'shares', office: linesOf(r?.office ?? ctx.org.address), activity: r?.activity ?? '', formed_on: r?.formed_on ?? null, utr: r?.utr ?? null, own_office: r?.office ?? null };
}
/** What still has to be filled in before accounts can be made. */
export const missing = (c: Details): string[] => ([[c.number, 'the company number'], [c.formed_on, 'the day it was formed'], [c.activity, 'what it does'], [c.office.length, 'its registered office']] as const).filter(([has]) => !has).map(([, what]) => what);

export interface CompanyIn { limited_by: Company['limited_by']; activity: string; formed_on: Day; office: string; utr: string }
export async function saveCompany(ctx: Ctx, x: CompanyIn): Promise<void> {
  need(ctx, 'tax.edit');
  if (!isDay(x.formed_on) || x.formed_on > ctx.today) throw new UserError('Enter the day the company was formed. It is on its certificate of incorporation.');
  if (!x.activity.trim()) throw new UserError('Say in a line what the company does. It goes in the accounts.');
  // HMRC's letters have thirteen digits for some companies: three for the office and ten for the company.
  const digits = x.utr.replace(/[\s/-]/g, ''), utr = /^\d{13}$/.test(digits) ? digits.slice(3) : digits;
  if (utr && !/^\d{10}$/.test(utr)) throw new UserError('A Unique Taxpayer Reference has ten digits. HMRC\'s letters about corporation tax have it at the top.');
  await inTx(ctx, async (c) => {
    const begun = await maybe<{ starts_on: Day }>(c, 'select starts_on from yearly_accounts where org_id = $1 order by ends_on limit 1', [c.org.id]), was = await company(c);
    if (begun && was.formed_on !== x.formed_on && (was.formed_on === begun.starts_on || x.formed_on > begun.starts_on)) throw new UserError(`Accounts have been started for a period from ${showDate(begun.starts_on)}. Remove them before you change the day the company was formed.`);
    await c.db.q(`insert into company (org_id, registered_in, limited_by, activity, formed_on, office, utr) values ($1,$2,$3,$4,$5,$6,$7)
      on conflict (org_id) do update set registered_in = excluded.registered_in, limited_by = excluded.limited_by, activity = excluded.activity, formed_on = excluded.formed_on, office = excluded.office, utr = excluded.utr`,
      [c.org.id, was.registered_in, x.limited_by, x.activity.trim(), x.formed_on, linesOf(x.office).join('\n') || null, utr || null]);
    await audit(c, 'company', c.org.id, 'saved', 'Details for the yearly accounts and the tax return changed');
  });
}

// Directors and secretaries ----------------------------------------------------------------------

export interface OfficerRow { id: string; name: string; role: Officer['role']; starts_on: Day; ends_on: Day | null }
export const officers = (ctx: Ctx): Promise<OfficerRow[]> => ctx.db.q<OfficerRow>('select id, name, role, starts_on, ends_on from officers where org_id = $1 order by role, starts_on, name, id', [ctx.org.id]);
export const inOffice = (o: OfficerRow, on: Day): boolean => o.starts_on <= on && (!o.ends_on || o.ends_on >= on);
/** Everybody the accounts have to name: whoever held office at any time in the period, and anybody appointed since who could sign them. */
export const named = (all: OfficerRow[], from: Day, to: Day, at: Day): Officer[] => all.filter((o) => o.starts_on <= (at > to ? at : to) && (!o.ends_on || o.ends_on >= from))
  .map(({ id, name, role, starts_on, ends_on }) => ({ id, name, role, joined: starts_on > from ? starts_on : null, left: ends_on && ends_on <= (at > to ? at : to) ? ends_on : null }));

export async function saveOfficer(ctx: Ctx, x: Omit<OfficerRow, 'id'>, id?: string): Promise<void> {
  need(ctx, 'tax.edit');
  if (!x.name.trim()) throw new UserError('Enter their full name.');
  if (!isDay(x.starts_on) || x.starts_on > ctx.today) throw new UserError('Enter the day they were appointed, today or earlier.');
  if (x.ends_on && (!isDay(x.ends_on) || x.ends_on < x.starts_on)) throw new UserError('The day they left can\'t be before the day they were appointed.');
  await inTx(ctx, async (c) => {
    const values = [c.org.id, x.name.trim(), x.role, x.starts_on, x.ends_on ?? null];
    if (id) await one(c, 'update officers set name = $2, role = $3, starts_on = $4, ends_on = $5 where org_id = $1 and id = $6 returning id', [...values, id]);
    else await c.db.q('insert into officers (org_id, name, role, starts_on, ends_on) values ($1,$2,$3,$4,$5)', values);
    await audit(c, 'company', c.org.id, 'officer', `${x.name.trim()} ${id ? 'changed' : 'added'} as a ${x.role}, from ${showDate(x.starts_on)}${x.ends_on ? ` to ${showDate(x.ends_on)}` : ''}`);
  });
}
/** For somebody added by mistake. Anybody who has left stays on the list with the day they went. */
export async function dropOfficer(ctx: Ctx, id: string): Promise<void> {
  need(ctx, 'tax.edit');
  await inTx(ctx, async (c) => {
    const o = await one<OfficerRow & { signed: boolean }>(c, 'select o.*, exists (select 1 from yearly_accounts y where y.org_id = o.org_id and y.signed_by = o.id) as signed from officers o where o.org_id = $1 and o.id = $2', [c.org.id, id]);
    if (o.signed) throw new UserError(`${o.name} has signed accounts, so they stay on the list. Enter the day they left instead.`);
    await c.db.q('delete from officers where org_id = $1 and id = $2', [c.org.id, id]);
    await audit(c, 'company', c.org.id, 'officer', `${o.name} taken off the list of directors and secretaries`);
  });
}
