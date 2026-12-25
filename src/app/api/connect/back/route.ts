import { cookies } from 'next/headers';
import { finish } from '@/server/connect/links';
import { inWords } from '@/server/act';
import { SAID, signedIn } from '@/server/session';

/** Where people come back to after agreeing on another service's page. Whatever happened is said in a notice on the page they started from. */
export async function GET(req: Request): Promise<Response> {
  const c = await signedIn(), to = (location: string) => new Response(null, { status: 303, headers: { location, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' } });
  if (!c) return to('/login');
  const say = async (text: string) => { (await cookies()).set(SAID, encodeURIComponent(text), { path: '/', maxAge: 30, sameSite: 'lax' }); };
  try { const { link, back } = await finish(c, Object.fromEntries(new URL(req.url).searchParams)); await say(`Connected to ${link.name}.`); return to(back); }
  catch (e) { await say(inWords(e)); return to('/settings/connections'); }
}
