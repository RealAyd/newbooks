/** Kept with a message that is waiting because as many as may go in a day have gone. */
export const TOO_MANY = 'As many emails as may be sent in a day have gone, so this one is waiting its turn.';
/** What the mail server said about a message, if that is what stopped it. */
export const refusal = (error: string | null): string | null => (error && error !== TOO_MANY ? `The mail server said: ${error}` : null);
