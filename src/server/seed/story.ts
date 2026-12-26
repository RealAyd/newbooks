import type { Db } from '../db/client';
import { Ctx, Org, Role } from '../context';
import { addMember, ctxFor, systemCtx } from '../org';
import { addDays, addMonths, Day, endOfMonth, showDate, weekday } from '@/lib/dates';
import { cash } from '@/lib/currency';
import { bp, lineTotal, money, sum } from '@/lib/money';
import { paper } from '@/lib/pdf';
import { toCsv } from '@/lib/csv';

const weekend = (d: Day) => [0, 6].includes(weekday(d));
/** The working day a number of working days after (or before) a date. */
export function plus(d: Day, n: number): Day {
  const step = n < 0 ? -1 : 1;
  for (let left = Math.abs(n); left > 0;) { d = addDays(d, step); if (!weekend(d)) left--; }
  return d;
}
const workday = (d: Day): Day => { let x = d; while (weekend(x)) x = addDays(x, 1); if (x > endOfMonth(d)) { x = d; while (weekend(x)) x = addDays(x, -1); } return x; };

export const csv = (head: string[], rows: (string | number)[][]) => toCsv([head, ...rows].map((r) => r.map(String)));
export const pounds = (p: number) => (p / 100).toFixed(2);

export interface Sup { name: string; address: string; mail: string; vat: string; terms: number; prefix: string; next: number; tint: [number, number, number] }
export const sup = (name: string, address: string, mail: string, vat: string, terms: number, prefix: string, next: number, tint: Sup['tint']): Sup => ({ name, address, mail: `accounts@${mail}.example`, vat, terms, prefix, next, tint });
export const nextRef = (x: Sup): string => { const r = `${x.prefix}${x.next}`; x.next += 3 + (x.next % 5); return r; };
/** Description, quantity, unit price in pence, and the VAT rate if it isn't 20%. */
export type BillLine = [string, number, number, number?];
export interface Bill { ref: string; date: Day; po?: string; lines: BillLine[]; /** For a supplier abroad, who bills in their own and charges no UK VAT. */ currency?: string }
/** A supplier's invoice as a PDF, laid out the way real ones usually are, for the reader to read. */
export function supplierBill(x: Sup, to: { name: string; lines: string[] }, o: Bill): Buffer {
  const ls = o.lines.map(([d, q, u, r = 20]) => ({ d, q, u: Math.round(u), r, net: lineTotal(q, Math.round(u)) }));
  const net = sum(ls, (l) => l.net), vat = sum(ls, (l) => bp(l.net, l.r * 100)), say = (n: number) => cash(n, o.currency);
  return paper({
    title: 'Invoice', from: { name: x.name, lines: [x.address, x.mail, `VAT number ${x.vat}`] }, to, tint: x.tint,
    meta: [['Invoice number', o.ref], ['Invoice date', showDate(o.date)], ['Due date', showDate(addDays(o.date, x.terms))], ...(o.po ? [['Your order', o.po] as [string, string]] : [])],
    columns: [{ label: 'Description', w: 245 }, { label: 'Quantity', w: 55, right: true }, { label: 'Unit price', w: 75, right: true }, { label: 'VAT', w: 50, right: true }, { label: 'Net', w: 74, right: true }],
    rows: ls.map((l) => [l.d, String(l.q), say(l.u), `${l.r}%`, say(l.net)]), totals: [['Net total', say(net)], ['VAT', say(vat)], ['Total due', say(net + vat)]],
    notes: o.currency ? ['No VAT charged. The customer accounts for it under the reverse charge.'] : ls.every((l) => l.r === 0) ? ['This supply is exempt from VAT.'] : [`Payment terms: ${x.terms} days.`],
  });
}

