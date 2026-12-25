import type { Org } from './context';

export const MODEL = process.env.NEWBOOKS_MODEL || 'claude-opus-5-6';
/** A key, or a sign-in that whoever runs this server has named. One that only happens to be on the computer is left alone. */
export const aiAvailable = (): boolean => !!(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN || process.env.ANTHROPIC_PROFILE);
/** Off until the organisation turns it on, because it sends financial records to Anthropic's API. */
export const aiOn = (org: Org): boolean => aiAvailable() && org.settings?.ai === true;
/** If a safety classifier declines a request, the API retries it on a suitable model within the same call. */
export const FALLBACK = { betas: ['server-side-fallback-2026-07-01' as const], fallbacks: 'default' as const };
