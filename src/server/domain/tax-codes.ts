import { bp, lineTotal } from '@/lib/money';
export const TAX = {
  S: { label: 'Standard 20%', rate: 2000, inVat: true }, R: { label: 'Reduced 5%', rate: 500, inVat: true }, Z: { label: 'Zero-rated', rate: 0, inVat: true },
  E: { label: 'Exempt', rate: 0, inVat: true }, O: { label: 'Outside VAT', rate: 0, inVat: false },
  // Trade with other countries. The supplier charges no VAT on the first two, and the customer isn't charged any on the third.
  V: { label: 'Service from abroad (reverse charge)', rate: 0, inVat: true }, I: { label: 'Goods from abroad', rate: 0, inVat: true }, F: { label: 'Service to a business abroad', rate: 0, inVat: true },
} as const;
export type TaxCode = keyof typeof TAX;
export const isTaxCode = (s: string): s is TaxCode => Object.hasOwn(TAX, s);
export const vatOn = (net: number, code: string): number => bp(net, TAX[code as TaxCode]?.rate ?? 0);

interface Trader { vat_number: string | null; sector: string; settings?: Record<string, any> }
/** Registered for VAT on that day. Only then can a sale carry VAT, or a business claim any back. */
export const registered = (o: Trader, on: string): boolean => !!o.vat_number && !(o.settings?.vatFrom && o.settings.vatFrom > on);
/** An academy claims back the VAT on its purchases whether it is registered or not. Anyone else has to be. */
export const reclaims = (o: Trader, on: string): boolean => o.sector === 'academy' || registered(o, on);
/** The VAT that stays in what a purchase costs, as a rate: all of it if it can't be reclaimed, otherwise none. */
export const costVatRate = (o: Trader, on: string, blocked: boolean, code: string): number => (blocked || !reclaims(o, on) ? TAX[code as TaxCode]?.rate ?? 0 : 0);
/** What a quantity costs. The same sum as nb_cost() in the database, so commitments, accruals and invoices agree. */
export const costOf = (qty: number, price: number, vatRate: number): number => bp(lineTotal(qty, price), 10000 + vatRate);
/** How far a line of an order has got. What won't be billed is less than nothing when more was billed than came, and no credit is coming for it. */
export interface Position { received: number; invoiced: number; not_billed: number; unit_price: number; cost_vat_rate: number }
/** How many have come and are still to be billed. Less than nothing is how many were billed and aren't here. */
export const toBill = (p: Pick<Position, 'received' | 'invoiced' | 'not_billed'>): number => Number((p.received - p.invoiced - p.not_billed).toFixed(3));
/** What the accounts keep for them: the bill that is still to come or, below nothing, the credit the supplier owes. */
export const accruedOn = (p: Position): number => costOf(p.received, p.unit_price, p.cost_vat_rate) - costOf(p.invoiced + p.not_billed, p.unit_price, p.cost_vat_rate);
/**
 * The VAT a registered buyer accounts for on a service from a supplier abroad: as if they had sold it to themselves, at the standard
 * rate. It is always in pounds. Someone who isn't registered owes none, but what they bought counts towards having to register.
 */
export const reverseVat = (o: Trader, on: string, net: number, code: string): number => (code === 'V' && registered(o, on) ? vatOn(net, 'S') : 0);
/** What a supplier or customer abroad usually sells or buys, as the rate their lines start with. */
export const codeAbroad = (abroad: string | null | undefined, selling = false): TaxCode | null => (abroad === 'services' ? (selling ? 'F' : 'V') : abroad === 'goods' ? (selling ? 'Z' : 'I') : null);
const offered = (...codes: TaxCode[]): [string, string][] => codes.map((k) => [k, TAX[k].label]);
/** The rates to offer. Someone who isn't registered charges no VAT, but still says which sales are exempt. */
export const RATES = offered('S', 'R', 'Z', 'E', 'O');
export const BUY_RATES = offered('S', 'R', 'Z', 'E', 'O', 'V', 'I');
export const SELL_RATES = offered('S', 'R', 'Z', 'E', 'O', 'F');
/** Rates that only go on what is bought, and the one that only goes on what is sold. */
export const buyOnly = (code: string): boolean => code === 'V' || code === 'I';
export const sellOnly = (code: string): boolean => code === 'F';
export const NO_VAT: [string, string][] = [['O', 'No VAT'], ['E', 'Exempt']];
