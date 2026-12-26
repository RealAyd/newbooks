'use client';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { NO_VAT, RATES, vatOn } from '@/server/domain/tax-codes';
import { HOME, amountIn, cash, fromPounds, toPounds } from '@/lib/currency';
import { lineTotal, money, parseMoney, sum } from '@/lib/money';

export interface Pick { id: string; label: string; group?: string }
export interface LineIn { description: string; qty: string; unitPrice: string; taxCode: string; accountId: string; departmentId: string; fundId: string; /** An item of stock, when the line is for one. */ itemId?: string }
/** An item of stock to choose for a line, with what choosing it fills in. */
export interface StockPick { id: string; label: string; description: string; price: string; taxCode: string; accountId: string }
interface Kept extends LineIn { key: number; why?: string; chosen?: boolean }
export type Suggest = (description: string, supplierId: string | null) => Promise<{ accountId: string; why: string } | null>;

export function Options({ list, none }: { list: Pick[]; none?: string }) {
  const groups = [...new Set(list.map((o) => o.group))];
  return <>{none !== undefined && <option value="">{none}</option>}{groups.map((g) => { const some = list.filter((o) => o.group === g).map((o) => <option key={o.id} value={o.id}>{o.label}</option>); return g ? <optgroup key={g} label={g}>{some}</optgroup> : some; })}</>;
}
export const net = (l: Pick2<LineIn, 'qty' | 'unitPrice'>, currency: string = HOME): number => { const q = Number(l.qty.replace(/,/g, '')), u = amountIn(l.unitPrice, currency); return Number.isFinite(q) && q > 0 && u !== null ? lineTotal(q, u) : 0; };
type Pick2<T, K extends keyof T> = { [P in K]: T[P] };