/** What a supplier sends back when it is asked for a price. */
export function supplierQuote(x: Pick<Sup, 'name' | 'address' | 'mail' | 'tint'>, to: { name: string; lines: string[] }, o: { ref: string; date: Day; about?: string; lines: BillLine[]; notes?: string[] }): Buffer {
  const ls = o.lines.map(([d, q, u]) => ({ d, q, u, net: lineTotal(q, u) })), net = sum(ls, (l) => l.net), vat = bp(net, 2000);
  return paper({
    title: 'Quotation', from: { name: x.name, lines: [x.address, x.mail] }, to, tint: x.tint, meta: [['Quote number', o.ref], ['Date', showDate(o.date)], ...(o.about ? [['Your reference', o.about] as [string, string]] : [])],
    columns: [{ label: 'Description', w: 285 }, { label: 'Quantity', w: 60, right: true }, { label: 'Unit price', w: 77, right: true }, { label: 'Net', w: 77, right: true }],
    rows: ls.map((l) => [l.d, String(l.q), money(l.u), money(l.net)]), totals: [['Subtotal', money(net)], ['VAT at 20%', money(vat)], ['Total', money(net + vat)]], notes: o.notes,
  });
}

/** People belong to more than one organisation, so users are shared and memberships are not. */
export type People = Map<string, string>;

/**
 * Plays out a history one event at a time, in date order, through the same services the screens use.
 * The clock is set before each event, so every record carries the time it would really have had.
 */
export class Story {
  private jobs: { at: string; n: number; run: () => Promise<unknown> }[] = [];
  private n = 0;
  day: Day;
  private ctxs = new Map<string, Ctx>();
  constructor(readonly db: Db, readonly org: Org, readonly start: Day, readonly today: Day, private users: People) { this.day = start; }

  /** Nothing happens today: the demonstration picks up from this morning. */
  on(day: Day, time: string, run: () => Promise<unknown>): void { if (day < this.today) this.jobs.push({ at: `${day} ${time}`, n: ++this.n, run }); }
  async clock(at: string): Promise<void> { this.day = at.slice(0, 10); await this.db.q("select set_config('newbooks.now', $1, true)", [`${at}:00+00`]); }
  async play(): Promise<void> {
    while (this.jobs.length) {
      let k = 0;
      for (let i = 1; i < this.jobs.length; i++) if (this.jobs[i].at < this.jobs[k].at || (this.jobs[i].at === this.jobs[k].at && this.jobs[i].n < this.jobs[k].n)) k = i;
      const [job] = this.jobs.splice(k, 1);
      await this.clock(job.at);
      try { await job.run(); } catch (e) { throw new Error(`Demonstration data for ${this.org.name}, ${job.at}: ${(e as Error).message}`, { cause: e }); }
    }
  }
  /** Day d of month i, counting months from the start, moved to a working day in the same month. */
  month(i: number, d: number): Day { const s = addMonths(this.start, i), e = endOfMonth(s), x = addDays(s, d - 1); return workday(x > e ? e : x); }
  back(n: number): Day { return plus(this.today, -n); }

  get system(): Ctx { return systemCtx(this.db, this.org, this.day); }
  as(who: string): Ctx { const c = this.ctxs.get(who); if (!c) throw new Error(`Nobody called ${who}`); return { ...c, today: this.day }; }
  byUser(id: string): Ctx { for (const c of this.ctxs.values()) if (c.userId === id) return { ...c, today: this.day }; throw new Error('That person is not in this organisation'); }
  /** The password is unusable. These people can only be reached by the one-click sign-in, which only the demonstration has. */
  async join(key: string, name: string, email: string, role: Role, o: { departmentId?: string; supplierId?: string; limit?: number } = {}): Promise<void> {
    if (!this.users.has(email)) this.users.set(email, (await this.db.q<{ id: string }>("insert into users (email, name, password_hash) values ($1,$2,'none') returning id", [email, name]))[0].id);
    await addMember(this.system, { name, email, role, departmentId: o.departmentId, supplierId: o.supplierId, approvalLimit: o.limit ?? 0 });
    this.ctxs.set(key, (await ctxFor(this.db, this.org.id, this.users.get(email)!, this.day))!);
  }
  /** After a setting changes, everybody works with the new one, as they would from their next page. */
  async reload(): Promise<void> { for (const [k, c] of this.ctxs) this.ctxs.set(k, (await ctxFor(this.db, this.org.id, c.userId!, this.day))!); Object.assign(this.org, [...this.ctxs.values()][0].org); }
  q<T = any>(sql: string, params: unknown[] = []): Promise<T[]> { return this.db.q<T>(sql, params); }
}
