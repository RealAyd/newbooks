import { refresh } from 'next/cache';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { after } from 'next/server';
import { Ctx, LookAgain, UserError } from './context';
import { deliver, keepsMail, mailReady } from './domain/mail';
import { SAID, isId, me, signedIn } from './session';
import { Day, isDay, parseDate } from '@/lib/dates';
import { Pence, parseMoney } from '@/lib/money';
import { HOME, amountIn } from '@/lib/currency';
import { SIGNED_OUT } from '@/lib/words';

/** What a form hears back. An error keeps the person's typing in place. */
export interface Said { error?: string; done?: string; /** Loads this address afresh. Used when the person or organisation changes, so nothing kept from before is shown. */ leave?: string; /** A file to keep, which the browser saves. */ save?: Kept; show?: Shown }
/** A link for the person to pass on to somebody. It can't be shown again, so it stays on the page until they have finished with it. */
export interface Shown { text: string; link: string }
/** A file that a form makes. Making it is kept on record, so it comes from a button and never from a link that another site could open. */
export interface Kept { name: string; type: string; text: string }
/** A sentence to confirm with, or somewhere to go next. */
type Outcome = string | void | { go: string; said?: string } | /** Another service's own page. */ { leave: string } | /** Something was done, but not all that was asked for, so the page is shown afresh with what went wrong. */ { wrong: string } | { save: Kept; said: string } | { show: Shown };

/** Reads a form. Anything the person could correct is reported in terms of the field they see. */
export class Fields {
  constructor(private f: FormData) {}
  text(k: string): string { const v = this.f.get(k); return typeof v === 'string' ? v.replaceAll('\0', '').trim() : ''; }
  maybe(k: string): string | null { return this.text(k) || null; }
  need(k: string, label: string): string { const v = this.text(k); if (!v) throw new UserError(`${label} is missing.`); return v; }
  id(k = 'id', label = 'That record'): string { const v = this.text(k); if (!isId(v)) throw new UserError(k === 'id' ? 'That record was not found.' : `Choose ${label}.`); return v; }
  idOrNone(k: string): string | null { const v = this.text(k); return isId(v) ? v : null; }
  /** Pence, or hundredths of another currency when the form is in one. */
  money(k: string, label: string, currency: string = HOME): Pence { const v = amountIn(this.text(k), currency); if (v === null) throw new UserError(`${label} needs an amount like 1,250.00.`); return v; }
  moneyOr(k: string, label: string, none: Pence): Pence { return this.text(k) ? this.money(k, label) : none; }
  day(k: string, label: string): Day { const v = this.text(k), d = isDay(v) ? v : parseDate(v); if (!d) throw new UserError(`${label} needs a date.`); return d; }
  dayOr(k: string): Day | null { const v = this.text(k); return isDay(v) ? v : parseDate(v); }
  number(k: string, label: string): number { const v = Number(this.text(k).replace(/,/g, '')); if (!this.text(k) || !Number.isFinite(v)) throw new UserError(`${label} needs a number.`); return v; }
  numberOr(k: string, label: string): number | null { return this.text(k) ? this.number(k, label) : null; }
  /** A whole number that the page itself put there, such as how many of something it showed. */
  count(k: string): number { const n = Number(this.text(k)); return Number.isInteger(n) && n > 0 ? n : 0; }
  yes(k: string): boolean { return ['on', 'yes', 'true', '1'].includes(this.text(k)); }
  all(k: string): string[] { return this.f.getAll(k).filter((v): v is string => typeof v === 'string'); }
  /** Rows kept by a line editor. Their shape is checked again by whatever uses them. */
  rows(k = 'lines'): Record<string, string>[] { try { const v = JSON.parse(this.text(k) || '[]'); return Array.isArray(v) ? v.filter((r) => r && typeof r === 'object').map((r) => Object.fromEntries(Object.entries(r).map(([a, b]) => [a, String(b ?? '').trim()]))) : []; } catch { return []; } }
  async files(k = 'files'): Promise<{ name: string; bytes: Uint8Array }[]> { return Promise.all(this.f.getAll(k).filter((v): v is File => v instanceof File && v.size > 0).map(async (v) => ({ name: v.name, bytes: new Uint8Array(await v.arrayBuffer()) }))); }
}

/** Runs a change for the signed-in person. Domain functions check permission, so this only turns the result into words. */
export async function act(f: FormData, fn: (ctx: Ctx, v: Fields) => Promise<Outcome>): Promise<Said> {
  if (!(await signedIn())) return { error: SIGNED_OUT };
  const ctx = await me();
  let out: Outcome;
  try { out = await fn(ctx, new Fields(f)); } catch (e) { if (e instanceof LookAgain) refresh(); return { error: inWords(e) }; }
  await send(ctx);
  if (out && typeof out === 'object' && 'leave' in out) return { leave: out.leave };
  if (out && typeof out === 'object' && 'wrong' in out) { refresh(); return { error: out.wrong }; }
  if (out && typeof out === 'object' && 'save' in out) { refresh(); return { done: out.said, save: out.save }; }
  if (out && typeof out === 'object' && 'show' in out) { refresh(); return { show: out.show }; }
  if (out && typeof out === 'object') {
    if (out.said) (await cookies()).set(SAID, encodeURIComponent(out.said), { path: '/', maxAge: 30, sameSite: 'lax' });
    redirect(out.go);
  }
  refresh();
  return { done: out || 'Saved.' };
}

/** Orders, remittances and reminders go as soon as the change that caused them is saved. A mail server can be slow, so the person doesn't wait for it. */
export async function send(ctx: Ctx): Promise<void> {
  const go = () => deliver(ctx).catch((e) => console.error('Messages could not be sent', e));
  if (keepsMail(ctx.org)) await go(); else if (mailReady()) after(go);
}

export function inWords(e: unknown): string {
  if (e instanceof UserError) return e.message;
  const pg = e as { code?: string; message?: string };
  // The database's own rules, such as a closed period, are written for people and marked with NB.
  const rule = /NB: ([^\n]+)/.exec(pg.message ?? '');
  if (rule) return rule[1];
  if (pg.code === '23505') return 'That already exists.';
  console.error('Change failed', e);
  return 'Something went wrong and nothing was saved. Try again. If it keeps happening, tell your administrator.';
}
/** Rows from a line editor, as amounts. Blank rows are ignored. */
export function linesFrom(rows: Record<string, string>[], needAccount = true, currency: string = HOME): { description: string; qty: number; unitPrice: Pence; taxCode: string; accountId: string; departmentId: string | null; fundId: string | null; itemId: string | null }[] {
  return rows.filter((r) => r.description || r.unitPrice).map((r, i) => {
    const qty = Number((r.qty || '1').replace(/,/g, '')), unitPrice = amountIn(r.unitPrice ?? '', currency);
    if (!r.description) throw new UserError(`Describe line ${i + 1}.`);
    if (!Number.isFinite(qty) || qty <= 0) throw new UserError(`Line ${i + 1} needs a quantity above zero.`);
    if (unitPrice === null) throw new UserError(`Line ${i + 1} needs a price like 185.00.`);
    // A line for an item of stock that is being bought has no account to choose: it goes into stock.
    if (needAccount && !isId(r.accountId) && !isId(r.itemId)) throw new UserError(`Choose an account for line ${i + 1}.`);
    return { description: r.description, qty, unitPrice, taxCode: r.taxCode || 'S', accountId: isId(r.accountId) ? r.accountId : '', departmentId: isId(r.departmentId) ? r.departmentId : null, fundId: isId(r.fundId) ? r.fundId : null, itemId: isId(r.itemId) ? r.itemId : null };
  });
}
