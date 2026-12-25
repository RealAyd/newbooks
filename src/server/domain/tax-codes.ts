import { bp } from '@/lib/money';
export const TAX = {
  S: { label: 'Standard 20%', rate: 2000, inVat: true }, R: { label: 'Reduced 5%', rate: 500, inVat: true }, Z: { label: 'Zero-rated', rate: 0, inVat: true },
  E: { label: 'Exempt', rate: 0, inVat: true }, O: { label: 'Outside VAT', rate: 0, inVat: false },
} as const;
export type TaxCode = keyof typeof TAX;
export const isTaxCode = (s: string): s is TaxCode => s in TAX;
export const vatOn = (net: number, code: string): number => bp(net, TAX[code as TaxCode]?.rate ?? 0);
