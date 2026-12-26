/**
 * The one of these that an address or a form names, if it names one. Every object also answers to names such as "constructor", which are
 * on nobody's list.
 */
export const oneOf = <T extends object>(all: T, name: string | null | undefined): (keyof T & string) | undefined => (typeof name === 'string' && Object.hasOwn(all, name) ? (name as keyof T & string) : undefined);
/** What the end of an address asks for. The database can't hold the character that marks the end of a string, and nobody means to type it. */
export const asked = (url: string): Record<string, string> => Object.fromEntries([...new URL(url).searchParams].map(([k, v]) => [k, v.replaceAll('\0', '')]));
/** Part of an address, or what a cookie holds, as words. A percent sign that means nothing is left as it is. */
export const decoded = (s: string): string => { try { return decodeURIComponent(s); } catch { return s; } };
