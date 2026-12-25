/** Ends a sentence that a person typed without a full stop, so the next one can follow it. */
export const full = (s: string): string => { const t = s.trim(); return !t || /[.!?]["')]?$/.test(t) ? t : `${t}.`; };
/** Capitalises the first letter and leaves the rest alone. */
export const upper = (s: string): string => (s ? s[0].toUpperCase() + s.slice(1) : s);