/** The lines of a request, an invoice or a sale. The totals are a guide while typing. The server works them out again. */
export function Lines({ accounts, funds, departments, start, suggest, supplierId = null, onLines, department, noDepartment = 'Same as above', noVat, kept, items, intoStock, codes, usual, currency = HOME, rate = null }: { /** The VAT rates to choose from, when more than the usual ones could apply. */ codes?: readonly (readonly [string, string])[]; /** The rate that lines from this supplier, or to this customer, start with. */ usual?: string | null; /** What the prices are in. */ currency?: string; /** For the rough pounds beside the total. */ rate?: number | null; accounts: Pick[]; funds?: Pick[]; departments?: Pick[]; start?: Partial<LineIn>[]; suggest?: Suggest; supplierId?: string | null; onLines?: (l: LineIn[]) => void; department?: string; noDepartment?: string; /** A sale by someone who can't charge VAT. */ noVat?: boolean; /** A purchase by someone who can't reclaim it. */ kept?: boolean;
  /** Items of stock that a line can be for. */ items?: StockPick[]; /** A purchase, where an item's line goes into stock and has no account to choose. */ intoStock?: boolean }) {
  const rates: readonly (readonly [string, string])[] = noVat ? NO_VAT : codes ?? RATES, first = usual && rates.some(([k]) => k === usual) ? usual : rates[0][0];
  const next = useRef(1), blank = (l: Partial<LineIn> = {}): Kept => ({ key: next.current++, description: '', qty: '1', unitPrice: '', taxCode: first, accountId: '', departmentId: department ?? '', fundId: '', itemId: '', ...l, chosen: !!l.accountId });
  const [lines, set] = useState<Kept[]>(() => (start?.length ? start : [{}]).map(blank)), box = useRef<HTMLDivElement>(null);
  const plain = lines.map(({ key: _k, why: _w, chosen: _c, ...l }) => l), text = JSON.stringify(plain);
  useEffect(() => { onLines?.(JSON.parse(text)); }, [text, onLines]);
  // Choosing somebody abroad changes the rate on lines that still have the one they started with.
  const began = useRef(first);
  useEffect(() => { const was = began.current; began.current = first; if (was !== first) set((all) => all.map((l) => (l.taxCode === was ? { ...l, taxCode: first } : l))); }, [first]);
  // An item's own price is in pounds.
  const priced = (it: StockPick): string => { const p = currency === HOME ? null : parseMoney(it.price); return currency === HOME ? it.price : p !== null && rate ? (fromPounds(p, rate) / 100).toFixed(2) : ''; };
  const put = (key: number, patch: Partial<Kept>) => set((all) => all.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const propose = async (l: Kept) => { if (!suggest || l.chosen || l.description.trim().length < 3) return; const s = await suggest(l.description, supplierId); if (s) set((all) => all.map((x) => (x.key === l.key && !x.chosen ? { ...x, accountId: s.accountId, why: s.why } : x))); };
  // Choosing an item says what the line is, what it costs and where it goes. Whatever the person had already typed for a price stays.
  const choose = (l: Kept, id: string) => { const it = items?.find((x) => x.id === id), was = items?.find((x) => x.id === l.itemId); put(l.key, it ? { itemId: id, description: !l.description.trim() || l.description === was?.description ? it.description : l.description, unitPrice: !l.unitPrice || (was && l.unitPrice === priced(was)) ? priced(it) : l.unitPrice, taxCode: !usual && rates.some(([k]) => k === it.taxCode) ? it.taxCode : l.taxCode, accountId: it.accountId || l.accountId, chosen: true, why: undefined } : { itemId: '', ...(intoStock ? { accountId: '', chosen: false } : {}) }); };
  // The cursor goes to a new line as it appears. Any later, and it could be taken out of a box that somebody has already started to fill in.
  const added = useRef(false), add = () => { added.current = true; set((all) => [...all, blank({ taxCode: all.at(-1)?.taxCode ?? first })]); };
  useLayoutEffect(() => { if (added.current) { added.current = false; box.current?.querySelector<HTMLElement>('.line:last-of-type input')?.focus(); } }, [lines.length]);
  const say = (n: number) => cash(n, currency), nets = plain.map((l) => net(l, currency)), before = sum(nets, (n) => n), vat = sum(plain.map((l, i) => vatOn(nets[i], l.taxCode)), (n) => n);
  return <div className="lines" ref={box}>
    <input type="hidden" name="lines" value={text} />
    {lines.map((l, i) => <fieldset className="line" key={l.key}>
      <legend className="unseen">{`Line ${i + 1}`}</legend>
      {!!items?.length && <label className="mid"><span>From stock</span><select value={l.itemId ?? ''} onChange={(e) => choose(l, e.target.value)}><option value="">Not a stock item</option>{items.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}</select></label>}
      <label className="grow"><span>What it is</span><input value={l.description} maxLength={300} onChange={(e) => put(l.key, { description: e.target.value })} onBlur={() => { if (!l.itemId) void propose(l); }} /></label>
      <label className="short"><span>Quantity</span><input value={l.qty} inputMode="decimal" className="n" onChange={(e) => put(l.key, { qty: e.target.value })} /></label>
      <label className="short"><span>Price each</span><input value={l.unitPrice} inputMode="decimal" className="n" placeholder="0.00" onChange={(e) => put(l.key, { unitPrice: e.target.value })} /></label>
      <label className="rate"><span>VAT</span><select value={l.taxCode} onChange={(e) => put(l.key, { taxCode: e.target.value })}>{rates.map(([k, label]) => <option key={k} value={k}>{label}</option>)}</select></label>
      {intoStock && l.itemId ? <p className="mid into-stock"><span>Account</span><output>Goes into stock</output></p> : <label className="mid"><span>Account</span><select value={l.accountId} onChange={(e) => put(l.key, { accountId: e.target.value, chosen: true, why: undefined })}><Options list={accounts} none="Choose" /></select></label>}
      {departments && <label className="mid"><span>Department</span><select value={l.departmentId} onChange={(e) => put(l.key, { departmentId: e.target.value })}><Options list={departments} none={noDepartment} /></select></label>}
      {!!funds?.length && <label className="mid"><span>Fund</span><select value={l.fundId} onChange={(e) => put(l.key, { fundId: e.target.value })}><Options list={funds} none="No fund" /></select></label>}
      <output className="line-net" aria-label={`Line ${i + 1}${noVat ? ' total' : ' before VAT'}`}>{say(nets[i])}</output>
      {lines.length > 1 ? <button type="button" className="btn link" onClick={() => set((all) => all.filter((x) => x.key !== l.key))}>Remove<span className="unseen">{` line ${i + 1}`}</span></button> : null}
      {l.why && <p className="why">{l.why}</p>}
    </fieldset>)}
    <div className="lines-foot"><button type="button" className="btn plain" onClick={add}>Add a line</button><p className="sums">{!noVat && <><span>{`Net ${say(before)}`}</span><span>{`VAT ${say(vat)}`}</span></>}{rate && before > 0 ? <span>{`About ${money(toPounds(before + vat, rate))}`}</span> : null}<strong>{`Total ${say(before + vat)}`}</strong></p></div>
    {!noVat && plain.some((l) => l.taxCode === 'V') && <p className="why">{kept ? 'Services from abroad count towards the level at which you have to register for VAT.' : 'The supplier doesn\'t charge VAT on a service from abroad. You owe it and reclaim it on the same return, and NewBooks enters both.'}</p>}
    {kept && vat > 0 && <p className="why">You can&apos;t reclaim the VAT, so the whole total is the cost.</p>}
  </div>;
}

export interface EntryIn { accountId: string; departmentId: string; fundId: string; description: string; debit: string; credit: string }
interface Entry extends EntryIn { key: number }
/** Two-sided entries. It shows what is still needed to balance, and the ledger refuses anything that doesn't. */
export function JournalLines({ accounts, departments, funds, start = [] }: { accounts: Pick[]; departments: Pick[]; funds?: Pick[]; start?: EntryIn[] }) {
  const next = useRef(start.length + 3), blank = (key: number): Entry => ({ key, accountId: '', departmentId: '', fundId: '', description: '', debit: '', credit: '' });
  const [rows, set] = useState<Entry[]>(() => (start.length ? start.map((e, i) => ({ ...e, key: i + 1 })) : [blank(1), blank(2)])), put = (key: number, p: Partial<Entry>) => set((all) => all.map((r) => (r.key === key ? { ...r, ...p } : r)));
  const dr = sum(rows, (r) => parseMoney(r.debit) ?? 0), cr = sum(rows, (r) => parseMoney(r.credit) ?? 0), off = dr - cr;
  return <div className="lines">
    <input type="hidden" name="lines" value={JSON.stringify(rows.map(({ key: _k, ...r }) => r))} />
    {rows.map((r, i) => <fieldset className="line" key={r.key}>
      <legend className="unseen">{`Line ${i + 1}`}</legend>
      <label className="mid"><span>Account</span><select value={r.accountId} onChange={(e) => put(r.key, { accountId: e.target.value })}><Options list={accounts} none="Choose" /></select></label>
      <label className="mid"><span>Department</span><select value={r.departmentId} onChange={(e) => put(r.key, { departmentId: e.target.value })}><Options list={departments} none="None" /></select></label>
      {!!funds?.length && <label className="mid"><span>Fund</span><select value={r.fundId} onChange={(e) => put(r.key, { fundId: e.target.value })}><Options list={funds} none="No fund" /></select></label>}
      <label className="grow"><span>Details</span><input value={r.description} maxLength={300} onChange={(e) => put(r.key, { description: e.target.value })} /></label>
      <label className="short"><span>Debit</span><input value={r.debit} inputMode="decimal" className="n" onChange={(e) => put(r.key, { debit: e.target.value, ...(e.target.value ? { credit: '' } : {}) })} /></label>
      <label className="short"><span>Credit</span><input value={r.credit} inputMode="decimal" className="n" onChange={(e) => put(r.key, { credit: e.target.value, ...(e.target.value ? { debit: '' } : {}) })} /></label>
      {rows.length > 2 ? <button type="button" className="btn link" onClick={() => set((all) => all.filter((x) => x.key !== r.key))}>Remove<span className="unseen">{` line ${i + 1}`}</span></button> : null}
    </fieldset>)}
    <div className="lines-foot"><button type="button" className="btn plain" onClick={() => set((all) => [...all, blank(next.current++)])}>Add a line</button><p className="sums" role="status"><span>{`Debits ${money(dr)}`}</span><span>{`Credits ${money(cr)}`}</span><strong>{off ? `${money(Math.abs(off))} more ${off > 0 ? 'credit' : 'debit'} needed` : dr ? 'Balanced' : 'Nothing entered yet'}</strong></p></div>
  </div>;
}
