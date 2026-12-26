/** How bank details are written, for an account here or abroad. */
export interface Account { sort?: string | null; account?: string | null; /** An IBAN, or an account number abroad where there are no IBANs. */ iban?: string | null; bic?: string | null }
export const dashed = (s: string | null | undefined): string => s?.replace(/(\d\d)(?=\d)/g, '$1-') ?? '';
const spaced = (s: string): string => s.replace(/(.{4})(?=.)/g, '$1 ');
const isIban = (s: string): boolean => /^[A-Z]{2}\d{2}/.test(s);
export const held = (a: Account): boolean => !!(a.iban || a.account);
/** All of it, for whoever has to read it out or type it in. */
export const inFull = (a: Account): string => (a.iban ? `${isIban(a.iban) ? 'IBAN' : 'account'} ${isIban(a.iban) ? spaced(a.iban) : a.iban}${a.bic ? `, BIC ${a.bic}` : ''}` : `sort code ${dashed(a.sort)}, account ${a.account}`);
/** Enough to recognise it by. */
export const inShort = (a: Account): string => (a.iban ? `${isIban(a.iban) ? `IBAN ${a.iban.slice(0, 4)},` : 'Account abroad,'} ending ${a.iban.slice(-4)}` : a.account ? `${dashed(a.sort)}, ending ${a.account.slice(-4)}` : '');
