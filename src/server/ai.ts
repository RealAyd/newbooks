import type { Org } from './context';

export const MODEL = process.env.NEWBOOKS_MODEL || 'claude-opus-5-6';
export const aiAvailable = (): boolean => !!(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);
/** Off until the organisation turns it on, because it sends financial records to Anthropic's API. */
export const aiOn = (org: Org): boolean => aiAvailable() && org.settings?.ai === true;
/** If a safety classifier declines a request, the API retries it on a suitable model within the same call. */
export const FALLBACK = { betas: ['server-side-fallback-2026-07-01' as const], fallbacks: 'default' as const };
