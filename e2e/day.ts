/** The day the stories happen on. The server is told the same day, because they count on its figures, so they can be run on any date. */
export const DAY = '2026-12-25';
/** That day as a supplier would write it on an invoice. */
export const WRITTEN = new Date(`${DAY}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
