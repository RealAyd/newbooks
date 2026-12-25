import { bp, lineTotal } from '@/lib/money';
export const TAX = {
  S: { label: 'Standard 20%', rate: 2000, inVat: true }, R: { label: 'Reduced 5%', rate: 500, inVat: true }, Z: { label: 'Zero-rated', rate: 0, inVat: true },
  E: { label: 'Exempt', rate: 0, inVat: true }, O: { label: 'Outside VAT', rate: 0, inVat: false },
} as const;
export type TaxCode = keyof typeof TAX;
export const isTaxCode = (s: string): s is TaxCode => s in TAX;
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
/** The rates to offer. Someone who isn't registered charges no VAT, but still says which sales are exempt. */
export const RATES: [string, string][] = Object.entries(TAX).map(([k, v]) => [k, v.label]);
export const NO_VAT: [string, string][] = [['O', 'No VAT'], ['E', 'Exempt']];
