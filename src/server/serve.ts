import { Ctx, Forbidden, UserError } from './context';
import { signedIn } from './session';

const plain = (text: string, status: number) => new Response(text, { status, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } });
/** A file for the person who is signed in. It is never kept by a shared cache. */
export function file(name: string, mime: string, data: Buffer | Uint8Array | string, inline = false): Response {
  const body = typeof data === 'string' ? data : new Uint8Array(data);
  return new Response(body, { headers: { 'content-type': mime.startsWith('text/') ? `${mime}; charset=utf-8` : mime, 'content-disposition': `${inline ? 'inline' : 'attachment'}; filename="${name.replace(/[^\x20-\x7e]|["\\]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name)}`, 'cache-control': 'private, no-store' } });
}
/** Runs a download for whoever is signed in, and answers in words when it can't. */
export async function forMe(fn: (c: Ctx) => Promise<Response | null>): Promise<Response> {
  const c = await signedIn();
  if (!c) return plain('Sign in to NewBooks first.', 401);
  if (c.temporary) return plain('Choose your own password first. Open your account page to do that.', 403);
  try { return (await fn(c)) ?? plain('That file was not found.', 404); }
  catch (e) {
    if (e instanceof Forbidden) return plain(e.message, 403);
    if (e instanceof UserError) return plain(e.message, 400);
    console.error('Download failed', e);
    return plain('That file couldn\'t be made. Try again.', 500);
  }
}

/** A page NewBooks made, to read or to keep. next.config.ts sees to it that such a page can't run anything or load anything from elsewhere. */
export const page = (name: string, html: string, inline: boolean): Response => file(name, 'text/html', html, inline);
