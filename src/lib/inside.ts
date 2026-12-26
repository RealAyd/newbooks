/**
 * Where to go next, from an address that somebody else may have written. A browser drops tabs and line ends, takes a backslash for a slash
 * and tidies dots, so an address that looks as if it stays here can lead to another website. It is read the way a browser reads it, and
 * anything that would leave NewBooks, start a download or ask somebody to sign in again goes to the front page instead.
 */
export function inside(to: string | null | undefined): string {
  if (!to?.startsWith('/') || /[\u0000-\u001f\u007f\\]/.test(to)) return '/';
  let u: URL;
  try { u = new URL(to, 'http://here.invalid'); } catch { return '/'; }
  if (u.origin !== 'http://here.invalid' || u.pathname.startsWith('//') || /^\/(?:login|api)(?:\/|$)/.test(u.pathname)) return '/';
  return u.pathname + u.search + u.hash;
}
